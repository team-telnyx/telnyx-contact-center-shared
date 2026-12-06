import { buildTelnyxV2Url } from "../telnyx.js";
import { concreteLanguage } from "./translation-languages.mjs";

import { catalogVoiceLanguages, normalizeCatalogVoice, standaloneVoiceIssue } from "../speech/voice-catalog.mjs";

import { elevenLabsVoices, permittedVoiceKey } from "../speech/elevenlabs-catalog.mjs";

let cached;
let pending;
export async function translationVoiceCatalog(ref) {
  if (ref && ref !== process.env.ELEVENLABS_API_KEY_REF) {
    const [base, scoped] = await Promise.all([translationVoiceCatalog(), elevenLabsVoices(ref, AbortSignal.timeout(20000))]);
    return [...base.filter(v => v.provider !== "ElevenLabs"), ...scoped];
  }
  if (cached?.expires > Date.now()) return cached.voices;
  if (!pending) pending = (async () => {
    const url = new URL(buildTelnyxV2Url("/text-to-speech/voices"));
    const secretRef = process.env.ELEVENLABS_API_KEY_REF;
    if (secretRef) url.searchParams.set("elevenlabs_api_key_ref", secretRef);
    const loadVoices = () => fetch(url.toString(), {
      headers: {Authorization: `Bearer ${process.env.TELNYX_API_KEY}`},
      cache: "no-store", signal: AbortSignal.timeout(12000),
    });
    let res = await loadVoices();
    if (!res.ok && secretRef && [400,401,403,422].includes(res.status)) {
      url.searchParams.delete("elevenlabs_api_key_ref");
      res = await loadVoices();
    }
    if (!res.ok) throw new Error(`Voice catalog returned HTTP ${res.status}`);
    const {voices} = await res.json();
    if (!Array.isArray(voices) || !voices.length) throw new Error("Voice catalog unavailable");
    const available = voices.filter(v => v.id && !v.deprecated && !standaloneVoiceIssue(v.id) && (secretRef || !/^elevenlabs\./i.test(v.id)))
      .map(normalizeCatalogVoice);
    cached = {voices: available, expires:Date.now() + 10 * 60_000};
    return available;
  })().finally(() => { pending = null; });
  return pending;
}

export function voicesForLanguage(voices, language) {
  const target = concreteLanguage(language);
  const locale = String(language || "").replaceAll("_","-").toLowerCase();
  const matches = [];
  for (const voice of voices) {
    const languages = catalogVoiceLanguages(voice);
    const candidates = languages.filter(code => target && concreteLanguage(code) === target);
    if (!candidates.length) continue;
    const matched = candidates.find(code => code.toLowerCase() === locale) || candidates[0];
    matches.push({id: voice.id, name: voice.name || voice.id, provider: voice.provider, model: voice.model, language: matched});
  }
  const rank = v => Number(/^Telnyx\.Ultra\./i.test(v.id)) * 2 + Number(v.language.toLowerCase() === locale);
  return matches.sort((a,b) => rank(b) - rank(a) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function chooseTranslationVoice(voices, language, preference) {
  const matches = voicesForLanguage(voices, language);
  return matches.find(v => v.id === preference) || matches.find(v => /^Telnyx\.Ultra\./i.test(v.id)) || null;
}

export async function profileTranslationVoiceUpdate(current, language, value, ref, canReadSecrets = false) {
  if (!permittedVoiceKey(ref, current, canReadSecrets)) throw Object.assign(Error("Forbidden"), {status:403});
  if (ref !== undefined && value === undefined) value = current.translation_voice;
  if (value === undefined) return language && language !== current.language ? {translation_voice:null, translation_voice_api_key_ref:null} : {};
  if (typeof value !== "string" && value !== null) throw Object.assign(new Error("Voice unavailable for the selected language"), {status:400});
  const voice = value || null;
  const targetLanguage = language || current.language;
  const selectedRef = /^elevenlabs\./i.test(voice) ? (ref ?? current.translation_voice_api_key_ref) || process.env.ELEVENLABS_API_KEY_REF : null;
  if (voice && (voice !== current.translation_voice || targetLanguage !== current.language || selectedRef !== (current.translation_voice_api_key_ref || null))) {
    if (!voicesForLanguage(await translationVoiceCatalog(selectedRef), targetLanguage).some(v => v.id === voice)) {
      throw Object.assign(new Error("Voice unavailable for the selected language"), {status:400});
    }
  }
  return {translation_voice:voice, translation_voice_api_key_ref:selectedRef || null};
}
