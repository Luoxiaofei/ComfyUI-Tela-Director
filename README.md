# ComfyUI-Tela-Director

在 V4 分镜导演台管理镜头、参考图和音色，逐镜选版，再按时间轴拼接。生成与续拍统一使用原版 Mie-Tela 的 Segment Sampler。无需 Fox22 或手动修改上游文件。

## 安装

1. 使用支持 MiniMax H3 的 ComfyUI。将本目录放入 custom_nodes，确保目录下直接包含 __init__.py 和 web。保留 ComfyUI 自带的 PyTorch、torchaudio、numpy、safetensors 和 aiohttp。需要 OpenCV 和可通过 PATH 调用的 FFmpeg。
2. 按 [官方中文说明](https://github.com/MieMieeeee/ComfyUI-Mie-Tela/blob/main/README_CN.md) 安装 ComfyUI-Mie-Tela，使用 Tela Check Runtime 确认音画续接能力。当前适配 0.19.1（e831ffc）和 Tela v0.5.20。模型、LoRA、运行库均需另行获取。
3. 重启 ComfyUI 并刷新浏览器。打开 [V4 工作流](example_workflows/Tela-H3_Episode_Director_V4_Desk.json)。#2 选择 Pika LoRA，#3 选择 H3 Ref2VA 主模型、文本编码器、视频 VAE 和音频 VAE。视频 VAE 需要能在 ComfyUI 中编码和解码。
4. #1 内置[双镜示例](examples/Harbor.json)。更换项目名，在 #3 先运行「检查清单」，确认后运行「整集生成并拼接」。检查清单不会采样，也无法预判显存或成片效果。详情见[中文手册](V4导演台使用手册.md)。

## 旧项目

原 V4 工作流和 schema 1 故事清单可继续使用。清单不携带媒体，跨环境请同时复制 input 素材及实际输出目录内的 Tela_Director/项目名。不要覆盖现有项目。#3 宽高应与采用版本相同。锁定的旧镜头不自动重拍，未锁定的镜头因引擎变化可能生成新版本。

新镜头以 24 fps 输出，续拍使用 22 帧音画历史。每个版本另存 av.safetensors，包含未裁切的音视频 Latent 和原始 PCM。下一镜优先使用原始 AV，颜色与光流修正作用于成片画面。旧版和导入镜头会从母版末尾重新编码，未指定图片的音色续拍会附加来源末帧。请保留 frames.npy、audio.npy、接缝文件与版本元数据。

使用 Pika 6 步、Spark，每次采样后释放模型。8 GiB 及以下显卡默认使用普通镜头 4800 MB、续拍 3500 MB 的预算，较大显卡使用官方自动预算。实际需求随分辨率和参考条件而变。部分续拍阶段仅报告镜头状态。

本插件包含本地媒体导入和项目写入接口，请在可信网络环境使用。
