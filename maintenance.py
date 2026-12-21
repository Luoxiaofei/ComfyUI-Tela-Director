"""Verified frame cache. Only one-shot, locally confirmed jobs can evict frames."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import tempfile
import time
import threading

import numpy as np
import torch
from comfy import model_management
from safetensors import SafetensorError, safe_open

from . import media
from .finish_extension import finish_extension
from .plan import check_join, identifier
from .segment import ENGINE

MARK = "frame_cache.json"
FRAME = "frames.npy"
JOIN = ("color_match", "flow_transition", "transition_frames")


def digest(path):
    with path.open("rb") as f:
        h = hashlib.sha256()
        for block in iter(lambda: f.read(2**20), b""):
            h.update(block)
        return h.hexdigest()


def metadata(p):
    return json.loads((p/"take.json").read_text("utf8"))


def parent_path(p, m):
    if m["parent"] is None:
        return None
    shot, version = m["parent"]
    if not re.fullmatch(r"v[0-9]+", version):
        raise ValueError("无效来源版本")
    return p.parents[1]/identifier(shot)/version


def guard(p):
    root = p.parents[2]
    identifier(p.parent.name)
    if (not re.fullmatch(r"v[0-9]+", p.name) or p.resolve() !=
            root.resolve()/"shots"/p.parent.name/p.name):
        raise ValueError("缓存不支持链接目录")
    for name in (FRAME, MARK, "take.json", "av.safetensors", "audio.npy", "shot.mp4"):
        f = p/name
        if f.is_symlink() or f.resolve() != p.resolve()/name:
            raise ValueError("缓存不支持链接文件")


def archived(p):
    # Lightweight catalogue probe only. Never load models during planning.
    return (p/MARK).is_file() and (p/"av.safetensors").is_file()


def inspect_take(p):
    guard(p)
    m = metadata(p)
    if (m.get("imported") or m.get("engine") != ENGINE or not m.get("signature")
            or m["shot"] != p.parent.name or m["version"] != int(p.name[1:])
            or not (p/"shot.mp4").stat().st_size or not m["models"]["video_vae"]):
        raise ValueError("缺少可恢复的原始版本")
    parent = parent_path(p, m)
    if parent:
        check_join({k: m["render_options"][k] for k in JOIN}, m["shot"])
    with safe_open(p/"av.safetensors", framework="pt", device="cpu") as f:
        if ((f.metadata() or {}).get("engine") != ENGINE
                or not {"video", "audio", "pcm"} <= set(f.keys())):
            raise ValueError("原始 AV 不完整")
    n = m["frames"]
    audio = np.load(p/"audio.npy", mmap_mode="r", allow_pickle=False)
    if audio.shape != (1, 2, n*media.PER_FRAME) or audio.dtype != np.float32:
        raise ValueError("音频母版异常")
    if (p/FRAME).is_file():
        a = np.load(p/FRAME, mmap_mode="r", allow_pickle=False)
        if a.shape != (n, m["height"], m["width"], 3) or a.dtype != np.uint8:
            raise ValueError("画面母版异常")
    elif not archived(p):
        raise ValueError("缺少缓存校验记录")
    return m, parent


def fingerprint(p):
    return {name: digest(p/name) for name in ("take.json", "av.safetensors")}


@torch.inference_mode()
def rebuild(p, m, parent, target, vaes):
    from .refinish import decode
    raw = decode(p, m, vaes)
    offset = media.OVERLAP if parent else 0
    if tuple(raw.shape) != (m["frames"]+offset, m["height"], m["width"], 3):
        raise ValueError("解码尺寸不匹配")
    if parent:
        old, _ = media.tail(parent)
        raw = finish_extension(old, raw[offset:], **{k: m["render_options"][k] for k in JOIN})
    media.write_frames(target, raw)
    model_management.throw_exception_if_processing_interrupted()


def ensure_many(paths):
    vaes = {}
    for p in paths:
        ensure(p, vaes)


def ensure(p, vaes=None, control=None):
    """Called under project_lock on Comfy's execution thread, never in a planner."""
    from . import report_stage
    if vaes is None:
        vaes = {}
    chain, seen = [], set()
    while p and not (p/FRAME).is_file():
        if p in seen:
            raise ValueError("画面缓存来源循环")
        seen.add(p)
        m, parent = inspect_take(p)
        record = json.loads((p/MARK).read_text("utf8"))
        if record["source"] != fingerprint(p):
            raise ValueError(f"{m['shot']}/{p.name} 原始 AV 或版本记录已变化，停止恢复。")
        chain.append((p, m, parent, record))
        p = parent
    if chain and p:
        guard(p)
    for path, m, parent, record in reversed(chain):
        if control:
            control.check()
        report_stage("恢复画面缓存", f"{m['shot']}/{path.name}")
        with tempfile.TemporaryDirectory(dir=path) as tmp:
            out = Path(tmp)/FRAME
            rebuild(path, m, parent, out, vaes)
            if digest(out) != record["sha256"]:
                raise ValueError(f"{m['shot']}/{path.name} 恢复校验失败，请核对原视频 VAE 和解码环境。")
            # Publish only complete, verified bytes, never overwrite another writer.
            os.link(out, path/FRAME)


def plan_cleanup(root, spec):
    used = set()
    def keep(shot, version):
        used.add((identifier(shot).casefold(), int(str(version).removeprefix("v"))))
    for s in spec["shots"]:
        if s.get("take"):
            keep(s["id"], s["take"])
        if s.get("source_version") not in (None, "selected"):
            keep(s["source"], s["source_version"])
    for edit in (root/"edits").glob("episode_*"):
        for row in json.loads((edit/"edit.json").read_text("utf8"))["timeline"]:
            keep(row["shot"], row["take"])
    rows, latest, references = {}, {}, {}
    for p in sorted((root/"shots").glob("*/v*")):
        if not re.fullmatch(r"v[0-9]+", p.name) or not p.is_dir():
            continue
        guard(p)
        m = metadata(p)
        sid, v = p.parent.name.casefold(), int(p.name[1:])
        if m.get("operation") != "refinish":
            latest[sid] = max(latest.get(sid, 0), v)
        links = references[sid, v] = []
        if m.get("parent"):
            ps, pv = m["parent"]
            links.append((identifier(ps).casefold(), int(str(pv).removeprefix("v"))))
        if m.get("derived_from"):
            links.append((sid, int(str(m["derived_from"]).removeprefix("v"))))
        if not (p/FRAME).is_file():
            continue
        try:
            _, parent = inspect_take(p)
            if parent:
                guard(parent)
                if not (parent/FRAME).is_file() and not archived(parent):
                    continue
        except (ValueError, OSError, KeyError, TypeError, EOFError, RuntimeError, SafetensorError):
            continue
        stats = cache_stats(p)
        label = f"{p.parent.name}/{p.name}"
        key = hashlib.sha256(json.dumps(["frames-v1", spec["project"], label, stats]).encode()).hexdigest()
        rows[key] = (dict(key=key, label=label, size=stats[0][0]), p)
    # Protect the complete ancestry of used versions, not abandoned branches.
    used.update(latest.items())
    pending = list(used)
    while pending:
        for source in references.get(pending.pop(), ()):
            if source not in used:
                used.add(source)
                pending.append(source)
    for row, p in rows.values():
        row["used"] = (p.parent.name.casefold(), int(p.name[1:])) in used
    return rows


def cache_stats(p):
    return [(st.st_size, st.st_mtime_ns, st.st_ino) for st in
            ((p/n).stat() for n in (FRAME, "take.json", "av.safetensors", "audio.npy"))]


class Cancelled(Exception):
    pass


class CleanupControl:
    def __init__(self):
        self.stopped = False
        self.removed = 0
        self.lock = threading.Lock()

    def check(self):
        if self.stopped:
            raise Cancelled

    def remove(self, path):
        with self.lock:
            self.check()
            path.unlink()
            self.removed += 1

    def cancel(self):
        with self.lock:
            self.stopped = True
            return {"cancelled": True, "removed": self.removed}


def clean(root, spec, selected, mode="verify", control=None):
    control = control or CleanupControl()
    control.check()
    if mode not in ("verify", "direct"):
        raise ValueError("未知的清理方式。")
    verify = mode == "verify"
    from . import report_stage
    if root.resolve() != root.parent.parent.resolve()/"Tela_Director"/identifier(spec["project"]):
        raise ValueError("请核对项目路径。")
    rows = plan_cleanup(root, spec)
    if not selected or not set(selected) <= rows.keys():
        raise ValueError("版本状态已变化，请重新预览。")
    verified, vaes = [], {}
    for i, key in enumerate(dict.fromkeys(selected)):
        control.check()
        row, p = rows[key]
        m, parent = inspect_take(p)
        model_management.throw_exception_if_processing_interrupted()
        stats = cache_stats(p)
        if verify and parent:
            ensure(parent, vaes, control)
        report_stage("验证缓存可恢复" if verify else "记录画面校验值", row["label"], i, len(selected))
        record = dict(source=fingerprint(p), sha256=digest(p/FRAME))
        if (p/MARK).exists() and json.loads((p/MARK).read_text("utf8")) != record:
            raise ValueError(row["label"]+" 原始记录不一致，未清理。")
        control.check()
        if verify:
            with tempfile.TemporaryDirectory(dir=p) as tmp:
                out = Path(tmp)/FRAME
                rebuild(p, m, parent, out, vaes)
                if digest(out) != record["sha256"]:
                    raise ValueError(row["label"]+" 试恢复不一致，未清理。")
                # Require no-overwrite publication support on this filesystem.
                os.link(out, Path(tmp)/"probe")
        verified.append((p, record, stats))
    if not set(selected) <= plan_cleanup(root, spec).keys():
        raise ValueError("验证期间版本发生变化，未清理。")
    for p, record, stats in verified:
        control.check()
        if cache_stats(p) != stats or (verify and (fingerprint(p) != record["source"] or digest(p/FRAME) != record["sha256"])):
            raise ValueError("验证期间文件发生变化，未清理。")
        if not (p/MARK).exists():
            with tempfile.TemporaryDirectory(dir=p) as tmp:
                marker = Path(tmp)/MARK
                marker.write_text(json.dumps(record), "utf8")
                os.link(marker, p/MARK)
        if json.loads((p/MARK).read_text("utf8")) != record:
            raise ValueError("校验记录不一致，未清理。")
    model_management.throw_exception_if_processing_interrupted()
    for i, (p, record, stats) in enumerate(verified):
        control.check()
        model_management.throw_exception_if_processing_interrupted()
        report_stage("删除画面缓存", f"{p.parent.name}/{p.name}", i, len(verified))
        guard(p)
        if cache_stats(p) != stats or (verify and (digest(p/FRAME) != record["sha256"] or fingerprint(p) != record["source"])):
            raise ValueError("文件已变化，已停止清理。")
        control.remove(p/FRAME)


# A graph or replayed history cannot authorize deletion. Only the local POST
# issues a short-lived single-use ticket, bound to the exact selected keys.
_jobs = {}
_running = {}
_jobs_lock = threading.Lock()


def ticket(*args):
    now = time.monotonic()
    with _jobs_lock:
        for key in list(_jobs):
            if _jobs[key][0] < now:
                del _jobs[key]
        if len(_jobs) >= 64:
            raise ValueError("缓存请求过多，请稍后再试。")
        key = secrets.token_hex(24)
        _jobs[key] = (now+600, args, CleanupControl() if len(args)>1 else None)
    return {"ticket": key}


def cancel_cleanup(key):
    # Do not wait on project_lock: the running decode already owns it.
    with _jobs_lock:
        control = _running.get(key) or _jobs.get(key, (None, None, None))[2]
        if control is None:
            return {"cancelled": False}
        return control.cancel()


class FrameCache:
    DEV_ONLY = True
    CATEGORY = "Tela/导演台"
    OUTPUT_NODE = True
    FUNCTION = "run"
    RETURN_TYPES = ()

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"ticket": ("STRING", {"dynamicPrompts": False})}}

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def run(self, ticket):
        from . import project_lock, project_dir
        with project_lock:
            with _jobs_lock:
                expires, args, control = _jobs.pop(ticket, (0, (), None))
                if expires < time.monotonic():
                    raise ValueError("缓存请求已过期，请重新操作。")
                if control:
                    _running[ticket] = control
            message = "缓存处理完成"
            try:
                if control:
                    spec, selected, *mode = args
                    clean(project_dir(spec["project"]), spec, selected, *mode, control=control)
                else:
                    ensure_many(args[0])
            except Cancelled:
                message = f"已取消清理，已删除 {control.removed} 份画面缓存。"
            finally:
                with _jobs_lock:
                    _running.pop(ticket, None)
        return {"ui": {"text": [message]}, "result": ()}
