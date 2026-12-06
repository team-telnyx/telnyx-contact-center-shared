// Stored on a transcript turn only when the classifier explicitly abstains.
export const UNRECOGNIZED_INTENT = '__intent_unrecognized__';
export const CHIT_CHAT_INTENT = 'Chit-chat';
export const MAX_DECISION_INTENTS = 63;
export const DEFAULT_TURN_ANALYSIS = Object.freeze({
  use_decision_model: false,
  intent_source: 'open',
  intents: [],
  slot_item_id: null,
});
export class TurnAnalysisConfigError extends Error {}

export function isChitChat(intent) {
  return typeof intent === 'string' && /^chit[- ]?chat$/i.test(intent.trim());
}

export function isBusinessIntent(intent) {
  return Boolean(intent) && intent !== UNRECOGNIZED_INTENT && !isChitChat(intent);
}

export function dictionaryLabels(options, decisionEnabled) {
  if (!Array.isArray(options)) throw new TurnAnalysisConfigError('Invalid intent label.');
  const labels = options.filter(value => !isChitChat(value)).map(value => typeof value === 'string' ? value.trim() : '');
  if (decisionEnabled && labels.length > MAX_DECISION_INTENTS) throw new TurnAnalysisConfigError('Decision Flash supports up to 63 intents.');
  if (labels.some(label => !label || label === UNRECOGNIZED_INTENT)) throw new TurnAnalysisConfigError('Invalid intent label.');
  if (new Set(labels.map(label => label.toLowerCase())).size !== labels.length) throw new TurnAnalysisConfigError('Intent labels must be unique.');
  return labels;
}

export function validateTurnAnalysis(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      typeof input.use_decision_model !== 'boolean' || !['open','manual','slot'].includes(input.intent_source)) {
    throw new TurnAnalysisConfigError('Invalid turn analysis settings.');
  }
  const config = {...DEFAULT_TURN_ANALYSIS, use_decision_model: input.use_decision_model, intent_source: input.intent_source};
  // Keep the selected source available if the administrator temporarily disables the dictionary.
  if (input.adaptive_assist !== undefined) {
    if (typeof input.adaptive_assist !== 'boolean') throw new TurnAnalysisConfigError('Invalid adaptive guidance setting.');
    config.adaptive_assist = input.adaptive_assist;
  }
  if (config.intent_source === 'manual' || (config.intent_source === 'open' && !input.slot_item_id && input.intents?.length)) {
    config.intents = dictionaryLabels(input.intents, config.intent_source === 'manual' && config.use_decision_model);
  }
  if (config.intent_source === 'slot' || (config.intent_source === 'open' && input.slot_item_id)) {
    if (typeof input.slot_item_id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.slot_item_id)) {
      throw new TurnAnalysisConfigError('Choose a select slot from this workflow.');
    }
    config.slot_item_id = input.slot_item_id;
  }
  return config;
}
