import { createHash } from "node:crypto";
import { redactExcerpt } from "../contact-center/journey-summary.mjs";

// Only this projection crosses the supervisor or storage boundary. In particular,
// never copy arbitrary tool bodies, routing targets, participant IDs or DTMF.
const token = (value, limit = 80) =>
  typeof value === "string" && /^[a-zA-Z0-9_.-]+$/.test(value) && value.length <= limit ? value : null;
const hash = (value) => createHash("sha256").update(value).digest("hex").slice(0, 32);
const key = (id) => (typeof id === "string" && id.length && id.length <= 512 ? hash(id) : null);
export const MAX_TURNS = 240;
const MAX_EVENTS = 400,
  MAX_TEXT = 8192;
const text = (value) => (typeof value === "string" ? value : "").replaceAll("\0", "").toWellFormed();
const safeText = (value) =>
  redactExcerpt(text(value).slice(0, MAX_TEXT).toWellFormed())
    .replace(/\bv[23]:[\w-]+/g, "[redacted]")
    .replace(/\b(?:\d[ -]?){13,19}\b/g, "[redacted]");
const messageText = (item) =>
  Array.isArray(item?.content)
    ? item.content
        .filter((p) => ["text", "input_text", "output_text"].includes(p?.type))
        .map((p) => text(p.text))
        .join("")
    : text(item?.content ?? item?.text);

const labels = new Map(
  Object.entries({
    "session.created": "Session opened",
    "session.ended": "Session ended",
    "telnyx.call.answered": "Call answered",
    "telnyx.call.hangup": "Call ended",
    "telnyx.call.dtmf.received": "Keypad entry hidden",
    "telnyx.call.machine.detection.ended": "Answering machine detection",
    "telnyx.call.transfer.completed": "Transfer completed",
    "telnyx.call.transfer.failed": "Transfer failed",
    "telnyx.assistant.handoff": "Assistant changed",
    "conversation.participant.added": "Participant joined",
    "conversation.participant.removed": "Participant left",
    "conversation.item.created": "Conversation item",
    "conversation.item.deleted": "Item removed",
    "response.created": "Response started",
    "response.output_item.added": "Output item opened",
    "response.output_item.done": "Output item completed",
    "response.content_part.added": "Content part opened",
    "response.text.delta": "Assistant text fragment",
    "session.delegation.created": "Delegation requested",
    error: "Stream error",
  }),
);

export function monitorSession({ caller, direction, language, startedAt, historyEnabled, redactPii, participant }) {
  return {
    caller: !redactPii && typeof caller === "string" && /^\+?\d{3,16}$/.test(caller) ? caller : null,
    direction: ["inbound", "outbound"].includes(direction) ? direction : "unknown",
    language: token(language, 24),
    startedAt,
    answeredAt: null,
    endedAt: null,
    endReason: null,
    transferStatus: null,
    connected: true,
    gaps: [],
    eventCount: 0,
    toolCount: 0,
    turns: [],
    events: [],
    seen: [],
    tools: [],
    deleted: [],
    participant: key(participant),
    historyEnabled,
    redactPii,
  };
}

export function addMonitorEvent(state, type, at, fields = {}) {
  const id = String(++state.eventCount);
  state.events.push({ id, type, at, title: labels.get(type) || "Other event", detail: "", ...fields });
  if (state.events.length > MAX_EVENTS) {
    state.events.shift();
    state.truncated = true;
  }
}

export function markMonitorGap(state, at) {
  if (!state.connected || state.endedAt) return;
  state.connected = false;
  state.gaps = [...state.gaps, { start: at, end: null }].slice(-50);
  addMonitorEvent(state, "local.disconnected", at, { title: "Event stream disconnected" });
}

function trimTurns(state) {
  let characters = 0;
  for (let i = state.turns.length - 1; i >= 0; i--) {
    const turn = state.turns[i];
    characters += turn.text.length;
    if (state.turns.length - i > MAX_TURNS || characters > 128000) {
      state.turns.splice(0, i + 1);
      state.truncated = true;
      break;
    }
  }
}

function toolEvent(state, item, at) {
  const output =
    ["function_call_output", "tool_result", "tool_call_output"].includes(item.type) || item.role === "tool";
  if (!output && !["function_call", "tool_call"].includes(item.type)) return null;
  const id = key(item.call_id || item.tool_call_id || item.id);
  const prior = id && state.tools.find((t) => t.id === id);
  const toolName = prior?.toolName || token(item.name || item.tool_name || item.function?.name) || "Tool";
  if (!output) {
    if (!prior) {
      state.toolCount++;
      if (id) state.tools = [...state.tools, { id, at, toolName }].slice(-100);
    }
    return { kind: "tool_call", title: "Tool call", toolName, detail: toolName, status: "requested" };
  }
  const status =
    item.error || ["failed", "error"].includes(item.status)
      ? "failed"
      : item.status === "completed"
        ? "completed"
        : "received";
  if (prior) prior.failed = status === "failed";
  else if (status === "failed") state.unmatchedToolError = true;
  const durationMs = prior ? Math.max(0, Date.parse(at) - Date.parse(prior.at)) : null;
  return {
    kind: "tool_result",
    title: "Tool result",
    status,
    toolName,
    durationMs,
    detail: [toolName, status, durationMs == null ? null : durationMs + " ms"].filter(Boolean).join(" · "),
  };
}

function roleFor(state, item) {
  if (item.role === "assistant") return "assistant";
  if (item.role !== "user") return null;
  if (item.participant_id)
    return state.participant && key(item.participant_id) === state.participant ? "customer" : "unknown";
  return state.multiple ? "unknown" : "customer";
}

function message(state, event, id, at) {
  const delta = event.type === "response.text.delta";
  const item = event.item || {};
  const role = delta ? "assistant" : roleFor(state, item);
  if (!role || !id || state.deleted.includes(id) || (!delta && item.type && item.type !== "message")) return {};
  const title =
    role === "assistant" ? "Assistant message" : role === "customer" ? "Caller message" : "Participant message";
  const fields = delta ? {} : { title };
  // Live text is unredacted even when Telnyx redacts stored history. For
  // those assistants publish only provider-redacted messages from history.
  if (state.redactPii) return fields;
  let turn = state.turns.find((t) => t.id === id || t.socketId === id);
  if (turn?.historyKey || turn?.isFinal) return fields;
  if (!turn) {
    turn = { id, role, at, text: "", parts: {}, isFinal: false };
    state.turns.push(turn);
  }
  if (delta) {
    const index = event.content_index ?? 0;
    if (!Number.isInteger(index) || index < 0 || index >= 32 || typeof event.delta !== "string") return fields;
    const available = MAX_TEXT - turn.text.length;
    if (event.delta.length > available) state.truncated = true;
    turn.parts[index] = (turn.parts[index] || "") + text(event.delta.slice(0, available));
    turn.text = Object.values(turn.parts).join("");
  } else {
    const body = messageText(item);
    if (!body.trim()) return fields;
    if (body.length > MAX_TEXT) state.truncated = true;
    turn.text = body.slice(0, MAX_TEXT).toWellFormed();
    turn.isFinal = item.status === "completed" || (!item.status && event.type !== "response.output_item.added");
    turn.parts = turn.isFinal ? {} : { 0: turn.text };
  }
  // Keep the live cache free of raw credentials and common sensitive data,
  // including matches that span multiple chunks or content parts.
  const masked = safeText(turn.text);
  if (masked !== turn.text.trim()) {
    turn.text = masked + (/\s$/.test(turn.text) ? " " : "");
    turn.parts = turn.isFinal ? {} : { 0: turn.text };
  }
  return fields;
}

export function reduceMonitorEvents(state, events, now = new Date().toISOString()) {
  const before = state.eventCount;
  for (const e of events) {
    if (!e || typeof e.type !== "string" || e.type === "heartbeat") continue;
    if (state.endedAt && (e.type !== "session.ended" || state.handoff)) continue;
    const eventId = key(e.event_id);
    if (eventId) {
      if (state.seen.includes(eventId)) continue;
      state.seen.push(eventId);
      if (state.seen.length > 1024) state.seen.shift();
    }
    const at = e.receivedAt || now;
    const type = labels.has(e.type) ? e.type : "unknown";
    const itemId = key(e.item_id || e.item?.id);
    let fields = itemId ? { itemId } : {};
    const responseId = key(e.response_id || e.response?.id);
    if (responseId) fields.responseId = responseId;
    switch (type) {
      case "conversation.item.created":
      case "response.output_item.added":
      case "response.output_item.done":
      case "response.text.delta": {
        const tool = e.item && toolEvent(state, e.item, at);
        Object.assign(fields, tool || message(state, e, itemId, at));
        if (type.startsWith("response.output") && !tool) delete fields.title;
        if (!tool && e.item?.role === "assistant" && Array.isArray(e.item.tool_calls)) {
          for (const call of e.item.tool_calls.slice(0, 32)) {
            if (!call?.function?.name) continue;
            addMonitorEvent(state, type, at, {
              ...fields,
              ...toolEvent(state, { type: "function_call", id: call.id, function: call.function }, at),
            });
          }
        }
        break;
      }
      case "conversation.item.deleted": {
        if (!itemId) break;
        const turn = state.turns.find((t) => t.id === itemId || t.socketId === itemId || t.providerId === itemId);
        if (state.deleted.includes(itemId)) break;
        state.deleted = [...state.deleted, itemId].slice(-MAX_TURNS);
        if (!turn) {
          // Redacted and missed socket items may have no matching identifier
          // in Conversations. Hide ambiguous history immediately, including
          // delayed replays, without discarding socket-confirmed turns.
          state.historyCutoff = at;
          state.turns = state.turns.filter((t) => t.id !== t.historyKey || t.socketId);
        }
        if (turn) {
          // Preserve only a signature for filtering delayed history.
          turn.deleted = true;
          const normalized = normalize(turn.text);
          turn.digest = hash(normalized);
          turn.deletedLength = normalized.length;
          turn.text = "";
          turn.parts = {};
        }
        break;
      }
      case "conversation.participant.added":
        state.multiple = true;
        break;
      case "telnyx.call.answered":
        state.answeredAt ||= at;
        break;
      case "telnyx.call.transfer.completed":
      case "telnyx.call.transfer.failed":
        fields.status = state.transferStatus = type.endsWith("completed") ? "completed" : "failed";
        break;
      case "telnyx.call.machine.detection.ended":
        fields.detail = token(e.result) || "";
        break;
      case "telnyx.assistant.handoff":
        if (!state.historyEnabled) {
          state.turns = [];
          state.events = [];
          state.caller = null;
          state.tools = [];
        }
        state.handoff =
          token(e.to_assistant_id || e.new_assistant_id || e.target_assistant_id || e.assistant_id || e.to?.id) ||
          "unknown";
        state.endedAt = at;
        state.connected = false;
        state.endReason = "assistant_handoff";
        state.historyEnabled = false;
        break;
      case "session.ended":
      case "telnyx.call.hangup":
        state.connected = false;
        state.endedAt ||= at;
        state.endReason = token(e.cause || e.reason) || state.endReason || "ended";
        state.transferStatus = token(e.transfer_status) || state.transferStatus;
        fields.detail = state.endReason;
        if (Number.isFinite(e.duration_sec) && e.duration_sec >= 0) state.durationSeconds = e.duration_sec;
        break;
      case "error":
        state.streamError = true;
        fields.detail = token(e.error?.code || e.code) || "Event rejected";
        break;
    }
    addMonitorEvent(state, type, at, fields);
  }
  trimTurns(state);
  return state.eventCount !== before;
}

const normalize = (value) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function score(turn, target, state) {
  if (turn.historyKey || turn.role !== target.role) return Infinity;
  const distance = Math.abs(Date.parse(turn.at) - Date.parse(target.at));
  if (
    distance > 15000 ||
    state.gaps.some(({ start, end }) => target.at >= start && end && target.at < end && turn.at >= end)
  )
    return Infinity;
  const a = normalize(turn.text),
    b = normalize(target.text);
  if (turn.deleted)
    return turn.deletedLength && turn.digest === hash(b.slice(0, turn.deletedLength)) ? distance : Infinity;
  if (!a || !b) return Infinity;
  if (a === b) return distance;
  if (!turn.isFinal && (a.startsWith(b) || b.startsWith(a) || a.slice(0, 8) === b.slice(0, 8)))
    return distance + 1000;
  return Infinity;
}

// Messages have no stable item ID in the Conversations API. Reconcile in
// chronological order, matching each provider message to at most one turn.
export function reconcileMonitorHistory(state, messages, assistantId) {
  if (!state.historyEnabled || state.handoff || !Array.isArray(messages)) return false;
  // A handoff can be lost during a connection gap. User messages generally
  // lack an assistant ID, so a mixed history is unsafe even after filtering.
  if (messages.some((m) => m?.metadata?.assistant_id && m.metadata.assistant_id !== assistantId)) {
    state.historyEnabled = false;
    state.connected = false;
    state.handoff = "unknown";
    state.endReason = "assistant_changed";
    state.endedAt ||= new Date().toISOString();
    state.turns = [];
    state.events = [];
    state.tools = [];
    state.caller = null;
    addMonitorEvent(state, "local.assistant_changed", state.endedAt, {
      title: "Assistant change detected in history",
    });
    return true;
  }
  let changed = false;
  const ordered = messages
    .slice(0, MAX_TURNS)
    .reverse()
    .sort((a, b) => Date.parse(a?.sent_at || a?.created_at) - Date.parse(b?.sent_at || b?.created_at));
  const byHistory = new Map(state.turns.filter((t) => t.historyKey).map((t) => [t.historyKey, t]));
  const occurrences = new Map();
  for (const m of ordered) {
    if (!m || !["assistant", "user"].includes(m.role)) continue;
    const when = Date.parse(m.sent_at || m.created_at);
    const body = safeText(messageText(m));
    if (!Number.isFinite(when) || !body) continue;
    const role = roleFor(state, m),
      at = new Date(when).toISOString();
    if (state.truncated && state.turns.length && at < state.turns[0].at) continue;
    if (state.endedAt && at > state.endedAt) continue;
    const identity = [role, m.id || m.created_at, m.sent_at].join(":");
    const occurrence = occurrences.get(identity) || 0;
    occurrences.set(identity, occurrence + 1);
    const historyKey = hash(identity + ":" + occurrence);
    const providerId = key(m.item_id || m.id);
    if (providerId && state.deleted.includes(providerId)) continue;
    const current = byHistory.get(historyKey);
    if (current?.deleted) continue;
    const candidate =
      !current || (!current.socketId && current.id === historyKey)
        ? state.turns
            .map((t) => ({ t, rank: score(t, { role, at, text: body }, state) }))
            .filter((t) => Number.isFinite(t.rank))
            .sort((a, b) => a.rank - b.rank)[0]?.t
        : null;
    if (
      !current &&
      !candidate &&
      state.historyCutoff &&
      (!Number.isFinite(Date.parse(m.sent_at)) || at <= state.historyCutoff)
    )
      continue;
    if (current && candidate) {
      current.socketId = candidate.id;
      if (candidate.deleted) {
        current.deleted = true;
        current.text = "";
      }
      state.turns.splice(state.turns.indexOf(candidate), 1);
      changed = true;
    }
    const turn = current || candidate || { id: historyKey, role, at };
    if (!current && !candidate) state.turns.push(turn);
    if (turn.deleted && !turn.historyKey) {
      turn.historyKey = historyKey;
      byHistory.set(historyKey, turn);
      changed = true;
    }
    if ((current && turn.text === body) || turn.deleted) continue;
    Object.assign(turn, { historyKey, providerId, text: body, at, isFinal: true, parts: {} });
    byHistory.set(historyKey, turn);
    changed = true;
  }
  if (messages.length > MAX_TURNS && !state.truncated) {
    state.truncated = true;
    changed = true;
  }
  if (changed) {
    state.turns.sort((a, b) => a.at.localeCompare(b.at));
    trimTurns(state);
  }
  return changed;
}

export function monitorSummary(state) {
  const turns = state.turns.filter((t) => t.text && !t.deleted);
  const last = turns.at(-1);
  return {
    caller: state.caller,
    direction: state.direction,
    language: state.language,
    startedAt: state.startedAt,
    answeredAt: state.answeredAt,
    connected: state.connected,
    partial: Boolean(
      state.gaps.length ||
        state.truncated ||
        state.historyCutoff ||
        state.redactPii ||
        (!state.connected && !state.endedAt),
    ),
    lastMessage: safeText(last?.text).slice(0, 200).toWellFormed(),
    lastRole: last?.role || null,
    lastMessageFinal: last?.isFinal === true,
    needsAttention: Boolean(
      state.streamError ||
        state.transferStatus === "failed" ||
        state.unmatchedToolError ||
        state.tools.some((t) => t.failed),
    ),
    messageCount: turns.length,
    toolCount: state.toolCount,
    eventCount: state.eventCount,
  };
}

export function monitorProjection(state) {
  const turns = state.turns
    .filter((t) => t.text && !t.deleted)
    .map((t) => ({ id: t.id, role: t.role, at: t.at, text: safeText(t.text), isFinal: t.isFinal }));
  return {
    summary: monitorSummary(state),
    turns,
    events: state.events,
    gaps: state.gaps,
    endedAt: state.endedAt,
    endReason: state.endReason,
    transferStatus: state.transferStatus,
    durationSeconds: state.durationSeconds ?? null,
  };
}
