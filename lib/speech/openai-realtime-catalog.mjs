import { JSON_SCHEMA, load } from "js-yaml";

// Telnyx groups voices for both the Live and Realtime APIs under OpenAILive.
// The direct bridge speaks Realtime. Its public contract does not require an API key.
const specification = "https://raw.githubusercontent.com/openai/openai-openapi/master/openapi.yaml";
let cached;
let pending;

async function loadCatalog() {
  const res = await fetch(specification, {signal:AbortSignal.timeout(10000), cache:"no-store"});
  if (!res.ok) throw Error("Could not load the OpenAI Realtime catalog");
  const schemas = load(await res.text(), {schema:JSON_SCHEMA}).components.schemas;
  const voices = schemas.VoiceIdsShared.anyOf.find(option => option.enum)?.enum;
  const model = schemas.AudioTranscription.properties.model;
  const transcriptionModels = model.enum || model.anyOf.find(option => option.enum)?.enum;
  if (!voices?.length || !transcriptionModels?.length) throw Error("Incomplete OpenAI Realtime catalog");
  return {voices:new Set(voices), transcriptionModels};
}

export async function openAiRealtimeCatalog() {
  if (cached && cached.expires > Date.now()) return cached.value;
  if (!pending) {
    pending = loadCatalog().then(value => {
      cached = {value, expires:Date.now() + 24 * 60 * 60_000};
      return value;
    }).catch(error => {
      if (!cached) throw error;
      // Preserve the last successful protocol contract during an upstream outage.
      cached.expires = Date.now() + 60_000;
      return cached.value;
    }).finally(() => { pending = null; });
  }
  return pending;
}
