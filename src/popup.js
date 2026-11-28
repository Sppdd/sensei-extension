import { ON_DEVICE_OPTIONS } from './ai-options.js';

const $ = (id) => document.getElementById(id);
const say = (t) => { $('msg').textContent = t; };

const NANO_TEXT = {
  available: ['Ready (on-device)', 'ok'],
  downloadable: ['Not downloaded yet', 'warn'],
  downloading: ['Downloading…', 'warn'],
  unavailable: ['Unavailable on this device', 'bad'],
};

async function refresh() {
  const res = await chrome.runtime.sendMessage({ type: 'sensei:status' }).catch((e) => ({ ok: false, error: e.message }));
  if (!res?.ok) { say(`Status error: ${res?.error}`); return; }
  const s = res.data;
  const [text, cls] = s.hasApi ? NANO_TEXT[s.availability] ?? [s.availability, 'bad'] : ['Prompt API missing (see README flags)', 'bad'];
  $('nano').textContent = text;
  $('nano').className = cls;
  $('mode').textContent = s.mode;
  $('cloud').textContent = s.cloudConfigured ? 'Configured (fallback)' : 'Off — on-device only';
  $('appcheck').textContent = s.appCheck;
  $('download').hidden = !(s.hasApi && (s.availability === 'downloadable' || s.availability === 'downloading'));

  const { lastSource, lastAt } = await chrome.storage.local.get(['lastSource', 'lastAt']);
  if (lastSource) {
    $('last').textContent = `${lastSource === 'on_device' ? 'On-Device' : 'In Cloud'} · ${new Date(lastAt).toLocaleTimeString()}`;
  }
}

// Creating a session needs a user gesture to start the download, which the popup has and the offscreen doc lacks.
$('download').addEventListener('click', async () => {
  if (typeof LanguageModel === 'undefined') return say('Prompt API not exposed in this Chrome.');
  $('download').disabled = true;
  $('progress').hidden = false;
  try {
    const session = await LanguageModel.create({
      ...ON_DEVICE_OPTIONS,
      monitor(m) { m.addEventListener('downloadprogress', (e) => { $('progress').value = e.loaded; }); },
    });
    session.destroy();
    say('Gemini Nano is ready.');
  } catch (e) {
    say(`Download failed: ${e.message}`);
  } finally {
    $('download').disabled = false;
    chrome.storage.local.get('live').then(({ live }) => { $('live').checked = live !== false; });
$('live').addEventListener('change', (e) => chrome.storage.local.set({ live: e.target.checked }));

refresh();
  }
});

$('agent').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'sensei:open-agent' }).then(() => window.close()));

$('demo').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: 'sensei:demo' });
    say(res?.ok ? 'Sensei is thinking… watch the page.' : res?.error);
  } catch {
    say('Sensei is not on this tab yet — reload the page (http/https only).');
  }
});

chrome.storage.local.get('live').then(({ live }) => { $('live').checked = live !== false; });
$('live').addEventListener('change', (e) => chrome.storage.local.set({ live: e.target.checked }));

refresh();
