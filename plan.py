"""Manifest rules shared by the planner and executor. List order is editing order."""
import heapq
import json
import math
from pathlib import Path, PureWindowsPath
import re

FULL, SINGLE, ASSEMBLE, CHECK = ACTIONS = ("整集生成并拼接", "只重做当前镜", "只拼接已有版本", "检查清单")
PENDING = "生成待拍镜头"
PICK_RENDER = "生成勾选镜头"
PICK_EDIT = "只拼接勾选版本"
MODES = ("keyframes", "continue", "cut")
CONTINUATION_MODES = ("audio_video", "video_only", "audio_only")
PICTURE_SIZE_MODES = ("auto", "max", "custom")


def identifier(s):
    if not isinstance(s,str) or not re.fullmatch(r"[\w-]{1,80}",s) or PureWindowsPath(s).is_reserved():
        raise ValueError(f"无效项目或镜头 ID：{s!r}；可用文字、数字、下划线、短横线。")
    return s


def integer(v, label, maximum=None):
    if type(v) is not int or v<0 or maximum is not None and v>maximum:
        raise ValueError(f"{label} 需要非负整数。")
    return v


def paths(v,label):
    if not isinstance(v,list) or any(not isinstance(p,str) or not p.strip() for p in v):
        raise ValueError(f"{label} 需要文件名列表。")
    return list(v)


def input_path(root,value):
    raw=Path(value)
    if raw.is_absolute() or raw.drive:
        raise ValueError(f"素材使用 input 下的相对路径：{value}")
    p=(root/raw).resolve()
    if not p.is_relative_to(root.resolve()) or not p.is_file():
        raise ValueError(f"素材不存在或不在 input 下：{value}")
    return p


def check_join(options, label, *, partial=False):
    keys={"color_match","flow_transition","transition_frames"}
    if not isinstance(options,dict) or options.keys()-keys or (not partial and options.keys()!=keys):
        raise ValueError(f"{label}：无效的接缝设置。")
    for k,v in options.items():
        if k=="color_match" and v=="fade":
            continue
        if not (type(v) is int and 1<=v<=22 if k=="transition_frames" else type(v) is bool):
            raise ValueError(f"{label}：无效的 {k}。")


def check_picture_options(options, label):
    if options is None:
        return {}
    if not isinstance(options, dict):
        raise ValueError(f"{label}：picture_options 需要字典格式。")
    cleaned = {}
    for key, slot in options.items():
        if not isinstance(key, str) or not key.strip() or not isinstance(slot, dict):
            raise ValueError(f"{label}：无效的参考图设置项 {key!r}。")
        prompt_only = slot.get("prompt_only", False)
        size_mode = slot.get("size_mode", "auto")
        megapixels = slot.get("megapixels", 1.0)
        if type(prompt_only) is not bool:
            raise ValueError(f"{label}：{key} 的 prompt_only 需要布尔值。")
        if size_mode not in PICTURE_SIZE_MODES:
            raise ValueError(f"{label}：{key} 的 size_mode 必须为 auto、max 或 custom。")
        if size_mode == "custom":
            if type(megapixels) not in (int, float) or not math.isfinite(megapixels) or not (0.01 <= megapixels <= 16):
                raise ValueError(f"{label}：{key} 的 megapixels 须在 0.01 到 16 之间。")
        if prompt_only or size_mode != "auto":
            entry = {"prompt_only": prompt_only, "size_mode": size_mode}
            if size_mode == "custom":
                entry["megapixels"] = float(megapixels)
            cleaned[key] = entry
    return cleaned


def check_refmods(items, label):
    if items is None:
        return []
    if not isinstance(items, list):
        raise ValueError(f"{label}：refmods 需要列表格式。")
    cleaned = []
    for idx, item in enumerate(items, 1):
        if not isinstance(item, dict) or not isinstance(item.get("refmod"), str) or not item["refmod"].strip():
            raise ValueError(f"{label}：第 {idx} 个 RefMod 缺少文件名。")
        strength = item.get("strength", 1.0)
        copies = item.get("copies", 1)
        if type(strength) not in (int, float) or not math.isfinite(strength) or not (0.0 <= strength <= 1.0):
            raise ValueError(f"{label}：RefMod 强度须在 0 到 1 之间。")
        if type(copies) is not int or not (1 <= copies <= 10):
            raise ValueError(f"{label}：RefMod 副本数须为 1 到 10 的整数。")
        if item["refmod"] == "none" or strength == 0:
            continue
        cleaned.append({"refmod": item["refmod"], "strength": float(strength), "copies": copies})
    return cleaned


def parse(text):
    spec=json.loads(text)
    if not isinstance(spec,dict) or spec.get("schema")!=1:
        raise ValueError("需要 schema=1 的导演台清单。")
    identifier(spec.get("project"))
    shots=spec.get("shots")
    if not isinstance(shots,list) or not shots:
        raise ValueError("至少添加一镜。")
    shared=spec.get("shared",{})
    for key in ("pictures","voices"):paths(shared.get(key,[]),key)
    if shared.get("picture_options") is not None:
        check_picture_options(shared.get("picture_options"),"共用素材")
    if shared.get("refmods") is not None:
        check_refmods(shared.get("refmods"),"共用素材")
    ids=set()
    for s in shots:
        i=identifier(s["id"])
        if i.casefold() in ids:raise ValueError(f"镜头 ID 重复：{i}")
        ids.add(i.casefold())
        if s.get("mode") not in MODES:raise ValueError(f"{i}：未知入镜方式。")
        check_join(s.get("overrides",{}),i,partial=True)
        sec=s.get("seconds")
        if type(sec) not in (int,float) or not math.isfinite(sec) or not (0<sec and (sec<=150 or s.get("imported_frames"))):
            raise ValueError(f"{i}：时长须在 0 到 150 秒之间。")
        integer(s.get("seed",0),"seed",2**53-1)
        integer(s.get("take",0),"采用版本")
        if s["mode"]=="continue":
            identifier(s.get("source"))
            v=s.get("source_version","selected")
            if v!="selected":integer(v,"来源版本")
            cm=s.get("continuation_mode","audio_video")
            if cm not in CONTINUATION_MODES:
                raise ValueError(f"{i}：未知续拍声音模式 {cm!r}。")
            if s.get("drift_anchor") is not None and type(s["drift_anchor"]) is not bool:
                raise ValueError(f"{i}：drift_anchor 需要布尔值。")
            if s.get("drift_strength") is not None:
                ds=s["drift_strength"]
                if type(ds) not in (int,float) or not math.isfinite(ds) or not (0.0<=ds<=1.0):
                    raise ValueError(f"{i}：drift_strength 须在 0 到 1 之间。")
        for key in ("pictures","voices"):
            if s.get(key) is not None:paths(s[key],key)
        if s.get("picture_options") is not None:
            check_picture_options(s.get("picture_options"),i)
        if s.get("refmods") is not None:
            check_refmods(s.get("refmods"),i)
    return spec


def geometry(s):
    if s.get("imported_frames"):
        frames=integer(s["imported_frames"],"导入帧数")
        return frames,frames
    continuation=s["mode"]=="continue"
    target=round(s["seconds"]*24)
    n=(22+17*max(1,math.floor(s["seconds"]*24/17+.5)) if continuation else
       max(5,target)+(5-max(5,target))%17)
    if n>3600:raise ValueError(f"{s['id']}：采样长度超过 H3 节点上限。")
    return n,n-(22 if continuation else 0)


def assets(spec,s):
    def refs(k):
        return s[k] if s.get(k) is not None else spec.get("shared",{}).get(k,[])
    opening=s.get("opening","")
    ending=s.get("ending","")
    if s["mode"]=="keyframes" and not (opening and ending):
        raise ValueError(f"{s['id']}：首尾帧生成需要两张锚定图。")
    if s["mode"]=="continue" and opening:
        raise ValueError(f"{s['id']}：续拍的开头来自旧镜头，请清空首帧图。")
    pics=([opening] if opening else [])+refs("pictures")+([ending] if ending else [])
    voices=refs("voices")
    if len(pics)>9 or len(voices)>3 or (voices and not pics and s["mode"]!="continue"):
        raise ValueError(f"{s['id']}：最多 9 图、3 音色；普通音色参考需要图片。")
    if s.get("prompt_issues"):
        missing = "、".join(f"{item['token']} {item.get('path') or '公共槽位为空'}" for item in s["prompt_issues"])
        raise ValueError(f"{s['id']} 缺少公共提示词引用：{missing}。请补回素材或修改公共提示词。")
    prompt=s.get("prompt","")
    if not isinstance(prompt,str) or not prompt.strip():raise ValueError(f"{s['id']}：提示词为空。")
    for kind,num in re.findall(r"<(Picture|Audio|Video)\s+(\d+)>",prompt,re.I):
        if not 1<=int(num)<={"picture":len(pics),"audio":len(voices),"video":0}[kind.lower()]:
            raise ValueError(f"{s['id']}：提示词引用不存在的 <{kind} {num}>。")
    return pics,voices


def shot_picture_options(spec, s):
    merged = {}
    shared = (spec.get("shared") or {}).get("picture_options")
    if shared:
        merged.update(check_picture_options(shared, "共用素材"))
    local = s.get("picture_options")
    if local:
        merged.update(check_picture_options(local, s["id"]))
    return merged


def shot_refmods(spec, s):
    if s.get("refmods") is not None:
        return check_refmods(s["refmods"], s["id"])
    return check_refmods((spec.get("shared") or {}).get("refmods"), "共用素材")


def selected_shots(spec):
    selected = spec.get("selected", [])
    if not isinstance(selected, list) or any(not isinstance(i, str) for i in selected):
        raise ValueError("勾选列表格式错误。")
    ids = set(selected)
    shots = [s for s in spec["shots"] if s["id"] in ids]
    if ids.difference(s["id"] for s in shots):
        raise ValueError("勾选列表含已移除的镜头。")
    if not shots:
        raise ValueError("请先在 #1 导演台勾选镜头。")
    return shots


def edit_shots(spec, action):
    return selected_shots(spec) if action == PICK_EDIT else spec["shots"]


def render_order(spec,action):
    shots=spec["shots"]
    if action in (ASSEMBLE, PICK_EDIT):return []
    if action == PICK_RENDER:shots = selected_shots(spec)
    if action==SINGLE:
        active=spec.get("active")
        if active not in {s['id'] for s in shots}:raise ValueError("请在导演台选中要重做的镜头。")
        return [active]
    index={s['id']:i for i,s in enumerate(shots)}
    parents={};children={}
    for s in shots:
        i=s["id"]
        if (action == PICK_RENDER or not s.get("take")) and s["mode"]=="continue" and s.get("source_version","selected")=="selected":
            parent=s["source"]
            if parent not in index and action == PICK_RENDER:continue
            if parent not in index:raise ValueError(f"{i}：来源 {parent} 不在清单中，请指定已保存的版本。")
            parents[i]=parent
            children.setdefault(parent,[]).append(i)
    ready=[index[i] for i in index if i not in parents];heapq.heapify(ready)
    order=[]
    while ready:
        i=shots[heapq.heappop(ready)]["id"];order.append(i)
        for child in children.get(i,[]):heapq.heappush(ready,index[child])
    if len(order)!=len(shots):raise ValueError("续拍依赖成环。请选择已有版本，或改为独立镜头。")
    return order
