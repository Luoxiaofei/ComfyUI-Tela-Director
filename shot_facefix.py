"""Queue-only, non-destructive multi-face FaceFix (1x & 2x HD) using Mie-Tela 0.26.1 H3 Canvas."""
import base64
import hashlib
import io
import json
import logging
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace

import folder_paths
import cv2
import nodes
import numpy as np
from PIL import Image, ImageDraw
import torch
import torch.nn.functional as F
from comfy import model_management

from . import media, segment, shot_hd, upscale
from .plan import identifier, input_path, integer

LOG = logging.getLogger(__name__)
HD_FACEFIX_META = "shot_2x_facefix.json"
HD_BASE_FILE = "shot_2x_base.mp4"
RESTORE_EXTS = {".pth", ".safetensors", ".onnx"}
DEFAULT_CONF = 0.30
DEFAULT_MIN_FACE = 12
MAX_INTERP_GAP = 4
MAX_TRACK_GAP = 10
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


def _facerestore_dirs():
    candidates = [
        Path(folder_paths.models_dir) / "facerestore_models",
        Path(folder_paths.models_dir) / "face_restore",
    ]
    try:
        for p in folder_paths.get_folder_paths("upscale_models"):
            parent = Path(p).parent
            candidates.append(parent / "facerestore_models")
            candidates.append(parent / "face_restore")
    except Exception:
        pass
    seen = set()
    dirs = []
    for d in candidates:
        try:
            resolved = d.resolve()
        except OSError:
            continue
        if resolved in seen or not resolved.is_dir():
            continue
        seen.add(resolved)
        dirs.append(resolved)
    return dirs


def facerestore_models():
    seen = set()
    items = []
    for root in _facerestore_dirs():
        for p in sorted(root.rglob("*")):
            if p.is_file() and p.suffix.lower() in RESTORE_EXTS:
                rel = p.relative_to(root).as_posix()
                if rel not in seen:
                    seen.add(rel)
                    items.append(rel)
    return sorted(items)


def _resolve_facerestore_model(name):
    rel = (name or "").strip().replace("\\", "/")
    if not rel:
        raise ValueError("未指定人脸复原模型。")
    for root in _facerestore_dirs():
        target = (root / rel).resolve()
        if target.is_relative_to(root) and target.is_file() and target.suffix.lower() in RESTORE_EXTS:
            return target
    raise ValueError(
        f"找不到人脸复原模型：{rel}。请将 GFPGANv1.4.pth / RestoreFormer.pth / codeformer.onnx 放入 models/facerestore_models/ 目录。"
    )


def has_mvex():
    reg = nodes.NODE_CLASS_MAPPINGS
    return "MVEx_SubjectCrop" in reg and "MVEx_SubjectUncrop" in reg


def sam3_models():
    reg = nodes.NODE_CLASS_MAPPINGS
    if "SAM3_VideoTrack" not in reg or "SAM3_TrackToMask" not in reg:
        return []
    try:
        ckpts = folder_paths.get_filename_list("checkpoints")
    except Exception:
        return []
    return sorted(c for c in ckpts if "sam3" in c.lower())


def vosr2_models():
    reg = nodes.NODE_CLASS_MAPPINGS
    if "VOSR2ModelLoader" not in reg or "VOSR2Upscale" not in reg:
        return []
    roots = []
    try:
        roots.extend(folder_paths.get_folder_paths("vosr2"))
    except Exception:
        pass
    roots.append(str(Path(folder_paths.models_dir) / "vosr2"))
    try:
        for p in folder_paths.get_folder_paths("upscale_models"):
            roots.append(str(Path(p).parent / "vosr2"))
    except Exception:
        pass
    seen_dirs = set()
    found = set()
    for r in roots:
        try:
            d = Path(r).resolve()
        except OSError:
            continue
        if d in seen_dirs or not d.is_dir():
            continue
        seen_dirs.add(d)
        for child in d.iterdir():
            if child.is_dir() and (child / "args.json").is_file():
                found.add(child.name)
    return sorted(found)


def has_hd_facefix(take_path, meta):
    movie = take_path / shot_hd.FILE
    sidecar = take_path / HD_FACEFIX_META
    if not movie.is_file() or not sidecar.is_file():
        return False
    try:
        shot_hd.check_movie(movie, meta)
        return True
    except ValueError:
        return False


def _read_video_rgb_uint8(mp4_path, expected_frames, expected_h, expected_w):
    frame_bytes = expected_h * expected_w * 3
    cmd = [
        "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
        "-i", str(mp4_path), "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
    ]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if res.returncode:
        raise ValueError(f"读取高清视频失败：{res.stderr.decode('utf8', 'replace')[-500:]}")
    expected_total = expected_frames * frame_bytes
    raw = res.stdout
    if len(raw) != expected_total:
        actual_frames = len(raw) // frame_bytes if frame_bytes else 0
        raise ValueError(f"高清视频帧数或尺寸不匹配：期望 {expected_frames}×{expected_w}×{expected_h}，实得 {actual_frames} 帧。")
    return np.frombuffer(raw, dtype=np.uint8).reshape((expected_frames, expected_h, expected_w, 3)).copy()


def _write_temp_ffv1_mkv(frames_u8, out_mkv, width, height):
    cmd = [
        "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{width}x{height}", "-framerate", str(media.FPS),
        "-i", "pipe:0", "-c:v", "ffv1", "-pix_fmt", "bgr0", "-r", str(media.FPS), str(out_mkv),
    ]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
        try:
            for start in range(0, len(frames_u8), 4):
                model_management.throw_exception_if_processing_interrupted()
                proc.stdin.write(memoryview(np.ascontiguousarray(frames_u8[start:start + 4])).cast("B"))
            proc.stdin.close()
            stderr = proc.stderr.read().decode("utf8", "replace")
            if proc.wait():
                raise RuntimeError(f"写入临时无损画布失败：{stderr[-500:]}")
        except BaseException:
            proc.kill()
            raise


def _export_uint8_mp4(frames_u8, audio_path, out_mp4, width, height, seam_path=None):
    with tempfile.TemporaryDirectory(dir=out_mp4.parent) as tmp:
        audio_file = Path(tmp) / "audio.s16le"
        audio = np.load(audio_path, mmap_mode="r")
        if audio.shape != (1, 2, len(frames_u8) * media.PER_FRAME):
            raise ValueError(f"镜头音频长度不匹配：{audio_path}")
        stereo = audio[0].T
        if seam_path and seam_path.is_file():
            stereo = media.blend_audio(stereo, seam_path)
        with audio_file.open("wb") as track:
            for start in range(0, len(stereo), media.RATE):
                track.write(np.rint(np.clip(stereo[start:start + media.RATE], -1, 1) * 32767).astype("<i2").tobytes())
        movie = Path(tmp) / "movie.mp4"
        cmd = [
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
            "-s", f"{width}x{height}", "-framerate", str(media.FPS), "-i", "pipe:0",
            "-f", "s16le", "-ar", str(media.RATE), "-ac", "2", "-i", str(audio_file),
            "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
            "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-c:a", "aac", "-b:a", "192k",
            "-movflags", "+faststart", str(movie),
        ]
        with subprocess.Popen(cmd, stdin=subprocess.PIPE) as proc:
            try:
                for start in range(0, len(frames_u8), 4):
                    model_management.throw_exception_if_processing_interrupted()
                    proc.stdin.write(memoryview(np.ascontiguousarray(frames_u8[start:start + 4])).cast("B"))
                proc.stdin.close()
                if proc.wait():
                    raise RuntimeError("FFmpeg 导出修脸视频失败，请查看 ComfyUI 日志。")
            except BaseException:
                proc.kill()
                raise
        os.replace(movie, out_mp4)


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
        results = self._model.predict(bgr, conf=float(threshold), device="cpu", verbose=False)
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


def _detect_frame(frame_np, detector, confidence=DEFAULT_CONF, detect_size=960, min_face=DEFAULT_MIN_FACE):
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


def track_faces(
    arr,
    detector,
    confidence=DEFAULT_CONF,
    min_face=DEFAULT_MIN_FACE,
    max_gap=MAX_TRACK_GAP,
    interp_gap=MAX_INTERP_GAP,
    smoothing=5,
    sample_step=1,
):
    """Track one or more continuous faces across frames, sorted left-to-right."""
    n, h, w = arr.shape[:3]
    step = max(1, int(sample_step))
    indices = list(range(0, n, step))
    if indices and indices[-1] != n - 1 and n > 1 and step > 1:
        indices.append(n - 1)
    gap_limit = max_gap if step == 1 else max(step * 3, max_gap)
    tracks = []  # each: {"boxes": {frame_idx: np.ndarray}, "last_frame": int, "confs": list}

    for frame_idx in indices:
        model_management.throw_exception_if_processing_interrupted()
        dets = _detect_frame(arr[frame_idx], detector, confidence=confidence, min_face=min_face)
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
            # Only interpolate short occlusions (<= interp_gap frames); longer occlusions stay None
            # so masks never paint faces onto foreground swords/sleeves.
            for a, b in zip(sorted_frames, sorted_frames[1:]):
                if 1 < b - a <= interp_gap + 1:
                    ba, bb = boxes_map[a], boxes_map[b]
                    for fi in range(a + 1, b):
                        t = (fi - a) / (b - a)
                        path[fi] = ba * (1.0 - t) + bb * t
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
    """Render a JPEG data URL showing the best frame with numbered bounding boxes (and SAM3 mask overlay)."""
    if not tracks:
        return "", 0
    candidate_frames = sorted({f for t in tracks for f in t["raw_boxes"].keys()})
    best_idx = max(candidate_frames, key=lambda f: sum(1 for t in tracks if f in t["raw_boxes"])) if candidate_frames else 0
    h, w = arr.shape[1:3]
    base_rgb = np.ascontiguousarray(arr[best_idx]).copy()
    if any("sam_masks" in t for t in tracks):
        overlay = base_rgb.astype(np.float32)
        for t in tracks:
            sam_masks = t.get("sam_masks")
            fmap = t.get("sam_frame_map")
            if sam_masks is None or fmap is None or best_idx not in fmap:
                continue
            m = sam_masks[fmap[best_idx]]
            if m.shape != (h, w):
                m = cv2.resize(m.astype(np.uint8), (w, h), interpolation=cv2.INTER_NEAREST) > 0
            else:
                m = m > 0
            if np.any(m):
                c = np.asarray(t["rgb_color"], dtype=np.float32)
                overlay[m] = overlay[m] * 0.65 + c * 0.35
        base_rgb = np.rint(np.clip(overlay, 0.0, 255.0)).astype(np.uint8)
    im = Image.fromarray(base_rgb).convert("RGB")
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


def _unpack_sam3_objects(track_data):
    """Unpack SAM3 track_data['packed_masks'] into a CPU bool ndarray [N, N_obj, Hm, Wm]."""
    from comfy.ldm.sam3.tracker import unpack_masks

    packed = track_data.get("packed_masks")
    if packed is None:
        return np.zeros((int(track_data.get("n_frames", 0)), 0, 1, 1), dtype=bool)
    n_frames = packed.shape[0]
    chunks = []
    for i in range(n_frames):
        unpacked = unpack_masks(packed[i:i + 1].detach().cpu()).numpy().astype(bool)
        chunks.append(unpacked)
    return np.concatenate(chunks, axis=0)


def _track_faces_sam3(arr_u8, sam3_ckpt, prompt_text="face", bidirectional=True, sample_step=1, max_objects=4, threshold=0.45):
    """Track one or more faces with SAM3.1 (optional bidirectional forward+backward union)."""
    reg = nodes.NODE_CLASS_MAPPINGS
    for req in ("CheckpointLoaderSimple", "CLIPTextEncode", "SAM3_VideoTrack"):
        if req not in reg:
            raise ValueError("缺少 SAM3 节点，请确保 ComfyUI 已包含 SAM3_VideoTrack。")
    n, h, w = arr_u8.shape[:3]
    step = max(1, int(sample_step))
    indices = list(range(0, n, step))
    if indices and indices[-1] != n - 1 and n > 1 and step > 1:
        indices.append(n - 1)
    m_count = len(indices)

    max_edge = 1024
    scale = min(1.0, max_edge / max(h, w))
    sw = max(32, round(w * scale))
    sh = max(32, round(h * scale))
    frames_small = np.empty((m_count, sh, sw, 3), dtype=np.float32)
    for idx_i, fi in enumerate(indices):
        fr = np.ascontiguousarray(arr_u8[fi])
        if (sh, sw) != (h, w):
            fr = cv2.resize(fr, (sw, sh), interpolation=cv2.INTER_AREA)
        frames_small[idx_i] = fr.astype(np.float32) * (1.0 / 255.0)
    frames_t = torch.from_numpy(frames_small)

    sam3_model = None
    sam3_clip = None
    cond = None
    fwd = None
    bwd = None
    try:
        model_management.throw_exception_if_processing_interrupted()
        segment._release_comfy_vram()
        sam3_model, sam3_clip, _ = reg["CheckpointLoaderSimple"]().load_checkpoint(sam3_ckpt)
        text_prompt = (prompt_text or "face").strip() or "face"
        cond = reg["CLIPTextEncode"]().encode(sam3_clip, text_prompt)[0]
        fwd = reg["SAM3_VideoTrack"].execute(
            images=frames_t,
            model=sam3_model,
            conditioning=cond,
            detection_threshold=float(threshold),
            max_objects=int(max_objects),
            detect_interval=1,
        ).args[0]
        fwd_scores = [float(s) for s in (fwd.get("scores") or [])]
        fwd_masks = _unpack_sam3_objects(fwd)

        bwd_masks = None
        bwd_scores = []
        if bidirectional and m_count > 1:
            model_management.throw_exception_if_processing_interrupted()
            bwd = reg["SAM3_VideoTrack"].execute(
                images=frames_t.flip(0),
                model=sam3_model,
                conditioning=cond,
                detection_threshold=float(threshold),
                max_objects=int(max_objects),
                detect_interval=1,
            ).args[0]
            bwd_scores = [float(s) for s in (bwd.get("scores") or [])]
            bwd_masks = _unpack_sam3_objects(bwd)[::-1].copy()
    finally:
        del fwd, bwd, cond, sam3_clip, sam3_model, frames_t, frames_small
        segment._release_comfy_vram()

    # Resize raw SAM3 masks (Hm, Wm) -> (sh, sw) bool for accurate matching & preview overlay.
    def _resize_obj_masks(obj_arr):
        n_obj = obj_arr.shape[1]
        out = np.zeros((m_count, n_obj, sh, sw), dtype=bool)
        for oi in range(n_obj):
            for ti in range(m_count):
                src = obj_arr[ti, oi]
                if not np.any(src):
                    continue
                if src.shape == (sh, sw):
                    out[ti, oi] = src
                else:
                    out[ti, oi] = cv2.resize(src.astype(np.uint8), (sw, sh), interpolation=cv2.INTER_NEAREST) > 0
        return out

    fwd_s = _resize_obj_masks(fwd_masks)
    del fwd_masks
    combined_objs = []  # list of (masks_bool[M,sh,sw], score)
    used_bwd = set()

    def _mask_stats(mb):
        boxes = {}
        for ti in range(m_count):
            ys, xs = np.nonzero(mb[ti])
            if xs.size == 0:
                continue
            x1, x2 = float(xs.min()), float(xs.max())
            y1, y2 = float(ys.min()), float(ys.max())
            boxes[ti] = np.array([(x1 + x2) / 2.0, (y1 + y2) / 2.0, max(1.0, x2 - x1), max(1.0, y2 - y1)], dtype=float)
        return boxes

    if bwd_masks is not None and bwd_masks.shape[1] > 0:
        bwd_s = _resize_obj_masks(bwd_masks)
        del bwd_masks
        fwd_stats = [_mask_stats(fwd_s[:, i]) for i in range(fwd_s.shape[1])]
        bwd_stats = [_mask_stats(bwd_s[:, j]) for j in range(bwd_s.shape[1])]
        pairs = []
        for fi in range(fwd_s.shape[1]):
            for bi in range(bwd_s.shape[1]):
                inter = int(np.logical_and(fwd_s[:, fi], bwd_s[:, bi]).sum())
                union = int(np.logical_or(fwd_s[:, fi], bwd_s[:, bi]).sum())
                iou = (inter / union) if union > 0 else 0.0
                common_t = set(fwd_stats[fi].keys()) & set(bwd_stats[bi].keys())
                dist_ok = False
                if common_t:
                    dists = [math.hypot(fwd_stats[fi][t][0] - bwd_stats[bi][t][0], fwd_stats[fi][t][1] - bwd_stats[bi][t][1]) for t in common_t]
                    refs = [max(fwd_stats[fi][t][2], fwd_stats[fi][t][3], bwd_stats[bi][t][2], bwd_stats[bi][t][3]) for t in common_t]
                    dist_ok = float(np.median(dists)) < 0.65 * max(1.0, float(np.median(refs)))
                if iou > 0.12 or dist_ok:
                    pairs.append((iou, fi, bi))
        pairs.sort(key=lambda x: x[0], reverse=True)
        used_fwd = set()
        for _iou, fi, bi in pairs:
            if fi in used_fwd or bi in used_bwd:
                continue
            used_fwd.add(fi)
            used_bwd.add(bi)
            merged = np.logical_or(fwd_s[:, fi], bwd_s[:, bi])
            sc_f = fwd_scores[fi] if fi < len(fwd_scores) else 0.9
            sc_b = bwd_scores[bi] if bi < len(bwd_scores) else 0.9
            combined_objs.append((merged, max(sc_f, sc_b)))
        for fi in range(fwd_s.shape[1]):
            if fi not in used_fwd:
                combined_objs.append((fwd_s[:, fi], fwd_scores[fi] if fi < len(fwd_scores) else 0.8))
        for bi in range(bwd_s.shape[1]):
            if bi not in used_bwd:
                combined_objs.append((bwd_s[:, bi], bwd_scores[bi] if bi < len(bwd_scores) else 0.8))
        del bwd_s
    else:
        for fi in range(fwd_s.shape[1]):
            combined_objs.append((fwd_s[:, fi], fwd_scores[fi] if fi < len(fwd_scores) else 0.85))
    del fwd_s

    min_hits = 1 if m_count <= 1 else max(2, int(m_count * 0.10))
    cleanup_node = reg.get("MVEx_MaskCleanup")
    sx, sy = w / sw, h / sh

    surviving = []
    for mb, sc in combined_objs:
        hits_raw = int(np.any(mb, axis=(1, 2)).sum())
        if hits_raw < min_hits:
            continue
        if cleanup_node is not None and m_count >= 2:
            # Adaptive mask cleanup scaled to small tracking resolution
            shorts = []
            for ti in range(m_count):
                ys, xs = np.nonzero(mb[ti])
                if xs.size:
                    shorts.append(min(float(xs.max() - xs.min() + 1), float(ys.max() - ys.min() + 1)))
            med_s = float(np.median(shorts)) if shorts else 0.0
            try:
                m_t = torch.from_numpy(mb.astype(np.float32))
                if med_s < 60.0:
                    method = {"method": "components", "min_pixels": 16, "min_frames": min(2, m_count)}
                    edge_grow = 3
                else:
                    method = {"method": "shrink_grow", "shrink": min(8, max(2, int(med_s * 0.08))), "min_frames": min(2, m_count)}
                    edge_grow = 4
                cleaned = cleanup_node.execute(masks=m_t, threshold=0.5, method=method, edge_grow=edge_grow).args[0]
                cleaned_b = cleaned.detach().cpu().numpy() > 0.5
                if np.any(cleaned_b):
                    mb = cleaned_b
            except Exception as exc:
                LOG.info("[Tela Director] MVEx_MaskCleanup 跳过：%s", exc)

        raw_boxes = {}
        for ti, fi in enumerate(indices):
            ys, xs = np.nonzero(mb[ti])
            if xs.size == 0:
                continue
            x1, x2 = float(xs.min()) * sx, float(xs.max() + 1) * sx
            y1, y2 = float(ys.min()) * sy, float(ys.max() + 1) * sy
            raw_boxes[fi] = np.array([(x1 + x2) / 2.0, (y1 + y2) / 2.0, max(1.0, x2 - x1), max(1.0, y2 - y1)], dtype=float)
        if len(raw_boxes) < min_hits:
            continue
        surviving.append((mb, raw_boxes, sc))

    surviving.sort(key=lambda item: float(np.median([b[0] for b in item[1].values()])))
    fmap = {fi: ti for ti, fi in enumerate(indices)}
    result = []
    for idx, (mb, boxes_map, sc) in enumerate(surviving, 1):
        all_boxes = np.stack(list(boxes_map.values()), axis=0)
        med = np.median(all_boxes, axis=0)
        cx, cy, bw, bh = (float(med[0]), float(med[1]), float(med[2]), float(med[3]))
        pos_label = "左侧" if cx < w * 0.38 else ("右侧" if cx > w * 0.62 else "中间")
        sorted_frames = sorted(boxes_map.keys())
        best_frame = max(sorted_frames, key=lambda f: float(np.dot(boxes_map[f][2:], [0.5, 0.5])))
        color = TRACK_COLORS[(idx - 1) % len(TRACK_COLORS)]
        entry = dict(
            id=idx,
            cx=cx,
            cy=cy,
            bw=round(bw),
            bh=round(bh),
            avg_conf=round(float(sc), 3),
            hits=len(boxes_map),
            total_frames=n,
            coverage=round(len(boxes_map) / max(m_count, 1), 3),
            first_frame=sorted_frames[0],
            last_frame=sorted_frames[-1],
            best_frame=best_frame,
            pos_label=pos_label,
            color="#%02x%02x%02x" % color,
            rgb_color=color,
            raw_boxes=boxes_map,
            sam_masks=mb,
            sam_frame_map=fmap,
        )
        if step == 1:
            entry["path"] = [boxes_map.get(fi) for fi in range(n)]
        result.append(entry)
    return result


def _build_sam3_mask_and_weights(track, h, w, grow_px=6):
    """Build full-res solid binary pixel mask [N, H, W] (1.0 inside face core) and temporal fade weights."""
    mb = track["sam_masks"]
    n = mb.shape[0]
    mask = torch.zeros((n, h, w), dtype=torch.float32)
    valid = [False] * n
    med_short = min(float(track.get("bw", 48)), float(track.get("bh", 48)))
    rad = max(int(grow_px), min(24, int(round(med_short * 0.12)))) if grow_px > 0 else 0
    k = rad * 2 + 1
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)) if rad > 0 else None
    for i in range(n):
        src = mb[i]
        if not np.any(src):
            continue
        m_u8 = src.astype(np.uint8) * 255
        if m_u8.shape != (h, w):
            m_u8 = cv2.resize(m_u8, (w, h), interpolation=cv2.INTER_LINEAR)
        m_u8 = np.where(m_u8 >= 128, 255, 0).astype(np.uint8)
        if kernel is not None:
            m_u8 = cv2.dilate(m_u8, kernel, iterations=1)
        mask[i] = torch.from_numpy((m_u8 > 0).astype(np.float32))
        valid[i] = True
    weights = [float(ok) for ok in valid]
    for i, ok in enumerate(valid):
        if not ok:
            for j in range(max(0, i - 2), min(n, i + 3)):
                weights[j] = min(weights[j], abs(i - j) / 3.0)
    return mask, tuple(weights)


def _mvex_plan_and_crop(working_u8, mask_f32, path, requested_mp=1.25):
    """Plan smooth zoomed crop boxes via MaskVidExperiments and extract compact uint8/float32 crop batches."""
    reg = nodes.NODE_CLASS_MAPPINGS
    if "MVEx_SubjectCrop" not in reg:
        raise ValueError("未安装 MaskVidExperiments 节点包，无法使用动态跟焦裁切。")
    mvex_mod = sys.modules[reg["MVEx_SubjectCrop"].__module__]
    n, work_h, work_w = working_u8.shape[:3]

    # Plan on a <=960px copy for speed and low RAM at 2x HD.
    plan_scale = min(1.0, 960.0 / max(work_h, work_w))
    pw = max(32, int(round(work_w * plan_scale)))
    ph = max(32, int(round(work_h * plan_scale)))
    binary_small = np.zeros((n, ph, pw), dtype=bool)
    for i in range(n):
        m = mask_f32[i].numpy()
        if plan_scale < 1.0:
            m = cv2.resize(m, (pw, ph), interpolation=cv2.INTER_AREA)
        binary_small[i] = m > 0.10
    if not binary_small.any():
        raise ValueError("遮罩为空，无法规划动态跟焦裁切。")

    p = mvex_mod._cell_params({
        "mode": "zoomed",
        "crop_scale": 1.5,
        "padding": "firm",
        "prefer": "stillness",
        "pad_surplus_tol": 16,
        "zoom_step": 1.0,
        "aspect_ratio": 0.0,
    })
    boxes_small, info = mvex_mod.planner.plan(binary_small, "zoomed", p, divisible_by=16)

    sx, sy = work_w / pw, work_h / ph
    boxes = []
    for b in boxes_small:
        x1 = max(0, int(round(b["x"] * sx)))
        y1 = max(0, int(round(b["y"] * sy)))
        x2 = min(work_w, int(round((b["x"] + b["width"]) * sx)))
        y2 = min(work_h, int(round((b["y"] + b["height"]) * sy)))
        bw = max(16, x2 - x1)
        bh = max(16, y2 - y1)
        if x1 + bw > work_w:
            x1 = max(0, work_w - bw)
        if y1 + bh > work_h:
            y1 = max(0, work_h - bh)
        boxes.append({"x": x1, "y": y1, "width": bw, "height": bh})

    max_bw = max(b["width"] for b in boxes)
    max_bh = max(b["height"] for b in boxes)
    min_bw = min(b["width"] for b in boxes)
    min_bh = min(b["height"] for b in boxes)
    max_box_mp = (max_bw * max_bh) / 1_000_000.0

    valid_boxes = [b for b in path if b is not None]
    med_short = float(np.median([min(b[2], b[3]) for b in valid_boxes])) if valid_boxes else float(min(max_bw, max_bh) * 0.5)
    if med_short < 48.0:
        eff_mp = min(0.65, max(0.45, max_box_mp * 5.5))
    elif med_short < 75.0:
        eff_mp = min(0.95, max(0.55, max_box_mp * 6.5))
    else:
        eff_mp = min(float(requested_mp), max(0.75, max_box_mp * 4.0))
    eff_mp = max(0.25, min(float(requested_mp), eff_mp))

    aspect = float(info.get("aspect") or (max_bw / max(1.0, max_bh)))
    target_px = eff_mp * 1_000_000.0
    th_raw = math.sqrt(target_px / max(aspect, 0.1))
    tw_raw = th_raw * aspect
    crop_h = max(256, int(round(th_raw / 32.0)) * 32)
    crop_w = max(256, int(round(tw_raw / 32.0)) * 32)
    # Never shrink below max planned box unless capped by requested_mp.
    if crop_w < max_bw and (max_bw * max_bh) / 1_000_000.0 <= float(requested_mp):
        crop_w = max(256, math.ceil(max_bw / 32.0) * 32)
    if crop_h < max_bh and (max_bw * max_bh) / 1_000_000.0 <= float(requested_mp):
        crop_h = max(256, math.ceil(max_bh / 32.0) * 32)
    # Keep total area <= requested_mp * 1.1
    while crop_w * crop_h > max(0.30, float(requested_mp)) * 1_150_000.0 and min(crop_w, crop_h) > 256:
        if crop_w >= crop_h:
            crop_w -= 32
        else:
            crop_h -= 32

    cropped_u8 = np.empty((n, crop_h, crop_w, 3), dtype=np.uint8)
    cropped_mask = torch.empty((n, crop_h, crop_w), dtype=torch.float32)
    for i, b in enumerate(boxes):
        x, y, bw, bh = b["x"], b["y"], b["width"], b["height"]
        sub = working_u8[i, y:y + bh, x:x + bw]
        interp = cv2.INTER_CUBIC if (crop_w * crop_h >= bw * bh) else cv2.INTER_AREA
        if (bh, bw) != (crop_h, crop_w):
            cropped_u8[i] = cv2.resize(sub, (crop_w, crop_h), interpolation=interp)
        else:
            cropped_u8[i] = sub
        m_sub = mask_f32[i, y:y + bh, x:x + bw].numpy()
        if (bh, bw) != (crop_h, crop_w):
            m_sub = cv2.resize(m_sub, (crop_w, crop_h), interpolation=cv2.INTER_LINEAR)
        cropped_mask[i] = torch.from_numpy(np.clip(m_sub, 0.0, 1.0).astype(np.float32))

    eff_actual_mp = (crop_w * crop_h) / 1_000_000.0
    LOG.info(
        "[Tela Director] MVEx 动态跟焦裁切: med_face=%.1fpx boxes=%dx%d..%dx%d -> render=%dx%d (%.2fMP)",
        med_short, min_bw, min_bh, max_bw, max_bh, crop_w, crop_h, eff_actual_mp,
    )
    return cropped_u8, cropped_mask, boxes, round(eff_actual_mp, 2)


def _mvex_uncrop_inplace(working_u8, repaired_crop_f32, cropped_mask_f32, boxes, weights, feather=16):
    """RAM-safe frame-by-frame in-place blend matching MVEx_SubjectUncrop edge feathering."""
    n, img_h, img_w = working_u8.shape[:3]
    for i in range(n):
        wt = float(weights[i]) if i < len(weights) else 1.0
        if wt <= 0.0:
            continue
        b = boxes[i]
        x, y, bw, bh = int(b["x"]), int(b["y"]), int(b["width"]), int(b["height"])
        x = max(0, min(img_w - 1, x))
        y = max(0, min(img_h - 1, y))
        bw = max(1, min(img_w - x, bw))
        bh = max(1, min(img_h - y, bh))

        crop_f = repaired_crop_f32[i].clamp(0.0, 1.0).numpy()
        if crop_f.shape[:2] != (bh, bw):
            interp = cv2.INTER_AREA if (bw * bh < crop_f.shape[0] * crop_f.shape[1]) else cv2.INTER_CUBIC
            crop_f = cv2.resize(crop_f, (bw, bh), interpolation=interp)

        alpha = np.ones((bh, bw), dtype=np.float32)
        fx, fy = min(int(feather), bw // 6), min(int(feather), bh // 6)
        if fy > 0:
            ramp = np.linspace(0.0, 1.0, fy + 2, dtype=np.float32)[1:-1]
            if y > 0:
                alpha[:fy, :] *= ramp[:, None]
            if y + bh < img_h:
                alpha[bh - fy:, :] *= ramp[::-1][:, None]
        if fx > 0:
            ramp = np.linspace(0.0, 1.0, fx + 2, dtype=np.float32)[1:-1]
            if x > 0:
                alpha[:, :fx] *= ramp[None, :]
            if x + bw < img_w:
                alpha[:, bw - fx:] *= ramp[::-1][None, :]

        if cropped_mask_f32 is not None:
            m = cropped_mask_f32[i].numpy()
            if m.shape != (bh, bw):
                m = cv2.resize(m, (bw, bh), interpolation=cv2.INTER_LINEAR)
            m_core = (m > 0.5).astype(np.uint8)
            if np.any(m_core):
                pad = max(6, min(20, int(round(min(bw, bh) * 0.12))))
                k = pad * 2 + 1
                kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
                m_dil = cv2.dilate(m_core, kernel, iterations=1)
                m_blur = cv2.GaussianBlur(m_dil.astype(np.float32), (k, k), 0)
                m_blend = np.maximum(m_core.astype(np.float32), m_blur)
                alpha *= m_blend
                alpha = np.where(m_core > 0, np.maximum(alpha, 1.0), alpha)
            else:
                alpha.fill(0.0)

        alpha = (alpha * wt)[..., None]
        orig_f = working_u8[i, y:y + bh, x:x + bw].astype(np.float32) * (1.0 / 255.0)
        blended = orig_f * (1.0 - alpha) + crop_f * alpha
        working_u8[i, y:y + bh, x:x + bw] = np.rint(np.clip(blended, 0.0, 1.0) * 255.0).astype(np.uint8)


def _run_vosr2_refine(crop_f32, model_name, seed, report, shot, chunk_size=8):
    """Run VOSR2 1x refinement in small GPU chunks with wavelet color match and full VRAM release."""
    reg = nodes.NODE_CLASS_MAPPINGS
    if "VOSR2ModelLoader" not in reg or "VOSR2Upscale" not in reg:
        raise ValueError("未安装 ComfyUI-VOSR2 节点包，无法执行 VOSR2 肤质精修。")
    n = crop_f32.shape[0]
    out = torch.empty_like(crop_f32)
    vosr_bundle = None
    try:
        segment._release_comfy_vram()
        report(f"VOSR2 肤质精修 ({model_name})", shot)
        vosr_bundle = reg["VOSR2ModelLoader"].execute(model=model_name, dtype="default").args[0]
        for start in range(0, n, chunk_size):
            model_management.throw_exception_if_processing_interrupted()
            end = min(n, start + chunk_size)
            chunk_in = crop_f32[start:end].clamp(0.0, 1.0)
            chunk_out = reg["VOSR2Upscale"].execute(
                model=vosr_bundle,
                image=chunk_in,
                upscale=1,
                seed=int(seed) + start,
                color_alignment="wavelet",
                tile_size=512,
                tile_overlap=32,
                vae_tile_size=1024,
                vae_tile_overlap=32,
            ).args[0].detach().cpu().clamp(0.0, 1.0)
            out[start:end] = chunk_out
    finally:
        del vosr_bundle
        segment._release_comfy_vram()
    return out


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


def _blend_repaired_inplace(working_u8, repaired_f32, weights):
    """Frame-by-frame in-place uint8 blending to keep RAM overhead tiny at 2x HD."""
    for i, w in enumerate(weights):
        if w <= 0.0:
            continue
        rep_f = repaired_f32[i].clamp(0.0, 1.0)
        if w >= 1.0:
            working_u8[i] = rep_f.mul(255.0).round().byte().numpy()
        else:
            base_f = working_u8[i].astype(np.float32) * (1.0 / 255.0)
            blended = base_f * (1.0 - w) + rep_f.numpy() * w
            working_u8[i] = np.rint(np.clip(blended, 0.0, 1.0) * 255.0).astype(np.uint8)


def _adaptive_facefix_mp(path, work_w, work_h, requested_mp=1.25):
    """Cap FaceFix internal render megapixels for small/distant faces to avoid 4x+ over-upscale artifacts."""
    boxes = [b for b in path if b is not None]
    if not boxes:
        return float(requested_mp)
    med_short = float(np.median([min(b[2], b[3]) for b in boxes]))
    med_long = float(np.median([max(b[2], b[3]) for b in boxes]))
    if med_short >= 75.0:
        return float(requested_mp)
    xs1 = [max(0.0, b[0] - 1.1 * med_long) for b in boxes]
    ys1 = [max(0.0, b[1] - 1.1 * med_long) for b in boxes]
    xs2 = [min(float(work_w), b[0] + 1.1 * med_long) for b in boxes]
    ys2 = [min(float(work_h), b[1] + 1.1 * med_long) for b in boxes]
    crop_w = max(1.0, max(xs2) - min(xs1))
    crop_h = max(1.0, max(ys2) - min(ys1))
    crop_mp = max(0.01, (crop_w * crop_h) / 1_000_000.0)
    if med_short >= 48.0:
        cap_mp = min(0.90, max(0.45, crop_mp * (2.5 ** 2)))
    else:
        cap_mp = min(0.55, max(0.28, crop_mp * (2.1 ** 2)))
    raw_mp = min(float(requested_mp), cap_mp)
    eff_mp = max(0.25, round(raw_mp * 20.0) / 20.0)
    LOG.info(
        "[Tela Director] FaceFix 自适应像素上限: med_face=%.1fpx crop≈%.3fMP -> %.2fMP",
        med_short,
        crop_mp,
        eff_mp,
    )
    return eff_mp


class _FaceRestorer:
    """Zero-extra-dependency face restorer powered by ComfyUI's built-in spandrel or onnxruntime."""

    def __init__(self, model_path):
        self.model_path = Path(model_path)
        self.backend = None
        self.arch = None
        self.size = 512
        self._desc = None
        self._session = None
        self._inputs = None
        self._device = model_management.get_torch_device() if torch.cuda.is_available() else torch.device("cpu")

        if self.model_path.suffix.lower() == ".onnx":
            import onnxruntime as ort

            available = ort.get_available_providers()
            providers = [p for p in ("CUDAExecutionProvider", "CPUExecutionProvider") if p in available] or available
            try:
                self._session = ort.InferenceSession(str(self.model_path), providers=providers)
            except Exception as exc:
                LOG.info("[Tela Director] ONNX CUDA 初始化回退到 CPU：%s", exc)
                self._session = ort.InferenceSession(str(self.model_path), providers=["CPUExecutionProvider"])
            self._inputs = self._session.get_inputs()
            shape = self._inputs[0].shape
            if len(shape) == 4 and isinstance(shape[2], int) and shape[2] > 0:
                self.size = int(shape[2])
            self.backend = "onnx"
            self.arch = "ONNX"
        else:
            import spandrel

            desc = spandrel.ModelLoader().load_from_file(str(self.model_path))
            arch_id = getattr(desc.architecture, "id", "")
            if arch_id not in ("GFPGAN", "RestoreFormer"):
                raise ValueError(
                    f"不支持的人脸复原模型架构：{arch_id}（目前支持 GFPGAN、RestoreFormer、ONNX CodeFormer/GFPGAN/GPEN）。"
                )
            desc.model.eval()
            desc.to(self._device)
            self._desc = desc
            self.backend = "spandrel"
            self.arch = arch_id
            self.size = 512

    def restore_patch(self, rgb_u8, strength=0.75):
        if self.backend == "onnx":
            inp0 = self._inputs[0]
            x = rgb_u8.astype(np.float32) / 255.0
            x = (x - 0.5) * 2.0
            x = np.transpose(x, (2, 0, 1))[None, ...]
            feed = {inp0.name: np.ascontiguousarray(x, dtype=np.float32)}
            if len(self._inputs) >= 2:
                inp_w = self._inputs[1]
                fidelity = max(0.25, min(0.90, 1.15 - 0.5 * float(strength)))
                dtype = np.float64 if "double" in (inp_w.type or "") else np.float32
                w_shape = inp_w.shape
                if not w_shape:
                    feed[inp_w.name] = np.array(fidelity, dtype=dtype)
                else:
                    feed[inp_w.name] = np.full(
                        [s if isinstance(s, int) and s > 0 else 1 for s in w_shape],
                        fidelity,
                        dtype=dtype,
                    )
            out = self._session.run(None, feed)[0]
            out = np.asarray(out[0], dtype=np.float32)
            out = np.transpose(out, (1, 2, 0))
            if float(out.min()) < -0.1:
                out = (out + 1.0) * 0.5
            out = np.clip(out, 0.0, 1.0)
            return np.rint(out * 255.0).astype(np.uint8)

        t = torch.from_numpy(np.ascontiguousarray(rgb_u8)).to(device=self._device, dtype=torch.float32).div_(255.0)
        t = t.permute(2, 0, 1).unsqueeze(0)
        with torch.inference_mode():
            if self.arch == "GFPGAN":
                x = (t - 0.5) * 2.0
                out = self._desc.model(x, randomize_noise=False)[0]
                out = (out.clamp(-1.0, 1.0) + 1.0) * 0.5
            else:
                out = self._desc(t).clamp(0.0, 1.0)
        arr = out[0].permute(1, 2, 0).detach().cpu().numpy()
        return np.rint(np.clip(arr, 0.0, 1.0) * 255.0).astype(np.uint8)

    def close(self):
        self._desc = None
        self._session = None
        self._inputs = None
        segment._release_comfy_vram()


def _apply_fast_restore_track(working_u8, path, weights, restorer, strength=0.75):
    """Per-frame affine crop -> restore -> inverse warp with color matching and soft elliptical blend."""
    n, h, w = working_u8.shape[:3]
    dst_size = int(restorer.size)
    s_val = float(strength)
    for i in range(n):
        model_management.throw_exception_if_processing_interrupted()
        wt = float(weights[i]) if i < len(weights) else 0.0
        box = path[i] if i < len(path) else None
        if wt <= 0.0 or box is None:
            continue
        cx, cy, bw, bh = [float(v) for v in box]
        side = max(32.0, max(bw, bh) * 1.9)
        center_x = cx
        center_y = cy - 0.04 * bh
        scale = dst_size / side
        tx = dst_size * 0.5 - scale * center_x
        ty = dst_size * 0.5 - scale * center_y
        M = np.array([[scale, 0.0, tx], [0.0, scale, ty]], dtype=np.float32)

        frame = working_u8[i]
        patch = cv2.warpAffine(
            frame,
            M,
            (dst_size, dst_size),
            flags=cv2.INTER_CUBIC if scale >= 1.0 else cv2.INTER_AREA,
            borderMode=cv2.BORDER_REFLECT_101,
        )
        restored = restorer.restore_patch(patch, strength=s_val)

        rx = max(1.0, bw * 0.56)
        ry = max(1.0, bh * 0.56)
        x1 = max(0, int(math.floor(center_x - rx - 2.0)))
        y1 = max(0, int(math.floor(center_y - ry - 2.0)))
        x2 = min(w, int(math.ceil(center_x + rx + 2.0)))
        y2 = min(h, int(math.ceil(center_y + ry + 2.0)))
        if x2 <= x1 or y2 <= y1:
            continue

        inv_scale = 1.0 / scale
        M_inv = np.array(
            [
                [inv_scale, 0.0, (center_x - side * 0.5) - x1],
                [0.0, inv_scale, (center_y - side * 0.5) - y1],
            ],
            dtype=np.float32,
        )
        roi_w, roi_h = x2 - x1, y2 - y1
        warped = cv2.warpAffine(
            restored,
            M_inv,
            (roi_w, roi_h),
            flags=cv2.INTER_AREA if inv_scale < 1.0 else cv2.INTER_CUBIC,
            borderMode=cv2.BORDER_REFLECT_101,
        )

        yy, xx = np.ogrid[y1:y2, x1:x2]
        r2 = ((yy - center_y) / ry) ** 2 + ((xx - center_x) / rx) ** 2
        ell = np.clip((1.0 - r2) / 0.55, 0.0, 1.0).astype(np.float32)
        ell = ell * ell * (3.0 - 2.0 * ell)

        orig_f = frame[y1:y2, x1:x2].astype(np.float32)
        rep_f = warped.astype(np.float32)
        core = ell > 0.35
        if np.any(core):
            orig_mean = orig_f[core].mean(axis=0)
            rep_mean = rep_f[core].mean(axis=0)
            rep_f = np.clip(rep_f + (orig_mean - rep_mean) * 0.55, 0.0, 255.0)
        alpha = (ell * (s_val * wt))[..., None]
        frame[y1:y2, x1:x2] = np.rint(np.clip(orig_f * (1.0 - alpha) + rep_f * alpha, 0.0, 255.0)).astype(np.uint8)


def load_portrait(rel_path, max_mp=1.0, detector=None, auto_crop=True):
    if not rel_path:
        return None
    full = input_path(Path(folder_paths.get_input_directory()), rel_path)
    img = nodes.NODE_CLASS_MAPPINGS["LoadImage"]().load_image(str(full))[0]
    if img.ndim != 4 or len(img) != 1:
        raise ValueError("人物参考图请使用静态单张图像。")
    h, w = img.shape[1], img.shape[2]
    if auto_crop and detector is not None:
        img_u8 = img[0, ..., :3].detach().cpu().clamp(0, 1).mul(255).round().byte().numpy()
        dets = _detect_frame(img_u8, detector, confidence=0.25, detect_size=960, min_face=16)
        if dets:
            dets.sort(key=lambda item: float(item[0][2] * item[0][3]), reverse=True)
            area_0 = float(dets[0][0][2] * dets[0][0][3])
            area_1 = float(dets[1][0][2] * dets[1][0][3]) if len(dets) > 1 else 0.0
            if len(dets) == 1 or area_0 >= 2.0 * area_1:
                cx, cy, bw, bh = [float(v) for v in dets[0][0]]
                face_ratio = area_0 / max(1, h * w)
                if face_ratio < 0.18:
                    side = min(float(max(h, w)), max(bw, bh) * 2.6)
                    half = side * 0.5
                    cy_s = cy + 0.15 * bh
                    x1 = cx - half
                    y1 = cy_s - half
                    x2 = cx + half
                    y2 = cy_s + half
                    if x1 < 0:
                        x2 -= x1
                        x1 = 0.0
                    if x2 > w:
                        x1 -= (x2 - w)
                        x2 = float(w)
                    if y1 < 0:
                        y2 -= y1
                        y1 = 0.0
                    if y2 > h:
                        y1 -= (y2 - h)
                        y2 = float(h)
                    ix1, iy1 = max(0, int(round(x1))), max(0, int(round(y1)))
                    ix2, iy2 = min(w, int(round(x2))), min(h, int(round(y2)))
                    if ix2 - ix1 >= 64 and iy2 - iy1 >= 64:
                        img = img[:, iy1:iy2, ix1:ix2, :]
                        LOG.info(
                            "[Tela Director] 参考图自动裁切大头照: %s %dx%d -> %dx%d (face_ratio=%.3f)",
                            rel_path,
                            w,
                            h,
                            ix2 - ix1,
                            iy2 - iy1,
                            face_ratio,
                        )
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
    resolution = data.get("resolution", "1x")
    if resolution not in ("1x", "2x"):
        raise ValueError("resolution 仅支持 1x 或 2x。")
    denoise = float(data.get("denoise", 0.30))
    if not (0.05 <= denoise <= 0.85):
        raise ValueError("修脸重绘强度须在 0.05 到 0.85 之间。")
    tracker = (data.get("tracker") or "yolo").strip().lower()
    if tracker not in ("yolo", "sam3"):
        raise ValueError("tracker 仅支持 yolo 或 sam3。")
    sam3_list = sam3_models()
    vosr2_list = vosr2_models()
    detector_model = data.get("detector_model", "")
    sam3_model = (data.get("sam3_model") or "").strip()
    sam3_prompt = (data.get("sam3_prompt") or "face").strip() or "face"
    sam3_bidirectional = bool(data.get("sam3_bidirectional", True))
    if tracker == "yolo":
        models = yolo_bbox_models()
        if not models:
            raise ValueError("未找到人脸检测模型，请将 face_yolov8n.pt 或 face_yolov8m.pt 放入 ComfyUI/models/ultralytics/bbox/。")
        if not detector_model:
            detector_model = next((m for m in models if "yolov8m" in m.lower()), models[0])
    else:
        if not sam3_list:
            raise ValueError("未找到 SAM3 模型，请确认 checkpoints/ 下存在 sam3*.safetensors 且 ComfyUI 包含 SAM3 节点。")
        if not sam3_model or sam3_model not in sam3_list:
            sam3_model = sam3_list[0]
    portrait = (data.get("portrait") or "").strip()
    if portrait:
        input_path(Path(folder_paths.get_input_directory()), portrait)
    root = project_dir(project)
    db = catalog(root)
    source = existing(db, shot, version)
    meta = info(source)
    maintenance.ensure(source)

    hd_base = source / HD_BASE_FILE
    hd_movie = source / shot_hd.FILE
    hd_exists = False
    preview_hd_path = None
    if hd_base.is_file():
        try:
            shot_hd.check_movie(hd_base, meta)
            hd_exists = True
            preview_hd_path = hd_base
        except ValueError:
            pass
    if not hd_exists and hd_movie.is_file():
        try:
            shot_hd.check_movie(hd_movie, meta)
            hd_exists = True
            preview_hd_path = hd_movie
        except ValueError:
            pass

    hd_facefix_engine = None
    if hd_exists and (source / HD_FACEFIX_META).is_file():
        try:
            hd_facefix_engine = json.loads((source / HD_FACEFIX_META).read_text("utf8")).get("engine")
        except (OSError, ValueError):
            pass

    n, h, w = meta["frames"], meta["height"], meta["width"]
    scale_display = 1
    if resolution == "2x" and preview_hd_path is not None:
        arr = _read_video_rgb_uint8(preview_hd_path, n, h * 2, w * 2)
    else:
        arr = np.load(source / "frames.npy", mmap_mode="r")
        if resolution == "2x":
            scale_display = 2

    sample_step = max(1, n // 24)
    if tracker == "sam3":
        tracks = _track_faces_sam3(
            arr,
            sam3_model,
            prompt_text=sam3_prompt,
            bidirectional=sam3_bidirectional,
            sample_step=sample_step,
        )
    else:
        detector = load_detector(detector_model)
        tracks = track_faces(arr, detector, confidence=DEFAULT_CONF, min_face=DEFAULT_MIN_FACE, sample_step=sample_step)
        del detector
    preview_url, preview_frame = render_preview_data_url(arr, tracks)
    faces_summary = [
        dict(
            id=t["id"],
            pos_label=t["pos_label"],
            bw=t["bw"] * scale_display,
            bh=t["bh"] * scale_display,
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
        operation=meta.get("operation"),
        derived_from=meta.get("derived_from"),
        resolution=resolution,
        hd_exists=hd_exists,
        hd_facefix=bool(hd_exists and (source / HD_FACEFIX_META).is_file()),
        hd_facefix_engine=hd_facefix_engine,
        frames=meta["frames"],
        size=f"{w}×{h}",
        target_size=f"{w * 2}×{h * 2}" if resolution == "2x" else f"{w}×{h}",
        denoise=denoise,
        portrait=portrait,
        tracker=tracker,
        sam3_model=sam3_model,
        sam3_prompt=sam3_prompt,
        sam3_bidirectional=sam3_bidirectional,
        sam3_models=sam3_list,
        vosr2_models=vosr2_list,
        has_mvex=has_mvex(),
        detector_model=detector_model,
        restore_models=facerestore_models(),
        facefix_megapixels=float(data.get("facefix_megapixels", 1.25)),
        pictures=candidate_pictures(meta),
        faces=faces_summary,
        preview_image=preview_url,
        preview_frame=preview_frame,
    )


def _normalize_targets(data, engine="h3"):
    raw_targets = data.get("targets")
    if raw_targets is None:
        if engine == "restore":
            strength = float(data.get("strength", data.get("denoise", 0.75)))
            if not (0.10 <= strength <= 1.00):
                raise ValueError("人脸复原强度须在 0.10 到 1.00 之间。")
            return [dict(face_id=1, portrait="", denoise=strength, strength=strength)]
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
        if engine == "restore":
            strength = float(item.get("strength", item.get("denoise", 0.75)))
            if not (0.10 <= strength <= 1.00):
                raise ValueError(f"人物 #{face_id} 复原强度须在 0.10 到 1.00 之间。")
            cleaned.append(dict(face_id=face_id, portrait="", denoise=strength, strength=strength))
        else:
            denoise = float(item.get("denoise", 0.30))
            if not (0.05 <= denoise <= 0.85):
                raise ValueError(f"人物 #{face_id} 重绘强度须在 0.05 到 0.85 之间。")
            portrait = (item.get("portrait") or "").strip()
            if portrait:
                input_path(Path(folder_paths.get_input_directory()), portrait)
            cleaned.append(dict(face_id=face_id, portrait=portrait, denoise=denoise))
    return cleaned


def run_facefix(data, report):
    from comfy_api.latest import InputImpl
    from . import catalog, existing, info, preview_settings, project_dir, save_json
    from .maintenance import ensure

    engine = (data.get("engine") or "h3").strip().lower()
    if engine not in ("h3", "restore"):
        raise ValueError("engine 仅支持 h3 或 restore。")

    reg = nodes.NODE_CLASS_MAPPINGS
    if engine == "h3":
        for req_node in ("MieTelaH3Canvas", "MieTelaRef2VASamplerV2"):
            if req_node not in reg:
                raise ValueError("缺少 Mie-Tela 0.26.1 修脸节点，请更新 ComfyUI-Mie-Tela 至 0.26.1 并重启 ComfyUI。")

    project = identifier(data["project"])
    shot = identifier(data["shot"])
    version = integer(data["version"], "原版本")
    if not version:
        raise ValueError("请指定具体的镜头版本。")
    resolution = data.get("resolution", "1x")
    if resolution not in ("1x", "2x"):
        raise ValueError("resolution 仅支持 1x 或 2x。")
    tracker = (data.get("tracker") or "yolo").strip().lower()
    if tracker not in ("yolo", "sam3"):
        raise ValueError("tracker 仅支持 yolo 或 sam3。")
    sam3_list = sam3_models()
    sam3_model = (data.get("sam3_model") or "").strip()
    sam3_prompt = (data.get("sam3_prompt") or "face").strip() or "face"
    sam3_bidirectional = bool(data.get("sam3_bidirectional", True))
    default_crop = "mvex_zoomed" if has_mvex() else "tela_static"
    crop_mode = (data.get("crop_mode") or default_crop).strip().lower()
    if crop_mode not in ("mvex_zoomed", "tela_static"):
        raise ValueError("crop_mode 仅支持 mvex_zoomed 或 tela_static。")
    if crop_mode == "mvex_zoomed" and not has_mvex():
        crop_mode = "tela_static"
    vosr2_list = vosr2_models()
    vosr2_refine = bool(data.get("vosr2_refine", False)) and engine == "h3"
    vosr2_model = (data.get("vosr2_model") or "").strip()
    if vosr2_refine:
        if not vosr2_list:
            raise ValueError("未找到 VOSR2 模型，请确认 models/vosr2/ 下存在可用权重且已安装 comfyui-vosr2。")
        if not vosr2_model or vosr2_model not in vosr2_list:
            vosr2_model = vosr2_list[0]

    targets = _normalize_targets(data, engine=engine)
    models = yolo_bbox_models()
    detector_model = data.get("detector_model", "") or (next((m for m in models if "yolov8m" in m.lower()), models[0]) if models else "")
    if tracker == "yolo":
        if not models:
            raise ValueError("未找到人脸检测模型，请将 face_yolov8n.pt 或 face_yolov8m.pt 放入 ComfyUI/models/ultralytics/bbox/。")
    else:
        if not sam3_list:
            raise ValueError("未找到 SAM3 模型，请确认 checkpoints/ 下存在 sam3*.safetensors 且 ComfyUI 包含 SAM3 节点。")
        if not sam3_model or sam3_model not in sam3_list:
            sam3_model = sam3_list[0]
    facefix_mp = float(data.get("facefix_megapixels", 1.25))

    restore_model_name = ""
    restore_model_path = None
    if engine == "restore":
        available_restore = facerestore_models()
        if not available_restore:
            raise ValueError(
                "未找到人脸复原模型，请将 GFPGANv1.4.pth / RestoreFormer.pth / codeformer.onnx 放入 models/facerestore_models/ 目录。"
            )
        restore_model_name = (data.get("restore_model") or "").strip() or available_restore[0]
        restore_model_path = _resolve_facerestore_model(restore_model_name)

    root = project_dir(project)
    db = catalog(root)
    source = existing(db, shot, version)
    meta = info(source)
    if source.resolve() != root.resolve() / "shots" / shot / source.name:
        raise ValueError("不处理链接目录。")

    n, h, w = meta["frames"], meta["height"], meta["width"]
    is_2x = resolution == "2x"
    work_w, work_h = (w * 2, h * 2) if is_2x else (w, h)
    if engine == "h3" and (work_w % 32 or work_h % 32):
        raise ValueError(f"FaceFix 需要宽高均为 32 的倍数，当前为 {work_w}×{work_h}。")

    model = None
    if engine == "h3":
        model_cfg = data.get("models") or meta.get("models") or {}
        settings = preview_settings(model_cfg, data.get("loras") or [])
        model = {k: settings[k] for k in ("checkpoint", "text_encoder", "video_vae", "audio_vae")}
        model["lora_stack"] = settings.get("lora_stack")
        plato_key = settings.get("plato_key")
        if plato_key and plato_key != "none":
            model["plato_key"] = plato_key

    ensure(source)
    started = time.monotonic()

    if is_2x:
        hd_movie = source / shot_hd.FILE
        hd_base = source / HD_BASE_FILE
        use_base = False
        if hd_base.is_file():
            try:
                shot_hd.check_movie(hd_base, meta)
                use_base = True
            except ValueError:
                use_base = False
        if not use_base and hd_movie.is_file() and not (source / HD_FACEFIX_META).is_file():
            try:
                shot_hd.check_movie(hd_movie, meta)
                with tempfile.TemporaryDirectory(dir=source) as tmp:
                    tmp_base = Path(tmp) / HD_BASE_FILE
                    shutil.copyfile(hd_movie, tmp_base)
                    os.replace(tmp_base, hd_base)
                use_base = True
            except ValueError:
                use_base = False
        if not use_base:
            report("先执行 RelayVSR 2× 放大", shot)
            enhance = upscale.load()
            try:
                with tempfile.TemporaryDirectory(dir=source) as tmp:
                    out = Path(tmp) / HD_BASE_FILE
                    media.export_mp4([source], out, upscale=enhance)
                    shot_hd.check_movie(out, meta)
                    model_management.throw_exception_if_processing_interrupted()
                    os.replace(out, hd_base)
            finally:
                del enhance
                segment._release_comfy_vram()
        report("读取 2× 高清画面", shot)
        working_u8 = _read_video_rgb_uint8(hd_base, n, work_h, work_w)
    else:
        arr = np.load(source / "frames.npy", mmap_mode="r")
        if tuple(arr.shape) != (n, h, w, 3):
            raise ValueError("原版本画面母版尺寸异常。")
        working_u8 = arr.copy()
        del arr

    if tracker == "sam3":
        report(f"SAM3 {'双向' if sam3_bidirectional else '正向'}追踪抠脸", shot)
        tracks = _track_faces_sam3(
            working_u8,
            sam3_model,
            prompt_text=sam3_prompt,
            bidirectional=sam3_bidirectional,
            sample_step=1,
        )
        detector = load_detector(detector_model) if (engine == "h3" and detector_model and any(t["portrait"] for t in targets)) else None
    else:
        report("多人人脸检测跟踪", shot)
        detector = load_detector(detector_model)
        tracks = track_faces(
            working_u8,
            detector,
            confidence=DEFAULT_CONF,
            min_face=DEFAULT_MIN_FACE,
            max_gap=MAX_TRACK_GAP,
            interp_gap=MAX_INTERP_GAP,
            smoothing=7 if engine == "restore" else 5,
            sample_step=1,
        )
    tracks_by_id = {t["id"]: t for t in tracks}

    # Preload & auto-crop portrait references using the CPU YOLO detector before freeing it.
    portrait_imgs = {}
    if engine == "h3":
        for t in targets:
            p_rel = t["portrait"]
            if p_rel and p_rel not in portrait_imgs:
                portrait_imgs[p_rel] = load_portrait(p_rel, max_mp=1.0, detector=detector, auto_crop=True)

    del detector
    if segment.is_low_vram():
        segment._release_comfy_vram()
    for t in targets:
        if t["face_id"] not in tracks_by_id:
            raise ValueError(f"未找到人物 #{t['face_id']} 的连续人脸轨迹，请重新打开修脸窗口核对。")

    applied_mps = {}
    if engine == "restore":
        report(f"加载复原模型 {restore_model_name}", shot)
        restorer = _FaceRestorer(restore_model_path)
        try:
            for idx, t in enumerate(targets, 1):
                model_management.throw_exception_if_processing_interrupted()
                face_id = t["face_id"]
                t_strength = float(t.get("strength", t.get("denoise", 0.75)))
                report(f"极速复原{' 2×' if is_2x else ''} #{face_id} ({idx}/{len(targets)})", shot)
                _, weights = _build_track_mask_and_weights(tracks_by_id[face_id]["path"], work_h, work_w, margin=0.10)
                _apply_fast_restore_track(working_u8, tracks_by_id[face_id]["path"], weights, restorer, strength=t_strength)
        finally:
            restorer.close()
    else:
        seed = int((meta.get("shot_plan") or {}).get("seed", 66))
        low_vram = segment.is_low_vram()
        grow_px, feather_px = (4, 8) if is_2x else (2, 4)

        with tempfile.TemporaryDirectory(dir=source) as work_tmp:
            tmp_mkv = Path(work_tmp) / "canvas_src.mkv"
            for idx, t in enumerate(targets, 1):
                model_management.throw_exception_if_processing_interrupted()
                face_id = t["face_id"]
                t_denoise = t["denoise"]
                t_portrait = t["portrait"]
                tr = tracks_by_id[face_id]
                track_path = tr["path"]

                if tracker == "sam3":
                    mask, weights = _build_sam3_mask_and_weights(tr, work_h, work_w, grow_px=6 if is_2x else 4)
                else:
                    mask, weights = _build_track_mask_and_weights(track_path, work_h, work_w, margin=0.10)

                if crop_mode == "mvex_zoomed":
                    report(f"MVEx 动态跟焦裁切 #{face_id} ({idx}/{len(targets)})", shot)
                    cropped_u8, cropped_mask, boxes, eff_mp = _mvex_plan_and_crop(
                        working_u8, mask, track_path, requested_mp=facefix_mp,
                    )
                    applied_mps[str(face_id)] = eff_mp
                    crop_h, crop_w = cropped_u8.shape[1:3]
                    crop_min = min(crop_w, crop_h)
                    crop_grow = max(6, min(20, int(round(crop_min * 0.018))))
                    crop_feather = max(12, min(32, int(round(crop_min * 0.032))))
                    _write_temp_ffv1_mkv(cropped_u8, tmp_mkv, crop_w, crop_h)
                    del cropped_u8
                    canvas_source = InputImpl.VideoFromFile(str(tmp_mkv))
                    canvas = reg["MieTelaH3Canvas"].execute(
                        source=canvas_source,
                        mask=cropped_mask,
                        denoise=t_denoise,
                        diff_diffusion="auto",
                        facefix=False,
                        invert=False,
                        grow=crop_grow,
                        feather=crop_feather,
                        frame_policy="Pad Last Frame & Trim",
                    ).args[0]
                    expect_shape = (n, crop_h, crop_w, 3)
                else:
                    eff_mp = _adaptive_facefix_mp(track_path, work_w, work_h, requested_mp=facefix_mp)
                    applied_mps[str(face_id)] = eff_mp
                    _write_temp_ffv1_mkv(working_u8, tmp_mkv, work_w, work_h)
                    canvas_source = InputImpl.VideoFromFile(str(tmp_mkv))
                    canvas = reg["MieTelaH3Canvas"].execute(
                        source=canvas_source,
                        mask=mask,
                        denoise=t_denoise,
                        diff_diffusion="auto",
                        facefix=True,
                        invert=False,
                        grow=grow_px,
                        feather=feather_px,
                        frame_policy="Pad Last Frame & Trim",
                        facefix_megapixels=eff_mp,
                    ).args[0]
                    expect_shape = (n, work_h, work_w, 3)

                report(f"局部修脸{' 2×' if is_2x else ''} #{face_id} ({idx}/{len(targets)}) · {eff_mp:.2f}MP", shot)
                refs = {"canvas": canvas}
                if t_portrait:
                    refs["reference_images"] = {"ref_image_0": portrait_imgs[t_portrait]}
                    prompt = (
                        "Use <Picture 1> as the identity reference for the person in the video. "
                        "Restore natural facial detail while keeping the original head pose, expression, "
                        "blinking, lip movements, hairstyle and lighting. Keep the background and clothing unchanged."
                    )
                else:
                    prompt = (
                        "Restore natural facial detail. Preserve the original expression, eye shape, "
                        "blinking, lip movements, skin texture, hairstyle and lighting."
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

                if tuple(repaired.shape) != expect_shape:
                    raise ValueError(f"修脸输出尺寸不匹配：{tuple(repaired.shape)} != {expect_shape}")

                del canvas, canvas_source
                if low_vram:
                    segment._release_comfy_vram()

                if crop_mode == "mvex_zoomed":
                    if vosr2_refine:
                        repaired = _run_vosr2_refine(repaired, vosr2_model, seed + idx * 100, report, shot)
                    model_management.throw_exception_if_processing_interrupted()
                    report(f"动态跟焦贴回 #{face_id} ({idx}/{len(targets)})", shot)
                    _mvex_uncrop_inplace(working_u8, repaired, cropped_mask, boxes, weights, feather=16)
                    del cropped_mask
                else:
                    if vosr2_refine:
                        # Run VOSR2 only on a tight face crop around the static Tela output to avoid full-frame OOM.
                        repaired_u8 = np.rint(np.clip(repaired.numpy(), 0.0, 1.0) * 255.0).astype(np.uint8)
                        if has_mvex():
                            sub_u8, sub_mask, sub_boxes, _ = _mvex_plan_and_crop(repaired_u8, mask, track_path, requested_mp=0.50)
                            sub_f32 = _run_vosr2_refine(
                                torch.from_numpy(sub_u8.astype(np.float32) * (1.0 / 255.0)),
                                vosr2_model, seed + idx * 100, report, shot,
                            )
                            _mvex_uncrop_inplace(repaired_u8, sub_f32, sub_mask, sub_boxes, weights, feather=16)
                            del sub_u8, sub_mask, sub_f32
                        repaired = torch.from_numpy(repaired_u8.astype(np.float32) * (1.0 / 255.0))
                        del repaired_u8
                    model_management.throw_exception_if_processing_interrupted()
                    report(f"混合贴回 #{face_id} ({idx}/{len(targets)})", shot)
                    _blend_repaired_inplace(working_u8, repaired, weights)
                del repaired, mask
                if low_vram:
                    segment._release_comfy_vram()

    if is_2x:
        report("保存 2× 高清修脸版", shot)
        hd_movie = source / shot_hd.FILE
        with tempfile.TemporaryDirectory(dir=source) as tmp:
            out_mp4 = Path(tmp) / shot_hd.FILE
            _export_uint8_mp4(working_u8, source / "audio.npy", out_mp4, work_w, work_h)
            shot_hd.check_movie(out_mp4, meta)
            model_management.throw_exception_if_processing_interrupted()
            os.replace(out_mp4, hd_movie)
        save_json(source / HD_FACEFIX_META, dict(
            shot=shot,
            version=version,
            engine=engine,
            tracker=tracker,
            sam3_model=sam3_model if tracker == "sam3" else None,
            sam3_prompt=sam3_prompt if tracker == "sam3" else None,
            sam3_bidirectional=sam3_bidirectional if tracker == "sam3" else None,
            crop_mode=crop_mode if engine == "h3" else None,
            vosr2_refine=vosr2_refine,
            vosr2_model=vosr2_model if vosr2_refine else None,
            restore_model=restore_model_name or None,
            resolution="2x",
            width=work_w,
            height=work_h,
            frames=n,
            targets=targets,
            detector_model=detector_model if tracker == "yolo" else None,
            facefix_megapixels=facefix_mp,
            applied_megapixels=applied_mps or None,
            total_seconds=round(time.monotonic() - started, 3),
            updated=time.time(),
        ))
        return source

    base = source.parent
    number = max(db[shot]) + 1
    dest = base / f"v{number:04}"
    with tempfile.TemporaryDirectory(dir=base) as tmp:
        stage = Path(tmp) / "take"
        stage.mkdir()
        np.save(stage / "frames.npy", working_u8)
        del working_u8
        for fname in ("audio.npy", "seam.npy", "av.safetensors"):
            if (source / fname).is_file():
                shutil.copyfile(source / fname, stage / fname)
        report("保存修脸版", shot)
        media.export_mp4([stage], stage / "shot.mp4")
        ff_opts = dict(
            engine=engine,
            tracker=tracker,
            sam3_model=sam3_model if tracker == "sam3" else None,
            sam3_prompt=sam3_prompt if tracker == "sam3" else None,
            sam3_bidirectional=sam3_bidirectional if tracker == "sam3" else None,
            crop_mode=crop_mode if engine == "h3" else None,
            vosr2_refine=vosr2_refine,
            vosr2_model=vosr2_model if vosr2_refine else None,
            restore_model=restore_model_name or None,
            targets=targets,
            detector_model=detector_model if tracker == "yolo" else None,
            facefix_megapixels=facefix_mp,
            applied_megapixels=applied_mps or None,
        )
        key = json.dumps(["facefix-v4", shot, version, ff_opts], sort_keys=True)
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
            if data.get("resolution") == "2x":
                report_stage(f"已保存 2× 高清修脸版 {path.name}", data["shot"])
            else:
                report_stage(f"已保存修脸版 {path.name}", data["shot"])
        return {"ui": {"text": [path.name]}, "result": ()}
