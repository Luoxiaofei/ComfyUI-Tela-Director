const syntax = /(<(?:Picture|Audio|Subject|Video)\s+\d+>|^\s*[\w][\w -]{0,60}:(?=\s|$)|“[^”\n]*”|"[^"\n]*")/gim;

export function paintPrompt(target,text) {
    const parts=document.createDocumentFragment();
    let end=0;
    for(const match of text.matchAll(syntax)){
        parts.append(text.slice(end,match.index));
        const mark=document.createElement("span"),value=match[0];
        mark.className=value.startsWith("<")?"tok-"+value.slice(1,value.indexOf(" ")).toLowerCase():
            value.trimEnd().endsWith(":")?"tok-heading":"tok-dialogue";
        mark.textContent=value;parts.append(mark);end=match.index+value.length;
    }
    parts.append(text.slice(end));target.replaceChildren(parts);
}

export function colorEditor(entry){
    const shell=document.createElement("div"),backdrop=document.createElement("div");
    shell.className="syntax-shell";backdrop.className="syntax-backdrop";
    backdrop.setAttribute("aria-hidden","true");
    entry.before(shell);shell.append(backdrop,entry);
    function sync(){
        paintPrompt(backdrop,entry.value+"\n");
        backdrop.style.width=entry.clientWidth+"px";
        backdrop.scrollTop=entry.scrollTop;backdrop.scrollLeft=entry.scrollLeft;
    }
    entry.addEventListener("input",sync);
    entry.addEventListener("scroll",()=>{backdrop.scrollTop=entry.scrollTop;backdrop.scrollLeft=entry.scrollLeft;});
    const observer=new ResizeObserver(sync);observer.observe(entry);sync();
    return ()=>observer.disconnect();
}

export const deskTheme=`
.desk{background:#171a20;color:#e4e8f1;color-scheme:dark}
.desk header{padding-bottom:.55em;border-bottom:1px solid #343a46}
.desk :is(button,select,input,textarea){background:#252b36;color:#e4e8f1;border-color:#3b4555}
.desk button:hover,.desk button:focus-visible,.desk summary:focus-visible{background:#323c50;border-color:#829bd0}
.desk :is(.desk-assets,.desk-writing,.shot-media){background:#1c2028;border:1px solid #343c4b;border-radius:.55em;padding:.7em}
.desk summary{color:#b7c9e8}.desk .track .picked{border-top-color:#53bdb1}.desk .track .current{outline-color:#9ab8fa}
.desk .asset-cards{grid-template-columns:repeat(auto-fill,minmax(min(8.7em,100%),1fr));gap:.5em}
.desk .asset-card{display:flex;flex-direction:column;gap:.28em;background:#12151b;border-color:#6d5527;border-radius:.5em;padding:.42em;overflow:hidden}
.desk .asset-card.audio-card{border-color:#54436e}.desk .asset-card.empty-card{border:1px dashed #475064;background:#181c24;justify-content:center;align-items:center}
.desk .asset-card>strong{color:#eac588}.desk .audio-card>strong{color:#c4ade7}
.desk .asset-card img{background:#0c0f14;border-radius:.25em;cursor:zoom-in;height:6.6em}
.desk .asset-card .filename{font-size:.74em;color:#b2bac8;white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.desk .card-buttons{margin-top:auto}.desk .card-buttons button{background:#292f3b;border-color:#394254}
.desk .card-buttons button:last-child:nth-child(3){color:#efadac}
.desk .asset-card.hot{border-color:#9ab8fa;background:#24314a}.desk .asset-card.moving{opacity:.5}
.desk .lightbox{--stage-height:calc(90dvh - 78px);box-sizing:border-box;width:clamp(min(310px,94vw),calc(var(--stage-height) * var(--ratio,1.45) + 22px),min(1200px,94vw));max-width:94vw;max-height:92dvh;overflow:hidden;padding:0;background:#12161d;color:#edf2fa;border:1px solid #404957;border-radius:14px;box-shadow:0 18px 72px #0008;font:14px/1.4 system-ui,sans-serif}
.desk .lightbox header{display:flex;flex-wrap:nowrap;align-items:center;gap:12px;height:48px;padding:0 12px 0 16px;background:#202630;border-bottom:1px solid #343b48}
.desk .lightbox header strong{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk .lightbox header small{color:#b0bccd;white-space:nowrap;font-variant-numeric:tabular-nums}
.desk .lightbox header button{flex:none;width:30px;height:30px;line-height:1;font-size:20px;padding:0;border-radius:50%;background:#2e3542}
.desk .lightbox .preview-stage{padding:10px;display:grid;place-items:center;background:#101318}
.desk .lightbox img{display:block;width:100%;height:auto;max-height:var(--stage-height);object-fit:contain}
.desk .lightbox::backdrop{background:#080c13aa}
.desk dialog::backdrop{background:rgba(5,8,14,.78)}.desk .library button:hover{border-color:#9ab8fa}
.desk .syntax-shell{position:relative;flex:1;min-width:0;border:1px solid #48556c;border-radius:.45em;background:#11151c;overflow:hidden}
.desk .syntax-shell:focus-within{border-color:#86aafa}
.desk .syntax-shell textarea,.desk .syntax-backdrop{box-sizing:border-box;display:block;margin:0;border:0;border-radius:0;padding:.75em;font:normal 1em/1.55 Consolas,monospace;letter-spacing:normal;white-space:pre-wrap;overflow-wrap:break-word;word-break:normal;tab-size:4}
.desk .syntax-shell textarea{position:relative;background:transparent;color:transparent;caret-color:#edf2fa;outline:none;width:100%}
.desk .syntax-shell textarea::selection{background:#5984cd66;color:transparent}
.desk .syntax-backdrop{pointer-events:none;position:absolute;inset:0;overflow:hidden;color:#e1e8f4}
.desk .tok-picture,.desk .desk-writing button[data-kind="picture"]{color:#83ceff}
.desk .tok-audio,.desk .desk-writing button[data-kind="audio"]{color:#ffc47e}
.desk .tok-subject{color:#92dfa6}.desk .tok-dialogue{color:#f4a6cc}.desk .tok-heading{color:#99b5ff}.desk .tok-video{color:#c59bf0}
@media(forced-colors:active){.desk .syntax-shell textarea{color:CanvasText}.desk .syntax-backdrop{visibility:hidden}}

.desk .loader{container-type:inline-size;padding:.6em;background:#262a31;border:1px solid #353b45;border-radius:.55em;outline:none;color:#d9dde5}
.desk .loader:focus-visible{outline:2px solid #829bc4}.desk .loader-bar{margin:0 0 .8em;gap:.6em}
.desk .loader-bar span{flex:1;font-size:.76em;color:#a2a7b2}.desk .loader-bar button{background:#373d4b}
.desk .loader-columns{display:grid;grid-template-columns:minmax(0,1.08fr) minmax(0,1fr);gap:.65em;align-items:start}
.desk .loader-group{min-width:0}.desk .loader-group>nav{gap:.4em;margin:0 0 .4em;font-size:.78em;color:#adb4c1}
.desk .loader-group>nav select{max-width:100%;margin-left:auto;font-size:.96em;padding:.15em}
.desk .picture-slots{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.35em}
.desk .loader .asset-card{position:relative;display:flex;padding:0;gap:0;border-radius:.35em;background:#171b21;min-width:0}
.desk .picture-slots .asset-card{aspect-ratio:1;justify-content:flex-end}
.desk .picture-slots a{position:absolute;inset:0 0 1.38em}
.desk .picture-slots a img{width:100%;height:100%;object-fit:contain;background:#12151b}
.desk .slot-dims{position:absolute;right:.22em;top:.22em;background:#101217e8;color:#f1f2f4;font:600 .65em/1.35 system-ui;padding:0 .24em;border-radius:.25em;pointer-events:none}
.desk .slot-foot{display:flex;align-items:center;gap:.25em;padding:.12em .28em;color:#dcb479;background:#191c23;min-width:0}
.desk .slot-foot strong{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font:500 .77em/1.35 Consolas,monospace}
.desk .asset-card:not(.empty-card) .slot-foot strong:before{content:"";display:inline-block;width:.56em;height:.56em;background:#a5c491;border-radius:50%;margin-right:.25em}
.desk .slot-foot button{margin-left:auto;padding:0 .18em;line-height:1;border:0;background:none;color:#b8c0cd}
.desk .loader .empty-card{justify-content:center;align-items:center;border:1px dashed #464b55;background:#22262e;cursor:pointer}
.desk .empty-card .slot-foot{background:none}.desk .empty-card strong{color:#959ba6;font-weight:400}
.desk .audio-slots{display:flex;flex-direction:column;gap:.4em}
.desk .audio-slots .audio-card:not(.empty-card){display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;padding:.3em;gap:.25em}
.desk .audio-card .slot-foot{grid-column:1/-1;grid-row:1;background:none;min-width:0}
.desk .audio-card .slot-foot span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.74em;color:#c1c5ce}
.desk .audio-card audio{display:none}.desk .audio-card input{width:100%;padding:0;accent-color:#aa91c6}.desk .audio-card small{font:.76em Consolas,monospace;color:#d6bd8b}
.desk .audio-card .voice-play{border-radius:50%;padding:.24em .38em;font-size:.78em}.desk .audio-slots .empty-card{min-height:2.75em}
.desk .loader-order{margin-top:.7em;background:#2c323f;color:#c8d4ee;border:1px solid #414b60;border-radius:.4em;padding:.4em .6em;font:.8em/1.5 Consolas,monospace}
.desk .loader-order small{color:#a4b0c6}.desk .loader .hot{outline:2px solid #93a9d8}
.desk .loader-window{width:min(1120px,94vw);max-height:88vh;padding:.6em;background:#22272f}
.desk .slot-menu{width:max-content;max-width:85vw;padding:.65em;background:#202530;border:1px solid #465064;border-radius:.5em}
.desk .slot-menu strong,.desk .slot-menu button{display:block;margin:.25em 0;width:100%;text-align:left}
@container(max-width:620px){.loader .loader-columns{grid-template-columns:1fr}}

.desk .loader .insert-slot{min-height:2.5em;margin-top:.45em}
.desk .picture-slots [data-order],.desk .picture-slots [data-order] img{cursor:grab;user-select:none}
.desk .picture-slots .moving{cursor:grabbing}

.desk .asset-picker{box-sizing:border-box;width:min(992px,94vw);height:min(750px,87vh);max-height:90vh;padding:0;overflow:hidden;border:1px solid #495467;border-radius:14px;background:#20252e;color:#e9edf5;font:14px/1.45 system-ui,sans-serif;box-shadow:0 18px 64px #0006}
.desk .asset-picker[open]{display:flex;flex-direction:column}.desk .asset-picker::backdrop{background:#0a0e1880}
.desk .asset-picker header,.desk .asset-picker nav,.desk .asset-picker footer{margin:0;padding:12px 18px;display:flex;align-items:center;gap:10px}
.desk .asset-picker h2{font-size:19px}.desk .asset-picker header button{padding:2px 10px;font-size:20px}
.desk .asset-picker nav{flex-wrap:nowrap}.desk .asset-picker nav input{flex:1;min-width:0;padding:8px 10px}
.desk .asset-picker .library{flex:1;min-height:0;max-height:none;padding:3px 18px 14px;align-content:start;grid-auto-rows:max-content;grid-template-columns:repeat(auto-fill,minmax(min(168px,100%),1fr));gap:8px}
.desk .asset-picker .library p{grid-column:1/-1;color:#b5bfd0}
.desk .asset-picker .library button{min-width:0;text-align:left;overflow:hidden;background:#171c24}
.desk .asset-picker .library button[aria-pressed=true]{border-color:#92b4fc;box-shadow:inset 0 0 0 1px #92b4fc}
.desk .asset-picker .library img{height:clamp(108px,15vh,152px);background:#101318;border-radius:4px}.desk .asset-picker .library span{display:block;margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk .asset-picker footer{border-top:1px solid #374150}.desk .asset-picker footer span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#b9c4d6}
.desk .asset-picker footer button{background:#395883;padding:7px 14px}.desk .asset-picker button:disabled{opacity:.5}
.desk .asset-picker audio:not([hidden]){width:calc(100% - 36px);margin:0 18px 8px;height:32px}
.desk .card-actions{position:fixed;inset:auto;margin:0;width:min(200px,85vw);padding:6px;border:1px solid #465065;border-radius:9px;background:#242a35;color:#e1e7f0;box-shadow:0 6px 22px #0005;font:14px/1.4 system-ui,sans-serif}
.desk .card-actions strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:5px 8px;font-size:12px;color:#b0bdcf}
.desk .card-actions button{display:block;width:100%;border:0;text-align:left;padding:7px 8px;background:transparent}.desk .card-actions button:hover{background:#343f51}.desk .card-actions button:last-child{color:#eca6a5}

.desk .shot-recipe{padding:.45em .65em;margin-bottom:.55em;background:#222934;border-radius:6px}
.desk .shot-recipe label{flex:0 1 auto}.desk .shot-recipe input{max-width:7em}
.desk .shot-span{color:#b4cadf;font-variant-numeric:tabular-nums}
.desk .prompt-issues>div{display:flex;align-items:center;gap:.4em;flex-wrap:wrap;padding:.45em;color:#ffcd92}

.desk .director-review{box-sizing:border-box;width:min(1040px,94vw);max-height:88vh;overflow:auto;padding:16px;border:1px solid #485467;border-radius:12px;background:#1b2028;color:#edf2fa;font:14px/1.5 system-ui,sans-serif}
.desk .director-review header{justify-content:space-between}.desk .director-review video{display:block;width:100%;max-height:55vh;background:#101318}
.desk .compare-cols{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.desk .compare-cols pre{white-space:pre-wrap;overflow-wrap:anywhere}
.desk .director-review nav input{width:min(320px,55%)}.desk .join-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:4px 0}
.desk .join-warning{color:#f3cb90}.desk .review-panel{margin-bottom:8px}
.desk .track .timeline-join{align-self:center;padding:.3em .16em;color:#bfd1e6;border-top-width:1px}

.desk .story-head{border:0;margin:0;padding:.22em 0 .55em;gap:.55em;position:relative}
.desk .story-head h2{font-size:1.35em;letter-spacing:.02em;margin-right:auto}
.desk .story-commands{position:relative;margin:0}
.desk .story-commands>summary,.desk .story-head>button{list-style:none;border:1px solid #414d5a;border-radius:.45em;background:#252d38;padding:.28em .68em;color:#ced8e6;font-size:.87em;cursor:pointer}
.desk .story-commands[open]>div{position:absolute;z-index:5;right:0;min-width:9em;background:#212833;border:1px solid #465263;border-radius:.5em;padding:.3em;box-shadow:0 5px 18px #0005}
.desk .story-commands button{display:block;width:100%;border:0;text-align:left;background:transparent;padding:.42em .6em}
.desk .shared-panel{margin:.1em 0 .7em;padding:.25em .55em;border-block:1px solid #333e48}
.desk .story-board{padding:.55em .65em;background:#1c232c;border:1px solid #35404e;border-radius:.65em}
.desk .board-tools{margin:0 0 .55em;gap:.4em;align-items:center}.desk .board-tools h3{margin:0 .5em 0 0}
.desk .board-tools>strong{color:#a7b6c7;font-size:.82em;margin-right:auto}
.desk .board-tools>button{font-size:.8em;padding:.25em .55em;border-color:transparent;background:#29323e}
.desk .board-tools>button[aria-expanded=true],.desk .batch-picker .batch-done{background:#26534b;border-color:#559786;color:#e3fff6}
.desk .board-tools>button:hover,.desk .batch-picker button:hover{border-color:#89c3bd;background:#344650}
.desk .batch-picker,.desk .story-board>.planview{margin:0 0 .65em;padding:.65em;background:#151c24;border:1px solid #364450;border-radius:.55em}
.desk .batch-picker[hidden],.desk .planview[hidden]{display:none}
.desk .batch-picker nav{gap:.45em;margin:0 0 .55em}
.desk .batch-picker nav button{padding:.24em .65em;font-size:.85em}
.desk .batch-picker nav small{color:#a5b6c5}
.desk .batch-picker .batch-done{margin-left:auto}
.desk .batch-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(11em,1fr));gap:.45em;max-height:15em;overflow:auto;overscroll-behavior:contain;padding:2px}
.desk .batch-grid button{display:flex;align-items:center;text-align:left;gap:.65em;min-width:0;border:1px solid #3a4655;border-radius:.48em;padding:.52em .65em;background:#242d39;user-select:none}
.desk .batch-grid button[aria-pressed=true]{background:#1d403d;border-color:#55af9f}
.desk .batch-grid button[aria-pressed=true]:hover{background:#26524d;border-color:#8ce2d1}
.desk .batch-grid button:focus-visible{outline:2px solid #aad4ff}
.desk .batch-grid button>div{min-width:0;flex:1}
.desk .batch-grid button :is(strong,div>span){display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:.88em}
.desk .batch-grid button div>span{color:#bcccd7;font-size:.82em}
.desk .batch-grid button small{margin-left:.55em;color:#b7d4ff;font-weight:normal}
.desk .batch-mark{display:grid;place-content:center;flex:none;width:1.18em;height:1.18em;border:1px solid #8394a6;border-radius:.28em}
.desk [aria-pressed=true]>.batch-mark{background:#84dfc8;border-color:#84dfc8;color:#0d3029}
.desk [aria-pressed=true]>.batch-mark:before{content:"✓";font-weight:800}
.desk .track .current{outline:2px solid #7dd7c0}.desk .track button:not(.timeline-join){border-radius:.45em;overflow:hidden;font-size:.85em}
.desk .desk-tools small{color:#a8d9cb;background:#213831;border-radius:.35em;padding:.18em .45em;font:600 .85em/1.4 Consolas,monospace}
.desk .desk-tools{justify-content:flex-start}.desk .desk-tools label{margin-left:auto}.desk .desk-tools>button{font-size:.82em}
.desk .shot-recipe{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:.65em 1.2em;align-items:center;background:#202832;border:1px solid #394652;border-radius:.65em;padding:.7em .85em}
.desk .recipe-top{display:flex;align-items:center;gap:.7em;flex-wrap:wrap}
.desk .recipe-top strong{font-size:.85em;color:#bac8d3;font-weight:500}
.desk .format-tabs{display:inline-flex;padding:.17em;background:#141b22;border-radius:.5em;gap:.15em}
.desk .format-tabs button{border:0;background:transparent;color:#becad7;border-radius:.37em;padding:.42em .75em}
.desk .format-tabs button[aria-pressed=true]{color:#ddfff4;background:#32564b}
.desk .recipe-length{display:flex;align-items:center;gap:.32em;flex-wrap:wrap}
.desk .recipe-length label{display:flex;align-items:center;gap:.4em;margin:0;min-width:0}
.desk .recipe-length label span{margin:0}.desk .recipe-length input{width:4.3em}
.desk .recipe-length>button{font-size:.81em;padding:.3em .43em}.desk .shot-span{font-size:.86em;margin-left:.28em}
.desk .source-fields{grid-column:1/-1;border-top:1px solid #36424d;padding-top:.45em;justify-content:flex-start}
.desk .source-fields strong{color:#e9c387;font-size:.85em}.desk .source-fields label{flex:none;max-width:100%}
@container(max-width:1050px){.desk .shot-recipe{grid-template-columns:1fr}.desk .recipe-length{border-top:1px solid #36424d;padding-top:.45em}}

.desk .desk-tools{flex-wrap:wrap;gap:.45em .65em}
.desk .desk-tools .shot-name{display:flex;margin:0;gap:.4em}
.desk .shot-name input{width:clamp(7em,15cqw,16em);font-weight:600}
.desk .shot-actions{display:flex;gap:.25em;margin:0}
.desk .shot-actions button{padding:.28em .6em;font-size:.85em}
.desk .shot-actions .remove-shot{color:#efb5ac}
.desk .shot-actions .remove-shot:disabled{opacity:.42;cursor:default}
.desk .shot-actions button:nth-child(3){margin-left:.45em}
.desk .recipe-length .shot-seed{margin-left:.45em}
.desk .recipe-length .shot-seed input{width:7em}

.desk .next-shot-dialog{box-sizing:border-box;width:min(660px,94vw);max-height:85vh;overflow:auto;background:#1d242e;color:#e5ebf3;border:1px solid #455565;border-radius:14px;padding:16px;font:14px/1.5 system-ui,sans-serif}
.desk .next-shot-dialog>header{justify-content:space-between}.desk .next-shot-dialog>header span,.desk .next-shot-dialog>footer span{color:#afbecb}
.desk .next-shot-dialog>nav{display:flex;flex-wrap:wrap;gap:5px;margin:12px 0}.desk .next-shot-dialog>nav button[aria-pressed=true]{color:#e0fff4;background:#32564b;border-color:#5e9b85}
.desk .next-shot-dialog>section{display:flex;gap:10px;flex-wrap:wrap;align-items:end;background:#171e26;border-radius:9px;padding:12px}
.desk .next-shot-dialog>section>label{min-width:140px}.desk .next-shot-dialog>section p,.desk .next-inherit{flex-basis:100%}
.desk .next-shot-dialog .next-inherit,.desk .next-shot-dialog fieldset label{display:flex;gap:6px;align-items:center}
.desk .next-shot-dialog input[type=checkbox]{width:auto}.desk .next-shot-dialog fieldset{flex-basis:100%;border:1px solid #394652;border-radius:6px}
.desk .next-image{max-width:48%;min-width:100px;display:grid;justify-items:center;gap:4px}.desk .next-image img{width:115px;height:66px;object-fit:contain}
.desk .next-image span{max-width:155px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk .next-shot-dialog footer{display:flex;align-items:center;gap:8px;margin-top:12px}.desk .next-shot-dialog footer span{flex:1}.desk .next-shot-dialog footer button:last-child{background:#32564b}

.desk .quick-actions,.desk .quick-dialog footer{display:flex;gap:.45em;flex-wrap:wrap}.desk .quick-actions button,.desk .quick-dialog footer button:last-child{background:#2c5048;border-color:#477c6b}
.desk .quick-summary{margin:.3em 0 .55em;color:#afc5bf;font-size:.85em;overflow-wrap:anywhere}
.desk .export-picker{position:relative;display:flex}
.desk .export-picker>button[aria-expanded=true]{border-color:#86d5be;background:#316358}
.desk .export-menu:not([hidden]){display:grid;position:absolute;top:calc(100% + 5px);left:0;z-index:20;width:max-content;gap:3px;padding:5px;background:#1c2530;border:1px solid #475765;border-radius:8px;box-shadow:0 6px 18px #0007}
.desk .export-menu button{background:transparent;border:1px solid transparent;text-align:left;padding:.55em .85em;color:#e3ebf3}
.desk .export-menu button:last-child{border-top-color:#425464;border-radius:0 0 4px 4px}
.desk .film-library nav button[hidden]{display:none}
.desk .export-menu button:is(:hover,:focus-visible){background:#2c5048;border-color:#599b87}
.desk .quick-dialog{box-sizing:border-box;width:min(660px,92vw);max-height:82vh;padding:16px;background:#20262f;color:#e1e8f0;border:1px solid #455564;border-radius:12px;font:14px/1.5 system-ui,sans-serif}
.desk .quick-dialog section{max-height:52vh;overflow:auto}.desk .quick-row{display:grid;grid-template-columns:1fr auto;gap:.2em .7em;padding:.5em .25em;border-bottom:1px solid #37424d}.desk .quick-row small{grid-column:1/-1;color:#b0bdd0}
.desk .quick-row[data-op="生成"] span{color:#9edac0}.desk .quick-dialog footer{justify-content:end;margin-top:12px}.desk .quick-dialog button:disabled{opacity:.45}
.desk .quick-task:not([hidden]){display:flex;align-items:center;gap:.55em;padding:.4em .6em;margin:.4em 0;background:#24352f;border-radius:5px;color:#c0e3d4;font-size:.86em}
.desk .quick-task progress{width:min(10em,28%);accent-color:#76c8ae}

.desk .film-library .film-body{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr);gap:12px}
.desk .film-library .film-list{max-height:58vh;overflow:auto;display:grid;align-content:start;gap:5px}
.desk .film-list button{text-align:left;overflow-wrap:anywhere}.desk .film-list small{display:block;color:#adbdcc}
.desk .film-list button[aria-pressed=true]{background:#31564b;border-color:#70ad98}
.desk .film-library select{width:auto}.desk .film-library video{margin-top:6px}
@media(max-width:650px){.desk .film-library .film-body{grid-template-columns:1fr}.desk .film-library .film-list{max-height:23vh}}
`;
