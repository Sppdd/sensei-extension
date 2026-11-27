// What the reader is looking at right now: nearby paragraphs, selection, and the playing video's captions.
const CAPTION_SEL = '.ytp-caption-segment, .vjs-text-track-cue, .shaka-text-container span, .plyr__caption';
const captions = []; // { t: seconds, text }
let lastCaption = '';
let sampler = 0;

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function activeVideo() {
  let best = null;
  for (const v of document.querySelectorAll('video')) {
    const r = v.getBoundingClientRect();
    const area = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) * r.width;
    if (v.duration > 0 && area > 0 && (!best || area > best.area)) best = { v, area };
  }
  return best?.v ?? null;
}

function sampleCaptions(video) {
  let text = clean([...document.querySelectorAll(CAPTION_SEL)].map((e) => e.textContent).join(' '));
  if (!text) {
    for (const tr of video.textTracks) if (tr.mode !== 'disabled' && tr.activeCues) text += ' ' + [...tr.activeCues].map((c) => c.text).join(' ');
    text = clean(text);
  }
  if (!text || text === lastCaption || lastCaption.endsWith(text)) return;
  // Rolling captions (YouTube) repeat the previous line; keep only the newest version of it.
  if (text.startsWith(lastCaption) && captions.length) captions[captions.length - 1].text = text;
  else captions.push({ t: video.currentTime, text });
  lastCaption = text;
  if (captions.length > 600) captions.shift();
}

// Media events don't bubble, so listen in the capture phase.
document.addEventListener('play', (e) => {
  if (e.target.localName !== 'video') return;
  clearInterval(sampler);
  sampler = setInterval(() => sampleCaptions(e.target), 1000);
}, true);
document.addEventListener('pause', () => clearInterval(sampler), true);

export function onVideoPause(cb) {
  document.addEventListener('pause', (e) => {
    const v = e.target;
    if (v.localName === 'video' && !v.ended && !v.seeking && v.currentTime > 30) cb(v);
  }, true);
}

function videoContext(v, captionChars) {
  const at = v.currentTime;
  const recent = clean(captions.filter((c) => c.t >= at - 150 && c.t <= at + 5).map((c) => c.text).join(' ')).slice(-captionChars);
  const desc = clean(document.querySelector('#description-inline-expander, #description')?.innerText).slice(0, 500);
  return [
    `VIDEO at ${clock(at)} of ${clock(v.duration)}.`,
    desc && `Video description: ${desc}`,
    recent ? `Recent captions: ${recent}` : 'No captions captured (turning on CC helps).',
  ].filter(Boolean).join('\n');
}

function readingContext(blocks, focus, chars) {
  if (!focus) return '';
  const i = Math.max(0, blocks.indexOf(focus));
  let out = '';
  for (const el of blocks.slice(Math.max(0, i - 2), i + 4)) {
    const t = clean(el.innerText);
    if (out.length + t.length > chars) break;
    out += (el === focus ? '>>> ' : '') + t + '\n';
  }
  return out ? `READING NOW (>>> marks the paragraph in focus):\n${out}` : '';
}

export function buildContext({ blocks, focus, selection }) {
  const v = activeVideo();
  const meta = clean(document.querySelector('meta[name="description"]')?.content).slice(0, 300);
  return [
    `Title: ${document.title.slice(0, 150)} (${location.hostname})`,
    meta && `Summary: ${meta}`,
    v && videoContext(v, 1800),
    readingContext(blocks, focus, v ? 1500 : 3200),
    selection && `Highlighted by reader: "${clean(selection).slice(0, 400)}"`,
  ].filter(Boolean).join('\n\n');
}

// Short per-message position update so answers follow the reader without re-sending the whole page.
export function nowSnippet(focus) {
  const v = activeVideo();
  if (v) {
    const recent = clean(captions.filter((c) => c.t >= v.currentTime - 40 && c.t <= v.currentTime + 2).map((c) => c.text).join(' ')).slice(-400);
    return `[Now: video at ${clock(v.currentTime)}${recent ? `, just said: "${recent}"` : ''}]`;
  }
  return focus ? `[Now: reading "${clean(focus.innerText).slice(0, 300)}"]` : '';
}
