import { createHash } from "node:crypto";
import { readLiveInteractions } from "../acd/live-interactions.mjs";
import { interactionInScope, resolveScope } from "../authz/scope.mjs";
import { toolScope, visibleIds } from "../admin-chat/tool-scope.mjs";
import { canOpenCopilot } from "../admin-chat/workspaces.mjs";
import { getCallEvents } from "../call-monitor-store.js";
import { mergeAgentAssistTranscriptions } from "../agent-assist/history-merge.mjs";
import { transcriptSpeaker } from "../agent-assist/transcription-speaker.mjs";
import { redactExcerpt } from "./journey-summary.mjs";
import { readLiveHandoff } from "./live-copilot-handoff.mjs";

import { assistantSection, readAssistantSnapshot } from "./assistant-monitor.mjs";
export const sections = ["agents", "queues", "interactions", assistantSection];
export function permitsLiveCopilot(can, section) {
  return (
    sections.includes(section) &&
    canOpenCopilot(can, "supervisor") &&
    can("monitor:read") &&
    can("screen:supervisor.monitor." + section)
  );
}
const scoped = (scope, row) =>
  interactionInScope(scope, {
    channel: row.channel,
    queueIds: [row.queueId],
    agentIds: [row.agentUserId],
  });
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const safe = (v) => redactExcerpt(v).slice(0, 1200);
const stamp = (t) => (t && Number.isFinite(Date.parse(t)) ? new Date(t).toISOString() : null);
const byDate = (a, b) => Date.parse(a.at) - Date.parse(b.at);
const item = (at, label, detail) => ({ at: stamp(at), label, detail });
const humanize = (v) => String(v || "").replaceAll("_", " ");
const unavailable = () => Object.assign(Error("Interaction no longer available"), { status: 404 });

export function selectLiveRow(rows, id, scope, section) {
  const row = rows.find((r) => r.id === id);
  if (
    !row ||
    row.state === "wrapup" ||
    !scoped(scope, row) ||
    (section === "queues" && !row.queueId) ||
    (section === "agents" && !row.agentUserId)
  )
    throw unavailable();
  if (row.parentInteractionId && !rows.some((p) => p.id === row.parentInteractionId && scoped(scope, p)))
    throw unavailable();
  return row;
}

export function liveTraffic(rows, row, scope) {
  if (!row.queueId) return null;
  const visible = rows.filter((r) => !r.legId && r.queueId === row.queueId && scoped(scope, r));
  const waiting = visible.filter((r) => ["queued", "offered"].includes(r.coreState));
  const waits = waiting.map((r) => r.waitSeconds).filter(Number.isFinite);
  return {
    waiting: waiting.length,
    active: visible.filter((r) => r.coreState === "active").length,
    longest: waits.length ? Math.max(...waits) : null,
  };
}

export function transcriptTurns(session, artifact) {
  return mergeAgentAssistTranscriptions(artifact || [], session || [])
    .filter(
      (t) => !t.deleted && t.isFinal !== false && t.is_final !== false && t.track && t.track !== "unknown",
    )
    .map((t) => ({
      at: stamp(t.timestamp),
      role: transcriptSpeaker(t.track),
      text: safe(t.transcript || t.text),
      source: t.source === "telnyx_assistant_history" ? "Telnyx AI" : "Agent Assist",
      score:
        transcriptSpeaker(t.track) === "customer" &&
        Number.isFinite(t.sentimentScore) &&
        t.sentimentScore >= 0 &&
        t.sentimentScore <= 100 &&
        t.sentiment
          ? Math.round(t.sentimentScore * 2 - 100)
          : null,
    }))
    .filter((t) => t.text && t.at);
}

async function granted(db, authz, key, id) {
  if (!authz.can(key)) return false;
  const { user, access } = authz;
  const ids = visibleIds(await toolScope(await resolveScope(db, user, access, key), access, key, db, user));
  return ids === null || (id && ids.includes(id));
}

export async function flowEvidence(db, authz, row) {
  const records = getCallEvents(row.callControlId).filter(
    (e) => e.call_control_id === row.callControlId && e.direction === "executed",
  );
  const execution =
    row.closed && row.callControlId && authz.can("call_flows:monitor")
      ? (
          await db.query(
            `SELECT flow_id,started_at,completed_at,status FROM voice_flow_executions
        WHERE call_control_id=$1 AND ($2::text IS NULL OR flow_id::text=$2) ORDER BY started_at DESC LIMIT 1`,
            [row.callControlId, row.flowId || null],
          )
        ).rows[0]
      : null;
  const id = row.flowId || execution?.flow_id || records.find((e) => e.flow_id)?.flow_id;
  if (!id || !(await granted(db, authz, "call_flows:monitor", id))) return null;
  const {
    rows: [flow],
  } = await db.query("SELECT name FROM voice_flows WHERE id=$1", [id]);
  // getFlowExecutionEvents drains monitor SSE. Use only the per-call, non-consuming log.
  return {
    name: flow?.name || id,
    ...(execution && {
      started: stamp(execution.started_at),
      ended: stamp(execution.completed_at),
      status: execution.status,
    }),
    steps: records
      .filter((e) => e.flow_id === id)
      .slice(-80)
      .map((e) => {
        const p = e.payload;
        const output = ["string", "number"].includes(typeof p.output) ? safe(p.output).slice(0, 60) : "";
        return item(
          e.timestamp,
          safe(p.node_label || p.node_type || p.node_id),
          [p.node_type, p.success === false ? "Failed" : "", output].filter(Boolean).join(" · "),
        );
      }),
  };
}

export async function readWorkEvidence(db, row, scope, content) {
  const id = row.workItemId;
  const query = async (sql) => (await db.query(sql, [id])).rows;
  const visible = (r) =>
    scoped(scope, { channel: row.channel, queueId: r.queue_id, agentUserId: r.agent_id });
  const segments =
    await query(`SELECT s.kind,s.queue_id,s.agent_id,s.started_at,s.answered_at,s.ended_at,s.outcome,
    q.name queue,coalesce(nullif(concat_ws(' ',u.first_name,u.last_name),''),u.username) agent
    FROM acd_segments s LEFT JOIN cc_queues q ON q.id=s.queue_id LEFT JOIN users u ON u.id=s.agent_id
    WHERE s.work_item_id=$1 ORDER BY s.seq`);
  const events = segments.filter(visible).flatMap((s) => {
    const label = s.kind === "queue_wait" ? "Queue" : humanize(s.kind);
    return [
      item(s.answered_at || s.started_at, label, s.agent || s.queue),
      ...(s.ended_at ? [item(s.ended_at, label + " ended", humanize(s.outcome))] : []),
    ];
  });
  const offers = (
    await query(`SELECT o.agent_id,o.created_at,o.terminal_at,o.state,o.outcome_reason,
    coalesce(nullif(concat_ws(' ',u.first_name,u.last_name),''),u.username) agent,
    (SELECT queue_id FROM acd_segments WHERE work_item_id=o.work_item_id AND kind='queue_wait' AND started_at<=o.created_at ORDER BY seq DESC LIMIT 1) queue_id
    FROM acd_offers o LEFT JOIN users u ON u.id=o.agent_id WHERE o.work_item_id=$1 ORDER BY o.generation DESC LIMIT ${row.closed ? 501 : 50}`)
  )
    .filter(visible)
    .reverse()
    .map((o) => ({
      ...item(
        o.created_at,
        o.agent || "Offer",
        [o.state, humanize(o.outcome_reason)].filter(Boolean).join(" · "),
      ),
      end: stamp(o.terminal_at),
    }));
  let partial = offers.length > 500;
  const channelEvents = [],
    turns = [];
  let link = null;
  if (row.channel === "voice") {
    for (const l of await query(
      "SELECT role,state,created_at,answered_at,bridged_at,ended_at,ended_reason,agent_id FROM acd_legs WHERE work_item_id=$1 ORDER BY created_at",
    )) {
      if (!visible({ ...l, queue_id: row.queueId })) continue;
      for (const [at, status] of [
        [l.created_at, "Created"],
        [l.answered_at, "Answered"],
        [l.bridged_at, "Bridged"],
        [l.ended_at, l.ended_reason || "Ended"],
      ])
        if (at) channelEvents.push(item(at, humanize(l.role), status));
    }
    const hooks = await query(`SELECT e.event_type,e.status,e.occurred_at FROM acd_webhook_events e
      WHERE e.payload->>'call_control_id' IN (SELECT provider_call_id FROM acd_legs WHERE work_item_id=$1 AND role='customer')
      ORDER BY e.received_at DESC LIMIT ${row.closed ? 501 : 30}`);
    partial ||= hooks.length > 500;
    channelEvents.push(...hooks.map((e) => item(e.occurred_at, e.event_type, e.status)));
  }
  if (row.channel === "video") {
    const rooms = await query(
      "SELECT state,started_at,updated_at,jsonb_array_length(CASE WHEN jsonb_typeof(participants)='array' THEN participants END) participants FROM acd_video_sessions WHERE work_item_id=$1",
    );
    for (const room of rooms)
      channelEvents.push(
        item(room.started_at, "Room started"),
        item(
          room.updated_at,
          room.state,
          room.participants == null ? null : room.participants + " participants",
        ),
      );
  }
  if (content && ["voice", "video"].includes(row.channel)) {
    const [session] = await query(`SELECT s.transcriptions,s.ai_summary,s.ai_handoff_received_at,
      w.name workflow,w.ai_assistant_id,w.insight_group_id,w.insight_summary_id,w.insight_slots_id,
      i.attributes->>'ai_call_control_id' ai_call_control_id,
      (SELECT segments FROM acd_transcripts WHERE work_item_id=i.id AND source_event_id='agent-assist-history:'||i.id::text LIMIT 1) artifact,
      (SELECT h.created_at FROM aa_ai_handoff_events h WHERE h.work_item_id=i.id ORDER BY created_at LIMIT 1) handoff_at
      FROM acd_work_items i LEFT JOIN LATERAL (SELECT * FROM aa_workflow_sessions WHERE work_item_id=i.id ORDER BY started_at DESC LIMIT 1) s ON true
      LEFT JOIN aa_workflows w ON w.id::text=coalesce(i.attributes#>>'{agent_assist_config,workflow_id}',s.workflow_id::text)
      WHERE i.id=$1`);
    if (session) {
      turns.push(...transcriptTurns(session.transcriptions, session.artifact));
      if (session.ai_call_control_id || session.handoff_at || session.ai_handoff_received_at) link = session;
    }
  }
  if (content && ["email", "whatsapp", "sms", "chat"].includes(row.channel)) {
    const messages = await query(`SELECT m.sender_role,m.body,m.created_at,s.parts,
      coalesce(s.status,w.status,e.status) status,coalesce(s.occurred_at,w.occurred_at) status_at
      FROM acd_messages m LEFT JOIN cc_sms_messages s ON s.message_id=m.id
      LEFT JOIN cc_whatsapp_messages w ON w.message_id=m.id LEFT JOIN cc_email_messages e ON e.message_id=m.id
      WHERE m.work_item_id=$1 AND m.sender_role IN ('agent','customer','assistant') ORDER BY m.seq DESC LIMIT ${row.closed ? 501 : 81}`);
    partial ||= messages.length > 500;
    for (const m of messages.reverse()) {
      if (row.closed && redactExcerpt(m.body).length > 1200) partial = true;
      const text = safe(m.body);
      if (text) turns.push({ at: stamp(m.created_at), role: m.sender_role, text, source: row.channel });
      channelEvents.push(item(m.created_at, m.sender_role, "Message stored"));
      if (m.status)
        channelEvents.push(
          item(
            m.status_at,
            m.sender_role,
            [m.status, m.parts ? m.parts + " parts" : ""].filter(Boolean).join(" · "),
          ),
        );
    }
    if (row.channel === "email") {
      const receipts = await query(
        `SELECT d.status,d.occurred_at FROM cc_email_deliveries d JOIN acd_messages m ON m.id=d.message_id WHERE m.work_item_id=$1 AND d.kind<>'bcc' ORDER BY d.occurred_at DESC LIMIT ${row.closed ? 501 : 40}`,
      );
      partial ||= receipts.length > 500;
      channelEvents.push(...receipts.map((d) => item(d.occurred_at, "Delivery receipt", d.status)));
    }
  }
  return {
    events,
    offers,
    channelEvents: channelEvents.sort(byDate),
    turns,
    link,
    ...(row.closed && { partial }),
  };
}

async function localSnapshot(db, authz, { id, section }) {
  if (!permitsLiveCopilot(authz.can, section)) throw Object.assign(Error("Forbidden"), { status: 403 });
  const { interactions: rows } = await readLiveInteractions(db);
  const row = selectLiveRow(rows, id, authz.scope, section);
  const content =
    !row.legId &&
    authz.can("interactions:read") &&
    scoped(await resolveScope(db, authz.user, authz.access, "interactions:read"), row);
  const flow = row.channel === "voice" ? await flowEvidence(db, authz, row) : null;
  const data =
    row.workItemId && !row.legId
      ? await readWorkEvidence(db, row, authz.scope, content)
      : { events: [], offers: [], channelEvents: [], turns: [], link: null };
  const { details, link, insights, assistant, canAI } = await authorizedEvidence(db, authz, data);
  const sla = row.sla;
  const snapshot = {
    context: digest([
      authz.user.id,
      id,
      row.queueId,
      row.agentUserId,
      content,
      canAI,
      insights,
      assistant,
      flow?.name,
      authz.scope,
    ]),
    monitor: Object.fromEntries(
      [
        "id",
        "workItemId",
        "channel",
        "direction",
        "conversationId",
        "state",
        "capabilities",
        "agentUserId",
        "agentName",
        "agentUsername",
        "queueId",
        "queueName",
        "callControlId",
        "agentCallControlId",
        "supervisionCallControlId",
        "callSessionId",
        "customerName",
        "fromNumber",
        "toNumber",
        "answeredAt",
        "createdAt",
      ].map((key) => [key, row[key]]),
    ),
    id,
    asOf: new Date().toISOString(),
    channel: row.channel,
    state: row.state,
    kind: row.kind,
    queue: row.queueName,
    agent: row.agentName || row.agentUsername,
    contact: row.customerName || row.fromNumber,
    started: stamp(row.createdAt),
    answered: stamp(row.answeredAt),
    enqueued: stamp(row.enqueuedAt),
    waitEnd: stamp(row.waitEndedAt),
    waitSeconds: row.enqueuedAt ? row.waitSeconds : null,
    waitingReason: row.waitingReason,
    content,
    traffic: liveTraffic(rows, row, authz.scope),
    sla: sla && {
      state: sla.state,
      started: stamp(sla.started_at),
      source: sla.policy?.source,
      deadline: stamp(sla.deadline_at),
      served: stamp(sla.served_at),
      reason: sla.excluded_reason,
      atRisk: sla.at_risk,
    },
    ...details,
    flow,
  };
  return { snapshot, link, insights };
}

export async function authorizedEvidence(db, authz, data, closed = false) {
  const { link, ...details } = data;
  const assistant = link?.ai_assistant_id;
  const canAI = !!(assistant && (await granted(db, authz, "ai_assistants:read", assistant)));
  const insights = canAI && (await granted(db, authz, "ai_insights:read", link.insight_group_id));
  if (!canAI) details.turns = details.turns.filter((t) => t.source !== "Telnyx AI" && t.role !== "assistant");
  if (link && (!closed || canAI)) {
    details.handoff = {
      workflow: canAI ? link.workflow : null,
      assistant: canAI ? assistant : null,
      at: stamp(link.ai_handoff_received_at || link.handoff_at),
      status: canAI ? "Not linked" : "Restricted",
      insightsStatus: insights ? "Pending" : "Restricted",
      summary: insights && link.ai_summary ? safe(link.ai_summary) : null,
    };
  }
  return { details, canAI, assistant, link: canAI ? link : null, insights };
}

// Bound the provider lookup frequency per viewer and scope, without caching any authorization decision.
const handoffs = new Map();
async function provider(db, userId, link, insights, closed) {
  const key = digest([
    userId,
    closed,
    link.ai_call_control_id,
    link.ai_assistant_id,
    link.insight_group_id,
    link.insight_summary_id,
    link.insight_slots_id,
    insights,
  ]);
  const now = Date.now();
  for (const [k, v] of handoffs) if (v.until <= now) handoffs.delete(k);
  if (!handoffs.has(key)) {
    if (handoffs.size >= 100) handoffs.delete(handoffs.keys().next().value);
    handoffs.set(key, {
      until: now + 30000,
      pending: readLiveHandoff(db, link, insights, fetch, closed).catch(() => ({
        status: "Unavailable",
        partial: true,
        turns: [],
      })),
    });
  }
  return handoffs.get(key).pending;
}

export async function liveSnapshot(pool, authz, input) {
  if (input.section === assistantSection) {
    const { readMonitorCall } = await import("../ai/assistant-monitor-store.mjs");
    return readAssistantSnapshot(pool, authz, input, readMonitorCall);
  }
  return interactionSnapshot(pool, authz, input, localSnapshot);
}

export async function interactionSnapshot(pool, authz, input, readLocal) {
  const client = await pool.connect();
  let local;
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    local = await readLocal(client, authz, input);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  const { snapshot: s, link, insights } = local;
  if (link?.ai_call_control_id) {
    const remote = await provider(pool, authz.user.id, link, insights, s.closed);
    if (remote) {
      const { turns, summary, ...meta } = remote;
      s.handoff = { ...s.handoff, ...meta, summary: summary || s.handoff.summary };
      if (turns.length) s.turns = [...turns, ...s.turns.filter((t) => t.source !== "Telnyx AI")];
    }
  }
  if (s.closed) {
    s.turns.sort(byDate);
    s.partial ||=
      !!s.handoff?.partial ||
      s.turns.length > 120 ||
      s.turns.some((t) => t.text.length > 650) ||
      s.turns.filter((t) => t.role === "customer").length > 80;
    // If only the bot portion was captured, its last customer statement cannot represent
    // the end of a subsequent conversation with an agent.
    if (
      s.answered &&
      s.handoff &&
      s.turns.some((t) => t.source === "Telnyx AI") &&
      !s.turns.some(
        (t) =>
          t.role === "customer" && t.source !== "Telnyx AI" && Date.parse(t.at) >= Date.parse(s.answered),
      )
    ) {
      s.partial = true;
      s.missingCustomerEnd = true;
    }
    if (s.turns.length > 500) s.turns = [...s.turns.slice(0, 250), ...s.turns.slice(-250)];
    s.events.sort(byDate);
    // History does not poll. Do not combine an old summary with new or revoked evidence.
    s.revision = digest({ ...s, asOf: undefined });
    s.customerRevision = s.revision;
    return s;
  }
  s.partial = s.turns.length > 80 || !!s.handoff?.partial;
  s.turns = s.turns.sort(byDate).slice(-80);
  s.events = [item(s.started, s.kind, s.flow?.name || s.channel), ...s.events].sort(byDate);
  s.customerRevision = digest([
    s.context,
    s.turns
      .slice(-40)
      .filter((t) => t.role === "customer")
      .slice(-5),
  ]);
  s.revision = digest([s.context, s.state, s.queue, s.agent, s.turns, s.handoff, s.events, s.flow]);
  return s;
}
