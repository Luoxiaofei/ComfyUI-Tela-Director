import {api} from "../../scripts/api.js";
import {mediaUrl} from "./director_media.js";

function element(tag,text){
    const node=document.createElement(tag);
    if(text)node.textContent=text;
    return node;
}

export async function openFilms(host,project,current,exportShot,facefixShot){
    const dialog=element("dialog"),head=element("header"),title=element("h2","成片库");
    dialog.className="director-review film-library";
    dialog.setAttribute("aria-label","成片库");
    const close=element("button","关闭");close.onclick=()=>dialog.close();head.append(title,close);
    const tools=element("nav"),filter=element("select"),list=element("div"),viewer=element("section");
    filter.setAttribute("aria-label","筛选成片");tools.append(filter);
    list.className="film-list";viewer.textContent="正在读取成片…";
    const body=element("div");body.className="film-body";body.append(list,viewer);
    dialog.append(head,tools,body);
    const article=host.querySelector("article");
    const video=element("video");
    video.controls=true;video.playsInline=true;video.preload="auto";
    const status=element("small");status.setAttribute("role","status");
    const heading=element("strong"), timeline=element("p");
    const hd=element("button","高清放大 2×");
    hd.type="button";hd.hidden=true;tools.append(hd);
    const ff=element("button","局部修脸 FaceFix…");
    ff.type="button";ff.hidden=true;tools.append(ff);
    async function openFaceFixModal(item){
        const version=Number(item.label.slice(1));
        if(!version)return;
        const modal=element("dialog");modal.className="director-review";
        modal.style.maxWidth="680px";
        const mh=element("header"),mt=element("h2",`多人局部修脸 FaceFix · ${item.shot} ${item.label}`);
        const mc=element("button","取消");mc.type="button";mc.onclick=()=>modal.close();
        mh.append(mt,mc);
        const bodyWrap=element("div");bodyWrap.style.cssText="display:grid;gap:12px;padding:12px 0;";
        const detRow=element("label");detRow.style.cssText="display:flex;align-items:center;gap:8px;flex-wrap:wrap;";
        const detSel=element("select");detSel.style.flex="1";
        detRow.append(element("span","人脸检测模型"),detSel);
        const content=element("div");content.style.cssText="display:grid;gap:10px;";
        bodyWrap.append(detRow,content);
        modal.append(mh,bodyWrap);article.append(modal);
        modal.onclose=()=>modal.remove();
        modal.showModal();
        let catalog={yolo_models:[]};
        try{
            const catRes=await api.fetchApi("/tela-director/assets-catalog",{cache:"no-store"});
            if(catRes.ok)catalog=await catRes.json();
        }catch{}
        for(const m of (catalog.yolo_models||[])){
            detSel.append(Object.assign(element("option",m),{value:m}));
        }
        async function loadPlan(selectedModel){
            content.replaceChildren(element("small","正在检测镜头中的人物并生成编号预览图…"));
            try{
                const planRes=await api.fetchApi("/tela-director/facefix-plan",{
                    method:"POST",
                    headers:{"Content-Type":"application/json"},
                    body:JSON.stringify({project,shot:item.shot,version,detector_model:selectedModel||""}),
                });
                if(!planRes.ok)throw Error(await planRes.text());
                const plan=await planRes.json();
                if(!detSel.options.length&&plan.detector_model){
                    detSel.append(Object.assign(element("option",plan.detector_model),{value:plan.detector_model}));
                }
                if(plan.detector_model)detSel.value=plan.detector_model;
                if(!modal.open)return;
                content.replaceChildren();
                const faces=plan.faces||[];
                if(plan.preview_image){
                    const prevBox=element("div");prevBox.style.cssText="display:grid;gap:4px;justify-items:center;background:rgba(0,0,0,.28);padding:8px;border-radius:6px;";
                    const img=element("img");img.src=plan.preview_image;img.alt="人脸编号预览";
                    img.style.cssText="max-height:260px;max-width:100%;object-fit:contain;border-radius:4px;";
                    prevBox.append(img,element("small",`第 ${plan.preview_frame} 帧 · 检测到 ${faces.length} 张持续人脸（按从左到右编号）`));
                    content.append(prevBox);
                }
                if(!faces.length){
                    content.append(element("p","未检测到可稳定跟踪的人脸。可以尝试切换更强的人脸检测模型（如 face_yolov8m.pt）。"));
                    return;
                }
                const rowsState=[];
                const listBox=element("div");listBox.style.cssText="display:grid;gap:8px;";
                const updateBtn=()=>{
                    const count=rowsState.filter(r=>r.check.checked).length;
                    go.disabled=count===0;
                    go.textContent=count?`确认提交修脸（已选 ${count} 人）`:"请至少勾选 1 位人物";
                };
                for(const face of faces){
                    const row=element("div");
                    row.style.cssText="display:grid;grid-template-columns:auto 1fr 1fr;gap:8px;align-items:center;padding:8px;border-radius:6px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);";
                    const head=element("label");head.style.cssText="display:flex;align-items:center;gap:6px;cursor:pointer;white-space:nowrap;";
                    const check=element("input");check.type="checkbox";check.checked=true;
                    const badge=element("strong",`#${face.id} ${face.pos_label}`);
                    badge.style.color=face.color||"#2ed573";
                    const metaTxt=element("small",`${face.bw}×${face.bh}px · ${Math.round((face.avg_conf||0)*100)}%`);
                    metaTxt.style.opacity="0.75";
                    head.append(check,badge,metaTxt);
                    const portSel=element("select");portSel.style.minWidth="0";
                    portSel.append(Object.assign(element("option","不带人物图（自然清晰化）"),{value:""}));
                    for(const p of (plan.pictures||[])){
                        portSel.append(Object.assign(element("option",p),{value:p}));
                    }
                    const denSel=element("select");denSel.style.minWidth="0";
                    for(const [v,t] of [
                        ["0.3","0.30 · 微修保表情（1步）"],
                        ["0.4","0.40 · 中等修脸"],
                        ["0.5","0.50 · 人物图矫正五官（2步）"],
                        ["0.65","0.65 · 强重绘（3步）"],
                    ]){
                        denSel.append(Object.assign(element("option",t),{value:v}));
                    }
                    portSel.onchange=()=>{
                        if(portSel.value&&denSel.value==="0.3")denSel.value="0.5";
                    };
                    check.onchange=updateBtn;
                    row.append(head,portSel,denSel);
                    listBox.append(row);
                    rowsState.push({face_id:face.id,check,portSel,denSel});
                }
                content.append(listBox);
                content.append(element("small",`目标版本：${item.shot} ${item.label}（${plan.size}，${plan.frames} 帧）。将按勾选顺序逐人局部修脸并贴回原画，保存为新「修脸版」，原音轨、接缝与母版保持不变。`));
                const foot=element("nav");foot.style.cssText="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;";
                const go=element("button","确认提交修脸");go.type="button";
                go.onclick=async()=>{
                    const targets=rowsState.filter(r=>r.check.checked).map(r=>({
                        face_id:r.face_id,
                        portrait:r.portSel.value,
                        denoise:Number(r.denSel.value),
                    }));
                    if(!targets.length)return;
                    go.disabled=true;
                    try{
                        await facefixShot(item.shot,version,{
                            targets,
                            detector_model:detSel.value,
                            facefix_megapixels:1.25,
                        });
                        modal.close();dialog.close();
                    }catch(err){updateBtn();alert(err.message);}
                };
                foot.append(go);content.append(foot);
                updateBtn();
            }catch(err){
                content.replaceChildren(element("p","检测失败："+err.message));
            }
        }
        detSel.onchange=()=>loadPlan(detSel.value);
        await loadPlan(detSel.value);
    }
    let selectedPath;
    const ready=()=>{status.textContent="";};
    video.oncanplay=video.onplaying=ready;
    video.onwaiting=()=>{status.textContent="正在缓冲…";};
    video.onerror=()=>{status.textContent="视频读取失败，请重新选择。";};
    article.append(dialog);
    dialog.onclose=()=>{
        video.pause();video.removeAttribute("src");video.load();dialog.remove();
    };
    dialog.showModal();
    try{
        const response=await api.fetchApi("/tela-director/film-library?"+new URLSearchParams({project}),{cache:"no-store"});
        if(!response.ok)throw Error([404,405].includes(response.status)?"请重启 ComfyUI 以加载成片库。":await response.text());
        if(!dialog.open)return;
        const items=await response.json();
        const ids=[...new Set(items.map(item=>item.shot).filter(Boolean))].sort();
        for(const [value,label] of [["","全部成片"],["edits","拼接成片"],...ids.map(id=>[id,id+(id===current?" · 当前镜":"")])]){
            const option=element("option",label);option.value=value;filter.append(option);
        }
        function render(){
            list.replaceChildren();hd.hidden=true;ff.hidden=true;
            const visible=items.filter(item=>!filter.value||(filter.value==="edits"?!item.shot:item.shot===filter.value));
            if(!visible.length){
                video.pause();video.removeAttribute("src");video.load();selectedPath=null;
                viewer.textContent="这里还没有成片";return;
            }
            for(const item of visible){
                const label=item.shot?[item.shot,item.label,item.title].filter(Boolean).join(" · "):item.label;
                const b=element("button",label),time=new Date(item.updated*1000).toLocaleString();
                b.type="button";b.setAttribute("aria-pressed","false");
                if(item.hd)b.append(element("small","已有高清 2×"));
                if(item.preview)b.append(element("small","仅预览 · 无完整母版"));
                if(item.derived)b.append(element("small",(item.operation==="facefix"?"修脸版 · 来自 ":"接缝版 · 来自 ")+item.derived));
                if(item.seconds!=null)b.append(element("small",(item.derived?"处理耗时 ":"生成耗时 ")+item.seconds.toFixed(1)+" 秒"));
                b.append(element("small",time+(item.frames?" · "+(item.frames/24).toFixed(2)+" 秒":"")));
                b.onclick=()=>{
                    for(const row of list.children)row.setAttribute("aria-pressed",String(row===b));
                    heading.textContent=label;
                    hd.hidden=!item.shot||(!item.hd&&item.preview);
                    ff.hidden=!facefixShot||!item.shot||item.preview;
                    ff.onclick=()=>openFaceFixModal(item);
                    hd.textContent=item.hd?"播放高清 2×":"高清放大 2×";
                    hd.onclick=()=>{
                        if(!item.hd){
                            dialog.close();exportShot(item);return;
                        }
                        const high=selectedPath===item.path;
                        selectedPath=high?item.path.replace(/shot\.mp4$/,"shot_2x.mp4"):item.path;
                        hd.textContent=high?"返回原尺寸":"播放高清 2×";
                        heading.textContent=label+(high?" · 高清 2×":"");
                        video.src=mediaUrl("output",selectedPath);video.load();
                    };
                    timeline.textContent=item.timeline?.join(" → ")||"";
                    timeline.hidden=!timeline.textContent;
                    if(!viewer.contains(video))viewer.replaceChildren(heading,video,status,timeline);
                    if(selectedPath===item.path && !video.error)return;
                    selectedPath=item.path;
                    status.textContent="正在加载视频…";
                    video.src=mediaUrl("output",item.path);
                    video.load();
                };
                list.append(b);
                if(item.path===selectedPath)b.click();
            }
            if(!list.querySelector('[aria-pressed="true"]'))list.firstElementChild?.click();
        }
        filter.onchange=render;render();
    }catch(e){viewer.textContent=e.message;}
}
