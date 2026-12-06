import { stripTtsExpressionTags } from "../ai/tts-expression-text.mjs";

// Live captions for the people in a conference: the assistant's words as its realtime transcript streams them, and
// what the people said once it is transcribed. The NovumCX mobile apps draw them on the assistant's picture.
// Text only, to bound participants, at most every `interval` ms; the stored ai.transcript events stay the record.
// A caption carries the whole turn so far (the last `limit` characters): a lost message costs nothing.
export function createCaptionRelay({ send, recipients, now = () => Date.now(), interval = 100, limit = 600 }) {
  let text = "", id = null, sentAt = 0, timer = null;
  const visible = value => stripTtsExpressionTags(value.replace(/<[^>]*$/, "")).trim();
  function deliver(message) {
    const to = recipients();
    if (to.length && message.text) void Promise.resolve(send(message, to)).catch(() => undefined);
  }
  function flush(final) {
    clearTimeout(timer); timer = null; sentAt = now();
    deliver({ type: "ai.caption", role: "assistant", id, text: visible(text).slice(-limit), final });
    if (final) { text = ""; id = null; }
  }
  return {
    event(frame) {
      if (frame?.type === "response.output_audio_transcript.delta") {
        id ||= String(frame.response_id || frame.item_id || `caption-${now()}`);
        text += frame.delta || "";
        const wait = interval - (now() - sentAt);
        if (wait <= 0) flush(false);
        else timer ||= setTimeout(() => flush(false), wait);
      } else if (frame?.type === "response.done" && text) {
        flush(true);
      } else if (frame?.type === "conversation.item.input_audio_transcription.completed") {
        deliver({ type: "ai.caption", role: "user", id: String(frame.item_id || `heard-${now()}`),
          text: visible(String(frame.transcript || "")).slice(-limit), final: true });
      }
    },
    // A cancelled or muted turn: nothing more of it is shown.
    cancel() { clearTimeout(timer); timer = null; text = ""; id = null; },
  };
}
