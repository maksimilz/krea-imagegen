# Krea ImageGen (ComfyUI) for SillyTavern

**Krea ImageGen** is an extension for [SillyTavern](https://github.com/SillyTavern/SillyTavern). The story model inserts image tags such as `<img prompt="…" width="…" height="…">` directly into its responses, and the extension renders them locally using [ComfyUI](https://github.com/comfyanonymous/ComfyUI). No second LLM request is needed (1-pass). Primarily designed for **Krea 2 Turbo** and models based on it (RedCraft, etc.), with built-in templates for **Anima** and **MOSS-Image**.

---

## ✨ Features

### Visual memory and gallery

Use **Придумать наряды** in the wardrobe to request up to four new outfits for the selected character, persona or NPC. Add an optional theme or occasion. The active chat model receives profile details, the current setting, recent outfit descriptions and up to five recent messages. **К примерке** previews a suggestion without changing the current outfit. Use **В гардероб** or **Добавить все**, then **Сохранить** to keep your choices.

Open a chat and choose **Визуальная память** in Krea ImageGen. Check **Включить в этом чате** and save. This is optional and uses the existing text-to-image workflow.

**Заполнить с ИИ** drafts profiles, outfits, NPCs, an initial scene and lore using one request to the active chat model. **Только …** limits the result to the selected profile. Both send text from the card, persona, profile names, aliases and up to 12 recent messages to your configured provider. Existing text remains intact. Review the draft before saving. Closing discards all unsaved edits.

- Enter appearance and clothing as short English phrases. Profiles and outfits belong to the character or user persona. NPCs and lore belong to the character card or group. Select an outfit per chat, leave it on Auto, or lock it. The story model uses placeholders such as `{K1}` for locked details. Krea expands them before rendering. If the model omits a placeholder, exact wording is not guaranteed.
- When enabled, the story model can add `cast` and `scene` attributes to image tags. The gallery indexes visible names and the next illustrated turn can reuse the last scene from the active branch. Pin a setting under **Сцена** to override it. The lorebook matches whole keywords in the last five messages and the scene. These settings add text to the story request. Manual whole-message renders bypass that request.
- **Из фото**, **Из аватара** and **Из кадра галереи** ask the configured SillyTavern Image Captioning multimodal provider for a description after confirmation. The provider may be remote and charge for the request. Review the text before saving. Krea stores the description and sends no reference image to ComfyUI.
- **Примерка** renders the current draft and selected outfit through ComfyUI. Choose **Со стилем** or **Без стиля** and click **Сгенерировать** for each version. The two previews share a seed until you choose **Новый seed**. The plain version skips the library style and modifiers while keeping the workflow, LoRAs and prefix.
- **Сохранённые примерки** keeps every finished render in `/user/images/Krea_Wardrobe/` independently of the profile Save button. Closing the editor leaves the render running while the page stays open. Click a thumbnail to enlarge it or use **Скачать** to download it. **Удалить** immediately deletes that one SillyTavern file without confirmation or undo. Chat images and separate ComfyUI outputs are unaffected.
- **Галерея чата** lists saved variants from active messages in the current chat. Search by prompt, character or style. Compare two frames, jump to a message, or make another variant in the current chat style. Stars and blur choices are saved per chat. Blur covers chat images and gallery previews only. Fullscreen viewing and downloaded files still show the original.

### Prompts

- **1-pass:** Image-generation instructions are added to the prompt before the user's latest message. The model writes the story as usual (in its own language) and inserts image tags after relevant paragraphs. A short reminder about the requested number of images is added at the end of the prompt.
- **Format & angle:** Prompt format is auto-detected from the selected workflow name (Krea / Flux / SD prose, MiniMax H3 Image, Anima, MOSS), or can be chosen manually. For prose formats, camera angle is configured separately: Cinematic, POV, Auto-POV, or Portrait.
- **Prompting rules tested with Krea 2 Turbo:**
  - One paragraph of regular English prose, 80–160 words.
  - Camera framing and lens → lighting (1–2 sources) → people → setting.
  - No negative prompts: Turbo does not handle negative prompting properly, and even "no hat" may result in an image of someone wearing a hat.
  - No quality-related keywords or weighting syntax.
  - Every person in the scene must have an explicit age and gender.
  - Clearly specify which clothing is open, lowered, or still being worn.
  - Put visible text in single quotation marks.
- **Appearance consistency:** Character names are never included in image prompts; each character is described in full. Prose mode extracts sentences about appearance from recent prompts, falling back to the full prompt if no cues match. References follow the example after the last user message to keep the preceding history stable for prefix caching.
- **Explicit scenes** are described directly. The "Softer wording" checkbox enables a toned-down alternative for stricter APIs.
- **Image count:** 1–4 images per response, or "Automatic" (based on visual moments), plus "Special image" generated on demand. Available modes: every response / every N responses / when photos are shared / button only.

### Styles

- **One gallery combining three libraries:**
  - [Clio Style Library](https://github.com/lumenastrum/clio-style-preview) — 399 styles designed for Krea 2.
  - **Anime & VN Pack** (`src/animeVnStyles.json`) — 41 curated Anime, Visual Novel, and Gacha/JRPG styles adapted for Krea 2 with built-in preview covers (`thumbs/pack/`).
  - [Style Atlas](https://github.com/atlasimp/Style_Atlas) — approximately 1,500 styles, plus lighting, mood, and color palette modifiers.
  - Duplicate names are hidden (Krea 2 prose versions take priority). All Visual Novel styles across Clio, Anime/VN Pack, and Style Atlas are grouped into a single pinned **Visual Novel** category. Includes filters by source, category, and "with preview only", as well as favorites and recently used styles.
- **Per-chat styles:** The selected style and its modifiers are saved with the chat and automatically restored when you return to it.
- **🤖 Suggest styles for this chat:** The story model analyzes the character card and chat history, takes your preferences into account, and suggests 6 styles with explanations (one lightweight request).
- The model knows which style is selected and writes scenes accordingly. The actual style text is automatically appended to the image prompt.
- Clio uses the preset name and description by default. For **Pony 2.5D Realism**, only the description enters the prompt to reduce unintended ponies. The picker still shows the full name.

### Images in Chat

- **Queue system:** Pressing ↻ during rendering does not discard the request; it adds it to the queue. You can press it multiple times. Responses received while rendering are also queued. "Skip" moves to the next task, while "Stop" clears the local Krea queue and requests cancellation of its current ComfyUI job by ID. Transfer retries reuse the completed output.
- **Image controls:**
  - ↻ Generate another variation without an LLM request.
  - 🎨 Generate a variation in a different style (does not change the chat's selected style).
  - ✎ Edit the prompt.
  - Copy and download.
- Variations can be switched using arrow buttons. Fullscreen viewing with zoom is also supported.
- **Failed renders** retain their prompts, with options to Retry, Edit, or Copy. Automatic retries are available for ComfyUI failures.
- **Background chats:** If you switch to another chat, the generated image is still saved to the correct conversation.

### Rendering

- **Per-workflow profiles:** Format/angle, model, sampler, scheduler, steps, CFG, denoise, resolution, prefix, negative prompt, and LoRAs (4 slots with trigger words). Fields unused by the selected workflow are hidden automatically; profiles are restored when switching workflows.
- **Scene-based aspect ratios:** The model selects an aspect ratio from the Krea 2-supported list (16:9, 4:3, 1:1, 3:4, 2:3, 9:16, 21:9). Unusual dimensions are converted to the nearest supported ratio.
- **Higher resolution:** Approximately 2.0 MP instead of 1 MP at the same aspect ratios (`1248×1600` / `1408×1408` / `1600×1248`). Optimized for Krea 2 Turbo, with nearly the same rendering speed at 6 steps as the 1 MP setting.

---

## 📦 Installation

1. Navigate to the SillyTavern third-party extensions directory:
   ```bash
   cd SillyTavern/public/scripts/extensions/third-party
   git clone https://github.com/maksimilz/krea-imagegen.git
   ```
2. Restart SillyTavern or refresh the page (`Ctrl + F5`).
3. Open **Krea ImageGen** in the extensions panel (🧩), enter your ComfyUI address, and click "Test".

To update: run `git pull` inside the `krea-imagegen` directory, then press `Ctrl + F5`.

---

## ⚙️ ComfyUI

### Workflows

Workflows are stored in SillyTavern (`data/<user>/user/workflows`) in **API format**. The extension replaces the following placeholders:

| Placeholder | Replacement |
|---|---|
| `%prompt%` | Image prompt (required) |
| `%negative_prompt%`, `%seed%`, `%steps%`, `%scale%`, `%sampler%`, `%scheduler%`, `%denoise%` | Values from settings |
| `%width%`, `%height%` | Image dimensions |
| `%model%` | Model selected in settings |
| `%lora1%`…`%lora4%`, `%lorawt1%`…`%lorawt4%` | LoRA slots; empty slots are removed from the workflow graph |
| `%style%` / `%clio_style%` | Clio style name for the ClioStyle node |
| `%style_text%`, `%style_source%` | Style text (Atlas / Anime&VN Pack) and source (`clio` / `pack` / `atlas` / `none`) |

The workflow selector also displays which placeholders are used by the selected workflow.

A ready-to-use preset, [MiniMax H3 W4A8 · 4 MP · 3 steps](workflows/MiniMax%20H3%20W4A8%20-%204MP%20pDMD%203%20steps%20T2I.json), can be copied into `data/<user>/user/workflows`. Then refresh the workflow list in Krea ImageGen.

The preset uses pDMD 2NFE with a weight of 1.0, Euler / simple, CFG 1, and a black reference image. Aspect ratios are taken from the extension panel, while the image area is rounded to approximately 4 MP. Additional LoRAs can be assigned to slots 2–4.

Required components:
- MiniMax H3 Image W4A8
- Its corresponding VAE
- Qwen3-VL-32B NVFP4
- `minimax_h3_pdmd_2nfe_comfyui.safetensors`
- ClioStyle and Math Expression (pysssss) nodes

### Styles

- **Clio:** Install the [clio-style-preview](https://github.com/lumenastrum/clio-style-preview) node in `custom_nodes`. If the workflow does not contain a ClioStyle node, it is added automatically. Preview images are loaded from its gallery.
- **Style Atlas:** Requires [Style_Atlas](https://github.com/atlasimp/Style_Atlas) and the `megumin_style_atlas_bridge` bridge (`/megumin/style_atlas…` routes). Without the bridge, Style Atlas is simply unavailable, while Clio styles continue to work. Atlas styles and modifiers are inserted directly into the prompt text.

### Recommended Settings

*Tested on RTX 5060 Ti, November 2026.*

| Model | Sampler | Steps | CFG | Notes |
|---|---|---:|---:|---|
| Official Krea 2 Turbo | euler / simple | 8 | 1 | er_sde 10 showed no noticeable improvement |
| RedCraft (Krea2) | er_sde / simple | 10 | 1 | Better adherence to clothing and details, ~17 sec per image |

- Each new prompt adds a few seconds for text encoding (Qwen3-VL). Re-rendering the same prompt is faster.
- For style LoRAs with trigger words (e.g. Niji Sweet Spot `@NJSW33T`), assign the LoRA to a slot and include its trigger word. It will be automatically prepended to the prompt. In this case, it is better to disable the text-based style to avoid conflicting style instructions.

---

## 🙏 Credits

- `src/styles.json` — [Clio Style Library](https://github.com/lumenastrum/clio-style-preview) © 2026 lumenastrum, MIT License (see `src/styles.LICENSE`).
- [Style Atlas](https://github.com/atlasimp/Style_Atlas) — style and modifier library (loaded from ComfyUI; not included in this repository).
- Prompting rules are based on the [Krea 2 prompting guide](https://github.com/krea-ai/krea-2/blob/main/docs/prompting.md) and our own A/B tests.
