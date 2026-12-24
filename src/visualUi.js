import { getContext } from "../../../../extensions.js";
import { user_avatar, getUserAvatar } from "../../../../personas.js";
import { saveSettingsDebounced } from "../../../../../script.js";
import { getSettings } from "./utils.js";
import { library, latestScene, scope } from "./visualMemory.js";
import { requestFill, mergeFill, requestOutfits } from "./visualFill.js";
import { createWardrobePreview } from "./wardrobePreview.js";
export { el, row, button, panel, editor, localImage };

function el(tag, parent, text, cls) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    parent?.append(node);
    return node;
}
const row = parent => el("div", parent, "", "kv-row");
function button(parent, text, run, active = false) {
    const b = el("button", parent, text, active ? "kv-active" : "");
    b.type = "button";
    b.onclick = run;
    return b;
}
function field(parent, label, obj, key, multi = false, hint = "") {
    const wrap = el("label", parent, label, "kv-field");
    const input = el(multi ? "textarea" : "input", wrap, "", "text_pole");
    input.value = obj[key] || "";
    input.placeholder = hint;
    input.maxLength = multi ? 1600 : 140;
    input.oninput = () => obj[key] = input.value;
    return input;
}
function check(parent, label, obj, key, change) {
    const wrap = el("label", parent, "", "kv-check");
    const input = el("input", wrap);
    input.type = "checkbox";
    input.checked = !!obj[key];
    input.onchange = () => { obj[key] = input.checked; change?.(); };
    wrap.append(label);
}
function uid() {
    return Array.from(crypto.getRandomValues(new Uint32Array(3))).join("-");
}
function localImage(path) {
    try {
        const url = new URL(path, location.href);
        if (url.origin === location.origin && /^\/(?:user\/images|images|characters|User%20Avatars|thumbnail)(?:\/|$)/i.test(url.pathname)) return url.href;
    } catch { /* skip malformed chat paths */ }
    return "";
}
function panel(title) {
    const ctx = getContext();
    if (!scope(ctx) || !ctx.chatId || !ctx.chatMetadata) {
        toastr.warning("Сначала открой чат.");
        return;
    }
    const modal = el("dialog", document.body, "", "kv-modal");
    const header = row(modal);
    el("strong", header, title);
    button(header, "Закрыть", () => modal.close());
    const body = el("div", modal, "", "kv-body");
    const footer = row(modal);
    const valid = () => {
        const now = getContext();
        return modal.open && now.chatId === ctx.chatId && scope(now) === scope(ctx) && now.chatMetadata === ctx.chatMetadata;
    };
    modal.onclose = () => modal.remove();
    modal.showModal();
    return {modal,body,footer,valid,ctx};
}

async function describe(source, status, apply) {
    if (!source || status.dataset.busy) return;
    if (!confirm("Отправить изображение модели Vision из настроек Image Captioning SillyTavern? Провайдер может быть внешним и платным.")) return;
    status.dataset.busy = "1";
    status.textContent = "Получаю описание…";
    try {
        let file = source;
        if (typeof source === "string") {
            const url = localImage(source);
            if (!url) throw Error("Нет локальной картинки.");
            const response = await fetch(url, {redirect:"error"});
            if (!response.ok) throw Error("Не удалось открыть картинку.");
            file = await response.blob();
        }
        if (!/^image\/(png|jpeg|webp|avif|gif)$/i.test(file.type) || file.size > 20*1024*1024) throw Error("Нужна картинка PNG, JPEG, WebP, AVIF или GIF до 20 МБ.");
        const data = await new Promise((resolve,reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
        });
        const { getMultimodalCaption } = await import("../../../../extensions/shared.js");
        const result = await getMultimodalCaption(data, "Describe the main person's visible permanent facial features, hair, eyes, build and distinctive marks in a single concise English noun phrase suitable for a text-to-image prompt. No name, clothes, pose, setting, markup or commentary.");
        if (!result?.trim()) throw Error("Пустой ответ.");
        if (status.isConnected) apply(result.trim().slice(0,1600));
        status.textContent = "Проверь описание и нажми «Сохранить».";
    } catch (e) {
        status.textContent = "Проверь настройки Image Captioning → Multimodal. " + e.message;
    } finally { delete status.dataset.busy; }
}

function editor(frame) {
    const view = panel("Визуальная память");
    if (!view) return;
    const {modal,body,footer,ctx,valid} = view;
    const preview = createWardrobePreview(modal,valid,{el,row,button},scope(ctx));
    const avatar = user_avatar;
    const draft = structuredClone(library(getSettings(),ctx));
    const {owner,persona,people,book,state} = draft;
    book.npcs ??= [];
    book.lore ??= [];
    state.worn ??= {};
    state.autoScene ??= true;
    const user = people.find(p => p.id === persona);
    const hero = people.find(p => p.id === owner);
    let selected = hero || user;
    const suggestions = new Map();
    let tab = 0;
    const tools = el("div",modal,"","kv-fill");
    modal.insertBefore(tools,body);
    const actions = row(tools);
    const fillAll = button(actions,"✦ Заполнить с ИИ",() => fillMemory(null),true);
    const fillOne = button(actions,"Только профиль",() => fillMemory(selected));
    const info = el("small",tools,"Один запрос к чат-модели · карточка, персона и до 12 сообщений. Заполненные поля сохранятся.");

    async function fillMemory(target, ideas = null) {
        if (!valid() || avatar !== user_avatar) return;
        if (ideas && !target.name?.trim()) {
            info.textContent = "Сначала укажи имя NPC.";
            return;
        }
        if (!ideas && target?.disabled) {
            info.textContent = "Сначала включи этот профиль.";
            return;
        }
        if (document.body.dataset.generating === "true" || body.querySelector('[data-busy]')) {
            info.textContent = "Дождись завершения текущего запроса.";
            return;
        }
        if (typeof ctx.generateRaw !== "function") {
            info.textContent = "Эта версия SillyTavern не поддерживает generateRaw.";
            return;
        }
        fillAll.disabled = fillOne.disabled = body.inert = footer.inert = true;
        info.textContent = ideas ? "Подбираю наряды для " + target.name + "…" : "Читаю карточку и последние сообщения…";
        try {
            const data = ideas ? await requestOutfits(ctx,target,{
                wish:ideas.wish, previous:ideas.items,
                scene:state.pin || latestScene(ctx.chat) || state.initialScene,
            }) : await requestFill(ctx,people,target);
            if (!valid() || avatar !== user_avatar) {
                info.textContent = "Чат или персона изменились. Ответ не применён.";
                return;
            }
            if (ideas) {
                ideas.items = data.map(o => ({...o,id:uid()}));
                draw();
                body.querySelector(".kv-ideas")?.scrollIntoView({block:"start"});
                info.textContent = "Выбери понравившиеся наряды, добавь в гардероб и нажми «Сохранить».";
                return;
            }
            const changed = mergeFill(draft,data,target,uid);
            if (changed.length) {
                draw();
                info.textContent = "Обновлено: " + changed.join(", ") + ". Проверь поля и нажми «Сохранить». Примерки сохраняются отдельно.";
            } else info.textContent = "Новых данных нет. Заполненные поля оставлены без изменений.";
        } catch (error) {
            info.textContent = "Не удалось заполнить. " + String(error.message || error).slice(0,200);
        } finally {
            fillAll.disabled = fillOne.disabled = body.inert = footer.inert = false;
        }
    }
    check(footer, "Включить в этом чате", state, "enabled");
    button(footer, "Сохранить", () => {
        if (!valid() || avatar !== user_avatar) return alert("Чат или персона изменились. Открой настройки заново.");
        if (book.npcs.some(p => !p.name?.trim()) || book.lore.some(l => (!l.always && !l.keys?.trim()) || !l.text?.trim())) {
            return alert("Заполни имена NPC, ключи и описания лорбука или удали пустые записи.");
        }
        const db = getSettings().visualLibrary ??= {};
        if (hero) book.hero = hero;
        db[owner] = book;
        db[persona] = user;
        ctx.chatMetadata.krea_visual = state;
        saveSettingsDebounced();
        ctx.saveMetadataDebounced();
        modal.close();
    }, true);

    function draw(trial = null) {
        preview.detach();
        body.replaceChildren();
        fillOne.hidden = tab !== 0;
        fillOne.textContent = "Только " + (selected.name || "NPC");
        const tabs = row(body);
        ["Персонажи","Сцена","Лорбук"].forEach((name,i) => button(tabs,name,() => { tab=i; draw(); },i===tab));
        if (tab === 1) {
            check(body,"Запоминать сцену из тегов картинок",state,"autoScene");
            el("small",body,"Последний кадр активной ветки");
            el("p",body,latestScene(ctx.chat) || "Заметок пока нет. Они появятся, когда модель добавит атрибут scene.");
            field(body,"Начальная сцена · до первого кадра с заметкой",state,"initialScene",true);
            field(body,"Закрепить обстановку для этого чата",state,"pin",true,"Оставь пустым для автоматической смены сцены");
            return;
        }
        if (tab === 2) {
            el("small",body,"Для этой карточки или группы. Ключи ищутся в последних пяти сообщениях и текущей сцене по целым словам.");
            button(body,"+ Запись",() => { book.lore.unshift({keys:"",text:""}); draw(); });
            for (const l of book.lore) {
                const box = el("div",body,"","kv-box");
                field(box,"Ключи через запятую",l,"keys");
                field(box,"Внешний вид места или предмета",l,"text",true);
                const actions = row(box);
                check(actions,"Всегда",l,"always");
                button(actions,"Удалить",() => { book.lore.splice(book.lore.indexOf(l),1); draw(); });
            }
            return;
        }
        const choices = row(body);
        for (const p of people) button(choices,p===user ? "Я · " + p.name : p.name || "NPC",() => { selected=p; draw(); },selected===p);
        button(choices,"+ NPC",() => {
            selected = {id:"npc:"+uid(),name:"",lock:true};
            people.push(selected);
            book.npcs.push(selected);
            draw();
        });
        const p = selected;
        const npc = book.npcs.includes(p);
        if (npc) field(body,"Имя NPC",p,"name");
        field(body,"Другие имена через запятую",p,"aliases");
        const look = field(body,"Внешность · общая для чатов профиля",p,"look",true,"На английском, например a woman with short silver hair and green eyes");
        const flags = row(body);
        check(flags,"Закрепить внешность",p,"lock");
        check(flags,"Отключить профиль",p,"disabled");
        if (npc) button(flags,"Удалить NPC",() => {
            book.npcs.splice(book.npcs.indexOf(p),1);
            people.splice(people.indexOf(p),1);
            delete state.worn[p.id];
            selected=hero || user;
            draw();
        });
        const vision = row(body);
        const status = el("small",body,"Vision использует модель из Image Captioning по отдельному запросу.");
        const read = source => describe(source,status,value => {
            if (look.value && !confirm("Заменить текущее описание результатом Vision?")) return;
            look.value = p.look = value;
        });
        const file = el("input",vision);
        file.type="file";
        file.accept="image/*";
        file.hidden=true;
        file.onchange=() => { read(file.files[0]); file.value=""; };
        button(vision,"Из фото",() => file.click());
        if (!npc) button(vision,"Из аватара",() => read(p===user ? getUserAvatar(avatar) : ctx.getThumbnailUrl("avatar",ctx.characters[ctx.characterId].avatar)));
        if (frame) button(vision,"Из кадра галереи",() => read(frame.path),true);
        const wardrobe = el("div",body,"","kv-box");
        el("strong",wardrobe,"Гардероб");
        el("small",wardrobe,"Наряды доступны во всех чатах профиля. Выбор действует в этом чате.");
        p.outfits ??= [];
        const worn = state.worn[p.id] ??= {};
        const pick = row(wardrobe);
        const outfit = p.outfits.find(o => o.id===worn.id);
        button(pick,"Авто",() => { delete state.worn[p.id]; draw(); },!outfit);
        for (const o of p.outfits) button(pick,o.name || "Наряд",() => { worn.id=o.id; draw(); },o===outfit);
        button(pick,"+ Наряд",() => {
            worn.id=uid();
            worn.fixed=false;
            p.outfits.push({id:worn.id});
            draw();
        });
        if (outfit) {
            field(wardrobe,"Название",outfit,"name");
            field(wardrobe,"Одежда на английском",outfit,"text",true,"a black jacket and blue jeans");
            check(wardrobe,"Закрепить наряд даже при смене сцены",worn,"fixed");
            button(wardrobe,"Удалить наряд",() => { p.outfits.splice(p.outfits.indexOf(outfit),1); delete state.worn[p.id]; draw(); });
        }
        if (!suggestions.has(p.id)) suggestions.set(p.id,{wish:"",items:[]});
        const ideas = suggestions.get(p.id);
        const area = el("div",wardrobe,"","kv-ideas");
        field(area,"Пожелания к нарядам · необязательно",ideas,"wish",false,"Например, осень в Токио, тёплые цвета");
        const actions = row(area);
        button(actions,"✦ Придумать наряды",() => fillMemory(p,ideas),true);
        el("small",area,"До 4 идей за один запрос к чат-модели. Учитываются профиль, сцена и 5 последних сообщений.");
        function keep(items) {
            p.outfits.push(...items);
            ideas.items = ideas.items.filter(o=>!items.includes(o));
            draw();
            info.textContent = "Добавлено в гардероб. Текущий наряд сохранён. Нажми «Сохранить», чтобы оставить изменения.";
        }
        if (ideas.items.length>1) button(actions,"Добавить все",() => keep(ideas.items));
        for (const idea of ideas.items) {
            const card = el("div",area,"","kv-idea");
            el("strong",card,idea.name);
            el("small",card,idea.text);
            const buttons = row(card);
            button(buttons,"В гардероб",() => keep([idea]));
            button(buttons,"К примерке",() => {
                draw(idea);
                body.querySelector(".kv-preview")?.scrollIntoView({block:"start"});
            },trial===idea);
        }
        preview.mount(body,p,trial || outfit);
        if (trial) {
            const trialRow = row(body.querySelector(".kv-preview"));
            el("strong",trialRow,"Примерка · " + trial.name);
            button(trialRow,"В гардероб",() => keep([trial]));
            button(trialRow,"Вернуть текущий наряд",() => draw());
            trialRow.parentNode.firstElementChild.replaceWith(trialRow);
        }
    }
    draw();
}
