import { handoffTimelinePhases } from "../widgets/handoff-timeline.js";

// A visual avatar (for example Elena) is not the assistant's public persona.
// Use the published widget label for its primary assistant and the selected
// source name for an assistant invited later by the agent.
export function conferenceAssistantName(profile, widgetConfig) {
  const primary = profile.source_assistant_id === profile.config?.assistantId;
  const name = primary ? widgetConfig?.components?.messages?.assistantLabel : null;
  return String(name || profile.source_name || "AI assistant").trim() || "AI assistant";
}

export function videoHandoffNoticeKey(handoff) {
  const status = String(handoff?.status || "").trim().toLowerCase();
  if (!["waiting", "assigned", "connected", "failed"].includes(status)) return null;
  const phases = handoffTimelinePhases(handoff);
  return phases.failed ? "handoffFailedMessage" : phases.connected ? "handoffConnectedMessage"
    : phases.assigned ? "handoffAssignedMessage" : "handoffWaitingMessage";
}
