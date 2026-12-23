import { getRequestHeaders, saveSettingsDebounced } from "../../../../../script.js";
import { saveBase64AsFile } from "../../../../utils.js";
import { getSettings } from "./utils.js";

const folder = "Krea_Wardrobe";
const ownFile = /^\/user\/images\/Krea_Wardrobe\/tryon_[a-f0-9]{32}\.(?:png|webp|jpeg)$/;

export function wardrobeHistory(owner, profileId) {
    return (getSettings().wardrobeShots || []).filter(shot =>
        ownFile.test(shot.url) && (shot.owner === owner || shot.profileId === profileId));
}

export async function saveWardrobeShot(blob, details) {
    const format = (blob.type.split(";")[0] || "image/png").replace(/^image\//,"").replace(/^jpg$/,"jpeg");
    if (!["png","jpeg","webp"].includes(format)) throw Error("Неизвестный формат примерки.");
    const data = await new Promise((resolve,reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(",")[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,"0")).join("");
    const url = await saveBase64AsFile(data,folder,"tryon_"+id,format);
    if (!ownFile.test(url)) throw Error("Неожиданный путь сохранения примерки.");
    const shot = {...details,url};
    (getSettings().wardrobeShots ??= []).unshift(shot);
    saveSettingsDebounced();
    return shot;
}

export async function deleteWardrobeShot(shot) {
    const settings = getSettings();
    if (!ownFile.test(shot.url) || !settings.wardrobeShots?.includes(shot)) {
        throw Error("Файл не относится к сохранённым примеркам.");
    }
    const response = await fetch("/api/images/delete", {
        method:"POST", headers:getRequestHeaders(), body:JSON.stringify({path:shot.url}),
    });
    if (!response.ok && response.status !== 404) throw Error("Не удалось удалить примерку. HTTP " + response.status);
    settings.wardrobeShots = settings.wardrobeShots.filter(s => s.url !== shot.url);
    saveSettingsDebounced();
}
