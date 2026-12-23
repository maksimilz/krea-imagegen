import { REASONING_TAGS } from "./utils.js";

function isInsideTag(text, index, tagName) {
    if (!text || index <= 0) return false;
    const sub = text.slice(0, index);
    let lastOpen = -1;
    let match;
    const openAll = new RegExp(`<${tagName}(?:\\s[^>]*)?>`, "gi");
    while ((match = openAll.exec(sub)) !== null) {
        if (match[0].endsWith("/>")) continue; // self-closing tag does not open a block
        lastOpen = match.index;
    }
    if (lastOpen === -1) return false;

    let lastClose = -1;
    const closeAll = new RegExp(`</${tagName}[\\s>]`, "gi");
    while ((match = closeAll.exec(sub)) !== null) {
        lastClose = match.index;
    }
    return lastOpen > lastClose;
}

function isEscaped(str, idx) {
    let slashes = 0;
    for (let j = idx - 1; j >= 0 && str[j] === "\\"; j--) slashes++;
    return (slashes & 1) === 1;
}

const NEXT_ATTR_OR_CLOSE_RE = /^\s*(?:\/?>|(?:[a-z_][a-z0-9_-]*)\s*=)/i;

function unescapeAttrValue(str) {
    return str.replace(/\\(["'\\])/g, "$1");
}

function isInsideReasoningTag(text, index) {
    return REASONING_TAGS.some(tag => isInsideTag(text, index, tag));
}

export function extractKreaTags(rawText) {
    if (!rawText || typeof rawText !== "string") return [];

    const found = [];

    const detectAspectFromPrompt = (promptText) => {
        if (!promptText) return null;
        const lower = promptText.toLowerCase();
        // 21:9 first: panoramas get the 1536x640 size the directive offers for them.
        if (/\b(?:21:9|ultrawide|panorama|panoramic)\b/i.test(lower)) {
            return { width: 1536, height: 640 };
        }
        if (/\b(?:16:9|landscape|wide(?:\s+[a-z-]+){0,2}\s+shot|cinematic vista|expansive)\b/i.test(lower)) {
            return { width: 1344, height: 768 };
        }
        if (/\b(?:9:16|full-body|full body|standing full length|vertical scale|entire body)\b/i.test(lower)) {
            return { width: 768, height: 1344 };
        }
        if (/\b(?:3:4|2:3|portrait|bust shot|head and shoulders|upper-body|upper body)\b/i.test(lower)) {
            return { width: 896, height: 1152 };
        }
        if (/\b(?:1:1|square|close-up|close up|macro face|face focus)\b/i.test(lower)) {
            return { width: 1024, height: 1024 };
        }
        if (/\b(?:4:3|3:2|medium shot)\b/i.test(lower)) {
            return { width: 1152, height: 896 };
        }
        return null;
    };

    const parseDims = (str, promptText = "") => {
        let width = null, height = null;
        const wMatch = str.match(/\bwidth=["']?(\d+)["']?/i);
        const hMatch = str.match(/\bheight=["']?(\d+)["']?/i);
        if (wMatch) width = parseInt(wMatch[1]);
        if (hMatch) height = parseInt(hMatch[1]);

        if (!width || !height) {
            const resMatch = str.match(/\b(?:res|resolution)=["']?(\d+)[xX×](\d+)["']?/i);
            if (resMatch) {
                width = parseInt(resMatch[1]);
                height = parseInt(resMatch[2]);
            }
        }

        if (!width || !height) {
            const aspectMatch = str.match(/\b(?:aspect|aspect_ratio)=["']?(\d+:\d+)["']?/i);
            if (aspectMatch) {
                const asp = aspectMatch[1];
                if (asp === "16:9") { width = 1344; height = 768; }
                else if (asp === "9:16") { width = 768; height = 1344; }
                else if (asp === "1:1") { width = 1024; height = 1024; }
                else if (asp === "3:4") { width = 896; height = 1152; }
                else if (asp === "2:3") { width = 832; height = 1216; }
                else if (asp === "4:3" || asp === "3:2") { width = 1152; height = 896; }
                else if (asp === "21:9") { width = 1536; height = 640; }
            }
        }

        // Auto-detect resolution from scene keywords if not explicitly specified in tag
        if ((!width || !height) && promptText) {
            const detected = detectAspectFromPrompt(promptText);
            if (detected) {
                width = detected.width;
                height = detected.height;
            }
        }

        // Quantize dimensions to multiples of 16 (minimum 64) for VAE safety
        if (width) width = Math.max(64, Math.round(width / 16) * 16);
        if (height) height = Math.max(64, Math.round(height / 16) * 16);

        return { width, height };
    };

    // 1. Standard HTML <img> tags: scan while tracking quotes to prevent premature termination on '>'
    const imgStartRegex = /<img\b/gi;
    let imgStartMatch;
    while ((imgStartMatch = imgStartRegex.exec(rawText)) !== null) {
        const start = imgStartMatch.index;
        // Ignore thoughts (<think>, <thinking>, <thought>, <reasoning>, <analysis>)
        if (isInsideReasoningTag(rawText, start)) {
            continue;
        }

        let inQuote = null;
        let promptOffset = -1;
        const visual = {};
        let end = -1;
        for (let i = start + imgStartMatch[0].length; i < rawText.length; i++) {
            const ch = rawText[i];
            if (inQuote) {
                if (ch === inQuote && !isEscaped(rawText, i)) {
                    // Only treat this quote as closing the attribute when followed by another attribute or tag end.
                    // Keeps inner apostrophes (woman's, friends' hands, '90s) and inch marks (5'10") intact.
                    const rest = rawText.slice(i + 1, i + 40);
                    if (NEXT_ATTR_OR_CLOSE_RE.test(rest)) {
                        inQuote = null;
                    }
                }
            } else {
                // Only an actual prompt attribute counts, never data-prompt or text inside alt/title.
                if (/[sc]/i.test(ch) && /\s/.test(rawText[i - 1])) {
                    const attr = rawText.slice(i, i + 650).match(/^(scene|cast)\s*=\s*(["'])([^<>]*?)\2(?=\s+\w+\s*=|\s*\/?>)/i);
                    if (attr) visual[attr[1].toLowerCase()] = attr[3].trim().slice(0, 500);
                }
                if (promptOffset < 0 && (ch === "p" || ch === "P") && /\s/.test(rawText[i - 1])
                    && /^prompt\s*=/i.test(rawText.slice(i, i + 40))) {
                    promptOffset = i - start;
                }
                if (ch === '"' || ch === "'") {
                    inQuote = ch;
                } else if (ch === '>') {
                    end = i + 1;
                    break;
                }
            }
        }
        if (end === -1) continue;

        const fullTag = rawText.slice(start, end);

        // Only ignore our own ALREADY RENDERED images
        if (fullTag.includes('alt="KreaInline"') || fullTag.includes("data-kreaid")) {
            continue;
        }

        if (promptOffset < 0) continue;
        let prompt = "";
        let attrsWithoutPrompt = fullTag;
        const promptMatch = fullTag.slice(promptOffset).match(/^prompt\s*=\s*(["']?)/i);
        if (promptMatch) {
            const quote = promptMatch[1];
            const valStart = promptOffset + promptMatch[0].length;
            if (quote) {
                let valEnd = -1;
                for (let i = valStart; i < fullTag.length; i++) {
                    if (fullTag[i] === quote && !isEscaped(fullTag, i)) {
                        const rest = fullTag.slice(i + 1);
                        if (NEXT_ATTR_OR_CLOSE_RE.test(rest)) {
                            valEnd = i;
                            break;
                        }
                    }
                }
                if (valEnd !== -1) {
                    prompt = unescapeAttrValue(fullTag.slice(valStart, valEnd)).trim();
                    attrsWithoutPrompt = fullTag.slice(0, promptOffset) + fullTag.slice(valEnd + 1);
                } else {
                    const tail = fullTag.slice(valStart).replace(/[\s/]*>$/, "");
                    prompt = unescapeAttrValue(tail.endsWith(quote) ? tail.slice(0, -1) : tail).trim();
                    attrsWithoutPrompt = fullTag.slice(0, promptOffset);
                }
            } else {
                let afterPrompt = fullTag.slice(valStart).replace(/[\s/]*>$/, "");
                const attrMatch = afterPrompt.match(/\s+(?:width|height|res|resolution|aspect|aspect_ratio|style|alt)\s*=/i);
                if (attrMatch) {
                    prompt = afterPrompt.slice(0, attrMatch.index).trim();
                    attrsWithoutPrompt = fullTag.slice(0, promptOffset) + afterPrompt.slice(attrMatch.index);
                } else {
                    prompt = afterPrompt.trim();
                    attrsWithoutPrompt = fullTag.slice(0, promptOffset);
                }
            }
        }
        if (prompt) {
            const { width, height } = parseDims(attrsWithoutPrompt, prompt);
            found.push({ index: start, length: fullTag.length, prompt, width, height, raw: fullTag, ...visual });
        }
    }

    // 2. Fallback: [IMAGE: prompt] or [IMAGE: "prompt"] or [pic: prompt] (requires ':' or 'prompt=' to avoid prose false positives)
    const bracketRegex = /\[(?:IMAGE|pic|img)\b(?:\s*:\s*|\s+prompt\s*=\s*)([\s\S]*?)\s*\]/gi;
    for (const m of rawText.matchAll(bracketRegex)) {
        const fullTag = m[0];
        const index = m.index;
        // Ignore thoughts (<think>, <thinking>, <thought>, <reasoning>, <analysis>)
        if (isInsideReasoningTag(rawText, index)) {
            continue;
        }
        let body = (m[1] || "").trim();
        const { width, height } = parseDims(body, body);
        // Strip trailing dimension attributes if the model put them inside [IMAGE: "..." width="896" height="1152"]
        let prompt = body
            .replace(/\s+\b(?:width|height|res|resolution|aspect|aspect_ratio)\s*=\s*["']?[\dxX×:]+["']?/gi, "")
            .trim()
            .replace(/^["']|["']$/g, "")
            .trim();
        if (prompt) {
            found.push({ index, length: fullTag.length, prompt, width, height, raw: fullTag });
        }
    }

    found.sort((a, b) => a.index - b.index);

    // Filter overlaps
    const cleanMatches = [];
    let lastEnd = -1;
    for (const item of found) {
        if (item.index >= lastEnd) {
            cleanMatches.push(item);
            lastEnd = item.index + item.length;
        }
    }

    return cleanMatches;
}
