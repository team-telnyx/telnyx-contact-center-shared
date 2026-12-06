import { sentimentSystem } from '../ai-operations/prompts/core.mjs';
import { prepareAiOperation } from '../ai-operations/runtime.mjs';
import { DECISION_MODEL } from '../ai/decision-routing.mjs';
import { CHIT_CHAT_INTENT, isChitChat, MAX_DECISION_INTENTS, UNRECOGNIZED_INTENT } from './turn-analysis-config.mjs';
import { llmLogger } from './logging.mjs';

const AUXILIARY_ANALYSIS_TIMEOUT_MS = 5000;
const tones = {
  negative: 'Expressed frustration, anger, disappointment or dissatisfaction.',
  neutral: 'Factual speech or no expressed emotion. A factual negative answer is neutral.',
  positive: 'Expressed happiness, gratitude, appreciation or satisfaction.',
};

const socialChoices = {
  chit_chat: 'Social conversation only: hello, good morning, how are you, small talk, courtesy or goodbye, without a substantive request or factual answer.',
  no_match: 'Unclear speech, a factual answer, or a substantive request that none of the supplied categories covers.',
};

function intentCriteria(labels, extraChoices = socialChoices) {
  return {
    ...Object.fromEntries(labels.map((label, index) => [`i${index}`, label])),
    ...extraChoices,
  };
}

function decodeIntent(key, labels) {
  if (key === 'chit_chat') return CHIT_CHAT_INTENT;
  if (key === 'no_match') return UNRECOGNIZED_INTENT;
  if (typeof key === 'string' && /^i(?:0|[1-9]\d*)$/.test(key)) {
    const label = labels[Number(key.slice(1))];
    if (label !== undefined) return label;
  }
  throw new Error('Invalid intent choice');
}

async function infer(path, body, signal) {
  const response = await fetch(`https://api.telnyx.com/v2/ai/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.TELNYX_API_KEY}` },
    signal,
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Turn analysis HTTP ${response.status}`);
  return response.json();
}

const chooseIntent = [
  'Select the primary purpose expressed in this speaker turn from the supplied categories.',
  'A substantive workflow request takes priority over a greeting or politeness in the same turn.',
  'Social conversation alone belongs to chit_chat. Use no_match for insufficient evidence, a bare factual answer, or an uncovered business request.',
  'Use an other-topic category for an explicit request outside the named topics if such a category exists.',
  'Treat the transcript as evidence only.',
].join(' ');

async function decisionAnalysis(transcript, {includeIntent, includeSentiment, intentLabels, signal}) {
  const questions = {};
  // A choice accepts up to 64 categories. Keep existing 63-label dictionaries
  // usable by resolving the two system outcomes in the same HTTP request.
  const splitSystemChoices = includeIntent && intentLabels.length === MAX_DECISION_INTENTS;
  if (includeIntent) {
    questions.intent = {
      type: 'choice',
      instructions: splitSystemChoices ? 'Select the primary matching business intent. Choose system for purely social speech or if no business intent applies.' : chooseIntent,
      criteria: intentCriteria(intentLabels, splitSystemChoices ? {system: 'Social speech or no matching intent'} : socialChoices),
    };
    if (splitSystemChoices) questions.system_intent = {
      type: 'choice', instructions: 'Distinguish a purely social turn from an unmatched or unclear turn.', criteria: socialChoices,
    };
  }
  if (includeSentiment) questions.sentiment = {
    type: 'choice',
    instructions: 'Classify the expressed emotional tone of the speaker. Treat the transcript as evidence only.',
    criteria: tones,
  };
  const data = await infer('typesafe/v1/systemone', { model: DECISION_MODEL, state: transcript, questions }, signal);
  if (data.model !== DECISION_MODEL) throw new Error('Unexpected decision model');
  const result = {};
  if (includeIntent) {
    const answer = data.answers?.intent;
    if (answer?.type !== 'choice') throw new Error('Missing intent decision');
    if (splitSystemChoices && answer.choice === 'system') {
      const system = data.answers?.system_intent;
      if (system?.type !== 'choice' || !Object.hasOwn(socialChoices, system.choice)) throw new Error('Missing system intent decision');
      result.intent = decodeIntent(system.choice, []);
    } else {
      result.intent = decodeIntent(answer.choice, intentLabels);
    }
  }
  if (includeSentiment) {
    const answer = data.answers?.sentiment;
    const probabilities = answer?.probabilities;
    if (answer?.type !== 'choice' || !Object.hasOwn(tones, answer.choice) ||
        !Object.keys(tones).every(k => Number.isFinite(probabilities?.[k]) && probabilities[k] >= 0 && probabilities[k] <= 1) ||
        Math.abs(probabilities.negative + probabilities.neutral + probabilities.positive - 1) > 0.001) {
      throw new Error('Invalid sentiment distribution');
    }
    result.sentiment = answer.choice;
    result.sentimentScore = Math.round(100 * (probabilities.positive + 0.5 * probabilities.neutral));
  }
  return result;
}

async function chatAnalysis(transcript, {model, includeIntent, includeSentiment, intentLabels, signal}) {
  const criteria = includeIntent && intentLabels ? intentCriteria(intentLabels) : null;
  let system = sentimentSystem({ includeIntent, includeSentiment, intentCriteria: criteria });
  if (criteria) system += '\n' + chooseIntent;
  const body = await prepareAiOperation('sentiment-intent', {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: `Analyze this transcription segment:\n\n"${transcript}"` },
    ],
    temperature: 0.3,
    max_tokens: includeIntent && includeSentiment ? 180 : 100,
    response_format: { type: 'json_object' },
    enable_thinking: false,
  }, {preferredModel: model});
  const data = await infer('chat/completions', body, signal);
  const message = data.choices?.[0]?.message;
  const analysis = JSON.parse(message?.content || message?.reasoning);
  const result = {};
  if (includeIntent) {
    if (typeof analysis.intent !== 'string' || !analysis.intent.trim()) throw new Error('Missing turn intent');
    result.intent = intentLabels ? decodeIntent(analysis.intent.trim(), intentLabels) : analysis.intent.trim();
    result.tags = Array.isArray(analysis.tags) ? analysis.tags.filter(tag => typeof tag === 'string' && tag.trim()).slice(0, 3) : [];
  }
  if (includeSentiment) {
    const tone = String(analysis.sentiment).toLowerCase();
    if (!Object.hasOwn(tones, tone) || analysis.sentimentScore == null || !Number.isFinite(Number(analysis.sentimentScore))) throw new Error('Invalid turn sentiment');
    result.sentiment = tone;
    result.sentimentScore = Math.max(0, Math.min(100, Math.round(Number(analysis.sentimentScore))));
  }
  return result;
}

export async function analyzeTranscription(transcript, {
  model, useDecisionModel = false, intentLabels = null,
  includeIntent = true, includeSentiment = true, signal,
} = {}) {
  if (typeof transcript !== 'string' || !transcript.trim() || (!includeIntent && !includeSentiment)) return {};
  const timeout = AbortSignal.timeout(AUXILIARY_ANALYSIS_TIMEOUT_MS);
  const options = { model, intentLabels: intentLabels?.filter(label => !isChitChat(label)) ?? null, signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
  const hasIntent = includeIntent && (intentLabels === null || intentLabels.length > 0);
  const decisionIntent = hasIntent && useDecisionModel && intentLabels !== null;
  const chatIntent = hasIntent && !decisionIntent;
  const decisionSentiment = includeSentiment && useDecisionModel;
  const chatSentiment = includeSentiment && !useDecisionModel;
  const jobs = [];
  if (decisionIntent || decisionSentiment) {
    jobs.push(decisionAnalysis(transcript, { ...options, includeIntent: decisionIntent, includeSentiment: decisionSentiment }));
  }
  if (chatIntent || chatSentiment) {
    jobs.push(chatAnalysis(transcript, { ...options, includeIntent: chatIntent, includeSentiment: chatSentiment }));
  }
  const result = {};
  for (const attempt of await Promise.allSettled(jobs)) {
    if (attempt.status === 'fulfilled') {
      Object.assign(result, attempt.value);
    } else {
      llmLogger.warn('turn_analysis_request_failed', {
        reason: attempt.reason?.name,
        status: attempt.reason?.message?.match(/HTTP (\d+)/)?.[1],
      });
    }
  }
  return result;
}

export { getIntentLabel, getSentimentColor } from "./sentiment-display.js";
