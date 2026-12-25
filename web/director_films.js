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
        const mh=element("header"),mt=element("h2",`局部修脸 FaceFix · ${item.shot} ${item.label}`);
        const mc=element("button","取消");mc.type="button";mc.onclick=()=>modal.close();
        mh.append(mt,mc);
        const form=element("div");form.style.cssText="display:grid;gap:10px;padding:12px 0;";
        const msg=element("small","正在读取检测模型与本镜参考图…");
        form.append(msg);
        modal.append(mh,form);article.append(modal);
        modal.onclose=()=>modal.remove();
        modal.showModal();
        try{
            const [catRes,planRes]=await Promise.all([
                api.fetchApi("/tela-director/assets-catalog",{cache:"no-store"}),
                api.fetchApi("/tela-director/facefix-plan",{method:"POST",headers:{"Content-Type":"application/json"},
                    body:JSON.stringify({project,shot:item.shot,version})}),
            ]);
            if(!planRes.ok)throw Error(await planRes.text());
            const catalog=catRes.ok?await catRes.json():{yolo_models:[]};
            const plan=await planRes.json();
            form.replaceChildren();
            const addRow=(labelText,ctrl)=>{
                const wrap=element("label");wrap.style.cssText="display:grid;gap:4px;";
                wrap.append(element("span",labelText),ctrl);form.append(wrap);
            };
            const denoiseSel=element("select");
            for(const [v,t] of [["0.3","0.30 · 微修保表情（1步，推荐原画清晰化）"],["0.5","0.50 · 人物参考矫正五官（2步）"],["0.4","0.40 · 中等修脸"],["0.65","0.65 · 强重绘（3步，表情可能微变）"]]){
                const o=element("option",t);o.value=v;denoiseSel.append(o);
            }
            addRow("重绘强度（Canvas Denoise）",denoiseSel);
            const portSel=element("select");
            portSel.append(Object.assign(element("option","不带人物图（仅自然清晰化）"),{value:""}));
            for(const p of (plan.pictures||[])){
                portSel.append(Object.assign(element("option",p),{value:p}));
            }
            addRow("引导人物参考图（Portrait FaceFix，可选）",portSel);
            const detSel=element("select");
            for(const m of (catalog.yolo_models||[plan.detector_model]).filter(Boolean)){
                detSel.append(Object.assign(element("option",m),{value:m}));
            }
            if(plan.detector_model)detSel.value=plan.detector_model;
            addRow("人脸检测模型（models/ultralytics/bbox/）",detSel);
            const hint=element("small",`目标版本：${item.shot} ${item.label}（${plan.size}，${plan.frames} 帧）。修脸后将保存为新「修脸版」，保留原音轨、接缝与母版，不覆盖原版本。`);
            form.append(hint);
            const foot=element("nav");foot.style.cssText="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;";
            const go=element("button","确认提交修脸");go.type="button";
            go.onclick=async()=>{
                go.disabled=true;
                try{
                    await facefixShot(item.shot,version,{
                        denoise:Number(denoiseSel.value),
                        portrait:portSel.value,
                        detector_model:detSel.value,
                        facefix_megapixels:1.25,
                    });
                    modal.close();dialog.close();
                }catch(err){go.disabled=false;alert(err.message);}
            };
            foot.append(go);form.append(foot);
        }catch(err){msg.textContent=err.message;}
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
