import { saveSettingsDebounced } from "../../../../../script.js";
import { EXTENSION_FOLDER, KREA_RESOLUTIONS } from "./data.js";
import { getSettings, escapeHtml, numOr } from "./utils.js";
import { testComfyConnection, fetchComfyObjectInfo, fetchAvailableWorkflows, loadWorkflowJson } from "./comfy.js";
import { stopCurrentGeneration } from "./generation.js";
import { initClioStyleUi, refreshStyleUi } from "./clioStyles.js";
import { loadAtlas } from "./styleLibrary.js";
import { resolvePromptFormat, FORMAT_LABELS } from "./kreaPrompts.js";

// Cached ComfyUI /object_info so switching workflows can repopulate checkpoints vs UNETs.
let comfyObjectInfo = null;
let currentModelUsesUnet = false;
let wfInfoReqId = 0;

function updatePromptFormatControls(settings) {
    const fmt = settings.promptFormat || "auto";
    const resolved = resolvePromptFormat(settings);
    $("#krea_format").val(fmt);
    $("#krea_angle").val(settings.promptAngle || "cinematic");
    $("#krea_format_hint").text(fmt === "auto" ? `· ${FORMAT_LABELS[resolved] || resolved}` : "");
    $("#krea_angle_field").toggle(resolved === "prose");
}

function syncResUi(s) {
    const $resSelect = $("#krea_res_preset");
    const isAuto = (s.resolutionMode === "auto" || !s.resolutionMode);
    $resSelect.find('option[data-krea-custom="1"]').remove();
    if (isAuto) {
        $resSelect.val("auto");
        $("#krea_w").prop("disabled", true).css("opacity", "0.5").val(s.imgWidth || 1344);
        $("#krea_h").prop("disabled", true).css("opacity", "0.5").val(s.imgHeight || 768);
    } else {
        const key = `${s.imgWidth}x${s.imgHeight}`;
        if ($resSelect.find(`option[value="${key}"]`).length) {
            $resSelect.val(key);
        } else {
            $resSelect.append(`<option value="${key}" data-krea-custom="1">${s.imgWidth} x ${s.imgHeight} (своё)</option>`);
            $resSelect.val(key);
        }
        $("#krea_w").prop("disabled", false).css("opacity", "1.0").val(s.imgWidth);
        $("#krea_h").prop("disabled", false).css("opacity", "1.0").val(s.imgHeight);
    }
}

// ── Settings Panel UI Mounting & Binding ─────────────────────────────────────

export async function initSettingsUi() {
    const $container = $("#extensions_settings");
    if (!$container.length) return;

    try {
        const html = await $.get(`/scripts/extensions/${EXTENSION_FOLDER}/settings.html?v=${Date.now()}`);
        $container.append(html);

        const s = getSettings();

        // Master switch & server
        $("#krea_enabled").prop("checked", s.enabled).on("change", function() {
            s.enabled = $(this).is(":checked");
            saveSettingsDebounced();
            updateBadge();
        });

        $("#krea_url").val(s.comfyUrl).on("change", function() {
            s.comfyUrl = $(this).val().trim();
            saveSettingsDebounced();
        });

        $("#krea_auto_retries").val(String(s.autoRetries ?? 2)).on("change", function() {
            s.autoRetries = parseInt($(this).val()) || 0;
            saveSettingsDebounced();
        });

        $("#krea_compress").prop("checked", s.compressImages).on("change", function() {
            s.compressImages = $(this).is(":checked");
            saveSettingsDebounced();
        });

        // When & how many
        $("#krea_trigger_mode").val(s.triggerMode).on("change", function() {
            s.triggerMode = $(this).val();
            $("#krea_freq_wrapper").toggle(s.triggerMode === "frequency");
            saveSettingsDebounced();
        });
        $("#krea_freq_wrapper").toggle(s.triggerMode === "frequency");

        $("#krea_auto_freq").val(s.autoGenFreq).on("change", function() {
            s.autoGenFreq = parseInt($(this).val()) || 3;
            saveSettingsDebounced();
        });

        const updateSpecialDesc = () => {
            const count = Math.max(1, parseInt(s.imageCount) || 1);
            if (s.autoCount) {
                $("#krea_special_desc").text(`Последняя картинка будет отдельной сценой по заданию (обычных модель выберет сама, до ${count - 1}).`);
            } else if (count <= 1) {
                $("#krea_special_desc").text("Единственная картинка будет отдельной сценой по твоему заданию.");
            } else {
                const reg = count - 1;
                $("#krea_special_desc").text(`Последняя (${count}-я) картинка будет отдельной сценой по заданию (${reg} обычных + 1 особая).`);
            }
        };

        // "auto" = model picks 1–4; imageCount stays 4 so the generation cap still fits.
        $("#krea_image_count").val(s.autoCount ? "auto" : String(s.imageCount)).on("change", function() {
            const val = $(this).val();
            s.autoCount = val === "auto";
            s.imageCount = s.autoCount ? 4 : (parseInt(val) || 1);
            updateSpecialDesc();
            saveSettingsDebounced();
        });
        updateSpecialDesc();

        $("#krea_special_enabled").prop("checked", !!s.specialImageEnabled).on("change", function() {
            s.specialImageEnabled = $(this).is(":checked");
            $("#krea_special_wrapper").toggle(s.specialImageEnabled);
            saveSettingsDebounced();
        });
        $("#krea_special_wrapper").toggle(!!s.specialImageEnabled);

        $("#krea_special_prompt").val(s.specialImagePrompt || "").on("input", function() {
            s.specialImagePrompt = $(this).val();
            saveSettingsDebounced();
        });

        // Prompt for LLM
        updatePromptFormatControls(s);
        $("#krea_format").on("change", function() {
            s.promptFormat = $(this).val();
            updatePromptFormatControls(s);
            saveWorkflowProfile();
            saveSettingsDebounced();
        });

        $("#krea_angle").on("change", function() {
            s.promptAngle = $(this).val();
            saveWorkflowProfile();
            saveSettingsDebounced();
        });

        $("#krea_history_prompts").val(String(s.historyPrompts ?? 2)).on("change", function() {
            s.historyPrompts = parseInt($(this).val()) || 0;
            saveSettingsDebounced();
        });

        $("#krea_extra").val(s.promptExtra).on("input", function() {
            s.promptExtra = $(this).val();
            saveSettingsDebounced();
        });

        $("#krea_preview").prop("checked", s.previewPrompt).on("change", function() {
            s.previewPrompt = $(this).is(":checked");
            saveSettingsDebounced();
        });

        $("#krea_soft_tone").prop("checked", !!s.softTone).on("change", function() {
            s.softTone = $(this).is(":checked");
            saveSettingsDebounced();
        });

        // Workflow parameters
        $("#krea_hires").prop("checked", !!s.hiRes).on("change", function() {
            s.hiRes = $(this).is(":checked");
            saveWorkflowProfile();
            saveSettingsDebounced();
        });

        $("#krea_steps").val(s.steps).on("change", function() {
            s.steps = parseInt($(this).val()) || 20;
            saveWorkflowProfile();
            saveSettingsDebounced();
        });

        $("#krea_cfg").val(s.cfg).on("change", function() {
            s.cfg = parseFloat($(this).val()) || 7.0;
            saveWorkflowProfile();
            saveSettingsDebounced();
        });

        $("#krea_denoise").val(s.denoise).on("change", function() {
            s.denoise = parseFloat($(this).val()) || 1.0;
            saveWorkflowProfile();
            saveSettingsDebounced();
        });

        $("#krea_seed").val(s.customSeed).on("change", function() {
            s.customSeed = Math.trunc(numOr($(this).val(), -1));
            saveSettingsDebounced();
        });

        $("#krea_seed_dice").on("click", function() {
            s.customSeed = -1;
            $("#krea_seed").val(-1);
            saveSettingsDebounced();
            toastr.info("Сид: случайный (-1).");
        });

        $("#krea_prefix").val(s.promptPrefix).on("input", function() {
            s.promptPrefix = $(this).val();
            saveWorkflowProfile();
            saveSettingsDebounced();
        });

        $("#krea_negative").val(s.customNegative).on("input", function() {
            s.customNegative = $(this).val();
            saveWorkflowProfile();
            saveSettingsDebounced();
        });

        // Resolutions Preset & Mode
        const $resSelect = $("#krea_res_preset");
        $resSelect.empty();
        $resSelect.append('<option value="auto">✨ Авто (ИИ выбирает размер под сцену)</option>');
        KREA_RESOLUTIONS.forEach(r => {
            $resSelect.append(`<option value="${r.w}x${r.h}">${r.label}</option>`);
        });
        syncResUi(s);

        $resSelect.off("change").on("change", function() {
            const val = $(this).val();
            if (val === "auto") {
                s.resolutionMode = "auto";
                toastr.info("Разрешение: авто (ИИ выбирает размер под сцену).");
            } else {
                s.resolutionMode = "fixed";
                const [w, h] = val.split("x").map(Number);
                s.imgWidth = w;
                s.imgHeight = h;
            }
            syncResUi(s);
            saveWorkflowProfile();
            saveSettingsDebounced();
        });

        $("#krea_w").off("change").on("change", function() {
            s.imgWidth = parseInt($(this).val()) || 1344;
            s.resolutionMode = "fixed";
            syncResUi(s);
            saveWorkflowProfile();
            saveSettingsDebounced();
        });
        $("#krea_h").off("change").on("change", function() {
            s.imgHeight = parseInt($(this).val()) || 768;
            s.resolutionMode = "fixed";
            syncResUi(s);
            saveWorkflowProfile();
            saveSettingsDebounced();
        });

        // LoRA Slots Binding
        [1, 2, 3, 4].forEach(i => {
            $(`#krea_lora_${i}`).val(s[`lora${i}`]).on("change", function() {
                const selected = $(this).val();
                s[`lora${i}`] = selected;
                const remembered = (selected && selected !== "None" && s.savedLoraTriggers?.[selected]) || "";
                s[`loraTrigger${i}`] = remembered;
                $(`#krea_lora_trig_${i}`).val(remembered);
                saveWorkflowProfile();
                saveSettingsDebounced();
            });

            $(`#krea_lora_trig_${i}`).val(s[`loraTrigger${i}`]).on("input", function() {
                const trig = $(this).val();
                s[`loraTrigger${i}`] = trig;
                const activeLora = s[`lora${i}`];
                if (activeLora) {
                    if (!s.savedLoraTriggers) s.savedLoraTriggers = {};
                    s.savedLoraTriggers[activeLora] = trig;
                }
                saveWorkflowProfile();
                saveSettingsDebounced();
            });

            $(`#krea_lorawt_${i}`).val(s[`lorawt${i}`]).on("input", function() {
                const val = numOr($(this).val(), 1.0);
                s[`lorawt${i}`] = val;
                $(`#krea_lorawt_lbl_${i}`).text(val.toFixed(1));
                saveWorkflowProfile();
                saveSettingsDebounced();
            });
            $(`#krea_lorawt_lbl_${i}`).text(numOr(s[`lorawt${i}`], 1.0).toFixed(1));
        });

        // Test connection & load dropdowns
        $("#krea_test_btn").on("click", async function() {
            $(this).prop("disabled", true).html('<i class="fa-solid fa-spinner fa-spin"></i> Проверка…');
            const ok = await testComfyConnection(s.comfyUrl);
            $(this).prop("disabled", false).html('<i class="fa-solid fa-wifi"></i> Проверить');
            if (ok) {
                toastr.success("Подключено к ComfyUI!");
                await populateComfyDropdowns();
                loadAtlas(s.comfyUrl, { force: true });
            } else {
                toastr.error("Не удалось подключиться к ComfyUI. Проверь адрес и запущен ли сервер.");
            }
            updateBadge(ok);
        });

        $("#krea_interrupt_btn").on("click", async function() {
            $(this).prop("disabled", true).html('<i class="fa-solid fa-spinner fa-spin"></i> Остановка…');
            await stopCurrentGeneration();
            $(this).prop("disabled", false).html('<i class="fa-solid fa-hand"></i> Стоп');
        });

        $("#krea_refresh_wf").on("click", async function() {
            await populateWorkflows();
            toastr.info("Список workflow обновлён.");
        });

        await populateWorkflows();
        await populateComfyDropdowns();
        await initClioStyleUi();
        updateBadge();

    } catch (err) {
        console.error("[Krea-ImageGen] Failed to initialize settings panel:", err);
    }
}

// Shows which %placeholders% the selected workflow actually uses, and hides unused parameter fields.
const PLACEHOLDER_LABELS = {
    negative_prompt: "негатив", seed: "сид", steps: "шаги", scale: "cfg",
    denoise: "denoise", model: "модель", sampler: "сэмплер", scheduler: "планировщик",
    width: "ширина", height: "высота",
};

const HIDEABLE_KEYS = [
    ["model", "модель"],
    ["sampler", "сэмплер"],
    ["scheduler", "планировщик"],
    ["steps", "шаги"],
    ["scale", "CFG"],
    ["denoise", "denoise"],
    ["seed", "сид"],
    ["size", "разрешение"],
    ["negative_prompt", "негатив"],
];

function applyWorkflowFieldVisibility(found) {
    const $unused = $("#krea_wf_unused");
    if (!found) {
        $("[data-wf-key], [data-wf-lora], #krea_lora_section, #krea_wf_loaders_row, #krea_wf_sampling_row").show();
        $unused.empty();
        return;
    }

    const has = (key) => key === "size" ? (found.has("width") || found.has("height")) : found.has(key);
    const hidden = [];
    for (const [key, label] of HIDEABLE_KEYS) {
        const active = has(key);
        $(`[data-wf-key="${key}"]`).toggle(active);
        if (!active) hidden.push(label);
    }

    // Hide empty grid rows so no blank vertical gaps remain.
    $("#krea_wf_loaders_row").toggle(has("model") || has("sampler") || has("scheduler"));
    $("#krea_wf_sampling_row").toggle(has("steps") || has("scale") || has("denoise") || has("seed"));

    let anyLora = false;
    [1, 2, 3, 4].forEach(i => {
        const used = found.has(`lora${i}`);
        if (used) anyLora = true;
        $(`[data-wf-lora="${i}"]`).toggle(used);
    });
    $("#krea_lora_section").toggle(anyLora);
    if (!anyLora) hidden.push("LoRA");

    $unused.text(hidden.length ? `Этот workflow не использует: ${hidden.join(", ")}.` : "");
}

async function updateWorkflowInfo(name) {
    const $info = $("#krea_wf_info");
    if (!$info.length) return;
    const reqId = ++wfInfoReqId;
    if (!name) {
        $info.empty();
        applyWorkflowFieldVisibility(null);
        return;
    }
    try {
        const wf = await loadWorkflowJson(name);
        if (reqId !== wfInfoReqId) return; // superseded by a newer workflow switch
        const text = JSON.stringify(wf);
        const found = new Set([...text.matchAll(/%([a-z_]+\d*)%/g)].map(m => m[1]));
        const hasClio = Object.values(wf).some(n => n?.class_type === "ClioStyle");

        // Detect whether %model% feeds a UNETLoader (diffusion_models) vs CheckpointLoaderSimple.
        currentModelUsesUnet = Object.values(wf).some(n =>
            n?.class_type === "UNETLoader" && Object.values(n.inputs || {}).includes("%model%")
        );
        populateModelSelect();

        const chips = [];
        if (!found.has("prompt")) {
            chips.push('<span class="krea-chip krea-chip-bad" title="Без %prompt% сгенерированный промт не попадёт в ComfyUI">нет %prompt%</span>');
        }
        const used = [];
        for (const key of ["seed", "steps", "scale", "denoise", "model", "sampler", "scheduler", "width", "height", "negative_prompt"]) {
            if (found.has(key)) used.push(PLACEHOLDER_LABELS[key]);
        }
        if (used.length) chips.push(`<span class="krea-chip" title="Настройки панели, которые читает этот workflow">использует: ${used.join(", ")}</span>`);

        const loras = [1, 2, 3, 4].filter(i => found.has(`lora${i}`));
        if (loras.length) chips.push(`<span class="krea-chip">LoRA-слоты: ${loras.join(", ")}</span>`);

        if (hasClio || found.has("style") || found.has("clio_style") || found.has("style_text") || found.has("style_source")) {
            chips.push('<span class="krea-chip krea-chip-ok">стиль: в workflow</span>');
        } else {
            chips.push('<span class="krea-chip" title="В workflow нет узла ClioStyle — для стиля Clio он добавляется автоматически, стиль Style Atlas пишется в текст промта">стиль: автоподстановка</span>');
        }
        $info.html(chips.join(""));
        applyWorkflowFieldVisibility(found);
    } catch (e) {
        if (reqId !== wfInfoReqId) return;
        $info.html('<span class="krea-chip krea-chip-bad">не удалось прочитать workflow</span>');
        applyWorkflowFieldVisibility(null);
    }
}

async function populateWorkflows() {
    const s = getSettings();
    const list = await fetchAvailableWorkflows();
    const $sel = $("#krea_workflow");
    $sel.empty();

    if (!list || list.length === 0) {
        $sel.append('<option value="">В SillyTavern нет workflow</option>');
        return;
    }

    list.forEach(name => {
        $sel.append(`<option value="${escapeHtml(name)}" ${s.currentWorkflowName === name ? "selected" : ""}>${escapeHtml(name)}</option>`);
    });

    if ((!s.currentWorkflowName || !list.includes(s.currentWorkflowName)) && list.length > 0) {
        const kreaWf = list.find(w => w.toLowerCase().includes("krea")) || list[0];
        s.currentWorkflowName = kreaWf;
        $sel.val(kreaWf);
        saveSettingsDebounced();
    }
    if (s.currentWorkflowName && !s.workflowProfiles?.[s.currentWorkflowName]) saveWorkflowProfile();

    $sel.off("change").on("change", function() {
        s.currentWorkflowName = $(this).val();
        if (loadWorkflowProfile(s.currentWorkflowName)) {
            const p = s.workflowProfiles[s.currentWorkflowName];
            const loras = [1, 2, 3, 4].map(i => p[`lora${i}`]).filter(Boolean);
            const fmtLabel = FORMAT_LABELS[resolvePromptFormat(s)] || "";
            toastr.info(`${fmtLabel} · ${p.selectedSampler || "?"} · ${p.steps} шагов · cfg ${p.cfg} · LoRA: ${loras.length ? loras.join(", ") : "нет"}`, "Профиль workflow");
        }
        updatePromptFormatControls(s);
        saveSettingsDebounced();
        refreshStyleUi();
        updateWorkflowInfo(s.currentWorkflowName);
    });
    updatePromptFormatControls(s);
    refreshStyleUi();
    await updateWorkflowInfo(s.currentWorkflowName);
}

// ── Per-workflow profile ─────────────────────────────────────────────────────
// Each workflow remembers its own format/angle, sampling, resolution, prefix/negative and LoRA slots.
const PROFILE_KEYS = [
    "promptFormat", "promptAngle",
    "selectedModel", "selectedSampler", "selectedScheduler",
    "steps", "cfg", "denoise",
    "resolutionMode", "imgWidth", "imgHeight", "hiRes",
    "promptPrefix", "customNegative",
    ...[1, 2, 3, 4].flatMap(i => [`lora${i}`, `lorawt${i}`, `loraTrigger${i}`])
];

function saveWorkflowProfile() {
    const s = getSettings();
    if (!s.currentWorkflowName) return;
    if (!s.workflowProfiles || typeof s.workflowProfiles !== "object") s.workflowProfiles = {};
    const p = {};
    PROFILE_KEYS.forEach(k => { p[k] = s[k]; });
    s.workflowProfiles[s.currentWorkflowName] = p;
}

/** Applies the workflow's saved profile to settings and panel. false = no profile yet (clears LoRAs & sets format to auto). */
function loadWorkflowProfile(name) {
    const s = getSettings();
    const p = s.workflowProfiles?.[name];
    if (!p) {
        s.promptFormat = "auto";
        [1, 2, 3, 4].forEach(i => {
            s[`lora${i}`] = "";
            s[`loraTrigger${i}`] = "";
            s[`lorawt${i}`] = 1.0;
            $(`#krea_lora_${i}`).val("");
            $(`#krea_lora_trig_${i}`).val("");
            $(`#krea_lorawt_${i}`).val(1.0);
            $(`#krea_lorawt_lbl_${i}`).text("1.0");
        });
        saveWorkflowProfile();
        return false;
    }
    PROFILE_KEYS.forEach(k => { if (k in p) s[k] = p[k]; });
    $("#krea_model").val(s.selectedModel || "");
    $("#krea_sampler").val(s.selectedSampler || "euler");
    $("#krea_scheduler").val(s.selectedScheduler || "normal");
    $("#krea_steps").val(s.steps);
    $("#krea_cfg").val(s.cfg);
    $("#krea_denoise").val(s.denoise);
    $("#krea_hires").prop("checked", !!s.hiRes);
    $("#krea_prefix").val(s.promptPrefix || "");
    $("#krea_negative").val(s.customNegative || "");
    syncResUi(s);
    [1, 2, 3, 4].forEach(i => {
        $(`#krea_lora_${i}`).val(s[`lora${i}`] || "");
        $(`#krea_lora_trig_${i}`).val(s[`loraTrigger${i}`] || "");
        $(`#krea_lorawt_${i}`).val(s[`lorawt${i}`]);
        $(`#krea_lorawt_lbl_${i}`).text(numOr(s[`lorawt${i}`], 1.0).toFixed(1));
    });
    return true;
}

function populateModelSelect() {
    if (!comfyObjectInfo) return;
    const s = getSettings();
    const list = currentModelUsesUnet
        ? (comfyObjectInfo.unets?.length ? comfyObjectInfo.unets : comfyObjectInfo.models || [])
        : (comfyObjectInfo.models?.length ? comfyObjectInfo.models : comfyObjectInfo.unets || []);
    const $modelSel = $("#krea_model");
    $modelSel.empty().append('<option value="">Из workflow</option>');
    list.forEach(m => {
        $modelSel.append(`<option value="${escapeHtml(m)}" ${s.selectedModel === m ? "selected" : ""}>${escapeHtml(m)}</option>`);
    });
    $modelSel.off("change").on("change", function() {
        s.selectedModel = $(this).val();
        saveWorkflowProfile();
        saveSettingsDebounced();
    });
}

async function populateComfyDropdowns() {
    const s = getSettings();
    const info = await fetchComfyObjectInfo(s.comfyUrl);
    if (!info) return;
    comfyObjectInfo = info;

    // Checkpoints / UNETs
    populateModelSelect();

    // Samplers
    const $samplerSel = $("#krea_sampler");
    $samplerSel.empty();
    (info.samplers || []).forEach(sm => {
        $samplerSel.append(`<option value="${escapeHtml(sm)}" ${s.selectedSampler === sm ? "selected" : ""}>${escapeHtml(sm)}</option>`);
    });
    $samplerSel.off("change").on("change", function() {
        s.selectedSampler = $(this).val();
        saveWorkflowProfile();
        saveSettingsDebounced();
    });

    // Schedulers
    const $schedSel = $("#krea_scheduler");
    $schedSel.empty();
    (info.schedulers || ["normal"]).forEach(sc => {
        $schedSel.append(`<option value="${escapeHtml(sc)}" ${s.selectedScheduler === sc ? "selected" : ""}>${escapeHtml(sc)}</option>`);
    });
    $schedSel.off("change").on("change", function() {
        s.selectedScheduler = $(this).val();
        saveWorkflowProfile();
        saveSettingsDebounced();
    });

    // LoRAs
    [1, 2, 3, 4].forEach(i => {
        const $loraSel = $(`#krea_lora_${i}`);
        $loraSel.empty().append('<option value="">None</option>');
        (info.loras || []).forEach(l => {
            $loraSel.append(`<option value="${escapeHtml(l)}" ${s[`lora${i}`] === l ? "selected" : ""}>${escapeHtml(l)}</option>`);
        });
    });
}

function updateBadge(connected = null) {
    const s = getSettings();
    const $badge = $("#krea_status_badge");
    $badge.removeClass("on off bad");
    if (!s.enabled) {
        $badge.addClass("off").html('<i class="fa-solid fa-circle-xmark"></i> Выкл');
    } else if (connected === false) {
        $badge.addClass("bad").html('<i class="fa-solid fa-triangle-exclamation"></i> Нет связи');
    } else {
        $badge.addClass("on").html('<i class="fa-solid fa-circle-check"></i> Вкл');
    }
}
