import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDecision } from '../src/decision.js';

const ids = ['b1', 'b2'];

test('valid decision passes through', () => {
  const d = normalizeDecision('{"shouldIntervene":true,"mood":"alert","shortNote":" Hi ","targetSelectorHint":"b2"}', ids, 'b1');
  assert.deepEqual(d, { shouldIntervene: true, mood: 'alert', shortNote: 'Hi', targetSelectorHint: 'b2' });
});

test('fenced JSON, bad mood, unknown id and empty note are coerced', () => {
  const d = normalizeDecision('```json\n{"shouldIntervene":true,"mood":"angry","shortNote":"","targetSelectorHint":"#x"}\n```', ids, 'b1');
  assert.deepEqual(d, { shouldIntervene: false, mood: 'curious', shortNote: '', targetSelectorHint: 'b1' });
});

test('garbage never throws', () => {
  assert.equal(normalizeDecision('not json', ids, 'b1').shouldIntervene, false);
  assert.equal(normalizeDecision('null', ids, 'b1').shouldIntervene, false);
});
