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
        for key in ("pictures","voices"):
            if s.get(key) is not None:paths(s[key],key)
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
