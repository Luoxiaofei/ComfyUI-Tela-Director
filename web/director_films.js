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
    const close=element("button","关闭");close.type="button";close.onclick=()=>dialog.close();
    head.append(title,close);

    const tools=element("nav");tools.className="film-tools";
    const filter=element("select");filter.setAttribute("aria-label","筛选成片");
    const countBadge=element("span");countBadge.className="film-count";
    tools.append(filter,countBadge);

    const list=element("div");list.className="film-list";
    const viewer=element("section");viewer.className="film-stage";viewer.textContent="正在读取成片…";
    const body=element("div");body.className="film-body";body.append(list,viewer);
    dialog.append(head,tools,body);

    const article=host.querySelector("article");
    const stageHead=element("div");stageHead.className="film-stage-head";
    const heading=element("strong");
    const stageActions=element("div");stageActions.className="film-stage-actions";
    const resSeg=element("div");resSeg.className="seg-group";resSeg.hidden=true;
    const btn1x=element("button","1× 原画");btn1x.type="button";
    const btn2x=element("button","2× 高清");btn2x.type="button";
    resSeg.append(btn1x,btn2x);
    const hdGen=element("button","高清放大 2×");hdGen.type="button";hdGen.hidden=true;
    const ff=element("button","局部修脸 FaceFix…");ff.type="button";ff.className="btn-ff";ff.hidden=true;
    stageActions.append(resSeg,hdGen,ff);
    stageHead.append(heading,stageActions);

    const video=element("video");
    video.controls=true;video.playsInline=true;video.preload="auto";
    const status=element("small");status.setAttribute("role","status");
    const timeline=element("p");

    async function openFaceFixModal(item){
        const version=Number(item.label.slice(1));
        if(!version)return;
        const modal=element("dialog");modal.className="director-review facefix-modal";
        const shell=element("div");shell.className="ff-shell";

        const mh=element("header");mh.className="ff-head";
        const mt=element("h2",`多人局部修脸 FaceFix · ${item.shot} ${item.label}`);
        const mc=element("button","关闭");mc.type="button";mc.onclick=()=>modal.close();
        mh.append(mt,mc);

        let engineValue="h3";
        let resValue=item.hd_facefix?"2x":"1x";
        let trackerValue="yolo";
        let cropModeValue="mvex_zoomed";

        const ctrlBar=element("div");ctrlBar.className="ff-controls";
        const engGroup=element("div");engGroup.className="ff-ctrl-group";
        engGroup.append(element("small","引擎"));
        const engSeg=element("div");engSeg.className="ff-seg";
        const engBtns={};
        for(const [v,t] of [["h3","H3 视频重绘"],["restore","极速复原"]]){
            const b=element("button",t);b.type="button";b.setAttribute("aria-pressed",String(v===engineValue));
            b.onclick=()=>{
                if(engineValue===v)return;
                engineValue=v;
                for(const [k,node] of Object.entries(engBtns))node.setAttribute("aria-pressed",String(k===v));
                if(currentPlan)renderPlan(currentPlan);
            };
            engBtns[v]=b;engSeg.append(b);
        }
        engGroup.append(engSeg);

        const resGroup=element("div");resGroup.className="ff-ctrl-group";
        resGroup.append(element("small","分辨率"));
        const resSegModal=element("div");resSegModal.className="ff-seg";
        const resBtns={};
        for(const [v,t] of [["1x","1× 原画"],["2x","2× 高清"]]){
            const b=element("button",t);b.type="button";b.setAttribute("aria-pressed",String(v===resValue));
            b.onclick=()=>{
                if(resValue===v)return;
                resValue=v;
                for(const [k,node] of Object.entries(resBtns))node.setAttribute("aria-pressed",String(k===v));
                loadPlan(detSel.value);
            };
            resBtns[v]=b;resSegModal.append(b);
        }
        resGroup.append(resSegModal);

        const trkGroup=element("div");trkGroup.className="ff-ctrl-group";trkGroup.hidden=true;
        trkGroup.append(element("small","追踪"));
        const trkSeg=element("div");trkSeg.className="ff-seg";
        const trkBtns={};
        for(const [v,t] of [["yolo","YOLO 极速"],["sam3","SAM3 双向"]]){
            const b=element("button",t);b.type="button";b.setAttribute("aria-pressed",String(v===trackerValue));
            b.onclick=()=>{
                if(trackerValue===v)return;
                trackerValue=v;
                for(const [k,node] of Object.entries(trkBtns))node.setAttribute("aria-pressed",String(k===v));
                syncCtrlVisibility();
                loadPlan(detSel.value);
            };
            trkBtns[v]=b;trkSeg.append(b);
        }
        trkGroup.append(trkSeg);

        const rmGroup=element("div");rmGroup.className="ff-ctrl-group";rmGroup.hidden=true;
        rmGroup.append(element("small","复原模型"));
        const rmSel=element("select");
        rmGroup.append(rmSel);

        const detGroup=element("div");detGroup.className="ff-ctrl-group";
        detGroup.append(element("small","检测模型"));
        const detSel=element("select");
        detGroup.append(detSel);

        const sam3Group=element("div");sam3Group.className="ff-ctrl-group";sam3Group.hidden=true;
        const sam3Sel=element("select");sam3Sel.hidden=true;
        const sam3PromptInput=element("input");sam3PromptInput.type="text";sam3PromptInput.value="face";
        sam3PromptInput.placeholder="face 或英文人物描述";sam3PromptInput.className="ff-prompt-input";
        sam3PromptInput.setAttribute("aria-label","SAM3 追踪提示词");
        const sam3BiLabel=element("label");sam3BiLabel.className="ff-toggle";
        const sam3BiCheck=element("input");sam3BiCheck.type="checkbox";sam3BiCheck.checked=true;
        sam3BiLabel.append(sam3BiCheck,document.createTextNode("双向"));
        const sam3RunBtn=element("button","重新检测");sam3RunBtn.type="button";sam3RunBtn.className="ff-redetect";
        sam3RunBtn.onclick=()=>loadPlan(detSel.value);
        sam3PromptInput.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();loadPlan(detSel.value);}};
        sam3Group.append(sam3Sel,sam3PromptInput,sam3BiLabel,sam3RunBtn);

        const cropGroup=element("div");cropGroup.className="ff-ctrl-group";cropGroup.hidden=true;
        cropGroup.append(element("small","裁切"));
        const cropSel=element("select");
        for(const [v,t] of [["mvex_zoomed","MVEx 动态跟焦"],["tela_static","Tela 静态裁切"]]){
            cropSel.append(Object.assign(element("option",t),{value:v}));
        }
        cropSel.value=cropModeValue;
        cropSel.onchange=()=>{cropModeValue=cropSel.value;};
        cropGroup.append(cropSel);

        const vosrGroup=element("div");vosrGroup.className="ff-ctrl-group";vosrGroup.hidden=true;
        const vosrLabel=element("label");vosrLabel.className="ff-toggle";
        const vosrCheck=element("input");vosrCheck.type="checkbox";vosrCheck.checked=false;
        vosrLabel.append(vosrCheck,document.createTextNode("VOSR2 肤质精修"));
        vosrGroup.append(vosrLabel);

        ctrlBar.append(engGroup,resGroup,trkGroup,rmGroup,detGroup,sam3Group,cropGroup,vosrGroup);

        const content=element("div");content.className="ff-content";
        const foot=element("footer");foot.className="ff-foot";foot.hidden=true;

        shell.append(mh,ctrlBar,content,foot);
        modal.append(shell);article.append(modal);
        modal.onclose=()=>modal.remove();
        modal.showModal();

        let catalog={yolo_models:[],restore_models:[],sam3_models:[],vosr2_models:[],has_mvex:false};
        try{
            const catRes=await api.fetchApi("/tela-director/assets-catalog",{cache:"no-store"});
            if(catRes.ok)catalog=await catRes.json();
        }catch{}
        for(const m of (catalog.yolo_models||[])){
            detSel.append(Object.assign(element("option",m),{value:m}));
        }
        function syncSelect(sel,list){
            const prev=sel.value;
            sel.replaceChildren();
            for(const m of list)sel.append(Object.assign(element("option",m),{value:m}));
            if(prev&&list.includes(prev))sel.value=prev;
        }
        syncSelect(sam3Sel,catalog.sam3_models||[]);
        if(!(catalog.has_mvex)){
            cropModeValue="tela_static";
            cropSel.value="tela_static";
        }

        function syncCtrlVisibility(plan){
            const sam3List=plan?.sam3_models||catalog.sam3_models||[];
            const vosrList=plan?.vosr2_models||catalog.vosr2_models||[];
            const mvexOk=plan?.has_mvex??catalog.has_mvex;
            const restoreModels=plan?.restore_models||catalog.restore_models||[];
            const isRestore=engineValue==="restore";
            const isSam3=trackerValue==="sam3";
            trkGroup.hidden=!sam3List.length;
            sam3Sel.hidden=sam3List.length<=1;
            detGroup.hidden=isSam3;
            sam3Group.hidden=!isSam3;
            rmGroup.hidden=!isRestore||!restoreModels.length;
            cropGroup.hidden=isRestore||!mvexOk;
            vosrGroup.hidden=isRestore||!vosrList.length;
        }
        syncCtrlVisibility(null);

        let currentPlan=null;
        let planSeq=0;
        const savedByFace=new Map();
        function syncRestoreModels(list){
            syncSelect(rmSel,list);
        }
        syncRestoreModels(catalog.restore_models||[]);

        function renderPlan(plan){
            if(!modal.open||!plan)return;
            const restoreModels=plan.restore_models||catalog.restore_models||[];
            const sam3List=plan.sam3_models||catalog.sam3_models||[];
            const vosrList=plan.vosr2_models||catalog.vosr2_models||[];
            syncRestoreModels(restoreModels);
            syncSelect(sam3Sel,sam3List);
            const isRestore=engineValue==="restore";
            syncCtrlVisibility(plan);

            content.replaceChildren();
            foot.hidden=true;foot.replaceChildren();
            const faces=plan.faces||[];
            if(!faces.length){
                content.append(element("p","未检测到可稳定跟踪的人脸。可以尝试切换更强的人脸检测模型（如 face_yolov8m.pt）。"));
                return;
            }
            const grid=element("div");grid.className="ff-grid";
            const previewCol=element("div");previewCol.className="ff-preview";
            if(plan.preview_image){
                const img=element("img");img.src=plan.preview_image;img.alt="人脸编号预览";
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
            previewCol.append(element("small",`第 ${plan.preview_frame} 帧 · 检测到 ${faces.length} 张人脸（输出 ${plan.target_size||plan.size}）`));

            const rightCol=element("div");rightCol.className="ff-cards";
            const addBanner=(text,tone="info")=>{
                const tip=element("div",text);
                tip.className="ff-banner is-"+tone;
                rightCol.append(tip);
            };

            if(plan.operation==="facefix"&&plan.derived_from){
                addBanner(`提示：当前版本 ${item.label} 已是修脸派生版（来自 ${plan.derived_from}）。为避免两次修脸叠加失真，建议关闭弹窗并回到原始版本 ${plan.derived_from} 再修脸。`,"warn");
            }
            const missingRestore=isRestore&&!restoreModels.length;
            if(missingRestore){
                addBanner("未检测到人脸复原模型：请将 GFPGANv1.4.pth、RestoreFormer.pth 或 codeformer.onnx 放入 ComfyUI 的 models/facerestore_models/ 目录，然后重新打开此弹窗。","warn");
            }
            const minDim=Math.min(...faces.map(f=>Math.min(f.bw,f.bh)));
            if(resValue==="1x"&&minDim<42){
                addBanner(restoreModels.length
                    ?"提示：检测到远景小脸（< 42px）。建议在上方切换为「2× 高清」，极远景也可尝试「极速复原」模式（秒级且不易画花脸）。"
                    :"提示：检测到远景小脸（< 42px），在原尺寸贴回会被像素上限锁死。建议切换为「2× 高清」。","warn");
            }else if(resValue==="2x"&&!isRestore&&minDim<55){
                addBanner(restoreModels.length
                    ?"提示：2× 下人脸偏小（< 55px）。已自动启用 MVEx 动态跟焦与自适应像素保护，带人物参考图建议用 0.50（2步）或极糊远景用 0.65（3步）；也可切到「极速复原」秒级对比。"
                    :"提示：2× 下人脸偏小（< 55px）。已自动启用 MVEx 动态跟焦与自适应像素保护，带人物参考图建议用 0.50（2步）或极糊远景用 0.65（3步）。","info");
            }
            if(resValue==="2x"&&!plan.hd_exists){
                addBanner("提示：该版本尚无 2× 高清版，提交后将自动先执行 RelayVSR 2× 放大（并独立保留干净底片 shot_2x_base.mp4），再在高清画面上逐人修脸。","info");
            }

            const rowsState=[];
            const footInfo=element("small",resValue==="2x"
                ?`${item.shot} ${item.label} · 将写入高清 ${plan.target_size||plan.size}（shot_2x.mp4），整集高清拼接自动复用`
                :`${item.shot} ${item.label} · ${plan.size} · ${plan.frames} 帧 · 按勾选顺序逐人修脸，原音轨与母版不变`);
            const go=element("button","确认提交修脸");go.type="button";go.className="ff-submit";
            const updateBtn=()=>{
                const count=rowsState.filter(r=>r.check.checked).length;
                if(missingRestore){
                    go.disabled=true;
                    go.textContent="请先放入复原模型";
                    return;
                }
                go.disabled=count===0;
                go.textContent=count
                    ?`确认提交${isRestore?"极速复原":"修脸"}（已选 ${count} 人）`
                    :"请至少勾选 1 位人物";
            };
            for(const face of faces){
                const prev=savedByFace.get(face.id);
                const color=face.color||"#2ed573";
                const card=element("div");card.className="ff-card";
                card.style.setProperty("--face-color",color);
                const topRow=element("div");topRow.className="ff-card-top";
                const fHead=element("div");fHead.className="ff-card-head";
                const check=element("input");check.type="checkbox";check.checked=prev?prev.checked:true;
                const badge=element("strong",`#${face.id} ${face.pos_label}`);
                const metaTxt=element("small",`${face.bw}×${face.bh}px · ${Math.round((face.avg_conf||0)*100)}%`);
                fHead.append(check,badge,metaTxt);
                const denSel=element("select");
                if(isRestore){
                    for(const [v,t] of [
                        ["0.5","0.50 · 轻度自然"],
                        ["0.75","0.75 · 推荐清晰（默认）"],
                        ["0.9","0.90 · 强复原"],
                    ]){
                        denSel.append(Object.assign(element("option",t),{value:v}));
                    }
                    const savedVal=prev?.restoreStrength;
                    denSel.value=(savedVal&&[...denSel.options].some(o=>o.value===savedVal))?savedVal:"0.75";
                }else{
                    for(const [v,t] of [
                        ["0.3","0.30 · 轻修保原貌（1步）"],
                        ["0.4","0.40 · 温和微修（1步加强）"],
                        ["0.5","0.50 · 推荐 · 人物图矫正五官（2步）"],
                        ["0.65","0.65 · 远景/糊脸强修（3步）"],
                    ]){
                        denSel.append(Object.assign(element("option",t),{value:v}));
                    }
                    const savedVal=prev?.h3Denoise;
                    if(savedVal&&[...denSel.options].some(o=>o.value===savedVal))denSel.value=savedVal;
                }
                topRow.append(fHead,denSel);

                const rowState={face_id:face.id,check,denSel,portrait:prev?.portrait||""};
                const saveRow=()=>{
                    const cur=savedByFace.get(face.id)||{};
                    savedByFace.set(face.id,{
                        checked:check.checked,
                        portrait:rowState.portrait,
                        h3Denoise:isRestore?(cur.h3Denoise||""):denSel.value,
                        restoreStrength:isRestore?denSel.value:(cur.restoreStrength||""),
                    });
                };
                badge.onclick=()=>{check.checked=!check.checked;saveRow();updateBtn();};
                check.onchange=()=>{saveRow();updateBtn();};
                denSel.onchange=()=>saveRow();
                if(isRestore){
                    const note=element("small","极速复原使用通用人脸先验逐帧清晰化并自动匹配原脸光影，不读取人物参考图。");
                    note.className="ff-note";
                    card.append(topRow,note);
                }else{
                    const candidates=[...(plan.pictures||[])];
                    const selBar=element("div");selBar.className="ff-selbar";
                    const thumbWrap=element("div");thumbWrap.className="ff-thumb";
                    const textWrap=element("div");textWrap.className="ff-filemeta";
                    const subHint=element("small","引导人物参考图（半身照自动裁大头照）");
                    const fileText=element("span","不带人物图（自然清晰化）");
                    textWrap.append(subHint,fileText);
                    const libBtn=element("button","素材库…");libBtn.type="button";
                    const upBtn=element("button","上传本地图…");upBtn.type="button";
                    const clearBtn=element("button","不带图");clearBtn.type="button";clearBtn.hidden=true;
                    selBar.append(thumbWrap,textWrap,libBtn,upBtn,clearBtn);

                    const strip=element("div");strip.className="ff-strip";

                    function renderStrip(){
                        strip.replaceChildren();
                        for(const p of candidates){
                            const b=element("button");b.type="button";b.title=p;
                            const active=rowState.portrait===p;
                            if(active)b.classList.add("is-active");
                            const im=element("img");im.src=mediaUrl("input",p);im.loading="lazy";im.alt=p.split("/").pop();
                            b.append(im);
                            b.onclick=()=>setPortrait(active?"":p);
                            strip.append(b);
                        }
                        strip.hidden=!candidates.length;
                    }

                    function setPortrait(p,preserveDenoise=false){
                        rowState.portrait=p||"";
                        if(rowState.portrait&&!candidates.includes(rowState.portrait))candidates.push(rowState.portrait);
                        if(rowState.portrait){
                            const im=element("img");im.src=mediaUrl("input",rowState.portrait);im.alt="已选参考图";
                            im.onclick=()=>previewPortrait(article,rowState.portrait);
                            thumbWrap.classList.add("has-img");
                            thumbWrap.replaceChildren(im);
                            const name=rowState.portrait.replaceAll("\\","/").split("/").pop();
                            fileText.textContent=name;fileText.title=rowState.portrait;
                            clearBtn.hidden=false;
                            if(!preserveDenoise&&(denSel.value==="0.3"||denSel.value==="0.4"))denSel.value="0.5";
                        }else{
                            thumbWrap.classList.remove("has-img");
                            thumbWrap.textContent="无图";
                            fileText.textContent="不带人物图（自然清晰化）";fileText.title="";
                            clearBtn.hidden=true;
                        }
                        saveRow();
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
                    setPortrait(prev?.portrait||"",Boolean(prev?.h3Denoise)||!prev?.portrait);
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
                        engine:engineValue,
                        tracker:trackerValue,
                        sam3_model:sam3Sel.value,
                        sam3_prompt:sam3PromptInput.value.trim()||"face",
                        sam3_bidirectional:sam3BiCheck.checked,
                        crop_mode:isRestore?undefined:cropModeValue,
                        vosr2_refine:!isRestore&&vosrCheck.checked&&vosrList.length>0,
                        vosr2_model:vosrList[0]||"",
                        restore_model:rmSel.value,
                        resolution:resValue,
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
            const mySeq=++planSeq;
            foot.hidden=true;foot.replaceChildren();
            const isSam3=trackerValue==="sam3";
            content.replaceChildren(element("small",isSam3?`正在运行 SAM3 ${sam3BiCheck.checked?"双向":"正向"}追踪并生成像素遮罩预览…`:"正在检测镜头中的人物并生成编号预览图…"));
            try{
                const planRes=await api.fetchApi("/tela-director/facefix-plan",{
                    method:"POST",
                    headers:{"Content-Type":"application/json"},
                    body:JSON.stringify({
                        project,
                        shot:item.shot,
                        version,
                        detector_model:selectedModel||"",
                        resolution:resValue,
                        tracker:trackerValue,
                        sam3_model:sam3Sel.value||"",
                        sam3_prompt:sam3PromptInput.value.trim()||"face",
                        sam3_bidirectional:sam3BiCheck.checked,
                    }),
                });
                if(mySeq!==planSeq||!modal.open)return;
                if(!planRes.ok)throw Error(await planRes.text());
                const plan=await planRes.json();
                if(mySeq!==planSeq||!modal.open)return;
                if(!detSel.options.length&&plan.detector_model){
                    detSel.append(Object.assign(element("option",plan.detector_model),{value:plan.detector_model}));
                }
                if(plan.detector_model)detSel.value=plan.detector_model;
                currentPlan=plan;
                renderPlan(plan);
            }catch(err){
                if(mySeq!==planSeq||!modal.open)return;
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
        function addBadge(box,text,cls){
            const s=element("span",text);s.className="film-badge "+cls;box.append(s);
        }
        function render(){
            list.replaceChildren();resSeg.hidden=true;hdGen.hidden=true;ff.hidden=true;
            const visible=items.filter(item=>!filter.value||(filter.value==="edits"?!item.shot:item.shot===filter.value));
            countBadge.textContent=`共 ${visible.length} 份成片`;
            if(!visible.length){
                video.pause();video.removeAttribute("src");video.load();selectedPath=null;
                viewer.textContent="这里还没有成片";return;
            }
            for(const item of visible){
                const label=item.shot?[item.shot,item.label,item.title].filter(Boolean).join(" · "):item.label;
                const b=element("button");b.type="button";b.className="film-item";b.setAttribute("aria-pressed","false");
                b.append(element("strong",label));
                const badges=element("div");badges.className="film-badges";
                if(!item.shot)addBadge(badges,item.label.includes("2×")?"高清成片 2×":"拼接成片","badge-edit");
                if(item.hd)addBadge(badges,item.hd_facefix?"HD 2× · 已修脸":"HD 2×","badge-hd");
                if(item.derived)addBadge(badges,item.operation==="facefix"?"修脸版 · "+item.derived:"接缝版 · "+item.derived,item.operation==="facefix"?"badge-ff":"badge-seam");
                if(item.preview)addBadge(badges,"仅预览","badge-preview");
                if(badges.children.length)b.append(badges);
                const metaParts=[new Date(item.updated*1000).toLocaleString()];
                if(item.frames)metaParts.push((item.frames/24).toFixed(2)+"s");
                if(item.seconds!=null)metaParts.push((item.derived?"处理 ":"生成 ")+item.seconds.toFixed(1)+"s");
                b.append(element("small",metaParts.join(" · ")));

                b.onclick=()=>{
                    for(const row of list.children)row.setAttribute("aria-pressed",String(row===b));
                    const playSource=(use2x)=>{
                        const target=use2x?item.path.replace(/shot\.mp4$/,"shot_2x.mp4"):item.path;
                        selectedPath=target;
                        heading.textContent=label+(use2x?" · 高清 2×":"");
                        btn1x.setAttribute("aria-pressed",String(!use2x));
                        btn2x.setAttribute("aria-pressed",String(use2x));
                        status.textContent="正在加载视频…";
                        video.src=mediaUrl("output",target);
                        video.load();
                    };
                    resSeg.hidden=!item.shot||!item.hd;
                    hdGen.hidden=!item.shot||item.hd||item.preview;
                    ff.hidden=!facefixShot||!item.shot||item.preview;
                    ff.onclick=()=>openFaceFixModal(item);
                    hdGen.onclick=()=>{dialog.close();exportShot(item);};
                    btn1x.onclick=()=>playSource(false);
                    btn2x.onclick=()=>playSource(true);
                    timeline.textContent=item.timeline?.join(" → ")||"";
                    timeline.hidden=!timeline.textContent;
                    if(!viewer.contains(video))viewer.replaceChildren(stageHead,video,status,timeline);
                    const sameBase=selectedPath===item.path||selectedPath===item.path.replace(/shot\.mp4$/,"shot_2x.mp4");
                    if(sameBase&&!video.error)return;
                    playSource(false);
                };
                list.append(b);
                if(item.path===selectedPath||item.path.replace(/shot\.mp4$/,"shot_2x.mp4")===selectedPath)b.click();
            }
            if(!list.querySelector('[aria-pressed="true"]'))list.firstElementChild?.click();
        }
        filter.onchange=render;render();
    }catch(e){viewer.textContent=e.message;}
}
