import { normalizeAIMediaSettings } from "../ai/avatar-config.mjs";

// Keep the existing avatar block as the single source of truth for saved
// revisions and public bootstraps. Existing widgets need no migration.
export function widgetVoiceConnectionType(voice) {
  const avatar = normalizeAIMediaSettings(voice?.avatar);
  return avatar.avatarEnabled && avatar.avatarConfig.provider === "telnyx" ? "telnyx-avatar" : "webrtc";
}

export function withWidgetVoiceConnectionType(voice, type) {
  if (!["webrtc", "telnyx-avatar"].includes(type)) throw new Error("Unknown voice connection type");
  const avatar = { ...voice.avatar };
  if (type === "webrtc") {
    // Existing HeyGen/Anam overlays already use the telephone WebRTC transport.
    if (avatar.provider === "telnyx") avatar.enabled = false;
  } else {
    if (avatar.provider !== "telnyx") {
      // Provider-specific identifiers and artwork cannot be reused by Telnyx.
      Object.assign(avatar, { avatarId: null, name: "", previewUrl: "", portraitPreviewUrl: "", landscapePreviewUrl: "", avatarModel: "" });
    }
    Object.assign(avatar, { enabled: true, provider: "telnyx" });
  }
  return { ...voice, avatar };
}
