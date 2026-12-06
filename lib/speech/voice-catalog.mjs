// The voices endpoint reports native and additional supported locales separately.
// xAI omits locale metadata (https://docs.x.ai/developers/model-capabilities/audio/text-to-speech).
const XAI_LANGUAGES = "en ar-EG ar-SA ar-AE bn zh fr de hi id it ja ko pt-BR pt-PT ru es-MX es-ES tr vi".split(" ");

// Telnyx labels Soniox v2 voices "Multilingual" and reports English as their native locale.
// https://docs.soniox.com/tts/concepts/supported-languages
const SONIOX_V2_LANGUAGES = "af sq ar az eu be bn bs bg ca zh hr cs da nl en et fi fr gl de el gu he hi hu id it ja kn kk ko lv lt mk ms ml mr no fa pl pt pa ro ru sr sk sl es sw sv tl ta te th tr uk ur vi cy".split(" ");

// The voices feed also contains speech-to-speech assistant voices. Their IDs
// cannot be sent to standalone synthesis or Call Control speak.
export function standaloneVoiceIssue(id) {
  if (/^(OpenAILive|PersonaPlex|NemotronVoiceChat)\./i.test(id)) return "This voice requires a realtime AI assistant. Choose another voice for speech synthesis.";
  // The Fish Audio reference returns 404 and produces silence on a receiving SIP leg.
  // Match the reference, so a replacement Mateo with a new ID remains selectable.
  if (/^FishAudio\..+\.35199d5438854f5d9157c500479ab684$/i.test(id)) return "Fish Audio's Mateo voice reference is unavailable. Choose another voice.";
  return null;
}

function localeCode(value) {
  const code = String(value || "").replaceAll("_", "-").replace(/-+$/, "");
  try { return Intl.getCanonicalLocales(code)[0] || ""; } catch { return ""; }
}

export function normalizeCatalogVoice(voice) {
  const [provider, ...parts] = String(voice.id || "").split(".");
  const languages = [voice.language, ...(Array.isArray(voice.languages) ? voice.languages : [])];
  if (provider === "XAI" && !languages.some(Boolean)) languages.push(...XAI_LANGUAGES);
  if (provider === "Soniox" && voice.model_id === "tts-rt-v2" && !voice.languages?.length) languages.push(...SONIOX_V2_LANGUAGES);
  // Azure encodes some model versions inside the voice id after a colon.
  const model = voice.model_id || (provider === "Azure" ? parts.join(".").split(":")[1] : parts.slice(0, -1).join(".")) || "default";
  return {id: voice.id, name: voice.name, label: voice.label || voice.name, gender: voice.gender, age: voice.age, provider, model, language: localeCode(voice.language),
    languages: [...new Set(languages.map(localeCode).filter(Boolean))]};
}

export function groupCatalogVoices(voices) {
  const providers = new Map();
  for (const voice of voices) {
    if (!providers.has(voice.provider)) providers.set(voice.provider, new Map());
    const models = providers.get(voice.provider);
    if (!models.has(voice.model)) models.set(voice.model, []);
    models.get(voice.model).push(voice);
  }
  return Array.from(providers, ([id, models]) => ({
    id, name: id, models: Array.from(models, ([model, voices]) => ({
      id: model, name: model === "default" ? "Default" : model, voices,
    })).sort((a,b) => a.name.localeCompare(b.name)),
  }));
}

export function voiceOptions(voices) {
  const seen = new Set();
  return voices.flatMap(voice => {
    if (!voice?.id || seen.has(voice.id)) return [];
    seen.add(voice.id);
    const name = voice.name || voice.id;
    return [{value: voice.id, label: voice.language ? `${name} (${voice.language})` : name}];
  });
}

export function catalogVoiceLanguages(voice) {
  return voice?.languages?.length ? voice.languages : (voice?.language ? [voice.language] : []);
}

export function voiceLanguageOptions(voices, locale) {
  const names = new Intl.DisplayNames(locale, {type: "language"});
  return [...new Set([...new Set(voices.flatMap(catalogVoiceLanguages))].map(localeCode).filter(Boolean))].map(code => {
    const regional = new Intl.Locale(code).region;
    const flag = regional?.length === 2
      ? String.fromCodePoint(...[...regional].map(letter => 0x1f1e6 + letter.charCodeAt(0) - 65)) : "🌐";
    return {value: code, label: names.of(code) || code, flag};
  }).sort((a, b) => a.label.localeCompare(b.label, locale));
}

// Persisted voices store the wire ID. Model IDs may contain dots or live outside that ID.
export function parseVoiceString(value, providers = []) {
  const voiceName = String(value || "").trim();
  const [providerName, ...parts] = voiceName.split(".");
  const provider = providers.find(entry =>
    [entry.id, entry.provider, entry.name].some(name => name?.toLowerCase() === providerName.toLowerCase()));
  const models = provider?.models || [];
  for (const model of models) {
    const voice = model.voices?.find(v => v.id?.toLowerCase() === voiceName.toLowerCase());
    if (voice) return {provider: provider.id || providerName, model: model.id || model.name, voiceName: voice.id};
  }
  // Older catalogs may contain a model name with no expanded voice records.
  const modelIds = models.map(entry => typeof entry === "string" ? entry : entry.id || entry.name).filter(Boolean);
  const rest = parts.join(".");
  const match = modelIds.sort((a, b) => b.length - a.length).find(id => rest.startsWith(id + "."));
  const model = match || (parts.length === 1 && modelIds.includes("default") ? "default" : parts.slice(0, -1).join("."));
  return {provider: provider?.id || providerName, model, voiceName};
}

export function voiceMatchesLanguage(voice, language) {
  if (!language) return true;
  const target = language.toLowerCase();
  return catalogVoiceLanguages(voice).some(value => {
    const code = value.toLowerCase();
    return code && target && (code === target || code.startsWith(target + "-") || target.startsWith(code + "-"));
  });
}

export function filterVoiceCatalog(providers, language, gender = "") {
  return providers.flatMap(provider => {
    const models = provider.models.flatMap(model => {
      const voices = model.voices.filter(voice => voice.id && voiceMatchesLanguage(voice, language)
        && (!gender || voice.gender?.toLowerCase() === gender.toLowerCase()));
      return voices.length ? [{...model, voices}] : [];
    });
    return models.length ? [{...provider, models}] : [];
  });
}

export function catalogLanguageOptions(providers, locale) {
  return voiceLanguageOptions(providers.flatMap(p => p.models.flatMap(m => m.voices)), locale);
}

// Telnyx's voice feed includes speech-to-speech voices without service_types.
// These wire namespaces belong to their respective realtime assistant models.
export function assistantVoiceUsage(model = "") {
  if (/^openai\/gpt-live/i.test(model)) return "openai-live";
  if (/personaplex/i.test(model)) return "personaplex";
  if (/nemotron.*voicechat/i.test(model)) return "nemotron-voicechat";
  return "ai_assistant";
}

export function voiceAvailableForUsage(voice, usage, realtimeVoices) {
  if (!voice?.id || voice.deprecated) return false;
  const provider = voice.id.split(".")[0].toLowerCase();
  if (usage === "gemini-live") return provider === "google" && /^gemini-.*-tts(?:-|$)/i.test(voice.model_id || "");
  if (usage === "openai-realtime") return provider === "openailive" && Boolean(realtimeVoices?.has(voice.id.split(".").at(-1)));
  if (usage === "openai-live") return provider === "openailive";
  if (usage === "personaplex") return provider === "personaplex";
  if (usage === "nemotron-voicechat") return provider === "nemotronvoicechat";
  if (usage === "ai_assistant" || usage === "standalone") {
    return !standaloneVoiceIssue(voice.id) && (!Array.isArray(voice.service_types) ||
      voice.service_types.some(entry => (entry.type || entry) === usage));
  }
  return true;
}
