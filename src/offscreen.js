// Runs Firebase AI Logic in a DOM context: MV3 service workers and content scripts can't host the Prompt API reliably.
import { microCheck, status, startTutorChat, streamReply } from './ai.js';

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return; // content-script messages also reach here; background forwards them
  const job = msg.type === 'micro-check' ? microCheck(msg.payload) : msg.type === 'status' ? status() : null;
  if (!job) return;
  job.then((data) => sendResponse({ ok: true, data }), (e) => sendResponse({ ok: false, error: e?.message || String(e) }));
  return true;
});

// One port per tab page-load; the chat lives exactly as long as the port.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'sensei-chat') return;
  let session = null;
  let queue = Promise.resolve(); // replies must not interleave
  port.onMessage.addListener((msg) => {
    queue = queue.then(async () => {
      try {
        if (msg.type === 'start') session = startTutorChat(msg.context, msg.note);
        if (msg.type === 'send') {
          session ??= startTutorChat(msg.context || '', null);
          const source = await streamReply(session, msg.text, (text) => port.postMessage({ type: 'chunk', id: msg.id, text }));
          port.postMessage({ type: 'done', id: msg.id, source });
        }
      } catch (e) {
        port.postMessage({ type: 'error', id: msg.id, message: e?.message || String(e) });
      }
    }).catch(() => {}); // port closed mid-reply (tab navigated away)
  });
});
