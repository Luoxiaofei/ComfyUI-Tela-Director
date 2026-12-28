"""Manifest-driven Tela episode runner. Independent of story, cast and shot count."""
import asyncio
import time
import threading
from . import upscale
import hashlib
import json
import logging
from pathlib import Path
import shutil
import tempfile
import uuid

import numpy as np
import folder_paths
import nodes
from comfy import model_management
from comfy.utils import ProgressBar

from . import media, review
from .segment import ENGINE, render, runtime_key, runtime_options, sampler
from .plan import (ACTIONS, FULL, SINGLE, ASSEMBLE, CHECK, PENDING, PICK_RENDER, PICK_EDIT,
                   edit_shots, assets, geometry, identifier, input_path, parse, render_order,
                   shot_picture_options, shot_refmods)

from . import maintenance

LOG=logging.getLogger(__name__)
CATEGORY="Tela/导演台"
WEB_DIRECTORY="./web"


def _scan_model_subdir(folder_name, exts=(".safetensors",)):
    root = Path(folder_paths.models_dir) / folder_name
    if not root.is_dir():
        return []
    return sorted(
        p.relative_to(root).as_posix()
        for p in root.rglob("*")
        if p.is_file() and p.suffix.lower() in exts
    )


def plato_key_list():
    return _scan_model_subdir("plato_keys", (".safetensors", ".pt", ".bin"))


def refmod_list():
    return _scan_model_subdir("refmods", (".safetensors",))


def _resolve_model_subdir_file(folder_name, name):
    root = (Path(folder_paths.models_dir) / folder_name).resolve()
    target = (root / name.replace("\\", "/")).resolve()
    if not target.is_relative_to(root) or not target.is_file():
        raise ValueError(f"找不到模型文件：models/{folder_name}/{name}")
    return target


def _freeze_value(value):
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, Path):
        return str(value)
    if isinstance(value, dict):
        return {str(k): _freeze_value(v) for k, v in sorted(value.items(), key=lambda kv: str(kv[0]))}
    if isinstance(value, (list, tuple)):
        return [_freeze_value(v) for v in value]
    source = getattr(value, "source", None)
    if source is not None and hasattr(value, "strength"):
        return dict(source=str(source), strength=getattr(value, "strength", 1.0), copies=getattr(value, "copies", 1))
    return str(value)


def save_json(path,value):
    path.write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding="utf8")


def info(path):
    return json.loads((path/"take.json").read_text("utf8"))


def project_dir(key):
    return Path(folder_paths.get_output_directory())/"Tela_Director"/identifier(key)


def catalog(root):
    result={}
    for p in (root/"shots").glob("*/v*/take.json"):
        version=p.parent.name[1:]
        if version.isdigit():
            result.setdefault(p.parent.parent.name,{})[int(version)]=p.parent
    return result


def complete(path):
    return (path/"audio.npy").is_file() and ((path/"frames.npy").is_file() or maintenance.archived(path))


def latest_generated(versions):
    # Refinished and facefix versions are opt-in, even when a manifest uses take=0.
    return next((v for v in sorted(versions,reverse=True)
                 if info(versions[v]).get("operation") not in ("refinish","facefix")),0)


def existing(db,i,v):
    versions=db.get(i,{})
    path=versions.get(v or latest_generated(versions))
    if not path:raise ValueError(f"{i}：没有可用版本 {v or '最新'}。请先生成该镜或选择其他版本。")
    if not complete(path):raise ValueError(f"{i}/{path.name} 只有预览或缺少母版，请选择完整版本。")
    return path


def parent_of(s,shots,db,chosen):
    if s["mode"]!="continue":return None
    sid=s["source"];version=s.get("source_version","selected")
    if version=="selected":
        if sid in chosen:return chosen[sid]
        version=shots.get(sid,{}).get("take",0)
    try:
        return existing(db,sid,version)
    except ValueError as exc:
        hint = "可一起勾选来源镜头生成新版。" if s.get("source_version","selected")=="selected" and sid in shots else "请先生成来源或更换来源版本。"
        raise ValueError(f"{s['id']} 需要 {sid}：{exc} {hint}") from exc


def validate(spec,action,root,settings):
    db=catalog(root);shots={s["id"]:s for s in spec["shots"]}
    order=render_order(spec,action)
    shapes={}
    predicted={}
    def disk_shape(path):
        meta=info(path)
        n=meta["frames"]
        expected={"frames.npy":(n,meta["height"],meta["width"],3),"audio.npy":(1,2,n*media.PER_FRAME)}
        for f,shape in expected.items():
            try:
                if f=="frames.npy" and not (path/f).exists() and maintenance.archived(path):
                    continue
                mapped=np.load(path/f,mmap_mode="r",allow_pickle=False)
                if mapped.shape!=shape or mapped.dtype!=("uint8" if f=="frames.npy" else "float32"):
                    raise ValueError("尺寸或格式异常")
            except (OSError,EOFError,ValueError,AttributeError) as exc:
                raise ValueError(f"版本母版异常：{path/f}，请恢复母版或更换版本。") from exc
        return meta["frames"],meta["width"],meta["height"]
    if action in (ASSEMBLE,PICK_EDIT):
        shapes=[disk_shape(existing(db,s["id"],s.get("take",0))) for s in edit_shots(spec,action)]
        if len({size[1:] for size in shapes})>1:raise ValueError("已选版本的画面尺寸不同。")
        return db,order
    sampler()
    w,h=settings["width"],settings["height"]
    if w%32 or h%32:raise ValueError("宽高必须是 32 的倍数。")
    for i in order:
        s=shots[i]
        if s.get("imported_frames") or (action not in (SINGLE,PICK_RENDER) and s.get("take",0)):
            predicted[i]=disk_shape(existing(db,i,s.get("take",0)))
            if predicted[i][1:]!=(w,h):raise ValueError(f"{i}：采用版本为 {predicted[i][1]}×{predicted[i][2]}，#3 当前为 {w}×{h}。请将 #3 宽高改为采用版本尺寸。")
            continue
        pics,voices=assets(spec,s)
        for filename in pics+voices:input_path(Path(folder_paths.get_input_directory()),filename)
        if s["mode"]=="continue":
            parent=s["source"]
            if s.get("source_version","selected")=="selected" and parent in predicted:
                shape=predicted[parent]
            else:shape=disk_shape(parent_of(s,shots,db,{}))
            if shape[0]<22 or shape[1:]!=(w,h):
                raise ValueError(f"{i}：来源需要至少 22 帧且尺寸与目标一致。")
        predicted[i]=(geometry(s)[1],w,h)
    return db,order


def effective(s, settings):
    return {**settings, **s.get("overrides",{})} if s["mode"]=="continue" else settings


def chain_anchor_of(parent, db):
    if parent is None:
        return None
    cur = parent
    seen = set()
    for _ in range(100):
        key = (cur.parent.name, cur.name)
        if key in seen:
            break
        seen.add(key)
        try:
            meta = info(cur)
        except (OSError, ValueError):
            break
        prev_ref = meta.get("parent")
        if not prev_ref or len(prev_ref) != 2:
            break
        pid, pver = prev_ref
        if not isinstance(pver, str) or not pver.startswith("v") or not pver[1:].isdigit():
            break
        nxt = db.get(pid, {}).get(int(pver[1:]))
        if nxt is None or not (nxt / "av.safetensors").is_file():
            break
        cur = nxt
    return cur


def signature(s,pics,voices,settings,parent,*,spec=None,anchor_parent=None):
    settings=effective(s,settings)
    root=Path(folder_paths.get_input_directory())
    def stamp(p):
        st=p.stat()
        return str(p),st.st_size,st.st_mtime_ns
    model_stamps=[]
    for key,category in (("checkpoint","diffusion_models"),("text_encoder","text_encoders"),("video_vae","vae"),("audio_vae","vae")):
        model_stamps.append(stamp(Path(folder_paths.get_full_path_or_raise(category,settings[key]))))
    # Keep default runtime options identical for backward compatibility with existing takes.
    base_opts = runtime_options(parent is not None, user_options=settings.get("options"),
                                spectral_boost=bool(settings.get("spectral_boost", False)))
    sig_opts = {k: v for k, v in base_opts.items() if k not in ("residency_policy", "preload_codecs")}
    recipe=dict(pipeline=ENGINE,runtime=runtime_key(),options=_freeze_value(sig_opts),mode=s["mode"],frames=geometry(s)[0],opening=s.get("opening",""),ending=s.get("ending",""),
                prompt=s["prompt"],seed=s.get("seed",0),pictures=[stamp(input_path(root,p)) for p in pics],
                voices=[stamp(input_path(root,p)) for p in voices],models=model_stamps,
                loras=[(stamp(x.path),str(x)) for x in (settings.get("lora_stack") or ())],
                size=[settings["width"],settings["height"]],parent=parent and [parent.parent.name,parent.name],
                join=([settings["color_match"],settings["flow_transition"],settings["transition_frames"] if settings["flow_transition"] else 7] if parent else None))
    plato_key = settings.get("plato_key")
    if plato_key and plato_key != "none":
        recipe["plato_key"] = stamp(_resolve_model_subdir_file("plato_keys", plato_key))
    if parent:
        cm = s.get("continuation_mode", "audio_video")
        if cm != "audio_video":
            recipe["continuation_mode"] = cm
        if cm != "audio_only" and s.get("drift_anchor"):
            anc = anchor_parent or parent
            recipe["drift_anchor"] = [anc.parent.name, anc.name, float(s.get("drift_strength", 0.25))]
    if spec is not None:
        pic_opts = shot_picture_options(spec, s)
        if pic_opts:
            recipe["picture_options"] = {p: pic_opts[p] for p in pics if p in pic_opts}
        refmods = shot_refmods(spec, s)
        if refmods:
            recipe["refmods"] = [
                (stamp(_resolve_model_subdir_file("refmods", r["refmod"])), r["strength"], r["copies"])
                for r in refmods
            ]
    return hashlib.sha256(json.dumps(recipe,sort_keys=True).encode()).hexdigest()


def quick_plan(spec, action, settings, db, order):
    if action not in (PENDING, SINGLE, ASSEMBLE):
        raise ValueError("未知时间轴操作。")
    shots={s["id"]:s for s in spec["shots"]}
    chosen={}
    rows=[]
    for sid in (shots if action==ASSEMBLE else order):
        shot=shots[sid]
        latest=max(db.get(sid,{}),default=0)
        parent=None
        key=None
        if action==ASSEMBLE or shot.get("imported_frames") or (action==PENDING and shot.get("take")):
            path=existing(db,sid,shot.get("take",0))
            operation="拼接" if action==ASSEMBLE else "采用"
            parent_ref=info(path).get("parent")
        else:
            parent=parent_of(shot,shots,db,chosen)
            parent_ref=[parent.parent.name,parent.name] if parent else None
            pics,voices=assets(spec,shot)
            anchor_parent=chain_anchor_of(parent,db) if (parent and shot.get("drift_anchor")) else None
            key=signature(shot,pics,voices,settings,parent,spec=spec,anchor_parent=anchor_parent)
            previous=db.get(sid,{}).get(latest_generated(db.get(sid,{})))
            if action==PENDING and previous and info(previous).get("signature")==key and complete(previous) and (previous/"shot.mp4").is_file():
                path=previous
                operation="复用"
            else:
                path=Path(sid)/f"v{latest+1:04}"
                operation="生成"
        chosen[sid]=path
        rows.append(dict(id=sid,title=shot.get("title",""),operation=operation,version=path.name,parent=parent_ref,signature=key))
    return rows


def preview_settings(inputs, loras, option_nodes=None):
    settings=dict(inputs)
    if any(isinstance(v,(list,dict)) for v in settings.values()):
        raise ValueError("时间轴预览需要执行节点的实际参数值。")
    if loras:
        loader=nodes.NODE_CLASS_MAPPINGS["MieTelaAddLoRA"]
        stack=None
        for item in loras:
            stack=loader.execute(lora=item["lora"],strength=float(item["strength"]),apply_mode=item["apply_mode"],extra_loras=item.get("extra_loras","[]"),stack=stack).args[0]
        settings["lora_stack"]=stack
    if option_nodes:
        opts=None
        for item in option_nodes:
            cls=nodes.NODE_CLASS_MAPPINGS.get(item["class_type"])
            if cls is None:
                raise ValueError(f"找不到选项节点：{item['class_type']}。")
            kwargs=dict(item.get("inputs") or {})
            if opts is not None:
                kwargs["options"]=opts
            opts=cls.execute(**kwargs).args[0]
        if opts is not None:
            settings["options"]=opts
    return settings


class Manifest:
    CATEGORY=CATEGORY
    FUNCTION="read"
    RETURN_TYPES=("TELA_DIRECTOR_PLAN",)
    @classmethod
    def INPUT_TYPES(cls):
        return {"required":{"manifest":("STRING",{"multiline":True,"dynamicPrompts":False,"default":'{"schema":1,"project":"my_episode","shots":[]}'})}}
    def read(self,manifest):
        return (parse(manifest),)


def report_stage(stage, shot=None, done=None, total=None):
    from comfy_execution.progress import get_progress_state

    state=get_progress_state()
    server=getattr(PromptServer,"instance",None)
    if server and state.prompt_id and state.client_id:
        server.send_sync("tela-director.stage", dict(prompt_id=state.prompt_id, stage=stage,
                         shot=shot, done=done, total=total), state.client_id)


project_lock = threading.Lock()


def preflight(plan, settings, db):
    try:
        import cv2
    except ImportError as exc:
        raise ValueError("未安装 OpenCV，请在 ComfyUI 环境安装 opencv-python。") from exc
    if not shutil.which("ffmpeg"):
        raise ValueError("找不到 ffmpeg，请检查 PATH。")
    root=project_dir(plan["project"])
    root.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryFile(dir=root):
        pass
    rows=quick_plan(plan,PENDING,settings,db,render_order(plan,PENDING))
    pending={r["id"] for r in rows if r["operation"]=="生成"}
    frames=sum(geometry(s)[1] for s in plan["shots"] if s["id"] in pending)
    need=frames*settings["width"]*settings["height"]*3
    free=shutil.disk_usage(root).free
    summary=f"按待拍范围估算，新增画面母版 {need/2**30:.2f} GiB，剩余 {free/2**30:.2f} GiB（另需音频、Latent 和临时空间）。"
    if need >= free:
        raise ValueError("空间不足。"+summary)
    if not shutil.which("ffprobe"):
        summary+="\n未找到 ffprobe，外部 MP4 导入不可用。"
    return summary


class Director:
    CATEGORY=CATEGORY
    FUNCTION="run"
    RETURN_TYPES=("STRING",)
    OUTPUT_NODE=True

    @classmethod
    def INPUT_TYPES(cls):
        req={"plan":("TELA_DIRECTOR_PLAN",),"action":(list(ACTIONS),)}
        for k,cat in [("checkpoint","diffusion_models"),("text_encoder","text_encoders"),("video_vae","vae"),("audio_vae","vae")]:
            req[k]=(folder_paths.get_filename_list(cat),)
        for k,v in [("width",1024),("height",576)]:
            req[k]=("INT",{"default":v,"min":32,"max":4096,"step":32})
        req.update(color_match=("BOOLEAN",{"default":True}),flow_transition=("BOOLEAN",{"default":False}),
                   transition_frames=("INT",{"default":7,"min":1,"max":22}))
        return {"required":req,"optional":{
            "lora_stack":("MIE_TELA_LORA_STACK",),
            "options":("MIE_TELA_OPTIONS",),
            "plato_key":(["none",*plato_key_list()],{"default":"none"}),
            "spectral_boost":("BOOLEAN",{"default":False}),
            "batch_residency":("BOOLEAN",{"default":True}),
        }}

    @classmethod
    def IS_CHANGED(cls,**kwargs):return float("nan")

    def run(self,plan,action,**settings):
        status={"lines":[], "stage":"检查"}
        with project_lock:
            try:
                return self._execute(plan,action,status,**settings)
            except model_management.InterruptProcessingException:
                raise
            except Exception as exc:
                done=status["lines"]
                if not done or isinstance(exc,model_management.OOM_EXCEPTION):
                    if done:
                        LOG.error("%s 执行中断，已完成 %d 镜：%s",status["stage"],len(done),done)
                        exc.args=(f"{status['stage']} 失败，已完成 {len(done)} 镜，可重跑整集复用。{exc}",)
                    raise
                hint="整集生成可复用参数匹配的完整版本。单镜和勾选重拍会生成新版。"
                if status["stage"]=="拼接":
                    hint="镜头已保存。核对采用版本后可单独重试拼接。"
                msg=f"{status['stage']}失败，已完成 {len(done)} 镜。{hint}\n"+"\n".join(done)
                LOG.error("%s",msg)
                raise RuntimeError(f"{msg}\n{exc}") from exc

    def _execute(self,plan,action,status,**settings):
        hd=action==upscale.ACTION
        if hd:
            action=ASSEMBLE
        root=project_dir(plan["project"])
        db,order=validate(plan,action,root,settings)
        shots={s["id"]:s for s in plan["shots"]}
        preview=plan.get("_director_confirmed")
        quick_rows={}
        if action==PENDING or preview is not None:
            rows=quick_plan(plan,action,settings,db,order)
            if preview is not None and rows!=preview:
                raise ValueError("素材或镜头版本已变化，请在时间轴重新预览本次任务。")
            quick_rows={r["id"]:r for r in rows}
        if action==CHECK:
            return (f"检查通过：{len(shots)} 镜。依赖顺序："+" → ".join(order)+"\n"+preflight(plan,settings,db),)
        if not shutil.which("ffmpeg"):raise ValueError("找不到 ffmpeg。")
        chosen={};lines=status["lines"];progress=ProgressBar(len(order)+int(action in (FULL,ASSEMBLE,PICK_EDIT)))
        vae_cache={}
        allow_resident=bool(settings.get("batch_residency",True))
        try:
            for step,i in enumerate(order):
                model_management.throw_exception_if_processing_interrupted()
                status["stage"]=i
                s=shots[i]
                if s.get("imported_frames") or (action not in (SINGLE,PICK_RENDER) and s.get("take")):
                    chosen[i]=existing(db,i,s.get("take",0))
                    lines.append(f"{i} · 采用 {chosen[i].name}");progress.update(1);continue
                if action==PENDING and quick_rows[i]["operation"]=="复用":
                    chosen[i]=existing(db,i,int(quick_rows[i]["version"][1:]))
                    lines.append(f"{i} · 复用 {chosen[i].name}");progress.update(1);continue
                parent=parent_of(s,shots,db,chosen)
                anchor_parent=chain_anchor_of(parent,db) if (parent and s.get("drift_anchor")) else None
                pics,voices=assets(plan,s)
                pic_opts=shot_picture_options(plan,s)
                refmods=shot_refmods(plan,s)
                key=signature(s,pics,voices,settings,parent,spec=plan,anchor_parent=anchor_parent)
                if action==FULL:
                    previous=next((p for _,p in sorted(db.get(i,{}).items(),reverse=True) if info(p).get("signature")==key
                                   and complete(p) and (p/"shot.mp4").is_file()),None)
                    if previous:
                        chosen[i]=previous;lines.append(f"{i} · 复用 {previous.name}");progress.update(1);continue
                base=root/"shots"/i;base.mkdir(parents=True,exist_ok=True)
                version=1+max(db.get(i,{}),default=0)
                dest=base/f"v{version:04}"
                LOG.info("[Tela Director] %s %s → %s",plan["project"],i,dest)
                has_more_renders=any(
                    not shots[nid].get("imported_frames")
                    and (action in (SINGLE,PICK_RENDER) or not shots[nid].get("take"))
                    and not (action==PENDING and quick_rows.get(nid,{}).get("operation")=="复用")
                    for nid in order[step+1:]
                )
                keep_resident=allow_resident and has_more_renders
                with tempfile.TemporaryDirectory(dir=base) as tmp:
                    stage=Path(tmp)/"take";stage.mkdir()
                    maintenance.ensure(parent)
                    report_stage("生成镜头",i,step,len(order))
                    opts=effective(s,settings)
                    started=time.monotonic()
                    render_meta=render(s,pics,voices,parent,opts,stage,anchor_parent=anchor_parent,
                                       keep_resident=keep_resident,vae_cache=vae_cache,
                                       refmods=refmods,pic_options=pic_opts)
                    render_time=time.monotonic()-started
                    report_stage("保存镜头",i,step,len(order))
                    media.export_mp4([stage],stage/"shot.mp4")
                    sampled,n=geometry(s)
                    save_json(stage/"take.json",dict(shot=i,version=version,parent=([parent.parent.name,parent.name] if parent else None),
                             engine=ENGINE,signature=key,render_seconds=round(render_time,3),
                             total_seconds=round(time.monotonic()-started,3),sampler="pika_6",steps=6,
                             continuation_mode=render_meta["continuation_mode"],
                             drift_control=render_meta["drift_control"],width=settings["width"],height=settings["height"],frames=n,sampled=sampled,
                             shot_plan=s,pictures=pics,voices=voices,
                             render_options=dict(loras=[str(x) for x in (settings.get("lora_stack") or ())],
                                                 color_match=opts["color_match"],flow_transition=opts["flow_transition"],
                                                 transition_frames=opts["transition_frames"],
                                                 plato_key=settings.get("plato_key","none"),
                                                 spectral_boost=bool(settings.get("spectral_boost",False)),
                                                 refmods=refmods),
                             models={k:settings[k] for k in ("checkpoint","text_encoder","video_vae","audio_vae")}))
                    stage.rename(dest)
                db.setdefault(i,{})[version]=dest
                chosen[i]=dest;lines.append(f"{i} · 新版 {dest.name} · {n} 帧 · {dest/'shot.mp4'}");progress.update(1)
        finally:
            vae_cache.clear()
        if action in (FULL,ASSEMBLE,PICK_EDIT):
            status["stage"]="拼接"
            status["lines"]=lines.copy()
            selected=[chosen.get(s["id"]) or existing(db,s["id"],s.get("take",0)) for s in edit_shots(plan,action)]
            seams={};timeline=[];cursor=0
            maintenance.ensure_many(selected)
            for k,p in enumerate(selected):
                m=info(p);parent=m.get("parent")
                if parent and k:
                    prev=selected[k-1]
                    if [prev.parent.name,prev.name]==parent:seams[k-1]=p/"seam.npy"
                    else:lines.append(f"{p.parent.name}：续拍来源 {parent} 与剪辑前一镜不同，按清单硬切。")
                timeline.append(dict(shot=p.parent.name,take=p.name,start_frame=cursor,frames=m["frames"],parent=parent))
                cursor+=m["frames"]
            edits=root/"edits";edits.mkdir(parents=True,exist_ok=True)
            dest=edits/("episode_"+uuid.uuid4().hex[:12])
            with tempfile.TemporaryDirectory(dir=edits) as tmp:
                stage=Path(tmp)/"edit";stage.mkdir()
                report_stage("拼接成片",done=len(order),total=len(order)+1)
                enhancer=upscale.load() if hd else None
                media.export_mp4(selected,stage/"episode.mp4",seams,upscale=enhancer,warnings=lines)
                save_json(stage/"edit.json",dict(scale=2 if hd else 1,fps=24,frames=cursor,timeline=timeline,manifest=plan))
                stage.rename(dest)
            progress.update(1);lines.append(f"成片 {cursor} 帧 / {cursor/24:.2f} 秒 · {dest/'episode.mp4'}")
        return ("\n".join(lines),)


class DirectorV2(Director):
    @classmethod
    def INPUT_TYPES(cls):
        schema = super().INPUT_TYPES()
        schema["required"]["action"] = ([*ACTIONS, PICK_RENDER, PICK_EDIT, PENDING, upscale.ACTION],)
        return schema


def selection_preview(spec, db):
    shots = {s["id"]: s for s in spec["shots"]}
    spans = [(s["id"], geometry(s)[1]) for s in spec["shots"]]
    result = {"spans": spans, "generate": [], "edit": []}
    planned = {}
    try:
        for i in render_order(spec, PICK_RENDER):
            shot = shots[i]
            parent = parent_of(shot, shots, db, planned)
            if shot.get("imported_frames"):
                planned[i] = existing(db,i,shot.get("take",0))
                result["generate"].append(f"{i} · 采用导入母版 {planned[i].name}")
                continue
            version = 1 + max(db.get(i, {}), default=0)
            planned[i] = Path(i) / f"v{version:04}"
            line = f"{i} → {planned[i].name}"
            if parent:
                line += f"（接 {parent.parent.name}/{parent.name}）"
            result["generate"].append(line)
    except ValueError as exc:
        result["generate"].append(str(exc))
    try:
        for s in edit_shots(spec, PICK_EDIT):
            try:
                path = existing(db, s["id"], s.get("take", 0))
                result["edit"].append(f"{s['id']}/{path.name}")
            except ValueError as exc:
                result["edit"].append(str(exc))
    except ValueError as exc:
        result["edit"].append(str(exc))
    return result


NODE_CLASS_MAPPINGS={"TelaDirectorManifest":Manifest,"TelaEpisodeDirector":Director}
NODE_DISPLAY_NAME_MAPPINGS={"TelaDirectorManifest":"故事与分镜清单","TelaEpisodeDirector":"导演台 · 执行与剪辑"}

NODE_CLASS_MAPPINGS.update(TelaDirectorManifestV2=Manifest, TelaEpisodeDirectorV2=DirectorV2)
NODE_DISPLAY_NAME_MAPPINGS.update(TelaDirectorManifestV2="分镜导演台 V2", TelaEpisodeDirectorV2="导演台 V2 · 执行与剪辑")

from . import shot_hd, shot_facefix
NODE_CLASS_MAPPINGS["TelaDirectorShotHD"]=shot_hd.ShotHD
NODE_CLASS_MAPPINGS["TelaDirectorFaceFix"]=shot_facefix.ShotFaceFix
from .refinish import Refinish
NODE_CLASS_MAPPINGS["TelaDirectorRefinish"]=Refinish
NODE_CLASS_MAPPINGS["TelaDirectorFrameCache"]=maintenance.FrameCache

from aiohttp import web
from server import PromptServer

if getattr(PromptServer,"instance",None) is not None:
    @PromptServer.instance.routes.post("/tela-director/frame-cache")
    async def director_prune(request):
        from .maintenance import ticket, plan_cleanup
        from urllib.parse import urlsplit
        origin=urlsplit(request.headers.get("Origin",""))
        if (request.remote not in ("127.0.0.1","::1") or origin.hostname not in ("127.0.0.1","localhost","::1")
                or origin.netloc!=request.host or request.headers.get("X-Director")!="cleanup"
                or request.content_type!="application/json"):
            raise web.HTTPForbidden(text="清理仅支持本机 localhost 或 127.0.0.1 页面。")
        data=await request.json()
        def work():
            if "cancel" in data:
                return maintenance.cancel_cleanup(data["cancel"])
            spec=parse(json.dumps(data["manifest"]))
            root=project_dir(spec["project"])
            if root.resolve()!=Path(folder_paths.get_output_directory()).resolve()/"Tela_Director"/spec["project"]:
                raise ValueError("不清理链接项目。")
            if not project_lock.acquire(False):
                raise ValueError("正在生成或拼接，请完成后重试。")
            try:
                if "selected" in data:
                    if data.get("confirm")!=spec["project"] or any(PromptServer.instance.prompt_queue.get_current_queue_volatile()):
                        raise ValueError("请核对项目并等待队列空闲。")
                    selected=data["selected"]
                    if not isinstance(selected,list) or not selected or not set(selected)<=plan_cleanup(root,spec).keys():
                        raise ValueError("请重新选择画面缓存。")
                    mode=data.get("mode","verify")
                    if mode not in ("verify","direct"):
                        raise ValueError("未知的清理方式。")
                    return dict(ticket(spec,selected,mode),mode=mode)
                return [row for row,_ in plan_cleanup(root,spec).values()]
            finally:
                project_lock.release()
        try:
            return web.json_response(await asyncio.to_thread(work))
        except (KeyError,TypeError,OSError,ValueError,AttributeError) as exc:
            raise web.HTTPBadRequest(text="无法完成清理，请核对项目和版本记录："+str(exc))

    @PromptServer.instance.routes.get("/tela-director/takes")
    async def director_takes(request):
        try:
            versions=catalog(project_dir(request.query.get("project","")))
        except ValueError as exc:
            raise web.HTTPBadRequest(text=str(exc))
        def selectable(group):
            current=latest_generated(group)
            return sorted((v for v,p in group.items() if complete(p)),
                          key=lambda v:(v==current,v),reverse=True)
        return web.json_response({key:selectable(group) for key,group in versions.items()})

    @PromptServer.instance.routes.post("/tela-director/selection-preview")
    async def director_selection_preview(request):
        try:
            spec = parse(await request.text())
            return web.json_response(selection_preview(spec, catalog(project_dir(spec["project"]))))
        except (ValueError, TypeError, KeyError) as exc:
            raise web.HTTPBadRequest(text=str(exc))

    @PromptServer.instance.routes.post("/tela-director/shot-hd-plan")
    async def director_shot_hd_preview(request):
        try:
            rows=await asyncio.to_thread(shot_hd.preview,await request.json())
            return web.json_response(rows)
        except (KeyError,TypeError,OSError,ValueError) as exc:
            raise web.HTTPBadRequest(text=str(exc))

    @PromptServer.instance.routes.get("/tela-director/assets-catalog")
    async def director_assets_catalog(request):
        return web.json_response(dict(
            refmods=refmod_list(),
            yolo_models=shot_facefix.yolo_bbox_models(),
            restore_models=shot_facefix.facerestore_models(),
            sam3_models=shot_facefix.sam3_models(),
            vosr2_models=shot_facefix.vosr2_models(),
            has_mvex=shot_facefix.has_mvex(),
        ))

    @PromptServer.instance.routes.post("/tela-director/facefix-plan")
    async def director_facefix_preview(request):
        try:
            info_plan=await asyncio.to_thread(shot_facefix.preview,await request.json())
            return web.json_response(info_plan)
        except (KeyError,TypeError,OSError,ValueError) as exc:
            raise web.HTTPBadRequest(text=str(exc))

    @PromptServer.instance.routes.get("/tela-director/film-library")
    async def director_film_library(request):
        try:
            project=identifier(request.query["project"])
        except (KeyError,ValueError) as exc:
            raise web.HTTPBadRequest(text=str(exc))
        root=project_dir(project)
        items=[]
        def add(path, meta_path, label, shot=None):
            try:
                updated=path.stat().st_mtime
                meta=json.loads(meta_path.read_text("utf8"))
            except (OSError,ValueError):
                return
            items.append(dict(path=(Path("Tela_Director")/project/path.relative_to(root)).as_posix(),
                              label="高清成片 2×" if meta.get("scale")==2 else label,shot=shot,
                              hd=bool(shot and (path.parent/shot_hd.FILE).is_file()),
                              hd_facefix=bool(shot and (path.parent/shot_facefix.HD_FACEFIX_META).is_file()),
                              operation=meta.get("operation"),
                              derived=meta.get("derived_from"),seconds=meta.get("total_seconds"),preview=bool(shot and not complete(path.parent)),title=(meta.get("shot_plan") or {}).get("title"),
                              frames=meta.get("frames"),updated=updated,
                              timeline=[row["shot"] for row in meta.get("timeline",[])]))
        for shot,versions in catalog(root).items():
            for take in versions.values():
                add(take/"shot.mp4",take/"take.json",take.name,shot)
        for movie in (root/"edits").glob("episode_*/episode.mp4"):
            add(movie,movie.with_name("edit.json"),"拼接成片")
        return web.json_response(sorted(items,key=lambda item:item["updated"],reverse=True))

    @PromptServer.instance.routes.get("/tela-director/review")
    async def director_review(request):
        try:
            db=catalog(project_dir(request.query["project"]))
            if "shot" in request.query:
                return web.json_response(info(existing(db,identifier(request.query["shot"]),int(request.query["version"]))))
            result={}
            for sid,versions in db.items():
                result[sid]={}
                for version,path in versions.items():
                    if not complete(path):continue
                    meta=info(path)
                    result[sid][version]={k:meta.get(k) for k in ("frames","parent","imported","derived_from","operation")}
                    result[sid][version]["av"]=(path/"av.safetensors").is_file()
            return web.json_response(result)
        except (KeyError,ValueError,OSError) as exc:
            raise web.HTTPBadRequest(text=str(exc))

    @PromptServer.instance.routes.post("/tela-director/import-movie")
    async def director_import_movie(request):
        try:
            data=await request.json()
            source=input_path(Path(folder_paths.get_input_directory()),data["file"])
            meta=await asyncio.to_thread(review.import_movie,project_dir(data["project"]),source,data["file"],data["width"],data["height"])
            return web.json_response(meta)
        except (KeyError,ValueError,OSError,RuntimeError) as exc:
            raise web.HTTPBadRequest(text=str(exc))

    @PromptServer.instance.routes.get("/tela-director/seam")
    async def director_seam(request):
        try:
            q=request.query
            db=catalog(project_dir(q["project"]))
            left=existing(db,identifier(q["left"]),int(q["lv"]))
            right=existing(db,identifier(q["right"]),int(q["rv"]))
            def preview():
                with project_lock:
                    if any(not (p/"frames.npy").is_file() for p in (left,right)):
                        return maintenance.ticket([left,right])
                    return review.seam_movie(left,right)
            data=await asyncio.to_thread(preview)
            if isinstance(data,dict):
                return web.json_response(data,status=202,headers={"Cache-Control":"no-store"})
            return web.Response(body=data,content_type="video/mp4")
        except (KeyError,ValueError,OSError,RuntimeError) as exc:
            raise web.HTTPBadRequest(text=str(exc))

    @PromptServer.instance.routes.post("/tela-director/quick-plan")
    async def director_quick_plan(request):
        try:
            data=await request.json()
            spec=parse(data["manifest"])
            action=data["action"]
            settings=preview_settings(data["settings"],data.get("loras",[]),data.get("option_nodes"))
            db,order=validate(spec,action,project_dir(spec["project"]),settings)
            return web.json_response(quick_plan(spec,action,settings,db,order))
        except (ValueError,KeyError,TypeError,OSError) as exc:
            raise web.HTTPBadRequest(text=str(exc))
