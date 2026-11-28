// Agent window: plan (cloud-first) → for each subgoal: act with a tool (Nano) → verify (Nano) → next.
// Tools do the heavy lifting (search/read/extract in the background; click/type/fill on a separate work tab).
// Memory: working facts + compressed step history per run, and per-site tips across runs.
//
// Getting unstuck, per subgoal: change-approach hint → one cloud executor step → re-plan the rest → ask you.
// Human-check / blocked pages are handed to you, never worked around. Risky clicks and submits need your OK.
import { agentPlan, agentStep, agentVerify, agentExtract, agentModels, canEscalate } from './ai.js';
import { fingerprint, looksBlocked } from './decision.js';
import { resolveTarget, addFacts, deriveTips, domainOf } from './agent-core.js';
import { webSearch, readUrl } from './agent-tools.js';
import { tipsFor, rememberTips, allTips, forget } from './agent-memory.js';
import { observe, act, prepare } from './agent-page.js';
import * as cdp from './cdp.js';

const MAX_STEPS = 30; // per run before pausing
const MAX_GOAL_STEPS = 8;
const MAX_REPLANS = 2;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BLANK = { url: 'about:blank', title: '', text: '', head: '', outline: [], screen: '1/1', vh: 800, lines: [], meta: [], atBottom: false };

let work = null; // { windowId, tabId }
let s = null; // the run
let stopped = false;
let running = false;
let askResolve = null;

chrome.windows.onRemoved.addListener((id) => { if (id === work?.windowId) work = null; });

// ---------- rendering ----------
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text; // page- and model-derived text is never parsed as HTML
  return e;
};
const status = (t) => { $('status').textContent = t; };
const SRC = { on_device: 'On-device', in_cloud: 'Cloud' };
const ICON = { search: '⌕', read: '☰', open: '↗', extract: '✦', click: '◉', type: '⌨', fill: '▤', scroll: '↕', back: '↩', done: '✓', ask: '?', plan: '◇', verify: '✓', user: '☺' };

function track(source, role) {
  s.stats.calls++;
  if (source === 'on_device') s.stats.device++;
  const chip = $(`m-${role}`);
  if (chip) chip.dataset.src = source;
  chip?.querySelector('b') && (chip.querySelector('b').textContent = SRC[source] || source);
  chrome.storage.local.set({ lastSource: source, lastAt: Date.now() });
}

function renderStats() {
  $('st-steps').textContent = s?.history.length ?? 0;
  $('st-tools').textContent = s?.stats.tools ?? 0;
  $('st-device').textContent = s?.stats.calls ? `${Math.round((100 * s.stats.device) / s.stats.calls)}%` : '—';
  $('st-facts').textContent = s?.facts.length ?? 0;
}

function renderPlan() {
  const ol = $('plan');
  ol.replaceChildren();
  for (const g of s?.plan ?? []) {
    const li = el('li', `goal ${g.status}`);
    li.append(el('span', 'dot'), el('div', 'goal-text', g.goal));
    li.lastChild.append(el('small', '', `Done when: ${g.doneWhen}`));
    ol.append(li);
  }
  $('plan-empty').hidden = !!s?.plan?.length;
}

function renderFacts() {
  const ul = $('facts');
  ul.replaceChildren();
  for (const f of s?.facts ?? []) {
    const li = el('li', '', f.text);
    if (f.source && /^https?:/.test(f.source)) {
      const a = el('a', '', domainOf(f.source));
      a.href = f.source;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      li.append(' ', a);
    } else if (f.source) li.append(el('small', '', ` ${f.source}`));
    ul.append(li);
  }
}

function addEvent(kind, title, { detail = '', source = '', cls = '' } = {}) {
  const li = el('li', `ev ${kind} ${cls}`);
  li.append(el('span', 'ico', ICON[kind] || '•'));
  const body = el('div', 'ev-body');
  const head = el('div', 'ev-head');
  head.append(el('span', 'ev-title', title));
  if (source) head.append(el('span', `src ${source}`, SRC[source] || source));
  body.append(head);
  if (detail) body.append(el('div', 'ev-detail', detail));
  li.append(body);
  $('timeline').append(li);
  $('timeline-empty').hidden = true;
  li.scrollIntoView({ block: 'nearest' });
  return body;
}

async function renderMemory() {
  const ul = $('memory');
  ul.replaceChildren();
  const mem = await allTips();
  const sites = Object.entries(mem).sort((a, b) => b[1].at - a[1].at);
  $('memory-empty').hidden = sites.length > 0;
  for (const [domain, { tips }] of sites) {
    const li = el('li', 'site');
    const head = el('div', 'site-head');
    head.append(el('b', '', domain));
    const btn = el('button', 'link', 'Forget');
    btn.addEventListener('click', async () => { await forget(domain); renderMemory(); });
    head.append(btn);
    li.append(head);
    const tl = el('ul', 'tips');
    for (const t of tips) tl.append(el('li', '', t));
    li.append(tl);
    ul.append(li);
  }
}

function setMode(mode) {
  $('start').textContent = mode === 'paused' ? '↻ Continue' : '✦ Run agent';
  $('start').disabled = mode === 'running';
  $('stop').hidden = mode !== 'running';
  $('task').placeholder = mode === 'paused' ? 'Reply or give guidance (optional), then Continue' : 'What should Sensei do? e.g. Compare the populations of Lisbon and Porto';
  document.body.dataset.mode = mode;
  if (mode === 'paused') { $('task').value = ''; $('task').focus(); }
}

// ---------- work window (opened only when a tool needs the visible page) ----------
async function ensureWork() {
  if (work) return;
  status('Opening work window…');
  const win = await chrome.windows.create({ url: params.get('from') || 'about:blank', type: 'normal', width: 1100, height: 800, focused: false });
  work = { windowId: win.id, tabId: win.tabs[0].id };
  $('focus').hidden = false;
  await waitLoaded();
  await tryAttach();
}

async function waitLoaded() {
  for (let i = 0; i < 60; i++) {
    const tab = await chrome.tabs.get(work.tabId).catch(() => null);
    if (!tab) { work = null; throw new Error('the work window was closed'); }
    if (tab.status === 'complete') break;
    await sleep(250);
  }
  await sleep(300);
}

const inject = async (func, args = []) => (await chrome.scripting.executeScript({ target: { tabId: work.tabId }, func, args }))[0].result;

async function look() {
  if (!work) return BLANK;
  try { return await inject(observe); } catch { return BLANK; } // about:blank, chrome:// and error pages can't be scripted
}

async function settle() {
  await sleep(350);
  await waitLoaded();
  for (const t of await chrome.tabs.query({ windowId: work.windowId })) { // pull popups back into the one work tab
    if (t.id === work.tabId) continue;
    const url = t.pendingUrl || t.url || '';
    if (/^https?:/.test(url)) await chrome.tabs.update(work.tabId, { url });
    chrome.tabs.remove(t.id);
    await waitLoaded();
  }
  let last = -1;
  for (let i = 0; i < 6; i++) { // wait until client-side rendering stops changing the text
    const len = await inject(() => (document.body ? document.body.innerText.length : 0)).catch(() => -1);
    if (len === last) break;
    last = len;
    await sleep(400);
  }
}

async function tryAttach() {
  if (cdp.attached()) return;
  try {
    await cdp.attach(work.tabId, (reason) => addEvent('user', `Real input detached (${reason}); using basic page input`, { cls: 'warn' }));
  } catch (e) {
    addEvent('user', 'Real mouse/keyboard unavailable; using basic page input', { detail: e.message, cls: 'warn' });
  }
}

// ---------- safety (enforced in code, not by the prompt) ----------
function confirmWith(question) {
  chrome.windows.update(chrome.windows.WINDOW_ID_CURRENT, { focused: true });
  return new Promise((resolve) => {
    $('cq').textContent = question;
    $('confirm').hidden = false;
    $('approve').focus();
    askResolve = (ok) => { $('confirm').hidden = true; askResolve = null; resolve(ok); };
  });
}
$('approve').addEventListener('click', () => askResolve?.(true));
$('deny').addEventListener('click', () => askResolve?.(false));

function gateField(m, text, submit) {
  if (m.password) return { refuse: 'Sensei never types into password fields. Please sign in yourself in the work window.' };
  if (m.payment) return { refuse: 'Sensei never enters card or payment details.' };
  if (submit && m.postForm) return { confirm: `Submit the form after typing "${text}" into "${m.label}"?` };
  return null;
}

// ---------- tools ----------
async function pagePrimitive(kind, index, text, submit) {
  const prep = await inject(prepare, [index, kind === 'type']);
  if (!prep.ok) return prep;
  if (cdp.attached()) {
    try {
      await cdp.click(prep.x, prep.y);
      if (kind === 'type') {
        await cdp.insert(text);
        if (submit) await cdp.enter();
      }
      return { ok: true };
    } catch {
      await cdp.detach();
    }
  }
  return inject(act, [{ kind, index, text, submit }]);
}

// Runs one validated step. Returns { desc, outcome: 'ok'|'failed'|'no effect'|'blocked'|'denied', result?, url }.
async function execute(step) {
  const out = (desc, outcome, result = '', url = '') => ({ desc, outcome, result, url });
  s.stats.tools++;
  switch (step.tool) {
    case 'search': {
      const desc = `Search “${step.query}”`;
      try {
        const results = await webSearch(step.query);
        s.lastSearch = results;
        return out(desc, 'ok', results.map((r, i) => `${i + 1}. ${r.title} <${r.url}> ${r.snippet}`).join('\n'));
      } catch (e) {
        return out(desc, 'failed', `${e.message}. Try open() on a site's own search page instead.`);
      }
    }
    case 'read': {
      const desc = `Read ${domainOf(step.url)}`;
      try {
        const r = await readUrl(step.url);
        s.lastRead = { ...r, chars: r.text.length };
        return out(desc, 'ok', `${r.title}: ${r.text.slice(0, 700)}…`, r.url);
      } catch (e) {
        return out(desc, 'failed', e.message, step.url);
      }
    }
    case 'extract': {
      const desc = `Extract “${step.text}” from ${step.from === 'page' ? 'the open page' : 'the read page'}`;
      let text = '', label = '';
      if (step.from === 'page' && work) {
        text = await inject(() => document.body?.innerText || '').catch(() => '');
        label = (await chrome.tabs.get(work.tabId)).url;
      } else if (s.lastRead) {
        ({ text, url: label } = s.lastRead);
      }
      if (!text) return out(desc, 'failed', 'nothing to extract from yet — read(url) or open(url) first');
      const ex = await agentExtract(step.text, text, label);
      track(ex.source, 'verifier');
      if (!ex.found) return out(desc, 'no effect', 'answer not found in that text', label);
      s.facts = addFacts(s.facts, [ex.answer], label);
      return out(desc, 'ok', `${ex.answer}${ex.quote ? ` — “${ex.quote}”` : ''}`, label);
    }
    case 'open': {
      await ensureWork();
      await chrome.tabs.update(work.tabId, { url: step.url });
      await settle();
      return out(`Open ${domainOf(step.url)}`, 'ok', '', step.url);
    }
    case 'scroll':
    case 'back': {
      await ensureWork();
      const page = await look();
      if (step.tool === 'back') await chrome.tabs.goBack(work.tabId).catch(() => {});
      else if (cdp.attached()) await cdp.wheel((step.text === 'up' ? -1 : 1) * Math.round(page.vh * 0.8)).catch(() => {});
      else await inject(act, [{ kind: 'scroll', text: step.text }]);
      await settle();
      return effect(step.tool === 'back' ? 'Go back' : `Scroll ${step.text}`, page);
    }
    case 'click':
    case 'type':
    case 'fill': {
      await ensureWork();
      const page = await look();
      const labels = page.meta.map((m) => m.label);
      const fields = step.tool === 'fill' ? step.fields : [{ target: step.target, text: step.text }];
      const resolved = fields.map((f) => ({ ...f, index: resolveTarget(f.target, labels) }));
      const miss = resolved.find((f) => f.index < 0);
      const desc = step.tool === 'click' ? `Click “${step.target}”`
        : step.tool === 'type' ? `Type “${step.text}” into “${step.target}”${step.submit ? ' + Enter' : ''}`
        : `Fill ${fields.length} field(s)${step.submit ? ' + submit' : ''}`;
      if (miss) return out(desc, 'failed', `no element matches “${miss.target}” — use a label or #number from ELEMENTS`, page.url);

      if (step.tool === 'click') {
        const m = page.meta[resolved[0].index];
        if (m.danger && !(await confirmWith(`Click “${m.label}”? This may submit, send, buy or change something.`))) {
          return out(desc, 'denied', 'the user said no — choose a different approach or finish', page.url);
        }
        const r = await pagePrimitive('click', resolved[0].index);
        if (!r.ok) return out(desc, 'failed', r.error, page.url);
      } else {
        for (const [i, f] of resolved.entries()) {
          const last = i === resolved.length - 1;
          const g = gateField(page.meta[f.index], f.text, last && step.submit);
          if (g?.refuse) return out(desc, 'blocked', g.refuse, page.url);
          if (g?.confirm && !(await confirmWith(g.confirm))) return out(desc, 'denied', 'the user said no', page.url);
          const r = await pagePrimitive('type', f.index, f.text, last && step.submit);
          if (!r.ok) return out(desc, 'failed', r.error, page.url);
        }
      }
      await settle();
      return effect(desc, page);
    }
    default:
      return out(step.tool, 'failed', 'unsupported');
  }
}

async function effect(desc, before) {
  const after = await look();
  const changed = fingerprint(after) !== fingerprint(before);
  return { desc, outcome: changed ? 'ok' : 'no effect', result: changed ? `now on: ${after.title}` : '', url: before.url };
}

// ---------- the loop ----------
const STUCK_HINTS = [
  'You are not making progress. Do NOT repeat earlier steps: try another tool, another site, or read a search result.',
  'Still stuck. Take a completely different route to this subgoal.',
];

function newRun(task) {
  return {
    task, plan: [], cur: 0, facts: [], history: [], stats: { calls: 0, device: 0, tools: 0 },
    lastRead: null, lastSearch: null, noProgress: 0, invalid: 0, replans: 0, issue: '', paused: false, steps: 0, answer: '',
  };
}

function pause(message, hint) {
  s.paused = true;
  addEvent('ask', message, { detail: hint, cls: 'pause' });
  status('Paused — waiting for you.');
  return 'paused';
}

async function plan(failed = null) {
  status(failed ? 'Re-planning…' : 'Planning…');
  const domain = domainOf(params.get('from') || '');
  const { plan: p, source } = await agentPlan(s.task, { tips: await tipsFor(domain), failed, facts: s.facts });
  track(source, 'planner');
  const done = s.plan.filter((g) => g.status === 'done');
  s.plan = [...done, ...p].map((g, i) => ({ ...g, id: i }));
  s.cur = done.length;
  addEvent('plan', failed ? `New plan for the rest (${p.length} steps)` : `Plan: ${p.length} subgoal${p.length > 1 ? 's' : ''}`, {
    detail: p.map((g, i) => `${i + 1}. ${g.goal}`).join('\n'), source,
  });
  renderPlan();
}

async function finish(answer) {
  s.answer = answer || (s.facts.length ? s.facts.map((f) => f.text).join('\n') : 'I could not find an answer.');
  for (const g of s.plan) if (g.status !== 'done') g.status = 'skipped';
  renderPlan();
  $('answer').textContent = s.answer;
  $('result-card').hidden = false;
  renderFacts();
  addEvent('done', 'Finished', { detail: s.answer, cls: 'final' });
  await rememberTips(deriveTips(s.history));
  renderMemory();
  status('Done.');
  return 'done';
}

async function loop() {
  if (!s.plan.length) await plan();
  while (s.steps < MAX_STEPS) {
    if (stopped) return 'stopped';
    if (s.cur >= s.plan.length) {
      // Every subgoal verified done: give the executor two turns to write the answer, then answer from the facts.
      if ((s.finalTries = (s.finalTries || 0) + 1) > 2) return finish('');
      s.issue = 'All subgoals are done. Call done now with the final answer, using the FACTS FOUND.';
    }
    const goal = s.plan[Math.min(s.cur, s.plan.length - 1)];
    if (goal.status === 'pending') { goal.status = 'active'; renderPlan(); }

    const page = await look();
    if (looksBlocked(page)) {
      return pause('This site is showing a human check or “access blocked” page.', 'Sensei will not get around it. Deal with it in the work window, then press Continue.');
    }

    // The stuck ladder.
    let hint = '';
    let escalate = false;
    if (goal.steps >= MAX_GOAL_STEPS || s.noProgress >= 4 || s.invalid >= 3) {
      if (s.replans >= MAX_REPLANS) return pause(`I'm stuck on “${goal.goal}”.`, 'Tell me what to try, or press Continue to let me retry.');
      s.replans++;
      goal.status = 'failed';
      await plan({ goal: goal.goal, why: s.history.at(-1)?.result?.slice(0, 120) || 'no progress' });
      Object.assign(s, { noProgress: 0, invalid: 0, issue: '' });
      continue;
    }
    if (s.noProgress >= 2) hint = STUCK_HINTS[Math.min(s.noProgress - 2, 1)];
    if (s.noProgress >= 3 && canEscalate) escalate = true;

    status(escalate ? 'Thinking (cloud)…' : 'Thinking…');
    const { step, source } = await agentStep({
      task: s.task, goal, facts: s.facts, history: s.history, tips: await tipsFor(domainOf(page.url)),
      hint, issue: s.issue, page, lastRead: s.lastRead,
    }, { escalate });
    track(source, 'executor');
    if (stopped) return 'stopped';
    s.steps++;
    goal.steps++;

    if (step.tool === 'invalid') {
      s.invalid++;
      s.issue = `Your last reply was rejected (${step.error}). Reply with valid JSON for ONE tool.`;
      addEvent('ask', 'Model reply rejected — retrying', { detail: step.error, source, cls: 'warn' });
      continue;
    }
    s.invalid = 0;
    s.issue = '';
    if (step.tool === 'done') return finish(step.text);
    if (step.tool === 'ask') return pause(step.text, 'Type your answer, then press Continue.');

    status('Working…');
    const ev = addEvent(step.tool, '…', { detail: step.thought, source });
    const res = await execute(step);
    ev.querySelector('.ev-title').textContent = res.desc;
    ev.parentElement.classList.add(res.outcome === 'ok' ? 'ok' : 'bad');
    if (res.result) ev.append(el('div', 'ev-result', res.result.slice(0, 400)));
    const record = { ...res, tool: step.tool, goal: goal.goal, progress: 'none' };
    s.history.push(record);

    // Verify: did that move the subgoal forward? Facts come from here, not from the executor's say-so.
    if (['ok', 'no effect'].includes(res.outcome)) {
      status('Checking…');
      const { verdict, source: vs } = await agentVerify({ task: s.task, goal, step: res, facts: s.facts, page: await look() });
      track(vs, 'verifier');
      record.progress = verdict.progress;
      s.facts = addFacts(s.facts, verdict.newFacts, res.url || page.url);
      const tag = ev.querySelector('.ev-head');
      tag.append(el('span', `verdict ${verdict.subgoalDone ? 'yes' : verdict.progress}`,
        verdict.subgoalDone ? 'Subgoal done' : verdict.progress === 'advanced' ? 'Progress' : 'No progress'));
      if (verdict.subgoalDone) {
        goal.status = 'done';
        s.cur++;
        s.noProgress = 0;
      } else {
        s.noProgress = verdict.progress === 'advanced' ? 0 : s.noProgress + 1;
      }
    } else {
      s.noProgress++;
    }
    renderPlan();
    renderFacts();
    renderStats();
  }
  return pause(`Took ${MAX_STEPS} steps without finishing.`, 'Press Continue to keep going, or Stop.');
}

async function drive() {
  running = true;
  stopped = false;
  setMode('running');
  let end = 'error';
  try {
    end = await loop();
  } catch (e) {
    addEvent('ask', 'Stopped on an error', { detail: e.message, cls: 'warn' });
    status('Stopped on an error.');
  } finally {
    running = false;
    askResolve?.(false);
    renderStats();
    if (end === 'paused') setMode('paused');
    else {
      if (end === 'stopped') { addEvent('ask', 'Stopped by you', { cls: 'warn' }); status('Stopped.'); }
      s = end === 'done' ? s : null;
      await cdp.detach();
      setMode('idle');
    }
  }
}

function begin() {
  if (running) return;
  const text = $('task').value.trim();
  if (s?.paused) {
    if (text) {
      s.facts = addFacts(s.facts, [`User said: ${text}`], 'you');
      s.history.push({ desc: `User said: ${text}`, outcome: 'ok', tool: 'user', goal: '', progress: 'advanced' });
      addEvent('user', `You: ${text}`);
      $('task').value = '';
    }
    Object.assign(s, { paused: false, noProgress: 0, invalid: 0, issue: '', steps: 0 });
    const goal = s.plan[s.cur];
    if (goal) goal.steps = 0;
  } else {
    if (!text) return;
    s = newRun(text);
    $('timeline').replaceChildren();
    $('timeline-empty').hidden = false;
    $('result-card').hidden = true;
    renderPlan();
    renderFacts();
    addEvent('user', `Task: ${text}`);
  }
  renderStats();
  drive();
}

$('ask-form').addEventListener('submit', (e) => { e.preventDefault(); begin(); });
const grow = () => { const t = $('task'); t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 120)}px`; };
$('task').addEventListener('input', grow);
$('task').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); begin(); } });
$('stop').addEventListener('click', () => { stopped = true; askResolve?.(false); });
$('focus').addEventListener('click', () => work && chrome.windows.update(work.windowId, { focused: true }));
window.addEventListener('beforeunload', () => { cdp.detach(); });

for (const [role, label] of Object.entries(agentModels)) $(`m-${role}`).querySelector('b').textContent = label;
renderMemory();
if (params.get('task')) { $('task').value = params.get('task'); grow(); begin(); } else $('task').focus();
