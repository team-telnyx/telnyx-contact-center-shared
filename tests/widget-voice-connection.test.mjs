import { test } from "node:test";
import assert from "node:assert/strict";
import { createDefaultWidgetConfig, parseWidgetConfig, publicWidgetConfig } from "../lib/widgets/config.js";
import { widgetVoiceConnectionType, withWidgetVoiceConnectionType } from "../lib/widgets/voice-connection.mjs";
import { usesTelnyxAvatar } from "../lib/ai/telnyx-avatar.mjs";

test("legacy revisions, saved drafts and public runtime agree on connection type", () => {
  for (const provider of ["telnyx", "heygen", "anam"]) for (const enabled of [false, true]) {
    const config = createDefaultWidgetConfig();
    config.channels.voice.enabled = true;
    config.channels.voice.avatar = { ...config.channels.voice.avatar, provider, enabled, avatarId: provider === "telnyx" ? "elena" : "513fd1b7-7ef9-466d-9af2-344e51eeb833" };
    const expected = enabled && provider === "telnyx" ? "telnyx-avatar" : "webrtc";
    const saved = parseWidgetConfig(JSON.parse(JSON.stringify(config)));
    assert.equal(widgetVoiceConnectionType(saved.channels.voice), expected);
    assert.equal(widgetVoiceConnectionType(publicWidgetConfig(saved).channels.voice), expected);
    assert.equal(usesTelnyxAvatar(saved), expected === "telnyx-avatar");
  }
  assert.equal(widgetVoiceConnectionType({}), "webrtc");
});

test("switching and reloading keeps the selected avatar and unrelated voice settings", () => {
  const config = parseWidgetConfig(createDefaultWidgetConfig());
  const voice = { ...config.channels.voice, enabled: true, assistantId: "assistant-test", region: "eu", avatar: { ...config.channels.voice.avatar, enabled: true, avatarId: "elena", backgroundId: "office" } };
  const original = structuredClone(voice);
  config.channels.voice = withWidgetVoiceConnectionType(voice, "webrtc");
  const saved = parseWidgetConfig(JSON.parse(JSON.stringify(config)));
  assert.equal(widgetVoiceConnectionType(saved.channels.voice), "webrtc");
  assert.deepEqual(withWidgetVoiceConnectionType(saved.channels.voice, "telnyx-avatar"), original);
  assert.deepEqual(voice, original, "editing does not mutate the previous revision");
});

test("external avatars retain WebRTC; changing provider clears only provider-specific fields", () => {
  const voice = createDefaultWidgetConfig().channels.voice;
  voice.avatar = { ...voice.avatar, enabled: true, provider: "anam", avatarId: "513fd1b7-7ef9-466d-9af2-344e51eeb833", name: "External", avatarModel: "cara-4", previewUrl: "https://example.com/avatar.png", displayFormat: "landscape" };
  assert.deepEqual(withWidgetVoiceConnectionType(voice, "webrtc"), voice);
  const native = withWidgetVoiceConnectionType(voice, "telnyx-avatar");
  assert.equal(widgetVoiceConnectionType(native), "telnyx-avatar");
  assert.equal(native.avatar.avatarId, null);
  assert.equal(native.avatar.previewUrl, "");
  assert.equal(native.avatar.avatarModel, "");
  assert.equal(native.avatar.displayFormat, "landscape");
  assert.throws(() => withWidgetVoiceConnectionType(voice, "unknown"), /Unknown voice connection/);
});
