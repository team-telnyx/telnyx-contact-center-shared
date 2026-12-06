import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {normalizeCatalogVoice, parseVoiceString} from "../lib/speech/voice-catalog.mjs";
import test from "node:test";

const editorPaths = [
  "../components/voice-flow/SpeakNodeEditor.jsx",
  "../components/voice-flow/GatherSpeakNodeEditor.jsx",
];

async function sourceFor(path) {
  return readFile(new URL(path, import.meta.url), "utf8");
}

const providers = [
  {
    id: "Minimax",
    name: "Minimax",
    models: [
      { id: "speech-2.8-turbo", name: "speech-2.8-turbo", voices: [] },
      { id: "speech-2.6", name: "speech-2.6", voices: [] },
    ],
  },
  {
    id: "AWS",
    name: "AWS",
    models: [{ id: "Polly", name: "Polly", voices: [] }],
  },
];

for (const editorPath of editorPaths) {
  test(`${editorPath} keeps dotted TTS model ids when parsing selected voices`, async () => {

    assert.deepEqual(
      JSON.parse(JSON.stringify(parseVoiceString("Minimax.speech-2.8-turbo.English_magnetic_voiced_man", providers))),
      {
        provider: "Minimax",
        model: "speech-2.8-turbo",
        voiceName: "Minimax.speech-2.8-turbo.English_magnetic_voiced_man",
      }
    );

    assert.deepEqual(JSON.parse(JSON.stringify(parseVoiceString("AWS.Polly.Joanna", providers))), {
      provider: "AWS",
      model: "Polly",
      voiceName: "AWS.Polly.Joanna",
    });
  });

  test(`${editorPath} reparses saved voices after the provider catalog loads`, async () => {
    const source = await sourceFor(editorPath);

    assert.match(source, /<TtsCatalogFields[^>]*catalog=\{catalog\} value=\{voiceName\}/);
    const fields = await sourceFor("../components/speech/TtsCatalogFields.jsx");
    assert.match(fields, /parseVoiceString\(value, filtered\)/);
  });
}

test("a saved Azure voice resolves its catalog model even when the ID encodes it after a colon", () => {
  const voice = "Azure.en-US-Ava:MAI-Voice-2.1-Flash";
  const providers = [{id: "Azure", models: [{id: "MAI-Voice-2.1-Flash", voices: [{id: voice}]}]}];
  assert.deepEqual(parseVoiceString(voice, providers), {provider: "Azure", model: "MAI-Voice-2.1-Flash", voiceName: voice});
});

test("Soniox multilingual voices keep their native locale and include Polish and Spanish", () => {
  const voice = normalizeCatalogVoice({id:"Soniox.tts-rt-v2.Daniel", model_id:"tts-rt-v2", language:"en"});
  assert.equal(voice.language,"en");
  assert.ok(voice.languages.includes("pl"));
  assert.ok(voice.languages.includes("es"));
});

test("a language from any provider filters all three levels including multilingual voices", async () => {
  const {catalogLanguageOptions, filterVoiceCatalog, groupCatalogVoices, voiceAvailableForUsage} = await import("../lib/speech/voice-catalog.mjs");
  const catalog = groupCatalogVoices([
    {id:"One.English.A", model_id:"English", language:"en-US"},
    {id:"One.Multilingual.B", model_id:"Multilingual", language:"en-US", languages:["pl-PL"]},
    {id:"Two.Native.C", model_id:"Native", language:"pl"},
    {id:"Three.UK.D", model_id:"UK", language:"en-GB"},
  ].map(normalizeCatalogVoice));
  assert(catalogLanguageOptions(catalog, "en").some(option => option.value === "pl-PL"));
  const ids = language => filterVoiceCatalog(catalog, language).flatMap(p => p.models.flatMap(m => m.voices.map(v => v.id)));
  assert.deepEqual(ids("pl-PL"), ["One.Multilingual.B","Two.Native.C"]);
  assert.deepEqual(ids("en-GB"), ["Three.UK.D"]);
  assert.deepEqual(ids("sv"), []);
  assert.equal(voiceAvailableForUsage({id:"OpenAILive.bossa"}, "ai_assistant"), false);
  assert.equal(voiceAvailableForUsage({id:"OpenAILive.bossa"}, "openai-live"), true);
  assert.equal(voiceAvailableForUsage({id:"OpenAILive.bossa"}, "openai-realtime", new Set(["alloy"])), false);
  assert.equal(voiceAvailableForUsage({id:"OpenAILive.alloy"}, "openai-realtime", new Set(["alloy"])), true);
  assert.equal(voiceAvailableForUsage({id:"Google.chirp.voice", model_id:"chirp"}, "gemini-live"), false);
});
