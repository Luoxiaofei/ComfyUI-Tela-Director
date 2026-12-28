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

export function showToast(root, text, tone = "info") {
    const host = root?.closest?.("article") || root;
    if (!host) return;
    host.querySelectorAll(".director-toast").forEach(n => n.remove());
    const toast = document.createElement("div");
    toast.className = "director-toast is-" + tone;
    toast.setAttribute("role", "status");
    toast.textContent = text;
    host.append(toast);
    requestAnimationFrame(() => toast.classList.add("is-open"));
    const timer = setTimeout(() => {
        toast.classList.remove("is-open");
        setTimeout(() => toast.remove(), 240);
    }, 2800);
    toast.onclick = () => {
        clearTimeout(timer);
        toast.remove();
    };
}

export const deskTheme=`
.desk{
  --bg-app:#111419;
  --bg-panel:#171c24;
  --bg-elevated:#1f2632;
  --bg-hover:#293242;
  --bg-inset:#0d1016;
  --border-subtle:#262e3b;
  --border-default:#343f52;
  --border-strong:#46556d;
  --accent:#2dd4bf;
  --accent-bg:#1c4e46;
  --accent-border:#3d8f7e;
  --text-primary:#eef2f8;
  --text-secondary:#9aa7ba;
  --text-muted:#6c7b90;
  --warn:#fbbf24;
  --danger:#f87171;
  background:var(--bg-app);
  color:var(--text-primary);
  color-scheme:dark;
  font-size:clamp(12.5px,0.92cqw,14.5px);
  font-family:"Inter","Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  line-height:1.45;
  padding:12px 14px 18px;
}

.desk,.desk .track,.desk .library,.desk .film-list,.desk .batch-grid,.desk .ff-cards,.desk .director-review,.desk .planview,.desk .quick-dialog section{
  scrollbar-width:thin;
  scrollbar-color:#364152 transparent;
}
.desk :is(.track,.library,.film-list,.batch-grid,.ff-cards,.director-review,.planview,.quick-dialog section)::-webkit-scrollbar,
.desk::-webkit-scrollbar{width:7px;height:7px}
.desk :is(.track,.library,.film-list,.batch-grid,.ff-cards,.director-review,.planview,.quick-dialog section)::-webkit-scrollbar-thumb,
.desk::-webkit-scrollbar-thumb{background:#364152;border-radius:999px}
.desk :is(.track,.library,.film-list,.batch-grid,.ff-cards,.director-review,.planview,.quick-dialog section)::-webkit-scrollbar-thumb:hover,
.desk::-webkit-scrollbar-thumb:hover{background:#4b5b73}
.desk :is(.track,.library,.film-list,.batch-grid,.ff-cards,.director-review,.planview,.quick-dialog section)::-webkit-scrollbar-track,
.desk::-webkit-scrollbar-track{background:transparent}

.desk :is(button,select,input,textarea){
  background:var(--bg-elevated);
  color:var(--text-primary);
  border:1px solid var(--border-default);
  border-radius:7px;
  padding:.34em .62em;
  transition:background .15s ease,border-color .15s ease,color .15s ease,box-shadow .15s ease,transform .1s ease;
}
.desk button:hover:not(:disabled){background:var(--bg-hover);border-color:var(--border-strong)}
.desk button:active:not(:disabled){transform:translateY(0.5px)}
.desk button:disabled{opacity:.45;cursor:not-allowed}
.desk :is(button,select,input,textarea,summary):focus-visible{
  outline:2px solid var(--accent);
  outline-offset:1px;
  border-color:var(--accent);
}
.desk input[type="checkbox"]{width:16px;height:16px;margin:0;padding:0;flex:0 0 auto;accent-color:var(--accent);cursor:pointer}
.desk input[type="range"]{padding:0;border:0;background:transparent;accent-color:var(--accent);cursor:pointer}

.desk header{padding-bottom:.55em;border-bottom:1px solid var(--border-subtle)}
.desk summary{color:#b7c9e8;font-weight:500;cursor:pointer;user-select:none}
.desk summary:hover{color:var(--text-primary)}
.desk :is(.desk-assets,.desk-writing,.shot-media){
  background:var(--bg-panel);
  border:1px solid var(--border-subtle);
  border-radius:10px;
  padding:.75em;
}
.desk .status{
  margin:.35em 0;
  color:var(--warn);
  font-size:.9em;
  white-space:pre-wrap;
}
.desk .status:empty{display:none;margin:0}

/* Story header & shared settings */
.desk .story-head{
  border:0;
  margin:0 0 .35em;
  padding:.2em 0 .55em;
  gap:.55em;
  position:relative;
  border-bottom:1px solid var(--border-subtle);
  flex-wrap:nowrap;
}
.desk .story-head h2{
  font-size:1.25em;
  font-weight:700;
  letter-spacing:.01em;
  margin:0;
  white-space:nowrap;
  overflow:hidden;
  text-overflow:ellipsis;
}
.desk .story-stats{
  font-size:.78em;
  color:var(--text-secondary);
  background:var(--bg-elevated);
  border:1px solid var(--border-subtle);
  border-radius:999px;
  padding:.18em .65em;
  white-space:nowrap;
  margin-right:auto;
  font-variant-numeric:tabular-nums;
}
.desk .story-commands{position:relative;margin:0;flex:none}
.desk .story-commands>summary,.desk .story-head>button{
  list-style:none;
  border:1px solid var(--border-default);
  border-radius:7px;
  background:var(--bg-elevated);
  padding:.32em .72em;
  color:#d2dce9;
  font-size:.86em;
  cursor:pointer;
  white-space:nowrap;
}
.desk .story-commands>summary::-webkit-details-marker{display:none}
.desk .story-commands>summary:hover,.desk .story-head>button:hover{
  background:var(--bg-hover);
  border-color:var(--border-strong);
}
.desk .story-commands[open]>div{
  position:absolute;
  z-index:30;
  right:0;
  top:calc(100% + 4px);
  min-width:11.5em;
  background:var(--bg-panel);
  border:1px solid var(--border-strong);
  border-radius:9px;
  padding:4px;
  box-shadow:0 12px 28px rgba(0,0,0,.55);
}
.desk .story-commands button{
  display:block;
  width:100%;
  border:0;
  text-align:left;
  background:transparent;
  padding:.48em .7em;
  border-radius:6px;
}
.desk .story-commands button:hover{background:var(--bg-hover)}

.desk .shared-panel{
  margin:.3em 0 .75em;
  padding:.35em .75em .6em;
  background:var(--bg-panel);
  border:1px solid var(--border-subtle);
  border-radius:10px;
}
.desk .shared-panel>summary{padding:.25em 0;font-size:.94em;color:#cbd8ea}
.desk .story-meta-grid{
  display:grid;
  grid-template-columns:repeat(auto-fit,minmax(220px,1fr));
  gap:.65em;
  margin:.45em 0;
}
.desk .story-meta-grid label{margin:0}
.desk .refmod-panel{
  display:grid;
  gap:8px;
  margin-top:10px;
  padding:10px 12px;
  background:var(--bg-inset);
  border:1px solid var(--border-subtle);
  border-radius:8px;
}
.desk .refmod-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.desk .refmod-head strong{font-size:.9em;color:#dce5f2}
.desk .refmod-list{display:grid;gap:6px}
.desk .refmod-row{
  display:flex;
  align-items:center;
  gap:8px;
  flex-wrap:wrap;
  padding:6px 8px;
  border-radius:7px;
  background:var(--bg-panel);
  border:1px solid var(--border-subtle);
}
.desk .refmod-row .refmod-name{
  font-family:Consolas,monospace;
  font-size:.86em;
  color:#9de9dc;
  margin-right:auto;
  overflow-wrap:anywhere;
}
.desk .refmod-row small{color:var(--text-secondary);font-size:.8em}
.desk .refmod-row input[type="number"]{width:64px;padding:.24em .4em;font-variant-numeric:tabular-nums}
.desk .refmod-empty{color:var(--text-muted);font-size:.83em}
.desk .refmod-picker{width:min(520px,92vw)}
.desk .refmod-picker-list{display:grid;gap:6px;margin-top:10px;max-height:48vh;overflow:auto}
.desk .refmod-picker-list button{
  display:flex;
  align-items:center;
  justify-content:space-between;
  width:100%;
  text-align:left;
  padding:10px 12px;
  font-family:Consolas,monospace;
  background:var(--bg-elevated);
  border:1px solid var(--border-default);
}
.desk .refmod-picker-list button:hover{
  background:var(--accent-bg);
  border-color:var(--accent-border);
  color:#e8fff9;
}

/* Storyboard timeline */
.desk .story-board{
  padding:.7em .8em;
  background:var(--bg-panel);
  border:1px solid var(--border-subtle);
  border-radius:11px;
  margin-bottom:.7em;
}
.desk .board-tools{margin:0 0 .55em;gap:.45em;align-items:center}
.desk .board-tools h3{margin:0 .35em 0 0;font-size:.98em;font-weight:650;color:var(--text-primary)}
.desk .board-tools>strong{
  color:var(--text-secondary);
  font-size:.8em;
  background:var(--bg-inset);
  border:1px solid var(--border-subtle);
  border-radius:999px;
  padding:.15em .6em;
  margin-right:auto;
  font-variant-numeric:tabular-nums;
}
.desk .board-tools>button{
  font-size:.82em;
  padding:.3em .68em;
  border-color:var(--border-default);
  background:var(--bg-elevated);
}
.desk .board-tools>button[aria-expanded=true],.desk .batch-picker .batch-done{
  background:var(--accent-bg);
  border-color:var(--accent-border);
  color:#e3fff6;
}
.desk .board-tools>button:hover,.desk .batch-picker button:hover{
  border-color:#5bb8aa;
  background:var(--bg-hover);
}

.desk .quick-actions{display:flex;gap:.45em;flex-wrap:wrap;margin:0 0 .35em}
.desk .quick-actions>button:first-child{
  background:var(--accent-bg);
  border-color:var(--accent-border);
  color:#ebfff9;
  font-weight:600;
}
.desk .quick-actions>button:first-child:hover{background:#236156;border-color:#54b8a4}
.desk .quick-actions>button:nth-child(2){
  background:#1c3133;
  border-color:#356962;
  color:#c8f3ea;
}
.desk .quick-actions>button:nth-child(2):hover{background:#244340;border-color:#4ba192}
.desk .export-picker>button{
  background:var(--bg-elevated);
  border-color:var(--border-default);
  color:var(--text-primary);
}
.desk .quick-summary{margin:.25em 0 .5em;color:var(--text-secondary);font-size:.82em;overflow-wrap:anywhere}
.desk .quick-task:not([hidden]){
  display:flex;
  align-items:center;
  gap:.65em;
  padding:.48em .75em;
  margin:.4em 0 .55em;
  background:linear-gradient(90deg,rgba(45,212,191,.14),rgba(28,78,70,.35));
  border:1px solid rgba(45,212,191,.35);
  border-radius:8px;
  color:#d2fbf2;
  font-size:.85em;
}
.desk .quick-task progress{width:min(12em,32%);height:6px;accent-color:var(--accent)}

.desk .track{
  position:relative;
  display:flex;
  overflow-x:auto;
  gap:4px;
  padding:4px 2px 8px;
  align-items:stretch;
}
.desk .track button:not(.timeline-join){
  position:relative;
  display:flex;
  flex-direction:column;
  justify-content:flex-start;
  gap:4px;
  border-radius:9px;
  overflow:hidden;
  padding:0;
  background:var(--bg-inset);
  border:1px solid var(--border-subtle);
  border-top:3px solid var(--border-strong);
  font-size:.84em;
  transition:border-color .15s ease,transform .12s ease,box-shadow .15s ease;
}
.desk .track button:not(.timeline-join):hover{
  border-color:var(--border-strong);
  transform:translateY(-1px);
  background:#141a24;
}
.desk .track .picked{
  border-top-color:var(--accent);
  border-color:rgba(45,212,191,.45);
}
.desk .track .current{
  outline:2px solid var(--accent);
  outline-offset:0;
  box-shadow:0 0 0 3px rgba(45,212,191,.16),0 6px 18px rgba(0,0,0,.35);
}
.desk .shot-thumb-wrap{
  position:relative;
  width:100%;
  height:5.3em;
  background:#0a0d12;
  overflow:hidden;
}
.desk .shot-thumb{
  display:block;
  width:100%;
  height:100%;
  object-fit:contain;
  background:#0a0d12;
  margin:0;
  pointer-events:none;
}
.desk .shot-thumb-wrap>.shot-thumb:is(span){
  display:grid;
  place-items:center;
  color:var(--text-muted);
  font-size:.82em;
}
.desk .shot-mode-badge,.desk .shot-ver-badge{
  position:absolute;
  top:4px;
  font:600 10px/1.25 system-ui,sans-serif;
  padding:2px 5px;
  border-radius:4px;
  pointer-events:none;
  letter-spacing:.02em;
  backdrop-filter:blur(4px);
}
.desk .shot-mode-badge{left:4px;background:rgba(13,16,22,.82);color:#cbd5e1;border:1px solid rgba(255,255,255,.12)}
.desk .shot-ver-badge{right:4px;background:rgba(13,16,22,.82);color:var(--text-muted);border:1px solid rgba(255,255,255,.1)}
.desk .shot-ver-badge.is-done{background:rgba(20,83,68,.9);color:#9ff7e5;border-color:rgba(45,212,191,.5)}
.desk .shot-card-meta{
  display:grid;
  gap:1px;
  padding:5px 7px 6px;
  text-align:left;
  width:100%;
}
.desk .shot-card-title{
  font-size:.92em;
  font-weight:600;
  color:var(--text-primary);
  white-space:nowrap;
  overflow:hidden;
  text-overflow:ellipsis;
}
.desk .shot-card-time{
  font:500 .78em/1.2 Consolas,monospace;
  color:var(--text-muted);
  font-variant-numeric:tabular-nums;
}
.desk .track .timeline-join{
  align-self:center;
  flex:none;
  width:22px;
  height:36px;
  padding:0;
  border-radius:6px;
  background:var(--bg-elevated);
  border:1px solid var(--border-subtle);
  color:#9fb6d1;
  font-size:13px;
  display:grid;
  place-items:center;
}
.desk .track .timeline-join:hover{border-color:var(--accent);color:var(--accent);background:var(--bg-hover)}

.desk .batch-picker,.desk .story-board>.planview{
  margin:0 0 .65em;
  padding:.65em .75em;
  background:var(--bg-inset);
  border:1px solid var(--border-default);
  border-radius:9px;
}
.desk .batch-picker[hidden],.desk .planview[hidden]{display:none}
.desk .batch-picker nav{gap:.45em;margin:0 0 .55em}
.desk .batch-picker nav button{padding:.26em .68em;font-size:.84em}
.desk .batch-picker nav small{color:var(--text-secondary)}
.desk .batch-picker .batch-done{margin-left:auto}
.desk .batch-grid{
  display:grid;
  grid-template-columns:repeat(auto-fill,minmax(12em,1fr));
  gap:.45em;
  max-height:15em;
  overflow:auto;
  overscroll-behavior:contain;
  padding:2px;
}
.desk .batch-grid button{
  display:flex;
  align-items:center;
  text-align:left;
  gap:.65em;
  min-width:0;
  border:1px solid var(--border-default);
  border-radius:8px;
  padding:.52em .65em;
  background:var(--bg-panel);
  user-select:none;
}
.desk .batch-grid button[aria-pressed=true]{background:rgba(28,78,70,.55);border-color:var(--accent-border)}
.desk .batch-grid button[aria-pressed=true]:hover{background:rgba(36,97,86,.7);border-color:var(--accent)}
.desk .batch-grid button>div{min-width:0;flex:1}
.desk .batch-grid button :is(strong,div>span){display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:.88em}
.desk .batch-grid button div>span{color:var(--text-secondary);font-size:.82em}
.desk .batch-grid button small{margin-left:.5em;color:#7dd3fc;font-weight:normal}
.desk .batch-mark{display:grid;place-content:center;flex:none;width:1.18em;height:1.18em;border:1px solid #6b7c93;border-radius:4px}
.desk [aria-pressed=true]>.batch-mark{background:var(--accent);border-color:var(--accent);color:#0b2622}
.desk [aria-pressed=true]>.batch-mark:before{content:"✓";font-weight:800}

/* Shot toolbar & recipe */
.desk .desk-tools{
  display:flex;
  align-items:center;
  flex-wrap:wrap;
  gap:.45em .7em;
  margin:.6em 0;
  padding:.45em .65em;
  background:var(--bg-panel);
  border:1px solid var(--border-subtle);
  border-radius:9px;
}
.desk .shot-id-pill,
.desk .desk-tools>small{
  color:#a9f5e6;
  background:rgba(28,78,70,.7);
  border:1px solid rgba(45,212,191,.35);
  border-radius:6px;
  padding:.2em .55em;
  font:700 .86em/1.35 Consolas,monospace;
}
.desk .desk-tools .shot-name{display:flex;align-items:center;margin:0;gap:.45em;flex:0 1 auto}
.desk .desk-tools .shot-name>span{color:var(--text-secondary);font-size:.82em;white-space:nowrap}
.desk .shot-name input{width:clamp(8em,18cqw,18em);font-weight:600;padding:.28em .55em}
.desk .shot-actions{display:flex;align-items:center;gap:.3em;margin:0;flex-wrap:wrap}
.desk .shot-actions button{padding:.28em .62em;font-size:.84em}
.desk .shot-actions .remove-shot{
  color:var(--danger);
  border-color:rgba(248,113,113,.3);
  background:rgba(127,29,29,.18);
  margin-left:.35em;
}
.desk .shot-actions .remove-shot:hover:not(:disabled){
  background:rgba(153,27,27,.38);
  border-color:rgba(248,113,113,.65);
}
.desk .width-slider{margin-left:auto;color:var(--text-secondary);font-size:.8em;display:flex;align-items:center;gap:.45em}
.desk .width-slider input{width:92px}

.desk .shot-recipe{
  display:grid;
  grid-template-columns:minmax(0,1fr) auto;
  gap:.6em 1em;
  align-items:center;
  background:var(--bg-panel);
  border:1px solid var(--border-subtle);
  border-radius:10px;
  padding:.65em .8em;
  margin-bottom:.6em;
}
.desk .recipe-top{display:flex;align-items:center;gap:.7em;flex-wrap:wrap}
.desk .recipe-top strong{font-size:.85em;color:var(--text-secondary);font-weight:500}
.desk .format-tabs{
  display:inline-flex;
  padding:3px;
  background:var(--bg-inset);
  border:1px solid var(--border-subtle);
  border-radius:8px;
  gap:2px;
}
.desk .format-tabs button{
  border:0;
  background:transparent;
  color:var(--text-secondary);
  border-radius:6px;
  padding:.35em .78em;
  font-size:.86em;
  font-weight:500;
}
.desk .format-tabs button:hover:not([aria-pressed=true]){color:var(--text-primary);background:var(--bg-elevated)}
.desk .format-tabs button[aria-pressed=true]{
  color:#e8fff9;
  background:var(--accent-bg);
  box-shadow:inset 0 0 0 1px var(--accent-border);
}
.desk .recipe-length{display:flex;align-items:center;gap:.35em;flex-wrap:wrap}
.desk .recipe-length label{display:flex;align-items:center;gap:.35em;margin:0;min-width:0}
.desk .recipe-length label span{margin:0;color:var(--text-secondary);font-size:.82em;white-space:nowrap}
.desk .recipe-length input{width:4.4em;padding:.28em .45em;font-variant-numeric:tabular-nums}
.desk .recipe-length>button{font-size:.82em;padding:.28em .5em}
.desk .shot-span{color:#9edbc9;font-size:.84em;margin:0 .2em;font-variant-numeric:tabular-nums;white-space:nowrap}
.desk .recipe-length .shot-seed{margin-left:.3em}
.desk .recipe-length .shot-seed input{width:6.6em}
.desk .seed-dice{
  padding:.26em .45em !important;
  font-size:.88em !important;
  line-height:1.1;
  background:var(--bg-elevated);
  border:1px solid var(--border-default);
  border-radius:6px;
}
.desk .source-fields{
  grid-column:1/-1;
  display:grid;
  grid-template-columns:repeat(auto-fit,minmax(160px,1fr));
  gap:.55em .75em;
  border-top:1px solid var(--border-subtle);
  padding-top:.55em;
  align-items:end;
}
.desk .source-fields strong{grid-column:1/-1;color:var(--warn);font-size:.84em}
.desk .source-fields label{flex:none;max-width:100%;margin:0}
@container(max-width:1020px){
  .desk .shot-recipe{grid-template-columns:1fr}
  .desk .recipe-length{border-top:1px solid var(--border-subtle);padding-top:.5em}
}

/* Main split workspace */
.desk-grid{gap:10px}
.desk .loader{
  container-type:inline-size;
  padding:.65em;
  background:var(--bg-inset);
  border:1px solid var(--border-subtle);
  border-radius:9px;
  outline:none;
  color:var(--text-primary);
}
.desk .loader:focus-visible{outline:2px solid var(--accent)}
.desk .loader-bar{margin:0 0 .65em;gap:.5em}
.desk .loader-bar span{flex:1;font-size:.78em;color:var(--text-muted)}
.desk .loader-bar button{background:var(--bg-elevated);font-size:.82em}
.desk .loader-columns{display:grid;grid-template-columns:minmax(0,1.08fr) minmax(0,1fr);gap:.65em;align-items:start}
.desk .loader-group{min-width:0}
.desk .loader-group>nav{gap:.4em;margin:0 0 .45em;font-size:.82em;color:var(--text-secondary)}
.desk .loader-group>nav strong{color:var(--text-primary)}
.desk .loader-group>nav small{color:var(--text-muted);font-variant-numeric:tabular-nums}
.desk .loader-group>nav select{max-width:100%;margin-left:auto;font-size:.92em;padding:.18em .4em;width:auto}
.desk .picture-slots{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.4em}
.desk .asset-cards{grid-template-columns:repeat(auto-fill,minmax(min(8.7em,100%),1fr));gap:.45em}
.desk .loader .asset-card{
  position:relative;
  display:flex;
  flex-direction:column;
  padding:0;
  gap:0;
  border-radius:7px;
  background:var(--bg-panel);
  border:1px solid var(--border-default);
  min-width:0;
  overflow:hidden;
  transition:border-color .15s ease,box-shadow .15s ease;
}
.desk .loader .asset-card:hover{border-color:var(--border-strong)}
.desk .asset-card.audio-card{border-color:#4c3d66}
.desk .picture-slots .asset-card{aspect-ratio:1;justify-content:flex-end}
.desk .picture-slots a{position:absolute;inset:0 0 1.48em}
.desk .picture-slots a img{width:100%;height:100%;object-fit:contain;background:#0a0d12;cursor:zoom-in}
.desk .slot-dims{
  position:absolute;
  right:4px;
  top:4px;
  background:rgba(10,13,18,.84);
  color:#e2e8f0;
  font:600 9.5px/1.3 system-ui,sans-serif;
  padding:1px 4px;
  border-radius:4px;
  pointer-events:none;
}
.desk .slot-badges{
  position:absolute;
  left:4px;
  top:4px;
  display:flex;
  flex-direction:column;
  gap:2px;
  pointer-events:none;
  z-index:2;
}
.desk .slot-badge{
  font:600 9.5px/1.25 system-ui,sans-serif;
  padding:1px 5px;
  border-radius:4px;
  letter-spacing:.02em;
}
.desk .slot-badge.is-prompt{background:rgba(120,53,15,.88);color:#fde68a;border:1px solid rgba(251,191,36,.4)}
.desk .slot-badge.is-size{background:rgba(12,74,110,.88);color:#bae6fd;border:1px solid rgba(56,189,248,.4)}
.desk .slot-foot{
  display:flex;
  align-items:center;
  gap:.25em;
  padding:.18em .35em;
  color:#e8c488;
  background:#151a22;
  min-width:0;
  border-top:1px solid var(--border-subtle);
}
.desk .slot-foot strong{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font:500 .78em/1.3 Consolas,monospace}
.desk .asset-card:not(.empty-card) .slot-foot strong:before{
  content:"";
  display:inline-block;
  width:.5em;
  height:.5em;
  background:#4ade80;
  border-radius:50%;
  margin-right:.32em;
  vertical-align:middle;
}
.desk .slot-foot button{
  margin-left:auto;
  padding:0 .34em;
  min-width:22px;
  height:20px;
  line-height:1;
  border:0;
  border-radius:4px;
  background:transparent;
  color:#b8c0cd;
}
.desk .slot-foot button:hover{background:var(--bg-hover);color:#fff}
.desk .loader .empty-card{
  justify-content:center;
  align-items:center;
  border:1px dashed var(--border-strong);
  background:rgba(31,38,50,.55);
  cursor:pointer;
}
.desk .loader .empty-card:hover{border-color:var(--accent);background:rgba(28,78,70,.2)}
.desk .empty-card .slot-foot{background:none;border:0}
.desk .empty-card strong{color:var(--text-secondary);font-weight:500}
.desk .audio-slots{display:flex;flex-direction:column;gap:.4em}
.desk .audio-slots .audio-card:not(.empty-card){display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;padding:.35em;gap:.3em}
.desk .audio-card .slot-foot{grid-column:1/-1;grid-row:1;background:none;border:0;min-width:0;padding:0 0 .15em}
.desk .audio-card>strong,.desk .audio-card .slot-foot strong{color:#c9b2ec}
.desk .audio-card .slot-foot span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.76em;color:var(--text-secondary)}
.desk .audio-card audio{display:none}
.desk .audio-card input{width:100%;padding:0;accent-color:#aa91c6}
.desk .audio-card small{font:.76em Consolas,monospace;color:#d6bd8b}
.desk .audio-card .voice-play{border-radius:50%;padding:.24em .42em;font-size:.78em}
.desk .audio-slots .empty-card{min-height:2.75em}
.desk .loader-order{
  margin-top:.65em;
  background:var(--bg-panel);
  border:1px solid var(--border-subtle);
  border-radius:8px;
  padding:.45em .6em;
  display:grid;
  gap:5px;
}
.desk .loader-order small{color:var(--text-muted);font-size:.76em}
.desk .order-chips{display:flex;flex-wrap:wrap;gap:4px}
.desk .order-chip{
  font:600 .74em/1.35 Consolas,monospace;
  padding:2px 6px;
  border-radius:4px;
  border:1px solid transparent;
}
.desk .order-chip.is-pic{color:#7dd3fc;background:rgba(12,74,110,.35);border-color:rgba(56,189,248,.3)}
.desk .order-chip.is-aud{color:#fcd34d;background:rgba(120,53,15,.35);border-color:rgba(251,191,36,.3)}
.desk .order-empty{color:var(--text-muted);font-size:.8em}
.desk .loader .hot{outline:2px solid var(--accent)}
.desk .loader-window{width:min(1120px,94vw);max-height:88vh;padding:.75em;background:var(--bg-panel);border:1px solid var(--border-strong);border-radius:12px}
.desk .loader .insert-slot{min-height:2.5em;margin-top:.45em;width:100%}
.desk .picture-slots [data-order],.desk .picture-slots [data-order] img{cursor:grab;user-select:none}
.desk .picture-slots .moving{cursor:grabbing;opacity:.55}
.desk .asset-card.hot{border-color:var(--accent);background:#1b2e34}
@container(max-width:620px){.loader .loader-columns{grid-template-columns:1fr}}

/* Prompt editor */
.desk .desk-writing{display:flex;flex-direction:column;gap:.45em}
.desk .writing-head{
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:8px;
  flex-wrap:wrap;
  padding-bottom:.35em;
  border-bottom:1px solid var(--border-subtle);
}
.desk .writing-head-left,.desk .writing-head-right{
  display:flex;
  align-items:center;
  gap:8px;
  flex-wrap:wrap;
}
.desk .writing-head-left strong{font-size:.92em;color:var(--text-primary)}
.desk .char-count{
  font:500 .78em/1 Consolas,monospace;
  color:var(--text-muted);
  background:var(--bg-inset);
  border:1px solid var(--border-subtle);
  border-radius:999px;
  padding:2px 7px;
  font-variant-numeric:tabular-nums;
}
.desk .inherit{
  display:inline-flex;
  align-items:center;
  gap:5px;
  margin:0;
  font-size:.82em;
  color:var(--text-secondary);
  cursor:pointer;
}
.desk .writing-head-right button{font-size:.8em;padding:.24em .6em}
.desk .prompt-copy{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:2px 0}
.desk .prompt-copy button{font-size:.82em;padding:.26em .65em}
.desk .prompt-copy span{color:#6ee7b7;font-size:.8em}
.desk .desk-writing label{margin:0}
.desk .desk-writing label>span{display:none}
.desk .syntax-shell{
  position:relative;
  flex:1;
  min-width:0;
  border:1px solid var(--border-default);
  border-radius:8px;
  background:var(--bg-inset);
  overflow:hidden;
}
.desk .syntax-shell:focus-within{border-color:var(--accent);box-shadow:0 0 0 2px rgba(45,212,191,.16)}
.desk .syntax-shell textarea,.desk .syntax-backdrop{
  box-sizing:border-box;
  display:block;
  margin:0;
  border:0;
  border-radius:0;
  padding:.75em;
  font:normal 1em/1.55 Consolas,monospace;
  letter-spacing:normal;
  white-space:pre-wrap;
  overflow-wrap:break-word;
  word-break:normal;
  tab-size:4;
}
.desk .syntax-shell textarea{
  position:relative;
  background:transparent;
  color:transparent;
  caret-color:#eef2f8;
  outline:none;
  width:100%;
}
.desk .desk-writing .syntax-shell textarea{height:clamp(210px,36cqh,850px);min-height:140px}
.desk .shared-panel .syntax-shell textarea{min-height:92px;height:auto}
.desk .syntax-shell textarea::selection{background:#2dd4bf44;color:transparent}
.desk .syntax-backdrop{pointer-events:none;position:absolute;inset:0;overflow:hidden;color:#e1e8f4}
.desk .tok-picture,.desk .token-bar button[data-kind="picture"]{color:#7dd3fc}
.desk .tok-audio,.desk .token-bar button[data-kind="audio"]{color:#fcd34d}
.desk .tok-subject{color:#86efac}.desk .tok-dialogue{color:#f9a8d4}.desk .tok-heading{color:#a5b4fc}.desk .tok-video{color:#d8b4fe}
.desk .token-bar{
  display:flex;
  flex-wrap:wrap;
  gap:4px;
  margin:0;
  padding:4px 0 2px;
}
.desk .token-bar button{
  font:600 .78em/1.3 Consolas,monospace;
  padding:3px 8px;
  border-radius:999px;
  background:var(--bg-elevated);
  border:1px solid var(--border-default);
}
.desk .token-bar button[data-kind="picture"]:hover{border-color:#38bdf8;background:rgba(12,74,110,.35)}
.desk .token-bar button[data-kind="audio"]:hover{border-color:#fbbf24;background:rgba(120,53,15,.35)}
.desk .prompt-issues>div{
  display:flex;
  align-items:center;
  gap:.45em;
  flex-wrap:wrap;
  padding:.5em .65em;
  border-radius:7px;
  background:rgba(120,53,15,.22);
  border:1px solid rgba(251,191,36,.35);
  color:#fde68a;
  font-size:.84em;
}
@media(forced-colors:active){.desk .syntax-shell textarea{color:CanvasText}.desk .syntax-backdrop{visibility:hidden}}

/* Review panel & timeline */
.desk .review-panel{
  margin:0 0 .6em;
  padding:.4em .75em;
  background:var(--bg-panel);
  border:1px solid var(--border-subtle);
  border-radius:9px;
}
.desk .join-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:4px 0;font-size:.86em}
.desk .join-warning{color:var(--warn)}

/* Shared dialogs */
.desk dialog::backdrop{background:rgba(4,7,12,.76);backdrop-filter:blur(2px)}
.desk .director-review{
  box-sizing:border-box;
  width:min(1040px,94vw);
  max-height:88vh;
  overflow:auto;
  padding:16px 18px;
  border:1px solid var(--border-strong);
  border-radius:14px;
  background:var(--bg-panel);
  color:var(--text-primary);
  box-shadow:0 24px 64px rgba(0,0,0,.6);
  font:13.5px/1.5 "Inter","Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
}
.desk .director-review header{justify-content:space-between}
.desk .director-review video{display:block;width:100%;max-height:56vh;background:#0a0d12;border-radius:8px}
.desk .compare-cols{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.desk .compare-cols pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--bg-inset);padding:8px;border-radius:6px;border:1px solid var(--border-subtle)}
.desk .director-review nav input{width:min(320px,55%)}

/* Film Library studio dialog */
.desk .film-library{
  width:min(1160px,94vw);
  height:min(82vh,760px);
  max-height:88vh;
  padding:0;
  overflow:hidden;
  display:flex;
  flex-direction:column;
}
.desk .film-library:not([open]){display:none}
.desk .film-library>header{
  display:flex;
  align-items:center;
  justify-content:space-between;
  padding:12px 18px;
  margin:0;
  background:var(--bg-elevated);
  border-bottom:1px solid var(--border-subtle);
  flex:0 0 auto;
}
.desk .film-library>header h2{margin:0;font-size:16px;font-weight:650}
.desk .film-tools{
  display:flex;
  align-items:center;
  gap:10px;
  padding:10px 18px;
  margin:0;
  border-bottom:1px solid var(--border-subtle);
  flex:0 0 auto;
  background:var(--bg-panel);
}
.desk .film-tools select{width:auto;min-width:160px}
.desk .film-count{color:var(--text-secondary);font-size:12px;margin-left:auto}
.desk .film-library .film-body{
  display:grid;
  grid-template-columns:300px minmax(0,1fr);
  gap:0;
  flex:1;
  min-height:0;
  overflow:hidden;
}
.desk .film-library .film-list{
  max-height:none;
  height:100%;
  overflow-y:auto;
  display:grid;
  align-content:start;
  gap:6px;
  padding:12px;
  background:var(--bg-inset);
  border-right:1px solid var(--border-subtle);
}
.desk .film-item{
  display:grid;
  gap:4px;
  text-align:left;
  padding:9px 11px;
  border-radius:8px;
  background:var(--bg-panel);
  border:1px solid var(--border-subtle);
  overflow-wrap:anywhere;
}
.desk .film-item:hover{border-color:var(--border-strong);background:var(--bg-elevated)}
.desk .film-item[aria-pressed=true]{
  background:var(--accent-bg);
  border-color:var(--accent-border);
  box-shadow:inset 3px 0 0 var(--accent);
}
.desk .film-item strong{font-size:13px;color:var(--text-primary);line-height:1.35}
.desk .film-badges{display:flex;flex-wrap:wrap;gap:4px}
.desk .film-badge{
  font:600 10px/1.25 system-ui,sans-serif;
  padding:2px 6px;
  border-radius:4px;
  border:1px solid transparent;
}
.desk .badge-hd{color:#7dd3fc;background:rgba(12,74,110,.55);border-color:rgba(56,189,248,.4)}
.desk .badge-ff{color:#86efac;background:rgba(20,83,45,.55);border-color:rgba(74,222,128,.4)}
.desk .badge-seam{color:#fcd34d;background:rgba(120,53,15,.5);border-color:rgba(251,191,36,.35)}
.desk .badge-edit{color:#d8b4fe;background:rgba(88,28,135,.5);border-color:rgba(192,132,252,.35)}
.desk .badge-preview{color:#fda4af;background:rgba(136,19,55,.45);border-color:rgba(251,113,133,.35)}
.desk .film-item small{display:block;color:var(--text-secondary);font-size:11.5px;line-height:1.35}
.desk .film-stage{
  display:flex;
  flex-direction:column;
  gap:10px;
  padding:14px 18px;
  min-height:0;
  overflow:auto;
  background:var(--bg-panel);
}
.desk .film-stage-head{
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:10px;
  flex-wrap:wrap;
  padding-bottom:8px;
  border-bottom:1px solid var(--border-subtle);
}
.desk .film-stage-head strong{font-size:14.5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk .film-stage-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.desk .film-stage-actions button[hidden],.desk .seg-group[hidden]{display:none}
.desk .seg-group{
  display:inline-flex;
  padding:2px;
  background:var(--bg-inset);
  border:1px solid var(--border-default);
  border-radius:7px;
  gap:2px;
}
.desk .seg-group button{
  border:0;
  background:transparent;
  color:var(--text-secondary);
  padding:4px 10px;
  font-size:12px;
  border-radius:5px;
  white-space:nowrap;
}
.desk .seg-group button[aria-pressed=true]{
  background:var(--accent-bg);
  color:#e8fff9;
  box-shadow:inset 0 0 0 1px var(--accent-border);
}
.desk .film-stage .btn-ff{
  background:#1f324d;
  border-color:#3e6596;
  color:#dcebff;
  font-size:12.5px;
  padding:5px 12px;
}
.desk .film-stage .btn-ff:hover{background:#284266;border-color:#6095d8}
.desk .film-stage video{flex:1;min-height:240px;max-height:58vh;width:100%;background:#080b10;border-radius:9px;margin:0}
.desk .film-stage small{color:var(--text-secondary)}
.desk .film-stage p{margin:0;color:var(--text-secondary);font-size:12.5px}
@media(max-width:760px){
  .desk .film-library{height:90vh}
  .desk .film-library .film-body{grid-template-columns:1fr;grid-template-rows:minmax(140px,28vh) minmax(0,1fr)}
  .desk .film-library .film-list{border-right:0;border-bottom:1px solid var(--border-subtle)}
}

/* FaceFix modal */
.desk .facefix-modal{
  width:min(1100px,94vw);
  max-width:94vw;
  max-height:88vh;
  overflow:hidden;
  padding:0;
}
.desk .ff-shell{
  display:flex;
  flex-direction:column;
  max-height:88vh;
  overflow:hidden;
}
.desk .ff-head{
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:12px;
  flex:0 0 auto;
  padding:12px 18px;
  margin:0;
  background:var(--bg-elevated);
  border-bottom:1px solid var(--border-subtle);
}
.desk .ff-head h2{margin:0;font-size:15.5px;font-weight:650}
.desk .ff-controls{
  display:flex;
  align-items:center;
  gap:12px;
  flex-wrap:wrap;
  padding:10px 18px;
  background:var(--bg-inset);
  border-bottom:1px solid var(--border-subtle);
  flex:0 0 auto;
}
.desk .ff-ctrl-group{display:flex;align-items:center;gap:6px;flex:0 0 auto}
.desk .ff-ctrl-group[hidden]{display:none}
.desk .ff-ctrl-group>small{color:var(--text-secondary);font-size:12px;white-space:nowrap}
.desk .ff-ctrl-group select{width:auto;min-width:150px;padding:4px 8px;font-size:12.5px}
.desk .ff-prompt-input{width:170px;min-width:120px;padding:4px 8px;font-size:12.5px;background:var(--bg-panel)}
.desk .ff-toggle{display:inline-flex;align-items:center;gap:5px;margin:0;color:var(--text-secondary);font-size:12px;white-space:nowrap;cursor:pointer;flex:0 0 auto}
.desk .ff-toggle input[type="checkbox"]{width:14px;height:14px}
.desk .ff-redetect{padding:4px 10px;font-size:12px;background:var(--bg-elevated);border-color:var(--border-strong);white-space:nowrap}
.desk .ff-redetect:hover{border-color:var(--accent);color:#e8fff9}
.desk .ff-seg{
  display:inline-flex;
  padding:2px;
  background:var(--bg-panel);
  border:1px solid var(--border-default);
  border-radius:7px;
  gap:2px;
}
.desk .ff-seg button{
  border:0;
  background:transparent;
  color:var(--text-secondary);
  padding:4px 10px;
  font-size:12px;
  border-radius:5px;
  white-space:nowrap;
}
.desk .ff-seg button:hover:not([aria-pressed=true]){background:var(--bg-elevated);color:var(--text-primary)}
.desk .ff-seg button[aria-pressed=true]{
  background:var(--accent-bg);
  color:#e8fff9;
  box-shadow:inset 0 0 0 1px var(--accent-border);
}
.desk .ff-content{
  flex:1;
  min-height:0;
  overflow:hidden;
  display:flex;
  flex-direction:column;
  padding:14px 18px;
}
.desk .ff-grid{
  display:grid;
  grid-template-columns:minmax(260px,350px) minmax(0,1fr);
  gap:16px;
  flex:1;
  min-height:0;
  overflow:hidden;
  align-items:stretch;
}
.desk .ff-preview{
  display:flex;
  flex-direction:column;
  align-items:center;
  justify-content:center;
  gap:8px;
  background:var(--bg-inset);
  border:1px solid var(--border-subtle);
  border-radius:10px;
  padding:12px;
  min-height:0;
  overflow:hidden;
}
.desk .ff-preview img{
  max-height:56vh;
  max-width:100%;
  width:auto;
  height:auto;
  object-fit:contain;
  border-radius:6px;
  display:block;
  cursor:zoom-in;
}
.desk .ff-preview small{color:var(--text-secondary);font-size:12px;text-align:center}
.desk .ff-cards{
  display:flex;
  flex-direction:column;
  gap:10px;
  min-height:0;
  overflow-y:auto;
  padding-right:4px;
}
.desk .ff-banner{
  padding:8px 11px;
  border-radius:8px;
  font-size:12px;
  line-height:1.5;
}
.desk .ff-banner.is-warn{background:rgba(245,158,11,.13);border:1px solid rgba(245,158,11,.42);color:#fcd34d}
.desk .ff-banner.is-info{background:rgba(56,189,248,.11);border:1px solid rgba(56,189,248,.35);color:#bae6fd}
.desk .ff-card{
  display:flex;
  flex-direction:column;
  gap:9px;
  padding:11px 13px;
  border-radius:10px;
  background:var(--bg-elevated);
  border:1px solid var(--border-default);
  border-left:3px solid var(--face-color,#2ed573);
}
.desk .ff-card-top{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.desk .ff-card-head{display:flex;align-items:center;gap:8px;flex:0 0 auto}
.desk .ff-card-head input[type="checkbox"]{width:16px;height:16px;accent-color:var(--face-color,#2ed573)}
.desk .ff-card-head strong{color:var(--face-color,#2ed573);font-size:13.5px;font-weight:700;cursor:pointer}
.desk .ff-card-head small{color:var(--text-secondary);font-size:12px}
.desk .ff-card-top select{width:auto;min-width:205px;flex:0 0 auto;font-size:12.5px}
.desk .ff-selbar{
  display:flex;
  align-items:center;
  gap:10px;
  flex-wrap:wrap;
  background:rgba(0,0,0,.22);
  padding:8px 10px;
  border-radius:8px;
}
.desk .ff-thumb{
  width:48px;
  height:48px;
  border-radius:6px;
  overflow:hidden;
  flex:0 0 48px;
  display:grid;
  place-items:center;
  background:rgba(0,0,0,.28);
  border:1px dashed var(--border-strong);
  font-size:11px;
  color:var(--text-muted);
}
.desk .ff-thumb.has-img{border-style:solid;border-color:var(--face-color,#2ed573)}
.desk .ff-thumb img{width:100%;height:100%;object-fit:cover;cursor:zoom-in;display:block}
.desk .ff-filemeta{flex:1;min-width:120px;display:flex;flex-direction:column;gap:2px;overflow:hidden}
.desk .ff-filemeta small{color:var(--text-muted);font-size:11px}
.desk .ff-filemeta span{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk .ff-strip{display:flex;gap:7px;flex-wrap:wrap;align-items:center}
.desk .ff-strip[hidden]{display:none}
.desk .ff-strip button{
  width:54px;
  height:54px;
  padding:0;
  border-radius:6px;
  overflow:hidden;
  background:rgba(0,0,0,.3);
  border:1px solid rgba(255,255,255,.14);
}
.desk .ff-strip button.is-active{
  border-color:var(--face-color,#2ed573);
  outline:2px solid var(--face-color,#2ed573);
  outline-offset:1px;
}
.desk .ff-strip button img{width:100%;height:100%;object-fit:cover;display:block}
.desk .ff-note{color:var(--text-secondary);font-size:12px}
.desk .ff-foot{
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:12px;
  flex:0 0 auto;
  padding:11px 18px;
  background:var(--bg-elevated);
  border-top:1px solid var(--border-subtle);
}
.desk .ff-foot[hidden]{display:none}
.desk .ff-foot small{color:var(--text-secondary);font-size:12px}
.desk .ff-submit{
  background:var(--accent-bg);
  border-color:var(--accent-border);
  color:#e8fff9;
  padding:7px 18px;
  font-weight:600;
  white-space:nowrap;
}
.desk .ff-submit:hover:not(:disabled){background:#236156;border-color:var(--accent)}
@media(max-width:780px){
  .desk .ff-grid{grid-template-columns:1fr;overflow-y:auto}
  .desk .ff-preview img{max-height:32vh}
}

/* Lightbox, Asset Picker, Card Actions, Next Shot, Quick Dialog */
.desk .lightbox{
  --stage-height:calc(90dvh - 78px);
  box-sizing:border-box;
  width:clamp(min(310px,94vw),calc(var(--stage-height) * var(--ratio,1.45) + 22px),min(1200px,94vw));
  max-width:94vw;
  max-height:92dvh;
  overflow:hidden;
  padding:0;
  background:#0e1117;
  color:var(--text-primary);
  border:1px solid var(--border-strong);
  border-radius:14px;
  box-shadow:0 24px 72px #000a;
  font:14px/1.4 system-ui,sans-serif;
}
.desk .lightbox header{
  display:flex;
  flex-wrap:nowrap;
  align-items:center;
  gap:12px;
  height:48px;
  padding:0 12px 0 16px;
  background:var(--bg-elevated);
  border-bottom:1px solid var(--border-subtle);
}
.desk .lightbox header strong{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk .lightbox header small{color:var(--text-secondary);white-space:nowrap;font-variant-numeric:tabular-nums}
.desk .lightbox header button{flex:none;width:30px;height:30px;line-height:1;font-size:20px;padding:0;border-radius:50%;background:var(--bg-hover)}
.desk .lightbox .preview-stage{padding:10px;display:grid;place-items:center;background:#0a0d12}
.desk .lightbox img{display:block;width:100%;height:auto;max-height:var(--stage-height);object-fit:contain}
.desk .lightbox::backdrop{background:#06090fbb}

.desk .asset-picker{
  box-sizing:border-box;
  width:min(1000px,94vw);
  height:min(760px,87vh);
  max-height:90vh;
  padding:0;
  overflow:hidden;
  border:1px solid var(--border-strong);
  border-radius:14px;
  background:var(--bg-panel);
  color:var(--text-primary);
  font:13.5px/1.45 system-ui,sans-serif;
  box-shadow:0 20px 64px #0008;
}
.desk .asset-picker[open]{display:flex;flex-direction:column}
.desk .asset-picker header,.desk .asset-picker nav,.desk .asset-picker footer{margin:0;padding:12px 18px;display:flex;align-items:center;gap:10px}
.desk .asset-picker header{background:var(--bg-elevated);border-bottom:1px solid var(--border-subtle)}
.desk .asset-picker h2{font-size:16px;margin-right:auto}
.desk .asset-picker header button{padding:2px 10px;font-size:20px}
.desk .asset-picker nav{flex-wrap:nowrap}
.desk .asset-picker nav input{flex:1;min-width:0;padding:8px 11px;background:var(--bg-inset)}
.desk .asset-picker .library{flex:1;min-height:0;max-height:none;padding:4px 18px 14px;align-content:start;grid-auto-rows:max-content;grid-template-columns:repeat(auto-fill,minmax(min(168px,100%),1fr));gap:9px}
.desk .asset-picker .library p{grid-column:1/-1;color:var(--text-secondary)}
.desk .asset-picker .library button{min-width:0;text-align:left;overflow:hidden;background:var(--bg-inset);border:1px solid var(--border-subtle);border-radius:8px;padding:6px}
.desk .asset-picker .library button:hover{border-color:var(--border-strong)}
.desk .asset-picker .library button[aria-pressed=true]{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent);background:#15282c}
.desk .asset-picker .library img{height:clamp(108px,15vh,152px);background:#0a0d12;border-radius:5px}
.desk .asset-picker .library span{display:block;margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}
.desk .asset-picker footer{border-top:1px solid var(--border-subtle);background:var(--bg-elevated)}
.desk .asset-picker footer span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text-secondary);font-size:12px}
.desk .asset-picker footer button{background:var(--accent-bg);border-color:var(--accent-border);color:#e8fff9;padding:7px 16px;font-weight:600}
.desk .asset-picker audio:not([hidden]){width:calc(100% - 36px);margin:0 18px 8px;height:32px}

.desk .card-actions{
  position:fixed;
  inset:auto;
  margin:0;
  width:min(220px,85vw);
  padding:6px;
  border:1px solid var(--border-strong);
  border-radius:10px;
  background:var(--bg-panel);
  color:var(--text-primary);
  box-shadow:0 10px 28px #0008;
  font:13px/1.4 system-ui,sans-serif;
}
.desk .card-actions strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:5px 8px;font-size:11.5px;color:var(--text-secondary);border-bottom:1px solid var(--border-subtle);margin-bottom:3px}
.desk .card-actions button{display:block;width:100%;border:0;text-align:left;padding:6px 8px;background:transparent;border-radius:5px}
.desk .card-actions button:hover{background:var(--bg-hover)}
.desk .card-actions button:last-child{color:var(--danger)}

.desk .next-shot-dialog{
  box-sizing:border-box;
  width:min(680px,94vw);
  max-height:86vh;
  overflow:auto;
  background:var(--bg-panel);
  color:var(--text-primary);
  border:1px solid var(--border-strong);
  border-radius:14px;
  padding:16px 18px;
  font:13.5px/1.5 system-ui,sans-serif;
}
.desk .next-shot-dialog>header{justify-content:space-between}
.desk .next-shot-dialog>header span,.desk .next-shot-dialog>footer span{color:var(--text-secondary)}
.desk .next-shot-dialog>nav{display:flex;flex-wrap:wrap;gap:6px;margin:12px 0}
.desk .next-shot-dialog>nav button[aria-pressed=true]{color:#e8fff9;background:var(--accent-bg);border-color:var(--accent-border)}
.desk .next-shot-dialog>section{display:flex;gap:10px;flex-wrap:wrap;align-items:end;background:var(--bg-inset);border:1px solid var(--border-subtle);border-radius:9px;padding:12px}
.desk .next-shot-dialog>section>label{min-width:140px}
.desk .next-shot-dialog>section p,.desk .next-inherit{flex-basis:100%}
.desk .next-shot-dialog .next-inherit,.desk .next-shot-dialog fieldset label{display:flex;gap:6px;align-items:center}
.desk .next-shot-dialog fieldset{flex-basis:100%;border:1px solid var(--border-default);border-radius:7px}
.desk .next-image{max-width:48%;min-width:100px;display:grid;justify-items:center;gap:4px}
.desk .next-image img{width:115px;height:66px;object-fit:contain;border-radius:4px;background:#0a0d12}
.desk .next-image span{max-width:155px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.desk .next-shot-dialog footer{display:flex;align-items:center;gap:8px;margin-top:12px}
.desk .next-shot-dialog footer span{flex:1}
.desk .next-shot-dialog footer button:last-child{background:var(--accent-bg);border-color:var(--accent-border);color:#e8fff9;font-weight:600}

.desk .export-picker{position:relative;display:flex}
.desk .export-picker>button[aria-expanded=true]{border-color:var(--accent);background:var(--accent-bg)}
.desk .export-menu:not([hidden]){
  display:grid;
  position:absolute;
  top:calc(100% + 5px);
  left:0;
  z-index:25;
  width:max-content;
  gap:3px;
  padding:5px;
  background:var(--bg-panel);
  border:1px solid var(--border-strong);
  border-radius:9px;
  box-shadow:0 10px 26px #0008;
}
.desk .export-menu button{background:transparent;border:1px solid transparent;text-align:left;padding:.5em .85em;color:var(--text-primary);border-radius:6px}
.desk .export-menu button:last-child{border-top-color:var(--border-subtle);border-radius:0 0 6px 6px}
.desk .export-menu button:is(:hover,:focus-visible){background:var(--accent-bg);border-color:var(--accent-border)}

.desk .quick-dialog{
  box-sizing:border-box;
  width:min(680px,92vw);
  max-height:82vh;
  padding:16px 18px;
  background:var(--bg-panel);
  color:var(--text-primary);
  border:1px solid var(--border-strong);
  border-radius:14px;
  font:13.5px/1.5 system-ui,sans-serif;
}
.desk .quick-dialog section{max-height:52vh;overflow:auto}
.desk .quick-row{display:grid;grid-template-columns:1fr auto;gap:.2em .7em;padding:.55em .35em;border-bottom:1px solid var(--border-subtle)}
.desk .quick-row small{grid-column:1/-1;color:var(--text-secondary)}
.desk .quick-row[data-op="生成"] span{color:#6ee7b7;font-weight:600}
.desk .quick-dialog footer{display:flex;gap:.5em;justify-content:end;margin-top:12px}
.desk .quick-dialog footer button:last-child{background:var(--accent-bg);border-color:var(--accent-border);color:#e8fff9;font-weight:600}

/* Floating toast */
.director-toast{
  position:sticky;
  bottom:12px;
  left:50%;
  margin:10px auto 0;
  width:fit-content;
  max-width:90%;
  z-index:99;
  padding:8px 16px;
  border-radius:999px;
  background:rgba(17,24,34,.94);
  border:1px solid rgba(45,212,191,.45);
  color:#e6fff9;
  font-size:12.5px;
  box-shadow:0 8px 28px rgba(0,0,0,.55);
  backdrop-filter:blur(8px);
  opacity:0;
  transform:translateY(8px);
  transition:opacity .2s ease,transform .2s ease;
  cursor:pointer;
}
.director-toast.is-open{opacity:1;transform:translateY(0)}
.director-toast.is-warn{border-color:rgba(251,191,36,.55);color:#fef08a}
.director-toast.is-error{border-color:rgba(248,113,113,.6);color:#fecaca}
`;
