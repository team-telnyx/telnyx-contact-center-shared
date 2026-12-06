import { buildTelnyxV2Url } from "../telnyx.js";
import { normalizeCatalogVoice } from "./voice-catalog.mjs";

export function permittedVoiceKey(ref, user, canReadSecrets) {
  return !ref || ref === process.env.ELEVENLABS_API_KEY_REF || ref === user?.translation_voice_api_key_ref || canReadSecrets;
}

// The provider filter is essential: an unfiltered response may succeed with
// thousands of unrelated voices even when ElevenLabs rejects the credential.
export async function elevenLabsVoices(ref, signal) {
  if (typeof ref !== "string" || !ref.trim() || ref.length > 255) {
    throw Object.assign(Error("Select an API key"), {status:400});
  }
  const url = new URL(buildTelnyxV2Url("/text-to-speech/voices"));
  url.searchParams.set("provider", "elevenlabs");
  url.searchParams.set("elevenlabs_api_key_ref", ref);
  const response = await fetch(url, {headers:{Authorization:`Bearer ${process.env.TELNYX_API_KEY}`}, cache:"no-store", signal});
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const credentialError = data.errors?.some?.(e => /integration secret|invalid.api.key|unauthori[sz]ed|incorrect.api.key/i.test(e.detail || e.title || ""));
    throw Object.assign(Error(credentialError ? "Wrong API key" : "Could not verify API key"), {status: credentialError ? 422 : 502});
  }
  const {voices} = await response.json();
  if (!Array.isArray(voices)) throw Error("Could not verify API key");
  return voices.filter(v => /^elevenlabs\./i.test(v.id) && !v.deprecated).map(normalizeCatalogVoice);
}

export function callVoiceKeySettings(voice, ref) {
  return /^elevenlabs\./i.test(voice) && ref ? {voice_settings:{type:"elevenlabs", api_key_ref:ref}} : {};
}
