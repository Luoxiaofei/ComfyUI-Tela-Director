"""Queue-only, non-destructive per-shot FaceFix using Mie-Tela 0.26.1 H3 Canvas & Face Detection."""
import hashlib
import json
import logging
import math
from pathlib import Path
import shutil
import tempfile
import time
from types import SimpleNamespace

import folder_paths
import nodes
import numpy as np
import torch
import torch.nn.functional as F
from comfy import model_management

from . import media
from .plan import identifier, input_path, integer

LOG = logging.getLogger(__name__)


def yolo_bbox_models():
    root = Path(folder_paths.models_dir) / "ultralytics" / "bbox"
    if not root.is_dir():
        return []
    return sorted(
        p.relative_to(root).as_posix()
        for p in root.rglob("*")
        if p.is_file() and p.suffix.lower() in (".pt", ".pth", ".onnx", ".safetensors")
    )


class _YoloBBoxAdapter:
    """Fallback BBOX_DETECTOR adapter when ComfyUI-Impact-Subpack is not installed."""

    def __init__(self, model_path):
        try:
            from ultralytics import YOLO
        except ImportError as exc:
            raise ValueError(
                "未安装 ultralytics 或 ComfyUI-Impact-Subpack，无法运行自动人脸检测。"
            ) from exc
        self._model = YOLO(str(model_path))

    def detect(self, image, threshold, dilation, crop_factor):
        frame = image[0].detach().cpu().clamp(0, 1).mul(255).round().byte().numpy()
        # Ultralytics accepts BGR numpy arrays when passed directly.
        bgr = frame[..., ::-1].copy()
        results = self._model.predict(bgr, conf=float(threshold), verbose=False)
        segments = []
        if results and results[0].boxes is not None:
            boxes = results[0].boxes
            xyxy = boxes.xyxy.detach().cpu().numpy()
            confs = boxes.conf.detach().cpu().numpy()
            for box, conf in zip(xyxy, confs):
                segments.append(SimpleNamespace(bbox=box.tolist(), confidence=float(conf)))
        return frame.shape[:2], segments


def load_detector(model_name):
    root = (Path(folder_paths.models_dir) / "ultralytics" / "bbox").resolve()
    rel = model_name[len("bbox/"):] if model_name.startswith("bbox/") else model_name
    target = (root / rel).resolve()
    if not target.is_relative_to(root) or not target.is_file():
        raise ValueError(f"找不到人脸检测模型：models/ultralytics/bbox/{rel}")
    provider = nodes.NODE_CLASS_MAPPINGS.get("UltralyticsDetectorProvider")
    if provider is not None:
        try:
            inst = provider()
            fn = getattr(inst, getattr(provider, "FUNCTION", "doit"))
            out = fn(model_name=f"bbox/{rel}")
            return out[0]
        except Exception as exc:
            LOG.info("[Tela Director] UltralyticsDetectorProvider 回退到原生 YOLO：%s", exc)
    return _YoloBBoxAdapter(target)


def load_portrait(rel_path, max_mp=1.0):
    if not rel_path:
        return None
    full = input_path(Path(folder_paths.get_input_directory()), rel_path)
    img = nodes.NODE_CLASS_MAPPINGS["LoadImage"]().load_image(str(full))[0]
    if img.ndim != 4 or len(img) != 1:
        raise ValueError("人物参考图请使用静态单张图像。")
    h, w = img.shape[1], img.shape[2]
    target_px = max_mp * 1_000_000
    if h * w > target_px * 1.05:
        scale = math.sqrt(target_px / (h * w))
        nh = max(32, int(round(h * scale / 16)) * 16)
        nw = max(32, int(round(w * scale / 16)) * 16)
        img = F.interpolate(img.movedim(-1, 1), size=(nh, nw), mode="area").movedim(1, -1)
    return img


def preview(data):
    from . import catalog, existing, info, project_dir

    project = identifier(data["project"])
    shot = identifier(data["shot"])
    version = integer(data["version"], "原版本")
    if not version:
        raise ValueError("请指定具体的镜头版本。")
    denoise = float(data.get("denoise", 0.30))
    if not (0.05 <= denoise <= 0.85):
        raise ValueError("修脸重绘强度须在 0.05 到 0.85 之间。")
    detector_model = data.get("detector_model", "")
    models = yolo_bbox_models()
    if not models:
        raise ValueError("未找到人脸检测模型，请将 face_yolov8n.pt 或 face_yolov8m.pt 放入 ComfyUI/models/ultralytics/bbox/。")
    if not detector_model:
        detector_model = next((m for m in models if "yolov8m" in m.lower()), models[0])
    portrait = (data.get("portrait") or "").strip()
    if portrait:
        input_path(Path(folder_paths.get_input_directory()), portrait)
    root = project_dir(project)
    db = catalog(root)
    source = existing(db, shot, version)
    meta = info(source)
    return dict(
        project=project,
        shot=shot,
        version=version,
        version_name=source.name,
        frames=meta["frames"],
        size=f"{meta['width']}×{meta['height']}",
        denoise=denoise,
        portrait=portrait,
        detector_model=detector_model,
        facefix_megapixels=float(data.get("facefix_megapixels", 1.25)),
        pictures=meta.get("pictures") or [],
    )


def run_facefix(data, report):
    from . import catalog, existing, info, preview_settings, project_dir, save_json
    from .maintenance import ensure

    reg = nodes.NODE_CLASS_MAPPINGS
    for req_node in ("MieTelaFaceDetection", "MieTelaH3Canvas", "MieTelaFaceBlend", "MieTelaRef2VASamplerV2"):
        if req_node not in reg:
            raise ValueError("缺少 Mie-Tela 0.26.1 修脸节点，请更新 ComfyUI-Mie-Tela 至 0.26.1 并重启 ComfyUI。")

    plan = preview(data)
    project = plan["project"]
    shot = plan["shot"]
    version = plan["version"]
    denoise = plan["denoise"]
    portrait_rel = plan["portrait"]
    detector_model = plan["detector_model"]
    facefix_mp = plan["facefix_megapixels"]

    root = project_dir(project)
    db = catalog(root)
    source = existing(db, shot, version)
    meta = info(source)
    if source.resolve() != root.resolve() / "shots" / shot / source.name:
        raise ValueError("不处理链接目录。")

    n, h, w = meta["frames"], meta["height"], meta["width"]
    if w % 32 or h % 32:
        raise ValueError(f"FaceFix 需要宽高均为 32 的倍数，当前为 {w}×{h}。")

    model_cfg = data.get("models") or meta.get("models") or {}
    settings = preview_settings(model_cfg, data.get("loras") or [])
    model = {k: settings[k] for k in ("checkpoint", "text_encoder", "video_vae", "audio_vae")}
    model["lora_stack"] = settings.get("lora_stack")
    plato_key = settings.get("plato_key")
    if plato_key and plato_key != "none":
        model["plato_key"] = plato_key

    ensure(source)
    started = time.monotonic()
    report("人脸检测跟踪", shot)
    arr = np.load(source / "frames.npy", mmap_mode="r")
    if tuple(arr.shape) != (n, h, w, 3):
        raise ValueError("原版本画面母版尺寸异常。")
    frames_tensor = torch.from_numpy(arr.copy()).float().div_(255)
    del arr

    detector = load_detector(detector_model)
    mask, has_face, _preview_img, track = reg["MieTelaFaceDetection"].execute(
        source=frames_tensor, detector=detector, confidence=0.35, min_face=18,
    ).args
    if not has_face:
        raise ValueError(f"{shot}/{source.name} 未检测到可连续跟踪的单张人脸，已跳过采样。")

    model_management.throw_exception_if_processing_interrupted()
    report("局部修脸采样", shot)
    canvas = reg["MieTelaH3Canvas"].execute(
        source=frames_tensor,
        mask=mask,
        denoise=denoise,
        diff_diffusion="auto",
        facefix=True,
        invert=False,
        grow=2,
        feather=4,
        frame_policy="Pad Last Frame & Trim",
        facefix_megapixels=facefix_mp,
    ).args[0]

    refs = {"canvas": canvas}
    if portrait_rel:
        portrait_img = load_portrait(portrait_rel, max_mp=1.0)
        refs["reference_images"] = {"ref_image_0": portrait_img}
        prompt = (
            "Restore and refine the face of the person from <Picture 1>, "
            "keeping exact expression, lip sync, lighting, and camera angle."
        )
    else:
        prompt = (
            "Restore crisp, natural facial details while preserving exact expression, "
            "lip sync, lighting, and camera angle."
        )

    seed = int((meta.get("shot_plan") or {}).get("seed", 66))
    opts = {"attention_mode": "spark", "residency_policy": "Release After Run"}
    if torch.cuda.is_available() and torch.cuda.get_device_properties(torch.cuda.current_device()).total_memory <= 12 * 1024**3:
        opts["custom_vram_budget"] = "8gb"

    repaired = reg["MieTelaRef2VASamplerV2"].execute(
        model=model,
        prompt=prompt,
        start_from="empty latent",
        seed=seed,
        steps=6,
        sampler="pika_6",
        denoise=1.0,
        references=refs,
        options=opts,
        audio_mode="none",
    ).args[0]

    model_management.throw_exception_if_processing_interrupted()
    report("混合保护贴回", shot)
    blended = reg["MieTelaFaceBlend"].execute(track=track, images=repaired).args[0].detach().cpu()
    if tuple(blended.shape) != (n, h, w, 3):
        raise ValueError(f"修脸输出尺寸不匹配：{tuple(blended.shape)} != {(n, h, w, 3)}")

    base = source.parent
    number = max(db[shot]) + 1
    dest = base / f"v{number:04}"
    with tempfile.TemporaryDirectory(dir=base) as tmp:
        stage = Path(tmp) / "take"
        stage.mkdir()
        media.write_frames(stage / "frames.npy", blended)
        del blended, repaired, frames_tensor
        for fname in ("audio.npy", "seam.npy", "av.safetensors"):
            if (source / fname).is_file():
                shutil.copyfile(source / fname, stage / fname)
        report("保存修脸版", shot)
        media.export_mp4([stage], stage / "shot.mp4")
        ff_opts = dict(
            denoise=denoise,
            portrait=portrait_rel,
            detector_model=detector_model,
            facefix_megapixels=facefix_mp,
        )
        key = json.dumps(["facefix-v1", shot, version, ff_opts], sort_keys=True)
        new_meta = dict(meta)
        new_meta.update(
            version=number,
            operation="facefix",
            derived_from=source.name,
            generation_origin=meta.get("generation_origin", source.name),
            render_seconds=round(time.monotonic() - started, 3),
            total_seconds=round(time.monotonic() - started, 3),
            signature=hashlib.sha256(key.encode()).hexdigest(),
            facefix_options=ff_opts,
        )
        save_json(stage / "take.json", new_meta)
        model_management.throw_exception_if_processing_interrupted()
        stage.rename(dest)
    return dest


class ShotFaceFix:
    DEV_ONLY = True
    CATEGORY = "Tela/导演台"
    OUTPUT_NODE = True
    RETURN_TYPES = ()
    FUNCTION = "run"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"request": ("STRING", {"dynamicPrompts": False})}}

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def run(self, request):
        from . import project_lock, report_stage

        data = json.loads(request)
        with project_lock:
            path = run_facefix(data, report_stage)
            report_stage(f"已保存修脸版 {path.name}", data["shot"])
        return {"ui": {"text": [path.name]}, "result": ()}
