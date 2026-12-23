import { getContext } from "../../../../extensions.js";
import { EXTENSION_NAME } from "./data.js";
import { buildKrea1PassInstruction, buildKreaReminder, KREA_DIRECTIVE_MARKER, resolvePromptFormat } from "./kreaPrompts.js";
import { getSettings, KREA_BLOCK_REGEX, decodeHtml } from "./utils.js";
import { expandAppearanceTags } from "./appearance.js";
import { preparePlan } from "./visualMemory.js";
import { FILL_MARKER } from "./visualFill.js";
import { ensureAtlas, isNoStyle } from "./styleLibrary.js";

// ── 1-Pass Prompt Injection ──────────────────────────────────────────────────
// Injects illustration rules directly into the character context before sending.
// The LLM writes its normal story and immediately outputs <img prompt="..." width="..." height="...">
// NO SECOND LLM GENERATION IS PERFORMED!

// Only our own image reminders, current "[Illustrations — …]" and the older "[System Note: Illustrations — …]";
// any other [System Note: …] from the preset or lorebooks stays intact.
const REMINDER_REGEX = /\n*\[(?:System Note:\s*)?Illustrations\b[^\]]*?(?:<img|image tag)[^\]]*\]/gi;

const normStyleId = (id) => (isNoStyle(id) ? "" : String(id).trim());
const ANIMA_HEAD_RE = /^masterpiece,\s*best quality\b/i;
const MOSS_HEAD_RE = /^best quality,\s*highres\b/i;

function promptMatchesFormat(prompt, wantFormat) {
    if (!wantFormat) return true;
    const isAnima = ANIMA_HEAD_RE.test(prompt);
    const isMoss = MOSS_HEAD_RE.test(prompt);
    if (wantFormat === "anima") return isAnima;
    if (wantFormat === "moss") return isMoss;
    return !isAnima && !isMoss;
}

// Only compact references when appearance cues are present. Never edit stored prompts.
function appearanceReference(prompt) {
    const sentences = prompt.split(/(?<=[.!?])\s+/);
    const looks = sentences.filter(line =>
        /\b(?:hair\w*|eyes?|\w+[- ]eyed|skin\w*|complexion|freckles?|scars?|scarred|braids?|ponytail|beard\w*|bald|build|ears?|twenties|thirties|forties|fifties|sixties|seventies|years? old)\b/i.test(line)
    );
    return looks.length ? looks.join(" ") : prompt;
}

// Turns a stored image block back into the compact tag the model originally wrote,
// filtering out prompts from a different visual style or incompatible prompt format (tags vs prose).
function blockToTag(block, { currentStyle, wantFormat, includeDims = true } = {}) {
    const promptMatch = block.match(/data-(?:rawprompt|krea-prompt)="([^"]*)"/i);
    if (!promptMatch) return "";
    // Skip prompts drawn in a different style so old medium/lens/style wording does not leak after a style switch.
    const styleMatch = block.match(/data-style="([^"]*)"/i);
    if (currentStyle !== undefined) {
        if (styleMatch) {
            if (normStyleId(decodeHtml(styleMatch[1])) !== currentStyle) return "";
        } else if (currentStyle !== "") {
            return "";
        }
    }
    // Old prompts may hold {Name} tags from saved looks: show the model the full text, not the tag.
    const prompt = expandAppearanceTags(decodeHtml(promptMatch[1])).replace(/"/g, "'").replace(/\s+/g, " ").trim();
    if (!prompt) return "";
    // Skip prompts from an incompatible workflow format (Anima / MOSS / Prose).
    if (!promptMatchesFormat(prompt, wantFormat)) return "";
    if (wantFormat === "prose") return appearanceReference(prompt);
    const w = includeDims ? block.match(/data-(?:width|krea-w)="(\d+)"/i)?.[1] : null;
    const h = includeDims ? block.match(/data-(?:height|krea-h)="(\d+)"/i)?.[1] : null;
    return `<img prompt="${prompt}"${w && h ? ` width="${w}" height="${h}"` : ""}>`;
}

/**
 * Removes all image HTML from the outgoing history and returns the newest `keep` prompts
 * as <img prompt> tags (oldest first). The history is stripped the same way on every turn,
 * so it stays byte-identical and the provider's prompt cache survives; the recent prompts
 * travel inside the directive instead, which is rebuilt every turn anyway.
 */
function stripImageHistory(messages, keep, filterOpts = {}) {
    const recent = [];
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (typeof msg.content !== "string") continue;
        let text = msg.content.replace(REMINDER_REGEX, "");
        const blocks = text.match(KREA_BLOCK_REGEX) || [];
        if (blocks.length) {
            // Right-to-left so the latest images in the latest message win the budget.
            for (let j = blocks.length - 1; j >= 0 && recent.length < keep; j--) {
                const tag = blockToTag(blocks[j], filterOpts);
                if (tag && !recent.includes(tag)) recent.push(tag);
            }
            text = text.replace(KREA_BLOCK_REGEX, "").replace(/\n{3,}/g, "\n\n");
        }
        if (text !== msg.content) msg.content = text.trim();
    }
    return recent.reverse();
}

// Insert point for the directive: immediately AFTER the last user message (depth 0),
// right before any trailing post-history system block — keeps the entire chat history
// byte-identical for prompt caching while letting the preset's post-history keep the final word.
function findDirectiveIndex(messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === "user") return i + 1;
    }
    let idx = messages.length;
    while (idx > 0 && messages[idx - 1].role === "assistant") idx--;
    return idx;
}

// CHAT_COMPLETION_PROMPT_READY doesn't say what is being generated, so the type comes from GENERATION_STARTED.
let generationType = "normal";
const NO_IMAGE_TYPES = new Set(["quiet", "impersonate", "continue"]); // summaries, other extensions, user's own lines, continuations

export function trackGenerationType(type, _params, dryRun) {
    if (!dryRun) generationType = type || "normal";
}

export function resetGenerationType() {
    generationType = "normal";
}

export async function handlePromptInjection(data) {
    const s = getSettings();
    if (!s.enabled) return;
    if (data?.dryRun) return;

    const messages = data?.chat || data?.messages || (Array.isArray(data) ? data : null);
    if (!messages || !Array.isArray(messages) || messages.length === 0) return;
    // SillyTavern also emits CHAT_COMPLETION_PROMPT_READY for generateRaw.
    if (messages.some(m => typeof m.content === "string" && m.content.includes(FILL_MARKER))) return;

    // Always strip our HTML blocks even for quiet/impersonate/continue so summaries & trackers stay clean.
    if (NO_IMAGE_TYPES.has(generationType)) {
        stripImageHistory(messages, 0);
        return;
    }

    if (messages.some(m => typeof m.content === "string" && m.content.includes(KREA_DIRECTIVE_MARKER))) return;

    let wantImages = s.triggerMode !== "manual";
    if (wantImages && s.triggerMode === "frequency") {
        const chat = getContext().chat || [];
        const aiMsgCount = chat.filter(m => !m.is_user && !m.is_system).length;
        const freq = Math.max(1, parseInt(s.autoGenFreq) || 3);
        // A swipe rewrites the last reply instead of adding one, so it keeps that reply's turn number.
        const replacesLast = generationType === "swipe";
        wantImages = (aiMsgCount + (replacesLast ? 0 : 1)) % freq === 0;
    }

    // Images are always stripped from the history; on turns without images the model
    // doesn't see past prompts at all — otherwise it copies them on its own.
    const keep = wantImages ? Math.max(0, parseInt(s.historyPrompts ?? 2) || 0) : 0;
    const recentTags = stripImageHistory(messages, keep, {
        currentStyle: normStyleId(s.clioStyle),
        wantFormat: resolvePromptFormat(s),
        includeDims: s.resolutionMode !== "fixed",
    });
    if (!wantImages) return;

    const plan = preparePlan(s, getContext(), generationType === "swipe");
    // The directive names the chosen Atlas style; a short wait so a late ComfyUI doesn't hold up the reply.
    await ensureAtlas(s, 1500);

    const directiveIdx = findDirectiveIndex(messages);
    const hadTrailingAfterDirective = directiveIdx < messages.length;
    messages.splice(directiveIdx, 0, {
        role: "system",
        content: buildKrea1PassInstruction(s, recentTags) + (plan?.instruction || ""),
    });

    // Recency boost only when the preset has trailing blocks after our directive;
    // otherwise the directive itself is already the very last message.
    if (hadTrailingAfterDirective) {
        const reminder = buildKreaReminder(s);
        const last = messages[messages.length - 1];
        if (last.role !== "assistant" && typeof last.content === "string") {
            last.content += `\n\n${reminder}`;
        } else {
            let idx = messages.length;
            while (idx > 0 && messages[idx - 1].role === "assistant") idx--;
            messages.splice(idx, 0, { role: "system", content: reminder });
        }
    }

    const maxImages = Math.max(1, parseInt(s.imageCount) || 1);
    console.log(`[${EXTENSION_NAME}] ⚡ 1-Pass directive (${s.autoCount ? "auto, up to " : ""}${maxImages} image${maxImages > 1 ? "s" : ""}, ${recentTags.length} past prompt${recentTags.length === 1 ? "" : "s"} attached) injected into context.`);
}
