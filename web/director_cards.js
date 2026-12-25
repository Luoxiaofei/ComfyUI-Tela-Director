import { api } from "../../scripts/api.js";
import { mediaUrl } from "./director_media.js";
import { cardChange, editSlots, ownList, assignRole } from "./director_slots.js";

function el(tag,text) {
    const e=document.createElement(tag);
    if(text)e.textContent=text;
    return e;
}
function btn(parent,text,action) {
    const b=el("button",text);b.type="button";
    b.onclick=async()=>{try{await action();}catch(e){alert(e.message);}};
    parent.append(b);return b;
}
export async function pick(host,kind,title,current,choose) {
    const dialog=el("dialog"),head=el("header"),tools=el("nav"),search=el("input");
    const grid=el("div"),foot=el("footer"),status=el("span"),audio=el("audio");
    dialog.className="asset-picker";dialog.setAttribute("aria-label",title);
    grid.className="library";status.setAttribute("role","status");
    head.append(el("h2",title));
    const close=btn(head,"×",()=>dialog.close());close.setAttribute("aria-label","关闭素材库");
    search.type="search";search.placeholder="搜索素材名或文件夹";search.setAttribute("aria-label",search.placeholder);
    tools.append(search);
    let items=[],selected=current||"",loading=true;
    const apply=btn(foot,"使用所选素材",()=>use(selected));
    function use(path){
        if(!path||!dialog.open||!host.isConnected)return;
        try{choose(path);if(dialog.open)dialog.close();}
        catch(e){status.textContent=e.message;}
    }
    function select(path){
        selected=path;apply.disabled=!selected;
        for(const card of grid.children)card.setAttribute("aria-pressed",String(card.title===path));
        status.textContent=path;
        if(kind==="audio"){audio.src=mediaUrl("input",path);audio.hidden=false;}
    }
    const upload=btn(tools,"上传文件…",()=>{
        const input=el("input");input.type="file";input.accept=kind+"/*";
        input.onchange=async()=>{
            if(!input.files[0])return;
            upload.disabled=true;status.textContent="正在上传…";
            try{await sendFile(input.files[0],kind,use);}catch(e){status.textContent=e.message;}
            finally{upload.disabled=false;}
        };input.click();
    });
    function filter(){
        grid.replaceChildren();
        const needle=search.value.trim().toLowerCase();
        for(const item of items.filter(x=>x.mediaKind===kind && x.relPath.toLowerCase().includes(needle))){
            const card=el("button");card.type="button";card.title=item.relPath;
            card.setAttribute("aria-pressed",String(item.relPath===selected));
            if(kind==="image"){
                const im=el("img");im.alt="";im.loading="lazy";im.src=mediaUrl("input",item.relPath);card.append(im);
            }
            card.append(el("span",item.relPath.split("/").pop()));
            card.onclick=()=>select(item.relPath);card.ondblclick=()=>use(item.relPath);grid.append(card);
        }
        if(!grid.children.length)grid.append(el("p",loading?"正在读取素材…":needle?"没有匹配的素材":"素材库为空，可上传文件。"));
    }
    foot.prepend(status);audio.controls=true;audio.preload="none";audio.hidden=true;
    dialog.append(head,tools,grid,audio,foot);host.append(dialog);
    dialog.onclose=()=>{audio.pause();dialog.remove();};
    dialog.onclick=e=>{if(e.target===dialog){
        const r=dialog.getBoundingClientRect();
        if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();
    }};
    search.oninput=filter;search.onkeydown=e=>{
        if(e.key==="ArrowDown"){e.preventDefault();grid.querySelector("button")?.focus();}
        if(e.key==="Enter"&&grid.querySelectorAll("button").length===1){e.preventDefault();use(grid.firstChild.title);}
    };
    apply.disabled=!selected;status.textContent=selected||"请选择素材";filter();dialog.showModal();search.focus();
    try{
        const res=await api.fetchApi("/minimax/director/list_input_media?kind="+kind);
        if(!res.ok)throw Error("素材读取失败："+res.status);
        items=(await res.json()).items;loading=false;if(dialog.isConnected)filter();
    }catch(e){grid.replaceChildren(el("p",e.message));}
}
async function sendFile(file,kind,choose){
    if(file.type && !file.type.startsWith(kind+"/"))throw Error(kind==="image"?"请选择图片文件。":"请选择音频文件。");
    const body=new FormData();body.append("image",file);body.append("type","input");body.append("subfolder","director_assets");
    const r=await api.fetchApi("/upload/image",{method:"POST",body});
    if(!r.ok)throw Error(await r.text());
    const item=await r.json();choose([item.subfolder,item.name].filter(Boolean).join("/"));
}
function zoom(host,url,path){
    const d=el("dialog"),img=el("img"),head=el("header"),stage=el("div");
    const name=path.replaceAll("\\","/").split("/").pop();
    const title=el("strong",name),dimensions=el("small");
    d.className="lightbox";d.setAttribute("aria-label","图片预览 · "+name);
    title.title=path;head.append(title,dimensions);
    const close=btn(head,"×",()=>d.close());close.setAttribute("aria-label","关闭图片预览");close.title="关闭（Esc）";
    stage.className="preview-stage";img.alt=name;
    img.onload=()=>{
        dimensions.textContent=img.naturalWidth+" × "+img.naturalHeight;
        d.style.setProperty("--ratio",String(img.naturalWidth/img.naturalHeight));
    };
    img.onerror=()=>stage.replaceChildren(el("p","图片读取失败："+name));
    img.src=url;stage.append(img);d.append(head,stage);host.append(d);
    d.onclick=e=>{
        if(e.target!==d)return;
        const r=d.getBoundingClientRect();
        if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();
    };
    d.onclose=()=>d.remove();d.showModal();
}

export function cardPanel(parent,{doc,shot,commit}) {
    const host=el("div");host.className="loader";host.tabIndex=0;parent.append(host);
    const ownerFor=key=>shot?.[key]!=null?shot:doc.shared;
    const count=key=>ownerFor(key)[key].length+(key==="pictures"?Number(!!shot?.opening)+Number(!!shot?.ending):0);
    const bar=el("nav");bar.className="loader-bar";host.append(bar);
    const notify=el("span","拖入文件或 Ctrl+V 粘贴");notify.setAttribute("role","status");
    let busy=false;
    async function appendFiles(fileList){
        const entries=Array.from(fileList,file=>({file,key:file.type.startsWith("image/")?"pictures":file.type.startsWith("audio/")?"voices":null}));
        if(!entries.length||busy)return;
        if(entries.some(x=>!x.key))throw Error("请选择图片或音频文件。");
        for(const [key,limit] of [["pictures",9],["voices",3]]){
            if(count(key)+entries.filter(x=>x.key===key).length>limit)throw Error("超过本组素材数量上限。");
        }
        busy=true;
        try{
            for(const [i,item] of entries.entries()){
                notify.textContent="正在上传 "+(i+1)+" / "+entries.length;
                await sendFile(item.file,item.key==="pictures"?"image":"audio",p=>{item.path=p;});
            }
            mutate((m,s)=>{
                for(const item of entries){
                    const owner=ownList(m,s,item.key);
                    cardChange(m,s,item.key,owner[item.key].length,"set",item.path);
                }
            });
        }finally{busy=false;notify.textContent="拖入文件或 Ctrl+V 粘贴";}
    }
    btn(bar,"导入文件…",()=>{
        const f=el("input");f.type="file";f.accept="image/*,audio/*";f.multiple=true;
        f.onchange=()=>appendFiles(f.files).catch(e=>alert(e.message));f.click();
    });
    bar.append(notify);
    const article=parent.closest("article");
    const scope=JSON.stringify([doc.project,shot?.id||null]);
    function expand(){
        const modal=el("dialog");modal.className="loader-window";parent.append(modal);modal.append(host);
        const close=btn(bar,"收起",()=>modal.close());open.hidden=true;
        article.dataset.loaderWindow=scope;
        modal.onclose=()=>{
            if(!modal.isConnected)return;
            delete article.dataset.loaderWindow;parent.append(host);close.remove();open.hidden=false;modal.remove();
        };
        modal.showModal();
    }
    const open=btn(bar,"展开",expand);
    if(article?.dataset.loaderWindow===scope)queueMicrotask(()=>{if(host.isConnected)expand();});
    host.addEventListener("pointerdown",e=>{if(!e.target.closest("button,input,select,a,audio,dialog"))host.focus({preventScroll:true});});
    host.onpaste=e=>{
        if(!e.clipboardData?.files.length||e.target.closest("dialog:not(.loader-window)"))return;
        e.preventDefault();e.stopPropagation();appendFiles(e.clipboardData.files).catch(err=>alert(err.message));
    };
    host.ondragover=e=>{if(Array.from(e.dataTransfer.types).includes("Files")){e.preventDefault();e.stopPropagation();}};
    host.ondrop=e=>{if(e.dataTransfer.files.length){e.preventDefault();e.stopPropagation();appendFiles(e.dataTransfer.files).catch(err=>alert(err.message));}};
    const columns=el("div");columns.className="loader-columns";host.append(columns);
    const mutate=fn=>{
        if(!host.isConnected)throw Error("镜头已切换，请在当前卡片重新选择。");
        commit(fn);
    };
    function section(key,title){
        const isImage=key==="pictures",kind=isImage?"image":"audio";
        const owner=shot?.[key]!=null?shot:doc.shared;
        const group=el("section");group.className="loader-group";columns.append(group);
        const header=el("nav");header.append(el("strong",title),el("small",count(key)+" / "+(isImage?9:3)));group.append(header);
        if(shot){
            const select=el("select");select.style.width="auto";
            for(const [v,t] of [["shared","继承公共素材"],["local","本镜自定义"]]){
                const o=el("option",t);o.value=v;select.append(o);
            }
            select.value=owner===doc.shared?"shared":"local";
            select.onchange=()=>{try{
                mutate((m,s)=>editSlots(m,()=>{
                    if(select.value==="local")ownList(m,s,key);
                    else {delete s[key];delete s[key+"_ids"];}
                }));
            }catch(e){select.value=owner===doc.shared?"shared":"local";alert(e.message);}};
            header.append(select);
        }
        const grid=el("div");grid.className="asset-cards "+(isImage?"picture-slots":"audio-slots");group.append(grid);

        function card(slot,i,path,label,add=false){
            const c=el("div");c.className="asset-card"+(isImage?"":" audio-card")+(path?"":" empty-card");grid.append(c);if(add)c.classList.add("insert-slot");
            const change=(op,value)=>{if(!path && value && count(key)>=(isImage?9:3))throw Error("素材数量已达上限。");return mutate((m,s)=>cardChange(m,s,slot,i,op,value));};
            const name=path?.split(/[\\/]/).pop()||"";
            const foot=el("div");foot.className="slot-foot";
            const picOpt=(isImage&&slot==="pictures"&&path)?((shot?.picture_options?.[path])||(doc.shared?.picture_options?.[path])||null):null;
            const badges=[];
            if(picOpt?.prompt_only)badges.push(["仅氛围","is-prompt"]);
            if(picOpt?.size_mode==="max")badges.push(["高精","is-size"]);
            else if(picOpt?.size_mode==="custom"&&picOpt.megapixels)badges.push([picOpt.megapixels+"MP","is-size"]);
            const tagText=label.replace(/[<>]/g,"");
            const tag=el("strong",tagText);tag.title=name+(badges.length?" ("+badges.map(b=>b[0]).join(", ")+")":"");foot.append(tag);
            if(path){
                const media=el(isImage?"img":"audio");media.title=path;
                if(isImage){
                    const a=el("a"),dims=el("span");dims.className="slot-dims";
                    media.loading="lazy";media.draggable=false;media.alt=name;a.draggable=false;
                    media.onload=()=>{
                        const gcd=(a,b)=>b?gcd(b,a%b):a;
                        const w=media.naturalWidth,h=media.naturalHeight,g=gcd(w,h);
                        const common=[[1,1],[16,9],[9,16],[4,3],[3,4],[3,2],[2,3],[21,9]].find(([a,b])=>Math.abs(w/h/(a/b)-1)<0.006);
                        dims.textContent=w+"×"+h+" · "+(common?common.join(":"):w/g+":"+h/g);
                    };
                    a.href=mediaUrl("input",path);a.onclick=e=>{e.preventDefault();zoom(host,a.href,path);};
                    a.append(media);c.append(a,dims);
                    if(badges.length){
                        const badgeBox=el("div");badgeBox.className="slot-badges";
                        for(const [text,cls] of badges){
                            const pill=el("span",text);pill.className="slot-badge "+cls;
                            badgeBox.append(pill);
                        }
                        c.append(badgeBox);
                    }
                }else{
                    media.preload="metadata";
                    const play=btn(c,"▶",()=>media.paused?media.play():media.pause());
                    play.title="播放 / 暂停 "+name;play.className="voice-play";
                    media.onplay=()=>{play.textContent="Ⅱ";};media.onpause=()=>{play.textContent="▶";};
                    const range=el("input");range.type="range";range.min="0";range.step=".01";range.value="0";range.setAttribute("aria-label","音频播放位置");
                    const time=el("small","—");media.onloadedmetadata=()=>{range.max=media.duration;time.textContent=media.duration.toFixed(1)+"s";};
                    media.ontimeupdate=()=>range.value=media.currentTime;
                    range.oninput=()=>{if(Number.isFinite(media.duration))media.currentTime=Number(range.value);};
                    foot.append(el("span",name));c.append(media,range,time);
                }
                media.src=mediaUrl("input",path);
            }
            c.append(foot);
            const movable=slot===key && !add && !!path;
            const move=(to)=>mutate((m,s)=>cardChange(m,s,key,i,"move",to));
            const menu=()=>{
                const title=slot==="opening"?"设置首帧":slot==="ending"?"设置尾帧":(path?"替换":"添加")+(isImage?"参考图":"音色");
                const browse=()=>pick(host,kind,title,path,p=>change("set",p));
                if(!path){browse();return;}
                const d=el("div");d.className="card-actions";d.popover="auto";d.setAttribute("aria-label",label+" 操作");
                d.append(el("strong",name));
                const action=(text,fn)=>btn(d,text,()=>{d.hidePopover();return fn();});
                action("更换素材…",browse);
                if(isImage&&slot==="pictures"){
                    const setPicOpt=patch=>mutate((m,s)=>{
                        const target=s||m.shared;
                        target.picture_options??={};
                        const prev=target.picture_options[path]||(s?m.shared?.picture_options?.[path]:null)||{prompt_only:false,size_mode:"auto"};
                        const next={...prev,...patch};
                        if(!next.prompt_only&&(next.size_mode||"auto")==="auto"){
                            delete target.picture_options[path];
                            if(!Object.keys(target.picture_options).length)delete target.picture_options;
                        }else target.picture_options[path]=next;
                    });
                    action(picOpt?.prompt_only?"取消「仅氛围 Prompt Only」":"设为「仅氛围 Prompt Only」",
                        ()=>setPicOpt({prompt_only:!picOpt?.prompt_only}));
                    const curSize=picOpt?.size_mode==="max"?"max":picOpt?.size_mode==="custom"?String(picOpt.megapixels):"auto";
                    for(const [val,title,patch] of [
                        ["auto","尺寸：自动（默认）",{size_mode:"auto",megapixels:undefined}],
                        ["max","尺寸：原图高精 (max)",{size_mode:"max",megapixels:undefined}],
                        ["1","尺寸：1.0 MP",{size_mode:"custom",megapixels:1.0}],
                        ["0.5","尺寸：0.5 MP（省显存）",{size_mode:"custom",megapixels:0.5}],
                    ]){
                        if(val===curSize)continue;
                        action(title,()=>setPicOpt(patch));
                    }
                }
                if(isImage&&shot){
                    for(const [role,title] of [["opening","设为首帧"],["ending","设为尾帧"],["pictures","改为普通参考图"]]){
                        if(role===slot||(role==="opening"&&shot.mode==="continue"))continue;
                        const hint=role!=="pictures"&&shot[role]?"（交换）":"";
                        action(title+hint,()=>mutate((m,s)=>assignRole(m,s,slot,i,role)));
                    }
                }
                if(movable&&i>0)action("向前移动一位",()=>move(i-1));
                if(movable&&i+1<owner[key].length)action("向后移动一位",()=>move(i+1));
                action("移除素材",()=>change("remove",""));
                host.append(d);d.addEventListener("toggle",e=>{if(e.newState==="closed")d.remove();});
                d.showPopover();
                const rect=foot.getBoundingClientRect(),box=d.getBoundingClientRect();
                d.style.left=Math.max(6,Math.min(innerWidth-box.width-6,rect.right-box.width))+"px";
                d.style.top=(rect.bottom+box.height+6<=innerHeight?rect.bottom+4:Math.max(6,rect.top-box.height-4))+"px";
                d.querySelector("button").focus({preventScroll:true});
            };
            if(path){
                const more=btn(foot,"⋯",menu);more.title="替换或移除 "+name;more.setAttribute("aria-label",more.title);
            }else{
                c.tabIndex=0;c.setAttribute("role","button");c.onclick=menu;c.onkeydown=e=>{if(["Enter"," "].includes(e.key)){e.preventDefault();menu();}};
            }
            c.oncontextmenu=e=>{e.preventDefault();e.stopPropagation();menu();};
            if(movable){
                c.dataset.order=String(i);c.title="拖动缩略图或编号栏排序";
                c.style.touchAction="none";
                let start=null,hover=null,suppressClick=false;
                const hit=e=>{
                    const target=c.getRootNode().elementFromPoint(e.clientX,e.clientY)?.closest("[data-order]");
                    return target?.parentElement===grid?target:null;
                };
                const clear=()=>{start=null;hover?.classList.remove("hot");hover=null;c.classList.remove("moving");};
                c.addEventListener("click",e=>{
                    if(suppressClick){e.preventDefault();e.stopImmediatePropagation();suppressClick=false;}
                },true);
                c.onpointerdown=e=>{
                    if(e.button!==0||e.target.closest("button,input,select,audio"))return;
                    suppressClick=false;start={x:e.clientX,y:e.clientY,id:e.pointerId};
                    e.stopPropagation();e.target.setPointerCapture(e.pointerId);
                };
                c.onpointermove=e=>{
                    if(start?.id!==e.pointerId)return;
                    if(!suppressClick&&Math.hypot(e.clientX-start.x,e.clientY-start.y)<5)return;
                    e.stopPropagation();suppressClick=true;c.classList.add("moving");
                    hover?.classList.remove("hot");hover=hit(e);if(hover!==c)hover?.classList.add("hot");
                };
                c.onpointerup=e=>{
                    if(start?.id!==e.pointerId)return;
                    e.stopPropagation();const target=suppressClick?hit(e):null;clear();
                    if(target&&target!==c){try{move(Number(target.dataset.order));}catch(err){alert(err.message);}}
                };
                c.onpointercancel=clear;
                c.ondragstart=e=>e.preventDefault();
            }
            const files=e=>Array.from(e.dataTransfer?.types||[]).includes("Files");
            const accepts=e=>(files(e)&&!(e.type==="drop"&&e.dataTransfer.files.length>1));
            c.ondragover=e=>{if(accepts(e)){e.preventDefault();e.stopPropagation();c.classList.add("hot");}};
            c.ondragleave=e=>{if(!c.contains(e.relatedTarget))c.classList.remove("hot");};
            c.ondrop=async e=>{
                c.classList.remove("hot");
                if(!accepts(e))return;
                e.preventDefault();e.stopPropagation();
                try{
                    if(files(e)){
                        if(e.dataTransfer.files.length!==1)throw Error("每张卡片一次接收一个文件。");
                        await sendFile(e.dataTransfer.files[0],kind,p=>change("set",p));
                    }
                }catch(err){alert(err.message);}

            };
        }
        const offset=isImage&&shot?.opening?1:0;
        if(isImage&&shot&&shot.mode!=="continue")card("opening",0,shot.opening,shot.opening?"<Picture 1> 首帧":"设置首帧");
        owner[key].forEach((path,i)=>card(key,i,path,"<"+(isImage?"Picture":"Audio")+" "+(i+1+offset)+">"));
        const limit=isImage?9:3;
        if(count(key)<limit){
            const number=owner[key].length+offset+1;
            const label=isImage&&shot?.ending
                ?"＋ 插入 Picture "+number+"（尾帧前）"
                :"＋ 添加 "+(isImage?"Picture ":"Audio ")+number;
            card(key,owner[key].length,"",label,true);
        }
        if(isImage&&shot)card("ending",0,shot.ending,shot.ending?"<Picture "+(owner[key].length+offset+1)+"> 尾帧":"设置尾帧");
        // Keep numbered media in model order; insertion is a separate button, not a numbered slot.
        const addButton=grid.querySelector(".insert-slot");
        if(addButton)group.append(addButton);
    }
    section("pictures","参考图片");section("voices","独立音色");
    const order=el("div");order.className="loader-order";order.append(el("small",shot?"本镜发送给模型的顺序":"公共素材顺序"));
    const chips=el("div");chips.className="order-chips";
    for(const [key,label,cls] of [["pictures","Picture","is-pic"],["voices","Audio","is-aud"]]){
        for(let i=1;i<=count(key);i++){
            const chip=el("span",label+" "+i);chip.className="order-chip "+cls;
            chips.append(chip);
        }
    }
    if(chips.children.length)order.append(chips);
    else{const empty=el("span","尚未选择素材");empty.className="order-empty";order.append(empty);}
    host.append(order);
}
