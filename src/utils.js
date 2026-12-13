import { extension_settings } from "../../../../extensions.js";
import { EXTENSION_NAME, DEFAULT_SETTINGS } from "./data.js";

// Rendered images, spinners and failed placeholders as they are stored in chat messages.
export const KREA_BLOCK_REGEX = /<!-- krea-inline-start:[^>]+ -->[\s\S]*?<!-- krea-inline-end:[^>]+ -->|<div\b[^>]*?class=["'][^"']*krea-img-(?:wrapper|placeholder)[^"']*["'][\s\S]*?<\/div>/gi;

export const REASONING_TAGS = ["think", "thinking", "thought", "reasoning", "analysis", "reason", "reflection"];
export const REASONING_REGEX = new RegExp(`<(${REASONING_TAGS.join("|")})\\b[^>]*>[\\s\\S]*?<\\/\\1>`, "gi");

const LEGACY_TEMPLATE_MAP = {
    krea_cinematic: { format: "auto", angle: "cinematic" },
    krea_pov:       { format: "auto", angle: "pov" },
    krea_auto_pov:  { format: "auto", angle: "auto_pov" },
    krea_portrait:  { format: "auto", angle: "portrait" },
    h3_image:       { format: "h3",   angle: "cinematic" },
    anima_hybrid:   { format: "anima", angle: "cinematic" },
    moss_hybrid:    { format: "moss", angle: "cinematic" },
};

let defaultsFilled = false;

export function getSettings() {
    if (!extension_settings[EXTENSION_NAME]) {
        extension_settings[EXTENSION_NAME] = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    }
    const s = extension_settings[EXTENSION_NAME];
    // Settings saved by an older version miss the newer keys: migrate & fill defaults once.
    if (!defaultsFilled) {
        defaultsFilled = true;
        if (!("promptFormat" in s) && typeof s.promptTemplate === "string") {
            const mapped = LEGACY_TEMPLATE_MAP[s.promptTemplate] || LEGACY_TEMPLATE_MAP.krea_cinematic;
            s.promptFormat = mapped.format;
            if (!("promptAngle" in s)) s.promptAngle = mapped.angle;
        }
        for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
            if (!(key in s)) s[key] = JSON.parse(JSON.stringify(value));
        }
    }
    return s;
}

// Like `parseFloat(v) || def`, but keeps a real 0 (LoRA weight 0, seed 0).
export function numOr(value, def) {
    const n = parseFloat(value);
    return Number.isFinite(n) ? n : def;
}

// SillyTavern wraps «…», “…”, 「…」 etc. in <q> even inside tag attributes (it only shields "),
// which breaks <img src> when a card name or prompt contains them. Numeric entities survive that pass.
const ST_QUOTE_CHARS = /[«»“”「」『』＂]/g;

export function escapeQuoteChars(str) {
    return String(str ?? "").replace(ST_QUOTE_CHARS, (c) => `&#${c.codePointAt(0)};`);
}

// Re-escapes those quotes in already-saved Krea <img> tags.
export function fixKreaImgQuotes(text) {
    if (typeof text !== "string") return text;
    return text.replace(/<img\b[^>]*?alt="KreaInline"[^>]*>/g, escapeQuoteChars);
}

export function escapeHtml(str) {
    if (!str) return "";
    return escapeQuoteChars(String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;"));
}

let decodeArea = null;
export function decodeHtml(str) {
    if (!str) return "";
    if (!decodeArea) decodeArea = document.createElement("textarea");
    decodeArea.innerHTML = str;
    return decodeArea.value;
}
