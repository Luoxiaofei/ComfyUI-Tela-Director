"""Queue-only, non-destructive multi-face FaceFix using Mie-Tela 0.26.1 H3 Canvas."""
import base64
import hashlib
import io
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
from PIL import Image, ImageDraw
import torch
import torch.nn.functional as F
from comfy import model_management

from . import media, segment
from .plan import identifier, input_path, integer

LOG = logging.getLogger(__name__)
TRACK_COLORS = [
    (46, 213, 115),   # #1 green
    (56, 189, 248),   # #2 cyan
    (251, 191, 36),   # #3 amber
    (244, 114, 182),  # #4 pink
]
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp"}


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


def _detect_frame(frame_np, detector, confidence=0.35, detect_size=960, min_face=18):
    h, w = frame_np.shape[:2]
    scale = min(1.0, detect_size / max(h, w))
    t = torch.from_numpy(frame_np.copy()).float().div_(255.0)
    if scale < 1.0:
        sh, sw = max(1, round(h * scale)), max(1, round(w * scale))
        small = F.interpolate(t[None].movedim(-1, 1), size=(sh, sw), mode="area").movedim(1, -1)
    else:
        sh, sw = h, w
        small = t[None]
    segments = detector.detect(small, confidence, 0, 1.0)[1]
    sx, sy = w / sw, h / sh
    dets = []
    for seg in segments:
        x1, y1, x2, y2 = np.clip(np.asarray(seg.bbox, dtype=float), 0, [sw, sh, sw, sh]) * [sx, sy, sx, sy]
        bw, bh = x2 - x1, y2 - y1
        conf = float(np.asarray(seg.confidence).item())
        if conf >= confidence and min(bw, bh) >= min_face:
            dets.append((np.array([(x1 + x2) / 2.0, (y1 + y2) / 2.0, bw, bh], dtype=float), conf))
    return dets


def _box_iou_and_dist(a, b):
    x, y, w, h = a
    u, v, s, t = b
    dx = max(0.0, min(x + w / 2, u + s / 2) - max(x - w / 2, u - s / 2))
    dy = max(0.0, min(y + h / 2, v + t / 2) - max(y - h / 2, v - t / 2))
    inter = dx * dy
    union = w * h + s * t - inter
    iou = inter / union if union > 0 else 0.0
    dist = math.hypot(x - u, y - v)
    return iou, dist


def track_faces(arr, detector, confidence=0.35, min_face=18, max_gap=4, smoothing=5, sample_step=1):
    """Track one or more continuous faces across frames, sorted left-to-right."""
    n, h, w = arr.shape[:3]
    step = max(1, int(sample_step))
    indices = list(range(0, n, step))
    if indices and indices[-1] != n - 1 and n > 1 and step > 1:
        indices.append(n - 1)
    gap_limit = max_gap if step == 1 else max(step * 2, max_gap)
    tracks = []  # each: {"boxes": {frame_idx: np.ndarray}, "last_frame": int, "confs": list}

    for frame_idx in indices:
        model_management.throw_exception_if_processing_interrupted()
        dets = _detect_frame(arr[frame_idx], detector, confidence=confidence, min_face=min_face)
        # Candidate matching pairs sorted best-first (greedy unique assignment).
        pairs = []
        for ti, tr in enumerate(tracks):
            if frame_idx - tr["last_frame"] > gap_limit:
                continue
            last_box = tr["boxes"][tr["last_frame"]]
            lw, lh = last_box[2], last_box[3]
            for di, (box, conf) in enumerate(dets):
                bw, bh = box[2], box[3]
                if max(lw / bw, bw / lw, lh / bh, bh / lh) >= 1.85:
                    continue
                iou, dist = _box_iou_and_dist(last_box, box)
                ref = max(lw, lh, bw, bh)
                if iou > 0.10 or dist < 0.85 * ref:
                    score = iou - 0.1 * (dist / max(ref, 1.0))
                    pairs.append((score, ti, di))
        pairs.sort(key=lambda x: x[0], reverse=True)
        used_tracks, used_dets = set(), set()
        for _score, ti, di in pairs:
            if ti in used_tracks or di in used_dets:
                continue
            used_tracks.add(ti)
            used_dets.add(di)
            box, conf = dets[di]
            tracks[ti]["boxes"][frame_idx] = box
            tracks[ti]["last_frame"] = frame_idx
            tracks[ti]["confs"].append(conf)
        for di, (box, conf) in enumerate(dets):
            if di in used_dets:
                continue
            tracks.append({"boxes": {frame_idx: box}, "last_frame": frame_idx, "confs": [conf]})

    min_hits = 1 if len(indices) <= 1 else max(2, int(len(indices) * 0.15))
    surviving = [tr for tr in tracks if len(tr["boxes"]) >= min_hits]

    # Sort left-to-right by median center X.
    surviving.sort(key=lambda tr: float(np.median([b[0] for b in tr["boxes"].values()])))

    result = []
    radius = max(0, int(smoothing) // 2)
    for idx, tr in enumerate(surviving, 1):
        boxes_map = tr["boxes"]
        all_boxes = np.stack(list(boxes_map.values()), axis=0)
        med = np.median(all_boxes, axis=0)
        cx, cy, bw, bh = (float(med[0]), float(med[1]), float(med[2]), float(med[3]))
        pos_label = "左侧" if cx < w * 0.38 else ("右侧" if cx > w * 0.62 else "中间")
        avg_conf = float(np.mean(tr["confs"]))
        hits = len(boxes_map)
        sorted_frames = sorted(boxes_map.keys())
        best_frame = max(sorted_frames, key=lambda f: float(np.dot(boxes_map[f][2:], [0.5, 0.5])))
        color = TRACK_COLORS[(idx - 1) % len(TRACK_COLORS)]

        entry = dict(
            id=idx,
            cx=cx,
            cy=cy,
            bw=round(bw),
            bh=round(bh),
            avg_conf=round(avg_conf, 3),
            hits=hits,
            total_frames=n,
            coverage=round(hits / max(len(indices), 1), 3),
            first_frame=sorted_frames[0],
            last_frame=sorted_frames[-1],
            best_frame=best_frame,
            pos_label=pos_label,
            color="#%02x%02x%02x" % color,
            rgb_color=color,
            raw_boxes=boxes_map,
        )

        if step == 1:
            path = [None] * n
            for fi in sorted_frames:
                path[fi] = boxes_map[fi]
            # Linearly interpolate missed frames within max_gap.
            for a, b in zip(sorted_frames, sorted_frames[1:]):
                if 1 < b - a <= max_gap + 1:
                    ba, bb = boxes_map[a], boxes_map[b]
                    for fi in range(a + 1, b):
                        t = (fi - a) / (b - a)
                        path[fi] = ba * (1.0 - t) + bb * t
            # Temporal moving-average smoothing.
            if radius > 0:
                smoothed = []
                for fi in range(n):
                    if path[fi] is None:
                        smoothed.append(None)
                    else:
                        window = [path[j] for j in range(max(0, fi - radius), min(n, fi + radius + 1)) if path[j] is not None]
                        smoothed.append(np.mean(window, axis=0))
                path = smoothed
            entry["path"] = path

        result.append(entry)
    return result


def render_preview_data_url(arr, tracks):
    """Render a JPEG data URL showing the best frame with numbered bounding boxes."""
    if not tracks:
        return "", 0
    candidate_frames = sorted({f for t in tracks for f in t["raw_boxes"].keys()})
    best_idx = max(candidate_frames, key=lambda f: sum(1 for t in tracks if f in t["raw_boxes"])) if candidate_frames else 0
    h, w = arr.shape[1:3]
    im = Image.fromarray(np.ascontiguousarray(arr[best_idx])).convert("RGB")
    draw = ImageDraw.Draw(im)
    line_w = max(2, round(max(w, h) / 220))
    for t in tracks:
        box = t["raw_boxes"].get(best_idx)
        if box is None:
            continue
        cx, cy, bw, bh = box
        x1 = max(0, round(cx - bw / 2))
        y1 = max(0, round(cy - bh / 2))
        x2 = min(w - 1, round(cx + bw / 2))
        y2 = min(h - 1, round(cy + bh / 2))
        color = t["rgb_color"]
        draw.rectangle([x1, y1, x2, y2], outline=color, width=line_w)
        label = f"#{t['id']}"
        try:
            bbox_t = draw.textbbox((0, 0), label)
            tw, th = bbox_t[2] - bbox_t[0], bbox_t[3] - bbox_t[1]
        except Exception:
            tw, th = len(label) * 8, 12
        pad = 5
        bx1 = x1
        by1 = max(0, y1 - th - pad * 2)
        bx2 = min(w - 1, bx1 + tw + pad * 2)
        by2 = by1 + th + pad * 2
        draw.rectangle([bx1, by1, bx2, by2], fill=color)
        draw.text((bx1 + pad, by1 + pad), label, fill=(10, 14, 18))

    max_edge = 540
    if max(w, h) > max_edge:
        scale = max_edge / max(w, h)
        im = im.resize((max(1, round(w * scale)), max(1, round(h * scale))), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=84)
    encoded = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/jpeg;base64,{encoded}", int(best_idx)


def candidate_pictures(meta):
    base = list(meta.get("pictures") or [])
    seen = set(base)
    input_root = Path(folder_paths.get_input_directory()).resolve()
    folders = []
    for rel in base:
        parent = Path(rel).parent
        if str(parent) not in (".", ""):
            folder = (input_root / parent).resolve()
            if folder.is_relative_to(input_root) and folder.is_dir() and folder not in folders:
                folders.append(folder)
    extras = []
    for folder in folders:
        for p in sorted(folder.iterdir()):
            if p.is_file() and p.suffix.lower() in IMAGE_EXTS:
                rel = p.relative_to(input_root).as_posix()
                if rel not in seen:
                    seen.add(rel)
                    extras.append(rel)
    return (base + extras)[:60]


def _build_track_mask_and_weights(path, h, w, margin=0.10):
    n = len(path)
    mask = torch.zeros((n, h, w), dtype=torch.float32)
    valid = [False] * n
    for i, box in enumerate(path):
        if box is None:
            continue
        x, y, bw, bh = box
        rx, ry = bw * (0.5 + margin), bh * (0.5 + margin)
        a, b = max(0, int(x - rx)), max(0, int(y - ry))
        c, d = min(w, math.ceil(x + rx)), min(h, math.ceil(y + ry))
        if c <= a or d <= b:
            continue
        yy, xx = np.ogrid[b:d, a:c]
        ell = np.clip((1.0 - ((yy - y) / ry) ** 2 - ((xx - x) / rx) ** 2) * 4.0, 0.0, 1.0).astype(np.float32)
        mask[i, b:d, a:c] = torch.from_numpy(ell)
        valid[i] = True
    weights = [float(ok) for ok in valid]
    for i, ok in enumerate(valid):
        if not ok:
            for j in range(max(0, i - 2), min(n, i + 3)):
                weights[j] = min(weights[j], abs(i - j) / 3.0)
    return mask, tuple(weights)


def _blend_repaired(base_frames, repaired_frames, weights):
    if all(w == 1.0 for w in weights):
        return repaired_frames
    out = torch.empty_like(base_frames)
    for i, w in enumerate(weights):
        if w <= 0.0:
            out[i].copy_(base_frames[i])
        elif w >= 1.0:
            out[i].copy_(repaired_frames[i])
        else:
            torch.lerp(base_frames[i], repaired_frames[i], w, out=out[i])
    return out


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
    from . import catalog, existing, info, maintenance, project_dir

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
    maintenance.ensure(source)
    arr = np.load(source / "frames.npy", mmap_mode="r")
    n = int(arr.shape[0])
    sample_step = max(1, n // 24)
    detector = load_detector(detector_model)
    tracks = track_faces(arr, detector, confidence=0.35, min_face=18, sample_step=sample_step)
    preview_url, preview_frame = render_preview_data_url(arr, tracks)
    faces_summary = [
        dict(
            id=t["id"],
            pos_label=t["pos_label"],
            bw=t["bw"],
            bh=t["bh"],
            avg_conf=t["avg_conf"],
            coverage=t["coverage"],
            color=t["color"],
        )
        for t in tracks
    ]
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
        pictures=candidate_pictures(meta),
        faces=faces_summary,
        preview_image=preview_url,
        preview_frame=preview_frame,
    )


def _normalize_targets(data):
    raw_targets = data.get("targets")
    if raw_targets is None:
        return [dict(
            face_id=1,
            portrait=(data.get("portrait") or "").strip(),
            denoise=float(data.get("denoise", 0.30)),
        )]
    if not isinstance(raw_targets, list) or not raw_targets:
        raise ValueError("请至少勾选一位要修复的人物。")
    cleaned = []
    seen = set()
    for item in raw_targets:
        if not isinstance(item, dict):
            raise ValueError("修脸目标参数格式错误。")
        face_id = int(item.get("face_id", 0))
        if face_id < 1:
            raise ValueError(f"无效的人物编号：{face_id}")
        if face_id in seen:
            continue
        seen.add(face_id)
        denoise = float(item.get("denoise", 0.30))
        if not (0.05 <= denoise <= 0.85):
            raise ValueError(f"人物 #{face_id} 重绘强度须在 0.05 到 0.85 之间。")
        portrait = (item.get("portrait") or "").strip()
        if portrait:
            input_path(Path(folder_paths.get_input_directory()), portrait)
        cleaned.append(dict(face_id=face_id, portrait=portrait, denoise=denoise))
    return cleaned


def run_facefix(data, report):
    from . import catalog, existing, info, preview_settings, project_dir, save_json
    from .maintenance import ensure

    reg = nodes.NODE_CLASS_MAPPINGS
    for req_node in ("MieTelaH3Canvas", "MieTelaRef2VASamplerV2"):
        if req_node not in reg:
            raise ValueError("缺少 Mie-Tela 0.26.1 修脸节点，请更新 ComfyUI-Mie-Tela 至 0.26.1 并重启 ComfyUI。")

    project = identifier(data["project"])
    shot = identifier(data["shot"])
    version = integer(data["version"], "原版本")
    if not version:
        raise ValueError("请指定具体的镜头版本。")
    targets = _normalize_targets(data)
    models = yolo_bbox_models()
    if not models:
        raise ValueError("未找到人脸检测模型，请将 face_yolov8n.pt 或 face_yolov8m.pt 放入 ComfyUI/models/ultralytics/bbox/。")
    detector_model = data.get("detector_model", "") or next((m for m in models if "yolov8m" in m.lower()), models[0])
    facefix_mp = float(data.get("facefix_megapixels", 1.25))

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
    report("多人人脸检测跟踪", shot)
    arr = np.load(source / "frames.npy", mmap_mode="r")
    if tuple(arr.shape) != (n, h, w, 3):
        raise ValueError("原版本画面母版尺寸异常。")
    detector = load_detector(detector_model)
    tracks = track_faces(arr, detector, confidence=0.35, min_face=18, sample_step=1)
    tracks_by_id = {t["id"]: t for t in tracks}
    for t in targets:
        if t["face_id"] not in tracks_by_id:
            raise ValueError(f"未找到人物 #{t['face_id']} 的连续人脸轨迹，请重新打开修脸窗口核对。")

    working = torch.from_numpy(arr.copy()).float().div_(255.0)
    del arr
    seed = int((meta.get("shot_plan") or {}).get("seed", 66))
    low_vram = segment.is_low_vram()

    for idx, t in enumerate(targets, 1):
        model_management.throw_exception_if_processing_interrupted()
        face_id = t["face_id"]
        t_denoise = t["denoise"]
        t_portrait = t["portrait"]
        report(f"局部修脸 #{face_id} ({idx}/{len(targets)})", shot)
        mask, weights = _build_track_mask_and_weights(tracks_by_id[face_id]["path"], h, w, margin=0.10)
        canvas = reg["MieTelaH3Canvas"].execute(
            source=working,
            mask=mask,
            denoise=t_denoise,
            diff_diffusion="auto",
            facefix=True,
            invert=False,
            grow=2,
            feather=4,
            frame_policy="Pad Last Frame & Trim",
            facefix_megapixels=facefix_mp,
        ).args[0]

        refs = {"canvas": canvas}
        if t_portrait:
            portrait_img = load_portrait(t_portrait, max_mp=1.0)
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

        opts = {"attention_mode": "spark", "residency_policy": "Release After Run"}
        if low_vram:
            opts["custom_vram_budget"] = "4800mb"
            segment._release_comfy_vram()
            segment._fit_low_vram_budget(opts, continuation=False, user_options=None)
        elif torch.cuda.is_available() and torch.cuda.get_device_properties(torch.cuda.current_device()).total_memory <= 12 * 1024**3:
            opts["custom_vram_budget"] = "8gb"

        sampler_out = reg["MieTelaRef2VASamplerV2"].execute(
            model=model,
            prompt=prompt,
            start_from="empty latent",
            seed=seed + idx - 1,
            steps=6,
            sampler="pika_6",
            denoise=1.0,
            references=refs,
            options=opts,
            audio_mode="none",
        ).args
        repaired = sampler_out[2]
        if not isinstance(repaired, torch.Tensor):
            msg = getattr(repaired, "message", None) or f"采样器未返回修脸画面（{type(repaired).__name__}）。"
            raise RuntimeError(msg)
        repaired = repaired.detach().cpu()

        if tuple(repaired.shape) != (n, h, w, 3):
            raise ValueError(f"修脸输出尺寸不匹配：{tuple(repaired.shape)} != {(n, h, w, 3)}")

        model_management.throw_exception_if_processing_interrupted()
        report(f"混合贴回 #{face_id} ({idx}/{len(targets)})", shot)
        working = _blend_repaired(working, repaired, weights)
        del repaired, mask, canvas
        if low_vram:
            segment._release_comfy_vram()

    base = source.parent
    number = max(db[shot]) + 1
    dest = base / f"v{number:04}"
    with tempfile.TemporaryDirectory(dir=base) as tmp:
        stage = Path(tmp) / "take"
        stage.mkdir()
        media.write_frames(stage / "frames.npy", working)
        del working
        for fname in ("audio.npy", "seam.npy", "av.safetensors"):
            if (source / fname).is_file():
                shutil.copyfile(source / fname, stage / fname)
        report("保存修脸版", shot)
        media.export_mp4([stage], stage / "shot.mp4")
        ff_opts = dict(
            targets=targets,
            detector_model=detector_model,
            facefix_megapixels=facefix_mp,
        )
        key = json.dumps(["facefix-v2", shot, version, ff_opts], sort_keys=True)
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
