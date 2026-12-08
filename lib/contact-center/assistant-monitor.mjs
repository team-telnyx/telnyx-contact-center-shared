import { createHash } from "node:crypto";
import { scopeFor } from "../authz/effective.mjs";
import { redactExcerpt } from "./journey-summary.mjs";

export const assistantSection = "ai-assistants";
const permissions = [
  "screen:supervisor.monitor.ai-assistants",
  "monitor:read",
  "ai_assistants:read",
  "interactions:read",
];
const denied = () => Object.assign(Error("Assistant monitoring access required"), { status: 403 });

// A standalone call has no queue, agent, team or campaign. Never use an
// unrelated role to satisfy those restrictions, even in a mixed-role grant.
function permitsVoice(grant) {
  return (
    ["queues", "teams", "campaigns"].every((k) => !grant[k] || grant[k].mode === "all") &&
    (!grant.channels || grant.channels.mode === "all" || grant.channels.ids?.includes("voice"))
  );
}

export function monitorAccess({ can, access }, copilot = false) {
  const required = copilot ? [...permissions, "screen:supervisor.ai-copilot", "copilot:use"] : permissions;
  if (!access || !required.every((k) => can(k))) throw denied();
  if (access.wildcard) return () => true;
  const grants = required.map((k) => (scopeFor(access, k)?.grants || []).filter(permitsVoice));
  if (grants.some((g) => !g.length)) throw denied();
  return (assistantId) =>
    grants.every((group) =>
      group.some((grant) => {
        const selection = grant.objects?.ai_assistants;
        return !selection || selection.mode === "all" || selection.ids?.includes(assistantId);
      }),
    );
}

export function publicAssistant({ id, name, state, enrolled, currentUrl, targetUrl }) {
  return { id, name, state, enrolled, currentUrl, targetUrl };
}

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const safe = (value) => redactExcerpt(value).slice(0, 1200);

export function assistantSnapshot(call) {
  // Forget previous answers and discard in-flight inference when a source item was removed.
  const deletion = call.events.findLast((e) => e.type === "conversation.item.deleted")?.id;
  const context = digest([call.id, call.assistantId, call.conversationId, deletion]);
  const confirmed = call.turns.filter((t) => t.isFinal && t.text);
  const turns = confirmed.slice(-80).map((t) => ({
    role: t.role,
    text: safe(t.text),
    at: t.at,
    source: "Telnyx AI",
  }));
  // Leave fragments, arbitrary tool arguments, caller identifiers and raw
  // provider data out of inference. Only stable evidence changes the digest.
  const events = call.events
    .filter(
      (e) =>
        e.kind === "tool_call" ||
        e.kind === "tool_result" ||
        (!e.type.startsWith("response.") && e.type !== "conversation.item.created"),
    )
    .slice(-50)
    .map((e) => ({
      at: e.at,
      label: safe(e.type),
      detail: safe(
        [e.toolName, e.status, e.kind === "tool_result" ? e.detail : null].filter(Boolean).join(" "),
      ).slice(0, 350),
    }));
  const partial = Boolean(
    call.partial ||
      confirmed.length !== call.turns.length ||
      confirmed.length > 80 ||
      call.gaps?.length ||
      !call.connected,
  );
  return {
    id: call.id,
    context,
    channel: "voice",
    kind: "assistant",
    state: call.status,
    started: call.startedAt,
    answered: call.answeredAt,
    asOf: new Date().toISOString(),
    turns,
    events,
    offers: [],
    channelEvents: [],
    partial,
    customerRevision: digest([context, turns.filter((t) => t.role === "customer").slice(-5)]),
    revision: digest([context, call.status, partial, turns, events]),
  };
}

export async function readAssistantSnapshot(pool, authz, input, read) {
  const allowed = monitorAccess(authz, true);
  const unavailable = () => Object.assign(Error("Call not available"), { status: 404 });
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.id)) throw unavailable();
  const call = await read(pool, null, input.id);
  if (!call || !allowed(call.assistantId) || call.endedAt || call.status === "ended") throw unavailable();
  return assistantSnapshot(call);
}
