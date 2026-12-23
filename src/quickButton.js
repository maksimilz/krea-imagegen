import { getContext } from "../../../../extensions.js";
import { saveChatConditional, updateMessageBlock } from "../../../../../script.js";
import { handleIncomingMessage, renderSinglePlaceholder, stopCurrentGeneration, isGeneratingNow } from "./generation.js";
import { extractKreaTags } from "./tagParser.js";
import { rememberPrompt, syncSwipe, spinnerHtml } from "./chatStore.js";
import { getSettings, KREA_BLOCK_REGEX, REASONING_REGEX } from "./utils.js";

// ── Quick Gen Button (🪄) near input bar ─────────────────────────────────────
// Renders the last character message: its unprocessed <img prompt> tags if there are any,
// otherwise the whole message text goes to ComfyUI as the prompt.

let quickBusy = false;

function messageToPrompt(mes) {
    const cleaned = String(mes || "")
        .replace(KREA_BLOCK_REGEX, " ")
        .replace(REASONING_REGEX, " ")
        .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
    const doc = new DOMParser().parseFromString(cleaned, "text/html");
    return (doc.body?.textContent || "")
        .replace(/[ \t]+/g, " ")
        .replace(/\n\s*\n+/g, "\n")
        .trim();
}

async function renderWholeMessage(msgIndex) {
    const msg = getContext().chat[msgIndex];
    const prompt = messageToPrompt(msg.mes);
    if (!prompt) return toastr.warning("В последнем ответе нет текста для картинки.");

    const placeholderId = `krea-img-${Date.now()}-0`;
    rememberPrompt(msg, placeholderId, { prompt, width: null, height: null, style: getSettings().clioStyle });
    const placeholder = spinnerHtml(placeholderId, "[Рендер картинки…]");
    msg.mes = `${msg.mes}\n\n${placeholder}`;
    if (msg.extra && typeof msg.extra.display_text === "string") {
        msg.extra.display_text += `\n\n${placeholder}`;
    }
    syncSwipe(msg);
    await saveChatConditional();
    updateMessageBlock(msgIndex, msg);

    renderSinglePlaceholder(placeholderId, prompt, null, null);
}

export function mountQuickGenButton() {
    if (document.getElementById("krea_quick_btn")) return;
    // ST's send button is #send_but; #send_button is kept for older/forked builds.
    const sendBtn = document.getElementById("send_but") || document.getElementById("send_button");
    if (!sendBtn || !sendBtn.parentNode) return;

    const quickBtn = document.createElement("div");
    quickBtn.id = "krea_quick_btn";
    quickBtn.className = "krea-quick-btn";
    quickBtn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i>';
    quickBtn.title = "ImageGen: сгенерировать картинку для текущей сцены";

    quickBtn.onclick = async () => {
        if (isGeneratingNow()) {
            await stopCurrentGeneration();
            return;
        }
        if (quickBusy) return;
        if (document.body?.dataset?.generating === "true") {
            return toastr.warning("Дождись окончания ответа модели.");
        }
        const chat = getContext().chat;
        if (!chat || !chat.length) return toastr.warning("Чат пуст.");

        // Find the latest AI (character) message in the chat
        let targetIndex = -1;
        for (let i = chat.length - 1; i >= 0; i--) {
            if (!chat[i].is_user && !chat[i].is_system) {
                targetIndex = i;
                break;
            }
        }
        if (targetIndex === -1) {
            return toastr.warning("Нет сообщения персонажа, к которому можно добавить картинку.");
        }

        quickBusy = true;
        try {
            toastr.info("ImageGen: запускаю визуализацию сцены…");
            if (extractKreaTags(chat[targetIndex].mes).length) {
                handleIncomingMessage(targetIndex, { force: true });
            } else {
                await renderWholeMessage(targetIndex);
            }
        } finally {
            quickBusy = false;
        }
    };

    sendBtn.parentNode.insertBefore(quickBtn, sendBtn);
}
