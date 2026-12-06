import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { realtimePreviewOptions, realtimeVoiceSample } from "../lib/speech/realtime-preview.mjs";

const openai = {provider:"openai-realtime", voice:"OpenAILive.marin", language:"pl"};
const gemini = {provider:"gemini-live", voice:"Google.gemini-3.1-flash-tts-preview.Puck", language:"es-ES"};

function session(t, input, signal = AbortSignal.timeout(1000)) {
  const socket = Object.assign(new EventEmitter(), {
    readyState:1, sent:[], close() { this.readyState = 3; },
    send(data) { this.sent.push(JSON.parse(data)); },
  });
  const key = input.provider === "openai-realtime" ? "OPENAI_API_KEY" : "GEMINI_API_KEY";
  const previous = process.env[key];
  if (previous !== "test-only") {
    process.env[key] = "test-only";
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const audio = realtimeVoiceSample(realtimePreviewOptions(input), "A fixed sample", signal, () => socket);
  socket.emit("open");
  return {socket, audio, emit: data => socket.emit("message", Buffer.from(JSON.stringify(data)))};
}

test("OpenAI requests the selected voice and returns the complete 24 kHz PCM turn as WAV", async t => {
  const {socket, emit, audio} = session(t, openai);
  emit({type:"session.created"});
  const request = socket.sent[0].response;
  assert.equal(request.audio.output.voice, "marin");
  assert.match(request.instructions, /in pl\./);
  const pcm = Buffer.from([1,0,2,0]);
  for (const chunk of [pcm, pcm]) emit({type:"response.output_audio.delta", delta:chunk.toString("base64")});
  emit({type:"response.done", response:{status:"completed"}});
  const wav = await audio;
  assert.equal(wav.toString("ascii",0,4), "RIFF");
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.deepEqual(wav.subarray(44), Buffer.concat([pcm, pcm]));
  assert.equal(socket.readyState, 3);
});

test("Gemini uses the selected Live model and preset, waits for setup and releases the session after the turn", async t => {
  const {socket, emit, audio} = session(t, {...gemini, model:"models/gemini-3.8-live"});
  assert.equal(socket.sent.length, 1);
  const setup = socket.sent[0].setup;
  assert.equal(setup.model, "models/gemini-3.8-live");
  assert.equal(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Puck");
  emit({setupComplete:{}});
  assert.match(socket.sent[1].realtimeInput.text, /es-ES/);
  emit({serverContent:{modelTurn:{parts:[{text:"text"},{inlineData:{mimeType:"audio/pcm;rate=24000",data:"AQACAA=="}}]},turnComplete:true}});
  assert.deepEqual((await audio).subarray(44), Buffer.from([1,0,2,0]));
  assert.equal(socket.readyState, 3);
});

test("cancel and incomplete responses close the socket without returning partial audio", async t => {
  const controller = new AbortController();
  const cancelled = session(t, openai, controller.signal);
  controller.abort();
  await assert.rejects(cancelled.audio, {name:"AbortError"});
  assert.equal(cancelled.socket.readyState, 3);
  const empty = session(t, gemini);
  empty.emit({serverContent:{turnComplete:true}});
  await assert.rejects(empty.audio, /Incomplete realtime audio/);
  const partial = session(t, openai);
  partial.emit({type:"response.output_audio.delta", delta:"AQACAA=="});
  partial.emit({type:"response.done", response:{status:"incomplete"}});
  await assert.rejects(partial.audio, /Incomplete OpenAI/);
});

test("the preview accepts only native voice identifiers, a locale and a Gemini model identifier", () => {
  assert.equal(realtimePreviewOptions({...openai, voice:"Telnyx.Ultra.A"}), null);
  assert.equal(realtimePreviewOptions({...gemini, model:"https://another-host.test"}), null);
  assert.equal(realtimePreviewOptions({...openai, language:"read this instead"}), null);
  assert.equal(realtimePreviewOptions({...gemini, provider:"standalone"}), null);
});
