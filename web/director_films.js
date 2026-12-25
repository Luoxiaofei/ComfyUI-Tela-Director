import {api} from "../../scripts/api.js";
import {mediaUrl} from "./director_media.js";
import {pick} from "./director_cards.js";

function element(tag,text){
    const node=document.createElement(tag);
    if(text)node.textContent=text;
    return node;
}

async function uploadPortrait(file){
    if(file.type&&!file.type.startsWith("image/"))throw Error("请选择图片文件。");
    const body=new FormData();
    body.append("image",file);body.append("type","input");body.append("subfolder","director_assets");
    const r=await api.fetchApi("/upload/image",{method:"POST",body});
    if(!r.ok)throw Error(await r.text());
    const item=await r.json();
    return [item.subfolder,item.name].filter(Boolean).join("/");
}

function previewPortrait(host,path){
    const name=path.replaceAll("\\","/").split("/").pop();
    const d=element("dialog"),head=element("header"),stage=element("div"),img=element("img");
    d.className="lightbox";d.setAttribute("aria-label","人物参考图预览 · "+name);
    const title=element("strong",name);title.title=path;
    const close=element("button","×");close.type="button";close.setAttribute("aria-label","关闭预览");close.onclick=()=>d.close();
    head.append(title,close);
    stage.className="preview-stage";img.alt=name;img.src=mediaUrl("input",path);
    stage.append(img);d.append(head,stage);host.append(d);
    d.onclick=e=>{
        if(e.target!==d)return;
        const r=d.getBoundingClientRect();
        if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();
    };
    d.onclose=()=>d.remove();d.showModal();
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
        const modal=element("dialog");modal.className="director-review facefix-modal";
        modal.style.cssText="width:min(1080px,94vw);max-width:94vw;max-height:88vh;overflow:hidden;padding:18px 20px;";
        const shell=element("div");
        shell.className="ff-shell";
        shell.style.cssText="display:flex;flex-direction:column;gap:12px;max-height:calc(88vh - 36px);overflow:hidden;";
        const mh=element("header");
        mh.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:12px;flex:0 0 auto;flex-wrap:wrap;padding-bottom:10px;border-bottom:1px solid rgba(255,255,255,.1);";
        const mt=element("h2",`多人局部修脸 FaceFix · ${item.shot} ${item.label}`);
        mt.style.cssText="margin:0;font-size:16px;";
        const headRight=element("div");
        headRight.style.cssText="display:flex;align-items:center;gap:8px;flex-wrap:wrap;";
        const engLabel=element("small","引擎");engLabel.style.color="#9fb0c6";
        const engSel=element("select");engSel.style.cssText="width:auto;min-width:190px;";
        for(const [v,t] of [
            ["h3","H3 视频重绘（中近景·参考图）"],
            ["restore","极速复原（远景小脸·秒级）"],
        ]){
            engSel.append(Object.assign(element("option",t),{value:v}));
        }
        const rmLabel=element("small","复原模型");rmLabel.style.color="#9fb0c6";rmLabel.hidden=true;
        const rmSel=element("select");rmSel.style.cssText="width:auto;min-width:150px;";rmSel.hidden=true;
        const detLabel=element("small","检测模型");detLabel.style.color="#9fb0c6";
        const detSel=element("select");detSel.style.cssText="width:auto;min-width:150px;";
        const resLabel=element("small","分辨率");resLabel.style.color="#9fb0c6";
        const resSel=element("select");resSel.style.cssText="width:auto;min-width:160px;";
        for(const [v,t] of [["1x","1× 原尺寸（存为新版本）"],["2x","2× 高清修脸（推荐远景）"]]){
            resSel.append(Object.assign(element("option",t),{value:v}));
        }
        resSel.value=item.hd_facefix?"2x":"1x";
        const mc=element("button","取消");mc.type="button";mc.onclick=()=>modal.close();
        headRight.append(engLabel,engSel,rmLabel,rmSel,resLabel,resSel,detLabel,detSel,mc);
        mh.append(mt,headRight);
        const content=element("div");
        content.style.cssText="flex:1;min-height:0;overflow:hidden;display:flex;flex-direction:column;";
        const foot=element("footer");
        foot.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:12px;flex:0 0 auto;padding-top:10px;border-top:1px solid rgba(255,255,255,.1);";
        foot.hidden=true;
        shell.append(mh,content,foot);
        modal.append(shell);article.append(modal);
        modal.onclose=()=>modal.remove();
        modal.showModal();
        let catalog={yolo_models:[],restore_models:[]};
        try{
            const catRes=await api.fetchApi("/tela-director/assets-catalog",{cache:"no-store"});
            if(catRes.ok)catalog=await catRes.json();
        }catch{}
        for(const m of (catalog.yolo_models||[])){
            detSel.append(Object.assign(element("option",m),{value:m}));
        }
        let currentPlan=null;
        function syncRestoreModels(list){
            const prev=rmSel.value;
            rmSel.replaceChildren();
            for(const m of list){
                rmSel.append(Object.assign(element("option",m),{value:m}));
            }
            if(prev&&list.includes(prev))rmSel.value=prev;
        }
        syncRestoreModels(catalog.restore_models||[]);

        function renderPlan(plan){
            if(!modal.open||!plan)return;
            const restoreModels=plan.restore_models||catalog.restore_models||[];
            syncRestoreModels(restoreModels);
            const isRestore=engSel.value==="restore";
            rmLabel.hidden=!isRestore;
            rmSel.hidden=!isRestore||!restoreModels.length;

            content.replaceChildren();
            foot.hidden=true;foot.replaceChildren();
            const faces=plan.faces||[];
            if(!faces.length){
                content.append(element("p","未检测到可稳定跟踪的人脸。可以尝试切换更强的人脸检测模型（如 face_yolov8m.pt）。"));
                return;
            }
            const grid=element("div");
            grid.style.cssText="display:grid;grid-template-columns:minmax(270px,360px) minmax(0,1fr);gap:18px;flex:1;min-height:0;overflow:hidden;align-items:stretch;";
            const previewCol=element("div");
            previewCol.style.cssText="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;background:#11151c;border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:12px;min-height:0;overflow:hidden;";
            if(plan.preview_image){
                const img=element("img");img.src=plan.preview_image;img.alt="人脸编号预览";
                img.style.cssText="max-height:58vh;max-width:100%;width:auto;height:auto;object-fit:contain;border-radius:6px;display:block;cursor:zoom-in;";
                img.onclick=()=>{
                    const d=element("dialog"),h=element("header"),st=element("div"),full=element("img"),cl=element("button","×");
                    d.className="lightbox";cl.type="button";cl.onclick=()=>d.close();
                    h.append(element("strong",`人脸编号预览 · 第 ${plan.preview_frame} 帧`),cl);
                    st.className="preview-stage";full.src=plan.preview_image;full.alt="人脸编号预览";
                    st.append(full);d.append(h,st);article.append(d);
                    d.onclick=e=>{if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();}};
                    d.onclose=()=>d.remove();d.showModal();
                };
                previewCol.append(img);
            }
            const cap=element("small",`第 ${plan.preview_frame} 帧 · 检测到 ${faces.length} 张人脸（输出 ${plan.target_size||plan.size}）`);
            cap.style.cssText="color:#9fb0c6;font-size:12px;text-align:center;";
            previewCol.append(cap);

            const rightCol=element("div");
            rightCol.style.cssText="display:flex;flex-direction:column;gap:12px;min-height:0;overflow-y:auto;padding-right:4px;";
            const addBanner=(text,tone="info")=>{
                const styles={
                    warn:"background:rgba(245,158,11,.14);border:1px solid rgba(245,158,11,.42);color:#fcd34d;",
                    info:"background:rgba(56,189,248,.12);border:1px solid rgba(56,189,248,.35);color:#bae6fd;",
                };
                const tip=element("div",text);
                tip.style.cssText=`padding:8px 10px;border-radius:8px;font-size:12px;line-height:1.5;${styles[tone]||styles.info}`;
                rightCol.append(tip);
            };

            if(plan.operation==="facefix"&&plan.derived_from){
                addBanner(`提示：当前版本 ${item.label} 已是修脸派生版（来自 ${plan.derived_from}）。为避免两次修脸叠加失真，建议关闭弹窗并回到原始版本 ${plan.derived_from} 再修脸。`,"warn");
            }
            const missingRestore=isRestore&&!restoreModels.length;
            if(missingRestore){
                addBanner("未检测到人脸复原模型：请将 GFPGANv1.4.pth、RestoreFormer.pth 或 codeformer.onnx（约 340 MB）放入 ComfyUI 的 models/facerestore_models/ 目录，然后重新打开此弹窗。","warn");
            }
            const minDim=Math.min(...faces.map(f=>Math.min(f.bw,f.bh)));
            if(resSel.value==="1x"&&minDim<42){
                addBanner(restoreModels.length
                    ?"提示：检测到远景小脸（< 42px）。建议在右上角切换为「2× 高清修脸」，极远景也可尝试「极速复原」模式（秒级且不易画花脸）。"
                    :"提示：检测到远景小脸（< 42px），在原尺寸贴回会被像素上限锁死。建议在右上角切换为「2× 高清修脸」。","warn");
            }else if(resSel.value==="2x"&&!isRestore&&minDim<55){
                addBanner(restoreModels.length
                    ?"提示：2× 下人脸仍偏小（< 55px）。H3 已自动启用自适应像素上限防花脸，建议强度选 0.30~0.40；也可切到「极速复原」模式对比效果。"
                    :"提示：2× 下人脸仍偏小（< 55px）。H3 已自动启用自适应像素上限防花脸，建议强度选 0.30~0.40 轻修。","info");
            }
            if(resSel.value==="2x"&&!plan.hd_exists){
                addBanner("提示：该版本尚无 2× 高清版，提交后将自动先执行 RelayVSR 2× 放大（并独立保留干净底片 shot_2x_base.mp4），再在高清画面上逐人修脸。","info");
            }

            const rowsState=[];
            const footInfo=element("small",resSel.value==="2x"
                ?`${item.shot} ${item.label} · 将写入高清 ${plan.target_size||plan.size}（shot_2x.mp4），整集高清拼接自动复用`
                :`${item.shot} ${item.label} · ${plan.size} · ${plan.frames} 帧 · 按勾选顺序逐人修脸，原音轨与母版不变`);
            footInfo.style.cssText="color:#9fb0c6;font-size:12px;";
            const go=element("button","确认提交修脸");go.type="button";
            go.style.cssText="background:#2c5048;border-color:#477c6b;color:#eefbf6;padding:8px 18px;font-weight:600;border-radius:6px;white-space:nowrap;cursor:pointer;";
            const updateBtn=()=>{
                const count=rowsState.filter(r=>r.check.checked).length;
                if(missingRestore){
                    go.disabled=true;
                    go.style.opacity="0.45";
                    go.textContent="请先放入复原模型";
                    return;
                }
                go.disabled=count===0;
                go.style.opacity=count?"1":"0.45";
                go.textContent=count
                    ?`确认提交${isRestore?"极速复原":"修脸"}（已选 ${count} 人）`
                    :"请至少勾选 1 位人物";
            };
            for(const face of faces){
                const color=face.color||"#2ed573";
                const card=element("div");
                card.style.cssText=`display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-radius:10px;background:#222833;border:1px solid rgba(255,255,255,.1);border-left:3px solid ${color};`;
                const topRow=element("div");
                topRow.style.cssText="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;";
                const head=element("div");
                head.style.cssText="display:flex;align-items:center;gap:8px;flex:0 0 auto;";
                const check=element("input");check.type="checkbox";check.checked=true;
                check.style.cssText=`width:16px;height:16px;margin:0;flex:0 0 auto;cursor:pointer;accent-color:${color};`;
                const badge=element("strong",`#${face.id} ${face.pos_label}`);
                badge.style.cssText=`color:${color};font-size:14px;font-weight:700;cursor:pointer;`;
                badge.onclick=()=>{check.checked=!check.checked;updateBtn();};
                const metaTxt=element("small",`${face.bw}×${face.bh}px · ${Math.round((face.avg_conf||0)*100)}%`);
                metaTxt.style.cssText="color:#97a8bd;font-size:12px;";
                head.append(check,badge,metaTxt);
                const denSel=element("select");denSel.style.cssText="width:auto;min-width:210px;flex:0 0 auto;";
                if(isRestore){
                    for(const [v,t] of [
                        ["0.5","0.50 · 轻度自然"],
                        ["0.75","0.75 · 推荐清晰（默认）"],
                        ["0.9","0.90 · 强复原"],
                    ]){
                        denSel.append(Object.assign(element("option",t),{value:v}));
                    }
                    denSel.value="0.75";
                }else{
                    for(const [v,t] of [
                        ["0.3","0.30 · 微修保表情（1步）"],
                        ["0.4","0.40 · 中等修脸"],
                        ["0.5","0.50 · 人物图矫正五官（2步）"],
                        ["0.65","0.65 · 强重绘（3步）"],
                    ]){
                        denSel.append(Object.assign(element("option",t),{value:v}));
                    }
                }
                topRow.append(head,denSel);
                check.onchange=updateBtn;

                const rowState={face_id:face.id,check,denSel,portrait:""};
                if(isRestore){
                    const note=element("small","极速复原使用通用人脸先验逐帧清晰化并自动匹配原脸光影，不读取人物参考图。");
                    note.style.cssText="color:#8ea0b8;font-size:11px;";
                    card.append(topRow,note);
                }else{
                    const candidates=[...(plan.pictures||[])];
                    const selBar=element("div");
                    selBar.style.cssText="display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:rgba(0,0,0,.22);padding:8px 10px;border-radius:8px;";
                    const thumbWrap=element("div");
                    thumbWrap.style.cssText="width:48px;height:48px;border-radius:6px;overflow:hidden;flex:0 0 48px;display:grid;place-items:center;background:rgba(0,0,0,.25);border:1px dashed rgba(255,255,255,.25);font-size:11px;color:rgba(255,255,255,.55);";
                    const textWrap=element("div");
                    textWrap.style.cssText="flex:1;min-width:120px;display:flex;flex-direction:column;gap:2px;overflow:hidden;";
                    const subHint=element("small","引导人物参考图（半身照自动裁大头照）");
                    subHint.style.cssText="color:#8ea0b8;font-size:11px;";
                    const fileText=element("span","不带人物图（自然清晰化）");
                    fileText.style.cssText="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
                    textWrap.append(subHint,fileText);
                    const libBtn=element("button","素材库…");libBtn.type="button";
                    const upBtn=element("button","上传本地图…");upBtn.type="button";
                    const clearBtn=element("button","不带图");clearBtn.type="button";clearBtn.hidden=true;
                    selBar.append(thumbWrap,textWrap,libBtn,upBtn,clearBtn);

                    const strip=element("div");
                    strip.style.cssText="display:flex;gap:8px;flex-wrap:wrap;align-items:center;";

                    function renderStrip(){
                        strip.replaceChildren();
                        for(const p of candidates){
                            const b=element("button");b.type="button";b.title=p;
                            const active=rowState.portrait===p;
                            b.style.cssText=`width:56px;height:56px;padding:0;border-radius:6px;overflow:hidden;cursor:pointer;background:rgba(0,0,0,.3);border:1px solid ${active?color:"rgba(255,255,255,.15)"};outline:${active?`2px solid ${color}`:"none"};outline-offset:1px;`;
                            const im=element("img");im.src=mediaUrl("input",p);im.loading="lazy";im.alt=p.split("/").pop();
                            im.style.cssText="width:100%;height:100%;object-fit:cover;display:block;";
                            b.append(im);
                            b.onclick=()=>setPortrait(active?"":p);
                            strip.append(b);
                        }
                        strip.hidden=!candidates.length;
                    }

                    function setPortrait(p){
                        rowState.portrait=p||"";
                        if(rowState.portrait&&!candidates.includes(rowState.portrait))candidates.push(rowState.portrait);
                        if(rowState.portrait){
                            const im=element("img");im.src=mediaUrl("input",rowState.portrait);im.alt="已选参考图";
                            im.style.cssText="width:100%;height:100%;object-fit:cover;cursor:zoom-in;display:block;";
                            im.onclick=()=>previewPortrait(article,rowState.portrait);
                            thumbWrap.style.borderStyle="solid";
                            thumbWrap.style.borderColor=color;
                            thumbWrap.replaceChildren(im);
                            const name=rowState.portrait.replaceAll("\\","/").split("/").pop();
                            fileText.textContent=name;fileText.title=rowState.portrait;
                            clearBtn.hidden=false;
                            if(denSel.value==="0.3")denSel.value="0.5";
                        }else{
                            thumbWrap.style.borderStyle="dashed";
                            thumbWrap.style.borderColor="rgba(255,255,255,.25)";
                            thumbWrap.textContent="无图";
                            fileText.textContent="不带人物图（自然清晰化）";fileText.title="";
                            clearBtn.hidden=true;
                        }
                        renderStrip();
                    }

                    libBtn.onclick=()=>pick(article,"image",`选择引导人物图 · #${face.id} ${face.pos_label}`,rowState.portrait,p=>setPortrait(p));
                    upBtn.onclick=()=>{
                        const input=element("input");input.type="file";input.accept="image/*";
                        input.onchange=async()=>{
                            if(!input.files[0])return;
                            upBtn.disabled=true;
                            const old=upBtn.textContent;upBtn.textContent="上传中…";
                            try{
                                const uploaded=await uploadPortrait(input.files[0]);
                                setPortrait(uploaded);
                            }catch(err){alert(err.message);}
                            finally{upBtn.disabled=false;upBtn.textContent=old;}
                        };
                        input.click();
                    };
                    clearBtn.onclick=()=>setPortrait("");
                    setPortrait("");
                    card.append(topRow,selBar,strip);
                }
                rightCol.append(card);
                rowsState.push(rowState);
            }
            grid.append(previewCol,rightCol);
            content.append(grid);
            go.onclick=async()=>{
                if(missingRestore)return;
                const targets=rowsState.filter(r=>r.check.checked).map(r=>isRestore?{
                    face_id:r.face_id,
                    strength:Number(r.denSel.value),
                    denoise:Number(r.denSel.value),
                }:{
                    face_id:r.face_id,
                    portrait:r.portrait,
                    denoise:Number(r.denSel.value),
                });
                if(!targets.length)return;
                go.disabled=true;
                try{
                    await facefixShot(item.shot,version,{
                        targets,
                        engine:engSel.value,
                        restore_model:rmSel.value,
                        resolution:resSel.value,
                        detector_model:detSel.value,
                        facefix_megapixels:1.25,
                    });
                    modal.close();dialog.close();
                }catch(err){updateBtn();alert(err.message);}
            };
            foot.replaceChildren(footInfo,go);
            foot.hidden=false;
            updateBtn();
        }

        async function loadPlan(selectedModel){
            foot.hidden=true;foot.replaceChildren();
            content.replaceChildren(element("small","正在检测镜头中的人物并生成编号预览图…"));
            try{
                const planRes=await api.fetchApi("/tela-director/facefix-plan",{
                    method:"POST",
                    headers:{"Content-Type":"application/json"},
                    body:JSON.stringify({project,shot:item.shot,version,detector_model:selectedModel||"",resolution:resSel.value}),
                });
                if(!planRes.ok)throw Error(await planRes.text());
                const plan=await planRes.json();
                if(!detSel.options.length&&plan.detector_model){
                    detSel.append(Object.assign(element("option",plan.detector_model),{value:plan.detector_model}));
                }
                if(plan.detector_model)detSel.value=plan.detector_model;
                currentPlan=plan;
                renderPlan(plan);
            }catch(err){
                content.replaceChildren(element("p","检测失败："+err.message));
            }
        }
        engSel.onchange=()=>{if(currentPlan)renderPlan(currentPlan);};
        detSel.onchange=()=>loadPlan(detSel.value);
        resSel.onchange=()=>loadPlan(detSel.value);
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
                if(item.hd)b.append(element("small",item.hd_facefix?"已有高清 2× · 已修脸":"已有高清 2×"));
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
