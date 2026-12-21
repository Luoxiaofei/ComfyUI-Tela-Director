"""Optional native ComfyUI RelayVSR x2. Never write to a take."""
import json
from pathlib import Path

import torch

ACTION = "高清拼接已有版本（RelayVSR 2×）"
FILES = ("relayvsr_x2_lightx2v_int8_convrot.safetensors", "relayvsr_flash_vae_x2_fp32.safetensors")


def load():
    import folder_paths
    import nodes
    from comfy_extras.nodes_wan import RelayVSRConditioning, VSRDecode
    local = Path(__file__).with_name("relayvsr.local.json")
    root = Path(json.loads(local.read_text("utf8"))["models"]) if local.exists() else None
    import comfy.sd
    import comfy.utils
    paths = []
    for kind, filename in zip(("diffusion_models", "vae"), FILES):
        if root and (root/kind/"RelayVSR"/filename).is_file():
            paths.append(str(root/kind/"RelayVSR"/filename))
            continue
        name = next((n for n in folder_paths.get_filename_list(kind) if Path(n).name == filename), None)
        if not name:
            raise ValueError(f"高清导出需要 models/{kind}/RelayVSR/{filename}")
        paths.append(folder_paths.get_full_path_or_raise(kind,name))
    model = comfy.sd.load_diffusion_model(paths[0], model_options={})
    sd, metadata = comfy.utils.load_torch_file(paths[1], return_metadata=True)
    vae = comfy.sd.VAE(sd=sd, metadata=metadata)
    vae.throw_exception_if_invalid()

    def process(arr):
        from comfy import model_management
        # Bound memory and keep a small overlap inside each take only.
        n,h,w,_ = arr.shape
        span = max(15, min(90, 18_000_000 // (h*w)))
        for start in range(0,n,span):
            model_management.throw_exception_if_processing_interrupted()
            end = min(n,start+span)
            lo,hi = max(0,start-4),min(n,end+4)
            images = torch.from_numpy(arr[lo:hi].copy()).float().div_(255)
            cond, latent = RelayVSRConditioning.execute(model,images).args
            samples = nodes.common_ksampler(model, start, 1, 1., "euler", "simple", cond, cond, latent)[0]
            frames = VSRDecode.execute(vae,samples,images,detail=1.).args[0]
            if tuple(frames.shape) != (hi-lo,2*h,2*w,3):
                raise ValueError(f"RelayVSR 返回尺寸或帧数异常 {tuple(frames.shape)}")
            for i in range(start-lo,end-lo,4):
                yield frames[i:min(i+4,end-lo)].detach().cpu().mul(255).round().clamp_(0,255).byte().contiguous().numpy()
            del frames, samples, images, cond, latent
    return process
