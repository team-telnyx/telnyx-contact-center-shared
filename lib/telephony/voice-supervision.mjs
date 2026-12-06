export const VOICE_SUPERVISION_PHONE_REQUIRED =
  "Choose a phone in this session to supervise voice calls.";

// This is the current login's choice, never the account-wide selected endpoint.
// Video supervision joins a room and does not use this phone requirement.
export function voiceSupervisionUnavailable(choice) {
  return !["webrtc", "deskphone", "sip"].includes(choice?.kind);
}
