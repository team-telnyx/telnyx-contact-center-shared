import { normalizeLanguageCode } from "../language-code-utils.js";

// Auto-detection modes are configuration, never a language to translate into.
export function concreteLanguage(value) {
  // A bilingual pack is an STT mode, not a known caller language.
  if (["ar_en", "cmn_en", "en_ms", "en_ta", "cmn_en_ms_ta", "es-bilingual-en", "codeswitch"].includes(value)) return null;
  return normalizeLanguageCode(value, { fallback: null, preserveAuto: false });
}

export function configuredCallerLanguage(metadata = {}) {
  const assist = metadata.agent_assist_config || {};
  const explicit = assist.caller_language || assist.language;
  if (explicit && explicit !== "inherit") return concreteLanguage(explicit);
  return concreteLanguage(metadata.caller_language)
    || concreteLanguage(metadata.telnyx_stt_config?.language);
}

export function resolveTranslationLanguages(metadata = {}, profileLanguage, detectedLanguage) {
  return {
    callerLanguage: configuredCallerLanguage(metadata)
      || concreteLanguage(detectedLanguage)
      || concreteLanguage(metadata.caller_language),
    agentLanguage: concreteLanguage(profileLanguage)
      || concreteLanguage(metadata.agent_language)
      || "en",
  };
}

// The header always reads caller → agent, even after an agent → caller turn.
export function transcriptTranslationLanguages(transcriptions = []) {
  for (const turn of [...transcriptions].reverse()) {
    if (!turn?.isFinal || !turn.translation?.text || turn.track === "assistant") continue;
    const source = concreteLanguage(turn.translation.detectedSourceLanguage)
      || concreteLanguage(turn.translation.sourceLanguage);
    const target = concreteLanguage(turn.translation.targetLanguage);
    return turn.track === "outbound"
      ? { callerLanguage: target, agentLanguage: source }
      : { callerLanguage: source, agentLanguage: target };
  }
  return {};
}

export function recipientVoiceOptions(target, leg, agent, metadata = {}) {
  const config = metadata.agent_assist_config || {};
  const base = concreteLanguage(target);
  const locale = leg === "agent" ? agent?.language : [config.caller_language, metadata.caller_language, metadata.telnyx_stt_config?.language].find(v => concreteLanguage(v) === base);
  const voiceApiKeyRef = leg === "agent" ? agent?.translation_voice_api_key_ref : config.caller_translation_voice_api_key_refs?.[base];
  return {locale: concreteLanguage(locale) === base ? locale : target,
    ...(voiceApiKeyRef ? {voiceApiKeyRef} : {}),
    preference: leg === "agent" ? agent?.translation_voice : config.caller_translation_voices?.[base]};
}
