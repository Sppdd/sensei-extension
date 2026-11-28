// Functions injected into the agent's work tab via chrome.scripting.executeScript.
// Each must be fully self-contained: it is serialized with toString(), so it can't use imports or outer variables.

export function observe() {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 4 && r.height > 4 && s.visibility !== 'hidden' && s.display !== 'none' && r.bottom > -200 && r.top < innerHeight + 600;
  };
  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[onclick]';
  const els = [...document.querySelectorAll(sel)].filter(visible).slice(0, 50);
  window.__senseiEls = els; // isolated-world global: survives between calls on the same page

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const label = (el) => clean(el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || el.title || el.name || el.alt).slice(0, 60);
  const DANGER = /\b(buy|purchase|pay|checkout|place order|order now|delete|remove|send|submit|post|publish|confirm|sign ?in|log ?in|sign ?up|register|transfer|donate|subscribe|unsubscribe|book|reserve|apply|upgrade)\b/i;

  const lines = [];
  const meta = [];
  els.forEach((el, i) => {
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? (el.type || 'text') : '';
    const lbl = label(el);
    const form = el.form;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    let href = '';
    if (tag === 'a') {
      try { href = ` -> ${new URL(el.href, location.href).pathname.slice(0, 40)}`; } catch { /* odd href */ }
    }
    lines.push(`[${i}] ${tag}${type ? `:${type}` : ''} "${lbl}"${href}`);
    meta.push({
      label: lbl,
      password: type === 'password',
      payment: ac.startsWith('cc-') || /card.?number|cvc|cvv|iban/i.test(`${el.name} ${el.id} ${lbl}`),
      danger: DANGER.test(lbl) || (tag === 'button' || type === 'submit') && !!form && /post/i.test(form.method || ''),
      postForm: !!form && /post/i.test(form.method || ''),
    });
  });

  // Text around the current scroll position, so "what's on screen" tracks scrolling.
  const body = clean(document.body?.innerText);
  const max = Math.max(1, document.documentElement.scrollHeight - innerHeight);
  const start = Math.max(0, Math.floor((scrollY / max) * Math.max(0, body.length - 1800)));
  const outline = [...document.querySelectorAll('h1,h2,h3')].filter(visible).slice(0, 6).map((h) => clean(h.innerText).slice(0, 70));
  const screens = Math.max(1, Math.ceil(document.documentElement.scrollHeight / innerHeight));
  return {
    url: location.href, title: document.title, text: body.slice(start, start + 1800), head: body.slice(0, 400), outline,
    screen: `${Math.min(screens, Math.floor(scrollY / innerHeight) + 1)}/${screens}`, vh: innerHeight,
    lines, meta, atBottom: scrollY >= max - 4,
  };
}

export function act(a) {
  const el = a.index != null ? window.__senseiEls?.[a.index] : null;
  if ((a.kind === 'click' || a.kind === 'type') && !el) return { ok: false, error: 'element is gone — page changed, look again' };
  if (el) {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const old = el.style.outline;
    el.style.outline = '3px solid #6c8cff'; // show the user what Sensei is touching
    setTimeout(() => { el.style.outline = old; }, 700);
  }
  if (a.kind === 'click') {
    if (el.tagName === 'A') el.target = '_self'; // keep the agent in its one work tab
    el.click();
    return { ok: true };
  }
  if (a.kind === 'type') {
    if (el.type === 'password') return { ok: false, error: 'refusing to type into a password field' };
    el.focus();
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (!setter || el.isContentEditable) return { ok: false, error: 'not a text field' };
    setter.call(el, a.text); // native setter so React/Vue-style listeners see the change
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    if (a.submit) {
      if (el.form?.requestSubmit) el.form.requestSubmit();
      else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    }
    return { ok: true };
  }
  if (a.kind === 'scroll') {
    scrollBy({ top: (a.text === 'up' ? -1 : 1) * innerHeight * 0.8, behavior: 'instant' });
    return { ok: true };
  }
  return { ok: false, error: `unknown action ${a.kind}` };
}

// Gets an element ready for a real click/keystroke: scrolls it in, makes sure nothing covers it, focuses text fields.
export function prepare(index, forType) {
  const el = window.__senseiEls?.[index];
  if (!el || !el.isConnected) return { ok: false, error: 'element is gone — the page changed, look again' };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  const x = Math.round(r.left + r.width / 2);
  const y = Math.round(r.top + r.height / 2);
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return { ok: false, error: 'element is off-screen' };
  const top = document.elementFromPoint(x, y);
  if (top && top !== el && !el.contains(top) && !top.contains(el)) {
    const what = (top.getAttribute('aria-label') || top.innerText || top.tagName).replace(/\s+/g, ' ').trim().slice(0, 50);
    return { ok: false, error: `covered by "${what}" (a popup or banner? deal with that first)` };
  }
  if (el.tagName === 'A') el.target = '_self'; // keep the agent in its one work tab
  if (forType) {
    if (el.type === 'password') return { ok: false, error: 'refusing to type into a password field' };
    if (!/^(INPUT|TEXTAREA)$/.test(el.tagName) && !el.isContentEditable) return { ok: false, error: 'not a text field' };
    el.focus();
    el.select?.();
  }
  const old = el.style.outline;
  el.style.outline = '3px solid #6c8cff'; // show the user what Sensei is touching
  setTimeout(() => { el.style.outline = old; }, 700);
  return { ok: true, x, y };
}
