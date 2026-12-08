import test from "node:test";
import assert from "node:assert/strict";
import {
  monitorSession,
  reduceMonitorEvents,
  monitorProjection,
  reconcileMonitorHistory,
  markMonitorGap,
} from "../lib/ai/assistant-monitor-events.mjs";

const start = "2026-12-08T11:00:00.000Z";
const initial = (args = {}) =>
  monitorSession({ startedAt: start, participant: "v3:primary", historyEnabled: true, redactPii: false, ...args });
const msg = (id, role, content, more = {}) => ({
  type: "conversation.item.created",
  item: { id, role, type: "message", content, status: "completed", ...more },
});
const delta = (item_id, chunk, more = {}) => ({ type: "response.text.delta", item_id, delta: chunk, ...more });
const history = (role, text, at = start) => ({ role, text, sent_at: at, created_at: at });

test("standalone message roles and multipart replies survive empty late frames and duplicate delivery", () => {
  const s = initial();
  reduceMonitorEvents(
    s,
    [
      msg("greeting", "assistant", [{ type: "text", text: "Hi!" }]),
      msg("one", "user", "Question", { participant_id: "v3:primary" }),
      delta("two", "green", { event_id: "1" }),
      delta("two", "green", { event_id: "1" }),
      delta("two", " bike", { content_index: 1 }),
      msg("two", "assistant", [], { status: "incomplete" }),
      delta("two", " electric"),
      msg("three", "system", "hidden system prompt"),
      { type: "conversation.participant.added", participant_id: "v3:another" },
      msg("four", "user", "Consultant", { participant_id: "v3:another" }),
    ],
    start,
  );
  const { turns, summary } = monitorProjection(s);
  assert.deepEqual(
    turns.map((t) => [t.role, t.text, t.isFinal]),
    [
      ["assistant", "Hi!", true],
      ["customer", "Question", true],
      ["assistant", "green electric bike", false],
      ["unknown", "Consultant", true],
    ],
  );
  assert.equal(summary.messageCount, 4);
  assert.equal(summary.eventCount, 9);
  assert.equal(summary.lastMessageFinal, true);
  assert.doesNotMatch(JSON.stringify(s), /v3:|hidden system/);
});

test("tool and telephony events keep only safe names, correlated timing and observable status", () => {
  const s = initial();
  reduceMonitorEvents(
    s,
    [
      { type: "telnyx.call.answered", call_control_id: "v3:hidden" },
      { type: "telnyx.call.dtmf.received", digits: "481512" },
      { type: "session.delegation.created", payload: { context: "hidden" } },
      {
        type: "conversation.item.created",
        item: { type: "function_call", name: "check_status", call_id: "hidden", arguments: "hidden" },
      },
      {
        type: "conversation.item.created",
        item: { type: "function_call_output", status: "failed", call_id: "hidden", output: "hidden" },
        receivedAt: "2026-12-08T11:00:00.342Z",
      },
      { type: "telnyx.call.transfer.failed", to: "hidden" },
      { type: "error", error: { message: "hidden", code: "unexpected_item" } },
      { type: "future.hidden", content: "hidden" },
      { type: "heartbeat" },
    ],
    start,
  );
  const result = monitorProjection(s);
  assert.equal(result.summary.needsAttention, true);
  assert.equal(result.summary.toolCount, 1);
  assert.equal(result.summary.eventCount, 8);
  assert.equal(result.summary.answeredAt, start);
  const output = result.events.find((e) => e.kind === "tool_result");
  assert.equal(output.durationMs, 342);
  assert.equal(output.status, "failed");
  assert.equal(output.toolName, "check_status");
  assert.equal(result.transferStatus, "failed");
  assert.equal(result.events.at(-1).type, "unknown");
  assert.doesNotMatch(JSON.stringify(s), /481512|v3:|future.hidden|"hidden"/);
});

test("history fills missing replies, preserves genuine repeats and never restores deleted replies", () => {
  const s = initial();
  reduceMonitorEvents(
    s,
    [
      delta("a", "Green bicy"),
      msg("b", "user", "Yes"),
      msg("c", "assistant", "Deleted reply"),
      { type: "conversation.item.deleted", item_id: "c" },
    ],
    start,
  );
  markMonitorGap(s, "2026-12-08T11:00:02.000Z");
  s.gaps[0].end = "2026-12-08T11:00:05.000Z";
  const rows = [
    history("assistant", "Green bicycle."),
    history("user", "Yes"),
    history("assistant", "Deleted reply"),
    history("assistant", "Again", "2026-12-08T11:00:03.000Z"),
    history("assistant", "Again", "2026-12-08T11:00:06.000Z"),
  ];
  assert.equal(reconcileMonitorHistory(s, rows, "assistant-a"), true);
  assert.equal(reconcileMonitorHistory(s, rows, "assistant-a"), false);
  reduceMonitorEvents(s, [delta("c", "Deleted reply")]);
  const result = monitorProjection(s);
  assert.deepEqual(
    result.turns.map((t) => t.text),
    ["Green bicycle.", "Yes", "Again", "Again"],
  );
  assert.ok(result.turns.every((t) => t.isFinal));
  assert.ok(result.summary.partial);
});

test("history racing the socket retains one identity and handles a later deletion", () => {
  const s = initial();
  const rows = [history("assistant", "First answer")];
  reconcileMonitorHistory(s, rows, "assistant-a");
  reduceMonitorEvents(s, [delta("a", "First answer")], start);
  reconcileMonitorHistory(s, rows, "assistant-a");
  assert.equal(monitorProjection(s).turns.length, 1);
  reduceMonitorEvents(s, [{ type: "conversation.item.deleted", item_id: "a" }], start);
  reconcileMonitorHistory(s, rows, "assistant-a");
  assert.deepEqual(monitorProjection(s).turns, []);
});

test("deleted streaming replies never reappear from delayed history, including later corrections", () => {
  const s = initial();
  reduceMonitorEvents(s, [delta("a", "Partial repl"), { type: "conversation.item.deleted", item_id: "a" }], start);
  reconcileMonitorHistory(s, [history("assistant", "Partial reply after interruption")], "assistant-a");
  reconcileMonitorHistory(s, [history("assistant", "Later correction")], "assistant-a");
  assert.deepEqual(monitorProjection(s).turns, []);
});

test("history-only deletion matches provider item IDs without removing other redacted messages", () => {
  const s = initial({ redactPii: true });
  const rows = [
    { ...history("user", "Remove this reply"), item_id: "one" },
    { ...history("assistant", "Keep this reply"), id: "two" },
  ];
  reduceMonitorEvents(s, [msg("one", "user", "unredacted")], start);
  reconcileMonitorHistory(s, rows, "assistant-a");
  reduceMonitorEvents(s, [{ type: "conversation.item.deleted", item_id: "one" }], start);
  assert.equal(monitorProjection(s).summary.lastMessage, "Keep this reply");
  reconcileMonitorHistory(s, rows.slice(1), "assistant-a");
  reconcileMonitorHistory(s, rows, "assistant-a");
  assert.deepEqual(
    monitorProjection(s).turns.map((t) => t.text),
    ["Keep this reply"],
  );
  assert.doesNotMatch(JSON.stringify(s), /Remove this reply|unredacted/);
});

test("an unmatchable deletion fences delayed history while preserving live and newer messages", () => {
  const s = initial();
  const rows = [history("user", "History only")];
  reduceMonitorEvents(s, [msg("known", "assistant", "Confirmed")], start);
  reconcileMonitorHistory(s, rows, "assistant-a");
  reduceMonitorEvents(s, [{ type: "conversation.item.deleted", item_id: "missed" }], start);
  assert.doesNotMatch(JSON.stringify(s), /History only/);
  assert.ok(monitorProjection(s).summary.partial);
  const later = "2026-12-08T11:00:04.000Z";
  reconcileMonitorHistory(
    s,
    [...rows, { role: "user", text: "Late", created_at: later }, history("user", "Next", later)],
    "assistant-a",
  );
  assert.deepEqual(
    monitorProjection(s).turns.map((t) => t.text),
    ["Confirmed", "Next"],
  );

  const redacted = initial({ redactPii: true });
  reduceMonitorEvents(
    redacted,
    [msg("one", "user", "raw"), { type: "conversation.item.deleted", item_id: "one" }],
    start,
  );
  reconcileMonitorHistory(redacted, rows, "assistant-a");
  assert.deepEqual(monitorProjection(redacted).turns, []);
});

test("embedded tool calls carry no arguments and resolved failures clear the warning", () => {
  const s = initial();
  const m = msg("1", "assistant", "Let me check.", {
    status: undefined,
    tool_calls: [{ id: "123", function: { name: "inventory", arguments: "do-not-copy" } }],
  });
  const result = (status) => ({
    type: "conversation.item.created",
    item: { role: "tool", tool_call_id: "123", status, content: "do-not-copy" },
  });
  reduceMonitorEvents(s, [m, result("failed")], start);
  assert.ok(monitorProjection(s).summary.needsAttention);
  reduceMonitorEvents(s, [result("completed")], start);
  const { summary, events } = monitorProjection(s);
  assert.ok(summary.lastMessageFinal);
  assert.equal(summary.toolCount, 1);
  assert.equal(summary.needsAttention, false);
  assert.equal(events.at(-1).toolName, "inventory");
  assert.doesNotMatch(JSON.stringify(s), /do-not-copy/);
});

test("privacy, handoff and retention settings fence sensitive transcripts", () => {
  const s = initial({ redactPii: true, caller: "+447123456789" });
  reduceMonitorEvents(s, [msg("one", "user", "Customer name"), delta("two", "Customer name")], start);
  assert.doesNotMatch(JSON.stringify(s), /Customer name|447123456789/);
  reconcileMonitorHistory(s, [history("user", "<PII:name/>")], "assistant-a");
  assert.equal(monitorProjection(s).turns[0].text, "<PII:name/>");
  const sensitive = initial();
  reduceMonitorEvents(
    sensitive,
    [
      delta("a", "My token=hidden"),
      msg("one", "user", "Bearer hidden"),
      { type: "telnyx.assistant.handoff", to_assistant_id: "assistant-b" },
      msg("two", "user", "private after handoff"),
    ],
    start,
  );
  assert.equal(
    reconcileMonitorHistory(sensitive, [history("user", "private after handoff")], "assistant-a"),
    false,
  );
  assert.doesNotMatch(JSON.stringify(sensitive), /hidden|private after/);
  assert.equal(sensitive.endedAt, start);
});

test("bounded snapshots, timeline and event IDs do not increase without limit", () => {
  const s = initial();
  for (let i = 0; i < 1100; i++)
    reduceMonitorEvents(s, [{ ...msg(String(i), "user", "text"), event_id: String(i) }], start);
  assert.equal(s.turns.length, 240);
  assert.equal(s.events.length, 400);
  assert.equal(s.seen.length, 1024);
  assert.equal(s.eventCount, 1100);
  assert.ok(monitorProjection(s).summary.partial);
});
