import {app} from "../../scripts/app.js";
import {api} from "../../scripts/api.js";

const original="只拼接已有版本";
const hd="高清拼接已有版本（RelayVSR 2×）";
const separate="勾选镜头分别放大 2×";
const exportsList=[["原尺寸拼接",original],["高清拼接 · RelayVSR 2×",hd],[separate,separate]];
const actions=[
    ["生成当前镜","只重做当前镜"],
    ["生成待拍镜头","生成待拍镜头"]
];
function el(tag,text){
    const item=document.createElement(tag);
    if(text)item.textContent=text;
    return item;
}

// Only queue this director, its inputs and its result viewer.
async function snapshot(node,action,single){
    const packet=await app.graphToPrompt();
    const graph=packet.output;
    if(action===separate){
        const spec=JSON.parse(graph[String(node.id)].inputs.manifest);
        const chosen=new Set(spec.selected||[]);
        const shots=single?[{id:single.shot,take:Number(single.label.slice(1))}]:
            spec.shots.filter(s=>chosen.has(s.id)).map(s=>({id:s.id,take:s.take||0}));
        if(!shots.length)throw Error("请先在「勾选镜头」中选择需要放大的镜头。");
        const res=await api.fetchApi("/tela-director/shot-hd-plan",{method:"POST",headers:{"Content-Type":"application/json"},
            body:JSON.stringify({project:spec.project,shots})});
        if(!res.ok)throw Error([404,405].includes(res.status)?"请重启 ComfyUI 后端并刷新网页，以加载单镜高清功能。":await res.text());
        const rows=await res.json();
        const request=JSON.stringify({project:spec.project,shots:rows.map(({id,take})=>({id,take}))});
        packet.output={[String(node.id)]:{class_type:"TelaDirectorShotHD",inputs:{request}}};
        return {rows,packet};
    }
    const users=Object.entries(graph).filter(([,n])=>n.class_type==="TelaEpisodeDirectorV2"&&String(n.inputs.plan?.[0])===String(node.id));
    if(users.length!==1)throw Error("请把此导演台连接到一个启用的 #3 执行节点。");
    const [id,target]=users[0], keep=new Set();
    function include(key){
        if(keep.has(key)||!graph[key])return;
        keep.add(key);
        for(const input of Object.values(graph[key].inputs))if(Array.isArray(input))include(String(input[0]));
    }
    include(id);
    for(const [key,n] of Object.entries(graph)){
        if(n.class_type==="PreviewAny"&&Object.values(n.inputs).some(x=>Array.isArray(x)&&String(x[0])===id))include(key);
    }
    packet.output=Object.fromEntries([...keep].map(key=>[key,structuredClone(graph[key])]));
    const runner=packet.output[id].inputs,manifest=packet.output[String(node.id)].inputs;
    const {plan,lora_stack,options:optionsLink,action:oldAction,...settings}=runner;
    const loras=[],seen=new Set();
    for(let link=lora_stack;link;){
        const upstream=graph[link[0]];
        if(seen.has(link[0])||upstream?.class_type!=="MieTelaAddLoRA")throw Error("无法读取执行节点连接的 LoRA 配置。");
        seen.add(link[0]);
        const {lora,strength,apply_mode,stack,extra_loras="[]"}=upstream.inputs;
        if([lora,strength,apply_mode].some(Array.isArray))throw Error("预览需要 LoRA 节点的实际参数值。");
        loras.unshift({lora,strength,apply_mode,extra_loras});link=stack;
    }
    const option_nodes=[],seenOpts=new Set();
    for(let link=optionsLink;link;){
        const upstream=graph[link[0]];
        if(seenOpts.has(link[0])||!upstream)throw Error("无法读取执行节点连接的 Options 配置。");
        seenOpts.add(link[0]);
        const {options:prevOpt,...rawInputs}=upstream.inputs||{};
        if(Object.values(rawInputs).some(Array.isArray))throw Error("预览需要 Options 节点链上的实际参数值（暂不支持嵌套动态连线）。");
        option_nodes.unshift({class_type:upstream.class_type,inputs:rawInputs});
        link=prevOpt;
    }
    const spec=JSON.parse(manifest.manifest);
    if(action==="只重做当前镜"){
        const current=spec.shots.find(s=>s.id===spec.active);
        if(!current)throw Error("请先选择当前镜头。");
        const parent=spec.shots.find(s=>s.id===current.source);
        if(current.mode==="continue"&&current.source_version==="selected"&&parent?.take)current.source_version=parent.take;
        spec.shots=[current];spec.selected=[current.id];
    }
    manifest.manifest=JSON.stringify(spec);
    // Both exports use the same take list. Only the queued action selects the encoder.
    const planAction=action===hd?original:action;
    const res=await api.fetchApi("/tela-director/quick-plan",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({manifest:manifest.manifest,action:planAction,settings,loras,option_nodes})});
    if(!res.ok)throw Error([404,405].includes(res.status)?"请先保存当前故事，再重启 ComfyUI 后端并刷新页面，以加载时间轴执行预览。":await res.text());
    const rows=await res.json();
    spec._director_confirmed=rows;
    manifest.manifest=JSON.stringify(spec);runner.action=action;
    return {rows,packet};
}

const jobs=new WeakMap();
const displayJob=new WeakMap();

export async function queueRefinish(node,project,shot,version,overrides){
    const packet=await app.graphToPrompt();
    const users=Object.entries(packet.output).filter(([,n])=>n.class_type==="TelaEpisodeDirectorV2"&&String(n.inputs.plan?.[0])===String(node.id));
    if(users.length!==1)throw Error("请连接一个启用的 #3 执行节点。");
    const [id,runner]=users[0];
    const {color_match,flow_transition,transition_frames}=runner.inputs;
    const options={color_match,flow_transition,transition_frames,...overrides};
    if(![true,false,"fade"].includes(options.color_match)||typeof options.flow_transition!=="boolean"||
       !Number.isInteger(options.transition_frames))throw Error("请在 #3 设置实际接缝参数，或在本镜指定。");
    const request=JSON.stringify({project,shot,version,options});
    // Only enqueue the postprocessor. No model, LoRA or sampler branch.
    packet.output={[id]:{class_type:"TelaDirectorRefinish",inputs:{request}}};
    const result=await api.queuePrompt(0,packet);
    if(!result?.prompt_id)throw Error("未收到任务编号，请先核对队列。");
    const job={project,label:shot+" · 重新处理接缝",state:"已排队",paint:()=>{},refinish:true};
    jobs.set(node,job);activeJobs.set(result.prompt_id,job);
    displayJob.get(node)?.(job);
}

export async function queueFaceFix(node,project,shot,version,opts){
    const packet=await app.graphToPrompt();
    const graph=packet.output;
    const users=Object.entries(graph).filter(([,n])=>n.class_type==="TelaEpisodeDirectorV2"&&String(n.inputs.plan?.[0])===String(node.id));
    if(users.length!==1)throw Error("请连接一个启用的 #3 执行节点。");
    const [id,runner]=users[0];
    const inp=runner.inputs;
    const models={
        checkpoint:inp.checkpoint,text_encoder:inp.text_encoder,
        video_vae:inp.video_vae,audio_vae:inp.audio_vae,
        plato_key:inp.plato_key||"none",
    };
    const loras=[],seen=new Set();
    for(let link=inp.lora_stack;link;){
        const upstream=graph[link[0]];
        if(seen.has(link[0])||upstream?.class_type!=="MieTelaAddLoRA")throw Error("无法读取执行节点连接的 LoRA 配置。");
        seen.add(link[0]);
        const {lora,strength,apply_mode,stack,extra_loras="[]"}=upstream.inputs;
        if([lora,strength,apply_mode].some(Array.isArray))throw Error("修脸需要 LoRA 节点的实际参数值。");
        loras.unshift({lora,strength,apply_mode,extra_loras});link=stack;
    }
    const request=JSON.stringify({project,shot,version,...opts,models,loras});
    packet.output={[id]:{class_type:"TelaDirectorFaceFix",inputs:{request}}};
    const result=await api.queuePrompt(0,packet);
    if(!result?.prompt_id)throw Error("未收到任务编号，请先核对队列。");
    const job={project,label:shot+" · 局部修脸 FaceFix",state:"已排队",paint:()=>{},facefix:true};
    jobs.set(node,job);activeJobs.set(result.prompt_id,job);
    displayJob.get(node)?.(job);
}

const activeJobs=new Map();
for(const type of ["execution_start","execution_success","execution_error","execution_interrupted","tela-director.sampling","tela-director.stage"]){
    api.addEventListener(type,event=>{
        const data=event.detail||{},job=activeJobs.get(data.prompt_id);
        if(!job)return;
        if(type==="tela-director.stage"){
            if(data.stage.startsWith("已保存"))job.saved=data.stage;
            job.state=data.stage+(data.shot?" · "+data.shot:"");
            job.stage=data.total>1?" · "+data.done+"/"+data.total+" 项已处理":"";
            job.progress=null;
        }else if(type==="tela-director.sampling"){
            if(job.state==="执行中"||job.state==="生成镜头"||job.state.startsWith("生成镜头 · ")){
                job.progress=data.max>0?Math.max(0,Math.min(1,data.value/data.max)):null;
            }
        }else if(type==="execution_start")job.state="正在准备";
        else{
            job.state=type==="execution_success"?(job.saved||"完成"):type==="execution_interrupted"?"已中断":"失败 · "+(data.exception_message||"请查看队列");
            job.progress=null;job.stage="";
            activeJobs.delete(data.prompt_id);
        }
        job.paint();
    });
}

export function quickActions(panel,toolbar,node,doc){
    const buttons=el("div");buttons.className="quick-actions";toolbar.after(buttons);
    const summary=el("div");summary.className="quick-summary";summary.setAttribute("role","status");
    const initial="当前镜 "+doc.active+"　·　整集 "+doc.shots.length+" 镜";
    buttons.after(summary);summary.textContent=initial;
    const task=el("div");task.className="quick-task";task.setAttribute("role","status");task.hidden=true;summary.after(task);
    function showJob(job){
        job.paint=()=>{
            task.hidden=false;task.textContent=job.label+" · "+job.state+(job.stage||"");
            if(job.progress!=null||job.state==="执行中"||job.state.startsWith("生成镜头")||job.state==="正在准备"){
                const bar=el("progress");bar.max=1;if(job.progress!=null)bar.value=job.progress;
                task.append(bar,el("span",job.progress==null?"等待采样进度":Math.round(job.progress*100)+"%"));
            }
        };
        job.paint();
    }
    displayJob.set(node,job=>{if(job.project===doc.project)showJob(job);});
    const previous=jobs.get(node);
    if(previous?.project===doc.project)showJob(previous);
    else reconnect().catch(()=>{});
    async function reconnect(){
        const response=await api.fetchApi("/queue",{cache:"no-store"});
        if(!response.ok)return;
        const queue=await response.json();
        if(!panel.isConnected||jobs.get(node)?.project===doc.project)return;
        for(const [state,entries] of [["执行中",queue.queue_running],["已排队",queue.queue_pending]]){
            for(const [,id,graph] of entries||[]){
                const source=graph?.[String(node.id)];
                const entry=Object.values(graph||{}).find(n=>["TelaDirectorRefinish","TelaDirectorShotHD","TelaDirectorFaceFix"].includes(n.class_type));
                if(entry){
                    const data=JSON.parse(entry.inputs.request);
                    if(data.project===doc.project){
                        const suffix=entry.class_type==="TelaDirectorFaceFix"?" · 局部修脸 FaceFix":entry.class_type==="TelaDirectorRefinish"?" · 重新处理接缝":"";
                        const job={project:doc.project,label:data.shot?(data.shot+suffix):"单镜高清放大",state};
                        jobs.set(node,job);activeJobs.set(id,job);showJob(job);return;
                    }
                    continue;
                }
                const runner=Object.values(graph||{}).find(n=>n.class_type==="TelaEpisodeDirectorV2"&&String(n.inputs.plan?.[0])===String(node.id));
                if(!runner||!source?.inputs.manifest)continue;
                let plan;
                try{plan=JSON.parse(source.inputs.manifest);}catch{continue;}
                if(plan.project!==doc.project)continue;
                const action=[...actions,...exportsList].find(([,value])=>value===runner.inputs.action)?.[0]||runner.inputs.action;
                const label=runner.inputs.action==="只重做当前镜"?action+" · "+plan.active:action;
                const job={project:doc.project,label,state};
                jobs.set(node,job);activeJobs.set(id,job);showJob(job);
                return;
            }
        }
    }
    let revision=0;
    const pendingRow=r=>["生成","拼接","放大"].includes(r.operation);
    function shortlist(rows){
        return rows.filter(pendingRow).map(r=>r.id).join(" → ")||"没有需要执行的镜头";
    }
    async function preview(label,action,single){
        const d=el("dialog");d.className="quick-dialog";d.setAttribute("aria-label",label);
        const head=el("header"),body=el("section"),foot=el("footer"),close=el("button","取消"),send=el("button","确认提交");
        close.type=send.type="button";send.disabled=true;close.onclick=()=>d.close();
        head.append(el("h2",label));body.textContent="正在核对本次范围、来源和磁盘版本…";
        foot.append(close,send);d.append(head,body,foot);panel.append(d);d.onclose=()=>d.remove();d.showModal();
        try{
            const {rows,packet}=await snapshot(node,action,single);
            if(!d.open||!d.isConnected)return;
            body.replaceChildren();
            const pending=rows.filter(pendingRow);
            head.append(el("span",pending.length+" 镜"));
            const scope=action===separate?"使用 RelayVSR 逐镜导出独立的 shot_2x.mp4，不拼接。已有高清版本会跳过。":action==="只重做当前镜"?"按当前编辑镜头生成新版":action===hd?"按整集顺序将已有母版宽高各放大 2 倍，另存高清成片。需要 RelayVSR 模型，不重新生成镜头。":action===original?"按整集顺序以原尺寸拼接已有版本":"按整集检查，锁定版本和参数一致的最新版直接沿用";
            body.append(el("p",scope));
            for(const r of rows){
                const line=el("div");line.className="quick-row";line.dataset.op=r.operation;
                line.append(el("strong",r.id+" · "+(r.title||"未命名")),el("span",r.operation+" "+r.version));
                if(r.size)line.append(el("small",r.size));
                if(r.parent)line.append(el("small","来源 "+r.parent.join("/")));
                body.append(line);
            }
            summary.textContent=label+" · "+shortlist(rows);
            if(!pending.length){send.hidden=true;close.textContent="关闭";body.append(el("p",action===separate?"已有高清版本，无需重复放大。":"没有需要执行的镜头。"));return;}
            send.disabled=false;
            send.onclick=async()=>{
                if(send.disabled)return;send.disabled=true;
                try{
                    const result=await api.queuePrompt(0,packet);
                    if(!result?.prompt_id)throw Error("未收到任务编号，请先核对 ComfyUI 队列。");
                    const job={project:doc.project,label,state:"已排队"};
                    jobs.set(node,job);activeJobs.set(result.prompt_id,job);showJob(job);
                    summary.textContent="已提交 · "+label+" · "+shortlist(rows);
                    d.close();
                }catch(e){body.append(el("p","提交未确认，请核对队列："+(e.message||JSON.stringify(e))));}
            };
        }catch(e){body.textContent=e.message||String(e);}
    }
    for(const [label,action] of actions){
        const b=el("button",label);b.type="button";buttons.append(b);
        let timer;
        const hint=()=>{
            clearTimeout(timer);const rev=++revision;
            if(action==="只重做当前镜"){summary.textContent=label+" · "+doc.active;return;}
            summary.textContent="正在核对待拍镜头…";
            timer=setTimeout(async()=>{
                if(!panel.isConnected||rev!==revision)return;
                try{const {rows}=await snapshot(node,action);if(rev===revision)summary.textContent="待拍 · "+shortlist(rows);}
                catch(e){if(rev===revision)summary.textContent=e.message;}
            },200);
        };
        b.onpointerenter=b.onfocus=hint;b.onclick=()=>{clearTimeout(timer);revision++;preview(label,action);};
    }
    const group=el("div"),toggle=el("button","拼接成片 ▾"),menu=el("div");
    group.className="export-picker";menu.className="export-menu";
    toggle.type="button";menu.id="director-export-options";
    toggle.setAttribute("aria-controls",menu.id);
    menu.setAttribute("role","group");menu.setAttribute("aria-label","拼接方式");
    group.append(toggle,menu);buttons.append(group);
    function expand(open){
        menu.hidden=!open;
        toggle.setAttribute("aria-expanded",String(open));
        toggle.textContent=open?"拼接成片 ▴":"拼接成片 ▾";
    }
    expand(false);
    toggle.onfocus=toggle.onpointerenter=()=>{
        revision++;
        summary.textContent="整集拼接 · "+doc.shots.map(s=>s.id).join(" → ");
    };
    toggle.onclick=()=>{toggle.focus({preventScroll:true});expand(menu.hidden);};
    for(const [label,action] of exportsList){
        const option=el("button",label);option.type="button";
        option.onclick=()=>{
            expand(false);
            toggle.focus({preventScroll:true});
            preview(label,action);
        };
        menu.append(option);
    }
    group.addEventListener("focusout",e=>{if(!group.contains(e.relatedTarget))expand(false);});
    group.onkeydown=e=>{
        if(e.key==="Escape"&&!menu.hidden){
            e.preventDefault();e.stopPropagation();expand(false);toggle.focus();
        }else if(e.key==="ArrowDown"||e.key==="ArrowUp"){
            e.preventDefault();e.stopPropagation();expand(true);
            const next=e.key==="ArrowDown"?e.target.nextElementSibling: e.target.previousElementSibling;
            const target=next?.parentElement===menu?next:e.key==="ArrowDown"?menu.firstElementChild:menu.lastElementChild;
            target.focus();
        }
    };
    return item=>preview("单镜高清放大 · RelayVSR 2×",separate,item);
}
