// ────────────────────────────────────────────────────────────────────────────
// ComfyUI Realtime WebSocket Progress Tracker
// ────────────────────────────────────────────────────────────────────────────

import { comfyBaseOf } from "./styleLibrary.js";

export function makeComfyClientId() {
    try {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
            return crypto.randomUUID();
        }
    } catch (e) { /* fallback */ }
    return "krea-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

export function openComfyProgressSocket(comfyUrl, clientId, { onProgress, onPreview } = {}) {
    let ws = null;
    let closed = false;
    let expectedPromptId = null;

    try {
        const base = comfyBaseOf(comfyUrl);
        const wsUrl = base.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:")
            + "/ws?clientId=" + encodeURIComponent(clientId);
        ws = new WebSocket(wsUrl);
        ws.binaryType = "arraybuffer";

        ws.onmessage = (ev) => {
            if (closed) return;
            if (typeof ev.data !== "string") {
                // Binary frame = live preview. 1: [type][format][image]  4: [type][metaLen][meta json][image]
                if (typeof onPreview === "function" && ev.data instanceof ArrayBuffer && ev.data.byteLength > 8) {
                    try {
                        const dv = new DataView(ev.data);
                        const kind = dv.getUint32(0);
                        let offset = 0;
                        let mime = "image/jpeg";
                        if (kind === 1) {
                            offset = 8;
                            mime = dv.getUint32(4) === 2 ? "image/png" : "image/jpeg";
                        } else if (kind === 4) {
                            offset = 8 + dv.getUint32(4);
                        }
                        if (offset > 0 && offset < ev.data.byteLength) {
                            onPreview(new Blob([ev.data.slice(offset)], { type: mime }));
                        }
                    } catch (e) { /* ignore malformed preview */ }
                }
                return;
            }
            let msg;
            try { msg = JSON.parse(ev.data); } catch (e) { return; }
            if (!msg || !msg.type) return;

            if (msg.type === "progress" && msg.data && typeof msg.data.max === "number" && msg.data.max > 0) {
                // Ignore progress ticks belonging to other ComfyUI jobs in the queue.
                if (expectedPromptId && msg.data.prompt_id && msg.data.prompt_id !== expectedPromptId) return;
                if (typeof onProgress === "function") {
                    onProgress(msg.data.value || 0, msg.data.max);
                }
            }
        };

        ws.onerror = () => { /* Silent fallback to polling */ };
    } catch (e) {
        console.debug("[Krea-ImageGen] WebSocket unavailable, falling back to history poll.", e);
        ws = null;
    }

    return {
        setPromptId(id) {
            expectedPromptId = id || null;
        },
        close() {
            closed = true;
            try { if (ws) ws.close(); } catch (e) { }
            ws = null;
        }
    };
}
