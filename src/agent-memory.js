// Long-term memory: per-site tips learned from verified steps, kept in chrome.storage.local.
// shortcut: local only; sync through Firestore when cross-device memory is needed.
import { mergeTips } from './agent-core.js';

const KEY = 'siteMemory';
const MAX_SITES = 50;

export async function allTips() {
  return (await chrome.storage.local.get(KEY))[KEY] || {};
}

export async function tipsFor(domain) {
  return domain ? (await allTips())[domain]?.tips || [] : [];
}

export async function rememberTips(byDomain) {
  const mem = await allTips();
  for (const [domain, fresh] of Object.entries(byDomain)) {
    mem[domain] = { tips: mergeTips(mem[domain]?.tips, fresh), at: Date.now() };
  }
  const keep = Object.entries(mem).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_SITES);
  await chrome.storage.local.set({ [KEY]: Object.fromEntries(keep) });
}

export async function forget(domain) {
  const mem = await allTips();
  delete mem[domain];
  await chrome.storage.local.set({ [KEY]: mem });
}
