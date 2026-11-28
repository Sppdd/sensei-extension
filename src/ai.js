import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode } from 'firebase/ai';
import { app, cloudConfigured, appCheckStatus } from './firebase.js';
import { DECISION_JSON_SCHEMA, normalizeDecision } from './decision.js';
import {
  PLAN_SCHEMA, STEP_SCHEMA, VERDICT_SCHEMA, EXTRACT_SCHEMA, normalizePlan, normalizeStep, normalizeVerdict, normalizeExtract,
  plannerPrompt, executorPrompt, verifierPrompt, extractPrompt, chunkText,
} from './agent-core.js';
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


// ---------- agent: planner (cloud-first) / executor (Nano) / verifier (Nano) / extractor (Nano) ----------
const CLOUD_MODEL = import.meta.env.VITE_CLOUD_MODEL || 'gemini-3-flash-preview';
const jsonModel = (schema, m, temperature = 0.2) => getGenerativeModel(ai, {
  mode: m,
  onDeviceParams: { createOptions: ON_DEVICE_OPTIONS, promptOptions: { responseConstraint: schema } },
  inCloudParams: { model: CLOUD_MODEL, generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema, temperature } },
});

// Planning is rare and benefits most from a bigger model, so it prefers the cloud when a Firebase project is set up.
const plannerModel = jsonModel(PLAN_SCHEMA, cloudConfigured ? InferenceMode.PREFER_IN_CLOUD : InferenceMode.ONLY_ON_DEVICE);
const executorModel = jsonModel(STEP_SCHEMA, mode);
const executorCloud = cloudConfigured ? jsonModel(STEP_SCHEMA, InferenceMode.ONLY_IN_CLOUD) : null;
const verifierModel = jsonModel(VERDICT_SCHEMA, mode, 0);
const extractModel = jsonModel(EXTRACT_SCHEMA, mode, 0);
export const canEscalate = Boolean(executorCloud);
export const agentModels = {
  planner: cloudConfigured ? 'Cloud (Nano fallback)' : 'Nano',
  executor: cloudConfigured ? 'Nano (cloud fallback)' : 'Nano',
  verifier: 'Nano',
};

async function run(model, prompt) {
  const r = await model.generateContent(prompt);
  return { text: r.response.text(), source: r.response.inferenceSource || 'in_cloud' };
}

export async function agentPlan(task, opts) {
  const { text, source } = await run(plannerModel, plannerPrompt(task, opts));
  return { plan: normalizePlan(text, task), source };
}

export async function agentStep(state, { escalate = false } = {}) {
  const { text, source } = await run(escalate && executorCloud ? executorCloud : executorModel, executorPrompt(state));
  return { step: normalizeStep(text), source };
}

export async function agentVerify(input) {
  const { text, source } = await run(verifierModel, verifierPrompt(input));
  return { verdict: normalizeVerdict(text), source };
}

// Ask each chunk in turn until one contains the answer.
export async function agentExtract(question, fullText, sourceLabel) {
  let source = 'on_device';
  for (const chunk of chunkText(fullText)) {
    const r = await run(extractModel, extractPrompt(question, chunk, sourceLabel));
    source = r.source;
    const ex = normalizeExtract(r.text);
    if (ex.found) return { ...ex, source };
  }
  return { found: false, answer: '', quote: '', source };
}
