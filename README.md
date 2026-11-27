# Sensei — Autonomous On-Page Character Teacher

A Chrome (Manifest V3) extension for **#BuildHybridAI 2026**. A small SVG character floats over any web page, notices reading
friction (long pauses on dense paragraphs, re-reading, highlighting) and drops a one-sentence explanation **inline in the page**,
generated **on-device by Gemini Nano** through **Firebase AI Logic** (`firebase/ai`) hybrid inference.

It also **chats with you about what you're reading or watching**, and in **Live mode** it speaks up on its own while you read
or watch — no highlighting or pausing needed.

> **Status: phase 1 — on-device micro-interventions + live chat.** "Go Deeper" / "Quiz Me" cloud teaching, Firestore and Remote Config
> come next. Cloud fallback for the micro-check is already wired and turns on as soon as you add a Firebase config.

## How it works

```
content.js ──sensei:micro-check──▶ background.js ──▶ offscreen.html / offscreen.js
 (friction detector,                (service worker:     └─ ai.js: getAI + getGenerativeModel({ mode: PREFER_ON_DEVICE })
  sprite, inline card)               routing, commands)        on-device: Chrome Prompt API (Gemini Nano), JSON responseConstraint
                                                               cloud:     Gemini via Firebase AI Logic, responseJsonSchema
```

- **Why an offscreen document?** The Prompt API (`LanguageModel`) needs a document context. Content scripts run in the page's
  context (no Prompt API) and the service worker has no DOM, so Firebase AI Logic runs in an offscreen extension document.
- **Structured output:** every micro-check returns `{ shouldIntervene, mood, shortNote, targetSelectorHint }` (schema in
  `src/decision.js`). Output is validated before it touches the page; the note is inserted with `textContent`.
- **`targetSelectorHint`:** the model sees the focused paragraph plus its neighbours, each tagged with an id (`b12`), and picks
  which one to annotate. Unknown ids fall back to the focused paragraph.
- **Inference badge:** each card shows **On-Device** or **In Cloud** (from `response.inferenceSource`); the popup shows the last one.
- **Modes:** no Firebase config → `only_on_device` (no network, no Firebase project needed). With config → `prefer_on_device`
  with cloud fallback when Nano is unavailable or still downloading.

## Live mode and chat

- **Click the character** to open the chat. Questions are answered from the page: paragraphs around the one you're on,
  your highlighted text, and for videos the current timestamp, the description and the recent captions.
  Each message also carries a short `[Now: …]` note so answers follow you as you scroll or the video plays.
- **Live mode** (on by default; toggle in the chat header or the popup): every 20 s Sensei looks at what changed on screen.
  If something did, Nano decides whether a short insight or check-question is worth saying (or replies `SKIP`). Lines appear in a
  speech bubble by the character; click it to reply. Guard rails: at least 45 s between unprompted lines, doubling each time one
  goes unanswered (up to 8×), 3× slower when the cloud answers instead of Nano, silent when the tab is hidden or you've been idle
  for 2 min (unless a video is playing), and never while you're typing.
- **Videos:** captions are read from YouTube's caption overlay (turn **CC** on), Video.js/Shaka/Plyr players, or native
  `<track>` cues. Pausing a video after 30 s makes Sensei ask about what was just said. Videos inside iframes aren't seen.
- **"Ask Sensei about this →"** on a note card opens the chat about that paragraph, with the note as the first message.
- Chat runs through `chatModel.startChat()` / `sendMessageStream()` in hybrid mode. Gemini Nano ignores system instructions,
  so the persona and page context go in the first chat turn instead.

## Files

| File | Role |
|---|---|
| `manifest.json` | MV3 manifest (content script, service worker, popup, `Alt+Shift+S` demo command) |
| `src/background.js` | Creates the offscreen document, forwards AI requests, records last inference source |
| `src/offscreen.html`, `src/offscreen.js` | Hosts Firebase AI Logic |
| `src/ai.js` | Hybrid model + micro-check prompt + status |
| `src/firebase.js` | `initializeApp` + App Check (debug token / reCAPTCHA v3) |
| `src/decision.js` | JSON schema + output validation (unit-tested) |
| `src/content.js` | Friction detector, sprite, inline annotation cards, live loop |
| `src/chat-ui.js` | Chat panel + speech bubble, streaming over a port to the offscreen tutor |
| `src/page-context.js` | Page/video context: nearby paragraphs, selection, captions buffer, timestamp |
| `popup.html`, `src/popup.js` | Status (Nano availability, mode, App Check, last source), model download, demo trigger |

## Run it

Requires Node 24.12+ (Firebase 13 engine requirement; 24.8 builds fine with warnings) and Chrome 138+ on desktop.

```bash
npm install
```

```bash
cp .env.example .env
```

Leave the Firebase values empty for an on-device-only run.

```bash
npm run build
```

Then in Chrome: `chrome://extensions` → enable **Developer mode** → **Load unpacked** → pick the `dist/` folder.
After every rebuild, press the reload icon on the extension card and reload the tab you test on.

```bash
npm test
```

runs the output-validation self-check.

## Getting Gemini Nano on your machine

1. Hardware: Chrome's built-in AI needs ~22 GB free disk and either a GPU with >4 GB VRAM or 16 GB RAM + 4 CPU cores.
2. Open `chrome://on-device-internals` → **Model Status** to see whether the model is installed.
3. Click the Sensei toolbar icon. If it says **Not downloaded yet**, press **Download Gemini Nano** (the download needs a click,
   so it happens in the popup) and keep the popup open until the bar fills.
4. If the popup says **Prompt API missing** or **Unavailable**, enable in `chrome://flags` and restart Chrome:
   - `#optimization-guide-on-device-model` → **Enabled BypassPerfRequirement**
   - `#prompt-api-for-gemini-nano` → **Enabled**

## Testing the friction triggers

Open any article (Wikipedia works well), then:

- **Demo trigger (reliable):** press **Simulate friction on this page** in the popup, or `Alt+Shift+S`.
  It annotates the paragraph at ~40% of the viewport height (on pages with no paragraphs, e.g. a video, it forces a live turn).
- **Chat:** click the character.
- **Scroll pause:** stop scrolling on a paragraph of 350+ characters for 8 seconds.
- **Re-reading:** scroll back up onto the same paragraph 3 times within a minute.
- **Highlight:** select 15+ characters of text.

Automatic triggers have a 20 s cooldown and annotate each paragraph once. Debug logs: `chrome://extensions` → Sensei →
**Inspect views: offscreen.html** (AI side) and the page's DevTools console (content side).

## Enabling the cloud fallback (optional for phase 1)

1. Create a Firebase project and a **Web app**; put its config into `.env` (`VITE_FIREBASE_*`).
2. Provision AI Logic (Gemini Developer API) from the project folder:

   ```bash
   npx -y firebase-tools@latest init ailogic
   ```

3. App Check: set `VITE_APPCHECK_DEBUG=true`, rebuild, open the offscreen console, copy the printed
   `Firebase App Check debug token`, and register it in **Firebase Console → App Check → Apps → Manage debug tokens**.
   For a stable token, paste the registered value into `VITE_APPCHECK_DEBUG_TOKEN` (`.env` is gitignored — never commit it).
   Note: the reCAPTCHA v3 provider loads a remote script, which MV3 extension pages block; for a published extension use a
   `CustomProvider` backed by your own attestation endpoint.
4. Set `VITE_CLOUD_MODEL` to a current model from the [Firebase AI Logic models list](https://firebase.google.com/docs/ai-logic/models).
5. Rebuild. The popup shows **Mode: prefer_on_device** and cards show **In Cloud** whenever Nano wasn't available.

## License

Apache-2.0 — see `LICENSE`.
