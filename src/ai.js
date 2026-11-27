import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode } from 'firebase/ai';
import { app, cloudConfigured, appCheckStatus } from './firebase.js';
import { DECISION_JSON_SCHEMA, normalizeDecision } from './decision.js';
import { ON_DEVICE_OPTIONS } from './ai-options.js';


const ai = getAI(app, { backend: new GoogleAIBackend(), useLimitedUseAppCheckTokens: cloudConfigured });
const mode = cloudConfigured ? InferenceMode.PREFER_ON_DEVICE : InferenceMode.ONLY_ON_DEVICE;

const microModel = getGenerativeModel(ai, {
  mode,
  onDeviceParams: {
    createOptions: ON_DEVICE_OPTIONS,
    promptOptions: { responseConstraint: DECISION_JSON_SCHEMA },
  },
  inCloudParams: {
    model: import.meta.env.VITE_CLOUD_MODEL || 'gemini-3-flash-preview',
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: DECISION_JSON_SCHEMA, temperature: 0.4 },
  },
});

const TRIGGER_TEXT = {
  dwell: 'paused for a long time on one paragraph',
  reread: 'scrolled back over the same section several times',
  highlight: 'highlighted a passage',
  demo: 'explicitly asked for help (demo trigger)',
};

export async function microCheck({ trigger, focusId, blocks, selection, pageTitle }) {
  const ids = blocks.map((b) => b.id);
  const prompt = [
    'You are Sensei, a tiny reading coach that floats over web pages.',
    `The reader ${TRIGGER_TEXT[trigger] || 'seems stuck'} on the page "${pageTitle}".`,
    selection ? `They highlighted: "${selection}"` : '',
    'Nearby text blocks (id: text):',
    ...blocks.map((b) => `${b.id}: ${b.text}`),
    '',
    'Decide if a micro-explanation would help. If yes, write shortNote: ONE plain-language sentence (max 30 words)',
    'that clarifies the hardest idea (define a term, or restate it simply). Pick mood: "curious" (interesting idea),',
    '"alert" (easy to misread / common trap) or "encouraging" (hard but they are close).',
    `targetSelectorHint must be one of these ids: ${ids.join(', ')} (default ${focusId}).`,
    trigger === 'demo' ? 'The reader asked for help, so shouldIntervene must be true.' : 'Only intervene if the text is genuinely dense.',
    'Reply with JSON only.',
  ].filter(Boolean).join('\n');

  const result = await microModel.generateContent(prompt);
  const decision = normalizeDecision(result.response.text(), ids, focusId);
  if (trigger === 'demo' && decision.shortNote) decision.shouldIntervene = true; // the tester asked explicitly
  return { decision, source: result.response.inferenceSource || 'in_cloud' };
}

export async function status() {
  const hasApi = typeof self.LanguageModel !== 'undefined';
  let availability = 'unavailable';
  if (hasApi) {
    try { availability = await self.LanguageModel.availability(ON_DEVICE_OPTIONS); } catch (e) { availability = `error: ${e.message}`; }
  }
  return { hasApi, availability, mode, cloudConfigured, appCheck: appCheckStatus };
}

// ---------- conversational tutor (multi-turn, streaming) ----------
const chatModel = getGenerativeModel(ai, {
  mode,
  onDeviceParams: { createOptions: ON_DEVICE_OPTIONS },
  inCloudParams: {
    model: import.meta.env.VITE_CLOUD_MODEL || 'gemini-3-flash-preview',
    generationConfig: { temperature: 0.7, maxOutputTokens: 600 },
  },
});

const MAX_HISTORY = 16; // shortcut: drop old turns to stay inside Nano's context window; summarize instead if chats run long

// The on-device path ignores systemInstruction, so the persona + page context ride in the first user turn.
function seedHistory(context, note) {
  return [
    {
      role: 'user',
      parts: [{
        text: [
          'You are Sensei, a friendly, concise tutor that lives on the web page I am reading or watching.',
          'Ground your answers in the PAGE CONTEXT below. If it does not cover my question, say so briefly and answer from general knowledge.',
          'Keep replies under 80 words unless I ask for more. Use plain text, no markdown headings.',
          'Now and then, ask me a short question to check I understood.',
          'Messages may start with [Now: ...] describing where I am on the page or in the video.',
          '',
          'PAGE CONTEXT:',
          context,
        ].join('\n'),
      }],
    },
    { role: 'model', parts: [{ text: note || 'Got it. Ask me anything about this page.' }] },
  ];
}

export function startTutorChat(context, note) {
  return { context, note, chat: chatModel.startChat({ history: seedHistory(context, note) }) };
}

export async function streamReply(session, text, onChunk) {
  const history = await session.chat.getHistory();
  if (history.length > MAX_HISTORY) {
    let recent = history.slice(-6);
    while (recent.length && recent[0].role !== 'user') recent = recent.slice(1);
    session.chat = chatModel.startChat({ history: [...seedHistory(session.context, session.note), ...recent] });
  }
  const { stream, response } = await session.chat.sendMessageStream(text);
  for await (const chunk of stream) {
    const t = chunk.text();
    if (t) onChunk(t);
  }
  return (await response).inferenceSource || 'in_cloud';
}
