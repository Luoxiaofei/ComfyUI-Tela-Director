import {api} from "../../scripts/api.js";
import {mediaUrl} from "./director_media.js";
import {assignRole} from "./director_slots.js";

const el=(tag,text)=>{const e=document.createElement(tag);if(text)e.textContent=text;return e;};
const fmt=v=>"v"+String(v).padStart(4,"0");
function button(box,text,fn){
    const b=el("button",text);b.type="button";b.onclick=fn;box.append(b);return b;
}
function movie(project,id,v){return mediaUrl("output",["Tela_Director",project,"shots",id,fmt(v),"shot.mp4"].join("/"));}
async function json(path,options){
    const r=await api.fetchApi(path,options);
    if(!r.ok)throw Error([404,405].includes(r.status)?"当前服务未提供该接口。请在 Comfy Desktop 重启 ComfyUI 后端，再按 Ctrl + F5 刷新。若仍报错，请检查插件加载日志和代理设置。":await r.text());
    return r.json();
}
export function reviewIndex(project){
    return json("/tela-director/review?"+new URLSearchParams({project}));
}
function modal(host,title){
    const d=el("dialog");d.className="director-review";const head=el("header");head.append(el("strong",title));
    button(head,"关闭",()=>d.close());d.append(head);host.append(d);
    d.onclose=()=>d.remove();d.showModal();return d;
}
function pairs(index,id){
    return Object.keys(index[id]||{}).map(Number).sort((a,b)=>b-a);
}
function adopted(index,s){return s.take||pairs(index,s.id).find(v=>!index[s.id][v].derived_from);}

function compare(host,doc,s,index,adopt){
    const d=modal(host,s.id+" · 版本对比"), cols=el("div"),controls=el("nav"),diff=el("div");
    cols.className="compare-cols";d.append(cols,controls,diff);
    const versions=pairs(index,s.id),players=[],selectors=[];
    const position=el("input");position.type="range";position.min=0;position.step=1;position.value=0;
    position.setAttribute("aria-label","对比帧位置");
    let stamp=0,frame=0,playing=false;
    function stop(){playing=false;cancelAnimationFrame(frame);players.forEach(v=>v.pause());}
    function seek(t){for(const v of players)if(v.readyState)v.currentTime=t;position.value=Math.round(t*24);}
    function sync(){
        if(!d.isConnected||!playing){stop();return;}
        const t=players[0].currentTime;
        if(players.some(v=>v.ended)||t>=Number(position.max)/24){stop();return;}
        if(Math.abs(players[1].currentTime-t)>.075)players[1].currentTime=t;
        position.value=Math.round(t*24);frame=requestAnimationFrame(sync);
    }
    async function update(){
        const rev=++stamp;stop();
        selectors.forEach((sel,i)=>{players[i].src=movie(doc.project,s.id,sel.value);});
        position.value=0;diff.textContent="正在读取版本记录…";
        try{
            const [a,b]=await Promise.all(selectors.map(sel=>json("/tela-director/review?"+new URLSearchParams({project:doc.project,shot:s.id,version:sel.value}))));
            if(rev!==stamp||!d.isConnected)return;
            position.max=Math.max(0,Math.min(a.frames,b.frames)-1);
            diff.replaceChildren();
            const fields=[["实际提示词",x=>x.shot_plan?.prompt],["种子",x=>x.shot_plan?.seed],["参考图片及锚点",x=>[x.pictures,x.shot_plan?.opening,x.shot_plan?.ending]],["参考音色",x=>x.voices],["续拍来源",x=>x.parent],["帧数和尺寸",x=>[x.frames,x.width,x.height]],["模型",x=>x.models],["LoRA 与接缝设置",x=>x.render_options]];
            for(const [label,read] of fields){
                const av=read(a),bv=read(b);
                if(JSON.stringify(av)===JSON.stringify(bv))continue;
                const row=el("details");row.append(el("summary",label));
                const values=el("div");values.className="compare-cols";
                for(const value of [av,bv])values.append(el("pre",typeof value==="string"?value:JSON.stringify(value??"未记录",null,2)));
                row.append(values);diff.append(row);
            }
            if(!diff.children.length)diff.textContent="上述已记录参数一致。";
        }catch(e){if(rev===stamp)diff.textContent=e.message;}
    }
    for(let i=0;i<2;i++){
        const col=el("section"),sel=el("select"),v=el("video");col.append(sel,v);cols.append(col);
        for(const n of versions){const info=index[s.id][n];const tag=info.derived_from?(info.operation==="facefix"?" · 修脸版":" · 接缝版"):"";const o=el("option",fmt(n)+tag);o.value=n;sel.append(o);}
        const chosen=adopted(index,s);sel.value=i?(versions.find(n=>n!==chosen)||chosen):chosen;
        v.preload="metadata";v.playsInline=true;v.muted=!!i;sel.onchange=update;
        selectors.push(sel);players.push(v);
        button(col,"采用 "+(i?"右":"左")+"版",()=>{stop();d.close();adopt(Number(sel.value));});
    }
    button(controls,"同步播放 / 暂停",async()=>{
        if(playing){stop();return;}if(+position.value>=+position.max)seek(0);
        playing=true;try{await Promise.all(players.map(v=>v.play()));if(playing)sync();}catch(e){stop();diff.textContent=e.message;}
    });
    controls.append(position);position.oninput=()=>{stop();seek(Number(position.value)/24);};
    const listen=button(controls,"听右版",()=>{players[0].muted=!players[0].muted;players[1].muted=!players[0].muted;listen.textContent=players[0].muted?"听左版":"听右版";});
    d.addEventListener("close",stop);update();
}
async function runCache({ticket},msg,task={}){
    if(!ticket)throw Error("未取得缓存任务，请重启 ComfyUI 并刷新网页。");
    const output={frame_cache:{class_type:"TelaDirectorFrameCache",inputs:{ticket}}};
    const job=await api.queuePrompt(0,{output,workflow:{nodes:[],links:[],version:0.4}});
    const id=job?.prompt_id;
    if(!id)throw Error("缓存任务提交失败，请检查队列。");
    const progress=e=>{
        if(task.stopping||e.detail?.prompt_id!==id)return;
        const {stage,shot,done,total}=e.detail;
        msg.textContent=[stage,shot,total?String(done+1)+"/"+total:""].filter(Boolean).join(" · ");
    };
    api.addEventListener("tela-director.stage",progress);
    try{
        const start=Date.now();
        while(Date.now()-start<7200000){
            await new Promise(resolve=>setTimeout(resolve,1500));
            const history=await json("/history/"+encodeURIComponent(id));
            const status=history[id]?.status;
            if(!status)continue;
            if(status.completed && status.status_str==="success")return history[id]?.outputs?.frame_cache?.text?.[0];
            const err=status.messages?.find(([type])=>type==="execution_error");
            throw Error(err?.[1]?.exception_message||"任务已中断，请重新检查缓存状态。");
        }
        throw Error("暂未取得结果，请查看 ComfyUI 队列。");
    }finally{api.removeEventListener("tela-director.stage",progress);}
}
async function seam(host,project,left,lv,right,rv,index){
    const d=modal(host,left+" / "+fmt(lv)+" → "+right+" / "+fmt(rv)),msg=el("p","正在读取前后各一秒的画面和声音…");d.append(msg);
    let url;const controller=new AbortController();
    d.addEventListener("close",()=>{controller.abort();if(url)URL.revokeObjectURL(url);});
    try{
        const load=()=>api.fetchApi("/tela-director/seam?"+new URLSearchParams({project,left,lv,right,rv}),{signal:controller.signal});
        let res=await load();
        if(res.status===202){
            msg.textContent="正在排队恢复接缝画面…";
            await runCache(await res.json(),msg);
            if(!d.isConnected)return;
            res=await load();
        }
        if(!res.ok||res.status===202)throw Error(await res.text());
        const clip=await res.blob();if(!d.isConnected)return;
        url=URL.createObjectURL(clip);const v=el("video");v.controls=true;v.loop=true;v.src=url;v.playsInline=true;
        const boundary=Math.min(24,index[left][lv].frames);
        const limit=boundary+Math.min(24,index[right][rv].frames)-1;
        msg.textContent="接缝在第 "+(boundary+1)+" 帧（"+(boundary/24).toFixed(2)+" 秒）。";d.append(v);
        const bar=el("nav");d.append(bar);
        const jump=n=>{v.pause();v.currentTime=Math.max(0,Math.min(n,limit))/24;};
        button(bar,"上一帧",()=>jump(Math.round(v.currentTime*24)-1));
        button(bar,"跳到接缝",()=>jump(boundary));
        button(bar,"下一帧",()=>jump(Math.round(v.currentTime*24)+1));
    }catch(e){if(d.isConnected)msg.textContent=e.message;}
}

export function timelineJoins(track,doc,index){
    const cards=Array.from(track.children);
    doc.shots.slice(1).forEach((right,i)=>{
        const left=doc.shots[i],lv=adopted(index,left),rv=adopted(index,right);
        if(!index[left.id]?.[lv]||!index[right.id]?.[rv])return;
        const join=el("button","⋮");join.type="button";join.className="timeline-join";
        join.title="看接缝 · "+left.id+" → "+right.id;join.setAttribute("aria-label",join.title);
        const parent=index[right.id][rv].parent;
        if(parent&&(parent[0]!==left.id||parent[1]!==fmt(lv))){
            join.textContent="⚠";join.style.color="#ffc276";
            join.title=right.id+" 实际接 "+parent.join("/")+"，与前镜不符，拼接将硬切。点击预览";
            join.setAttribute("aria-label",join.title);
        }
        join.onclick=()=>seam(track.closest("article"),doc.project,left.id,lv,right.id,rv,index);
        cards[i].after(join);
    });
}

export function reviewPanel(editor,{doc,shot,indexPromise,commit,finishImport,refresh,size,refinish}){
    const box=el("details");box.className="review-panel";box.append(el("summary","选版、接缝与外部 MP4 续拍"));
    editor.querySelector(".shot-recipe").after(box);
    const actions=el("nav"),results=el("div");box.append(actions,results);
    if(shot.mode==="continue")button(actions,shot.overrides?"本镜接缝 · 已自定义":"本镜接缝…",()=>{
        const d=modal(box,"本镜接缝 · "+shot.id);
        d.style.width="min(430px,94vw)";
        const fields={};
        for(const [key,label] of [["color_match","调色匹配"],["flow_transition","光流过渡"],["transition_frames","过渡帧数"]]){
            const row=el("p",label+"　"),select=el("select");
            select.append(new Option("继承 #3",""));
            if(key==="transition_frames"){
                for(let n=1;n<=22;n++)select.append(new Option(n+" 帧",String(n)));
            }else if(key==="color_match"){
                select.append(new Option("全段匹配","true"),new Option("渐退匹配 · 1.5 秒",JSON.stringify("fade")),new Option("关闭","false"));
            }else select.append(new Option("开启","true"),new Option("关闭","false"));
            select.value=String(shot.overrides?.[key]??"");
            fields[key]=select;row.append(select);d.append(row);
        }
        function settings(){
            const values={};
            for(const [key,input] of Object.entries(fields))if(input.value)values[key]=JSON.parse(input.value);
            return values;
        }
        const note=el("p","正在核对原始 AV…"),nav=el("nav");
        d.append(note,nav);
        button(nav,"保存设置",()=>{
            const values=settings();
            d.close();commit((m,s)=>{if(Object.keys(values).length)s.overrides=values;else delete s.overrides;});
        }).title="用于下次生成本镜，不修改已有版本";
        let version;
        const run=button(nav,"重新处理接缝",async()=>{
            run.disabled=true;
            try{
                await refinish(version,settings());
                d.close();
            }catch(e){
                note.textContent=e.message||"提交未确认，请检查队列。";
                run.disabled=false;
            }
        });
        run.disabled=true;
        indexPromise.then(index=>{
            version=adopted(index,shot);
            const meta=index[shot.id]?.[version];
            if(!meta?.parent||!meta.av){
                note.textContent="需要有原始 AV 的续拍版本。仍可保存设置供下次生成。";return;
            }
            const [parent,tag]=meta.parent;
            if(!index[parent]?.[Number(tag.slice(1))]){
                note.textContent="原来源 "+parent+"/"+tag+" 缺少完整母版。";return;
            }
            note.textContent=fmt(version)+" · 原接 "+parent+"/"+tag+"。重新处理仅另存接缝版，不改设置，需在版本对比中手动采用。";
            if(Object.values(index).some(group=>Object.values(group).some(m=>m.parent?.[0]===shot.id&&m.parent[1]===fmt(version)))){
                note.append(el("small"," 已有后镜引用此版，采用新版后请检查下一处接缝。"));
            }
            run.disabled=false;
        }).catch(e=>{note.textContent=e.message;});
    });
    button(actions,"导入 MP4 接拍…",()=>{
        const f=el("input");f.type="file";f.accept="video/mp4,.mp4";
        f.onchange=async()=>{
            const file=f.files[0];if(!file)return;
            try{
                const {width,height}=size();
                results.textContent="正在上传并按 "+width+"×"+height+"、24 fps 建立来源母版…";
                const form=new FormData();form.append("image",file);form.append("type","input");form.append("subfolder","director_movies");
                const item=await json("/upload/image",{method:"POST",body:form});
                const meta=await json("/tela-director/import-movie",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({project:doc.project,file:[item.subfolder,item.name].filter(Boolean).join("/"),width,height})});
                finishImport((m,s)=>{
                    if(s.imported_frames)throw Error("请选择要接拍的新镜头。");
                    let original=m.shots.find(x=>x.id===meta.shot);
                    if(!original){
                        original={id:meta.shot,title:file.name,mode:"cut",seconds:meta.frames/24,imported_frames:meta.frames,take:1,prompt:"",pictures:[],voices:[]};
                        m.shots.splice(m.shots.indexOf(s),0,original);
                    }else if(m.shots.indexOf(original)>m.shots.indexOf(s)){
                        m.shots.splice(m.shots.indexOf(original),1);
                        m.shots.splice(m.shots.indexOf(s),0,original);
                    }
                    if(s.opening)assignRole(m,s,"opening",0,"pictures");
                    s.take=0;s.mode="continue";s.source=original.id;s.source_version=1;
                    m.selected=[original.id,s.id];
                });
                await refresh();
            }catch(e){if(box.isConnected)results.textContent=e.message;else alert(e.message);}
        };f.click();
    }).disabled=!!shot.imported_frames;
    indexPromise.then(index=>{
        if(!box.isConnected)return;
        if(pairs(index,shot.id).length)button(actions,"对比 / 采用版本",()=>compare(box,doc,shot,index,v=>commit((m,s)=>{s.take=v;})));
        const shots=new Map(doc.shots.map(s=>[s.id,s]));
        const origin=index[shot.source]?.[shot.source_version];
        if(shot.mode==="continue"&&origin?.imported){
            const tail=el("details");tail.append(el("summary","预览外部来源最后 22 帧 · "+origin.imported));
            tail.ontoggle=()=>{
                let v=tail.querySelector("video");
                if(!tail.open){v?.pause();return;}
                if(!v){v=el("video");v.controls=true;v.playsInline=true;v.style.maxWidth="100%";tail.append(v);
                    v.onloadedmetadata=()=>{v.currentTime=Math.max(0,(origin.frames-22)/24);};
                    v.src=movie(doc.project,shot.source,shot.source_version);
                }
            };results.append(tail);
        }
        doc.shots.forEach((s,i)=>{
            const version=adopted(index,s),meta=index[s.id]?.[version],parent=meta?.parent;
            const prev=doc.shots[i-1],pv=prev&&adopted(index,prev);
            if(!meta)return;
            if(!prev||!index[prev.id]?.[pv]){
                if(parent&&parent[0]===shot.id&&parent[1]!==fmt(adopted(index,shot))){
                    results.append(el("p",s.id+" "+fmt(version)+" 仍接 "+parent.join("/")+"。"));box.open=true;
                }
                return;
            }
            const source=parent&&shots.get(parent[0]),sv=source&&adopted(index,source);
            const mismatch=parent&&(parent[0]!==prev.id||parent[1]!==fmt(pv));
            if(s.id!==shot.id && prev.id!==shot.id && !(mismatch&&source?.id===shot.id))return;
            const line=el("div");line.className="join-row";
            line.append(el("span",prev.id+" "+fmt(pv)+" → "+s.id+" "+fmt(version)+(parent?" · 实际接 "+parent.join("/"):" · 硬切")+(mismatch?" · 当前剪辑按硬切":"")+(source&&fmt(sv)!==parent[1]?" · 来源当前采用 "+fmt(sv):"")));
            button(line,"看接缝",()=>seam(box,doc.project,prev.id,pv,s.id,version,index));
            if(mismatch){line.classList.add("join-warning");box.open=true;}
            results.append(line);
        });
    }).catch(e=>{if(box.isConnected)results.textContent=e.message;});
}

export async function cleanupDialog(host,read,refresh){
    const manifest=read(),project=manifest.project;
    const d=modal(host,"清理画面缓存 · "+project);
    d.style.width="min(540px,94vw)";
    const msg=el("p","正在核对画面缓存…");d.append(msg);
    const request=extra=>json("/tela-director/frame-cache",{
        method:"POST",headers:{"Content-Type":"application/json","X-Director":"cleanup"},
        body:JSON.stringify({manifest,...extra})
    });
    try{
        const rows=await request({});
        if(!rows.length){
            msg.textContent="没有可清理的画面缓存。已清理版本、导入视频及缺少完整 AV 的版本会自动跳过。";
            return;
        }
        msg.textContent="仅清理 frames.npy。保留 AV、音频、视频和版本记录。";
        const select=el("select"),summary=el("p"),details=el("details"),list=el("div");
        select.setAttribute("aria-label","清理范围");
        select.add(new Option("仅未采用版本（保留最新及采用链上的版本）","unused"));
        select.add(new Option("整集可恢复版本（含锁版及成片引用）","all"));
        list.style.cssText="max-height:28vh;overflow:auto";
        details.append(el("summary","查看所选版本"),list);
        const mode=el("select"),note=el("p");
        mode.setAttribute("aria-label","删除方式");
        mode.add(new Option("验证后删除（默认）","verify"));
        mode.add(new Option("直接删除（跳过试恢复）","direct"));
        mode.style.marginTop="8px";
        d.append(select,mode,note,summary,details);
        const chosen=()=>rows.filter(row=>select.value==="all"||!row.used);
        const confirmBox=el("label"),check=el("input"),scope=el("span"),status=el("p");
        check.type="checkbox";
        check.autocomplete="off";
        confirmBox.style.cssText="display:flex;align-items:center;gap:8px;margin:12px 0;cursor:pointer";
        check.style.cssText="width:16px;height:16px;flex:none";
        confirmBox.append(check,scope);
        status.setAttribute("role","status");
        d.append(confirmBox,status);
        const close=d.querySelector("header button"),task={active:false,stopping:false};
        const cancel=button(d,"取消",async()=>{
            if(!task.active){d.close();return;}
            if(task.stopping)return;
            task.stopping=cancel.disabled=true;
            status.textContent="正在取消清理…";
            if(!task.ticket)return;
            try{
                const result=await request({cancel:task.ticket});
                if(!task.active)return;
                status.textContent=result.cancelled
                    ?"已阻止后续删除，已删除 "+result.removed+" 份。等待当前步骤结束…"
                    :"任务已结束或已过期，正在核对结果…";
            }catch(e){
                if(!task.active)return;
                task.stopping=cancel.disabled=false;
                status.textContent="取消请求失败，请重试。"+String(e);
            }
        });
        const stop=e=>{
            if(!task.active)return;
            e.preventDefault();
            e.stopPropagation();
            cancel.click();
        };
        d.addEventListener("cancel",stop);
        d.addEventListener("keydown",e=>{if(e.key==="Escape")stop(e);},true);
        const apply=button(d,"验证并清理",async()=>{
            const selected=chosen().map(row=>row.key);
            if(!selected.length||apply.disabled||!check.checked)return;
            task.active=true;
            close.hidden=true;
            cancel.textContent="取消清理";
            apply.disabled=select.disabled=mode.disabled=check.disabled=true;
            confirmBox.style.display="none";
            apply.hidden=true;
            status.textContent="正在核对项目和清理范围…";
            try{
                if(!d.isConnected||JSON.stringify(manifest)!==JSON.stringify(read()))throw Error("清单已改变，请重新预览。");
                const job=await request({selected,confirm:project,mode:mode.value});
                if(task.stopping){
                    status.textContent="已取消，未提交清理任务。";
                }else{
                    if(job.mode!==mode.value)throw Error("请重启 ComfyUI 后端并刷新页面，加载新版清理功能。");
                    task.ticket=job.ticket;
                    status.textContent="已排队，可取消清理。";
                    const result=await runCache(job,status,task);
                    status.textContent=result?.startsWith("已取消")?result:
                        "已清理 "+selected.length+" 份画面缓存，原始 AV 和视频已保留。";
                }
            }catch(e){
                status.textContent="清理任务提示："+String(e)+"。请检查队列后重新打开清理窗口。";
            }
            task.active=false;cancel.hidden=true;close.hidden=false;
            // Refresh rebuilds the desk and removes this dialog. Keep the result visible.
            const reload=()=>Promise.resolve().then(refresh).catch(console.error);
            if(d.open&&d.isConnected)d.addEventListener("close",reload,{once:true});
            else reload();
        });
        cancel.style.marginRight="10px";
        check.onchange=()=>{apply.disabled=!check.checked||!chosen().length;};
        mode.onchange=select.onchange=()=>{
            const direct=mode.value==="direct";
            note.textContent=direct?"跳过 VAE 试恢复，仅记录校验值。若模型或环境不兼容，日后可能无法还原。":"用原视频 VAE 逐镜试恢复，全部一致后才删除。需要显卡，耗时较长。";
            note.style.color=direct?"#ffc67d":"";
            apply.textContent=direct?"直接删除":"验证并清理";
            const items=chosen(),size=items.reduce((n,row)=>n+row.size,0);
            check.checked=false;
            apply.disabled=true;
            confirmBox.style.display=items.length?"flex":"none";
            apply.hidden=!items.length;
            scope.textContent=select.value==="all"?"确认清理整集 "+items.length+" 份画面缓存（含锁版）":"确认清理 "+items.length+" 份未采用的画面缓存";
            summary.textContent=items.length?"已选 "+items.length+" 版 · 预计释放 "+(size/2**30).toFixed(2)+" GiB":"暂无未采用版本，可切换到整集清理。";
            list.replaceChildren(...items.map(row=>el("div",row.label+" · "+(row.size/2**20).toFixed(1)+" MiB")));
            details.hidden=!items.length;
        };
        select.onchange();
    }catch(e){msg.textContent=String(e);}
}
