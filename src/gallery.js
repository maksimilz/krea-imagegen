import { getContext } from "../../../../extensions.js";
import { showMoreMessages } from "../../../../../script.js";
import { frames } from "./visualMemory.js";
import { el, row, button, panel, editor, localImage } from "./visualUi.js";

function changeList(ctx,key,path) {
    const list = new Set(ctx.chatMetadata[key] || []);
    if (list.has(path)) list.delete(path);
    else list.add(path);
    ctx.chatMetadata[key] = [...list];
    ctx.saveMetadataDebounced();
}
export function refreshBlur() {
    const hidden = new Set(getContext().chatMetadata?.krea_hidden || []);
    for (const img of document.querySelectorAll('#chat img[alt="KreaInline"]')) {
        img.classList.toggle("kv-blur",hidden.has(img.getAttribute("src")));
    }
}

export function toggleBlur(img) {
    const ctx = getContext();
    if (!ctx.chatId || !img?.getAttribute("src")) return;
    changeList(ctx,"krea_hidden",img.getAttribute("src"));
    refreshBlur();
}

export function gallery(path, regenerate) {
    const view = panel("Галерея чата");
    if (!view) return;
    const {ctx,body,modal,footer,valid} = view;
    const all = frames(ctx.chat).filter(f => localImage(f.path));
    const starred = f => ctx.chatMetadata.krea_stars?.includes(f.path);
    let favorites = false;
    let selected = all.find(f => f.path === path);
    let compare = null;
    let page = 0;
    let query = "";
    const size = 24;
    function draw() {
        if (!valid()) return modal.close();
        body.replaceChildren();
        footer.replaceChildren();
        const items = all.filter(f => (!favorites || starred(f)) &&
            [f.prompt,f.style,f.scene].join(" ").toLowerCase().includes(query.toLowerCase()));
        const pos = items.indexOf(selected);
        function step(delta) {
            selected = items[(pos + delta + items.length) % items.length];
            draw();
        }
        modal.onkeydown = e => {
            if (pos < 0 || !["ArrowLeft","ArrowRight"].includes(e.key)) return;
            e.preventDefault();
            step(e.key === "ArrowLeft" ? -1 : 1);
        };
        if (pos >= 0) {
            page = Math.floor(pos/size);
            const f = selected;
            const nav = row(body);
            button(nav,"К сетке",() => { selected=null; draw(); });
            button(nav,"←",() => step(-1));
            el("span",nav,(pos+1)+" / "+items.length);
            button(nav,"→",() => step(1));
            const photos = el("div",body,"","kv-photos");
            if (compare && compare.path !== f.path) {
                const ref = el("img",photos,"","kv-photo");
                ref.src = localImage(compare.path);
                ref.alt = "Закреплённый кадр";
                ref.classList.toggle("kv-blur",!!ctx.chatMetadata.krea_hidden?.includes(compare.path));
            }
            const photo = el("img",photos,"","kv-photo");
            photo.tabIndex = -1;
            photo.focus({preventScroll:true});
            photo.alt="Кадр из сообщения №"+f.index;
            photo.src=localImage(f.path);
            const hidden = ctx.chatMetadata.krea_hidden?.includes(f.path);
            photo.classList.toggle("kv-blur",!!hidden);
            button(nav,compare ? "Убрать сравнение" : "Сравнить",() => {
                compare = compare ? null : f;
                if (compare && items.length > 1) step(1);
                else draw();
            });
            button(nav,hidden ? "Показать" : "Размыть",() => {
                if (!valid()) return modal.close();
                changeList(ctx,"krea_hidden",f.path);
                refreshBlur();
                draw();
            });
            el("small",body,[f.style,f.scene].filter(Boolean).join(" · "));
            el("p",body,f.prompt);
            button(footer,starred(f) ? "★ В избранном" : "☆ В избранное",() => {
                if (!valid()) return modal.close();
                changeList(ctx,"krea_stars",f.path);
                draw();
            });
            button(footer,"К сообщению",async () => {
                if (!valid()) return modal.close();
                const index = ctx.chat.findIndex(m => m.mes?.includes('id="'+f.id+'"'));
                if (index < 0) return alert("Сообщение изменилось.");
                const first = Number(document.querySelector("#chat .mes[mesid]")?.getAttribute("mesid") ?? ctx.chat.length);
                if (first > index) await showMoreMessages(first-index);
                modal.close();
                document.getElementById(f.id)?.scrollIntoView({block:"center"});
            });
            button(footer,"Внешность из кадра",() => { if (valid()) editor(f); });
            if (regenerate && f.rawPrompt) button(footer,"Вариант в стиле чата",() => {
                if (!valid()) return modal.close();
                const msgIndex = ctx.chat.findIndex(m => m.mes?.includes('id="'+f.id+'"'));
                const message = ctx.chat[msgIndex];
                if (!message?.extra?.krea_history?.[f.id]?.includes(f.path)) return alert("Кадр больше не доступен.");
                modal.close();
                regenerate({message, msgIndex, placeholderId:f.id, rawPrompt:f.rawPrompt,
                    prompt:f.rawPrompt, width:f.width, height:f.height});
            });
            button(footer,"Копировать промпт",async () => {
                try { await navigator.clipboard.writeText(f.prompt); }
                catch { window.prompt("Скопируй промпт",f.prompt); }
            });
            const a = el("a",footer,"Скачать");
            a.href=photo.src;
            a.download="";
            return;
        }
        selected=null;
        const nav = row(body);
        button(nav,"Все · "+all.length,() => { favorites=false; page=0; draw(); },!favorites);
        button(nav,"★ Избранное",() => { favorites=true; page=0; draw(); },favorites);
        const search = el("input",nav,"","text_pole");
        search.placeholder="Промпт, стиль или сцена";
        search.type="search";
        search.value=query;
        search.oninput=() => {
            query=search.value;
            page=0;
            draw();
            body.querySelector("input").focus();
        };
        const grid = el("div",body,"","kv-grid");
        const pages=Math.max(1,Math.ceil(items.length/size));
        page=Math.min(page,pages-1);
        if (!items.length) el("p",body,all.length ? "Нет подходящих кадров." : "В активной ветке пока нет изображений Krea.");
        for (const f of items.slice(page*size,(page+1)*size)) {
            const tile=button(grid,"",() => { selected=f; draw(); });
            const img=el("img",tile);
            img.loading="lazy";
            img.alt="Кадр №"+f.index;
            img.src=localImage(f.path);
            img.classList.toggle("kv-blur",!!ctx.chatMetadata.krea_hidden?.includes(f.path));
            el("span",tile,(starred(f) ? "★ " : "")+"№"+f.index);
            tile.title=f.prompt;
        }
        if (page) button(footer,"← Назад",() => { page--; draw(); });
        el("span",footer,(page+1)+" / "+pages);
        if (page+1<pages) button(footer,"Далее →",() => { page++; draw(); });
    }
    draw();
}
