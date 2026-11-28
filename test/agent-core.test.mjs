import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePlan, normalizeStep, resolveTarget, compressHistory, executorPrompt, PROMPT_BUDGET,
  normalizeVerdict, normalizeExtract, chunkText, addFacts, deriveTips, mergeTips, httpUrl,
} from '../src/agent-core.js';

const J = (o) => JSON.stringify(o);

test('plan: keeps up to 6 subgoals, falls back to the task when botched', () => {
  const p = normalizePlan(J({ subgoals: [{ goal: 'a', doneWhen: 'x' }, { goal: '', doneWhen: 'y' }, { goal: 'b' }] }), 'T');
  assert.deepEqual(p.map((g) => g.goal), ['a', 'b']);
  assert.equal(p[1].doneWhen, 'This step is clearly finished');
  assert.equal(p[0].status, 'pending');
  assert.equal(normalizePlan('garbage', 'Find X')[0].goal, 'Find X');
  assert.equal(normalizePlan(J({ subgoals: Array(9).fill({ goal: 'g', doneWhen: 'd' }) }), 'T').length, 6);
});

test('step: each tool validates its fields', () => {
  assert.equal(normalizeStep(J({ thought: '', tool: 'search', query: 'lisbon population' })).query, 'lisbon population');
  assert.equal(normalizeStep(J({ thought: '', tool: 'search' })).tool, 'invalid');
  assert.equal(normalizeStep(J({ thought: '', tool: 'read', url: 'https://a.com/x' })).url, 'https://a.com/x');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'chrome://settings', 'a.com'])
    assert.equal(normalizeStep(J({ thought: '', tool: 'open', url: bad })).tool, 'invalid');
  assert.equal(normalizeStep(J({ thought: '', tool: 'extract', text: 'who?' })).from, 'read');
  assert.equal(normalizeStep(J({ thought: '', tool: 'extract', text: 'who?', from: 'page' })).from, 'page');
  assert.equal(normalizeStep(J({ thought: '', tool: 'type', target: 'Search' })).tool, 'invalid');
  assert.equal(normalizeStep(J({ thought: '', tool: 'type', target: 'Search', text: 'hi', submit: true })).submit, true);
  const fill = normalizeStep(J({ thought: '', tool: 'fill', fields: [{ target: 'Name', text: 'Ana' }, { target: '', text: 'x' }] }));
  assert.equal(fill.fields.length, 1);
  assert.equal(normalizeStep(J({ thought: '', tool: 'fill', fields: [] })).tool, 'invalid');
  assert.equal(normalizeStep(J({ thought: '', tool: 'done' })).tool, 'invalid');
  assert.equal(normalizeStep(J({ thought: '', tool: 'scroll', text: 'UP' })).text, 'up');
  assert.equal(normalizeStep(J({ thought: '', tool: 'rm -rf' })).tool, 'invalid');
  assert.equal(normalizeStep('not json').tool, 'invalid');
  assert.equal(httpUrl(' https://x.org/a?b=1 '), 'https://x.org/a?b=1');
});

test('resolveTarget: number, exact, prefix, contains, word overlap', () => {
  const labels = ['Sign in', 'Search the web…', 'AI Search', 'Next page'];
  assert.equal(resolveTarget('#3', labels), 3);
  assert.equal(resolveTarget('2', labels), 2);
  assert.equal(resolveTarget('#9', labels), -1);
  assert.equal(resolveTarget('ai search', labels), 2);
  assert.equal(resolveTarget('Search the', labels), 1);
  assert.equal(resolveTarget('next', labels), 3);
  assert.equal(resolveTarget('the web search box', labels), 1);
  assert.equal(resolveTarget('checkout', labels), -1);
});

test('history compresses old steps, keeps the last 5 verbatim', () => {
  const steps = Array.from({ length: 9 }, (_, i) => ({ desc: `step ${i}`, outcome: 'ok', result: `r${i}` }));
  const { summary, recent } = compressHistory(steps);
  assert.equal(summary.length, 4);
  assert.equal(recent.length, 5);
  assert.match(recent.at(-1), /step 8 → ok: r8/);
  assert.doesNotMatch(summary[0], /r0/);
});

test('executor prompt stays inside the Nano budget even for huge pages', () => {
  const page = { url: 'https://a.com', title: 'A', screen: '1/9', lines: Array.from({ length: 50 }, (_, i) => `[${i}] a "${'x'.repeat(60)}"`), text: 'y'.repeat(20000) };
  const p = executorPrompt({ task: 'T', goal: { goal: 'g', doneWhen: 'd' }, facts: [{ text: 'f' }], history: [], tips: ['t'], hint: '', issue: '', page, lastRead: null });
  assert.ok(p.length <= PROMPT_BUDGET, `prompt was ${p.length} chars`);
  assert.match(p, /ELEMENTS:\n\[0\]/);
  assert.match(p, /TEXT: y+/);
  assert.match(p, /TIPS FOR THIS SITE/);
});

test('verdict and extract are coerced safely', () => {
  assert.deepEqual(normalizeVerdict('nope'), { subgoalDone: false, progress: 'none', newFacts: [], reason: '' });
  const v = normalizeVerdict(J({ subgoalDone: true, progress: 'advanced', newFacts: ['Pop 545k', '', 3], reason: 'r' }));
  assert.equal(v.subgoalDone, true);
  assert.deepEqual(v.newFacts, ['Pop 545k']);
  assert.equal(normalizeExtract(J({ found: true, answer: '', quote: '' })).found, false);
  assert.equal(normalizeExtract(J({ found: true, answer: '42', quote: 'q' })).answer, '42');
});

test('chunkText overlaps and caps', () => {
  const c = chunkText('a'.repeat(7000), 3000, 200);
  assert.equal(c.length, 3);
  assert.equal(c[0].length, 3000);
  assert.equal(chunkText('').length, 1);
});

test('facts dedupe; tips come only from verified page actions', () => {
  const f = addFacts([{ text: 'A', source: 'x' }], ['a', 'B', ' B '], 'y');
  assert.deepEqual(f.map((x) => x.text), ['A', 'B']);
  const tips = deriveTips([
    { tool: 'type', desc: 'Type “x” into “Search”', outcome: 'ok', progress: 'advanced', url: 'https://www.shop.com/a', goal: 'find' },
    { tool: 'click', desc: 'Click “Go”', outcome: 'no effect', progress: 'none', url: 'https://shop.com/b', goal: 'find' },
    { tool: 'click', desc: 'Click “Ok”', outcome: 'ok', progress: 'none', url: 'https://shop.com/b', goal: 'find' },
    { tool: 'search', desc: 'Search', outcome: 'ok', progress: 'advanced', url: '', goal: 'find' },
  ]);
  assert.deepEqual(Object.keys(tips), ['shop.com']);
  assert.equal(tips['shop.com'].length, 2);
  assert.match(tips['shop.com'][0], /worked/);
  assert.match(tips['shop.com'][1], /did not work/);
  assert.deepEqual(mergeTips(['old', 'x'], ['x', 'new'], 3), ['x', 'new', 'old']);
});
