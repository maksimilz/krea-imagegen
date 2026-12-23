/* ────────────────────────────────────────────────────────────────────────────
   Krea ImageGen (ComfyUI) — Main Extension Controller (bootstrap only)
   Single-Pass (In-Context) Image Generation via ComfyUI
   ──────────────────────────────────────────────────────────────────────────── */

import { getContext } from "../../../extensions.js";
import { event_types, eventSource, saveChatConditional, updateMessageBlock } from "../../../../script.js";

import { EXTENSION_NAME } from "./src/data.js";
import { getSettings } from "./src/utils.js";
import { handlePromptInjection, trackGenerationType, resetGenerationType } from "./src/injection.js";
import { kreaRetrySweep, observeKreaChat } from "./src/chatUi.js";
import { cleanOrphanedStopButtons, recoverStalePlaceholders, repairKreaImgQuotes } from "./src/chatStore.js";
import {
    handleIncomingMessage,
    handleRegenerate,
    onLlmGenerationStarted,
    onLlmGenerationEnded,
    getActivePlaceholderIds
} from "./src/generation.js";
import { mountQuickGenButton } from "./src/quickButton.js";
import { user_avatar } from "../../../personas.js";
import { setAvatarReader } from "./src/visualMemory.js";
import { editor } from "./src/visualUi.js";
import { gallery, toggleBlur, refreshBlur } from "./src/gallery.js";
import { initSettingsUi } from "./src/settingsUi.js";
import { restoreChatStyle } from "./src/chatStyle.js";
import { refreshStyleUi } from "./src/clioStyles.js";

// ── Extension Bootstrap ──────────────────────────────────────────────────────

jQuery(async () => {
    setAvatarReader(() => user_avatar);
    console.log(`[${EXTENSION_NAME}] Initializing Krea ImageGen (ComfyUI)...`);

    // 1. Hook 1-Pass Prompt Injection & Continue-safe deferral (skipped for quiet/impersonate generations)
    eventSource.on(event_types.GENERATION_STARTED, (type, params, dryRun) => {
        trackGenerationType(type, params, dryRun);
        onLlmGenerationStarted(type, params, dryRun);
    });
    eventSource.on(event_types.GENERATION_ENDED, () => {
        resetGenerationType();
        onLlmGenerationEnded();
    });
    eventSource.on(event_types.GENERATION_STOPPED, () => {
        resetGenerationType();
        onLlmGenerationEnded();
    });
    // Read Krea metadata before other extensions strip self-closing images.
    eventSource.makeFirst(event_types.CHAT_COMPLETION_PROMPT_READY, handlePromptInjection);

    // 2. Hook incoming message to detect <img prompt="..."> tags (flush any Continue-deferred renders first)
    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, async (messageId) => {
        await onLlmGenerationEnded();
        handleIncomingMessage(messageId);
    });

    // 3. Attach retry & swipe buttons and clean any legacy stop buttons
    eventSource.on(event_types.CHAT_CHANGED, async () => {
        document.querySelectorAll("dialog.kv-modal").forEach(d => d.close());
        refreshBlur();
        // Each chat brings back the style it was drawn with; the card redraws either way
        // (its "style of this chat" note depends on the chat too).
        await onLlmGenerationEnded();
        restoreChatStyle(getSettings());
        refreshStyleUi();
        cleanOrphanedStopButtons();
        await recoverStalePlaceholders({ activeIds: getActivePlaceholderIds() });
        const chat = getContext().chat || [];
        let repaired = false;
        chat.forEach((m, idx) => {
            if (m.mes && (m.mes.includes("KreaInline") || m.mes.includes("krea-failed"))) {
                if (repairKreaImgQuotes(m)) {
                    updateMessageBlock(idx, m);
                    repaired = true;
                }
                kreaRetrySweep(idx, getSettings(), handleRegenerate);
            }
        });
        if (repaired) await saveChatConditional();
    });

    eventSource.on(event_types.MESSAGE_UPDATED, (idx) => {
        cleanOrphanedStopButtons(null, idx);
        kreaRetrySweep(idx, getSettings(), handleRegenerate);
    });

    observeKreaChat(getSettings, handleRegenerate);

    // 4. Mount Quick Gen Button
    mountQuickGenButton();

    // 5. Mount Settings Panel
    await initSettingsUi();
    document.getElementById("krea_memory")?.addEventListener("click", () => editor());
    document.getElementById("krea_gallery")?.addEventListener("click", () => gallery(null, handleRegenerate));
    document.addEventListener("krea-gallery", e => gallery(e.detail, handleRegenerate));
    document.addEventListener("krea-blur", e => toggleBlur(e.detail));
    refreshBlur();

    // 6. Clean any legacy orphaned in-text buttons from current chat
    cleanOrphanedStopButtons();
    await recoverStalePlaceholders({ activeIds: getActivePlaceholderIds() });

    console.log(`[${EXTENSION_NAME}] Ready! 1-Pass ComfyUI engine active.`);
});
