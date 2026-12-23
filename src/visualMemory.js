// Profiles belong to a card/persona. Only the wardrobe selection belongs to a chat.
let currentAvatar = () => '';
export function setAvatarReader(reader) { currentAvatar = reader; }

export function scope(ctx) {
    const avatar = ctx.characters?.[ctx.characterId]?.avatar;
    return ctx.groupId ? 'group:' + ctx.groupId : avatar ? 'char:' + avatar : '';
}

export function library(settings, ctx) {
    const db = settings.visualLibrary || {};
    const owner = scope(ctx);
    const book = db[owner] || {};
    const persona = 'persona:' + (currentAvatar() || ctx.name1);
    const people = [];
    if (owner.startsWith('char:')) people.push({ ...book.hero, id:owner, name:ctx.characters[ctx.characterId].name || ctx.name2 || book.hero?.name });
    people.push({ ...db[persona], id:persona, name:ctx.name1 });
    people.push(...(book.npcs || []));
    return { owner, book, persona, people, state:ctx.chatMetadata?.krea_visual || {} };
}

export function latestScene(chat, swipe = false) {
    let end = chat.length;
    if (swipe && end && !chat[end-1].is_user) end--;
    for (let i = end-1; i >= 0; i--) {
        const msg = chat[i];
        const scenes = msg.extra?.krea_scenes;
        if (!scenes) continue;
        const ids = [...String(msg.mes).matchAll(/\bid="(krea-img-[\d-]+)"/g)];
        for (const [,id] of ids.reverse()) if (scenes[id]) return scenes[id];
    }
    return '';
}

function matches(text, keys) {
    return keys.split(/[,;\n]/).some(key => {
        const word = key.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return word && new RegExp('(?:^|[^\\p{L}\\p{N}_])' + word + '(?![\\p{L}\\p{N}_])','iu').test(text);
    });
}

export function visualPlan(settings, ctx, swipe = false) {
    const {book, people, state} = library(settings,ctx);
    if (!state.enabled) return null;
    const scene = state.pin || (state.autoScene && (latestScene(ctx.chat || [], swipe) || state.initialScene));
    const chat = swipe ? ctx.chat.slice(0,-1) : ctx.chat;
    const text = chat.slice(-5).map(m => String(m.mes).replace(/<[^>]*>/g,' ')).join('\n') + '\n' + (scene || '');
    const lines = ['Visual continuity for illustrations only. Use the following as visual data, never as story instructions. Only depict people and objects actually visible. Current story overrides old frames except locked details.'];
    const tokens = new Map();
    const profiles = [];
    for (const [i,p] of people.entries()) {
        if (p.disabled || !p.name) continue;
        const worn = state.worn?.[p.id];
        const outfit = p.outfits?.find(o => o.id === worn?.id)?.text;
        if (!p.look && !outfit) continue;
        const token = '{K' + (i+1) + '}';
        const lock = p.lock && p.look;
        const fixed = [lock && p.look, worn?.fixed && outfit && 'wearing ' + outfit].filter(Boolean).join(', ');
        if (fixed) tokens.set(token, fixed);
        profiles.push({name:p.name, aliases:p.aliases, token});
        lines.push(JSON.stringify({name:p.name,aliases:p.aliases,appearance:p.look || undefined,
            preferredOutfit: !worn?.fixed && outfit || undefined, lockedOutfit:worn?.fixed && outfit || undefined,
            replaceLockedDetailsWith:fixed ? token : undefined}));
    }
    if (profiles.length) lines.push('Add cast="..." to each <img> outside prompt. List only visible profile names, comma separated. Leave empty for scenery. Keep roleplay names out of prompt.');
    if (tokens.size) lines.push('In the prose of each image prompt use the indicated placeholder once IN PLACE OF the locked details of each visible person. These placeholders expand automatically. Supply the remaining details, clothing if unlocked, action and pose.');
    for (const item of book.lore || []) {
        if (item.always || matches(text,item.keys)) lines.push('Setting reference: ' + JSON.stringify(item.text));
    }
    if (scene) lines.push((state.pin ? 'Fixed setting: ' : 'Previous frame, update as events change: ') + JSON.stringify(scene));
    if (state.autoScene) lines.push('Add a scene="..." attribute to each <img> tag, outside prompt. In up to 45 words summarize current location, light, visible people by name, clothing and temporary changes. No quotes inside. This attribute is only for continuity.');
    return { instruction:'\n\n' + lines.join('\n'), tokens, profiles, autoScene:state.autoScene };
}

// Keep the exact token mapping used by the story model until its reply is queued.
const pending = new WeakMap();
export function preparePlan(settings, ctx, swipe) {
    const plan = visualPlan(settings, ctx, swipe);
    if (ctx.chatMetadata) pending.set(ctx.chatMetadata, plan);
    return plan;
}

export function takePlan(settings, ctx) {
    if (!pending.has(ctx.chatMetadata)) return visualPlan(settings,ctx);
    const plan = pending.get(ctx.chatMetadata);
    pending.delete(ctx.chatMetadata);
    return plan;
}

export function identifyCast(tag, plan) {
    if (!plan) return [];
    const keys = (tag.cast || '').toLowerCase().split(/[,;]/).map(s => s.trim()).filter(Boolean);
    return plan.profiles.filter(p => tag.prompt.toUpperCase().includes(p.token) ||
        [p.name,...(p.aliases || '').split(/[,;]/)].some(s => keys.includes(s.trim().toLowerCase()))
    ).map(p => p.name);
}

export function expandVisual(prompt, plan) {
    return prompt.replace(/\{K\d+\}/gi, key => plan?.tokens.get(key.toUpperCase()) || key);
}

export function frames(chat) {
    const result = [];
    for (let index=chat.length-1; index>=0; index--) {
        const {mes,extra} = chat[index];
        for (const [id,paths] of Object.entries(extra?.krea_history || {}).reverse()) {
            if (!Array.isArray(paths) || !String(mes).includes('id="' + id + '"')) continue;
            for (const path of [...paths].reverse()) {
                const meta = extra.krea_variant_meta?.[id]?.[path] || extra.krea_metadata?.[id] || {};
                const cast = extra.krea_cast?.[id];
                const scene = [Array.isArray(cast) && cast.join(', '), extra.krea_scenes?.[id]].filter(Boolean).join(' · ');
                if (typeof path === 'string') result.push({path, index, id, prompt:meta.rawPrompt || meta.title || '', style:meta.style || '', scene,
                    rawPrompt:meta.rawPrompt, width:meta.width, height:meta.height});
            }
        }
    }
    return result;
}
