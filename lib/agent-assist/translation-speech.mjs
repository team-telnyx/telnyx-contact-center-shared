import { createHash, randomUUID } from "node:crypto";
import { buildTelnyxV2Url } from "../telnyx.js";
import { synthesizeVoice } from "../speech/synthesis.mjs";
import { concreteLanguage } from "./translation-languages.mjs";
import { splitTextIntoChunks } from "../contact-center/speak-queue.js";
import { translationLogger } from "./logging.mjs";

import { chooseTranslationVoice, translationVoiceCatalog } from "./translation-voices.mjs";

// Call Control speak uses regional language codes, unlike the STT/LLM APIs.
const SPEAK_LANGUAGES = {
  ar: "arb", zh: "cmn-CN", cy: "cy-GB", da: "da-DK", de: "de-DE",
  en: "en-US", es: "es-ES", fr: "fr-FR", hi: "hi-IN", is: "is-IS",
  it: "it-IT", ja: "ja-JP", ko: "ko-KR", no: "nb-NO", nb: "nb-NO",
  nl: "nl-NL", pl: "pl-PL", pt: "pt-PT", ro: "ro-RO", ru: "ru-RU",
  sv: "sv-SE", tr: "tr-TR",
};

// Telnyx queues consecutive speak commands itself. Leave stop and client_state
// unset: overwriting client_state here would erase the call-flow/ACD context.
// Do not stop transcription: each standalone STT stream reads the recipient's
// microphone, while target_legs=self plays TTS to that recipient's speaker.
export async function enqueueTranslationSpeech(callControlId, text, language, retry = {}, options = {}) {
  const target = concreteLanguage(language);
  if (!callControlId || !text?.trim() || !target) return { ok: false, error: "Target call leg, text and language are required" };
  let voice;
  try {
    const locale = concreteLanguage(options.locale) === target ? options.locale : language;
    voice = chooseTranslationVoice(await translationVoiceCatalog(/^elevenlabs\./i.test(options.preference) ? options.voiceApiKeyRef : undefined), locale, options.preference);
  } catch (error) {
    return {ok: false, error: error.message};
  }
  if (!voice) return { ok: false, error: `Translation audio is unavailable for language: ${target}` };
  // Match the displayed text so automatic playback and manual retry share the
  // same chunk boundaries. Keep command IDs stable even after an ambiguous
  // timeout: Telnyx ignores duplicate IDs on the same call leg.
  const normalizedText = text.replace(/\s+/g, " ").trim();
  const chunks = splitTextIntoChunks(normalizedText);
  const playbackId = typeof retry?.playbackId === "string" && /^[0-9a-f-]{36}$/i.test(retry.playbackId)
    ? retry.playbackId : randomUUID();
  let nextChunk = Number.isInteger(retry?.nextChunk) && retry.nextChunk >= 0 && retry.nextChunk <= chunks.length
    ? retry.nextChunk : 0;
  try {
    for (; nextChunk < chunks.length; nextChunk++) {
      const hash = createHash("sha256").update(JSON.stringify([playbackId, callControlId, target, normalizedText, nextChunk])).digest();
      hash[6] = (hash[6] & 0x0f) | 0x40;
      hash[8] = (hash[8] & 0x3f) | 0x80;
      const id = hash.subarray(0, 16).toString("hex");
      const commandId = `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
      let action = "speak";
      let payload = {payload: chunks[nextChunk], voice: voice.id};
      if (["Google", "Soniox"].includes(voice.provider)) {
        // Inline playback supports Gemini IDs and passes the recipient language to multilingual Soniox voices.
        const audio = await synthesizeVoice(voice, chunks[nextChunk], AbortSignal.timeout(45000));
        const wav = audio.headers.get("content-type")?.includes("wav");
        action = "playback_start";
        payload = {playback_content: Buffer.from(await audio.arrayBuffer()).toString("base64"), audio_type: wav ? "wav" : "mp3"};
      } else {
        if (voice.provider === "ElevenLabs") payload.voice_settings = {type:"elevenlabs", api_key_ref:options.voiceApiKeyRef || process.env.ELEVENLABS_API_KEY_REF};
        if (voice.provider === "XAI") payload.voice_settings = {type:"xai", language:voice.language};
        if (Object.values(SPEAK_LANGUAGES).includes(voice.language)) payload.language = voice.language;
      }
      const response = await fetch(buildTelnyxV2Url(`/calls/${encodeURIComponent(callControlId)}/actions/${action}`), {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.TELNYX_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({...payload, target_legs: "self", command_id: commandId}),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`Translation speech returned HTTP ${response.status}`);
    }
    return { ok: true, chunked: chunks.length > 1 };
  } catch (error) {
    translationLogger.warn("translation_speech_failed", { callControlId, errorMessage: error.message });
    return { ok: false, error: error.message, retry: { playbackId, nextChunk } };
  }
}
