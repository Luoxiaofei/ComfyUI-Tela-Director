"""Read and write lossless shot masters; encode the selected edit once."""
import os
import logging
from pathlib import Path
import subprocess
import tempfile

import numpy as np
import torch
import torch.nn.functional as F
import torchaudio
from comfy import model_management

FPS, RATE, OVERLAP = 24, 48000, 22
PER_FRAME = RATE // FPS

def pcm(audio, length):
    data = audio["waveform"].detach().float().cpu()
    if audio["sample_rate"] != RATE:
        data = torchaudio.functional.resample(data, audio["sample_rate"], RATE)
    if data.shape[0] != 1 or data.shape[1] not in (1, 2):
        raise ValueError("需要单声道或立体声音轨。")
    data = data.expand(1, 2, -1)
    return F.pad(data[..., :length], (0, max(0, length-data.shape[-1])))


def audio_dict(x):
    return {"waveform": x, "sample_rate": RATE}


def tail(path):
    data = np.load(path/"frames.npy", mmap_mode="r")
    if len(data) < OVERLAP:
        raise ValueError("所选来源版本至少需要 22 帧才能接拍。")
    images = torch.from_numpy(data[-OVERLAP:].copy()).float().div_(255)
    samples = np.load(path/"audio.npy", mmap_mode="r")
    return images, audio_dict(torch.from_numpy(samples[..., -OVERLAP*PER_FRAME:].copy()))


def write_frames(path, frames):
    arr = np.lib.format.open_memmap(path, mode="w+", dtype="uint8", shape=tuple(frames.shape))
    for start in range(0,len(frames),8):
        arr[start:start+8] = frames[start:start+8].detach().cpu().mul(255).round().clamp_(0,255).byte().numpy()
    arr.flush()
    del arr


def blend_audio(stereo, path, warnings=None):
    try:
        seam = np.load(path, mmap_mode="r", allow_pickle=False)
        if (seam.ndim != 3 or seam.shape[:2] != (1,2) or
                not 0 < seam.shape[-1] <= min(len(stereo), RATE) or
                seam.dtype.kind != "f" or not np.isfinite(seam).all()):
            raise ValueError("invalid audio seam")
    except (OSError, EOFError, ValueError, AttributeError) as exc:
        msg = f"{path.parent.parent.name}/{path.parent.name} 接缝缺失或异常，使用原音频直接拼接。"
        logging.warning("%s %s", msg, exc)
        if warnings is not None:
            warnings.append(msg)
        return stereo
    out = stereo.copy()
    out[-seam.shape[-1]:] = seam[0].T
    return out


def export_mp4(takes, output, seams=None, *, upscale=None, warnings=None):
    shapes = [np.load(p/"frames.npy", mmap_mode="r").shape for p in takes]
    h,w = shapes[0][1:3]
    if any(shape[1:] != (h,w,3) for shape in shapes):
        raise ValueError("所选镜头尺寸不一致，请选择同一尺寸的版本。")
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        audio_file = Path(tmp)/"audio.s16le"
        with audio_file.open("wb") as track:
            for i,(p,shape) in enumerate(zip(takes, shapes)):
                audio = np.load(p/"audio.npy",mmap_mode="r")
                if audio.shape != (1,2,shape[0]*PER_FRAME):
                    raise ValueError(f"镜头音频长度不匹配：{p}")
                stereo = audio[0].T
                if seams and i in seams:
                    stereo = blend_audio(stereo, seams[i], warnings)
                for start in range(0,len(stereo),RATE):
                    track.write(np.rint(np.clip(stereo[start:start+RATE],-1,1)*32767).astype("<i2").tobytes())
        movie = Path(tmp)/"movie.mp4"
        if upscale:
            w,h = w*2,h*2
        cmd = ["ffmpeg","-hide_banner","-loglevel","error","-f","rawvideo","-pix_fmt","rgb24",
               "-s",f"{w}x{h}","-framerate","24","-i","pipe:0","-f","s16le","-ar",str(RATE),"-ac","2","-i",str(audio_file),"-vf",
               "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p","-colorspace","bt709",
               "-color_primaries","bt709","-color_trc","bt709","-color_range","tv",
               "-c:v","libx264","-preset","veryfast","-crf","17","-c:a","aac","-b:a","192k",
               "-movflags","+faststart",str(movie)]
        with subprocess.Popen(cmd,stdin=subprocess.PIPE) as proc:
            try:
                for p, shape in zip(takes, shapes):
                    if upscale and (p / "shot_2x.mp4").is_file() and (p / "shot_2x_facefix.json").is_file():
                        import json as _json
                        from . import shot_hd
                        meta = _json.loads((p / "take.json").read_text("utf8"))
                        try:
                            shot_hd.check_movie(p / "shot_2x.mp4", meta)
                            logging.info("[Tela Director] 高清拼接复用 %s/%s 的 2× 修脸高清版", p.parent.name, p.name)
                            dec = subprocess.Popen(
                                ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
                                 "-i", str(p / "shot_2x.mp4"), "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
                                stdout=subprocess.PIPE,
                            )
                            try:
                                chunk = w * h * 3 * 4
                                while True:
                                    model_management.throw_exception_if_processing_interrupted()
                                    buf = dec.stdout.read(chunk)
                                    if not buf:
                                        break
                                    proc.stdin.write(buf)
                                if dec.wait():
                                    raise RuntimeError("读取 2× 修脸高清版失败")
                            except BaseException:
                                dec.kill()
                                raise
                            continue
                        except ValueError as exc:
                            logging.warning("[Tela Director] 2× 修脸高清版校验未通过，回退 RelayVSR 重放：%s", exc)
                    arr = np.load(p/"frames.npy", mmap_mode="r")
                    batches = upscale(arr) if upscale else (arr[i:i+4] for i in range(0,len(arr),4))
                    for batch in batches:
                        model_management.throw_exception_if_processing_interrupted()
                        proc.stdin.write(memoryview(batch).cast("B"))
                proc.stdin.close()
                if proc.wait():
                    raise RuntimeError("FFmpeg 导出失败，请查看 ComfyUI 日志。")
            except BaseException:
                proc.kill()
                raise
        os.replace(movie,output)


