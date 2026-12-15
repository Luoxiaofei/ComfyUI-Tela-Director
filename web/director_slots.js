const groups = {Picture:"pictures", Audio:"voices"};
const token = /<(Picture|Audio)\s+(\d+)>/gi;
const freshId = () => crypto.randomUUID();

export function initialize(doc) {
    doc.shared ??= {};
    for (const key of Object.values(groups)) {
        const shared = doc.shared;
        shared[key] ??= [];
        const ids = key + "_ids";
        shared[ids] = shared[key].map((_,i) => shared[ids]?.[i] ?? freshId());
        for (const shot of doc.shots) {
            if (!Array.isArray(shot[key])) continue;
            shot[ids] = shot[key].map((path,i) => {
                const occurrence = shot[key].slice(0,i+1).filter(p=>p===path).length;
                const matches = shared[key].map((p,j)=>p===path ? j : -1).filter(j=>j>=0);
                return shot[ids]?.[i] ?? shared[ids][matches[occurrence-1]] ?? freshId();
            });
        }
    }
    for (const shot of doc.shots) {
        shot.local_prompt ??= shot.prompt ?? "";
        for (const role of ["opening","ending"]) {
            if (shot[role]) shot[role+"_id"] ??= freshId();
            else delete shot[role+"_id"];
        }
    }
    return doc;
}

function slots(doc, shot, key) {
    const source = shot?.[key] != null ? shot : doc.shared;
    const ids = [...source[key+"_ids"]];
    if (key==="pictures" && shot?.opening) ids.unshift(shot.opening_id);
    if (key==="pictures" && shot?.ending) ids.push(shot.ending_id);
    return ids;
}
function orders(doc,shot) {
    return Object.fromEntries(Object.values(groups).map(k=>[k,slots(doc,shot,k)]));
}
function remap(text, before, after, strict,onMissing) {
    return text.replace(token,(original,kind,number)=>{
        const key=groups[kind.toLowerCase()==="audio"?"Audio":"Picture"];
        const old=before[key][Number(number)-1];
        const next=after[key].indexOf(old);
        if(next<0 && strict && old) throw Error("先移除提示词中对 "+original+" 的引用，再移除对应素材。");
        if(next<0){onMissing?.(key,Number(number)-1,original);return original;}
        return "<"+(key==="pictures"?"Picture":"Audio")+" "+(next+1)+">";
    });
}
export function compile(doc) {
    initialize(doc);
    for(const shot of doc.shots) {
        const issues=[];
        const missing=(key,index,token)=>{
            if(issues.some(x=>x.key===key&&x.index===index))return;
            issues.push({key,index,token,path:doc.shared[key][index]||""});
        };
        const common = shot.inherit_prompt!==false && doc.shared.prompt
            ? remap(doc.shared.prompt,orders(doc,null),orders(doc,shot),false,missing) : "";
        if(issues.length){
            shot.prompt_issues=issues;
            shot.prompt=""; // An older executor also rejects an unresolved prompt before sampling.
        }else{
            delete shot.prompt_issues;
            shot.prompt=[common,shot.local_prompt].filter(Boolean).join("\n\n");
        }
    }
}
export function editSlots(doc, mutate) {
    initialize(doc);
    const before=orders(doc,null), old=doc.shots.map(s=>orders(doc,s));
    mutate();
    doc.shared.prompt=remap(doc.shared.prompt||"",before,orders(doc,null),true);
    doc.shots.forEach((s,i)=>{s.local_prompt=remap(s.local_prompt,old[i],orders(doc,s),true);});
}
export function ownList(doc, shot, key) {
    const owner=shot || doc.shared;
    if(owner[key]==null){
        owner[key]=[...doc.shared[key]];
        owner[key+"_ids"]=[...doc.shared[key+"_ids"]];
    }
    return owner;
}
export function cardChange(doc,shot,key,index,operation,value) {
    editSlots(doc,()=>{
        if(key==="opening"||key==="ending"){
            shot[key]=value;
            if(value)shot[key+"_id"]??=freshId();else delete shot[key+"_id"];
            return;
        }
        const owner=ownList(doc,shot,key), paths=owner[key],ids=owner[key+"_ids"];
        if(operation==="move"){
            paths.splice(value,0,paths.splice(index,1)[0]);
            ids.splice(value,0,ids.splice(index,1)[0]);
        } else if(operation==="remove"){paths.splice(index,1);ids.splice(index,1);}
        else if(index===paths.length){paths.push(value);ids.push(freshId());}
        else paths[index]=value;
    });
}

export function assignRole(doc,shot,source,index,target) {
    if(source===target)return;
    if(shot.mode==="continue" && target==="opening")throw Error("续拍首帧由来源视频提供。");
    editSlots(doc,()=>{
        const owner=ownList(doc,shot,"pictures");
        const paths=owner.pictures, ids=owner.pictures_ids;
        const take=source==="pictures"?[paths[index],ids[index]]:[shot[source],shot[source+"_id"]];
        if(!take[0])throw Error("所选图片不存在。");
        const displaced=target==="pictures"?null:[shot[target],shot[target+"_id"]];
        if(source==="pictures"){
            paths.splice(index,1);ids.splice(index,1);
            if(displaced?.[0]){paths.splice(index,0,displaced[0]);ids.splice(index,0,displaced[1]);}
        }else{
            shot[source]=displaced?.[0]||"";
            if(shot[source])shot[source+"_id"]=displaced[1];else delete shot[source+"_id"];
        }
        if(target==="pictures"){
            const pos=source==="opening"?0:paths.length;
            paths.splice(pos,0,take[0]);ids.splice(pos,0,take[1]);
        }else{
            shot[target]=take[0];shot[target+"_id"]=take[1];
        }
        if(shot.mode==="keyframes"&&!(shot.opening&&shot.ending))shot.mode="cut";
    });
}

export function restoreShared(doc,shot,key,index) {
    if(!doc.shared[key][index])throw Error("请先在公共素材中添加这个编号，或修改公共提示词。");
    if(slots(doc,shot,key).length>=(key==="pictures"?9:3))throw Error("本镜素材已满，请先腾出一个位置。");
    editSlots(doc,()=>{
        const owner=ownList(doc,shot,key);
        owner[key].push(doc.shared[key][index]);
        owner[key+"_ids"].push(doc.shared[key+"_ids"][index]);
    });
}
