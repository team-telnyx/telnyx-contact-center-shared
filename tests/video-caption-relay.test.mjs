import { test } from "node:test";
import assert from "node:assert/strict";
import { createCaptionRelay } from "../lib/video/caption-relay.mjs";

function relay({ recipients = ["agent"], interval = 0 } = {}) {
  const sent = []; let clock = 1000;
  const captions = createCaptionRelay({ send: (message, to) => { sent.push({ message, to }); }, recipients: () => recipients,
    now: () => clock, interval });
  return { captions, sent, advance: ms => { clock += ms; } };
}

test("the assistant's turn streams as one growing caption, then ends", () => {
  const { captions, sent } = relay();
  captions.event({ type: "response.output_audio_transcript.delta", response_id: "r1", delta: "Hello " });
  captions.event({ type: "response.output_audio_transcript.delta", response_id: "r1", delta: "Alex." });
  captions.event({ type: "response.done" });
  assert.deepEqual(sent.map(s => [s.message.text, s.message.final, s.message.id]), [["Hello", false, "r1"], ["Hello Alex.", false, "r1"], ["Hello Alex.", true, "r1"]]);
  assert.deepEqual(sent[0].to, ["agent"]);
  assert.equal(sent[0].message.role, "assistant");
});

test("voice expression tags never reach a caption, not even half streamed", () => {
  const { captions, sent } = relay();
  captions.event({ type: "response.output_audio_transcript.delta", delta: "<emotion value=\"friendly\" />Hi" });
  captions.event({ type: "response.output_audio_transcript.delta", delta: " there <emo" });
  assert.deepEqual(sent.map(s => s.message.text), ["Hi", "Hi there"]);
});

test("what the people said arrives once transcribed", () => {
  const { captions, sent } = relay();
  captions.event({ type: "conversation.item.input_audio_transcription.completed", item_id: "i1", transcript: "Is it on time?" });
  assert.deepEqual(sent[0].message, { type: "ai.caption", role: "user", id: "i1", text: "Is it on time?", final: true });
});

test("captions are throttled; the last words of a turn are never lost", async () => {
  const { captions, sent, advance } = relay({ interval: 250 });
  captions.event({ type: "response.output_audio_transcript.delta", delta: "One" });
  advance(100); captions.event({ type: "response.output_audio_transcript.delta", delta: " two" });
  advance(50); captions.event({ type: "response.output_audio_transcript.delta", delta: " three" });
  assert.deepEqual(sent.map(s => s.message.text), ["One"], "within the interval nothing more is sent");
  captions.event({ type: "response.done" });
  assert.deepEqual(sent.map(s => [s.message.text, s.message.final]), [["One", false], ["One two three", true]]);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(sent.length, 2, "the pending timer was cleared by the end of the turn");
});

test("nobody bound, nothing sent; a cancelled turn shows no more", () => {
  const alone = relay({ recipients: [] });
  alone.captions.event({ type: "response.output_audio_transcript.delta", delta: "Hello" });
  assert.equal(alone.sent.length, 0);
  const { captions, sent } = relay();
  captions.event({ type: "response.output_audio_transcript.delta", delta: "Let me" });
  captions.cancel();
  captions.event({ type: "response.done" });
  assert.deepEqual(sent.map(s => s.message.text), ["Let me"]);
});
