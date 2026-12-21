"""Only clean explicitly selected generated takes. Never accept filesystem paths from clients."""
import hashlib
import json
import re

FILES = ("frames.npy", "audio.npy", "av.safetensors")


def plan_cleanup(root, spec):
    protected = set()
    candidates = []
    def keep(shot, version):
        if version:
            number = int(str(version).removeprefix("v"))
            protected.add((shot.casefold(),number))

    for s in spec["shots"]:
        keep(s["id"],s.get("take"))
        if s.get("source_version") not in (None,"selected"):
            keep(s["source"],s["source_version"])
    for edit in (root/"edits").glob("episode_*"):
        timeline=json.loads((edit/"edit.json").read_text("utf8"))["timeline"]
        if not timeline:
            raise ValueError("成片记录不完整，已停止清理。")
        for row in timeline:
            if not re.fullmatch(r"v[0-9]+",str(row["take"])):
                raise ValueError("成片引用版本缺失。")
            keep(row["shot"],row["take"])

    for shot in (root/"shots").glob("*"):
        if not shot.is_dir():
            continue
        if shot.resolve()!=root.resolve()/"shots"/shot.name:
            raise ValueError("不清理链接目录。")
        versions=[]
        generated=[]
        for path in shot.glob("v*"):
            if not re.fullmatch(r"v[0-9]+",path.name):
                continue
            if path.resolve()!=shot.resolve()/path.name:
                raise ValueError("不清理链接目录。")
            meta=json.loads((path/"take.json").read_text("utf8"))
            if meta.get("derived_from") and (path/"frames.npy").is_file():
                keep(shot.name,meta["derived_from"])
            if meta.get("parent") is not None:
                if not isinstance(meta["parent"],list) or len(meta["parent"])!=2 or not meta["parent"][1]:
                    raise ValueError("父版本记录异常，已停止清理。")
                keep(*meta["parent"])
            version=int(path.name[1:])
            if not all((path/f).is_file() for f in FILES[:2]):
                continue
            versions.append(version)
            if meta.get("operation")!="refinish":
                generated.append(version)
            if (meta.get("imported") or not meta.get("signature") or "parent" not in meta
                    or meta.get("shot")!=shot.name or meta.get("version")!=version
                    or not (path/"shot.mp4").is_file() or not (path/"shot.mp4").stat().st_size):
                continue
            files=[path/name for name in FILES if (path/name).is_file()]
            if any(f.resolve()!=path.resolve()/f.name for f in files):
                continue
            candidates.append((shot.name,version,path,files))
        for v in sorted(versions)[-2:]+sorted(generated)[-2:]:
            keep(shot.name,v)
    rows={}
    for shot,v,path,files in candidates:
        if (shot.casefold(),v) in protected:
            continue
        stats=[(f.name,f.stat().st_size,f.stat().st_mtime_ns) for f in files]
        label=f"{shot}/{path.name}"
        key=hashlib.sha256(json.dumps([spec["project"],label,stats]).encode()).hexdigest()
        rows[key]=(dict(key=key,label=label,size=sum(x[1] for x in stats)), files)
    return rows


def clean(root,spec,selected):
    rows=plan_cleanup(root,spec)
    if not isinstance(selected,list) or not selected or not set(selected)<=rows.keys():
        raise ValueError("版本状态已变化，请重新预览。")
    for key in set(selected):
        for path in rows[key][1]:
            path.unlink()
