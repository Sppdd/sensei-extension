// Pure helpers shared by ai.js and the self-check test (no Firebase imports here).
export const MOODS = ['curious', 'alert', 'encouraging'];

export const DECISION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    shouldIntervene: { type: 'boolean' },
    mood: { type: 'string', enum: MOODS },
    shortNote: { type: 'string' },
    targetSelectorHint: { type: 'string' },
  },
  required: ['shouldIntervene', 'mood', 'shortNote', 'targetSelectorHint'],
};

// Model output is untrusted: coerce it into a safe decision before it touches the page.
export function normalizeDecision(text, blockIds, focusId) {
  let raw;
  try {
    raw = JSON.parse(String(text).replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch {
    return { shouldIntervene: false, mood: 'curious', shortNote: '', targetSelectorHint: focusId, error: 'unparseable' };
  }
  const shortNote = typeof raw?.shortNote === 'string' ? raw.shortNote.trim().slice(0, 220) : '';
  return {
    shouldIntervene: raw?.shouldIntervene === true && shortNote.length > 0,
    mood: MOODS.includes(raw?.mood) ? raw.mood : 'curious',
    shortNote,
    targetSelectorHint: blockIds.includes(raw?.targetSelectorHint) ? raw.targetSelectorHint : focusId,
  };
}
