"""Tela Director: official Segment Sampler, untrimmed AV archives, 24 fps edits."""
import gc
import json
import logging
from pathlib import Path
import re
import numpy as np
import torch
from safetensors.torch import load_file, save_file
from comfy import model_management
from comfy.nested_tensor import NestedTensor
from comfy_execution.progress import ProgressHandler, get_progress_state
from server import PromptServer
import folder_paths
import nodes
from . import media
from .finish_extension import finish_extension
from .plan import geometry

ENGINE = "mie-segment-v1/av-1"
H = media.OVERLAP
LOG = logging.getLogger(__name__)
UNSUPPORTED_SEGMENT_OPTIONS = {
    "native_upscale": "Native Upscale / RefVSR 仅支持 V2 采样器，请断开后重试或使用导演台高清导出。",
    "extend": "Tela Extend Settings 仅支持 V2 采样器，导演台续拍已使用 Segment Sampler。",
    "controlnet": "Tela ControlNet Settings 仅支持 V2 采样器，暂不支持接入导演台 Segment Sampler。",
    "media": "请勿将图像/超分/Viggle 媒体选项节点接入导演台 #3。",
}


def sampler():
    cls = nodes.NODE_CLASS_MAPPINGS.get("MieTelaSegmentSamplerV1")
    if cls is None:
        raise ValueError("缺少官方 Segment Sampler。请安装 ComfyUI-Mie-Tela（推荐 0.26.1+ 与 Tela v0.5.25）后重启。")
    return cls


def is_low_vram():
    return (torch.cuda.is_available()
            and torch.cuda.get_device_properties(torch.cuda.current_device()).total_memory <= 8 * 1024**3)


def _release_comfy_vram():
    model_management.unload_all_models()
    gc.collect()
    for fn_name in ("cleanup_models_gc", "cleanup_models", "reset_cast_buffers"):
        fn = getattr(model_management, fn_name, None)
        if callable(fn):
            try:
                fn()
            except Exception as exc:
                LOG.debug("[Tela Director] %s skipped: %s", fn_name, exc)
    gc.collect()
    try:
        model_management.soft_empty_cache(force=True)
    except TypeError:
        model_management.soft_empty_cache()
    if torch.cuda.is_available():
        torch.cuda.synchronize()
        torch.cuda.empty_cache()
        torch.cuda.ipc_collect()


def _fit_low_vram_budget(opts, continuation, user_options=None):
    if not is_low_vram():
        return
    if user_options and (user_options.get("vram_budget") or user_options.get("custom_vram_budget")):
        return
    free_bytes, _ = torch.cuda.mem_get_info()
    free_mb = free_bytes // (1024 * 1024)
    default_mb = 3500 if continuation else 4800
    safe_mb = min(default_mb, max(2200, ((free_mb - 450) // 50) * 50))
    if safe_mb < default_mb:
        opts["custom_vram_budget"] = f"{safe_mb}mb"
        LOG.info("[Tela Director] 当前可用显存 %d MiB，自动将本次预算从 %dmb 下调至 %dmb 防 OOM。",
                 free_mb, default_mb, safe_mb)


def refmod_entries_from_plan(refmods):
    if not refmods:
        return ()
    cls = nodes.NODE_CLASS_MAPPINGS.get("MieTelaRefModOptions")
    if cls is None:
        raise ValueError("当前 ComfyUI-Mie-Tela 版本不支持 RefMod，请升级至 0.26.1 后重启。")
    first = refmods[0]
    extra = json.dumps(refmods[1:], ensure_ascii=False)
    out = cls.execute(
        refmod=first["refmod"],
        strength=float(first.get("strength", 1.0)),
        copies=int(first.get("copies", 1)),
        extra_refmods=extra,
    ).args[0]
    return tuple(out.get("refmod_entries") or ())


def runtime_options(continuation, *, user_options=None, keep_resident=False, spectral_boost=False, refmods=None):
    low_vram = is_low_vram()
    options = {
        "attention_mode": "spark",
        "residency_policy": "Automatic" if (keep_resident and not low_vram) else "Release After Run",
    }
    if keep_resident and not low_vram:
        options["preload_codecs"] = "on"
    if low_vram:
        options["custom_vram_budget"] = "3500mb" if continuation else "4800mb"
    if user_options:
        if not isinstance(user_options, dict):
            raise ValueError("#3 的 options 接口必须连接 Mie-Tela 选项节点。")
        for key, msg in UNSUPPORTED_SEGMENT_OPTIONS.items():
            if user_options.get(key):
                raise ValueError(msg)
        options.update(user_options)
    if continuation:
        if "spectral" in options:
            LOG.info("[Tela Director] 续拍镜自动跳过 Spectral 频谱追踪选项。")
            options.pop("spectral", None)
    elif spectral_boost and "spectral" not in options:
        options["spectral"] = "on"
    if refmods:
        plan_entries = refmod_entries_from_plan(refmods)
        if plan_entries:
            existing = tuple(options.get("refmod_entries") or ())
            options["refmod_entries"] = (*existing, *plan_entries)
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


def references(shot, pics, images, audio, old, pic_options=None):
    # The empty-latent sampler appends locks after regular pictures. Remap
    # prompt tokens only for that call. Replay uses separate guide conditions.
    prompt = shot["prompt"]
    first = bool(shot.get("opening"))
    last = bool(shot.get("ending"))
    refs = {}
    ref_paths = list(pics)
    if first or last:
        refs["frame_locks"] = (images[0] if first else None, images[-1] if last else None)
        if old is None:
            regular = list(range(int(first), len(images)-int(last)))
            order = regular + ([0] if first else []) + ([len(images)-1] if last else [])
            mapping = {i+1:j+1 for j,i in enumerate(order)}
            prompt = re.sub(r"<Picture\s+(\d+)>", lambda m: f"<Picture {mapping[int(m[1])]}>", prompt, flags=re.I)
            images = [images[i] for i in regular]
            ref_paths = [pics[i] for i in regular]
        # For replay retain the numbered ending picture as well as its guide.
    if audio:
        refs.update(reference_audio=audio[0],
                    additional_reference_audio={f"audio_{i}":a for i,a in enumerate(audio[1:])})
        if old is not None and not images:
            images = [old[-1:]]
            ref_paths = [None]
            LOG.info("Voice-only continuation uses the last displayed frame as visual reference")
    refs["reference_images"] = {f"ref_image_{i}":im for i,im in enumerate(images)}
    if pic_options:
        p_settings = {}
        ending_index = (len(ref_paths) - 1) if (old is not None and last) else -1
        for i, path in enumerate(ref_paths):
            if path is None or i == ending_index:
                continue
            slot = pic_options.get(path)
            if not slot:
                continue
            mode = slot.get("size_mode", "auto")
            prompt_only = bool(slot.get("prompt_only", False))
            if mode != "auto" or prompt_only:
                p_settings[i] = {
                    "size_mode": mode,
                    "megapixels": float(slot["megapixels"]) if mode == "custom" else None,
                    "prompt_only": prompt_only,
                }
        if p_settings:
            refs["picture_settings"] = p_settings
    return prompt, refs


def archive(stage, av, sound):
    video, audio = av["samples"].tensors
    tensors = dict(video=video, audio=audio, pcm=sound["waveform"])
    save_file({k:v.detach().cpu().contiguous() for k,v in tensors.items()},
              str(stage/"av.safetensors"), metadata={"engine":ENGINE,"rate":str(sound["sample_rate"])})


def load_vae_cached(name, vae_cache=None):
    if vae_cache is not None and name in vae_cache:
        return vae_cache[name]
    vae = nodes.VAELoader().load_vae(name)[0]
    if vae_cache is not None:
        vae_cache.clear()
        vae_cache[name] = vae
    return vae


def previous(parent, frames, sound, settings, vae_cache=None):
    path = parent/"av.safetensors"
    if path.exists():
        data = load_file(str(path), device="cpu")
        return {"samples":NestedTensor((data["video"], data["audio"]))}
    # Imported and pre-B masters have pixels + PCM only. Never modify the parent.
    LOG.info("Encoding 22-frame history from master %s", parent)
    vae = load_vae_cached(settings["video_vae"], vae_cache)
    video = vae.encode(frames).cpu()
    from comfy_extras.nodes_audio import VAEEncodeAudio
    audio_vae = nodes.VAELoader().load_vae(settings["audio_vae"])[0]
    audio = VAEEncodeAudio.execute(audio_vae, sound).args[0]["samples"].cpu()
    if video.shape[2] != 7 or audio.shape[-1] not in (36,37):
        raise ValueError(f"22 帧母版编码尺寸异常 {video.shape} / {audio.shape}")
    return {"samples":NestedTensor((video, audio)), "_mie_tela_pcm":sound}


def load_anchor_latent(anchor_parent, width, height):
    if anchor_parent is None:
        return None
    path = anchor_parent / "av.safetensors"
    if not path.is_file():
        LOG.warning("[Tela Director] 防漂移锚点 %s 缺少 av.safetensors，已自动关闭 anchor。", anchor_parent)
        return None
    data = load_file(str(path), device="cpu")
    video, audio = data["video"], data["audio"]
    if video.shape[2] <= 7 or tuple(video.shape[-2:]) != (height // 16, width // 16):
        LOG.warning("[Tela Director] 防漂移锚点 %s 长度或尺寸不满足要求 (%s)，已自动关闭 anchor。", anchor_parent, tuple(video.shape))
        return None
    return {"samples": NestedTensor((video, audio))}


def save_master(stage, frames, sound, old, old_audio, settings, continuation_mode="audio_video"):
    pcm = media.pcm(sound, len(frames)*media.PER_FRAME)
    if old is not None:
        cut = H * media.PER_FRAME
        fade = (media.RATE * 4 // 25) if continuation_mode == "video_only" else (media.RATE // 50)
        fade = min(fade, cut, old_audio["waveform"].shape[-1])
        mix = torch.linspace(0, 1, fade)
        seam = old_audio["waveform"][..., -fade:]*(1-mix) + pcm[..., cut-fade:cut]*mix
        np.save(stage/"seam.npy", seam.numpy())
        pcm = pcm[..., cut:]
        if continuation_mode == "audio_only":
            frames = frames[H:]
        else:
            frames = finish_extension(old, frames[H:], settings["color_match"],
                                      settings["flow_transition"], settings["transition_frames"])
    media.write_frames(stage/"frames.npy", frames)
    np.save(stage/"audio.npy", pcm.numpy())


def render(s, pics, voices, parent, settings, stage, *, anchor_parent=None, keep_resident=False,
           vae_cache=None, refmods=None, pic_options=None):
    reg = nodes.NODE_CLASS_MAPPINGS
    segment_sampler = sampler()
    count, visible = geometry(s)
    width, height = settings["width"], settings["height"]
    images = [reg["LoadImage"]().load_image(p)[0] for p in pics]
    if any(x.ndim!=4 or len(x)!=1 for x in images):
        raise ValueError("图片素材请使用静态图像。")
    audio = [reg["LoadAudio"].execute(p).args[0] for p in voices]
    samples = reg["EmptyMiniMaxH3LatentAV"].execute(width,height,count).args[0]
    low_vram = is_low_vram()
    effective_vae_cache = None if low_vram else vae_cache
    old, old_audio = media.tail(parent) if parent else (None,None)
    prior = previous(parent, old, old_audio, settings, vae_cache=effective_vae_cache) if parent else None
    prompt, refs = references(s, pics, images, audio, old, pic_options=pic_options)
    model = {k:settings[k] for k in ("checkpoint","text_encoder","video_vae","audio_vae")}
    model["lora_stack"] = settings.get("lora_stack")
    plato_key = settings.get("plato_key")
    if plato_key and plato_key != "none":
        model["plato_key"] = plato_key
    continuation_mode = s.get("continuation_mode", "audio_video") if parent else "video_only"
    drift_control = "off"
    anchor_latent = None
    anchor_strength = float(s.get("drift_strength", 0.25))
    if parent and continuation_mode != "audio_only" and s.get("drift_anchor"):
        anchor_latent = load_anchor_latent(anchor_parent or parent, width, height)
        if anchor_latent is not None:
            drift_control = "anchor"
    opts = runtime_options(
        parent is not None,
        user_options=settings.get("options"),
        keep_resident=keep_resident,
        spectral_boost=bool(settings.get("spectral_boost", False)),
        refmods=refmods,
    )
    if low_vram:
        _release_comfy_vram()
        _fit_low_vram_budget(opts, parent is not None, settings.get("options"))
    progress = get_progress_state()
    handler = SamplingProgress("tela-director-sampling")
    progress.register_handler(handler)
    try:
        call_kwargs = dict(
            model=model, mode="Ref2VA", prompt=prompt, samples=samples,
            start_from="empty latent", sampler="pika_6", steps=6, denoise=1.0,
            seed=s.get("seed",0), references=refs, options=opts,
            previous=prior, history_frames=H if parent else 0,
            continuation_mode=continuation_mode, drift_control=drift_control,
        )
        if anchor_latent is not None:
            call_kwargs["anchor_latent"] = anchor_latent
            call_kwargs["anchor_strength"] = anchor_strength
        video, sound, av, calls = segment_sampler.execute(**call_kwargs).args
    finally:
        progress.unregister_handler(handler.name)
    archive(stage, av, sound)
    vae = load_vae_cached(settings["video_vae"], effective_vae_cache)
    frames = nodes.VAEDecode().decode(vae,video)[0].detach().cpu()
    if low_vram:
        del vae
        _release_comfy_vram()
    if tuple(frames.shape)!=(count,height,width,3) or count-(H if parent else 0)!=visible:
        raise ValueError(f"异常采样尺寸 {frames.shape}")
    save_master(stage, frames, sound, old, old_audio, settings, continuation_mode=continuation_mode)
    LOG.info("Tela Director %s: %d calls, %d visible frames (mode=%s, drift=%s)",
             s["id"], calls, visible, continuation_mode, drift_control)
    return dict(continuation_mode=continuation_mode, drift_control=drift_control,
                anchor_strength=anchor_strength if drift_control == "anchor" else None)
