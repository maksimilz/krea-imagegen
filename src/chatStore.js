import { getContext } from "../../../../extensions.js";
import { saveChat, saveChatConditional, updateMessageBlock } from "../../../../../script.js";
import { escapeHtml, escapeQuoteChars, fixKreaImgQuotes } from "./utils.js";

// Syncs the current message text into its active swipe slot if swipes exist.
export function syncSwipe(msg) {
    if (Array.isArray(msg?.swipes) && typeof msg.swipe_id === "number") {
        msg.swipes[msg.swipe_id] = msg.mes;
    }
}

export function spinnerHtml(placeholderId, label, style = "") {
    const styleAttr = style ? ` style="${style}"` : "";
    return `<div id="${placeholderId}" class="krea-img-placeholder"${styleAttr}><i class="fa-solid fa-spinner fa-spin"></i> ${label}</div>`;
}

export function buildInlineImgInner({ placeholderId, src, title, width, height, activeIndex, style, rawPrompt }) {
    const styleAttr = (style !== undefined && style !== null) ? ` data-style="${escapeHtml(style)}"` : "";
    const rawPromptAttr = rawPrompt !== undefined && rawPrompt !== null ? ` data-rawprompt="${escapeHtml(rawPrompt)}"` : "";
    return `<img src="${escapeQuoteChars(src)}" title="${escapeHtml(title)}" alt="KreaInline" loading="lazy" decoding="async" data-kreaid="${placeholderId}" data-width="${width}" data-height="${height}" data-active-index="${activeIndex}"${styleAttr}${rawPromptAttr} style="max-width:100%; border-radius:8px; display:block; cursor:zoom-in;" />`;
}

export function buildImgTag(placeholderId, opts) {
    return `<!-- krea-inline-start:${placeholderId} --><div id="${placeholderId}" class="krea-img-wrapper">\n${buildInlineImgInner({ placeholderId, ...opts })}\n</div><!-- krea-inline-end:${placeholderId} -->`;
}

// Repairs Krea <img> tags saved before quotes were escaped; true when the message changed.
export function repairKreaImgQuotes(msg) {
    let changed = false;
    const fix = (text) => {
        const next = fixKreaImgQuotes(text);
        if (next !== text) changed = true;
        return next;
    };
    msg.mes = fix(msg.mes);
    if (typeof msg.extra?.display_text === "string") msg.extra.display_text = fix(msg.extra.display_text);
    if (Array.isArray(msg.swipes)) msg.swipes = msg.swipes.map(fix);
    return changed;
}

export function cleanOrphanedStopButtons(chat = null, onlyIndex = null) {
    const list = chat || getContext().chat || [];
    const stopBtnRegex = /<button\b[^>]*?class=["'][^"']*krea-ph-stop-btn[^"']*["'][\s\S]*?<\/button>/gi;
    const genericStopBtnRegex = /<button\b[^>]*title=["']Stop generation[^"']*["'][\s\S]*?<\/button>/gi;
    const hasKreaBlock = /krea-(?:img-placeholder|img-wrapper|ph-stop-btn|inline-start)/i;
    let modified = false;

    const start = (typeof onlyIndex === "number" && onlyIndex >= 0 && onlyIndex < list.length) ? onlyIndex : 0;
    const end = (typeof onlyIndex === "number" && onlyIndex >= 0 && onlyIndex < list.length) ? onlyIndex + 1 : list.length;

    for (let i = start; i < end; i++) {
        const msg = list[i];
        if (typeof msg?.mes === "string" && hasKreaBlock.test(msg.mes) && (stopBtnRegex.test(msg.mes) || genericStopBtnRegex.test(msg.mes))) {
            msg.mes = msg.mes.replace(stopBtnRegex, "").replace(genericStopBtnRegex, "").trim();
            if (msg.extra && typeof msg.extra.display_text === "string") {
                msg.extra.display_text = msg.extra.display_text.replace(stopBtnRegex, "").replace(genericStopBtnRegex, "").trim();
            }
            syncSwipe(msg);
            modified = true;
            if (typeof updateMessageBlock === "function") {
                updateMessageBlock(i, msg);
            }
        }
    }

    if (modified) {
        const save = typeof saveChatConditional === "function" ? saveChatConditional() : saveChat();
        Promise.resolve(save).catch((e) => console.warn("[Krea-ImageGen] Save failed after cleanup:", e));
    }
}

// ── Prompt persistence: keeps the prompt alive across failures / reloads ──────

export function rememberPrompt(msg, placeholderId, spec) {
    if (!msg || !placeholderId || !spec?.prompt) return;
    if (!msg.extra) msg.extra = {};
    if (!msg.extra.krea_prompts) msg.extra.krea_prompts = {};
    msg.extra.krea_prompts[placeholderId] = {
        prompt: spec.prompt,
        width: spec.width || null,
        height: spec.height || null,
        style: spec.style ?? ""
    };
}

export function getRememberedPrompt(msg, placeholderId, el = null) {
    const saved = msg?.extra?.krea_prompts?.[placeholderId];
    if (saved?.prompt) return saved;
    // Fallback: attributes baked into the failed placeholder itself
    const prompt = el?.getAttribute?.("data-krea-prompt");
    if (prompt) {
        return {
            prompt,
            width: parseInt(el.getAttribute("data-krea-w")) || null,
            height: parseInt(el.getAttribute("data-krea-h")) || null,
            style: ""
        };
    }
    return null;
}

export function buildFailedTag(placeholderId, msg, errorMsg) {
    const spec = msg?.extra?.krea_prompts?.[placeholderId];
    const oneLine = String(spec?.prompt || "").replace(/\s+/g, " ").trim();
    const attrs = oneLine
        ? ` data-krea-failed="1" data-krea-w="${spec.width || ""}" data-krea-h="${spec.height || ""}" data-krea-prompt="${escapeHtml(oneLine)}"`
        : ` data-krea-failed="1"`;
    const details = oneLine
        ? `<details class="krea-failed-prompt"><summary>Промт сохранён</summary>${escapeHtml(oneLine)}</details>`
        : "";
    return `<div id="${placeholderId}" class="krea-img-placeholder krea-failed"${attrs} style="color:#ef4444; border-color:rgba(239,68,68,0.4);"><i class="fa-solid fa-triangle-exclamation"></i> [ImageGen: ошибка рендера — ${escapeHtml(errorMsg)}]${details}</div>`;
}

export function placeholderRegex(placeholderId) {
    return new RegExp(`(?:<!-- krea-inline-start:${placeholderId} -->)?<div id="${placeholderId}"[\\s\\S]*?<\\/div>(?:<!-- krea-inline-end:${placeholderId} -->)?(?:\\s*<button[^>]*class=["'][^"']*krea-ph-stop-btn[^"']*["'][\\s\\S]*?<\\/button>)?`, "gi");
}

// Turns spinners left behind by a reload / crash / Continue overwrite into restored images or retryable placeholders.
const STALE_SPINNER_REGEX = /<div id="(krea-img-[\w-]+)" class="[^"]*krea-img-placeholder[^"]*"[^>]*><i class="fa-solid fa-spinner fa-spin"><\/i> \[(?:Rendering|Generating|Рендер|Генерация)[\s\S]*?<\/div>/g;

export function restoreSavedVariantHtml(placeholderId, msg, fallback = {}) {
    const history = msg?.extra?.krea_history?.[placeholderId];
    if (!Array.isArray(history) || !history.length) return null;
    const pref = fallback.preferredIndex;
    const idx = (typeof pref === "number" && pref >= 0 && pref < history.length) ? pref : history.length - 1;
    const src = history[idx];
    const vMeta = msg.extra?.krea_variant_meta?.[placeholderId]?.[src];
    const meta = msg.extra?.krea_metadata?.[placeholderId];
    const spec = msg.extra?.krea_prompts?.[placeholderId];
    const title = vMeta?.title ?? fallback.title ?? spec?.prompt ?? "";
    const width = vMeta?.width ?? fallback.width ?? spec?.width ?? 1024;
    const height = vMeta?.height ?? fallback.height ?? spec?.height ?? 1024;
    const style = vMeta?.style ?? fallback.style ?? meta?.style ?? spec?.style ?? "";
    const rawPrompt = vMeta?.rawPrompt ?? fallback.rawPrompt ?? meta?.rawPrompt ?? spec?.prompt ?? "";
    return buildImgTag(placeholderId, { src, title, width, height, activeIndex: idx, style, rawPrompt });
}

export async function recoverStalePlaceholders({ activeIds = null } = {}) {
    const chat = getContext().chat || [];
    const recoveredIndices = [];
    for (let i = 0; i < chat.length; i++) {
        const msg = chat[i];
        if (!msg) continue;
        const swap = (str) => str.replace(STALE_SPINNER_REGEX, (all, id) => {
            if (activeIds && activeIds.has(id)) return all;
            return restoreSavedVariantHtml(id, msg) ?? buildFailedTag(id, msg, "прервано");
        });
        let changed = false;
        if (typeof msg.mes === "string" && msg.mes.includes("fa-spinner")) {
            const next = swap(msg.mes);
            if (next !== msg.mes) {
                msg.mes = next;
                if (msg.extra && typeof msg.extra.display_text === "string") {
                    msg.extra.display_text = swap(msg.extra.display_text);
                }
                syncSwipe(msg);
                changed = true;
            }
        }
        if (Array.isArray(msg.swipes)) {
            for (let sIdx = 0; sIdx < msg.swipes.length; sIdx++) {
                if (sIdx === msg.swipe_id) continue;
                const sText = msg.swipes[sIdx];
                if (typeof sText === "string" && sText.includes("fa-spinner")) {
                    const next = swap(sText);
                    if (next !== sText) {
                        msg.swipes[sIdx] = next;
                        changed = true;
                    }
                }
            }
        }
        if (!changed) continue;
        recoveredIndices.push(i);
        if (typeof updateMessageBlock === "function") updateMessageBlock(i, msg);
    }
    if (recoveredIndices.length) {
        await (typeof saveChatConditional === "function" ? saveChatConditional() : saveChat());
        console.log(`[Krea-ImageGen] Recovered interrupted renders in ${recoveredIndices.length} message(s).`);
    }
    return recoveredIndices;
}

export async function removePlaceholderFromChat(placeholderId) {
    const chat = getContext().chat || [];
    const phRegex = new RegExp(`[\\n\\s]*(?:<!-- krea-inline-start:${placeholderId} -->)?<div id="${placeholderId}"[\\s\\S]*?<\\/div>(?:<!-- krea-inline-end:${placeholderId} -->)?[\\n\\s]*`, "gi");

    let modified = false;
    for (let i = chat.length - 1; i >= 0; i--) {
        const msg = chat[i];
        if (typeof msg?.mes === "string" && msg.mes.includes(placeholderId)) {
            msg.mes = msg.mes.replace(phRegex, "\n\n").trim();
            if (msg.extra && typeof msg.extra.display_text === "string") {
                msg.extra.display_text = msg.extra.display_text.replace(phRegex, "\n\n").trim();
            }
            syncSwipe(msg);
            modified = true;
            if (typeof updateMessageBlock === "function") {
                updateMessageBlock(i, msg);
            }
            break;
        }
        if (Array.isArray(msg?.swipes)) {
            const sIdx = msg.swipes.findIndex(t => typeof t === "string" && t.includes(placeholderId));
            if (sIdx !== -1) {
                msg.swipes[sIdx] = msg.swipes[sIdx].replace(phRegex, "\n\n").trim();
                modified = true;
                break;
            }
        }
    }

    try {
        $(`#${placeholderId}`).remove();
    } catch (e) {}

    if (modified) {
        await (typeof saveChatConditional === "function" ? saveChatConditional() : saveChat());
    }
}

/**
 * Edits one message of a chat that is no longer open: reads its file, applies `mutate` to the message
 * holding `placeholderId` and writes the file back. Never writes from memory — ST refills its global
 * `chat` array in place on a chat switch, so an in-memory copy may already hold another chat.
 * Returns `true` on save, `"reopened"` if the user switched back to this chat mid-request, or `false`.
 */
export async function patchInactiveChat(snap, placeholderId, mutate, { isSameChatFn = null } = {}) {
    try {
        if (!snap?.chatId || (!snap.groupId && !snap.charAvatar)) return false;
        const context = getContext();
        const headers = context.getRequestHeaders();
        const target = snap.groupId
            ? { get: "/api/chats/group/get", save: "/api/chats/group/save", body: { id: snap.chatId } }
            : { get: "/api/chats/get", save: "/api/chats/save", body: { ch_name: snap.charName, file_name: snap.chatId, avatar_url: snap.charAvatar } };

        const res = await fetch(target.get, { method: "POST", cache: "no-cache", headers, body: JSON.stringify(target.body) });
        if (!res.ok) return false;
        const data = await res.json();
        if (!Array.isArray(data) || data.length < 2) return false;

        // Abort before writing if the user switched back to this chat while /get was in flight.
        if (isSameChatFn && isSameChatFn(snap)) return "reopened";

        // data[0] is the chat header; search active mes first, then inactive swipes.
        const messages = data.slice(1).reverse();
        let targetMsg = messages.find(m => typeof m?.mes === "string" && m.mes.includes(placeholderId));
        if (targetMsg) {
            mutate(targetMsg);
        } else {
            let patchedSwipe = false;
            for (const m of messages) {
                if (!Array.isArray(m?.swipes)) continue;
                const sIdx = m.swipes.findIndex(t => typeof t === "string" && t.includes(placeholderId));
                if (sIdx !== -1) {
                    if (!m.extra) m.extra = {};
                    const proxyExtra = new Proxy(m.extra, {
                        get(t, prop) { return prop === "display_text" ? undefined : t[prop]; },
                        set(t, prop, val) { if (prop !== "display_text") t[prop] = val; return true; }
                    });
                    const proxy = { mes: m.swipes[sIdx], extra: proxyExtra, swipes: null, swipe_id: null };
                    mutate(proxy);
                    m.swipes[sIdx] = proxy.mes;
                    patchedSwipe = true;
                    break;
                }
            }
            if (!patchedSwipe) return false;
        }

        if (isSameChatFn && isSameChatFn(snap)) return "reopened";

        const save = await fetch(target.save, {
            method: "POST",
            cache: "no-cache",
            headers,
            body: JSON.stringify({ ...target.body, chat: data, force: true }),
        });
        return save.ok;
    } catch (err) {
        console.warn("[Krea-ImageGen] Failed to update background chat:", err);
        return false;
    }
}
