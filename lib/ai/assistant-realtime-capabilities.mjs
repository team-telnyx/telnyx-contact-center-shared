export const isGptLiveAssistant = assistant => /^openai\/gpt-live(?:-|$)/.test(assistant?.model || "");

export function assistantRealtimeCapabilities(assistant, { images = false } = {}) {
  return { textInput: !isGptLiveAssistant(assistant), images: Boolean(images) };
}

export function compatibleAvatarVoice(settings, assistant = {}) {
  const live = isGptLiveAssistant(assistant);
  if (live && (!assistant.llm_api_key_ref || assistant.external_llm)) return false;
  const matches = value => (live ? /^OpenAILive\./i : /^Telnyx\./i).test(String(value || ""));
  return matches(settings?.voice) && Object.values(settings?.language_voices || {})
    .every(entry => matches(typeof entry === "string" ? entry : entry?.voice));
}
