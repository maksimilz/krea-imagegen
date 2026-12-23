import { getSettings } from "./utils.js";
import { styleLabel } from "./styleLibrary.js";

export function previewRequest(settings, profile, outfit, styled, seed) {
    const look = profile.look?.trim();
    const clothes = outfit?.text?.trim();
    if (!look) throw Error("Сначала заполни внешность персонажа.");
    if (!settings.currentWorkflowName) throw Error("Выбери workflow в настройках Krea ImageGen.");
    const subject = look.replace(/[.,;]+$/, "") + (clothes ? ", wearing " + clothes.replace(/^wearing\s+/i,"") : ", wearing simple casual clothes");
    return {
        settings: {...settings, customSeed:seed, clioStyle:styled ? settings.clioStyle : "",
            styleMods:styled ? {...settings.styleMods} : {}},
        promptText:"Full-length, eye-level view of one person against a plain light gray background. Soft even studio light. " +
            subject + ". Standing naturally facing the camera, arms relaxed, face and entire outfit clearly visible.",
        dimensions:{width:832,height:1216},
        previewOnly:true,
    };
}

function randomSeed() {
    return Math.floor(Math.random() * 1000000000);
}

export function createWardrobePreview(modal,valid,{el,row,button}) {
    const configured = Number.parseInt(getSettings().customSeed,10);
    let seed = configured >= 0 ? configured : randomSeed();
    let styled = true;
    let owner;
    let lastOutfit;
    let active;
    const shots = new Map();
    function clear() {
        for (const shot of shots.values()) URL.revokeObjectURL(shot.url);
        shots.clear();
    }
    function detach() {
        active?.abort();
        active = null;
    }
    modal.addEventListener("close",() => { detach(); clear(); },{once:true});

    function mount(body,profile,outfit) {
        if (owner !== profile || lastOutfit !== outfit) clear();
        owner = profile;
        lastOutfit = outfit;
        const box = el("div",body,"","kv-box kv-preview");
        el("strong",box,"Примерка");
        const settings = getSettings();
        const style = styleLabel(settings.clioStyle);
        const mods = Object.values(settings.styleMods || {}).filter(Boolean);
        const available = !!(style || mods.length);
        const label = style || "Модификаторы";
        const controls = row(box);
        const withStyle = button(controls,"Со стилем",() => choose(true));
        const plain = button(controls,"Без стиля",() => choose(false));
        const run = button(controls,"Сгенерировать",render,true);
        const dice = button(controls,"Новый seed",() => {
            seed = randomSeed();
            clear();
            update();
        });
        const note = el("small",box);
        const status = el("small",box);
        status.setAttribute("role","status");
        const photos = el("div",box,"","kv-pair");

        function choose(value) {
            styled = value;
            update();
        }
        function updateNote() {
            note.textContent = (available ? "Стиль чата · " + [style,...mods].filter(Boolean).join(" · ") : "В чате стиль не выбран") +
                " · Seed " + seed + (outfit?.text?.trim() ? "" : " · Повседневная одежда по умолчанию");
        }
        body.oninput = () => {
            if (!box.isConnected) return;
            updateNote();
            if (!active && shots.size) status.textContent = "После правки описания сгенерируй кадр заново.";
        };
        function update() {
            if (!available) styled = false;
            withStyle.disabled = !available || !!active;
            plain.disabled = dice.disabled = !!active;
            for (const [b,on] of [[withStyle,styled],[plain,!styled]]) {
                b.classList.toggle("kv-active",on);
                b.setAttribute("aria-pressed",String(on));
            }
            run.textContent = active ? "Остановить" : "Сгенерировать";
            updateNote();
            status.textContent = "Пробный кадр через ComfyUI. В чат не добавляется.";
            photos.replaceChildren();
            for (const mode of [true,false]) {
                const shot = shots.get(mode);
                if (!shot) continue;
                const tile = button(photos,"",() => {
                    const zoom = el("dialog",document.body,"","kv-zoom");
                    const img = el("img",zoom);
                    img.alt = shot.caption;
                    img.src = shot.url;
                    zoom.onclick = () => zoom.close();
                    zoom.onclose = () => zoom.remove();
                    zoom.showModal();
                },mode===styled);
                tile.title = shot.prompt;
                const img = el("img",tile);
                img.alt = shot.caption;
                img.src = shot.url;
                el("span",tile,shot.caption);
            }
            if (shots.size===2 && shots.get(true).prompt !== shots.get(false).prompt) {
                status.textContent = "У кадров разные описания. Обнови нужный вариант для сравнения.";
            }
        }

        async function render() {
            if (active) { active.abort(); return; }
            if (!valid()) return;
            const controller = new AbortController();
            active = controller;
            const mode = styled;
            update();
            status.textContent = "Ожидаю ComfyUI…";
            let message;
            try {
                const request = previewRequest(getSettings(),profile,outfit,mode,seed);
                const { executeComfyWorkflow } = await import("./comfy.js");
                const result = await executeComfyWorkflow({...request,signal:controller.signal,
                    onProgress:text => { if (active===controller) status.textContent=text; }});
                if (!valid() || controller.signal.aborted || active!==controller) return;
                const url = URL.createObjectURL(result.blob);
                const prev = shots.get(mode);
                if (prev) URL.revokeObjectURL(prev.url);
                shots.set(mode,{url,prompt:request.promptText,caption:mode ? label : "Без стиля"});
            } catch (error) {
                message = controller.signal.aborted ? "Генерация остановлена." : String(error.message || error).slice(0,240);
            } finally {
                if (active===controller) {
                    active=null;
                    update();
                    if (message) status.textContent=message;
                    box.scrollIntoView({block:"nearest"});
                }
            }
        }
        update();
    }
    return {mount,detach};
}
