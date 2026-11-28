// Background tools for the agent page: web search and reading pages without touching the visible tab.
import { readableText, httpUrl } from './agent-core.js';

// shortcut: scrapes DuckDuckGo's HTML endpoint (no API key); point VITE_SEARCH_URL at a SearXNG instance if it gets blocked.
const SEARCH_URL = import.meta.env.VITE_SEARCH_URL || 'https://html.duckduckgo.com/html/?q=';
const MAX_BYTES = 3_000_000;

async function fetchHtml(url) {
  // credentials: 'omit' — the agent never reads pages with the user's cookies/logins in the background.
  const res = await fetch(url, { credentials: 'omit', redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get('content-type') || '';
  if (!/html|text\/plain|xml/.test(type)) throw new Error(`not a web page (${type.split(';')[0] || 'unknown type'})`);
  const body = await res.text();
  if (body.length > MAX_BYTES) throw new Error('page too large');
  return { html: body, finalUrl: res.url || url, plain: type.includes('text/plain') };
}

export async function webSearch(query) {
  const { html } = await fetchHtml(SEARCH_URL + encodeURIComponent(query));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const results = [];
  for (const a of doc.querySelectorAll('a.result__a, .result a[href]')) {
    let url = a.getAttribute('href') || '';
    try {
      const u = new URL(url, 'https://duckduckgo.com');
      url = u.searchParams.get('uddg') || u.href; // DDG wraps result links in a redirect
    } catch { continue; }
    url = httpUrl(url);
    if (!url || /duckduckgo\.com/.test(url) || results.some((r) => r.url === url)) continue;
    const box = a.closest('.result') || a.parentElement;
    results.push({
      title: a.textContent.replace(/\s+/g, ' ').trim().slice(0, 120),
      url,
      snippet: (box?.querySelector('.result__snippet')?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 220),
    });
    if (results.length >= 6) break;
  }
  if (!results.length) throw new Error('no results (the search engine may be rate-limiting automated searches)');
  return results;
}

export async function readUrl(url) {
  const { html, finalUrl, plain } = await fetchHtml(url);
  if (plain) return { url: finalUrl, title: finalUrl, text: html.replace(/\s+/g, ' ').trim() };
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const title = (doc.title || finalUrl).replace(/\s+/g, ' ').trim().slice(0, 120);
  const text = readableText(doc);
  if (text.length < 200) throw new Error('almost no text without JavaScript — use open(url) instead');
  return { url: finalUrl, title, text: text.slice(0, 60000) };
}
