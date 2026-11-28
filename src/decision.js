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

// Cheap identity of "what the page looks like", to tell whether an action did anything.
export function fingerprint(page) {
  const s = `${page.url}|${page.title}|${page.lines.length}|${page.text.slice(0, 300)}`;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h;
}

// Title + the first words of a page are where challenge / "access denied" pages announce themselves.
const BLOCK_RE = /captcha|unusual traffic|verify (that )?you are (a )?human|are you a (ro)?bot|access denied|403 forbidden|too many requests|just a moment|checking your browser|attention required|request blocked/i;
export function looksBlocked(page) {
  return BLOCK_RE.test(`${page.title} ${page.head || ''}`.slice(0, 600));
}
