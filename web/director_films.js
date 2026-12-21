import {api} from "../../scripts/api.js";
import {mediaUrl} from "./director_media.js";

function element(tag,text){
    const node=document.createElement(tag);
    if(text)node.textContent=text;
    return node;
}

export async function openFilms(host,project,current,exportShot){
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
            list.replaceChildren();hd.hidden=true;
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
                if(item.derived)b.append(element("small","接缝版 · 来自 "+item.derived));
                if(item.seconds!=null)b.append(element("small",(item.derived?"处理耗时 ":"生成耗时 ")+item.seconds.toFixed(1)+" 秒"));
                b.append(element("small",time+(item.frames?" · "+(item.frames/24).toFixed(2)+" 秒":"")));
                b.onclick=()=>{
                    for(const row of list.children)row.setAttribute("aria-pressed",String(row===b));
                    heading.textContent=label;
                    hd.hidden=!item.shot||(!item.hd&&item.preview);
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
