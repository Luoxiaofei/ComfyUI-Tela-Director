import { api } from "../../scripts/api.js";

export function mediaUrl(type, path) {
    const parts = path.replaceAll("\\", "/").split("/");
    const filename = parts.pop();
    return api.apiURL("/view?" + new URLSearchParams({type, filename, subfolder: parts.join("/")}));
}

function takeUrl(doc, shot, versions) {
    const version = shot.take || versions[shot.id]?.[0];
    if (!version) return null;
    const label = "v" + String(version).padStart(4, "0");
    const path = ["Tela_Director", doc.project, "shots", shot.id, label, "shot.mp4"].join("/");
    return {label, url: mediaUrl("output", path)};
}

export function timelineMedia(track, doc, versions) {
    const observer = new IntersectionObserver(entries => {
        for (const {target, isIntersecting} of entries) {
            if (!isIntersecting) continue;
            observer.unobserve(target);
            target.src = target.dataset.src;
        }
    }, {root: track});
    return {
        add(button, shot) {
            const take = takeUrl(doc, shot, versions);
            const path = shot.opening || shot.ending || (shot.pictures ?? doc.shared?.pictures)?.[0];
            const thumb = document.createElement(take ? "video" : path ? "img" : "span");
            thumb.className = "shot-thumb";
            if (take) {
                thumb.muted = true;
                thumb.playsInline = true;
                thumb.preload = "auto";
                thumb.dataset.src = take.url + "#t=0.04";
                observer.observe(thumb);
                thumb.title = "已生成 " + take.label;
            } else if (path) {
                thumb.src = mediaUrl("input", path);
                thumb.loading = "lazy";
                thumb.alt = shot.opening ? "计划首帧" : shot.ending ? "计划尾帧" : "参考图";
            } else thumb.textContent = "暂无画面";
            thumb.onerror = () => thumb.replaceWith(document.createTextNode("预览不可用 "));
            const wrap = button.querySelector(".shot-thumb-wrap");
            if (wrap) wrap.prepend(thumb);
            else button.prepend(thumb);
        },
        dispose() { observer.disconnect(); }
    };
}

export function shotMedia(editor, doc, shot, versions) {
    const box = document.createElement("section");
    box.className = "shot-media";
    editor.append(box);
    function caption(parent, text) {
        const label = document.createElement("div");
        label.className = "media-label";
        label.textContent = text;
        parent.append(label);
    }
    const take = takeUrl(doc, shot, versions);
    caption(box, shot.id + " · " + (take ? "已生成 " + take.label : "暂无已生成版本"));
    if (take) {
        const video = document.createElement("video");
        video.controls = true;
        video.playsInline = true;
        video.preload = "metadata";
        video.src = take.url;
        video.onerror = () => caption(box, "视频读取失败，请刷新版本或检查 shot.mp4。");
        box.append(video);
    }
    const gallery = document.createElement("div");
    gallery.className = "shot-gallery";
    box.append(gallery);
    const pictures = [
        ...(shot.opening ? [[shot.opening, "首帧"]] : []),
        ...(shot.pictures ?? doc.shared?.pictures ?? []).map(path => [path, "参考图"]),
        ...(shot.ending ? [[shot.ending, "尾帧"]] : [])
    ];
    for (const [index, [path, role]] of pictures.entries()) {
        const card = document.createElement("a");
        card.href = mediaUrl("input", path);
        card.target = "_blank";
        card.rel = "noopener";
        card.title = path;
        const image = document.createElement("img");
        image.loading = "lazy";
        image.src = card.href;
        image.alt = path.split(/[\\/]/).pop();
        card.append(image);
        caption(card, "<Picture " + (index + 1) + "> " + role);
        gallery.append(card);
    }
    for (const [index, path] of (shot.voices ?? doc.shared?.voices ?? []).entries()) {
        const row = document.createElement("div");
        row.className = "shot-voice";
        caption(row, "<Audio " + (index + 1) + "> " + path.split(/[\\/]/).pop());
        const audio = document.createElement("audio");
        audio.src = mediaUrl("input", path);
        audio.controls = true;
        audio.preload = "none";
        row.append(audio);
        box.append(row);
    }
}

export function sharedImages(parent, paths) {
    const gallery = document.createElement("div");
    gallery.className = "shot-gallery";
    for (const path of paths) {
        const link = document.createElement("a");
        link.href = mediaUrl("input", path);
        link.target = "_blank";
        link.rel = "noopener";
        const image = document.createElement("img");
        image.src = link.href;
        image.loading = "lazy";
        image.alt = path.split(/[\\/]/).pop();
        link.append(image, document.createTextNode(image.alt));
        gallery.append(link);
    }
    parent.append(gallery);
}

