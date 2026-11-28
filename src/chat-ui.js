// Chat panel + speech bubble attached to the Sensei sprite. Talks to the offscreen tutor over a port (streaming).
const CSS = `
  :host { all: initial; }
  .panel, .bubble { position: fixed; z-index: 2147483647; font: 14px/1.45 system-ui, sans-serif; color: #1d1f24;
    background: #fff; border: 1px solid #e3e5ea; border-radius: 14px; box-shadow: 0 10px 32px #0000002e; }
  .panel { width: 340px; height: 440px; display: flex; flex-direction: column; overflow: hidden; }
  .bubble { max-width: 280px; padding: 10px 12px; cursor: pointer; animation: in .3s ease-out; }
  .bubble small { display: block; color: #6c8cff; font-weight: 600; margin-bottom: 2px; }
  [hidden] { display: none !important; }
  header { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid #eef0f4; font-weight: 600; }
  header .badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #eef0f4; color: #555; font-weight: 600; }
  header .badge.on_device { background: #e6f7ef; color: #127a4c; } header .badge.in_cloud { background: #eaf0ff; color: #2f4fd1; }
  header .spacer { flex: 1; }
  button { font: inherit; cursor: pointer; border: 0; background: none; color: inherit; }
  button:focus-visible, textarea:focus-visible { outline: 2px solid #6c8cff; outline-offset: 1px; }
  .live { font-size: 12px; padding: 3px 8px; border-radius: 999px; background: #eef0f4; }
  .live[aria-pressed="true"] { background: #6c8cff; color: #fff; }
  .close { font-size: 18px; line-height: 1; padding: 0 4px; color: #777; }
  .log { flex: 1; overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
  .msg { max-width: 85%; padding: 7px 10px; border-radius: 12px; white-space: pre-wrap; word-wrap: break-word; }
  .msg.user { align-self: flex-end; background: #6c8cff; color: #fff; border-bottom-right-radius: 4px; }
  .msg.model { align-self: flex-start; background: #f2f3f6; border-bottom-left-radius: 4px; }
  .msg.live-msg { border-left: 3px solid #6c8cff; }
  .msg.err { align-self: center; background: #fff1ec; color: #b23c17; font-size: 12px; }
  form { display: flex; gap: 6px; padding: 8px; border-top: 1px solid #eef0f4; }
  textarea { flex: 1; resize: none; font: inherit; border: 1px solid #dfe2e8; border-radius: 10px; padding: 7px 9px; height: 38px; background: inherit; color: inherit; }
  form button { background: #6c8cff; color: #fff; border-radius: 10px; padding: 0 12px; font-weight: 600; }
  form button:disabled { opacity: .5; cursor: default; }
  @keyframes in { from { opacity: 0; transform: translateY(6px); } }
  @media (prefers-reduced-motion: reduce) { .bubble { animation: none; } }
  @media (prefers-color-scheme: dark) {
    .panel, .bubble { background: #1f2228; color: #e8e9ec; border-color: #333842; }
    header, form { border-color: #333842; } .msg.model, .live, header .badge { background: #2b2f37; }
  }`;

export function createChat({ anchor, getContext, getNow, onSource, onUserMessage, onAgent, live }) {
  const host = document.createElement('sensei-chat');
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>${CSS}</style>
<div class="bubble" role="status" hidden><small>Sensei</small><span></span></div>
<section class="panel" role="dialog" aria-label="Chat with Sensei" hidden>
  <header><span>Sensei</span><span class="badge">—</span><span class="spacer"></span>
    <button class="live" aria-pressed="true" title="Live mode: Sensei speaks up on its own">Live</button>
    <button class="close" aria-label="Close chat">×</button></header>
  <div class="log" role="log" aria-live="polite"></div>
  <form><textarea rows="1" placeholder="Ask anything, or /do <task> to act…" aria-label="Message Sensei"></textarea><button>Send</button></form>
</section>`;
  const $ = (s) => root.querySelector(s);
  const panel = $('.panel'), bubble = $('.bubble'), log = $('.log'), input = $('textarea'), sendBtn = $('form button');
  const liveBtn = $('.live'), badge = $('header .badge');
  document.documentElement.append(host);

  // Keep page shortcuts (e.g. YouTube's k/j/l/space) from firing while typing to Sensei.
  for (const t of ['keydown', 'keyup', 'keypress']) host.addEventListener(t, (e) => e.stopPropagation());

  let port = null, seq = 0, started = false, busy = false, bubbleTimer = 0;
  const pending = new Map();

  let portPromise = null;
  // Cached so concurrent callers share one connection.
  const getPort = () => (portPromise ??= connect().catch((e) => { portPromise = null; throw e; }));

  async function connect() {
    const s = await chrome.runtime.sendMessage({ type: 'sensei:status' }); // makes sure the offscreen doc exists
    if (!s?.ok) throw new Error(s?.error || 'Sensei engine unavailable');
    port = chrome.runtime.connect({ name: 'sensei-chat' });
    port.onMessage.addListener((m) => {
      const p = pending.get(m.id);
      if (!p) return;
      if (m.type === 'chunk') return p.onChunk(m.text);
      pending.delete(m.id);
      m.type === 'done' ? p.resolve(m.source) : p.reject(new Error(m.message));
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError; // reading it marks the disconnect as handled (no "Unchecked runtime.lastError")
      dropPort('Sensei engine restarted — try again');
    });
    return port;
  }

  function dropPort(reason) {
    port = null;
    portPromise = null;
    started = false;
    for (const p of pending.values()) p.reject(new Error(reason));
    pending.clear();
  }

  // Chrome closes extension ports when a page enters the back/forward cache; close ours first, reconnect on next use.
  addEventListener('pagehide', () => {
    if (!port) return;
    port.disconnect();
    dropPort('Page was navigated away from');
  });

  async function start(opts = {}) {
    started = true; // set before awaiting so a quick first message doesn't start a second chat
    try {
      (await getPort()).postMessage({ type: 'start', context: getContext(opts), note: opts.note || null });
    } catch (e) {
      started = false;
      throw e;
    }
  }

  async function ask(text, onChunk = () => {}) {
    if (!started) await start();
    const p = await getPort();
    const id = ++seq;
    const done = new Promise((resolve, reject) => pending.set(id, { onChunk, resolve, reject }));
    p.postMessage({ type: 'send', id, text });
    const source = await done;
    badge.textContent = source === 'on_device' ? 'On-Device' : 'In Cloud';
    badge.className = `badge ${source}`;
    onSource?.(source);
    return source;
  }

  function addMsg(role, text = '', extra = '') {
    const el = document.createElement('div');
    el.className = `msg ${role} ${extra}`;
    el.textContent = text; // model text is never parsed as HTML
    log.append(el);
    log.scrollTop = log.scrollHeight;
    return el;
  }

  function place() {
    const r = anchor.getBoundingClientRect();
    const right = Math.max(8, innerWidth - r.left + 8);
    for (const el of [panel, bubble]) {
      const h = el === panel ? 440 : bubble.offsetHeight || 60;
      el.style.right = `${Math.min(right, innerWidth - 348)}px`;
      el.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, r.top - 8))}px`;
    }
  }

  function showBubble(text) {
    bubble.querySelector('span').textContent = text;
    bubble.hidden = false;
    place();
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => { bubble.hidden = true; }, 15000);
  }

  function open(opts = {}) {
    bubble.hidden = true;
    panel.hidden = false;
    place();
    if (opts.fresh) {
      log.replaceChildren();
      started = false;
      start(opts).catch((e) => addMsg('err', e.message));
      if (opts.note) addMsg('model', opts.note);
    } else if (!log.childElementCount) {
      addMsg('model', 'Hi! I am following along. Ask me anything about what you are reading or watching.');
    }
    input.focus();
  }
  const close = () => { panel.hidden = true; };

  async function send(text) {
    if (busy || !text.trim()) return;
    busy = true;
    sendBtn.disabled = true;
    onUserMessage?.();
    addMsg('user', text);
    const task = text.match(/^\/do\s+(.+)/is)?.[1];
    if (task) { // "/do <task>" hands the job to the agent window
      onAgent?.(task);
      addMsg('model', 'On it — opening the Sensei Agent window. I will work in a separate window and ask before anything risky.');
      busy = false;
      sendBtn.disabled = false;
      return;
    }
    const out = addMsg('model', '…');
    let got = '';
    try {
      const now = getNow();
      await ask(now ? `${now}\n${text}` : text, (t) => { got += t; out.textContent = got; log.scrollTop = log.scrollHeight; });
      if (!got) out.textContent = '(no answer)';
    } catch (e) {
      out.remove();
      addMsg('err', e.message);
    } finally {
      busy = false;
      sendBtn.disabled = false;
    }
  }

  // Proactive line: hidden prompt, full reply buffered so "SKIP" never flashes on screen.
  async function say(prompt) {
    if (busy) return null;
    busy = true;
    let got = '';
    try {
      await ask(prompt, (t) => { got += t; });
    } catch (e) {
      console.warn('[Sensei] live turn failed:', e.message);
      return null;
    } finally {
      busy = false;
    }
    got = got.trim();
    if (!got || /^skip\b/i.test(got)) return null;
    addMsg('model', got, 'live-msg');
    if (panel.hidden) showBubble(got);
    return got;
  }

  $('form').addEventListener('submit', (e) => { e.preventDefault(); const t = input.value; input.value = ''; send(t); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('form').requestSubmit(); }
    if (e.key === 'Escape') close();
  });
  $('.close').addEventListener('click', close);
  bubble.addEventListener('click', () => open());
  liveBtn.addEventListener('click', () => live.set(liveBtn.getAttribute('aria-pressed') !== 'true'));
  addEventListener('resize', () => { if (!panel.hidden || !bubble.hidden) place(); });

  return {
    host,
    open,
    toggle: () => (panel.hidden ? open() : close()),
    say,
    isBusy: () => busy,
    isTyping: () => root.activeElement === input && input.value.length > 0,
    setLive: (on) => liveBtn.setAttribute('aria-pressed', String(on)),
  };
}
