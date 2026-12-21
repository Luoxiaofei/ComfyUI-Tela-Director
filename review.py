"""Materialize imported footage and preview the same join used by the episode exporter."""
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

import numpy as np

from . import media


def ffmpeg(args):
    result = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", *args],
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    if result.returncode:
        raise ValueError(result.stderr.decode("utf8", "replace")[-800:])


def import_movie(root, source, label, width, height):
    if any(type(v) is not int or not 32 <= v <= 4096 or v % 32 for v in (width, height)):
        raise ValueError("宽高必须是 32 的倍数且不超过 4096。")
    if source.suffix.lower() != ".mp4":
        raise ValueError("请选择 MP4 文件。")
    digest = hashlib.sha256(f"import-1:{width}x{height}:".encode())
    with source.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    sid = "MP4_" + digest.hexdigest()[:20]
    base = root / "shots" / sid
    dest = base / "v0001"
    def metadata():
        return json.loads((dest / "take.json").read_text("utf8"))
    if dest.is_dir():
        return metadata()
    base.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=base) as temp:
        tmp = Path(temp)
        stage = tmp / "take"
        stage.mkdir()
        raw = tmp / "rgb"
        pcm = tmp / "pcm"
        vf = f"fps=fps=24:start_time=0,scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1"
        ffmpeg(["-copyts", "-start_at_zero", "-i", str(source), "-map", "0:v:0", "-vf", vf, "-pix_fmt", "rgb24", "-f", "rawvideo", str(raw)])
        frames = raw.stat().st_size // (width * height * 3)
        if frames < media.OVERLAP:
            raise ValueError("导入视频在 24 fps 下至少需要 22 帧。")
        # Preserve the audio offset relative to the container timeline and fill any gaps.
        # A raw audio-only FFmpeg output fails even with optional mapping.
        import shutil
        if not shutil.which("ffprobe"):
            raise ValueError("导入 MP4 需要 ffprobe，请确认 FFmpeg 工具目录已加入 PATH。")
        probe = subprocess.run(["ffprobe","-v","error","-select_streams","a:0",
                                "-show_entries","stream=index","-of","csv=p=0",str(source)],
                               capture_output=True)
        if probe.returncode:
            raise ValueError(probe.stderr.decode("utf8","replace")[-800:])
        has_audio = bool(probe.stdout.strip())
        if has_audio:
            ffmpeg(["-copyts", "-start_at_zero", "-i", str(source), "-map", "0:a:0",
                "-af", "aresample=48000:async=1:first_pts=0", "-ac", "2", "-ar", "48000", "-f", "f32le", str(pcm)])
        rgb = np.memmap(raw, dtype="uint8", mode="r", shape=(frames,height,width,3))
        np.save(stage / "frames.npy", rgb)
        del rgb
        raw.unlink()
        samples = frames * media.PER_FRAME
        audio = np.lib.format.open_memmap(stage / "audio.npy", mode="w+", dtype="float32", shape=(1,2,samples))
        if has_audio:
            stereo = np.memmap(pcm, dtype="<f4", mode="r").reshape(-1,2)
            end = min(samples, len(stereo))
            audio[0,:,:end] = stereo[:end].T
            audio[0,:,end:] = 0
            del stereo
            pcm.unlink()
        else:
            audio[:] = 0
        del audio
        media.export_mp4([stage], stage / "shot.mp4")
        data = dict(shot=sid, version=1, parent=None, width=width, height=height, frames=frames, imported=label)
        (stage / "take.json").write_text(json.dumps(data, ensure_ascii=False), "utf8")
        try:
            stage.rename(dest)
        except OSError:
            if not dest.is_dir():
                raise
    return metadata()


def seam_movie(left, right):
    meta = json.loads((right / "take.json").read_text("utf8"))
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        clips = []
        for index, take in enumerate((left, right)):
            stage = root / str(index)
            stage.mkdir()
            frames = np.load(take / "frames.npy", mmap_mode="r")
            sound = np.load(take / "audio.npy", mmap_mode="r")
            n = min(len(frames), media.FPS)
            samples = n * media.PER_FRAME
            np.save(stage / "frames.npy", frames[:n] if index else frames[-n:])
            np.save(stage / "audio.npy", sound[..., :samples] if index else sound[..., -samples:])
            clips.append(stage)
        seams = {0:right / "seam.npy"} if meta.get("parent")==[left.parent.name,left.name] else {}
        output = root / "seam.mp4"
        media.export_mp4(clips, output, seams)
        return output.read_bytes()
