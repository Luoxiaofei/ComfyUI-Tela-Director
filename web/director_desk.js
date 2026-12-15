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
    const list = fold("分镜列表与勾选 · " + doc.shots.length + " 镜");
    list.append(aside);
    const batch=article.querySelector(".board-tools");
    if(batch){batch.append(list);list.querySelector("summary").textContent="勾选镜头";}else main.before(list);
    const tools = element("div");
    tools.className = "desk-tools";
    const name=row.querySelector("input").closest("label");
    name.className="shot-name";
    nav.className="shot-actions";
    tools.append(element("small",shot.id),name,nav);
    const key = JSON.stringify([doc.project, shot.id]);
    const widths = node.properties.director_column_widths ??= {};
    const width = element("input");
    width.type = "range";
    width.min = "28";
    width.max = "72";
    width.value = widths[key] ?? 42;
    const label = element("label", "素材栏宽度");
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
    const seed=times.querySelector("input").closest("label");
    seed.className="shot-seed";length.append(seed);
    editor.replaceChildren(tools,recipe,grid,monitor);
}
