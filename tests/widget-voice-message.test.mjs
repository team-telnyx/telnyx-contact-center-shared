import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { sendWidgetVoiceMessage } from "../lib/widgets/voice-message.mjs";

function fixture() {
  const client = new EventEmitter(), messages = [], frames = [];
  client.sendConversationMessage = (...args) => messages.push(args);
  client.send = frame => frames.push(frame);
  return { client, messages, frames };
}
const imageUrl = "data:image/jpeg;base64,dGVzdA==";

test("WebRTC sends the image with its question, then sends later text without reattaching it", async () => {
  const f = fixture();
  await sendWidgetVoiceMessage({ client: f.client, connectionType: "webrtc", text: " Read this image ", imageUrl });
  await sendWidgetVoiceMessage({ client: f.client, connectionType: "webrtc", text: "Thank you" });
  assert.deepEqual(f.messages, [["Read this image", [imageUrl]], ["Thank you", []]]);
  assert.deepEqual(f.frames, [], "WebRTC must not send the avatar relay protocol");
});

test("an image without text gets a prompt; an empty composer sends nothing", async () => {
  const f = fixture();
  await sendWidgetVoiceMessage({ client: f.client, connectionType: "webrtc", text: " ", imageUrl });
  await sendWidgetVoiceMessage({ client: f.client, connectionType: "webrtc", text: " " });
  assert.deepEqual(f.messages, [["Please describe this image.", [imageUrl]]]);
});

test("native avatar waits for image acceptance before sending the question", async () => {
  const f = fixture();
  const sent = sendWidgetVoiceMessage({ client: f.client, connectionType: "telnyx-avatar", text: "Read the image", imageUrl });
  assert.deepEqual(f.frames[0].item.content, [{ type: "input_image", image_url: imageUrl }]);
  assert.deepEqual(f.messages, []);
  f.client.emit("assistant.event", { type: "widget.image.accepted" });
  await sent;
  assert.deepEqual(f.messages, [["Read the image"]]);
  assert.equal(f.client.listenerCount("assistant.event"), 0);
});

test("image rejection permits retry without sending a question about a rejected image", async () => {
  const f = fixture();
  const sent = sendWidgetVoiceMessage({ client: f.client, connectionType: "telnyx-avatar", text: "Read", imageUrl });
  f.client.emit("assistant.event", { type: "widget.image.rejected", message: "Invalid image" });
  await assert.rejects(sent, /Invalid image/);
  assert.deepEqual(f.messages, []);
  assert.equal(f.client.listenerCount("assistant.event"), 0);
  f.client.send = () => f.client.emit("assistant.event", { type: "widget.image.accepted" });
  await sendWidgetVoiceMessage({ client: f.client, connectionType: "telnyx-avatar", text: "Retry", imageUrl });
  assert.deepEqual(f.messages, [["Retry"]]);
});

test("hangup aborts pending avatar images and ignores late acceptance", async () => {
  const f = fixture(), abort = new AbortController();
  const sent = sendWidgetVoiceMessage({ client: f.client, connectionType: "telnyx-avatar", text: "Read", imageUrl, signal: abort.signal });
  abort.abort(new Error("Conversation closed"));
  await assert.rejects(sent, /Conversation closed/);
  f.client.emit("assistant.event", { type: "widget.image.accepted" });
  assert.deepEqual(f.messages, []);
  assert.equal(f.client.listenerCount("assistant.event"), 0);
  await assert.rejects(sendWidgetVoiceMessage({ client: f.client, connectionType: "webrtc", text: "Stale", signal: abort.signal }), /Conversation closed/);
});

test("timeouts and transport errors reject and release image listeners", async () => {
  const f = fixture();
  await assert.rejects(sendWidgetVoiceMessage({ client: f.client, connectionType: "telnyx-avatar", text: "Read", imageUrl, timeoutMs: 1 }), /timed out/);
  f.client.send = () => { throw new Error("Disconnected"); };
  await assert.rejects(sendWidgetVoiceMessage({ client: f.client, connectionType: "telnyx-avatar", text: "Read", imageUrl }), /Disconnected/);
  assert.equal(f.client.listenerCount("assistant.event"), 0);
  f.client.sendConversationMessage = async () => { throw new Error("Not sent"); };
  await assert.rejects(sendWidgetVoiceMessage({ client: f.client, connectionType: "webrtc", text: "Read", imageUrl }), /Not sent/);
});

test("GPT Live images are acknowledged without an unsupported text turn", async () => {
 const handlers = new Map(), sent = [];
 const client = { capabilities: { textInput: false }, on: (n, f) => handlers.set(n, f), off: n => handlers.delete(n), send: f => { sent.push(f); queueMicrotask(() => handlers.get("assistant.event")?.({ type: "widget.image.accepted" })); }, sendConversationMessage: () => assert.fail("GPT Live must receive a spoken question") };
 await sendWidgetVoiceMessage({ client, connectionType: "telnyx-avatar", text: "", imageUrl: "data:image/png;base64,AAAA" });
 assert.equal(sent.length, 1); assert.equal(handlers.size, 0);
 await assert.rejects(sendWidgetVoiceMessage({ client, connectionType: "telnyx-avatar", text: "unsupported" }), /Speak/);
});
