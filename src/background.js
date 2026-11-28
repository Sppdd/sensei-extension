const OFFSCREEN_URL = 'src/offscreen.html';
let creating = null;

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  creating ??= chrome.offscreen
    .createDocument({ url: OFFSCREEN_URL, reasons: ['DOM_PARSER'], justification: 'Host Firebase AI Logic / Gemini Nano Prompt API' })
    .finally(() => { creating = null; });
  await creating;
}

async function toOffscreen(type, payload) {
  await ensureOffscreen();
  return chrome.runtime.sendMessage({ target: 'offscreen', type, payload });
}

function openAgent({ task, from } = {}) {
  const q = new URLSearchParams();
  if (task) q.set('task', task);
  if (from && /^https?:/.test(from)) q.set('from', from);
  return chrome.windows.create({ url: `agent.html?${q}`, type: 'popup', width: 560, height: 860 });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'sensei:open-agent') { openAgent(msg.payload ?? msg).then(() => sendResponse({ ok: true })); return true; }
  if (msg?.target === 'offscreen' || !msg?.type?.startsWith('sensei:')) return;
  const type = msg.type.slice('sensei:'.length);
  toOffscreen(type, msg.payload)
    .then(async (res) => {
      if (type === 'micro-check' && res?.ok) {
        await chrome.storage.local.set({ lastSource: res.data.source, lastAt: Date.now() });
      }
      sendResponse(res ?? { ok: false, error: 'No response from offscreen document' });
    })
    .catch((e) => sendResponse({ ok: false, error: e.message }));
  return true;
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'open-agent') { openAgent(); return; }
  if (command !== 'demo-trigger') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: 'sensei:demo' }).catch(() => {});
});
