// ────────────────────────────────────────────────────────────────────────────
// Krea-2 Prompt Engine & 1-Pass Injection Builder
// The directive rides along with a (often large) text preset, so it stays compact,
// calm in tone, and explicitly leaves the story's language, length and format alone.
// ────────────────────────────────────────────────────────────────────────────

import { getActiveStyleInfo, getModsLabel } from "./styleLibrary.js";

export const KREA_DIRECTIVE_MARKER = "## Illustrations (Krea image tags)";
const H3_WORKFLOW_RE = /minimax\s*h3|\bh3[\s_-]*image\b/i;
const ANIMA_WORKFLOW_RE = /\banima\b/i;
const MOSS_WORKFLOW_RE = /\bmoss\b/i;
const VALID_ANGLES = new Set(["cinematic", "pov", "auto_pov", "portrait"]);

export const FORMAT_LABELS = {
    prose: "Проза",
    h3: "MiniMax H3",
    anima: "Anima",
    moss: "MOSS",
};

function detectWorkflowFormat(workflowName) {
    const name = String(workflowName || "");
    if (H3_WORKFLOW_RE.test(name)) return "h3";
    if (ANIMA_WORKFLOW_RE.test(name)) return "anima";
    if (MOSS_WORKFLOW_RE.test(name)) return "moss";
    return "prose";
}

export function resolvePromptFormat(settings) {
    const fmt = settings?.promptFormat;
    if (fmt && fmt !== "auto") return fmt;
    return detectWorkflowFormat(settings?.currentWorkflowName);
}

function resolvePromptTemplate(settings) {
    const fmt = resolvePromptFormat(settings);
    if (fmt === "h3") return "h3_image";
    if (fmt === "anima") return "anima_hybrid";
    if (fmt === "moss") return "moss_hybrid";
    const angle = VALID_ANGLES.has(settings?.promptAngle) ? settings.promptAngle : "cinematic";
    return `krea_${angle}`;
}

export const usesStyleLast = settings => resolvePromptTemplate(settings) === "h3_image";

// Prose templates follow the Krea 2 Turbo shape: shot and lens → light → people → setting → medium.
// Example prompts keep the medium sentence and the lens words separate ({lens}), so both can be
// dropped when a visual style is active and would fight it.
const TEMPLATES = {
    krea_cinematic: {
        words: "80–160",
        framing: "Open with the shot size and the camera height and angle (e.g. 'A low-angle medium shot looking up at…', 'A wide eye-level shot of…'). Frame it in third person, not first person.",
        lens: "Add the lens feel to the opening sentence (e.g. 'on a 35mm lens').",
        medium: "End with one short sentence on medium and finish (e.g. 'Shot as a cinematic film still with natural skin texture and fine film grain.').",
        resolutions: [
            ["1344x768", "wide scenes, several people"],
            ["1536x640", "panoramas"],
            ["1152x896", "medium shots"],
            ["1024x1024", "close-ups"],
            ["896x1152", "upper body"],
            ["768x1344", "full body, tall subjects"],
        ],
        example: {
            prompt: "A wide eye-level shot{lens} of two travelers outside a tavern on a rainy night. Warm light from the windows on the right reflects off the wet cobblestones. On the left, a tall woman in her late twenties with pale skin, green eyes and long silver hair wears leather armor under a charcoal cloak. She watches the alley, holding a longbow low in her left hand. Beside her, a broad woman in her forties with freckled skin, brown eyes and red braids wears dented plate armor. She smiles, a hammer resting on her shoulder. A wooden sign above the door reads 'THE BOAR'.",
            lens: " on a 35mm lens",
            medium: "Shot as a cinematic film still with natural skin texture and fine film grain.",
            width: 1344, height: 768,
        },
    },
    krea_pov: {
        words: "80–160",
        framing: "Open with 'A first-person view from…' and say where the viewer is and what they look at. The viewer is the camera: never describe the viewer's face; when only watching, anchor the frame with something in the foreground (sheets, a table edge, a steering wheel); show the viewer's own hands only when they physically do something.",
        lens: "Add the lens feel to the opening sentence (e.g. 'on a 35mm lens').",
        medium: "End with one short sentence on medium and finish (e.g. 'Shot as a candid photograph with shallow depth of field and natural skin texture.').",
        resolutions: [
            ["1344x768", "rooms, several people"],
            ["1152x896", "medium distance"],
            ["1024x1024", "close and balanced"],
            ["896x1152", "upper body"],
            ["768x1344", "full body standing"],
            ["1536x640", "panoramas"],
        ],
        example: {
            prompt: "A first-person view{lens} from the back seat of a dark car at night, the camera at seat height looking across black leather toward the far door. Soft amber dome light from above fills the cabin, and blurred white and red city lights streak past the rain-speckled window. A woman in her late thirties with pale skin, dark brown eyes and long black hair in a messy high ponytail sits sideways on the seat, wearing a charcoal wool coat open over a white silk blouse. Faint tear streaks mark her cheeks; she leans toward the viewer and reaches out with her right hand, her left hand clutching a grey blanket to her chest.",
            lens: " on a 35mm lens",
            medium: "Shot as a candid photograph with shallow depth of field and natural skin texture.",
            width: 1152, height: 896,
        },
    },
    krea_auto_pov: {
        words: "80–160",
        framing: "Choose third person for staging or a first-person view for direct interaction. Open with the camera position. For POV, anchor the foreground and keep the viewer’s face out of frame.",
        lens: "Add the lens feel to the opening sentence (e.g. 'on a 35mm lens' or 'on a 50mm lens').",
        medium: "End with one short sentence on medium and finish (e.g. 'Shot as a cinematic film still with natural skin texture and fine film grain.').",
        resolutions: [
            ["1344x768", "wide scenes, several people"],
            ["1536x640", "panoramas"],
            ["1152x896", "medium shots, over-the-shoulder, POV"],
            ["1024x1024", "close-ups, intimate POV"],
            ["896x1152", "upper body, vertical POV"],
            ["768x1344", "full body, tall subjects"],
        ],
        example: {
            prompt: "A first-person view{lens} from the edge of a dimly lit wooden table, a dark sleeve and a ceramic mug resting in the lower-left foreground. Warm pendant light hangs above the booth while cold rain streaks the window behind. Across the table sits a woman in her late twenties with olive skin, hazel eyes and wavy chestnut hair tucked behind one ear, wearing a dark knit sweater with pushed-up sleeves. She leans forward on her elbows, looking straight into the camera with a slight, knowing smile as her right hand slides a folded note across the scarred wood.",
            lens: " on a 35mm lens",
            medium: "Shot as a cinematic film still with natural skin texture and fine film grain.",
            width: 1152, height: 896,
        },
    },
    krea_portrait: {
        words: "70–140",
        framing: "Exactly one person. Open with the crop (face close-up, head and shoulders, upper body or full body) and the camera height and angle (e.g. 'A head-and-shoulders portrait at eye level of…').",
        lens: "Add the lens feel to the opening sentence (e.g. 'on an 85mm lens').",
        medium: "End with one short sentence on medium and finish (e.g. 'Shot as a natural-light portrait photograph with natural skin texture and fine film grain.').",
        resolutions: [
            ["896x1152", "head and shoulders, upper body"],
            ["832x1216", "taller upper-body crop"],
            ["1024x1024", "tight face close-up"],
            ["768x1344", "three-quarter or full length"],
        ],
        example: {
            prompt: "A head-and-shoulders portrait at eye level{lens}, the camera close and straight on. Soft window light from the left falls across her face and leaves a gentle shadow under the right side of her jaw. She is a woman in her early twenties with pale skin, a light dusting of freckles across her nose, bright green eyes, pointed elven ears and long auburn hair in a loose side braid over her left shoulder, with small silver leaf-shaped earrings. She wears a dark green wool tunic under a fitted brown leather vest with a high collar. She smiles at the viewer, holding a blue flower below her chin against a blurred green forest.",
            lens: " on an 85mm lens",
            medium: "Shot as a natural-light portrait photograph with natural skin texture and fine film grain.",
            width: 896, height: 1152,
        },
    },
    // Adapted from MiniMax's still-image caption expander for the SillyTavern image-tag format.
    // https://huggingface.co/MiniMaxAI/MiniMax-H3-Image-PE/blob/main/prompt/t2i/task_prompt.txt
    h3_image: {
        resolutions: [
            ["1024x1024", "centered or balanced composition"],
            ["896x1152", "upright subject or stacked composition"],
            ["832x1216", "tall subject or portrait layout"],
            ["768x1344", "strongly vertical or mobile composition"],
            ["1152x896", "moderately wide composition"],
            ["1344x768", "side-by-side subjects or wide environment"],
            ["1536x640", "continuous panorama"],
        ],
        example: {
            prompt: "A horizontal medium two-shot at counter height inside a bookshop at dusk. At frame left, a woman in her thirties with warm brown skin, amber eyes, and black curls pulled back with a blue ribbon wears a moss-green cardigan over a cream shirt. She reaches across the oak counter with her right hand, sliding a closed book toward the customer. On frame right, a man in his forties with olive skin, dark eyes, short greying hair, and a navy coat faces her in three-quarter profile. His left hand rests open beside the book, and he looks at its cover. A brass lamp behind the woman catches the book's textured cloth spine and throws a soft shadow across the counter. Cool dusk light enters from the front window at frame right. A small cream sign behind the register reads 'OPEN LATE' in navy letters.",
            medium: "A softly lit editorial illustration with muted greens and warm brass accents.",
            width: 1344, height: 768,
        },
    },
    // Anima understands Danbooru tags and natural language at once, so its prompt is a short
    // tag head followed by plain sentences. In the Krea→Anima workflow both models read the same
    // text: Krea builds the pose from the sentences, Anima redraws the characters from the tags.
    anima_hybrid: {
        hybrid: true,
        words: "40–90",
        framing: "Open the sentences with the shot type and camera angle (e.g. 'A low-angle medium shot of…').",
        order: "shot and camera → each person: name or look, pose, action, expression, gaze → clothing → setting and props → lighting and atmosphere",
        medium: "If it fits the scene, add one meta tag to the tag head: 'anime screenshot' for a TV-anime frame or 'official art' for a polished illustration.",
        resolutions: [
            ["1344x768", "wide scenes, several people"],
            ["1536x640", "panoramas"],
            ["1152x896", "medium shots"],
            ["1024x1024", "close-ups"],
            ["896x1152", "upper body"],
            ["832x1216", "taller upper-body crop"],
            ["768x1344", "full body, tall subjects"],
        ],
        example: {
            prompt: "masterpiece, best quality, safe, 1girl, 1boy, yor briar, loid forger, spy x family, night, balcony, city lights, standing, wine glass, black dress, suit, smile. A medium shot at eye level of Yor Forger from Spy x Family, a tall woman in her late twenties with long black hair, red eyes and a gold hairband, leaning on a stone balcony railing in a black evening dress with a wine glass in her hand. Beside her on the right, Loid Forger from Spy x Family, a man in his late twenties with neat blond hair and green eyes in a dark grey suit, turns toward her with a faint smile. Warm light from the ballroom behind them meets the cool blue glow of the city below.",
            medium: "",
            width: 1344, height: 768,
        },
    },
    // MOSS-Image reads Danbooru tags and long English sentences (up to 4K tokens). OpenMOSS's tag order is
    // quality → score → meta → year → character → series → artist → general, and it has no rating tags.
    // Its strength is lettering, so signs, notes and screens get their exact words.
    moss_hybrid: {
        hybrid: true,
        words: "60–140",
        tagHead: "'best quality, highres' → people count → canon character and series tags → 2–3 look tags for each original character (hair color and length, eye color, e.g. 'long silver hair, green eyes') → 5–12 key tags for pose, setting, clothing, mood",
        metaTag: "if it fits, add 'anime screenshot' (a TV-anime frame) or 'official art' (a polished illustration) right after 'best quality, highres'",
        noRating: true,
        extraRules: [
            "- Lettering: when a sign, note, label, screen or title is part of the moment, write its exact words in single quotes and say where it is and how it looks, e.g. a chalkboard menu reads 'HONEY LATTE' in white chalk letters. Keep it to a few short words or lines.",
        ],
        framing: "Open the sentences with the shot type and camera angle (e.g. 'A low-angle medium shot of…').",
        order: "shot and camera → each person: name or look, pose, action, expression, gaze → clothing → setting, props and any lettering → lighting and atmosphere",
        medium: "",
        resolutions: [
            ["1344x768", "wide scenes, several people"],
            ["1536x640", "panoramas"],
            ["1152x896", "medium shots"],
            ["1024x1024", "close-ups"],
            ["896x1152", "upper body"],
            ["832x1216", "taller upper-body crop"],
            ["768x1344", "full body, tall subjects"],
        ],
        example: {
            prompt: "best quality, highres, 2girls, long silver hair, green eyes, short black hair, red eyes, cafe, night, rain, window, coffee cup, sitting, smile, leather jacket, sweater, chalkboard. A medium shot at eye level inside a small cafe at night. On the left, a woman in her early twenties with long silver hair, green eyes and an oversized cream knit sweater sits by a rain-streaked window, cupping a coffee mug in both hands and smiling at her friend. On the right, a woman in her late twenties with short black hair, red eyes and a dark leather jacket leans forward on her elbows, laughing. Behind them a chalkboard menu reads 'TODAY: HONEY LATTE' in white chalk letters. Warm pendant lamps glow against the blue city lights outside.",
            medium: "",
            width: 1344, height: 768,
        },
    },
};

// Wording rules shared by all templates. Ambiguous ages are what provider filters react to most,
// so every person gets an adult age.
const ADULTS_RULE = "- People are adults unless the story clearly says otherwise: in the prose call them women and men with an adult age ('a woman in her late twenties'), not girls or boys, and never 'small', 'petite' or 'childlike' for a person. A scene with a minor stays fully clothed and non-suggestive.";
// Default: explicit moments are drawn as they are. Image models only draw what the prompt names,
// so softened wording ('intimate moment', 'barely covered') produces a vague, clothed picture.
const DIRECT_RULE = "- Describe what is visible plainly and concretely, like a caption for an explicit illustration: when the moment shows nudity or sex, name the body parts, sexual acts, positions and fluids directly in neutral visual words. The story's slang, sounds and dialogue never go into the prompt.";
// Optional fallback ("Мягкие формулировки"): for providers whose filter blocks the whole 1-pass reply.
const TONE_RULE = "- Keep the wording calm and visual, like a film still description: show intimate or revealing moments through pose, framing, lighting and what is covered, in neutral terms, without graphic anatomical detail.";
const wordingRule = settings => (settings.softTone ? TONE_RULE : DIRECT_RULE);

// A story told in Russian sometimes leaks a word into the prompt ('pale голубой glow').
const ENGLISH_RULE = "- Every word of the prompt is English: translate what you take from the story (colors, clothing, objects, places) instead of copying the story's own words.";

// Modifiers without a base style: the story model should keep its light and mood in line with them.
function modsRule(settings, styleOn) {
    const mods = styleOn ? "" : getModsLabel(settings);
    return mods ? `- Added to the prompt automatically: ${mods}. Keep the light and mood consistent with it.` : null;
}

// Krea 2 Turbo has no working negative prompt: a negated word ('no hat') gets drawn.
const NO_NEGATION_RULE = "- Describe only what is visible. Never use negations ('no hat', 'without people', 'not smiling'): the image model has no working negative prompt, so negated words get drawn.";
const NO_QUALITY_RULE = "- No quality words (masterpiece, best quality, 8k, ultra detailed, hyperrealistic, award-winning) and no weight syntax like (word:1.2).";

// Hybrid models read Danbooru tags: for explicit images the tag head names what is shown.
const NSFW_TAGS_RULE = "add 3–8 plain Danbooru tags to the tag head for what is shown: nudity (nude, topless, bottomless, nipples, pussy, penis), the act and position (sex, vaginal, anal, fellatio, paizuri, missionary, cowgirl position, doggystyle, straddling) and visible state or fluids (blush, sweat, open mouth, saliva, cum).";

// What every person needs in every prompt: the look stays word-for-word stable (the recent tags
// in the directive are the reference), the clothes follow the story.
// Tested on Krea 2 Turbo + LoRAs and RedCraft (2026-11-07): a person whose clothes go unnamed is drawn
// bare-chested, and 'shirt open' without saying where the shirt is turns into fully naked with some LoRAs.
const PERSON_LOOK = "adult age and gender, build in one or two neutral words, skin tone, hair (color, length, style), eye color, distinctive marks, then what they wear right now and its state: name every garment that is open, pulled aside, half off or still on, and where it sits (e.g. 'her white shirt open and hanging off both shoulders, plaid skirt still on'). Keep a person's look wording the same from image to image (take it from the character card, the persona and the recent tags); the clothes follow the exact moment of the scene.";

// Same tests: an ageless 'slender person beside her' came out as a child. Everyone in frame gets age and gender.
const EVERYONE_RULE = "- Everyone in the frame, even only partly (a hand, someone beside or behind), gets an adult age and gender, e.g. 'the hand of a man in his twenties'. Never write just 'a person', 'someone' or 'a figure'.";

// The style itself is added to the prompt for the image model; the story model only learns which one it is,
// so its scene suits it (no '35mm film still' for a watercolor style).
function styleLockedRule(styleInfo, hybrid) {
    const which = styleInfo?.label
        ? `A visual style is applied automatically: '${styleInfo.label}'${styleInfo.desc ? ` (${styleInfo.desc})` : ""}${styleInfo.mods ? `, plus ${styleInfo.mods}` : ""}. Describe the scene so it suits this style. `
        : styleInfo?.desc
            ? `A visual style is applied automatically: ${styleInfo.desc}${styleInfo.mods ? `, plus ${styleInfo.mods}` : ""}. Describe the scene so it suits this style. `
            : "A visual style preset is applied automatically. ";
    return hybrid
        ? `${which}No style, medium or meta tags (no anime screenshot, official art, painting, render) and no @artist tags.`
        : `${which}Do not name any medium or art style yourself (no film, lens, photography, anime, painting or render terms).`;
}

const ANIMA_TAG_HEAD = "'masterpiece, best quality' → one rating tag → people count → canon character and series tags → 2–3 look tags for each original character (hair color and length, eye color, e.g. 'long silver hair, green eyes') → 5–12 key tags for pose, setting, clothing, mood";

// Hybrid rules (Anima, MOSS): tag head first, then sentences. Canon characters are named, because
// these models know them from Danbooru; original roleplay characters are only described.
function buildAnimaRules(t, settings, styleInfo) {
    const styleOn = !!styleInfo;
    return [
        "- The prompt has two parts in this order: a tag head, then sentences. Start the sentences right after the tag head's final period.",
        `- Tag head: comma-separated Danbooru tags in lowercase, spaces instead of underscores, no weights or brackets except a series qualifier like 'fern (sousou no frieren)', no score_ tags. Order: ${t.tagHead || ANIMA_TAG_HEAD}. End the tag head with a period.`,
        !t.noRating && "- Rating tag: one of safe, sensitive, nsfw, explicit — the one that matches what the image shows.",
        !settings.softTone && (t.noRating
            ? `- Explicit images: ${NSFW_TAGS_RULE}`
            : `- For an nsfw or explicit image, ${NSFW_TAGS_RULE}`),
        !styleOn && t.metaTag && `- Meta tag: ${t.metaTag}.`,
        "- People count tags: 1girl / 2girls / 1boy / 1girl, 1boy and so on, plus solo for a single person; no humans when nobody is visible. Keep it to 3 people or fewer per image.",
        "- Canon characters (a known anime, manga or game character, e.g. from the character card or the story's setting): put their Danbooru tag and series tag in the tag head ('shiina mahiru, otonari no tenshi-sama') and in the sentences call them by their name with the series in normal capitalization ('Mahiru Shiina from Otonari no Tenshi-sama'), then still describe hair, eyes and outfit.",
        `- Original characters (roleplay names the image model can't know): never write their names. Describe them in full every time: ${PERSON_LOOK}`,
        ADULTS_RULE,
        EVERYONE_RULE,
        wordingRule(settings),
        `- Sentences: ${t.words} words of plain English, at least 2 sentences. They carry the pose, action, camera and composition (tags alone won't), so spell out who is where, what they do, their expression and gaze. No meta phrases like 'this image shows', no story references ('as before'), no double quotes (put visible lettering in single quotes).`,
        ENGLISH_RULE,
        "- Several people: give each person their own sentence with a clear position ('On the left…', 'Behind her…'), and explicitly state what EVERY visible person is wearing right now (never skip clothing for the second person if they are clothed).",
        ...(t.extraRules || []),
        `- ${t.framing}`,
        `- Order of the sentences: ${t.order}.`,
        NO_NEGATION_RULE,
        `- ${styleOn ? styleLockedRule(styleInfo, true) : `${t.medium}${settings.promptExtra?.trim() ? " Only use @artist tags if asked below." : ""}`.trim()}`,
        modsRule(settings, styleOn),
    ].filter(Boolean);
}

function buildProseRules(t, settings, styleInfo) {
    return [
        `- One self-contained English paragraph per frame, about ${t.words} words. Use natural sentences and single quotes for visible text. Omit names, story references, negations, quality tags and weights.`,
        "- " + t.framing,
        !styleInfo && "- " + t.lens,
        "- Describe the light (source, direction, color), then the subjects and a few concrete background details.",
        "- Place each visible person clearly. Keep age, build, skin, hair, eyes and distinctive features consistent with the character or persona. Match clothing, pose, expression, gaze and action to this moment.",
        "- Give adults an adult age. Any minors must be fully clothed and shown only in non-suggestive scenes.",
        settings.softTone ? TONE_RULE : "- Describe visible actions directly in neutral, precise language.",
        styleInfo ? "- " + styleLockedRule(styleInfo, false) : "- " + t.medium,
        modsRule(settings, !!styleInfo),
    ].filter(Boolean);
}

function buildH3Rules(settings, styleInfo) {
    return [
        "- Write a detailed natural-English description of the complete still image in one continuous caption. Make important details visible in the frame. Let the complexity of the shot determine the length.",
        "- Describe a single frozen moment. Set the crop and viewpoint, then anchor important people and objects to frame left or right and to the foreground or background. Name their relative size, orientation, and distance where it matters.",
        `- Never use character names or story references ('as before', 'the same room'). Keep characters recognizable across shots by describing each visible person's ${PERSON_LOOK}`,
        ADULTS_RULE,
        EVERYONE_RULE,
        wordingRule(settings),
        "- For an interaction or multiple people, specify who faces whom, where they look, which hand touches which object or person, what supports the pose, and explicitly name what EVERY visible person is wearing right now (never omit clothing for the second person). Use a crop that keeps the important gesture visible.",
        "- Describe materials and textures, the visible background, and the direction, color, shadows, and reflections of the light where they shape the frame.",
        "- For visible lettering, preserve the exact text in its original language in single quotes. Name its surface, placement, and appearance. Use single quotes inside the tag attribute.",
        "- Order: shot, crop, viewpoint and setting anchor → each person with frame position (left, right, center, foreground, background), look, clothing, pose and interaction → environment details, material textures, and light (sources, direction, color, shadows, reflections) → any visible lettering → medium and style finish last.",
        NO_NEGATION_RULE,
        "- Use full sentences and concrete visual details. Omit tag lists, weighting syntax, quality keywords, and separate negative prompts.",
        styleInfo ? `- ${styleLockedRule(styleInfo, false)} End with the lighting, setting, or any visible lettering instead.` : "- End with the intended medium and artistic finish.",
        modsRule(settings, !!styleInfo),
    ].filter(Boolean);
}

// The finished example prompt for a template: lens words and the medium sentence drop out under a style.
function examplePrompt(t, styleOn) {
    const ex = t.example;
    const body = ex.prompt.replace("{lens}", styleOn ? "" : (ex.lens || ""));
    return styleOn || !ex.medium ? body : `${body} ${ex.medium}`;
}

function imgTag(prompt, autoRes, width, height) {
    return autoRes ? `<img prompt="${prompt}" width="${width}" height="${height}">` : `<img prompt="${prompt}">`;
}

// Shown only when a reply gets several images: models otherwise tend to stack the tags together
// at the end. Story lines are a short made-up scene; each tag has its own shot and size.
function buildPlacementExample(t, styleOn, autoRes) {
    let first, second;
    if (t === TEMPLATES.h3_image) {
        const shape1 = autoRes ? "vertical medium shot" : "medium shot";
        const shape2 = autoRes ? "square close-up" : "close-up";
        const finish = styleOn ? "" : " Cinematic realistic film still, crisp natural textures, subtle film grain.";
        first = `A ${shape1} from inside a tavern. A tall woman in her thirties with pale skin, grey eyes, and damp dark hair stands in the doorway at frame left, facing into the room. Her left hand lifts the edge of her wool cloak away from her boots. Warm light from the hearth strikes her right cheek while cold rain streaks down outside the doorway.${finish}`;
        second = `A ${shape2} at counter height. A man in his fifties with a short grey beard and a scarred jaw occupies the center behind an oak bar. His right hand settles a pewter tankard on the counter, and he looks toward the doorway at frame left. Firelight glints on the tankard and grazes the grain of the oak.${finish}`;
    } else if (t.hybrid) {
        const head = t.noRating ? "best quality, highres" : "masterpiece, best quality, safe";
        first = `${head}, 1girl, solo, tavern, doorway, night, rain, hooded cloak, wet hair, standing. A medium shot at eye level of a tall woman in her thirties with pale skin, grey eyes and damp dark hair, standing in the open doorway of a rustic tavern and shaking rain from the edge of her hooded wool cloak. Firelight from the hearth warms her face while rain falls in the dark behind her.`;
        second = `${head}, 1boy, solo, tavern, bar counter, tankard, beard, apron, upper body. A close-up of a burly man in his fifties with a short grey beard and a scarred jaw behind a worn oak bar, his weathered hands resting on a wooden tankard as he stares across the room, shoulders tense. Orange firelight from the left carves shadows across his face.`;
    }
    return `

Placement with several tags (made-up scene, story shortened; your story keeps its own language):
The tavern door swung open and a tall ranger stepped in, shaking rain from her cloak.
${imgTag(first, autoRes, 896, 1152)}
Across the room the innkeeper set down a tankard, his eyes fixed on her.
${imgTag(second, autoRes, 1024, 1024)}`;
}

function getCounts(settings) {
    const maxImages = Math.max(1, parseInt(settings.imageCount) || 1);
    const special = (settings.specialImageEnabled && settings.specialImagePrompt && settings.specialImagePrompt.trim()) || "";
    const regular = special ? maxImages - 1 : maxImages;
    // Auto count: phrased as "one per visual beat" with 1 as a rare exception —
    // only active when there are at least 2 regular story slots.
    const auto = !!settings.autoCount && regular > 1;
    const conditional = settings.triggerMode === "conditional";
    return { maxImages, special, auto, regular, conditional };
}

function buildCountRule(settings) {
    const { special, auto, regular, conditional } = getCounts(settings);
    const lines = [];

    if (conditional) {
        // Binary choice on purpose: letting the model pick a count makes it always pick 1.
        lines.push("When: only if this turn has a strongly visual event (a photo is taken or shared, a new location, a dramatic action or reveal). If not, include no tags at all; if yes, follow the count below in full.");
    }

    if (auto) {
        lines.push(`How many: 1–${regular} story tags, one per visual beat — a new place or lighting, someone entering or leaving, a significant action or pose change, an emotional peak, an important object or outfit. Use one for a single moment. Do not invent extra events to fill the limit.`);
    } else if (regular === 1) {
        lines.push("How many: exactly 1 story tag, after the most visual moment of the reply.");
    } else if (regular > 1) {
        lines.push(`How many: exactly ${regular} story tags, each after a different moment (e.g. the setting, an action, a reaction close-up). If the reply is short, find ${regular} distinct moments within it rather than lengthening the story.`);
    }

    if (special) {
        lines.push(`${regular > 0 ? "Then one more tag, the last one in the prose" : "How many: exactly 1 tag"} — a special image that follows these instructions:
"""
${special}
"""`);
    }
    return lines.join("\n");
}

/**
 * Builds the 1-Pass system instruction to inject into the LLM prompt.
 * The model will directly generate the <img prompt="..." width="..." height="..."> tag in its response.
 */
export function buildKrea1PassInstruction(settings, recentTags = []) {
    const t = TEMPLATES[resolvePromptTemplate(settings)] || TEMPLATES.krea_cinematic;
    // null when no style is active; otherwise its name and a short description for the story model.
    const styleInfo = getActiveStyleInfo(settings);
    const styleOn = !!styleInfo;
    const autoRes = settings.resolutionMode !== "fixed";
    const tagSyntax = autoRes ? '<img prompt="..." width="W" height="H">' : '<img prompt="...">';

    const isH3 = t === TEMPLATES.h3_image;
    const rules = isH3
        ? buildH3Rules(settings, styleInfo)
        : t.hybrid ? buildAnimaRules(t, settings, styleInfo) : buildProseRules(t, settings, styleInfo);
    if (autoRes) {
        rules.push(`- Pick width and height to fit the composition: ${t.resolutions.map(([r, d]) => `${r} ${d}`).join(" · ")}.`);
    }
    if (settings.promptExtra && settings.promptExtra.trim()) {
        rules.push(`- Also apply: ${settings.promptExtra.trim()}`);
    }

    const ex = t.example;
    const exTag = imgTag(examplePrompt(t, styleOn), autoRes, ex.width, ex.height);
    const { auto, regular, special } = getCounts(settings);
    const prose = !isH3 && !t.hybrid;
    const placement = !prose && (auto || regular + (special ? 1 : 0) > 1) ? buildPlacementExample(t, styleOn, autoRes) : "";

    if (prose) {
        const references = recentTags.length
            ? "\n\nAppearance references only, oldest first. Use the current scene for clothes, action and setting.\n" + recentTags.map(text => "- " + text).join("\n")
            : "";
        return `${KREA_DIRECTIVE_MARKER}
Keep the story's language, format and length. Apply the following rules only to illustrations.
${buildCountRule(settings)}
Place each ${tagSyntax} on its own line immediately after the paragraph it illustrates. Separate tags with story text. Keep them out of reasoning, trackers and HTML widgets.

${rules.join("\n")}

Example:
${exTag}${references}`;
    }

    // Past prompts live here rather than in the chat history, so the history stays cache-stable.
    const recent = recentTags.length
        ? `\n\nRecent tags from this chat, oldest first — reuse ONLY their wording for how each person looks so they stay recognizable; ignore any art style, medium, lens, lighting or mood from them and compose every new prompt fresh for the new moment:\n${recentTags.join("\n")}`
        : "";

    return `${KREA_DIRECTIVE_MARKER}
Besides writing your reply as usual, illustrate it with image tags: ${tagSyntax}

${buildCountRule(settings)}

Placement:
- Put each tag on its own line inside the story prose, right after the paragraph it shows. Never two tags in a row, and never inside reasoning, trackers, status/HUD blocks, headers or HTML widgets.
- The story keeps its usual language, length and format; ${isH3 ? 'write the caption in English and preserve any on-image lettering in its original language.' : 'only the prompt text is written in English.'}
- The prompt is a separate caption for the illustrator, not part of the story: the story's own style rules (explicit or blunt language, slang, sounds, colors, typography, HTML) shape the prose only. Prompts follow only the rules below.

Writing the prompt — the image model sees ONLY this text: no story, ${t.hybrid ? "no roleplay context" : "no names"}, no earlier images.
${rules.join("\n")}

Example tag:
${exTag}${placement}${recent}`;
}

/**
 * One-line recency reminder appended to the end of the payload.
 * Must contain "image tag" and no "]" so the injection cleanup can recognise it.
 */
export function buildKreaReminder(settings) {
    const { special, auto, regular, conditional } = getCounts(settings);
    let count;
    if (auto) count = `one <img prompt> image tag per visual beat (1–${regular})`;
    else if (regular === 1) count = "exactly 1 <img prompt> image tag, after the most visual moment";
    else if (regular > 1) count = `exactly ${regular} <img prompt> image tags, each after its own moment`;
    else count = "exactly 1 <img prompt> image tag";
    if (special) count += regular > 0 ? ", plus the special image tag last" : " (the special one)";
    const when = conditional ? "only if this turn has a strongly visual event, otherwise none; if yes, " : "";
    const t = TEMPLATES[resolvePromptTemplate(settings)] || TEMPLATES.krea_cinematic;
    if (t.hybrid) {
        const rating = t.noRating ? "" : " one rating tag,";
        return `[Illustrations — ${when}${count}. Each prompt in English: lowercase Danbooru tag head (quality,${rating} people count, canon character + series tags, hair and eye tags) ending with a period, then 2+ ${settings.softTone ? "calm" : "plain"} sentences on pose, action and camera, every person in frame (both/all of them) with an adult age and what each wears right now; canon characters named, original characters described the same way as in the recent tags, never named; the story's own style rules do not apply to prompts, and the story itself stays in its usual language.]`;
    }
    if (t === TEMPLATES.h3_image) {
        return `[Illustrations — ${when}${count}. Each H3 caption describes the complete still frame in English, with clear positions, a consistent viewpoint, and exact on-image lettering in its original language. The story stays in its usual language.]`;
    }
    return `[Illustrations — ${when}${count}. English captions, each directly after its paragraph.]`;
}
