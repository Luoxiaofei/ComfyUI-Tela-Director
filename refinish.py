"""Queue-only, non-destructive finishing from a version's original AV."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import tempfile
import time

import folder_paths
import nodes
import numpy as np
from comfy import model_management
from safetensors import safe_open

from . import media
from .finish_extension import finish_extension
from .plan import check_join, identifier, integer
from .segment import ENGINE


def decode(source, meta, vaes=None):
    name = meta["models"]["video_vae"].replace("\\", "/")
    candidates = folder_paths.get_filename_list("vae")
    vae_name = next((v for v in candidates if v.replace("\\", "/") == name), None)
    if not vae_name:
        raise ValueError(f"找不到原版本使用的视频 VAE：{name}。请恢复模型后重试。")
    with safe_open(source / "av.safetensors", framework="pt", device="cpu") as f:
        if (f.metadata() or {}).get("engine") != ENGINE or not {"video", "audio", "pcm"} <= set(f.keys()):
            raise ValueError("原始 AV 不完整或引擎不兼容。")
        video = f.get_tensor("video")
    if vaes is None:
        vaes = {}
    if vae_name not in vaes:
        vaes.clear()
        vaes[vae_name] = nodes.VAELoader().load_vae(vae_name)[0]
    vae = vaes[vae_name]
    return nodes.VAEDecode().decode(vae, {"samples":video})[0].detach().cpu()


def refinish(root, shot, version, options, report):
    from . import catalog, existing, info, save_json
    check_join(options, shot)
    identifier(shot)
    if not integer(version, "原版本"):
        raise ValueError("请指定实际版本。")
    db = catalog(root)
    source = existing(db, shot, version)
    meta = info(source)
    if (meta.get("engine") != ENGINE or not meta.get("parent") or
            not (source / "av.safetensors").is_file()):
        raise ValueError("仅支持保留完整原始 AV 的续拍版本。")
    parent_id, parent_version = meta["parent"]
    if not re.fullmatch(r"v[0-9]+", parent_version) or not int(parent_version[1:]):
        raise ValueError("原续拍来源版本无效。")
    parent = existing(db, identifier(parent_id), int(parent_version[1:]))
    for path in (source, parent):
        if path.resolve() != root.resolve() / "shots" / path.parent.name / path.name:
            raise ValueError("不处理链接目录。")
    n, h, w = (meta[k] for k in ("frames", "height", "width"))
    if np.load(source / "audio.npy", mmap_mode="r").shape != (1, 2, n*media.PER_FRAME):
        raise ValueError("原版本音频长度异常。")
    from .maintenance import ensure
    ensure(parent)
    old, _ = media.tail(parent)
    if tuple(old.shape[1:]) != (h,w,3):
        raise ValueError("原来源与本镜尺寸不一致。")
    base = source.parent
    number = max(db[shot])+1
    dest = base / f"v{number:04}"
    started = time.monotonic()
    report("重新解码原始 AV", shot)
    frames = decode(source, meta)
    if tuple(frames.shape) != (n+media.OVERLAP,h,w,3):
        raise ValueError("AV 解码尺寸或历史帧数不匹配。")
    model_management.throw_exception_if_processing_interrupted()
    report("处理画面接缝", shot)
    result = finish_extension(old, frames[media.OVERLAP:], **options)
    del frames
    with tempfile.TemporaryDirectory(dir=base) as tmp:
        stage = Path(tmp)/"take"
        stage.mkdir()
        media.write_frames(stage/"frames.npy", result)
        del result
        for name in ("av.safetensors", "audio.npy", "seam.npy"):
            if name == "seam.npy" and not (source/name).exists():
                continue
            shutil.copyfile(source/name, stage/name)
        report("保存接缝版", shot)
        media.export_mp4([stage], stage/"shot.mp4")
        key = json.dumps(["refinish-v1",shot,version,options],sort_keys=True)
        meta.update(version=number, operation="refinish", derived_from=source.name,
                    generation_origin=meta.get("generation_origin",source.name),
                    render_seconds=0, total_seconds=round(time.monotonic()-started,3),
                    signature=hashlib.sha256(key.encode()).hexdigest(),
                    render_options={**meta.get("render_options",{}), **options})
        save_json(stage/"take.json",meta)
        model_management.throw_exception_if_processing_interrupted()
        stage.rename(dest)
    return dest


class Refinish:
    DEV_ONLY = True
    CATEGORY = "Tela/导演台"
    OUTPUT_NODE = True
    RETURN_TYPES = ()
    FUNCTION = "run"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required":{"request":("STRING", {"dynamicPrompts":False})}}

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def run(self, request):
        from . import project_dir, project_lock, report_stage
        data = json.loads(request)
        with project_lock:
            path = refinish(project_dir(data["project"]), data["shot"], data["version"],
                            data["options"], report_stage)
            report_stage(f"已保存接缝版 {path.name}", data["shot"])
        return {"ui":{"text":[path.name]},"result":()}
