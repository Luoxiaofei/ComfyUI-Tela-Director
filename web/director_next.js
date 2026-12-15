import { pick } from "./director_cards.js";
import { mediaUrl } from "./director_media.js";
import { compile } from "./director_slots.js";

const recipes={action:"接着动作拍",close:"切角色近景",scene:"换场景",anchors:"首尾帧"};
const leaf=path=>path.split(/[\\/]/).pop();
const sceneName=path=>/(?:scene|background|landscape|场景|环境|背景)/i.test(leaf(path));
function node(tag,text){
    const n=document.createElement(tag);if(text)n.textContent=text;return n;
}
function refs(doc,shot,key){
    const owner=shot[key]==null?doc.shared:shot;
    return owner[key].map((path,i)=>({path,id:owner[key+"_ids"][i]}));
}
function setRefs(shot,key,items){
    shot[key]=items.map(x=>x.path);shot[key+"_ids"]=items.map(x=>x.id);
}
function words(path){
    return leaf(path).toLowerCase().replace(/\.[^.]+$/,"").split(/[\s_.-]+/).filter(w=>w.length>1);
}
function voiceMatches(picture,voice){
    return words(picture.path).some(w=>words(voice.path).includes(w));
}
function matchingVoice(picture,voices){
    if(!picture)return "";
    const hits=voices.filter(v=>voiceMatches(picture,v));
    return hits.length===1?hits[0].id:(voices.length===1?voices[0].id:"");
}

export function nextShotDialog(host,doc,parent,versions,makeShot,finish){
    const d=node("dialog");d.className="next-shot-dialog";d.setAttribute("aria-label","下一镜");
    const head=node("header");head.append(node("h2","下一镜"),node("span","接在 "+parent.id+" · "+(parent.title||"当前镜头")+" 后"));
    const tabs=node("nav"),body=node("section"),foot=node("footer"),message=node("span");
    const cancel=node("button","取消"),create=node("button","创建下一镜");cancel.onclick=()=>d.close();
    foot.append(message,cancel,create);d.append(head,tabs,body,foot);host.append(d);d.onclose=()=>d.remove();
    const pictures=refs(doc,parent,"pictures"),voices=refs(doc,parent,"voices");
    const isScene=x=>x.id===parent.scene_ref_id||sceneName(x.path);
    const characters=pictures.filter(x=>!isScene(x)),scenes=pictures.filter(isScene);
    let kind="action",actor=characters[0]||null,voice=matchingVoice(actor,voices);
    let background=scenes[0]||null,newScene=null,opening=parent.ending||"",ending="";
    const keepByDefault=scenes.length?characters:characters.filter(x=>voices.some(v=>voiceMatches(x,v)));
    const selectedPics=new Set(keepByDefault.map(x=>x.id)),anchorPics=new Set(pictures.map(x=>x.id));
    let source=String(parent.take||versions[parent.id]?.[0]||"selected");
    let inheritOverride=null;
    const findAsset=(path,items)=>items.find(x=>x.path===path)||{path,id:crypto.randomUUID()};
    function choice(label,options,value,change){
        const box=node("label"),sel=node("select");sel.setAttribute("aria-label",label);box.append(node("span",label),sel);
        options.forEach(([id,t])=>{const o=node("option",t);o.value=id;sel.append(o);});
        sel.value=value;sel.onchange=()=>{change(sel.value);paint();};body.append(box);
    }
    function imageField(title,path,change){
        const b=node("button");b.className="next-image";b.title=title;b.append(node("strong",title));
        if(path){const im=node("img");im.src=mediaUrl("input",path);im.alt=leaf(path);b.append(im);}
        b.append(node("span",path?leaf(path):"选择图片…"));
        b.onclick=()=>pick(d,"image",title,path,p=>{change(p);paint();});body.append(b);
    }
    function checks(label,items,ids){
        const list=node("fieldset");list.append(node("legend",label));
        for(const item of items){
            const l=node("label"),c=node("input");c.type="checkbox";c.checked=ids.has(item.id);
            c.onchange=()=>{if(c.checked)ids.add(item.id);else ids.delete(item.id);paint();};
            l.append(c,document.createTextNode(leaf(item.path)));list.append(l);
        }
        if(items.length)body.append(list);
    }
    function build(){
        const shot=makeShot();shot.title=recipes[kind];
        shot.inherit_prompt=inheritOverride??(kind!=="scene"&&parent.inherit_prompt!==false);
        if(kind==="action"||kind==="anchors"){
            shot.scene_ref_id=parent.scene_ref_id;
            for(const key of ["pictures","voices"]){
                if(parent[key]!=null)setRefs(shot,key,refs(doc,parent,key));
            }
        }
        if(kind==="action"){shot.mode="continue";shot.source=parent.id;shot.source_version=source==="selected"?source:Number(source);}
        if(kind==="anchors"){
            shot.mode="keyframes";shot.opening=opening;shot.ending=ending;
            if(anchorPics.size!==pictures.length)setRefs(shot,"pictures",pictures.filter(x=>anchorPics.has(x.id)));
        }
        if(kind==="scene"){
            shot.scene_ref_id=newScene?.id;
            const kept=pictures.filter(x=>selectedPics.has(x.id)&&x.path!==newScene?.path);
            setRefs(shot,"pictures",newScene?[...kept,newScene]:kept);
            if(parent.voices!=null)setRefs(shot,"voices",voices);
        }
        if(kind==="close"){
            shot.scene_ref_id=background?.id;
            const chosen=[actor,background].filter((x,i,a)=>x&&a.findIndex(y=>y?.id===x.id)===i);
            setRefs(shot,"pictures",chosen);setRefs(shot,"voices",voices.filter(x=>x.id===voice));
            if(actor){
                shot.title="角色近景 · "+leaf(actor.path).replace(/\.[^.]+$/,"");
                shot.local_prompt="Cut to a close-up of the character in <Picture 1>."+(chosen.length>1?" Keep the setting from <Picture 2>.":"")+(voice?" Use <Audio 1> for the character’s voice.":"");
            }
        }
        return shot;
    }
    function paint(){
        body.replaceChildren();
        for(const b of tabs.children)b.setAttribute("aria-pressed",String(b.dataset.kind===kind));
        if(kind==="action"){
            const takes=[...new Set([...(versions[parent.id]||[]),...(parent.take?[parent.take]:[])])];
            choice("续拍来源 · "+parent.id,[["selected","跟随本轮采用版本"],...takes.map(v=>[String(v),"v"+String(v).padStart(4,"0")])],source,v=>source=v);
            body.append(node("p","沿用上一镜的参考图与音色，由来源最后 22 帧接拍。"));
        }else if(kind==="close"){
            choice("角色参考图",[["","请选择"],...pictures.map(x=>[x.id,leaf(x.path)]),...(actor&&!pictures.some(x=>x.id===actor.id)?[[actor.id,leaf(actor.path)]]:[])],actor?.id||"",v=>{actor=pictures.find(x=>x.id===v)||null;voice=matchingVoice(actor,voices);});
            imageField("角色图",actor?.path,p=>{actor=findAsset(p,pictures);voice=matchingVoice(actor,voices);});
            choice("当前场景",[["","不用场景图"],...pictures.filter(x=>x.id!==actor?.id).map(x=>[x.id,leaf(x.path)])],background?.id||"",v=>background=pictures.find(x=>x.id===v)||null);
            choice("角色音色",[["","不引用音色"],...voices.map(x=>[x.id,leaf(x.path)])],voice,v=>voice=v);
        }else if(kind==="scene"){
            imageField("新场景",newScene?.path,p=>newScene=findAsset(p,pictures));
            checks("继续使用的角色 / 参考图",pictures,selectedPics);
        }else{
            imageField("首帧",opening,p=>opening=p);imageField("尾帧",ending,p=>ending=p);
            checks("本镜参考图",pictures,anchorPics);
        }
        const shot=build(), inherited=node("label"),toggle=node("input");toggle.type="checkbox";toggle.checked=shot.inherit_prompt;
        toggle.onchange=()=>{inheritOverride=toggle.checked;paint();};
        inherited.className="next-inherit";inherited.append(toggle,document.createTextNode("继承公共提示词"));body.append(inherited);
        const test={...doc,shared:structuredClone(doc.shared),shots:[shot]};compile(test);
        const count=(shot.pictures??doc.shared.pictures).length+Number(!!shot.opening)+Number(!!shot.ending);
        if(shot.prompt_issues?.length && inheritOverride===null){
            inheritOverride=false;
            paint();
            message.textContent+=" · 公共提示词含未选素材，本镜已关闭继承";
            return;
        }
        const problem=kind==="scene"&&!newScene?"请选择新场景图":kind==="close"&&!actor?"请选择角色图":kind==="anchors"&&!(opening&&ending)?"请选择首帧和尾帧":count>9?"最多 9 张图，请减少参考图":shot.prompt_issues?.length?"公共提示词缺少引用 "+shot.prompt_issues.map(x=>x.token).join("、")+"，可调整素材或关闭继承":"";
        create.disabled=!!problem;message.textContent=problem||count+" 张图片 · "+(shot.voices??doc.shared.voices).length+" 段音色";
    }
    for(const [key,label] of Object.entries(recipes)){
        const b=node("button",label);b.dataset.kind=key;b.onclick=()=>{kind=key;inheritOverride=null;paint();};tabs.append(b);
    }
    create.onclick=()=>{if(!create.disabled){const shot=build();d.close();finish(shot);}};
    paint();d.showModal();
}

