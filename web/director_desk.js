function element(tag, text) {
    const item = document.createElement(tag);
    if (text) item.textContent = text;
    return item;
}

function fold(title, open = false) {
    const section = element("details");
    section.append(element("summary", title));
    section.open = open;
    return section;
}

// Keep the picker mounted while selecting so scroll, keyboard focus and video previews survive.
export function batchPicker({toolbar,track,plan,count,doc,current,picked,read,write,preview,state}){
    const picker=element("section"), tools=element("nav"), grid=element("div");
    picker.className="batch-picker";grid.className="batch-grid";
    picker.append(tools,grid);
    const cards=[],ids=doc.shots.map(s=>s.id);
    let anchor=null;
    function control(parent,text,fn){
        const b=element("button",text);b.type="button";b.onclick=fn;parent.append(b);return b;
    }
    function sync(){
        count.textContent="已选 "+ids.filter(id=>picked.has(id)).length+" / "+ids.length+" 镜";
        cards.forEach((card,i)=>card.setAttribute("aria-pressed",String(picked.has(ids[i]))));
        for(const tile of track.querySelectorAll("[data-shot-id]")){
            tile.classList.toggle("picked",picked.has(tile.dataset.shotId));
        }
    }
    function choose(values){
        const live=read();
        if(live.project!==doc.project)return;
        picked.clear();
        for(const id of values)picked.add(id);
        live.selected=ids.filter(id=>picked.has(id));
        write(live);sync();
    }
    const panels={pick:[picker,"勾选镜头","收起勾选"],plan:[plan,"执行计划","收起计划"]};
    const toggles={};
    function show(key){
        state.open=key;
        for(const [name,[body,label,close]] of Object.entries(panels)){
            const visible=name===key;
            body.hidden=!visible;
            toggles[name].textContent=visible?close+"  ▴":label+"  ▾";
            toggles[name].setAttribute("aria-expanded",String(visible));
        }
        if(key==="plan")preview();
        if(key==="pick")grid.scrollTop=state.scroll;
    }
    for(const [name,[body]] of Object.entries(panels)){
        body.id="director-"+name;
        const b=control(toolbar,"",()=>show(state.open===name?null:name));
        b.setAttribute("aria-controls",body.id);toggles[name]=b;
    }
    function shortcut(text,get){control(tools,text,()=>{anchor=null;choose(get());});}
    shortcut("全选",()=>ids);
    shortcut("仅当前镜",()=>current?[current.id]:[]);
    shortcut("反选",()=>ids.filter(id=>!picked.has(id)));
    shortcut("清空",()=>[]);
    tools.append(element("small","点击卡片勾选，按住 Shift 连选"));
    control(tools,"完成 ✓",()=>{show(null);toggles.pick.focus({preventScroll:true});}).className="batch-done";
    for(const [i,s] of doc.shots.entries()){
        const card=control(grid,"",event=>{
            const next=new Set(picked);
            const range=event.shiftKey&&anchor!==null;
            const first=range?anchor:i;
            const add=range?picked.has(ids[first]):!picked.has(s.id);
            for(let j=Math.min(first,i);j<=Math.max(first,i);j++){
                if(add)next.add(ids[j]);else next.delete(ids[j]);
            }
            if(!range)anchor=i;
            choose(next);
        });
        const mark=element("span"),text=element("div"),title=element("strong",s.id);
        mark.setAttribute("aria-hidden","true");mark.className="batch-mark";
        if(s===current)title.append(element("small","当前"));
        text.append(title,element("span",s.title||({continue:"续拍",cut:"独立镜头",keyframes:"首尾帧"})[s.mode]));
        card.append(mark,text);card.title=s.id+" · "+(s.title||"");
        cards.push(card);
    }
    count.setAttribute("aria-live","polite");
    grid.onscroll=()=>{if(grid.isConnected&&!picker.hidden)state.scroll=grid.scrollTop;};
    toolbar.after(picker,plan);
    toolbar.parentElement.onkeydown=e=>{
        if(e.key==="Escape"&&state.open&&!e.target.closest("dialog")){
            e.preventDefault();e.stopPropagation();
            const active=toggles[state.open];show(null);active.focus({preventScroll:true});
        }
    };
    sync();show(state.open);
}

// Mirrors plan.geometry for drafts whose continuation source is still empty.
export function draftFrames(shot,seconds=shot.seconds){
    if(shot.imported_frames)return shot.imported_frames;
    if(!(seconds>0&&seconds<=150))return null;
    const raw=seconds*24,whole=Math.floor(raw);
    const nearest=raw-whole===0.5?whole+(whole%2):Math.round(raw);
    const n=shot.mode==="continue"?17*Math.max(1,Math.floor(raw/17+.5)):5+17*Math.ceil(Math.max(0,nearest-5)/17);
    return n+(shot.mode==="continue"?22:0)>3600?null:n;
}

export function arrangeDesk({article, main, aside, editor, nav, row, times, ref, prompt, shot, doc, node, labels}) {
    article.classList.add("desk");
    // The desk uses the batch picker above the timeline instead of the legacy sidebar.
    aside.remove();
    const tools = element("div");
    tools.className = "desk-tools";
    const name=row.querySelector("input").closest("label");
    name.className="shot-name";
    nav.className="shot-actions";
    const idPill=element("small",shot.id);idPill.className="shot-id-pill";
    tools.append(idPill,name,nav);
    const key = JSON.stringify([doc.project, shot.id]);
    const widths = node.properties.director_column_widths ??= {};
    const width = element("input");
    width.type = "range";
    width.min = "28";
    width.max = "72";
    width.value = widths[key] ?? 42;
    const label = element("label", "素材栏宽度");label.className="width-slider";
    label.append(width);tools.append(label);
    const grid = element("div");grid.className = "desk-grid";
    const resize = () => grid.style.setProperty("--asset-width", width.value + "%");
    width.oninput = resize;
    width.onchange = () => {widths[key] = Number(width.value);node.graph?.change?.();};
    resize();

    const assets = element("section"), writing = element("section");
    assets.className = "desk-assets";writing.className = "desk-writing";
    assets.append(element("h3", "本镜素材"));
    const media = editor.querySelector(".shot-media");
    const gallery = media.querySelector(".shot-gallery");
    assets.append(gallery,...media.querySelectorAll(".shot-voice"));
    const paths = [...editor.children].filter(child => child.tagName === "LABEL" && child !== prompt.closest("label"));
    const settings = fold("更换素材与引用来源");
    settings.append(...paths,ref);assets.append(settings);
    ref.open = true;
    const promptBox = prompt.closest("label");
    writing.append(promptBox);
    const tokens = element("nav");
    tokens.className="token-bar";
    tokens.setAttribute("aria-label","插入素材编号");
    for(const item of labels){
        const token=item.slice(0,item.indexOf(">")+1);
        const b=element("button",token);b.type="button";b.dataset.kind=token.startsWith("<Picture")?"picture":"audio";b.title="插入 "+item;
        b.onclick=()=>{
            prompt.setRangeText(token,prompt.selectionStart,prompt.selectionEnd,"end");
            prompt.dispatchEvent(new Event("input",{bubbles:true}));
            prompt.focus();
        };
        tokens.append(b);
    }
    writing.append(tokens);
    grid.append(assets,writing);
    const monitor = fold(shot.mode==="continue"?"成片、采用版本与续拍来源":"成片与采用版本",shot.mode==="continue");
    const version=times.querySelector("select").closest("label");
    monitor.append(version);
    const source=editor.querySelector(".source-fields");

    monitor.append(media);

    const recipe=element("div");recipe.className="shot-recipe row";
    const pics=(shot.pictures??doc.shared.pictures??[]).length;
    const voices=(shot.voices??doc.shared.voices??[]).length;
    let kind;
    if(shot.mode==="continue")kind=shot.ending?"续拍至指定尾帧":"视频续拍";
    else if(shot.mode==="keyframes"&&!(shot.opening&&shot.ending))kind="首尾帧待补齐";
    else if(shot.opening&&shot.ending)kind="首尾帧图生";
    else if(shot.opening)kind="首帧图生";
    else if(shot.ending)kind="尾帧图生";
    else if(pics)kind="参考图生";
    else kind=voices?"音色参考需配图":"纯文生";
    const seconds=times.querySelector("input");
    seconds.min="0.1";seconds.max="150";seconds.step="0.1";
    const summary=element("strong",kind+(pics?" · "+pics+" 张参考图":"")+(voices?" · "+voices+" 段参考音色":""));
    const mode=row.querySelector("select");
    const formats=element("div");formats.className="format-tabs";formats.setAttribute("role","group");formats.setAttribute("aria-label","拍法");
    for(const [value,text] of [["cut","独立镜头"],["keyframes","首尾帧"],["continue","续拍"]]){
        const b=element("button",text);b.type="button";b.disabled=!!shot.imported_frames;
        b.setAttribute("aria-pressed",String(mode.value===value));
        b.onclick=()=>{if(mode.value!==value){mode.value=value;mode.dispatchEvent(new Event("change"));}};
        formats.append(b);
    }
    mode.closest("label").hidden=true;mode.closest("label").style.display="none";
    const top=element("div");top.className="recipe-top";top.append(formats,summary);
    const length=element("div");length.className="recipe-length";
    const span=element("output");span.className="shot-span";
    const paint=()=>{
        const n=draftFrames(shot,seconds.valueAsNumber);
        span.textContent=n?(shot.mode==="continue"?"新增 ":"")+n+" 帧 / "+(n/24).toFixed(2)+" 秒":"请输入有效时长";
    };
    paint();seconds.addEventListener("input",paint);
    length.append(seconds.closest("label"));
    for(const n of [3,5,10]){
        const b=element("button",n+" 秒");b.type="button";b.disabled=!!shot.imported_frames;
        b.onclick=()=>{seconds.value=n;seconds.dispatchEvent(new Event("input"));seconds.dispatchEvent(new Event("change"));};
        length.append(b);
    }
    length.append(span);recipe.append(top,length);
    if(source){
        recipe.append(source);
        if(!shot.source)source.prepend(element("strong","请选择续拍来源"));
    }
    const seedInput=times.querySelector("input");
    const seed=seedInput.closest("label");
    seed.className="shot-seed";
    const dice=element("button","🎲");dice.type="button";dice.className="seed-dice";dice.title="随机种子";dice.disabled=!!shot.imported_frames;
    dice.onclick=()=>{
        seedInput.value=String(Math.floor(Math.random()*900000)+100000);
        seedInput.dispatchEvent(new Event("input"));
        seedInput.dispatchEvent(new Event("change"));
    };
    length.append(seed,dice);
    editor.replaceChildren(tools,recipe,grid,monitor);
}
