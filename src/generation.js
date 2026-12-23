import { getContext } from "../../../../extensions.js";
import { saveChatConditional, updateMessageBlock } from "../../../../../script.js";
import { Popup, POPUP_TYPE } from "../../../../popup.js";
import { EXTENSION_NAME } from "./data.js";
import { getSettings } from "./utils.js";
import { extractKreaTags } from "./tagParser.js";
import { takePlan, identifyCast, expandVisual } from "./visualMemory.js";
import { executeComfyWorkflow, cancelComfyJob } from "./comfy.js";
import { styleLabel, isNoStyle } from "./styleLibrary.js";
import { rememberChatStyleIfMissing } from "./chatStyle.js";
import {
    showKreaProgress,
    hideKreaProgress,
    kreaRetrySweep,
    setFailedRetryHandler,
    setKreaProgressMeta,
    setKreaProgressPreview,
    setKreaQueueInfo
} from "./chatUi.js";
import {
    rememberPrompt,
    buildFailedTag,
    placeholderRegex,
    removePlaceholderFromChat,
    patchInactiveChat,
    recoverStalePlaceholders,
    restoreSavedVariantHtml,
    syncSwipe,
    spinnerHtml,
    buildImgTag
} from "./chatStore.js";

let currentAbortController = null;
let isGenerating = false;
let isProcessingIncoming = false;
let itemController = null;   // aborts only the image being rendered (Skip)
let skipRequested = false;

// Live placeholder tracking + Continue-race protection:
// SillyTavern's Continue snapshots `chat[last].mes` into `continue_mag` and overwrites it on every
// streamed token and on finalization. Any Krea commit written during Continue would be clobbered back
// to a dead spinner. We defer writes to the Continue-locked message and pause starting new queued jobs
// until Continue finishes, then flush deferred commits and auto-recover any orphaned spinners.
const activePlaceholderIds = new Set();
const deferredCommits = new Map(); // placeholderId -> { snap, placeholderId, fallback, mutate }
let continueLock = null;           // { snap, msgIdx, startedAt }
let continueWaiters = [];
let flushPromise = null;

export function getActivePlaceholderIds() {
    const ids = new Set(activePlaceholderIds);
    for (const id of deferredCommits.keys()) ids.add(id);
    for (const job of jobQueue) {
        if (job.placeholderId) ids.add(job.placeholderId);
    }
    return ids;
}

function isContinueLockAlive() {
    if (!continueLock) return false;
    // Safety release if ST aborted Continue before deactivateSendButtons() (e.g. slash command).
    if (Date.now() - continueLock.startedAt > 3000 && document.body?.dataset?.generating !== "true") {
        continueLock = null;
        wakeContinueWaiters();
        if (deferredCommits.size > 0) void onLlmGenerationEnded();
        return false;
    }
    return true;
}

function isContinueBlockingMessage(snap, idx) {
    if (!isContinueLockAlive()) return false;
    if (!isSameChat(snap)) return false;
    if (continueLock.snap?.chatId && snap?.chatId && continueLock.snap.chatId !== snap.chatId) return false;
    return idx === continueLock.msgIdx;
}

function wakeContinueWaiters() {
    const list = continueWaiters;
    continueWaiters = [];
    for (const resolve of list) {
        try { resolve(); } catch (e) {}
    }
}

function waitForContinueIdle() {
    if (!isContinueLockAlive()) return Promise.resolve();
    return new Promise((resolve) => {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            clearInterval(guard);
            resolve();
        };
        const guard = setInterval(() => {
            if (!isContinueLockAlive()) finish();
        }, 1000);
        continueWaiters.push(finish);
    });
}

async function recoverOrphanedSpinners() {
    try {
        const recovered = await recoverStalePlaceholders({ activeIds: getActivePlaceholderIds() });
        if (Array.isArray(recovered) && recovered.length) {
            const s = getSettings();
            for (const idx of recovered) {
                kreaRetrySweep(idx, s, handleRegenerate, () => isGenerating);
            }
        }
    } catch (e) {
        console.warn(`[${EXTENSION_NAME}] Failed to recover orphaned spinners:`, e);
    }
}

export function onLlmGenerationStarted(type, _params, dryRun) {
    if (dryRun) return;
    if (type === "continue") {
        const chat = getContext().chat || [];
        continueLock = {
            snap: snapshotChat(),
            msgIdx: Math.max(0, chat.length - 1),
            startedAt: Date.now()
        };
        console.log(`[${EXTENSION_NAME}] Continue detected on msg #${continueLock.msgIdx} — deferring Krea commits until Continue finishes.`);
    } else if (continueLock) {
        onLlmGenerationEnded();
    }
}

export function onLlmGenerationEnded() {
    const hadLock = !!continueLock;
    continueLock = null;
    wakeContinueWaiters();

    if (!hadLock && deferredCommits.size === 0) {
        return flushPromise || Promise.resolve();
    }

    const runFlush = async () => {
        while (deferredCommits.size > 0) {
            if (isContinueLockAlive()) break;
            const entries = Array.from(deferredCommits.entries());
            deferredCommits.clear();
            for (const [, entry] of entries) {
                try {
                    await applyToTarget(entry.snap, entry.placeholderId, entry.fallback, entry.mutate);
                } catch (e) {
                    console.error(`[${EXTENSION_NAME}] Failed to flush deferred commit for ${entry.placeholderId}:`, e);
                }
            }
        }
        if (!isContinueLockAlive()) {
            await recoverOrphanedSpinners();
            if (jobQueue.length && !isGenerating) pump();
        }
    };

    const next = (flushPromise ? flushPromise.then(runFlush, runFlush) : runFlush()).finally(() => {
        if (flushPromise === next) flushPromise = null;
    });
    flushPromise = next;
    return next;
}

// ── Job queue ─────────────────────────────────────────────────────────────────
// Every render goes through here: replies with tags, ↻ variants, retries of failed images.
// While one runs, the next ones wait in order instead of being refused, so ↻ pressed three
// times gives three variants. A job remembers the chat it was asked in and is skipped if
// another chat is open when its turn comes (it edits the live message first).

const MAX_QUEUE = 20;
const jobQueue = [];   // { kind, label, placeholderId, snap, run }
let pumping = false;

function enqueue(job) {
    if (isGenerating || pumping) {
        if (jobQueue.length >= MAX_QUEUE) {
            toastr.warning(`ImageGen: очередь заполнена (${MAX_QUEUE}). Дождись или останови.`);
            return false;
        }
        jobQueue.push(job);
        toastr.info(`ImageGen: ${job.label} — в очереди (${jobQueue.length}).`);
        refreshQueueMarks();
    } else {
        jobQueue.push(job);
    }
    pump();
    return true;
}

async function pump() {
    if (pumping) return;
    pumping = true;
    try {
        while (jobQueue.length && !isGenerating) {
            // Do not start a new job (which inserts a spinner into msg.mes) while ST's Continue is streaming,
            // otherwise Continue's snapshot overwrite immediately wipes out the new spinner.
            if (isContinueLockAlive()) {
                await waitForContinueIdle();
                if (!jobQueue.length || isGenerating) break;
            }
            const job = jobQueue.shift();
            refreshQueueMarks();
            if (job.snap && !isSameChat(job.snap)) {
                toastr.info(`ImageGen: ${job.label} — пропущено, открыт другой чат.`);
                continue;
            }
            try {
                await job.run();
            } catch (e) {
                console.error(`[${EXTENSION_NAME}] Queued job failed:`, e);
            }
        }
    } finally {
        pumping = false;
        refreshQueueMarks();
        if (!isGenerating && !jobQueue.length && !isContinueLockAlive()) {
            recoverOrphanedSpinners();
        }
    }
}

function clearQueue() {
    const n = jobQueue.length;
    jobQueue.length = 0;
    refreshQueueMarks();
    return n;
}

// "⏳ в очереди #N" on images waiting for a variant, and the queue size in the progress window.
function refreshQueueMarks() {
    try {
        document.querySelectorAll(".krea-queue-badge").forEach(el => el.remove());
        jobQueue.forEach((job, i) => {
            if (!job.placeholderId) return;
            const host = document.getElementById(job.placeholderId);
            if (!host) return;
            let badge = host.querySelector(".krea-queue-badge");
            if (!badge) {
                badge = document.createElement("span");
                badge.className = "krea-queue-badge";
                host.appendChild(badge);
                badge.textContent = `⏳ в очереди #${i + 1}`;
            } else {
                badge.textContent += `, #${i + 1}`;
            }
        });
    } catch (e) { /* DOM may be mid-render */ }
    setKreaQueueInfo(jobQueue.length, skipCurrentGeneration);
}

// ── Run lifecycle ─────────────────────────────────────────────────────────────

function beginRun({ incoming = false } = {}) {
    isGenerating = true;
    isProcessingIncoming = incoming;
    skipRequested = false;
    currentAbortController = new AbortController();
    setQuickButtonGenerating(true);
    return currentAbortController;
}

// Only the run that owns the state releases it, so a late `finally` can't clobber a newer run.
// The queue moves on by itself: pump() awaits each job.
function endRun(ctl) {
    if (currentAbortController !== ctl) return;
    isGenerating = false;
    isProcessingIncoming = false;
    skipRequested = false;
    currentAbortController = null;
    itemController = null;
    setQuickButtonGenerating(false);
    hideKreaProgress();
}

const isAborted = (e, ctl) => e?.name === "AbortError" || !!ctl?.signal?.aborted;

// Controller for one image: follows the run-wide Stop, but can also be aborted alone (Skip).
function linkItemController() {
    const ctl = new AbortController();
    const parent = currentAbortController?.signal;
    const relay = () => ctl.abort();
    if (parent) {
        if (parent.aborted) ctl.abort();
        else parent.addEventListener("abort", relay, { once: true });
    }
    itemController = ctl;
    return {
        signal: ctl.signal,
        dispose: () => {
            parent?.removeEventListener("abort", relay);
            if (itemController === ctl) itemController = null;
        }
    };
}

// ── Auto-retry of a crashed render ────────────────────────────────────────────

function waitAbortable(ms, signal) {
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer);
            reject(new DOMException("Generation aborted by user", "AbortError"));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        if (signal?.aborted) return onAbort();
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

/**
 * executeComfyWorkflow that re-submits the job when it breaks (ComfyUI error / OOM / restart / timeout /
 * network), up to `autoRetries` times. Stop, Skip and errors marked `retryable: false` are thrown at once.
 */
async function renderWithRetry(opts) {
    const { signal, onProgress } = opts;
    const s = getSettings();
    const retries = Math.max(0, parseInt(s.autoRetries ?? 2) || 0);
    const transfer = {};
    for (let attempt = 0; ; attempt++) {
        try {
            return await (transfer.resume ? transfer.resume() : executeComfyWorkflow({ ...opts, transfer }));
        } catch (e) {
            if (isAborted(e, { signal }) || e?.retryable === false) throw e;
            // Release timed-out jobs even after the last attempt. Avoid duplicating an unconfirmed job.
            if (e?.stuck && !(await cancelComfyJob(opts.settings.comfyUrl, e.promptId))) throw e;
            if (attempt >= retries) throw e;
            console.warn(`[${EXTENSION_NAME}] ${transfer.resume ? "Transfer" : "Render"} failed (attempt ${attempt + 1}/${retries + 1}), retrying:`, e);
            const delay = Math.min(2000 * 2 ** attempt, 15000);
            const label = `Сбой: ${e.message}. Повтор ${attempt + 1}/${retries} через ${Math.round(delay / 1000)}с…`;
            if (typeof onProgress === "function") onProgress(label, null);
            toastr.warning(`ImageGen: ${e.message}. Повтор ${attempt + 1}/${retries}…`);
            await waitAbortable(delay, signal);
        }
    }
}

/** Skips the image being rendered; a batch or the queue goes on with the next one. */
function skipCurrentGeneration() {
    if (!isGenerating || !itemController) return;
    skipRequested = true;
    // The render's abort handler cancels its own ComfyUI job (queued or running).
    try { itemController.abort(); } catch (e) {}
    toastr.info("ImageGen: текущая картинка пропущена.");
}

function setQuickButtonGenerating(isGen) {
    const quickBtn = document.getElementById("krea_quick_btn");
    if (!quickBtn) return;
    if (isGen) {
        quickBtn.classList.add("krea-generating");
        quickBtn.innerHTML = '<i class="fa-solid fa-stop"></i>';
        quickBtn.title = "⏹ Остановить генерацию и очистить очередь (освободить GPU)";
    } else {
        quickBtn.classList.remove("krea-generating");
        quickBtn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i>';
        quickBtn.title = "ImageGen: сгенерировать картинку для текущей сцены";
    }
}

/** Stop: the current render and everything waiting in the queue. */
export async function stopCurrentGeneration() {
    console.log(`[${EXTENSION_NAME}] ⏹ Stopping current generation...`);
    const dropped = clearQueue();
    if (currentAbortController) {
        // The running job unwinds on abort and releases the state in its own `finally`.
        try { currentAbortController.abort(); } catch (e) {}
    } else {
        // Nobody owns the state — clear a stuck flag.
        isGenerating = false;
        isProcessingIncoming = false;
        setQuickButtonGenerating(false);
    }
    hideKreaProgress();
    toastr.info(`ImageGen: остановка задач Krea запрошена${dropped ? `, очередь очищена (${dropped})` : ""}.`);
}

// ── Chat targeting ────────────────────────────────────────────────────────────

function chatIdOf(ctx) {
    return ctx.chatId || (typeof ctx.getCurrentChatId === "function" ? ctx.getCurrentChatId() : null);
}

// Identifies the chat a render started in (by id, not by array: ST reuses one `chat` array for every chat).
function snapshotChat() {
    const ctx = getContext();
    const char = ctx.groupId ? null : ctx.characters?.[ctx.characterId];
    return {
        chatId: chatIdOf(ctx),
        groupId: ctx.groupId ?? null,
        charName: char?.name,
        charAvatar: char?.avatar
    };
}

function isSameChat(snap) {
    const ctx = getContext();
    if (snap.groupId !== (ctx.groupId ?? null)) return false;
    if (!snap.groupId && snap.charAvatar) {
        const curAvatar = ctx.characters?.[ctx.characterId]?.avatar;
        if (curAvatar && curAvatar !== snap.charAvatar) return false;
    }
    const id = chatIdOf(ctx);
    if (snap.chatId && id) return snap.chatId === id;
    if (snap.chatId || id) return false;
    return true;
}

// The chat may have been reloaded since the render started (left and reopened), which replaces
// message objects — so the target is looked up again by placeholder id (including inactive swipes).
// Returns null if the placeholder no longer exists anywhere in the chat (e.g. message deleted).
function resolveLive(placeholderId) {
    const chat = getContext().chat || [];
    for (let i = chat.length - 1; i >= 0; i--) {
        if (typeof chat[i]?.mes === "string" && chat[i].mes.includes(placeholderId)) {
            return { msg: chat[i], idx: i, swipeIndex: null };
        }
    }
    for (let i = chat.length - 1; i >= 0; i--) {
        const swipes = chat[i]?.swipes;
        if (!Array.isArray(swipes)) continue;
        const sIdx = swipes.findIndex(t => typeof t === "string" && t.includes(placeholderId));
        if (sIdx !== -1) {
            return { msg: chat[i], idx: i, swipeIndex: sIdx === chat[i].swipe_id ? null : sIdx };
        }
    }
    return null;
}

/**
 * Applies `mutate(msg) → html` to the message holding the placeholder: in the open chat when it is
 * still the render's chat, otherwise directly in that chat's file. Defers writes while Continue is
 * actively overwriting the target message so SillyTavern cannot clobber the finished render.
 */
async function applyToTarget(snap, placeholderId, fallback, mutate) {
    if (!isSameChat(snap)) {
        const ok = await patchInactiveChat(snap, placeholderId, mutate, { isSameChatFn: isSameChat });
        if (ok === "reopened") {
            return applyToTarget(snap, placeholderId, fallback, mutate);
        }
        if (!ok) toastr.warning("ImageGen: не удалось записать результат в фоновый чат.");
        return { live: false };
    }
    const found = resolveLive(placeholderId);
    if (!found) {
        console.warn(`[${EXTENSION_NAME}] Placeholder ${placeholderId} was removed from chat before render finished.`);
        return { live: true, missing: true };
    }
    const { msg, idx, swipeIndex } = found;
    if (isContinueBlockingMessage(snap, idx)) {
        deferredCommits.set(placeholderId, { snap, placeholderId, fallback, mutate });
        console.log(`[${EXTENSION_NAME}] Deferred commit for ${placeholderId} until Continue finishes.`);
        return { live: true, deferred: true, msg, idx };
    }
    if (swipeIndex !== null && Array.isArray(msg?.swipes)) {
        if (!msg.extra) msg.extra = {};
        // Shield active swipe's display_text so replaceBlock never overwrites the visible swipe.
        const proxyExtra = new Proxy(msg.extra, {
            get(t, prop) { return prop === "display_text" ? undefined : t[prop]; },
            set(t, prop, val) { if (prop !== "display_text") t[prop] = val; return true; }
        });
        const proxy = { mes: msg.swipes[swipeIndex], extra: proxyExtra, swipes: null, swipe_id: null };
        mutate(proxy);
        msg.swipes[swipeIndex] = proxy.mes;
        await saveChatConditional();
        refreshQueueMarks();
        return { live: true, backgroundSwipe: true, msg, idx };
    }
    const html = mutate(msg);
    try {
        if (html) $(`#${placeholderId}`).replaceWith(html);
    } catch (e) {}
    await saveChatConditional();
    updateMessageBlock(idx, msg);
    kreaRetrySweep(idx, getSettings(), handleRegenerate);
    refreshQueueMarks();
    return { live: true, msg, idx };
}

// ── Message content ───────────────────────────────────────────────────────────

// Swaps the placeholder block for `html` in mes/display_text (appending when it is gone and asked to).
function replaceBlock(msg, placeholderId, html, { appendIfMissing = false } = {}) {
    const swap = (text) => text.replace(placeholderRegex(placeholderId), () => html);
    const mes = msg.mes || "";
    const next = swap(mes);
    msg.mes = (next !== mes || !appendIfMissing) ? next : `${mes}\n\n${html}`;
    if (msg.extra && typeof msg.extra.display_text === "string") {
        const text = msg.extra.display_text;
        const swapped = swap(text);
        msg.extra.display_text = (swapped !== text || !appendIfMissing) ? swapped : `${text}\n\n${html}`;
    }
    syncSwipe(msg);
}

// Records a finished render (variant history + metadata) and swaps the placeholder for the image.
function commitImage(msg, placeholderId, result, { style, rawPrompt }) {
    if (!msg.extra) msg.extra = {};
    if (!msg.extra.krea_history) msg.extra.krea_history = {};
    if (!msg.extra.krea_metadata) msg.extra.krea_metadata = {};
    if (!msg.extra.krea_variant_meta) msg.extra.krea_variant_meta = {};
    if (!msg.extra.krea_variant_meta[placeholderId]) msg.extra.krea_variant_meta[placeholderId] = {};
    msg.extra.krea_metadata[placeholderId] = { style, rawPrompt };
    msg.extra.krea_variant_meta[placeholderId][result.savedPath] = {
        title: result.finalPrompt,
        style,
        rawPrompt,
        width: result.width,
        height: result.height,
    };

    const history = Array.isArray(msg.extra.krea_history[placeholderId]) ? msg.extra.krea_history[placeholderId] : [];
    if (!history.includes(result.savedPath)) history.push(result.savedPath);
    msg.extra.krea_history[placeholderId] = history;

    const html = buildImgTag(placeholderId, {
        src: result.savedPath,
        title: result.finalPrompt,
        width: result.width,
        height: result.height,
        activeIndex: history.indexOf(result.savedPath),
        style,
        rawPrompt
    });
    replaceBlock(msg, placeholderId, html, { appendIfMissing: true });
    return { html, variants: history.length };
}

function failBlock(msg, placeholderId, reason) {
    const html = buildFailedTag(placeholderId, msg, reason);
    replaceBlock(msg, placeholderId, html);
    return html;
}

// Puts the previously active (or latest) saved variant back; null when the image has no history yet.
function restoreLastVariant(msg, placeholderId, fallback) {
    const html = restoreSavedVariantHtml(placeholderId, msg, fallback);
    if (!html) return null;
    replaceBlock(msg, placeholderId, html);
    return html;
}

const progressFor = () => (lbl, pct) => showKreaProgress(lbl, pct, () => stopCurrentGeneration());

// ── 1. Retry of a failed placeholder (no LLM call) ───────────────────────────

export function renderSinglePlaceholder(placeholderId, prompt, width, height) {
    return enqueue({
        kind: "single",
        label: "повтор картинки",
        placeholderId,
        snap: snapshotChat(),
        run: () => runSinglePlaceholder(placeholderId, prompt, width, height),
    });
}

async function runSinglePlaceholder(placeholderId, prompt, width, height) {
    const s = getSettings();
    const live = resolveLive(placeholderId);
    if (!live) {
        toastr.error("Не найдено сообщение для этой плашки.");
        return;
    }
    const { msg: targetMsg, idx: targetIdx, swipeIndex } = live;
    const fallback = { msg: targetMsg, idx: targetIdx };
    const snap = snapshotChat();
    const style = s.clioStyle || "";

    const ctl = beginRun();
    activePlaceholderIds.add(placeholderId);
    rememberChatStyleIfMissing(s);
    rememberPrompt(targetMsg, placeholderId, { prompt, width, height, style: s.clioStyle });

    const spinner = spinnerHtml(placeholderId, "[Рендер картинки…]");
    if (swipeIndex !== null && Array.isArray(targetMsg.swipes)) {
        targetMsg.swipes[swipeIndex] = targetMsg.swipes[swipeIndex].replace(placeholderRegex(placeholderId), () => spinner);
        await saveChatConditional();
    } else {
        replaceBlock(targetMsg, placeholderId, spinner);
        try { $(`#${placeholderId}`).replaceWith(spinner); } catch (e) {}
        await saveChatConditional();
        updateMessageBlock(targetIdx, targetMsg);
    }

    showKreaProgress("Рендер картинки…", null, () => stopCurrentGeneration());
    setKreaProgressMeta({});
    const itemLink = linkItemController();

    try {
        const result = await renderWithRetry({
            promptText: prompt,
            dimensions: (width && height) ? { width, height } : null,
            settings: s,
            charName: snap.charName,
            onProgress: progressFor(),
            onPreview: setKreaProgressPreview,
            signal: itemLink.signal
        });

        const res = await applyToTarget(snap, placeholderId, fallback,
            (msg) => commitImage(msg, placeholderId, result, { style, rawPrompt: prompt }).html);
        if (!res.missing) {
            toastr.success(res.deferred
                ? "Картинка готова — появится сразу после «Продолжить»!"
                : res.live ? "Картинка готова!" : "Картинка готова (в фоновом чате)!");
        }
    } catch (e) {
        const skipped = skipRequested && !ctl.signal.aborted;
        const aborted = isAborted(e, ctl) || skipped;
        if (aborted) {
            console.log(`[${EXTENSION_NAME}] Single render ${skipped ? "skipped" : "aborted"}.`);
        } else {
            console.error(`[${EXTENSION_NAME}] Single render error:`, e);
            toastr.error(`Ошибка рендера: ${e.message}`);
        }
        await applyToTarget(snap, placeholderId, fallback,
            (msg) => failBlock(msg, placeholderId, skipped ? "пропущено" : aborted ? "отменено" : e.message));
    } finally {
        skipRequested = false;
        activePlaceholderIds.delete(placeholderId);
        itemLink.dispose();
        endRun(ctl);
    }
}

// ── 2. Tags in a fresh character message ─────────────────────────────────────

// `force`: the quick button renders the tags even while auto-generation is switched off.
export function handleIncomingMessage(messageId, { force = false } = {}) {
    const s = getSettings();
    if (!force && (!s.enabled || s.triggerMode === "manual")) return;
    const chat = getContext().chat;
    if (!chat || !chat.length) return;
    const idx = (typeof messageId === "number" && messageId >= 0 && messageId < chat.length) ? messageId : chat.length - 1;
    const msg = chat[idx];
    // Every rendered character message passes through here: queue only the ones with new tags.
    if (!msg || msg.is_user || msg.is_system || !extractKreaTags(msg.mes).length) return;
    const snap = snapshotChat();
    // Avoid queueing duplicate incoming jobs for the same message (e.g. Continue fired before queued job ran).
    if (jobQueue.some(j => j.kind === "incoming" && j.msgIndex === idx && (!j.snap?.chatId || j.snap.chatId === snap.chatId))) {
        return;
    }
    const plan = takePlan(s, getContext());
    enqueue({
        kind: "incoming",
        label: "картинки ответа",
        placeholderId: null,
        msgIndex: idx,
        snap,
        run: () => runIncomingMessage(idx, { force, plan }),
    });
}

async function runIncomingMessage(messageId, { force = false, plan } = {}) {
    const s = getSettings();
    if (!force && (!s.enabled || s.triggerMode === "manual")) return;

    const chat = getContext().chat;
    if (!chat || !chat.length) return;

    const msgIndex = (typeof messageId === "number" && messageId >= 0 && messageId < chat.length)
        ? messageId
        : chat.length - 1;
    const lastMsg = chat[msgIndex];
    if (!lastMsg || lastMsg.is_user || lastMsg.is_system) return;

    const matches = extractKreaTags(lastMsg.mes);
    if (!matches || matches.length === 0) return;

    const snap = snapshotChat();
    const fallback = { msg: lastMsg, idx: msgIndex };
    const ctl = beginRun({ incoming: true });
    rememberChatStyleIfMissing(s);

    const batchPlaceholderIds = [];
    try {
        const maxImages = Math.max(1, parseInt(s.imageCount) || 1);
        const activeMatches = matches.slice(0, maxImages);
        const batchId = Date.now();
        const idOf = (i) => `krea-img-${batchId}-${i}`;

        let modifiedMes = lastMsg.mes;
        const hasDisplayText = lastMsg.extra && typeof lastMsg.extra.display_text === "string";
        let modifiedDisplay = hasDisplayText ? lastMsg.extra.display_text : null;

        // Replace tags from right to left so indices remain stable
        for (let i = matches.length - 1; i >= 0; i--) {
            const m = matches[i];
            if (i < maxImages) {
                const pid = idOf(i);
                const cast = identifyCast(m, plan);
                if (cast.length) {
                    lastMsg.extra ??= {};
                    (lastMsg.extra.krea_cast ??= {})[pid] = cast;
                }
                m.prompt = expandVisual(m.prompt, plan);
                if (plan?.autoScene && m.scene) {
                    lastMsg.extra ??= {};
                    (lastMsg.extra.krea_scenes ??= {})[pid] = m.scene;
                }
                batchPlaceholderIds.push(pid);
                activePlaceholderIds.add(pid);
                rememberPrompt(lastMsg, pid, { prompt: m.prompt, width: m.width, height: m.height, style: s.clioStyle });
                const placeholder = spinnerHtml(pid, `[Рендер картинки (${i + 1}/${activeMatches.length})…]`);
                modifiedMes = modifiedMes.substring(0, m.index) + placeholder + modifiedMes.substring(m.index + m.length);
                if (hasDisplayText && m.raw) {
                    const pos = modifiedDisplay.lastIndexOf(m.raw);
                    if (pos !== -1) modifiedDisplay = modifiedDisplay.substring(0, pos) + placeholder + modifiedDisplay.substring(pos + m.raw.length);
                }
            } else {
                // Cut surplus tags exceeding limit
                modifiedMes = modifiedMes.substring(0, m.index) + modifiedMes.substring(m.index + m.length);
                if (hasDisplayText && m.raw) {
                    const pos = modifiedDisplay.lastIndexOf(m.raw);
                    if (pos !== -1) modifiedDisplay = modifiedDisplay.substring(0, pos) + modifiedDisplay.substring(pos + m.raw.length);
                }
            }
        }

        lastMsg.mes = modifiedMes.trim();
        if (hasDisplayText) {
            lastMsg.extra.display_text = modifiedDisplay.trim();
        }
        syncSwipe(lastMsg);
        await saveChatConditional();
        updateMessageBlock(msgIndex, lastMsg);

        const cancelFrom = async (from) => {
            for (let rem = from; rem < activeMatches.length; rem++) {
                const pid = idOf(rem);
                await applyToTarget(snap, pid, fallback, (msg) => failBlock(msg, pid, "отменено"));
                activePlaceholderIds.delete(pid);
            }
        };

        // Sequentially process each active match with ComfyUI
        for (let idx = 0; idx < activeMatches.length; idx++) {
            if (ctl.signal.aborted) {
                console.log(`[${EXTENSION_NAME}] Loop aborted, stopping remaining images.`);
                await cancelFrom(idx);
                break;
            }

            const item = activeMatches[idx];
            const placeholderId = idOf(idx);
            let promptText = item.prompt;

            // Preview prompt popup if requested
            if (s.previewPrompt) {
                const $content = $(`
                    <div style="display:flex; flex-direction:column; gap:8px;">
                        <div style="font-size:0.85rem; color:var(--krea-muted);">Проверь или поправь промт:</div>
                        <textarea class="text_pole krea-preview-area" style="height:140px; resize:vertical; font-family:monospace; font-size:0.85rem;"></textarea>
                    </div>
                `);
                $content.find(".krea-preview-area").val(promptText);

                const popup = new Popup($content, POPUP_TYPE.CONFIRM, "Промт картинки", { okButton: "Рендер в ComfyUI", cancelButton: "Пропустить", wide: true });
                const confirmed = await popup.show();
                if (ctl.signal.aborted) {
                    await cancelFrom(idx);
                    break;
                }
                if (!confirmed) {
                    if (isSameChat(snap)) {
                        await removePlaceholderFromChat(placeholderId);
                    } else {
                        await applyToTarget(snap, placeholderId, fallback, (msg) => { replaceBlock(msg, placeholderId, ""); return ""; });
                    }
                    activePlaceholderIds.delete(placeholderId);
                    continue;
                }
                promptText = String($content.find(".krea-preview-area").val() || "").trim() || promptText;
                if (isSameChat(snap)) {
                    const live = resolveLive(placeholderId);
                    if (live) rememberPrompt(live.msg, placeholderId, { prompt: promptText, width: item.width, height: item.height, style: s.clioStyle });
                }
            }

            showKreaProgress("Подготовка рендера…", null, () => stopCurrentGeneration());
            setKreaProgressMeta({
                index: idx + 1,
                total: activeMatches.length,
                onSkip: activeMatches.length > 1 ? skipCurrentGeneration : null
            });
            const itemLink = linkItemController();

            // Snapshot style + modifiers for this item so a mid-batch style switch matches its metadata.
            const itemStyle = s.clioStyle || "";
            const itemSettings = { ...s, clioStyle: itemStyle, styleMods: { ...(s.styleMods || {}) } };

            try {
                const result = await renderWithRetry({
                    promptText,
                    dimensions: (item.width && item.height) ? { width: item.width, height: item.height } : null,
                    settings: itemSettings,
                    charName: snap.charName,
                    onProgress: progressFor(),
                    onPreview: setKreaProgressPreview,
                    signal: itemLink.signal
                });

                const res = await applyToTarget(snap, placeholderId, fallback,
                    (msg) => commitImage(msg, placeholderId, result, { style: itemStyle, rawPrompt: promptText }).html);
                const counter = `(${idx + 1}/${activeMatches.length})`;
                if (!res.missing) {
                    toastr.success(res.deferred
                        ? `Картинка ${counter} готова — появится после «Продолжить»!`
                        : res.live ? `Картинка ${counter} готова!` : `Картинка ${counter} готова (в фоновом чате)!`);
                }
            } catch (e) {
                const wasSkipped = skipRequested && !ctl.signal.aborted;
                const aborted = !wasSkipped && isAborted(e, ctl);
                if (aborted) {
                    console.log(`[${EXTENSION_NAME}] Generation aborted for placeholder ${placeholderId}`);
                } else if (!wasSkipped) {
                    console.error(`[${EXTENSION_NAME}] Render failed:`, e);
                    toastr.error(`Ошибка рендера: ${e.message}`);
                }
                const reason = wasSkipped ? "пропущено" : aborted ? "отменено" : e.message;
                await applyToTarget(snap, placeholderId, fallback, (msg) => failBlock(msg, placeholderId, reason));
                if (aborted) {
                    await cancelFrom(idx + 1);
                    break;
                }
            } finally {
                skipRequested = false;
                activePlaceholderIds.delete(placeholderId);
                itemLink.dispose();
                hideKreaProgress();
            }
        }
    } finally {
        for (const pid of batchPlaceholderIds) activePlaceholderIds.delete(pid);
        endRun(ctl);
    }
}

// ── 3. Direct Regeneration (↻) — NO LLM CALL! ─────────────────────────────────

/**
 * A new variant of a rendered image. `rawPrompt` may be an edited prompt (✎) and `styleOverride`
 * a style for this one variant (the global / chat style stays as it is). Arguments are taken at
 * the click, so ↻ pressed several times queues several variants.
 */
export function handleRegenerate(args) {
    const s = getSettings();
    const hasOverride = args.styleOverride !== undefined;
    const style = hasOverride ? args.styleOverride : (s.clioStyle || "");
    const label = hasOverride
        ? `вариант в стиле «${isNoStyle(style) ? "без стиля" : styleLabel(style)}»`
        : args.edited ? "вариант с правленым промтом" : "новый вариант";
    return enqueue({
        kind: "regenerate",
        label,
        placeholderId: args.placeholderId,
        snap: snapshotChat(),
        run: () => runRegenerate({ ...args, style, clearMods: hasOverride }),
    });
}

async function runRegenerate({ message, msgIndex, placeholderId, prompt, width, height, rawPrompt, style, clearMods = false, activeIndex = null }) {
    const s = getSettings();
    // The chat may have been re-rendered or reopened since the click: work on the live message.
    const live = resolveLive(placeholderId);
    if (!live) {
        toastr.warning("ImageGen: картинка для нового варианта не найдена.");
        return;
    }
    message = live.msg;
    msgIndex = live.idx;
    const swipeIndex = live.swipeIndex;
    const sourceText = (swipeIndex !== null && Array.isArray(message.swipes)) ? (message.swipes[swipeIndex] || "") : (message.mes || "");

    const ctl = beginRun();
    activePlaceholderIds.add(placeholderId);
    const snap = snapshotChat();
    const fallback = { msg: message, idx: msgIndex };
    // Per-image style override starts clean without global Atlas modifiers.
    const renderSettings = { ...s, clioStyle: style, styleMods: clearMods ? {} : { ...(s.styleMods || {}) } };
    // What the image on screen was made with, to put it back unchanged if this variant fails.
    const prevMeta = { ...(message.extra?.krea_metadata?.[placeholderId] || {}) };
    const idxMatch = sourceText.match(new RegExp(`data-kreaid="${placeholderId}"[^>]*?data-active-index="(\\d+)"`, "i"));
    const prevIndex = typeof activeIndex === "number" ? activeIndex : (idxMatch ? parseInt(idxMatch[1]) : null);

    const effectiveRawPrompt = (rawPrompt ?? prompt ?? "");
    rememberPrompt(message, placeholderId, { prompt: effectiveRawPrompt, width, height, style });

    // Swap the image for a spinner now that the generation lock is held
    const placeholder = spinnerHtml(placeholderId, "[Генерация нового варианта…]", "color:var(--krea-accent, #06b6d4); font-style:italic; margin:10px 0;");
    const inlineRegex = new RegExp(`<!-- krea-inline-start:${placeholderId} -->[\\s\\S]*?<!-- krea-inline-end:${placeholderId} -->`, "g");
    const toSpinner = (text) => text.includes(`krea-inline-start:${placeholderId}`)
        ? text.replace(inlineRegex, () => placeholder)
        : text.replace(placeholderRegex(placeholderId), () => placeholder);
    if (swipeIndex !== null && Array.isArray(message.swipes)) {
        message.swipes[swipeIndex] = toSpinner(sourceText);
        await saveChatConditional();
    } else {
        message.mes = toSpinner(message.mes || "");
        if (message.extra && typeof message.extra.display_text === "string") {
            message.extra.display_text = toSpinner(message.extra.display_text);
        }
        syncSwipe(message);
        try { $(`#${placeholderId}`).replaceWith(placeholder); } catch (e) {}
        await saveChatConditional();
        updateMessageBlock(msgIndex, message);
    }
    refreshQueueMarks();

    showKreaProgress("Перегенерация варианта в ComfyUI…", null, () => stopCurrentGeneration());
    setKreaProgressMeta({});
    const itemLink = linkItemController();

    try {
        const result = await renderWithRetry({
            promptText: effectiveRawPrompt,
            dimensions: (width && height) ? { width, height } : null,
            settings: renderSettings,
            charName: snap.charName,
            onProgress: progressFor(),
            onPreview: setKreaProgressPreview,
            signal: itemLink.signal
        });

        let variants = 0;
        const res = await applyToTarget(snap, placeholderId, fallback, (msg) => {
            const out = commitImage(msg, placeholderId, result, { style, rawPrompt: effectiveRawPrompt });
            variants = out.variants;
            return out.html;
        });
        const styleNote = !isNoStyle(style) ? `, стиль: ${styleLabel(style)}` : "";
        if (!res.missing) {
            toastr.success(res.deferred
                ? `Новый вариант готов${styleNote} — появится после «Продолжить»!`
                : `Новый вариант готов${res.live ? "" : " в фоновом чате"}${styleNote} (в истории: ${variants})`);
        }
    } catch (e) {
        const skipped = skipRequested && !ctl.signal.aborted;
        const aborted = isAborted(e, ctl) || skipped;
        if (aborted) {
            console.log(`[${EXTENSION_NAME}] Regeneration ${skipped ? "skipped" : "aborted"}.`);
            if (!skipped) toastr.info("ImageGen: перегенерация отменена.");
        } else {
            console.error(`[${EXTENSION_NAME}] Regeneration failed:`, e);
            toastr.error(`Перегенерация не удалась: ${e.message}`);
        }

        // Restore the previous variant so the spinner is never left stuck
        await applyToTarget(snap, placeholderId, fallback, (msg) =>
            restoreLastVariant(msg, placeholderId, {
                title: prompt, width, height,
                style: prevMeta.style ?? style,
                rawPrompt: prevMeta.rawPrompt ?? effectiveRawPrompt,
                preferredIndex: prevIndex,
            })
            ?? failBlock(msg, placeholderId, skipped ? "пропущено" : aborted ? "отменено" : e.message));
    } finally {
        skipRequested = false;
        activePlaceholderIds.delete(placeholderId);
        itemLink.dispose();
        endRun(ctl);
    }
}

export const isGeneratingNow = () => isGenerating;

// "Retry" on a failed placeholder re-renders from the saved prompt (no LLM call).
setFailedRetryHandler(({ placeholderId, prompt, width, height }) =>
    renderSinglePlaceholder(placeholderId, prompt, width, height));
