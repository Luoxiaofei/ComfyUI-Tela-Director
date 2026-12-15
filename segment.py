"""Tela Director: official Segment Sampler, untrimmed AV archives, 24 fps edits."""
import logging
import re
import numpy as np
import torch
from safetensors.torch import load_file, save_file
from comfy.nested_tensor import NestedTensor
from comfy_execution.progress import ProgressHandler, get_progress_state
from server import PromptServer
import nodes
from . import media
from .finish_extension import finish_extension
from .plan import geometry

ENGINE = "mie-segment-v1/av-1"
H = media.OVERLAP
LOG = logging.getLogger(__name__)


def sampler():
    cls = nodes.NODE_CLASS_MAPPINGS.get("MieTelaSegmentSamplerV1")
    if cls is None:
        raise ValueError("缺少官方 Segment Sampler。请安装 ComfyUI-Mie-Tela 0.19.1 和 Tela v0.5.20 后重启。")
    return cls


def runtime_options(continuation):
    options = {"attention_mode":"spark", "residency_policy":"Release After Run"}
    if torch.cuda.is_available() and torch.cuda.get_device_properties(torch.cuda.current_device()).total_memory <= 8 * 1024**3:
        options["custom_vram_budget"] = "3500mb" if continuation else "4800mb"
    return options


def runtime_key():
    cls = sampler()
    fingerprint = getattr(cls, "fingerprint_inputs", None)
    return str(fingerprint()) if fingerprint else cls.__name__


class SamplingProgress(ProgressHandler):
    def update_handler(self, node_id, value, max_value, state, prompt_id, image=None):
        registry = get_progress_state()
        if registry.client_id and registry.prompt_id == prompt_id:
            PromptServer.instance.send_sync("tela-director.sampling",
                dict(prompt_id=prompt_id, value=value, max=max_value), registry.client_id)


def references(shot, images, audio, old):
    # The empty-latent sampler appends locks after regular pictures. Remap
    # prompt tokens only for that call. Replay uses separate guide conditions.
    prompt = shot["prompt"]
    first = bool(shot.get("opening"))
    last = bool(shot.get("ending"))
    refs = {}
    if first or last:
        refs["frame_locks"] = (images[0] if first else None, images[-1] if last else None)
        if old is None:
            regular = list(range(int(first), len(images)-int(last)))
            order = regular + ([0] if first else []) + ([len(images)-1] if last else [])
            mapping = {i+1:j+1 for j,i in enumerate(order)}
            prompt = re.sub(r"<Picture\s+(\d+)>", lambda m: f"<Picture {mapping[int(m[1])]}>", prompt, flags=re.I)
            images = [images[i] for i in regular]
        # For replay retain the numbered ending picture as well as its guide.
    if audio:
        refs.update(reference_audio=audio[0],
                    additional_reference_audio={f"audio_{i}":a for i,a in enumerate(audio[1:])})
        if old is not None and not images:
            images = [old[-1:]]
            LOG.info("Voice-only continuation uses the last displayed frame as visual reference")
    refs["reference_images"] = {f"ref_image_{i}":im for i,im in enumerate(images)}
    return prompt, refs


def archive(stage, av, sound):
    video, audio = av["samples"].tensors
    tensors = dict(video=video, audio=audio, pcm=sound["waveform"])
    save_file({k:v.detach().cpu().contiguous() for k,v in tensors.items()},
              str(stage/"av.safetensors"), metadata={"engine":ENGINE,"rate":str(sound["sample_rate"])})


def previous(parent, frames, sound, settings):
    path = parent/"av.safetensors"
    if path.exists():
        data = load_file(str(path), device="cpu")
        return {"samples":NestedTensor((data["video"], data["audio"]))}
    # Imported and pre-B masters have pixels + PCM only. Never modify the parent.
    LOG.info("Encoding 22-frame history from master %s", parent)
    vae = nodes.VAELoader().load_vae(settings["video_vae"])[0]
    video = vae.encode(frames).cpu()
    from comfy_extras.nodes_audio import VAEEncodeAudio
    audio_vae = nodes.VAELoader().load_vae(settings["audio_vae"])[0]
    audio = VAEEncodeAudio.execute(audio_vae, sound).args[0]["samples"].cpu()
    if video.shape[2] != 7 or audio.shape[-1] not in (36,37):
        raise ValueError(f"22 帧母版编码尺寸异常 {video.shape} / {audio.shape}")
    return {"samples":NestedTensor((video, audio)), "_mie_tela_pcm":sound}


def save_master(stage, frames, sound, old, old_audio, settings):
    pcm = media.pcm(sound, len(frames)*media.PER_FRAME)
    if old is not None:
        cut = H * media.PER_FRAME
        fade = media.RATE // 50
        mix = torch.linspace(0, 1, fade)
        seam = old_audio["waveform"][..., -fade:]*(1-mix) + pcm[..., cut-fade:cut]*mix
        np.save(stage/"seam.npy", seam.numpy())
        pcm = pcm[..., cut:]
        frames = finish_extension(old, frames[H:], settings["color_match"],
                                  settings["flow_transition"], settings["transition_frames"])
    media.write_frames(stage/"frames.npy", frames)
    np.save(stage/"audio.npy", pcm.numpy())


def render(s, pics, voices, parent, settings, stage):
    reg = nodes.NODE_CLASS_MAPPINGS
    segment_sampler = sampler()
    count, visible = geometry(s)
    width, height = settings["width"], settings["height"]
    images = [reg["LoadImage"]().load_image(p)[0] for p in pics]
    if any(x.ndim!=4 or len(x)!=1 for x in images):
        raise ValueError("图片素材请使用静态图像。")
    audio = [reg["LoadAudio"].execute(p).args[0] for p in voices]
    samples = reg["EmptyMiniMaxH3LatentAV"].execute(width,height,count).args[0]
    old, old_audio = media.tail(parent) if parent else (None,None)
    prior = previous(parent, old, old_audio, settings) if parent else None
    prompt, refs = references(s, images, audio, old)
    model = {k:settings[k] for k in ("checkpoint","text_encoder","video_vae","audio_vae")}
    model["lora_stack"] = settings.get("lora_stack")
    progress = get_progress_state()
    handler = SamplingProgress("tela-director-sampling")
    progress.register_handler(handler)
    try:
        video, sound, av, calls = segment_sampler.execute(
            model=model, mode="Ref2VA", prompt=prompt, samples=samples,
            start_from="empty latent", sampler="pika_6", steps=6, denoise=1.0,
            seed=s.get("seed",0), references=refs, options=runtime_options(parent is not None),
            previous=prior, history_frames=H if parent else 0,
            continuation_mode="audio_video" if parent else "video_only", drift_control="off").args
    finally:
        progress.unregister_handler(handler.name)
    archive(stage, av, sound)
    vae = nodes.VAELoader().load_vae(settings["video_vae"])[0]
    frames = nodes.VAEDecode().decode(vae,video)[0].detach().cpu()
    if tuple(frames.shape)!=(count,height,width,3) or count-(H if parent else 0)!=visible:
        raise ValueError(f"异常采样尺寸 {frames.shape}")
    save_master(stage, frames, sound, old, old_audio, settings)
    LOG.info("Tela Director %s: %d calls, %d visible frames",s["id"],calls,visible)
