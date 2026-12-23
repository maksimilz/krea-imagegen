import { getSettings } from "./utils.js";
import { styleLabel } from "./styleLibrary.js";
import { wardrobeHistory, saveWardrobeShot, deleteWardrobeShot } from "./wardrobeStore.js";

// Rendering belongs to the profile, not to the lifetime of a dialog.
const jobs = new Map();
const changes = new EventTarget();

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

export function createWardrobePreview(modal,valid,{el,row,button},scopeId) {
    const configured = Number.parseInt(getSettings().customSeed,10);
    let seed = configured >= 0 ? configured : randomSeed();
    let styled = true;
    let owner;
    let lastOutfit;
    let refresh;
    const shots = new Map();
    function detach() {
        if (refresh) changes.removeEventListener("change",refresh);
        refresh = null;
    }
    modal.addEventListener("close",detach,{once:true});

    function mount(body,profile,outfit) {
        const history = () => wardrobeHistory(scopeId,profile.id);
        function restore() {
            shots.clear();
            const matches = history().filter(s => s.profileId === profile.id && s.outfitId === (outfit?.id || ""));
            const latest = matches[0];
            if (!latest) return;
            seed = latest.seed;
            for (const s of matches) {
                if (s.seed===seed && s.prompt===latest.prompt && !shots.has(s.styled)) shots.set(s.styled,s);
            }
        }
        if (owner !== profile || lastOutfit !== outfit) restore();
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
            shots.clear();
            update();
        });
        const note = el("small",box);
        const status = el("small",box);
        status.setAttribute("role","status");
        const photos = el("div",box,"","kv-pair");
        const archive = el("details",box,"","kv-archive");
        const summary = el("summary",archive);
        const grid = el("div",archive,"","kv-grid");
        let limit = 12;

        function showShot(parent,shot,highlight=false) {
            const card = el("div",parent,"","kv-shot");
            const tile = button(card,"",() => {
                const zoom = el("dialog",document.body,"","kv-zoom");
                const img = el("img",zoom);
                img.alt = shot.caption;
                img.src = shot.url;
                zoom.onclick = () => zoom.close();
                zoom.onclose = () => zoom.remove();
                zoom.showModal();
            },highlight);
            tile.title = shot.prompt;
            const img = el("img",tile);
            img.loading = "lazy";
            img.alt = shot.caption;
            img.src = shot.url;
            el("small",card,[shot.name,shot.outfit,shot.caption].filter(Boolean).join(" · "));
            const actions = row(card);
            const link = el("a",actions,"Скачать");
            link.href = shot.url;
            link.download = "";
            const remove = button(actions,"Удалить",async () => {
                if (!valid() || remove.disabled) return;
                remove.disabled = true;
                try {
                    await deleteWardrobeShot(shot);
                    changes.dispatchEvent(new Event("change"));
                } catch (e) {
                    remove.disabled = false;
                    alert(e.message);
                }
            });
            remove.title = "Удалить файл примерки без возможности восстановления";
        }

        function drawArchive() {
            const saved = history();
            summary.textContent = "Сохранённые примерки · " + saved.length;
            grid.replaceChildren();
            if (!archive.open) return;
            for (const shot of saved.slice(0,limit)) showShot(grid,shot);
            if (saved.length>limit) button(grid,"Показать ещё",() => { limit+=12; drawArchive(); });
        }
        archive.ontoggle = drawArchive;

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
            if (!jobs.has(profile.id) && shots.size) status.textContent = "После правки описания сгенерируй кадр заново.";
        };
        function update() {
            const active = jobs.get(profile.id);
            if (!available) styled = false;
            withStyle.disabled = !available || !!active;
            plain.disabled = dice.disabled = !!active;
            for (const [b,on] of [[withStyle,styled],[plain,!styled]]) {
                b.classList.toggle("kv-active",on);
                b.setAttribute("aria-pressed",String(on));
            }
            run.disabled = !!active?.saving;
            run.textContent = active?.saving ? "Сохраняю…" : active ? "Остановить" : "Сгенерировать";
            updateNote();
            status.textContent = active ? "Примерка в процессе…" : "Каждый кадр сохраняется автоматически. В чат не добавляется.";
            drawArchive();
            photos.replaceChildren();
            for (const mode of [true,false]) {
                const shot = shots.get(mode);
                if (!shot) continue;
                showShot(photos,shot,mode===styled);
            }
            if (!active && shots.size) status.textContent = "Сохранено в примерках. В чат не добавляется.";
        }

        async function render() {
            const active = jobs.get(profile.id);
            if (active) { active.controller.abort(); return; }
            if (!valid()) return;
            const controller = new AbortController();
            const job = {controller};
            jobs.set(profile.id,job);
            const mode = styled;
            update();
            status.textContent = "Ожидаю ComfyUI…";
            let message;
            try {
                const request = previewRequest(getSettings(),profile,outfit,mode,seed);
                const details = {owner:scopeId,profileId:profile.id,name:profile.name,outfitId:outfit?.id || "",
                    outfit:outfit?.name || "Авто",styled:mode,seed,prompt:request.promptText,caption:mode ? label : "Без стиля"};
                const { executeComfyWorkflow } = await import("./comfy.js");
                const result = await executeComfyWorkflow({...request,signal:controller.signal,
                    onProgress:text => { if (box.isConnected) status.textContent=text; }});
                if (controller.signal.aborted) return;
                job.saving = true;
                if (box.isConnected) update();
                await saveWardrobeShot(result.blob,details);
            } catch (error) {
                message = controller.signal.aborted ? "Генерация остановлена." : String(error.message || error).slice(0,240);
            } finally {
                jobs.delete(profile.id);
                changes.dispatchEvent(new Event("change"));
                if (box.isConnected && valid()) {
                    if (message) status.textContent=message;
                    box.scrollIntoView({block:"nearest"});
                } else if (message && !controller.signal.aborted) toastr.error(message);
            }
        }
        refresh = () => { restore(); update(); };
        changes.addEventListener("change",refresh);
        archive.open = !shots.size && history().some(s => s.profileId===profile.id);
        update();
    }
    return {mount,detach};
}
