import { createHash } from "node:crypto";
import { historyMeasurements } from "./history-sla.mjs";
import { journeyRecord } from "./history-journey.mjs";
import { permitsJourney } from "./customer-journey.mjs";
import { RELEASED_CHANNELS } from "../acd/channel-registry.mjs";
import { interactionScopeSql, resolveScope, workItemInScope } from "../authz/scope.mjs";
import { canOpenCopilot } from "../admin-chat/workspaces.mjs";
import { redactExcerpt } from "./journey-summary.mjs";
import { authorizedEvidence, flowEvidence, interactionSnapshot, readWorkEvidence } from "./live-copilot.mjs";

const stamp = (v) => (v && Number.isFinite(new Date(v).getTime()) ? new Date(v).toISOString() : null);
const safe = (v) => redactExcerpt(v).slice(0, 1200);

export function permitsHistoryCopilot(can) {
  return (
    canOpenCopilot(can, "supervisor") &&
    can("screen:supervisor.analytics.call-history") &&
    can("interactions_history:read")
  );
}

// Numeric diarization labels identify speakers, not their roles. Never use them to score a customer.
export function recordingTurns(meta) {
  const start = Date.parse(meta.recording?.recording_started_at);
  const turns = Array.isArray(meta.transcription_speaker_turns) ? meta.transcription_speaker_turns : [];
  const rows = turns
    .filter((t) => t?.text && safe(t.text))
    .map((t) => ({
      role: ["agent", "customer"].includes(t.speaker) ? t.speaker : "unknown",
      source: "Recording",
      at: Number.isFinite(start) && Number.isFinite(t.start) ? stamp(start + t.start * 1000) : null,
      text: safe(t.text),
    }));
  if (!rows.length && safe(meta.transcription_text)) {
    rows.push({ role: "unknown", source: "Recording", at: null, text: safe(meta.transcription_text) });
  }
  return {
    rows,
    partial:
      turns.some((t) => redactExcerpt(t?.text).length > 1200) ||
      (!turns.length && redactExcerpt(meta.transcription_text).length > 1200),
  };
}

async function hasContentAccess(db, authz, row) {
  if (!authz.can("interactions:read")) return false;
  const allowed = async (permission) =>
    workItemInScope(db, await resolveScope(db, authz.user, authz.access, permission), row.id, {
      channel: row.channel,
      queueId: row.queue_id,
      agentId: row.agent_id,
    });
  if (!(await allowed("interactions:read"))) return false;
  if (authz.can("monitor:read") && (await allowed("monitor:read"))) return true;
  return !!(
    await db.query("SELECT 1 FROM acd_segments WHERE work_item_id=$1 AND agent_id=$2 LIMIT 1", [
      row.id,
      authz.user.id,
    ])
  ).rowCount;
}

async function closedRecord(db, authz, { id }) {
  const params = [id, RELEASED_CHANNELS];
  const where = [
    "i.work_item_id=$1",
    "i.terminal_at IS NOT NULL",
    "i.interaction_type=ANY($2::text[])",
    ...interactionScopeSql(
      authz.scope,
      { queue: "i.queue_id", agent: "i.agent_id", workItem: "i.work_item_id", channel: "i.interaction_type" },
      params,
    ),
  ];
  const {
    rows: [r],
  } = await db.query(
    `SELECT i.id,i.interaction_type AS channel,i.direction,i.queue_id,i.agent_id,
      i.queue_name,i.from_name,i.from_number,i.to_number,i.state,i.terminal_at,i.terminal_reason,i.created_at,
      i.answered_at,i.enqueued_at,i.wait_time_seconds,i.talk_time_seconds,i.handle_time_seconds,i.transfer_count,
      i.hold_duration_seconds,i.call_control_id,i.flow_id,i.wrapup_codes,
      coalesce(nullif(trim(concat_ws(' ',i.first_name,i.last_name)),''),i.agent_username) AS agent
    FROM acd_history_interactions i WHERE ${where.join(" AND ")}`,
    params,
  );
  if (!r) throw Object.assign(Error("Not found"), { status: 404 });
  const content = await hasContentAccess(db, authz, r);
  const row = {
    closed: true,
    workItemId: r.id,
    channel: r.channel,
    queueId: r.queue_id,
    callControlId: r.call_control_id,
    flowId: r.flow_id,
  };
  const flow = r.channel === "voice" ? await flowEvidence(db, authz, row) : null;
  const data = await readWorkEvidence(db, row, authz.scope, content);
  if (content && r.channel === "chat" && authz.can("ai_assistants:read")) {
    const {
      rows: [widget],
    } = await db.query(
      `SELECT s.assistant_id AS ai_assistant_id,h.created_at handoff_at,
      h.reason,h.summary,h.intent FROM cc_widget_handoffs h JOIN cc_widget_sessions s ON s.id=h.session_id
      WHERE h.work_item_id=$1 ORDER BY h.created_at DESC LIMIT 1`,
      [id],
    );
    if (widget?.ai_assistant_id) data.link = widget;
  }
  const { details, link, insights } = await authorizedEvidence(db, authz, data, true);
  if (link && r.channel === "chat") {
    details.handoff.status = "Widget";
    details.handoff.insightsStatus = "Not configured";
    details.handoff.summary = safe(link.summary || link.reason);
    details.handoff.fields = link.intent ? [["Intent", safe(link.intent)]] : [];
  }
  if (
    content &&
    ["voice", "video"].includes(r.channel) &&
    !details.turns.some((t) => t.source === "Agent Assist") &&
    authz.can("recordings:read") &&
    (await workItemInScope(db, await resolveScope(db, authz.user, authz.access, "recordings:read"), r.id, {
      channel: r.channel,
      queueId: r.queue_id,
      agentId: r.agent_id,
    }))
  ) {
    const {
      rows: [recording],
    } = await db.query(
      `SELECT t.speaker_turns transcription_speaker_turns,t.text transcription_text,
      jsonb_build_object('recording_started_at',rec.started_at) recording
      FROM acd_transcripts t LEFT JOIN acd_recordings rec ON rec.id=t.recording_id
      WHERE t.work_item_id=$1 AND t.source='recording' ORDER BY t.created_at DESC LIMIT 1`,
      [id],
    );
    if (recording) {
      const { rows, partial } = recordingTurns(recording);
      details.turns.push(...rows);
      details.partial ||= partial;
    }
  }
  const codes = r.wrapup_codes?.length
    ? (
        await db.query(
          "SELECT name FROM cc_wrapup_codes WHERE id=ANY($1::text[]) ORDER BY display_order,name",
          [r.wrapup_codes],
        )
      ).rows.map((c) => safe(c.name))
    : [];
  const milestones = (
    await db.query(
      `SELECT occurred_at,type FROM acd_events WHERE work_item_id=$1
    AND type IN ('hold_started','hold_ended','work_item_transferred','work_item_queue_transferred','consult_started','consult_ended')
    ORDER BY occurred_at,id`,
      [id],
    )
  ).rows;
  details.events.push(
    { at: stamp(r.created_at), label: r.direction, detail: flow?.name || r.channel },
    ...milestones.map((e) => ({ at: stamp(e.occurred_at), label: e.type.replaceAll("_", " ") })),
    { at: stamp(r.terminal_at), label: r.state, detail: safe(r.terminal_reason) },
  );
  const measurements = (await historyMeasurements(db, [id], [authz.scope])).get(id) || [];
  const snapshot = {
    ...details,
    id: r.id,
    closed: true,
    content,
    flow,
    canJourney: permitsJourney(authz.can),
    measurements,
    sla: measurements.at(-1) || null,
    channel: r.channel,
    state: r.state,
    queue: r.queue_name,
    agent: r.agent,
    contact: r.from_name || (r.direction === "outbound" ? r.to_number : r.from_number),
    started: stamp(r.created_at),
    ended: stamp(r.terminal_at),
    answered: stamp(r.answered_at),
    enqueued: stamp(r.enqueued_at),
    waitSeconds: r.wait_time_seconds,
    talkSeconds: r.talk_time_seconds,
    handleSeconds: r.handle_time_seconds,
    transfers: r.transfer_count,
    holdSeconds: r.hold_duration_seconds,
    wrapup: codes,
    terminalReason: safe(r.terminal_reason),
    asOf: new Date().toISOString(),
    context: createHash("sha256")
      .update(
        JSON.stringify([
          authz.user.id,
          r.id,
          authz.scope,
          content,
          link?.ai_assistant_id,
          insights,
          flow?.name,
        ]),
      )
      .digest("hex"),
  };
  return { snapshot, link, insights };
}

export async function historySnapshot(pool, authz, input) {
  if (!permitsHistoryCopilot(authz.can)) throw Object.assign(Error("Forbidden"), { status: 403 });
  // Provider lookups must not hold an open transaction or a checked-out connection.
  if (input.days != null) return journeyRecord(pool, authz, input);
  return interactionSnapshot(pool, authz, input, closedRecord);
}
