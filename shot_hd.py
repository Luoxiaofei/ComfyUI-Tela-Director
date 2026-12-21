"""Separate 2x deliverables. No sampling, take creation, or edits to master data."""
import json
import shutil
import subprocess
import tempfile
from pathlib import Path
from fractions import Fraction

from comfy import model_management
from . import media, upscale
from .plan import identifier, integer

FILE = "shot_2x.mp4"


def check_movie(path, meta):
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries",
         "stream=codec_type,width,height,nb_frames,avg_frame_rate,duration",
         "-of", "json", str(path)], capture_output=True, timeout=30)
    try:
        streams = json.loads(result.stdout)["streams"]
        v = next(s for s in streams if s["codec_type"] == "video")
        a = next(s for s in streams if s["codec_type"] == "audio")
        if (not result.returncode and v["width"] == meta["width"]*2
                and v["height"] == meta["height"]*2 and int(v["nb_frames"]) == meta["frames"]
                and Fraction(v["avg_frame_rate"]) == media.FPS
                and abs(float(a["duration"]) - meta["frames"]/media.FPS) < .05):
            return
    except (ValueError, KeyError, StopIteration, ZeroDivisionError, TypeError):
        pass
    raise ValueError(f"{path} 高清视频校验失败。请检查文件，已有文件不会被覆盖。")


def resolve(data, *, pinned=False):
    from . import catalog, complete, info, latest_generated, project_dir
    root = project_dir(data["project"])
    db = catalog(root)
    if not isinstance(data["shots"], list) or not data["shots"]:
        raise ValueError("请先在「勾选镜头」中选择需要分别放大的镜头。")
    if not shutil.which("ffprobe"):
        raise ValueError("高清文件校验需要 ffprobe，请检查 FFmpeg 安装。")
    rows = []
    seen = set()
    for item in data["shots"]:
        sid = identifier(item["id"])
        version = integer(item["take"], "采用版本")
        if pinned and not version:
            raise ValueError("请重新预览并确认实际版本。")
        versions = db.get(sid, {})
        version = version or latest_generated(versions)
        if (sid,version) in seen:
            continue
        seen.add((sid,version))
        path = versions.get(version)
        if path is None:
            raise ValueError(f"{sid}：未找到采用版本，请先生成或重新选版。")
        if path.resolve() != root.resolve()/"shots"/sid/path.name:
            raise ValueError("不向链接目录写入高清文件。")
        meta = info(path)
        movie = path/FILE
        if movie.is_symlink():
            raise ValueError(f"{sid}：不能使用链接文件。")
        if movie.exists():
            check_movie(movie, meta)
            op = "已有高清 · 跳过"
        elif not complete(path):
            raise ValueError(f"{sid}/{path.name}：缺少画面或音频母版。")
        else:
            op = "放大"
        rows.append((dict(id=sid,take=version,version=path.name,operation=op,
                          title=(meta.get("shot_plan") or {}).get("title",""),
                          size=f"{meta['width']*2}×{meta['height']*2}"),path,meta))
    return rows


def preview(data):
    return [row for row,_,_ in resolve(data)]


class ShotHD:
    CATEGORY = "Tela/导演台"
    DEV_ONLY = True
    OUTPUT_NODE = True
    FUNCTION = "run"
    RETURN_TYPES = ()

    @classmethod
    def INPUT_TYPES(cls):
        return {"required":{"request":("STRING",{"dynamicPrompts":False})}}

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def run(self, request):
        from . import project_lock, report_stage, maintenance
        with project_lock:
            rows = resolve(json.loads(request), pinned=True)
            maintenance.ensure_many(path for row,path,_ in rows if row["operation"] == "放大")
            enhance = None
            saved = 0
            for i,(row,path,meta) in enumerate(rows):
                model_management.throw_exception_if_processing_interrupted()
                if row["operation"] != "放大":
                    continue
                report_stage("单镜高清放大",row["id"]+" "+row["version"],i,len(rows))
                if enhance is None:
                    enhance = upscale.load()
                with tempfile.TemporaryDirectory(dir=path) as tmp:
                    out = Path(tmp)/FILE
                    media.export_mp4([path],out,upscale=enhance)
                    check_movie(out,meta)
                    model_management.throw_exception_if_processing_interrupted()
                    if (path/FILE).exists():
                        raise FileExistsError(f"{path/FILE} 已存在，请重新核对。")
                    out.rename(path/FILE)
                saved += 1
            msg = f"已保存 {saved} 个高清单镜，跳过 {len(rows)-saved} 个"
            report_stage(msg)
            return {"ui":{"text":[msg]},"result":()}
