import test from "node:test";
import assert from "node:assert/strict";
import { conferenceAssistantName, videoHandoffNoticeKey } from "../lib/video/presentation.mjs";

test("the visible persona follows the published assistant label, not the visual avatar", () => {
  const profile = { source_assistant_id: "skye", source_name: "Skye Video PROD", config: { assistantId: "skye", avatar: { name: "Elena" } } };
  const widget = { components: { messages: { assistantLabel: "Skye" } } };
  assert.equal(conferenceAssistantName(profile, widget), "Skye");
  assert.equal(conferenceAssistantName(profile, { components: { messages: { assistantLabel: "Travel concierge" } } }), "Travel concierge");
  assert.equal(conferenceAssistantName({ ...profile, source_assistant_id: "eva", source_name: "Eva" }, widget), "Eva");
  assert.equal(conferenceAssistantName(profile, null), "Skye Video PROD");
  assert.equal(conferenceAssistantName({}, null), "AI assistant");
});

test("queue notices begin at human handoff and never appear during the AI-only conversation", () => {
  for (const status of [undefined, "ai", "starting", "disconnected", "completed", "unknown"])
    assert.equal(videoHandoffNoticeKey({ status, queueName: "Sales" }), null);
  for (const [status, expected] of [["waiting", "Waiting"], ["assigned", "Assigned"], ["connected", "Connected"], ["failed", "Failed"]])
    assert.equal(videoHandoffNoticeKey({ status }), `handoff${expected}Message`);
  assert.equal(videoHandoffNoticeKey({ status: "waiting", agentConnected: true }), "handoffConnectedMessage");
});
