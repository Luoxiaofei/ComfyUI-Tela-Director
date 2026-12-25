import {openFilms} from "./director_films.js";
import {quickActions,queueRefinish,queueFaceFix} from "./director_quick.js";
import { nextShotDialog } from "./director_next.js";
import { cleanupDialog, reviewPanel, reviewIndex, timelineJoins } from "./director_review.js";
import { colorEditor, paintPrompt, deskTheme, showToast } from "./director_appearance.js";
import { cardPanel } from "./director_cards.js";
import { initialize, compile, editSlots, restoreShared, assignRole } from "./director_slots.js";
import { arrangeDesk, draftFrames, batchPicker } from "./director_desk.js";
import { timelineMedia, shotMedia, sharedImages } from "./director_media.js";
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const modes={keyframes:"首尾帧生成",continue:"续拍指定镜头",cut:"硬切／独立镜头"};
const fresh=id=>({id,title:"新镜头",mode:"cut",seconds:5,seed:1,prompt:"",opening:"",ending:"",take:0});
function el(tag,text){
    const e=document.createElement(tag);
    if(text!==undefined)e.textContent=text;
    return e;
}
// Keep text editing inside the shadow editor instead of copying graph nodes.
function promptKeys(entry){
    for(const type of ["copy","cut","keydown","keyup"]){
        entry.addEventListener(type,e=>{
            if(type==="copy"||type==="cut"||((e.ctrlKey||e.metaKey)&&["a","c","x"].includes(e.key.toLowerCase()))){
                e.stopPropagation();
            }
        });
    }
}

async function copyPromptText(text,root){
    try{
        await navigator.clipboard.writeText(text);
        return true;
    }catch{
        // Desktop webviews and non-secure LAN connections may deny Clipboard API access.
        const previous=root.activeElement;
        const tmp=el("textarea");
        tmp.readOnly=true;
        tmp.value=text;
        tmp.style.cssText="position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none";
        promptKeys(tmp);
        root.append(tmp);
        try{
            tmp.focus({preventScroll:true});
            tmp.select();
            return document.execCommand("copy");
        }catch{return false;}
        finally{
            tmp.remove();
            previous?.focus({preventScroll:true});
        }
    }
}

function promptTools(entry,actions){
    promptKeys(entry);
    const bar=el("div"),note=el("span");
    bar.className="prompt-copy";
    note.setAttribute("role","status");
    let timer;
    function tell(text){
        clearTimeout(timer);
        note.textContent=text;
        timer=setTimeout(()=>{note.textContent="";},3000);
    }
    for(const [label,getText] of actions){
        const b=el("button",label);
        b.type="button";
        b.onclick=async e=>{
            e.stopPropagation();
            try{
                const text=getText();
                if(!text?.trim())return tell("提示词为空");
                const ok=await copyPromptText(text,entry.getRootNode());
                tell(ok?label.slice(2)+"已复制":"复制受限，请选中文字后按 Ctrl+C");
            }catch{tell("读取失败，请检查当前镜头");}
        };
        bar.append(b);
    }
    bar.append(note);
    entry.closest("label").before(bar);
}

function mount(node){
    const v2=node.comfyClass==="TelaDirectorManifestV2";
    const raw=node.widgets.find(w=>w.name==="manifest");
    if(!raw)return;
    const host=el("div"),shadow=host.attachShadow({mode:"open"});
    // Let local file handlers and native text paste run before the canvas sees them.
    for(const type of ["paste","keydown","keyup"]){
        shadow.addEventListener(type,e=>{
            if(!e.target.matches?.("textarea,input:not([type=checkbox]):not([type=button]),[contenteditable=true]"))return;
            if(type==="paste"||((e.ctrlKey||e.metaKey)&&e.key?.toLowerCase()==="v"))e.stopPropagation();
        });
    }
    host.style.cssText="height:100%;width:100%;min-height:440px;pointer-events:auto";
    shadow.addEventListener("keydown",e=>{
        if(!e.altKey||e.ctrlKey||e.metaKey||!["ArrowLeft","ArrowRight"].includes(e.key))return;
        if(article.querySelector("dialog[open]"))return;
        try{
            const m=read();
            if(!m?.shots?.length)return;
            const idx=m.shots.findIndex(x=>x.id===m.active);
            if(idx<0)return;
            const next=idx+(e.key==="ArrowRight"?1:-1);
            if(next<0||next>=m.shots.length)return;
            e.preventDefault();e.stopPropagation();
            m.active=m.shots[next].id;write(m);draw();
        }catch{}
    });
    const style=el("style");
    style.textContent=`
    *{box-sizing:border-box}article{height:100%;overflow:auto;background:#1c2428;color:#e5ebed;padding:14px;font:14px/1.45 system-ui,sans-serif}
    header,nav,.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}h2{font-size:18px;margin:0 auto 0 0}
    main{display:grid;grid-template-columns:minmax(145px,27%) 1fr;gap:12px;margin-top:12px}aside{max-height:640px;overflow:auto}
    aside button{display:block;width:100%;text-align:left;margin:0 0 4px;padding:7px}aside button.active{background:#296859;color:white}
    button,select,input,textarea{background:#283439;color:#f3f6f7;border:1px solid #55676f;border-radius:4px;padding:5px;font:inherit}
    button{cursor:pointer}button:hover{background:#405357}input,textarea,select{width:100%}textarea{resize:vertical;min-height:44px}
    label{display:block;flex:1;min-width:100px;color:#bdcdd1;margin:5px 0}label>span{display:block;font-size:12px;margin-bottom:2px}
    details{margin-top:7px}summary{cursor:pointer;color:#b2dacc}nav{margin:6px 0}.status{color:#fed294;white-space:pre-wrap}
    .info{color:#a9cbbf;font-size:12px}.field{display:flex;align-items:center;gap:5px}.field button{white-space:nowrap}
    .track{display:flex;overflow-x:auto;gap:2px;padding-bottom:5px}.track button{flex:none;text-align:left;white-space:pre-line;border-top:3px solid #829ba2}
    .track .picked{border-top-color:#7adbbc}.track .current{outline:1px solid #fad698;outline-offset:-2px}
    .pickrow{display:flex;gap:5px;align-items:center}.pickrow input{width:18px;flex:none}
    .shot-thumb{display:block;width:100%;height:68px;object-fit:contain;background:#131b1e;margin-bottom:4px;pointer-events:none}
    .shot-media{margin:9px 0;padding:8px;background:#172023;border-radius:5px}.shot-media>video{width:100%;max-height:270px;background:#101719}
    .shot-gallery{display:flex;gap:6px;flex-wrap:wrap}.shot-gallery a{width:106px;color:#c6e2d9;text-decoration:none}
    .shot-gallery img{width:100%;height:65px;object-fit:contain;background:#101719}.media-label{font-size:12px;margin:3px 0}
    .shot-voice{display:flex;align-items:center;justify-content:space-between;gap:6px}.shot-voice audio{width:55%;height:32px}
    .desk{container-type:inline-size}.desk main{display:block}.desk aside{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));max-height:190px}
    .desk-tools,.desk-tools label{display:flex;align-items:center;gap:8px}.desk-tools{justify-content:space-between;margin:10px 0}
    .desk-tools label{flex:none;font-size:12px}.desk-tools input{width:100px}.desk h3{margin:0 0 6px;font-size:14px}
    .desk-grid{display:grid;grid-template-columns:minmax(0,var(--asset-width)) minmax(0,1fr);gap:8px}
    .desk-assets,.desk-writing{background:#172023;border:1px solid #394a50;border-radius:6px;padding:10px;min-width:0}
    .desk .shot-gallery{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(90px,100%),1fr));gap:6px}
    .desk .shot-gallery a{width:auto;background:#101719;border-radius:5px;text-align:center;padding:3px}
    .desk .shot-gallery img{height:76px}.desk .shot-voice{flex-wrap:wrap}.desk .shot-voice audio{min-width:min(155px,100%)}
    .desk-writing label{margin:0}.desk-writing textarea{height:clamp(230px,32vh,440px);min-height:120px}.desk-writing nav button{padding:2px 5px;font-size:12px}
    .desk details>summary{padding:4px}.desk .shot-media>video{max-height:340px}
    @container (max-width:550px){.desk-grid{grid-template-columns:1fr}.desk-tools label{display:none}}
    .desk{font-size:clamp(13px,1.35cqw,30px)}
    .desk :is(.media-label,.desk-tools label,label>span,.desk-writing nav button,.planview,.desk h3){font-size:.92em}
    .desk .desk-writing textarea{height:clamp(210px,36cqh,850px);font:inherit}
    .desk .shot-media>video{max-height:55cqh}.desk .shot-thumb{height:5.2em}
    .asset-cards,.library{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(9em,100%),1fr));gap:.35em}
    .asset-card{border:1px solid #465859;border-radius:5px;background:#182123;padding:.35em;min-width:0}
    .asset-card strong{font-size:.85em}.asset-card img,.library img{width:100%;height:6em;object-fit:contain;display:block}
    .asset-card audio{width:100%}.card-buttons{display:flex;flex-wrap:wrap;gap:.2em}.card-buttons button{font-size:.76em;padding:.18em}
    .desk .inherit{display:flex;align-items:center;gap:.3em}.inherit input{width:auto}
    .desk pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}
    .desk .syntax-shell textarea,.desk .desk-writing pre,.desk .desk-writing pre *{user-select:text;cursor:text}
    .desk .syntax-backdrop{user-select:none}
    .desk .prompt-copy{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:5px 0}
    .desk .prompt-copy button{font-size:13px;padding:3px 8px}
    .desk .prompt-copy span{color:#96e6ce;font-size:12px}
    .desk dialog{max-height:75vh;width:min(780px,85vw);background:#172023;color:white}
    .library{max-height:56vh;overflow:auto}.library button{overflow-wrap:anywhere}
    .planview{max-height:11em;overflow:auto;white-space:pre-wrap;color:#bcdbd3;font-size:13px}
    `;
    style.textContent+=deskTheme;
    let releaseEditors=[];
    const article=el("article");shadow.append(style,article);
    const dom=node.addDOMWidget("director_panel","div",host,{serialize:false,hideOnZoom:false});
    dom.computeSize=w=>[w,720];
    raw.hidden=true;raw.computeSize=()=>[0,-4];if(raw.element)raw.element.style.display="none";
    let versions={},projectLoaded="",revision=0;
    const read=()=>{const d=JSON.parse(raw.value);return desk()?initialize(d):d;};
    function write(doc){
        if(desk())compile(doc);
        raw.value=JSON.stringify(doc);
        node.graph?.change?.();node.setDirtyCanvas(true,true);
    }
    function button(parent,label,fn){
        const b=el("button",label);b.type="button";b.onclick=async()=>{try{await fn();}catch(e){message(String(e));}};parent.append(b);return b;
    }
    const message=text=>{const s=article.querySelector(".status");if(s)s.textContent=text;};
    let reviewProject,reviewRequest;
    async function refresh(){
        reviewRequest=null;
        const id=read().project,stamp=++revision;
        const res=await api.fetchApi("/tela-director/takes?project="+encodeURIComponent(id),{cache:"no-store"});
        if(!res.ok)throw Error(await res.text());
        const body=await res.json();if(stamp!==revision||read().project!==id)return;
        versions=body;projectLoaded=id;draw();
    }
    function updateShot(id,fn,repaint=false){
        const doc=read(),shot=doc.shots.find(x=>x.id===id);
        try{fn(shot,doc);}catch(e){draw();message(String(e));return;}
        write(doc);if(repaint)draw();
    }
    function field(parent,label,v,onChange,{multi=false,choices=null,type="text",rows=3}={}){
        const box=el("label");box.append(el("span",label));
        const row=el("div");row.className="field";box.append(row);
        const entry=el(choices?"select":multi?"textarea":"input");
        if(choices)for(const [value,name] of choices){const o=el("option",name);o.value=value;entry.append(o);}
        else if(multi)entry.rows=rows;
        else entry.type=type;
        entry.value=v??"";
        entry[choices?"onchange":"oninput"]=()=>onChange(entry.value);
        row.append(entry);parent.append(box);return [entry,row];
    }
    function pathsField(parent,label,values,save,multi,kind){
        const split=v=>multi?v.split(/\r?\n/).map(x=>x.trim()).filter(Boolean):v.trim();
        const [entry,row]=field(parent,label,multi?values.join("\n"):values,v=>save(split(v)),{multi,rows:2});
        if(visual())entry.onchange=draw;
        button(row,"上传",()=>{
            const f=el("input");f.type="file";f.accept=kind==="audio"?"audio/*":"image/*";f.multiple=multi;
            f.onchange=async()=>{try{
                const files=[];
                for(const file of f.files){
                    const body=new FormData();body.append("image",file);body.append("type","input");body.append("subfolder","director_assets");
                    const res=await api.fetchApi("/upload/image",{method:"POST",body});if(!res.ok)throw Error(await res.text());
                    const data=await res.json();files.push([data.subfolder,data.name].filter(Boolean).join("/"));
                }
                if(files.length){entry.value=multi?[...split(entry.value),...files].join("\n"):files[0];save(split(entry.value));draw();}
            }catch(e){message(String(e));}};f.click();
        });
    }
    let thumbnails;
    const visual=()=>v2 && node.properties?.director_media_preview===true;
    const desk=()=>visual() && node.properties?.director_layout==="desk";
    function sizeDesk(){
        if(!desk())return;
        delete dom.computeSize;
        dom.computeLayoutSize=()=>({minWidth:600,minHeight:440,maxHeight:undefined});
        dom.options.getMinHeight=()=>440;
        host.style.containerType="size";
    }
    let trackLeft=0,batchState={};
    function selectionPanel(doc,current){
        const panel=el("section"),toolbar=el("nav"),track=el("div"),plan=el("div");
        const picked=new Set(doc.selected||[]);
        if(desk()){panel.className="story-board";toolbar.className="board-tools";toolbar.append(el("h3","分镜时间轴"));}
        function choose(ids){const m=read();m.selected=ids;write(m);draw();}
        const count=el("strong","勾选 "+picked.size+" / "+doc.shots.length+" 镜");
        toolbar.append(count);
        if(!desk()){
            button(toolbar,"全选",()=>choose(doc.shots.map(s=>s.id)));
            button(toolbar,"仅当前镜",()=>choose(current?[current.id]:[]));
            button(toolbar,"清空勾选",()=>choose([]));
        }
        panel.append(toolbar,track,plan);article.append(panel);
        if(desk()){
            const exportShot=quickActions(panel,toolbar,node,doc);
            button(toolbar,"成片库",()=>openFilms(host.shadowRoot,doc.project,current?.id,exportShot,(sid,ver,opts)=>queueFaceFix(node,doc.project,sid,ver,opts)));
            track.onscroll=()=>{if(article.contains(track))trackLeft=track.scrollLeft;};
        }
        track.className="track";plan.className="planview";plan.textContent="正在读取磁盘版本…";
        function renderTrack(spans){
            let cursor=0;

            const span=article.querySelector(".shot-span");
            if(span&&spans.has(current?.id)){
                const n=spans.get(current.id);
                span.textContent=(current.mode==="continue"?"新增 ":"")+n+" 帧 / "+(n/24).toFixed(2)+" 秒";
            }
            if(visual())thumbnails=timelineMedia(track,doc,versions);
            for(const shot of doc.shots){
                const frames=spans.get(shot.id),start=cursor/24;
                cursor+=frames||0;
                const timeText=frames?start.toFixed(2)+"–"+(cursor/24).toFixed(2)+" s":"时长待设置";
                const shotTitle=desk()?(shot.title||modes[shot.mode]):modes[shot.mode];
                const item=button(track,desk()?"":shot.id+" · "+shotTitle+"\n"+timeText,()=>{
                    const m=read();m.active=shot.id;write(m);draw();
                });
                item.dataset.shotId=shot.id;
                item.style.width=Math.max(desk()?142:125,frames/24*34)+"px";
                item.title=(shot.title||shot.id)+" · 计划 "+frames+" 帧"+(shot.mode==="continue"?" · 接 "+shot.source:"");
                if(desk()){
                    const wrap=el("div");wrap.className="shot-thumb-wrap";
                    const modeLabel=el("span",({cut:"独立",keyframes:"首尾帧",continue:"续拍"})[shot.mode]||shot.mode);
                    modeLabel.className="shot-mode-badge";
                    const takeVer=shot.take||versions[shot.id]?.[0];
                    const verLabel=el("span",takeVer?"v"+String(takeVer).padStart(4,"0"):"待拍");
                    verLabel.className="shot-ver-badge"+(takeVer?" is-done":"");
                    wrap.append(modeLabel,verLabel);
                    const meta=el("div");meta.className="shot-card-meta";
                    const tEl=el("span",shot.id+" · "+shotTitle);tEl.className="shot-card-title";
                    const dEl=el("span",timeText);dEl.className="shot-card-time";
                    meta.append(tEl,dEl);
                    item.append(wrap,meta);
                }
                thumbnails?.add(item,shot);
                if(picked.has(shot.id))item.classList.add("picked");
                if(shot===current)item.classList.add("current");
            }
            if(desk()){
                track.scrollLeft=trackLeft;
                const activeCard=track.querySelector(".current");
                if(activeCard){
                    const left=activeCard.offsetLeft,right=left+activeCard.offsetWidth;
                    if(left<track.scrollLeft||right>track.scrollLeft+track.clientWidth){
                        track.scrollLeft=Math.max(0,left-24);
                        trackLeft=track.scrollLeft;
                    }
                }
                queueMicrotask(()=>reviewRequest?.then(index=>{if(article.contains(panel))timelineJoins(track,doc,index);}).catch(()=>{}));
            }
            return cursor;
        }
        if(desk())renderTrack(new Map(doc.shots.map(s=>[s.id,draftFrames(s)])));
        let requestId=0;
        async function preview(id){
            const res=await api.fetchApi("/tela-director/selection-preview",{method:"POST",body:JSON.stringify(desk()?read():doc),headers:{"Content-Type":"application/json"}});
            if(!res.ok)throw Error(await res.text());
            const data=await res.json();
            if(!article.contains(panel)||id!==requestId)return;
            const spans=new Map(data.spans);
            const cursor=desk()?Array.from(spans.values()).reduce((a,b)=>a+b,0):renderTrack(spans);
            plan.textContent="整集计划 "+cursor+" 帧 / "+(cursor/24).toFixed(2)+" 秒（24 fps）\n生成顺序及来源："+data.generate.join(" → ")+"\n试拼已有版本："+data.edit.join(" → ");
        }
        function loadPreview(){
            const id=++requestId;
            plan.textContent="正在读取磁盘版本…";
            preview(id).catch(e=>{
                if(id!==requestId||!article.contains(panel))return;
                plan.textContent=String(e);
                const span=article.querySelector(".shot-span");if(span&&!desk())span.textContent="帧数暂不可用，见执行计划";
            });
        }
        if(desk()){
            if(batchState.project!==doc.project)batchState={project:doc.project,open:null,scroll:0};
            batchPicker({toolbar,track,plan,count,doc,current,picked,read,write,preview:loadPreview,state:batchState});
        }else loadPreview();
    }
    function draw(){
        releaseEditors.forEach(fn=>fn());releaseEditors=[];
        thumbnails?.dispose();thumbnails=null;
        const previous=article.dataset.editing;
        const folds=new Set([...article.querySelectorAll("details[open]")].map(d=>d.firstElementChild?.textContent));
        const closed=new Set([...article.querySelectorAll("details:not([open])")].map(d=>d.firstElementChild?.textContent));
        article.classList.remove("desk");
        sizeDesk();
        article.replaceChildren();
        let doc;try{doc=read();}catch(e){article.append(el("p","清单 JSON 无法解析。"));raw.hidden=false;return;}
        if(desk()){
            // Upgrade saved compiled prompts from older V4s without changing editable text.
            const previousPrompts=doc.shots.map(s=>s.prompt);
            compile(doc);
            if(doc.shots.some((s,i)=>previousPrompts[i]!==s.prompt))write(doc);
        }
        const header=el("header");article.append(header);header.append(el("h2",doc.title||"分镜导演台"));
        if(desk()){
            const totalSec=doc.shots.reduce((sum,s)=>sum+(Number(draftFrames(s)||0)/24),0);
            const stats=el("span",`${doc.project} · ${doc.shots.length} 镜 · 约 ${totalSec.toFixed(1)}s`);
            stats.className="story-stats";
            header.append(stats);
        }
        button(header,"新故事",()=>{
            if(!confirm("用空白故事替换当前编辑内容？可以先导出当前清单。"))return;
            const id="story_"+Date.now();write({schema:1,project:id,title:"新故事",active:"S01",shared:{pictures:[],voices:[]},shots:[fresh("S01")]});versions={};draw();
        });
        button(header,"导入清单",()=>{
            const f=el("input");f.type="file";f.accept=".json";f.onchange=async()=>{try{
                const m=JSON.parse(await f.files[0].text());
                if(m.schema!==1||!m.project||!Array.isArray(m.shots)||!m.shots.length||m.shots.some(x=>!x.id||!modes[x.mode]))throw Error("不支持的清单结构");
                if(!confirm("用此清单替换当前编辑内容？"))return;
                m.shared??={};m.active??=m.shots[0].id;write(m);versions={};draw();
            }catch(e){message(String(e));}};f.click();
        });
        button(header,"导出清单",()=>{
            const d=read(),a=el("a"),url=URL.createObjectURL(new Blob([JSON.stringify(d,null,2)],{type:"application/json"}));
            a.href=url;a.download=d.project+".json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
        });
        if(desk()){
            header.className="story-head";
            const commands=el("details");commands.className="story-commands";
            commands.append(el("summary","故事管理"));
            button(header,"清理画面缓存…",()=>cleanupDialog(article,()=>JSON.parse(raw.value),refresh));
            const menu=el("div");menu.append(...header.querySelectorAll("button"));commands.append(menu);header.append(commands);
            commands.addEventListener("focusout",e=>{if(!commands.contains(e.relatedTarget))commands.open=false;});
            commands.onkeydown=e=>{if(e.key==="Escape"){commands.open=false;commands.querySelector("summary").focus();}};
        }
        button(header,"刷新版本",refresh);
        const details=el("details");details.append(el("summary","故事设置与共用素材"));article.append(details);
        if(desk()){
            details.className="shared-panel";details.querySelector("summary").textContent="故事设置与共用素材";
        }
        function commitTo(id){
            return fn=>{const m=read();fn(m,id?m.shots.find(s=>s.id===id):null);write(m);draw();};
        }
        const storyField=(k,v)=>{const m=read();m[k]=v;write(m);};
        const metaHost=desk()?el("div"):details;
        if(desk()){metaHost.className="story-meta-grid";details.append(metaHost);}
        field(metaHost,"故事标题",doc.title,v=>{storyField("title",v);header.querySelector("h2").textContent=v;});
        const [project]=field(metaHost,"项目 ID · 不同故事请用不同 ID",doc.project,v=>storyField("project",v));
        project.onchange=()=>{versions={};draw();};
        if(desk()){
            const [commonPrompt]=field(details,"公共提示词 · 按公共卡片编号",doc.shared.prompt||"",v=>{const m=read();m.shared.prompt=v;write(m);},{multi:true,rows:4});
            releaseEditors.push(colorEditor(commonPrompt));
            promptTools(commonPrompt,[["复制公共提示词",()=>commonPrompt.value]]);
            cardPanel(details,{doc,shot:null,commit:commitTo(null)});
            const rmBox=el("div");rmBox.className="refmod-panel";
            const rmHead=el("div");rmHead.className="refmod-head";
            rmHead.append(el("strong","共用 RefMod 角色包（models/refmods）"));
            button(rmHead,"＋添加 RefMod",async()=>{
                try{
                    const res=await api.fetchApi("/tela-director/assets-catalog",{cache:"no-store"});
                    const files=res.ok?(await res.json()).refmods||[]:[];
                    if(!files.length){showToast(article,"未找到 RefMod 文件，请将 .safetensors 放入 models/refmods/ 目录。","warn");return;}
                    const addRefmod=name=>{
                        const m=read();m.shared??={};m.shared.refmods=[...(m.shared.refmods||[]),{refmod:name,strength:1.0,copies:1}];
                        write(m);draw();showToast(article,"已添加 RefMod："+name);
                    };
                    if(files.length===1){addRefmod(files[0]);return;}
                    const d=el("dialog");d.className="director-review refmod-picker";
                    const h=el("header");h.append(el("strong","选择要挂载的 RefMod 角色包"));
                    button(h,"取消",()=>d.close());
                    const list=el("div");list.className="refmod-picker-list";
                    for(const file of files){
                        const b=button(list,file,()=>{d.close();addRefmod(file);});
                        b.append(el("small","挂载 →"));
                    }
                    d.append(h,list);article.append(d);d.onclose=()=>d.remove();d.showModal();
                }catch(e){showToast(article,e.message||String(e),"error");}
            });
            rmBox.append(rmHead);
            const curRefmods=doc.shared?.refmods||[];
            if(curRefmods.length){
                const list=el("div");list.className="refmod-list";
                for(const [ri,item] of curRefmods.entries()){
                    const line=el("div");line.className="refmod-row";
                    const nm=el("span",item.refmod);nm.className="refmod-name";
                    const st=el("input");st.type="number";st.min="0";st.max="1";st.step="0.05";st.value=String(item.strength??1);st.title="强度 (0-1)";
                    st.onchange=()=>{const m=read();m.shared.refmods[ri].strength=Math.max(0,Math.min(1,Number(st.value)||0));write(m);};
                    const cp=el("input");cp.type="number";cp.min="1";cp.max="10";cp.step="1";cp.value=String(item.copies??1);cp.title="副本数 (1-10)";
                    cp.onchange=()=>{const m=read();m.shared.refmods[ri].copies=Math.max(1,Math.min(10,Math.round(Number(cp.value)||1)));write(m);};
                    line.append(nm,el("small","强度"),st,el("small","副本"),cp);
                    button(line,"移除",()=>{const m=read();m.shared.refmods.splice(ri,1);if(!m.shared.refmods.length)delete m.shared.refmods;write(m);draw();});
                    list.append(line);
                }
                rmBox.append(list);
            }else{
                const empty=el("small","可选：将固定主角打包为 RefMod 放入 models/refmods 后挂载，首镜与续拍均生效。");
                empty.className="refmod-empty";
                rmBox.append(empty);
            }
            details.append(rmBox);
        }else for(const [key,label,kind] of [["pictures","共用图片 · 每行一个 input 相对路径","image"],["voices","共用音色 · 每行一个 input 相对路径","audio"]]){
            pathsField(details,label,doc.shared?.[key]||[],v=>{const m=read();(m.shared??={})[key]=v;write(m);},true,kind);
        }
        const status=el("div");status.className="status";article.append(status);
        const main=el("main"),aside=el("aside"),editor=el("section");main.append(aside,editor);article.append(main);
        const current=doc.shots.find(x=>x.id===doc.active)||doc.shots[0];
        if(v2){selectionPanel(doc,current);article.append(main);}
        if(!desk())for(const [idx,s] of doc.shots.entries()){
            let target=aside;
            if(v2){
                target=el("div");target.className="pickrow";aside.append(target);
                const check=el("input");check.type="checkbox";check.checked=(doc.selected||[]).includes(s.id);
                check.setAttribute("aria-label","勾选 "+s.id);
                check.onchange=()=>{
                    const m=read(),ids=new Set(m.selected||[]);
                    if(check.checked)ids.add(s.id);else ids.delete(s.id);
                    m.selected=[...ids];write(m);draw();
                };target.append(check);
            }
            const b=button(target,(idx+1)+". "+s.id+" · "+(s.title||modes[s.mode]),()=>{const m=read();m.active=s.id;write(m);draw();});
            if(s===current)b.className="active";
        }
        const nav=el("nav");editor.append(nav);
        function nextId(m){
            let num=m.shots.length+1,id;
            do{id="S"+String(num++).padStart(2,"0");}while(m.shots.some(x=>x.id===id)||Object.hasOwn(versions,id));
            return id;
        }
        function insert(copy){
            const m=read(),id=nextId(m);
            const s=copy?{...structuredClone(current),id,title:(current.title||"镜头")+" 副本",take:0}:fresh(id);
            m.shots.splice(current?m.shots.findIndex(x=>x.id===current.id)+1:0,0,s);m.active=id;write(m);draw();
        }
        const addShot=button(nav,desk()?"＋下一镜":"＋新增",()=>{
            if(!desk()||!current){insert(false);return;}
            const m=read(),index=m.shots.findIndex(s=>s.id===current.id),id=nextId(m);
            nextShotDialog(article,m,m.shots[index],versions,()=>fresh(id),shot=>{
                m.shots.splice(index+1,0,shot);m.active=shot.id;write(m);draw();
                const entry=article.querySelector(".desk-writing textarea");
                entry?.focus();entry?.setSelectionRange(entry.value.length,entry.value.length);
            });
        });if(!current)return;
        button(nav,desk()?"复制镜头":"复制",()=>insert(true));
        for(const [t,d] of [["上移",-1],["下移",1]])button(nav,t,()=>{
            const m=read(),i=m.shots.findIndex(x=>x.id===current.id),j=i+d;if(j<0||j>=m.shots.length)return;
            [m.shots[i],m.shots[j]]=[m.shots[j],m.shots[i]];write(m);draw();
        });
        const removeShot=button(nav,desk()?"删除":"移除",()=>{
            const m=read();if(m.shots.length===1)throw Error("请保留至少一镜。");
            const target=m.shots.find(s=>s.id===current.id);
            if(!target)return;
            if(!confirm("从分镜清单删除「"+target.id+" · "+(target.title||"未命名镜头")+"」？已生成的视频和版本会保留。"))return;
            m.shots=m.shots.filter(x=>x.id!==current.id);if(v2)m.selected=(m.selected||[]).filter(x=>x!==current.id);m.active=m.shots[0].id;write(m);draw();
        });
        if(desk()){
            removeShot.className="remove-shot";
            removeShot.disabled=doc.shots.length===1;
            removeShot.title=removeShot.disabled?"至少保留一个镜头":"删除当前镜头";
            nav.append(removeShot);
        }
        const id=current.id,set=(k,v,paint=false)=>updateShot(id,s=>{s[k]=v;},paint);
        const row=el("div");row.className="row";editor.append(row);
        const [title]=field(row,desk()?"镜名":"镜名 · "+id,current.title,v=>{
            set("title",v);
            if(!desk())return;
            const name=v||modes[current.mode];
            const item=article.querySelector(".track .current");
            const cardTitle=item?.querySelector(".shot-card-title");
            if(cardTitle)cardTitle.textContent=id+" · "+name;
            else if(item?.lastChild?.nodeType===Node.TEXT_NODE){
                const time=item.lastChild.textContent.split("\n").pop();
                item.lastChild.textContent=id+" · "+name+"\n"+time;
            }
            const caption=article.querySelectorAll(".batch-grid button div>span")[doc.shots.indexOf(current)];
            if(caption)caption.textContent=name||modes[current.mode];
            const entry=aside.querySelector(".active");
            if(entry)entry.textContent=(doc.shots.indexOf(current)+1)+". "+id+" · "+name;
        });
        if(!desk())title.onchange=draw;
        field(row,"入镜方式",current.mode,v=>updateShot(id,(s,m)=>{
            const swap=()=>{s.mode=v;if(v==="continue"){s.opening="";s.source??=m.shots[m.shots.indexOf(s)-1]?.id||"";s.source_version??="selected";}};
            if(desk()&&v==="continue"&&s.opening)assignRole(m,s,"opening",0,"pictures");
            if(desk())editSlots(m,swap);else swap();
        },true),{choices:Object.entries(modes)});
        const times=el("div");times.className="row";editor.append(times);
        const [seconds]=field(times,current.mode==="continue"?"想新增几秒":"镜头秒数",current.seconds,v=>set("seconds",Number(v)),{type:"number"});
        if(v2)seconds.onchange=draw;
        field(times,"种子",current.seed,v=>set("seed",Number(v)),{type:"number"});
        const takes=(sid,cur)=>[...new Set([...(versions[sid]||[]),...(cur>0?[cur]:[])])].map(v=>[String(v),"v"+String(v).padStart(4,"0")]);
        field(times,"采用版本",String(current.take||0),v=>set("take",Number(v),v2),{choices:[["0","自动／最新"],...takes(id,current.take)]});
        if(visual())shotMedia(editor,doc,current,versions);
        if(current.mode==="continue"){
            const r=el("div");r.className="row source-fields";editor.append(r);
            const keys=[...new Set([...doc.shots.map(s=>s.id),...Object.keys(versions),...(current.source?[current.source]:[])])].filter(k=>k!==id||versions[k]?.length||current.source===k);
            field(r,"接哪一镜",current.source||"",v=>updateShot(id,s=>{s.source=v;s.source_version=(v===id?0:"selected");},true),
                {choices:[["","请选择"],...keys.map(k=>[k,k])]});
            field(r,"来源版本",String(current.source_version??"selected"),v=>set("source_version",v==="selected"?v:Number(v),v2),
                {choices:[["selected","本次选用"],["0","运行前最新"],...takes(current.source,current.source_version)]});
            const curCm=current.continuation_mode||"audio_video";
            field(r,"声音衔接",curCm,v=>updateShot(id,s=>{
                if(v==="audio_video")delete s.continuation_mode;else s.continuation_mode=v;
                if(v==="audio_only"){delete s.drift_anchor;delete s.drift_strength;}
            },true),{choices:[["audio_video","音画同续（默认）"],["video_only","只续画面 · 断尾音"],["audio_only","只续声音 · 切新机位"]]});
            if(curCm!=="audio_only"){
                const curDrift=current.drift_anchor?String(current.drift_strength??0.25):"off";
                field(r,"防漂移锚定",curDrift,v=>updateShot(id,s=>{
                    if(v==="off"){delete s.drift_anchor;delete s.drift_strength;}
                    else{s.drift_anchor=true;s.drift_strength=Number(v);}
                },false),{choices:[["off","关闭"],["0.25","锚定首镜防发灰 (0.25)"],["0.35","强锚定 (0.35)"]]});
            }
        }else pathsField(editor,current.mode==="keyframes"?"首帧（必填）":"硬切起始图（可选）",current.opening||"",v=>set("opening",v),false,"image");
        pathsField(editor,"尾帧"+(current.mode==="keyframes"?"（必填）":"（可选）"),current.ending||"",v=>set("ending",v),false,"image");
        const ref=el("details");ref.append(el("summary","本镜素材与提示词编号"));editor.append(ref);
        for(const [k,caption,kind] of [["pictures","图片","image"],["voices","音色","audio"]]){
            const own=Array.isArray(current[k]);
            field(ref,caption+"来源",own?"custom":"shared",v=>set(k,v==="shared"?null:[...(doc.shared?.[k]||[])],true),
                {choices:[["shared","沿用共用素材"],["custom","自定义此镜"]]});
            if(own)pathsField(ref,caption+"路径（每行一个）",current[k],v=>set(k,v),true,kind);
        }
        const pics=[current.opening,...(current.pictures??doc.shared?.pictures??[]),current.ending].filter(Boolean);
        const voices=current.voices??doc.shared?.voices??[];
        const labels=[...pics.map((p,i)=>"<Picture "+(i+1)+"> "+p.split("/").pop()),...voices.map((p,i)=>"<Audio "+(i+1)+"> "+p.split("/").pop())];
        ref.append(el("div",labels.join("　")));
        const [prompt]=field(editor,"本镜 H3 提示词",desk()?current.local_prompt:current.prompt,v=>set(desk()?"local_prompt":"prompt",v),{multi:true,rows:10});
        editor.append(el("div","剪辑顺序见左栏。单镜重做作用于当前选中镜头。"));
        if(desk()){
            arrangeDesk({article,main,aside,editor,nav,row,times,ref,prompt,shot:current,doc,node,labels});
            releaseEditors.push(colorEditor(prompt));
            if(!reviewRequest||reviewProject!==doc.project){
                reviewProject=doc.project;
                reviewRequest=reviewIndex(doc.project);
            }
            reviewPanel(editor,{doc,shot:current,refinish:(v,opts)=>queueRefinish(node,doc.project,id,v,opts),indexPromise:reviewRequest,refresh,commit:commitTo(id),finishImport:fn=>{
                const m=read(),target=m.shots.find(s=>s.id===id);
                if(m.project!==doc.project||!target)throw Error("来源母版已保存至原项目，当前项目或目标镜头已改变。");
                fn(m,target);write(m);draw();
            },size:()=>{
                const directors=(node.getOutputNodes(0)||[]).filter(n=>n.comfyClass==="TelaEpisodeDirectorV2");
                if(directors.length!==1)throw Error("请连接一个 V2 执行节点，以确定导入尺寸。");
                const dimension=k=>Number(directors[0].widgets.find(w=>w.name===k)?.value);
                return {width:dimension("width"),height:dimension("height")};
            }});
            const assets=editor.querySelector(".desk-assets");assets.replaceChildren();
            cardPanel(assets,{doc,shot:current,commit:commitTo(id)});
            const writing=editor.querySelector(".desk-writing");
            const compiledPrompt=()=>{
                const m=read();
                compile(m);
                return m.shots.find(s=>s.id===id).prompt;
            };
            promptKeys(prompt);
            const wHead=el("div");wHead.className="writing-head";
            const wLeft=el("div");wLeft.className="writing-head-left";
            const wTitle=el("strong","本镜 H3 提示词");
            const charCount=el("span",prompt.value.length+" 字");charCount.className="char-count";
            prompt.addEventListener("input",()=>{charCount.textContent=prompt.value.length+" 字";});
            const inherit=el("label"),check=el("input");check.type="checkbox";check.checked=current.inherit_prompt!==false;
            check.onchange=()=>set("inherit_prompt",check.checked,true);
            inherit.className="inherit";inherit.append(check,document.createTextNode("继承公共"));
            wLeft.append(wTitle,charCount,inherit);
            const wRight=el("div");wRight.className="writing-head-right";
            for(const [label,getText] of [["复制本镜",()=>prompt.value],["复制完整",compiledPrompt]]){
                const cb=el("button",label);cb.type="button";
                cb.onclick=async e=>{
                    e.stopPropagation();
                    try{
                        const text=getText();
                        if(!text?.trim()){showToast(article,"提示词为空","warn");return;}
                        const ok=await copyPromptText(text,prompt.getRootNode());
                        showToast(article,ok?label.slice(2)+"提示词已复制":"复制受限，请选中文字后按 Ctrl+C",ok?"info":"warn");
                    }catch{showToast(article,"读取失败，请检查当前镜头","error");}
                };
                wRight.append(cb);
            }
            wHead.append(wLeft,wRight);
            writing.prepend(wHead);
            const finalText=el("details");finalText.append(el("summary","实际发送的完整提示词"));
            const pre=el("pre");finalText.append(pre);writing.append(finalText);
            promptKeys(pre);
            finalText.ontoggle=()=>{if(finalText.open)paintPrompt(pre,compiledPrompt());};
            const syncPreview=()=>{if(finalText.open)finalText.ontoggle();};
            prompt.addEventListener("input",syncPreview);
            details.addEventListener("input",syncPreview);
            const warnings=el("div");warnings.className="prompt-issues";writing.insertBefore(warnings,finalText);
            function showIssues(list){
                warnings.replaceChildren();
                for(const issue of list||[]){
                    const line=el("div");line.append(el("span","本镜缺少公共引用 "+issue.token+" · "+(issue.path||"公共槽位为空")));
                    if(issue.path)button(line,"补回本镜",()=>commitTo(id)((m,s)=>restoreShared(m,s,issue.key,issue.index)));
                    button(line,"编辑公共提示词",()=>{details.open=true;details.querySelector("textarea")?.focus();});
                    warnings.append(line);
                }
            }
            showIssues(current.prompt_issues);
            details.addEventListener("input",()=>{const m=read();compile(m);showIssues(m.shots.find(s=>s.id===id)?.prompt_issues);});
            if(current.imported_frames){
                const recipe=editor.querySelector(".shot-recipe");
                recipe.querySelector("strong").textContent="外部 MP4 · 固定来源母版";
                for(const control of recipe.querySelectorAll("input,select"))control.disabled=true;
                editor.querySelector(".desk-grid").hidden=true;
                editor.querySelector(".desk-grid").style.display="none";
            }
            const key=JSON.stringify([doc.project,current.id]);
            if(previous===key)for(const detail of article.querySelectorAll("details")){
                const name=detail.firstElementChild?.textContent;
                if(folds.has(name))detail.open=true;
                else if(closed.has(name))detail.open=false;
            }
            article.dataset.editing=key;
        }
        if(projectLoaded!==doc.project){projectLoaded=doc.project;refresh().catch(e=>message(String(e)));}
    }
    if(v2){
        const done=()=>refresh().catch(e=>message(String(e)));
        api.addEventListener("execution_success",done);
        const removed=node.onRemoved;
        node.onRemoved=function(...args){releaseEditors.forEach(fn=>fn());thumbnails?.dispose();api.removeEventListener("execution_success",done);return removed?.apply(this,args);};
    }
    const original=node.onConfigure;
    node.onConfigure=function(...args){const r=original?.apply(this,args);queueMicrotask(draw);return r;};
    queueMicrotask(draw);
}

app.registerExtension({name:"TelaDirector.storyboard",nodeCreated(node){
    if(["TelaDirectorManifest","TelaDirectorManifestV2"].includes(node.comfyClass))mount(node);
}});

