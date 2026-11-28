// Sensei content script: friction detection, floating sprite, inline annotation cards, live chat loop.
import { createChat } from './chat-ui.js';
import { buildContext, nowSnippet, onVideoPause, activeVideo } from './page-context.js';

// shortcut: thresholds are constants; move to Remote Config / storage when tuning is needed.
const DWELL_MS = 8000; // idle time on one dense block before it counts as a "scroll pause"
const DENSE_CHARS = 350; // a block this long is "dense"
const REREAD_HITS = 3; // times a block comes back into focus via upward scrolls
const REREAD_WINDOW_MS = 60000;
const MIN_SELECTION = 15;
const COOLDOWN_MS = 20000; // between automatic interventions
const BLOCK_SELECTOR = 'p, li, blockquote, dd, pre, td';
const LIVE_TICK_MS = 20000; // how often live mode looks at what you're on
const LIVE_MIN_GAP_MS = 45000; // minimum quiet time between unprompted lines (grows when ignored)
const IDLE_MS = 120000; // stop talking if the reader seems away

const MOOD = {
  curious: { color: '#6c8cff', label: 'Curious', icon: '?' },
  alert: { color: '#ff8a3d', label: 'Heads up', icon: '!' },
  encouraging: { color: '#33c48d', label: 'You got this', icon: '★' },
};

let nextId = 0;
let busy = false;
let lastAuto = 0;
const handled = new Set(); // block ids that already got a card

// ---------- blocks ----------
const blockId = (el) => (el.dataset.senseiId ??= `b${nextId++}`);
const textOf = (el) => el.innerText.replace(/\s+/g, ' ').trim();

function candidateBlocks() {
  return [...document.querySelectorAll(BLOCK_SELECTOR)].filter(
    (el) => !el.closest('sensei-card, sensei-sprite') && textOf(el).length >= 120 && el.offsetParent !== null,
  );
}

function blockAtFocusLine() {
  const y = innerHeight * 0.4;
  let best = null;
  for (const el of candidateBlocks()) {
    const r = el.getBoundingClientRect();
    if (r.top <= y && r.bottom >= y) return el;
    const d = Math.min(Math.abs(r.top - y), Math.abs(r.bottom - y));
    if (r.bottom > 0 && r.top < innerHeight && (!best || d < best.d)) best = { el, d };
  }
  return best?.el ?? null;
}

function neighbors(el) {
  const all = candidateBlocks();
  const i = all.indexOf(el);
  return all.slice(Math.max(0, i - 1), i + 2);
}

// ---------- sprite ----------
const sprite = document.createElement('sensei-sprite');
const spriteRoot = sprite.attachShadow({ mode: 'closed' });
spriteRoot.innerHTML = `
<style>
  :host { all: initial; position: fixed; z-index: 2147483646; right: 24px; bottom: 24px;
          transition: top .6s cubic-bezier(.3,1.4,.5,1), left .6s cubic-bezier(.3,1.4,.5,1); }
  button { all: unset; cursor: pointer; display: block; width: 56px; height: 56px; }
  button:focus-visible { outline: 2px solid #6c8cff; border-radius: 50%; }
  svg { width: 100%; height: 100%; overflow: visible; animation: bob 3s ease-in-out infinite; }
  .body { fill: var(--c, #6c8cff); transition: fill .4s; }
  .think .body { animation: pulse .8s ease-in-out infinite; }
  .pop svg { animation: pop .5s ease-out, bob 3s ease-in-out .5s infinite; }
  @keyframes bob { 50% { transform: translateY(-5px); } }
  @keyframes pulse { 50% { opacity: .55; } }
  @keyframes pop { 40% { transform: scale(1.25) rotate(-8deg); } }
  @media (prefers-reduced-motion: reduce) { svg, .body { animation: none !important; } :host { transition: none; } }
</style>
<button part="btn" title="Sensei — click to chat" aria-label="Chat with Sensei about this page">
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <ellipse cx="32" cy="60" rx="16" ry="3" fill="#0002"/>
    <path class="body" d="M32 6c14 0 24 11 24 26 0 14-9 24-24 24S8 46 8 32C8 17 18 6 32 6z"/>
    <rect x="10" y="17" width="44" height="7" rx="3.5" fill="#222" opacity=".85"/>
    <circle cx="24" cy="34" r="4" fill="#fff"/><circle cx="40" cy="34" r="4" fill="#fff"/>
    <circle class="pupil" cx="25" cy="35" r="2" fill="#222"/><circle class="pupil" cx="41" cy="35" r="2" fill="#222"/>
    <path d="M26 44q6 5 12 0" stroke="#222" stroke-width="2.5" fill="none" stroke-linecap="round"/>
  </svg>
</button>`;
const spriteBtn = spriteRoot.querySelector('button');
spriteBtn.addEventListener('click', () => chat.toggle());
document.documentElement.append(sprite);

function setSprite({ mood, thinking, near }) {
  if (mood) spriteBtn.style.setProperty('--c', MOOD[mood].color);
  spriteBtn.classList.toggle('think', !!thinking);
  if (near) {
    const r = near.getBoundingClientRect();
    const left = Math.min(innerWidth - 72, r.right + 12);
    const top = Math.max(8, Math.min(innerHeight - 72, r.top));
    Object.assign(sprite.style, { left: `${left}px`, top: `${top}px`, right: 'auto', bottom: 'auto' });
    spriteBtn.classList.remove('pop');
    void spriteBtn.offsetWidth; // restart animation
    spriteBtn.classList.add('pop');
  }
}

// ---------- annotation card ----------
function injectCard(target, decision, source) {
  const m = MOOD[decision.mood];
  const host = document.createElement('sensei-card');
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
<style>
  :host { all: initial; display: block; margin: 8px 0 16px; }
  .card { font: 14px/1.45 system-ui, sans-serif; color: #1d1f24; background: #fff; border: 1px solid #e3e5ea;
          border-left: 4px solid ${m.color}; border-radius: 10px; padding: 10px 12px; max-width: 640px;
          box-shadow: 0 4px 16px #0000001a; animation: in .35s ease-out; }
  header { display: flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 600; color: ${m.color}; }
  .badge { margin-left: auto; font-weight: 600; font-size: 11px; padding: 2px 8px; border-radius: 999px;
           background: ${source === 'on_device' ? '#e6f7ef' : '#eaf0ff'}; color: ${source === 'on_device' ? '#127a4c' : '#2f4fd1'}; }
  p { margin: 6px 0 0; }
  .ask { display: inline-block; margin-top: 8px; font-size: 13px; font-weight: 600; color: ${m.color}; }
  button { all: unset; cursor: pointer; font-size: 16px; line-height: 1; padding: 0 4px; color: #777; }
  button:focus-visible { outline: 2px solid ${m.color}; border-radius: 4px; }
  @keyframes in { from { opacity: 0; transform: translateY(-4px); } }
  @media (prefers-reduced-motion: reduce) { .card { animation: none; } }
  @media (prefers-color-scheme: dark) { .card { background: #1f2228; color: #e8e9ec; border-color: #333842; } }
</style>
<aside class="card" role="note" aria-label="Sensei note">
  <header><span aria-hidden="true">${m.icon}</span><span>Sensei · ${m.label}</span>
    <span class="badge">${source === 'on_device' ? 'On-Device' : 'In Cloud'}</span>
    <button class="x" aria-label="Dismiss note">×</button></header>
  <p></p>
  <button class="ask">Ask Sensei about this →</button>
</aside>`;
  root.querySelector('p').textContent = decision.shortNote; // model text never goes through innerHTML
  root.querySelector('.x').addEventListener('click', () => host.remove());
  root.querySelector('.ask').addEventListener('click', () => chat.open({ fresh: true, focus: target, note: decision.shortNote }));
  target.after(host);
}

// ---------- the AI round-trip ----------
async function fire(trigger, block, selection = '') {
  if (!block || busy) return;
  const id = blockId(block);
  if (trigger !== 'demo') {
    if (handled.has(id) || Date.now() - lastAuto < COOLDOWN_MS) return;
    lastAuto = Date.now();
  }
  busy = true;
  setSprite({ thinking: true, near: block });
  const near = neighbors(block);
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'sensei:micro-check',
      payload: {
        trigger,
        focusId: id,
        selection: selection.slice(0, 400),
        pageTitle: document.title.slice(0, 120),
        blocks: near.map((el) => ({ id: blockId(el), text: textOf(el).slice(0, 900) })),
      },
    });
    if (!res?.ok) throw new Error(res?.error || 'no response');
    lastSource = res.data.source;
    const { decision, source } = res.data;
    if (!decision.shouldIntervene) return;
    const target = near.find((el) => blockId(el) === decision.targetSelectorHint) ?? block;
    handled.add(blockId(target));
    setSprite({ mood: decision.mood, near: target });
    injectCard(target, decision, source);
  } catch (e) {
    console.warn('[Sensei] micro-check failed:', e.message);
    setSprite({ mood: 'alert' });
    spriteBtn.title = /not available|api-not-enabled|unsupported/i.test(e.message)
      ? 'Sensei: on-device model unavailable — open the Sensei popup for status'
      : `Sensei: ${e.message}`;
  } finally {
    busy = false;
    setSprite({ thinking: false });
  }
}

// ---------- friction detectors ----------
let dwellTimer = 0;
let lastY = scrollY;
let lastFocusId = null;
const rereads = new Map(); // id -> timestamps of upward-scroll re-entries

function onScrollSettled() {
  const block = blockAtFocusLine();
  clearTimeout(dwellTimer);
  if (!block) return;
  const id = blockId(block);
  const goingUp = scrollY < lastY;
  lastY = scrollY;

  if (goingUp && id !== lastFocusId) {
    const now = Date.now();
    const hits = (rereads.get(id) || []).filter((t) => now - t < REREAD_WINDOW_MS);
    hits.push(now);
    rereads.set(id, hits);
    if (hits.length >= REREAD_HITS) {
      rereads.delete(id);
      fire('reread', block);
    }
  }
  lastFocusId = id;

  if (textOf(block).length >= DENSE_CHARS) {
    dwellTimer = setTimeout(() => document.visibilityState === 'visible' && fire('dwell', block), DWELL_MS);
  }
}

let scrollDebounce = 0;
addEventListener('scroll', () => { clearTimeout(scrollDebounce); scrollDebounce = setTimeout(onScrollSettled, 300); }, { passive: true });

document.addEventListener('mouseup', (e) => {
  if (e.composedPath().some((n) => n === sprite || n?.localName === 'sensei-card' || n?.localName === 'sensei-chat')) return;
  setTimeout(() => {
    const sel = getSelection();
    const text = sel?.toString().trim() ?? '';
    if (text.length < MIN_SELECTION) return;
    const node = sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement;
    fire('highlight', node?.closest(BLOCK_SELECTOR) ?? blockAtFocusLine(), text);
  }, 0);
});

// ---------- chat + live loop ----------
let lastSource = null;
let live = true;
let lastSpoken = 0;
let lastSnapshot = '';
let ignored = 0; // unprompted lines in a row the reader didn't answer
let lastActivity = Date.now();

const liveStore = {
  set: (on) => chrome.storage.local.set({ live: on }),
};
const chat = createChat({
  anchor: sprite,
  getContext: ({ focus, selection } = {}) =>
    buildContext({ blocks: candidateBlocks(), focus: focus ?? blockAtFocusLine(), selection: selection ?? getSelection()?.toString() }),
  getNow: () => nowSnippet(blockAtFocusLine()),
  onSource: (source) => {
    lastSource = source;
    chrome.storage.local.set({ lastSource: source, lastAt: Date.now() });
  },
  onUserMessage: () => { ignored = 0; },
  onAgent: (task) => chrome.runtime.sendMessage({ type: 'sensei:open-agent', task, from: location.href }),
  live: liveStore,
});

chrome.storage.local.get('live').then(({ live: v }) => { live = v !== false; chat.setLive(live); });
chrome.storage.onChanged.addListener((c) => {
  if (c.live) { live = c.live.newValue !== false; chat.setLive(live); }
});

for (const t of ['scroll', 'keydown', 'mousemove', 'pointerdown']) {
  addEventListener(t, () => { lastActivity = Date.now(); }, { passive: true, capture: true });
}

const LIVE_PROMPT = `(Live mode — I did not ask anything.) If there is something genuinely useful to say about where I am right now
— a key insight, a link to something earlier, a common misconception, or ONE quick question to check my understanding —
say it in at most 2 short sentences, in a warm, casual voice. Do not repeat earlier points. If nothing is worth saying, reply with exactly SKIP.`;

async function liveTick(force = false) {
  const video = activeVideo();
  const watching = video && !video.paused;
  if (!force) {
    if (!live || document.hidden || chat.isBusy() || chat.isTyping() || busy) return;
    if (!watching && Date.now() - lastActivity > IDLE_MS) return;
    // Back off when ignored, and talk less when the cloud (not Nano) is answering.
    const gap = LIVE_MIN_GAP_MS * 2 ** Math.min(ignored, 3) * (lastSource === 'in_cloud' ? 3 : 1);
    if (Date.now() - lastSpoken < gap) return;
  }
  const focus = blockAtFocusLine();
  const now = nowSnippet(focus);
  if (!now || (!force && now === lastSnapshot)) return; // nothing new on screen
  lastSnapshot = now;
  lastSpoken = Date.now();
  setSprite({ thinking: true });
  const said = await chat.say(`${now}\n${LIVE_PROMPT}`);
  setSprite({ thinking: false });
  if (said) {
    ignored++;
    setSprite({ mood: 'curious', near: watching ? null : focus });
  }
}
setInterval(liveTick, LIVE_TICK_MS);

onVideoPause(async () => {
  if (!live || chat.isBusy() || Date.now() - lastSpoken < 20000) return;
  lastSpoken = Date.now();
  setSprite({ thinking: true });
  const said = await chat.say(`${nowSnippet(null)}\nI just paused the video. In one short sentence, ask me a question about what was just said, or offer to explain the trickiest part.`);
  setSprite({ thinking: false, mood: said ? 'curious' : undefined });
});

// Demo trigger from popup button or Alt+Shift+S: annotate the paragraph in view, or (video pages) force a live turn.
chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
  if (msg?.type !== 'sensei:demo') return;
  const block = blockAtFocusLine();
  sendResponse({ ok: true });
  if (block) fire('demo', block);
  else liveTick(true);
});

onScrollSettled();
