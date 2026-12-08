import { hkdfSync, randomUUID } from "node:crypto";
import { widgetAiRequest } from "../widgets/ai-provider.js";
import { assistantEventConfig } from "./assistant-event-config.mjs";
import { ensureMonitorConfig, verifyMonitorAssistant } from "./assistant-monitor-config.mjs";
import {
  MAX_TURNS,
  addMonitorEvent,
  markMonitorGap,
  monitorProjection,
  monitorSummary,
  monitorSession,
  reconcileMonitorHistory,
  reduceMonitorEvents,
} from "./assistant-monitor-events.mjs";

const initialized = new WeakMap();
const fail = () => new Error("Assistant session is not eligible for standalone monitoring");
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// Short-lived cache shared by the websocket sidecar and web processes. It is
// deliberately separate from ACD work and from durable conversation history.
export async function ensureMonitorStore(pool) {
  await ensureMonitorConfig(pool);
  if (!initialized.has(pool)) {
    const ready = pool
      .query(
        `
      SELECT pg_advisory_xact_lock(814029,2);
      CREATE UNLOGGED TABLE IF NOT EXISTS cc_assistant_monitor_sessions (
        id uuid PRIMARY KEY, account_key text NOT NULL, assistant_id text NOT NULL, conversation_id text NOT NULL,
        origin_id text NOT NULL, connection_id text NOT NULL, connected_at timestamptz NOT NULL,
        seen_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        enrolled_at timestamptz NOT NULL DEFAULT clock_timestamp(), ended_at timestamptz, next_poll_at timestamptz,
        revision bigint NOT NULL DEFAULT 1, summary jsonb NOT NULL, snapshot jsonb NOT NULL,
        UNIQUE (account_key,conversation_id)
      );
      CREATE INDEX IF NOT EXISTS cc_assistant_monitor_live ON cc_assistant_monitor_sessions(account_key,assistant_id,seen_at)
        WHERE ended_at IS NULL;
      CREATE INDEX IF NOT EXISTS cc_assistant_monitor_due ON cc_assistant_monitor_sessions(next_poll_at)
        WHERE next_poll_at IS NOT NULL;
    `,
      )
      .catch((error) => {
        initialized.delete(pool);
        throw error;
      });
    initialized.set(pool, ready);
  }
  await initialized.get(pool);
}

// Derive the same temporary namespace in the web and receiver processes.
// The provider API key is key material, the receiver token is the salt, and
// the purpose and endpoint keep this derivation separate from other uses.
function scope(config) {
  const context = JSON.stringify(["cc-assistant-monitor:v1", process.env.TELNYX_BASE_PATH]);
  const key = hkdfSync("sha256", process.env.TELNYX_API_KEY ?? "", config.token, context, 32);
  return [Buffer.from(key).toString("hex"), config.url, config.identifier];
}

// An enrollment revision invalidates stale snapshots even after a quick
// disable/enable. A handoff also requires the originating socket's enrollment.
const allowed = `s.account_key=$1 AND EXISTS (
  SELECT FROM cc_assistant_monitor_config c WHERE c.assistant_id=s.assistant_id
  AND c.enabled AND c.receiver_url=$2 AND c.auth_ref=$3 AND c.updated_at<=s.enrolled_at
) AND (s.origin_id=s.assistant_id OR EXISTS (
  SELECT FROM cc_assistant_monitor_config c WHERE c.assistant_id=s.origin_id
  AND c.enabled AND c.receiver_url=$2 AND c.auth_ref=$3 AND c.updated_at<=s.enrolled_at
))`;
const fresh = `((s.ended_at IS NULL AND s.seen_at>now()-interval '2 minutes')
  OR s.ended_at>now()-interval '3 minutes')`;

function summary(row) {
  const connected = row.summary.connected && !row.stale;
  return {
    ...row.summary,
    id: row.id,
    assistantId: row.assistant_id,
    conversationId: row.conversation_id,
    revision: Number(row.revision),
    updatedAt: row.updated_at.toISOString(),
    connected,
    partial: row.summary.partial || row.stale,
    status: row.ended_at ? "ended" : connected ? "active" : "reconnecting",
  };
}

export async function listMonitorCalls(pool, assistantId, { config = assistantEventConfig() } = {}) {
  await ensureMonitorStore(pool);
  const result = await pool.query(
    `SELECT s.id,s.assistant_id,s.conversation_id,s.revision,s.summary,
    s.updated_at,s.seen_at<now()-interval '50 seconds' AS stale
    FROM cc_assistant_monitor_sessions s WHERE ${allowed} AND s.assistant_id=$4
    AND s.ended_at IS NULL AND ${fresh} ORDER BY s.enrolled_at DESC,s.id`,
    [...scope(config), assistantId],
  );
  return result.rows.map(summary);
}

export async function monitorReceiverStatus(pool, assistantId, { config = assistantEventConfig() } = {}) {
  await ensureMonitorStore(pool);
  const {
    rows: [row],
  } = await pool.query(
    `SELECT max(s.seen_at) AS last_seen,
    bool_or(s.ended_at IS NULL AND s.seen_at>now()-interval '50 seconds'
      AND (s.summary->>'connected')::boolean) AS connected
    FROM cc_assistant_monitor_sessions s WHERE ${allowed} AND s.assistant_id=$4 AND ${fresh}`,
    [...scope(config), assistantId],
  );
  return { lastSeenAt: row.last_seen?.toISOString() ?? null, connected: row.connected === true };
}

export async function readMonitorCall(pool, assistantId, id, { config = assistantEventConfig() } = {}) {
  if (!uuid.test(id)) return null;
  await ensureMonitorStore(pool);
  const row = (
    await pool.query(
      `SELECT s.*,s.ended_at IS NULL AND s.seen_at<now()-interval '50 seconds' AS stale
    FROM cc_assistant_monitor_sessions s WHERE ${allowed} AND s.id=$4
    AND ($5::text IS NULL OR s.assistant_id=$5) AND ${fresh}`,
      [...scope(config), id, assistantId],
    )
  ).rows[0];
  if (!row) return null;
  const details = monitorProjection(row.snapshot);
  return {
    ...details.summary,
    ...summary(row),
    turns: details.turns,
    events: details.events,
    gaps: details.gaps,
    endedAt: details.endedAt,
    endReason: details.endReason,
    transferStatus: details.transferStatus,
    durationSeconds: details.durationSeconds,
    redacted: row.snapshot.redactPii,
    withheld: row.snapshot.redactPii,
    historyEnabled: row.snapshot.historyEnabled,
  };
}

async function transaction(pool, fn) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

async function claimedByContactCenter(pool, metadata, conversationId) {
  const result = await pool.query(
    `SELECT 1 WHERE EXISTS (
    SELECT FROM acd_legs WHERE provider_call_id=$1 OR provider_session_id=$2
  ) OR EXISTS (
    SELECT FROM acd_work_items WHERE provider_session_id=$2 OR
      (channel='voice' AND terminal_at IS NULL AND (attributes->>'ai_conversation_id'=$3 OR attributes->>'ai_call_control_id'=$1))
  ) OR EXISTS (
    SELECT FROM acd_assistant_invites WHERE provider_call_id=$1 OR
      (ended_at IS NULL AND transcript_state->>'conversationId'=$3)
  )`,
    [metadata.call_control_id, metadata.call_session_id || null, conversationId],
  );
  return result.rows.length > 0;
}

export async function bindMonitorSession(
  pool,
  session,
  connectionId,
  conversation,
  connectedAt,
  { request = widgetAiRequest, config = assistantEventConfig() } = {},
) {
  const m = conversation.metadata;
  const { assistant_id: assistantId, conversation_id: conversationId } = session;
  if (
    conversation.id !== conversationId ||
    m?.assistant_id !== assistantId ||
    m.telnyx_conversation_channel !== "phone_call" ||
    typeof m.call_control_id !== "string" ||
    !m.call_control_id ||
    m.call_control_id !== session.call_control_id ||
    ["call_session_id", "call_leg_id"].some((k) => m[k] && session[k] && m[k] !== session[k]) ||
    m.cc_assistant_invite ||
    m.cc_work_item_id ||
    m.work_item_id ||
    m.widget_session_id ||
    conversation.ended_at ||
    ["ended", "completed"].includes(conversation.status)
  )
    throw fail();
  await ensureMonitorStore(pool);
  const assistant = await verifyMonitorAssistant(pool, assistantId, { request, config });
  if (!assistant || (await claimedByContactCenter(pool, m, conversationId))) throw fail();
  const direction = session.direction || m.direction;
  const caller = m.telnyx_end_user_target || (direction === "outbound" ? m.to : m.from);
  const started = Date.parse(conversation.created_at);
  const startedAt =
    Number.isFinite(started) && started <= Date.parse(connectedAt) ? new Date(started).toISOString() : connectedAt;
  const state = monitorSession({
    caller,
    direction,
    language: m.language || m.language_code || session.language,
    startedAt,
    historyEnabled: assistant.historyEnabled,
    redactPii: assistant.redactPii,
    participant: m.call_control_id,
  });
  addMonitorEvent(state, "session.created", connectedAt);
  const id = randomUUID();
  return transaction(pool, async (db) => {
    await db.query(
      `INSERT INTO cc_assistant_monitor_sessions
      (account_key,assistant_id,origin_id,conversation_id,id,connection_id,connected_at,summary,snapshot,next_poll_at)
      SELECT $1,$4,$4,$5,$6,$7,$8,$9,$10,CASE WHEN $11 THEN now()+interval '10 seconds' END
      FROM cc_assistant_monitor_config WHERE assistant_id=$4 AND enabled AND receiver_url=$2 AND auth_ref=$3
      ON CONFLICT (account_key,conversation_id) DO NOTHING`,
      [
        ...scope(config),
        assistantId,
        conversationId,
        id,
        connectionId,
        connectedAt,
        monitorSummary(state),
        state,
        state.historyEnabled,
      ],
    );
    const row = (
      await db.query(
        `SELECT s.* FROM cc_assistant_monitor_sessions s
      WHERE ${allowed} AND s.conversation_id=$4 AND s.origin_id=$5 AND s.ended_at IS NULL FOR UPDATE`,
        [...scope(config), conversationId, assistantId],
      )
    ).rows[0];
    if (!row || row.connected_at.getTime() > Date.parse(connectedAt) || row.snapshot.participant !== state.participant)
      throw fail();
    if (row.id !== id) {
      const previous = row.snapshot;
      if (
        previous.redactPii !== state.redactPii ||
        previous.historyEnabled !== state.historyEnabled ||
        row.assistant_id !== assistantId
      )
        throw fail();
      markMonitorGap(previous, row.seen_at.toISOString());
      previous.connected = true;
      if (previous.gaps.length) previous.gaps.at(-1).end = connectedAt;
      addMonitorEvent(previous, "session.created", connectedAt, { title: "Session reconnected" });
      await db.query(
        `UPDATE cc_assistant_monitor_sessions SET connection_id=$2,connected_at=$3,
        seen_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1,summary=$4,snapshot=$5,
        next_poll_at=CASE WHEN $6 THEN now() END WHERE id=$1`,
        [row.id, connectionId, connectedAt, monitorSummary(previous), previous, previous.historyEnabled],
      );
    }
    return { monitorId: row.id };
  });
}

async function persist(db, row, { activity = false, poll = false } = {}) {
  const state = row.snapshot;
  if (state.endedAt && !state.historyEnabled && !state.handoff) {
    await db.query("DELETE FROM cc_assistant_monitor_sessions WHERE id=$1", [row.id]);
    return;
  }
  await db.query(
    `UPDATE cc_assistant_monitor_sessions SET summary=$2,snapshot=$3,ended_at=$4,
    revision=revision+1,updated_at=clock_timestamp(),seen_at=CASE WHEN $5 THEN clock_timestamp() ELSE seen_at END,
    next_poll_at=CASE WHEN NOT $6 THEN NULL WHEN $7 THEN now() ELSE next_poll_at END WHERE id=$1`,
    [row.id, monitorSummary(state), state, state.endedAt, activity, state.historyEnabled, poll],
  );
}

export async function acceptMonitorEvents(
  pool,
  binding,
  connectionId,
  events,
  { config = assistantEventConfig(), request = widgetAiRequest, disconnect = false } = {},
) {
  if (binding.closed) return;
  const handoff = events.findIndex((e) => e.type === "telnyx.assistant.handoff");
  const segment = handoff === -1 ? events : events.slice(0, handoff + 1);
  const change = await transaction(pool, async (db) => {
    const row = (
      await db.query(
        `SELECT s.* FROM cc_assistant_monitor_sessions s
      WHERE ${allowed} AND s.id=$4 AND s.connection_id=$5 FOR UPDATE`,
        [...scope(config), binding.monitorId, connectionId],
      )
    ).rows[0];
    if (!row) {
      if (disconnect) return;
      throw fail();
    }
    const state = row.snapshot;
    if (disconnect) {
      if (!state.endedAt && state.connected) {
        markMonitorGap(state, new Date().toISOString());
        await persist(db, row, { poll: true });
      }
      return;
    }
    if (!reduceMonitorEvents(state, segment)) {
      if (!state.endedAt)
        await db.query("UPDATE cc_assistant_monitor_sessions SET seen_at=clock_timestamp() WHERE id=$1", [row.id]);
      return;
    }
    await persist(db, row, { activity: true, poll: Boolean(state.endedAt) });
    if (state.endedAt && !state.historyEnabled && !state.handoff) return { closed: true };
    if (state.handoff && handoff !== -1)
      return { target: state.handoff, at: state.endedAt, previous: row.assistant_id, participant: state.participant };
  });
  if (!change) return;
  if (change.closed) {
    binding.closed = true;
    return;
  }
  // The provider keeps the original socket on a handoff. Reauthorize the
  // destination before handling ANY subsequent frames, including this batch.
  if (change.target === change.previous || !/^assistant-[a-zA-Z0-9_-]{1,150}$/.test(change.target)) throw fail();
  const next = await verifyMonitorAssistant(pool, change.target, { request, config });
  if (!next) throw fail();
  // A new scope gets only the subsequent turns. Conversation history combines
  // both scopes, so do not reconcile it into this segment.
  const id = randomUUID();
  const freshState = monitorSession({ startedAt: change.at, historyEnabled: false, redactPii: next.redactPii });
  freshState.participant = change.participant;
  freshState.multiple = true;
  addMonitorEvent(freshState, "telnyx.assistant.handoff", change.at);
  const moved = await pool.query(
    `UPDATE cc_assistant_monitor_sessions s SET id=$6,assistant_id=$7,
    enrolled_at=clock_timestamp(),updated_at=clock_timestamp(),ended_at=NULL,revision=revision+1,summary=$8,snapshot=$9
    WHERE ${allowed} AND s.id=$4 AND s.connection_id=$5 AND EXISTS (
      SELECT FROM cc_assistant_monitor_config WHERE assistant_id=$7 AND enabled AND receiver_url=$2 AND auth_ref=$3
    )`,
    [...scope(config), binding.monitorId, connectionId, id, change.target, monitorSummary(freshState), freshState],
  );
  if (!moved.rowCount) throw fail();
  binding.monitorId = id;
  if (events.length > segment.length)
    await acceptMonitorEvents(pool, binding, connectionId, events.slice(segment.length), { request, config });
}

// Accept an identifier rather than a URL. Validate it again after reading the
// cache and never follow a provider redirect outside the configured endpoint.
export async function readAssistantConversation(id, { page, timeoutMs, provider = widgetAiRequest } = {}) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,160}$/.test(id)) throw new Error("Missing conversation identity");
  if (page !== undefined && (!Number.isInteger(page) || page < 1 || page > 10)) throw fail();
  const suffix = page === undefined ? "" : `/messages?page[number]=${page}&page[size]=100`;
  return provider(`/ai/conversations/${encodeURIComponent(id)}${suffix}`, {
    rejectRedirects: true,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

// Telnyx returns the newest messages first. Fetch a full monitor window
// before publishing any part of it, including the handoff check. Keep the
// combined request deadline below the worker's 20-second lease.
async function collectMonitorHistory(conversationId, provider) {
  const messages = [];
  const deadline = Date.now() + 15000;
  for (let page = 1; page <= 10; page++) {
    const timeoutMs = Math.min(10000, deadline - Date.now());
    if (timeoutMs <= 0) throw fail();
    const result = await readAssistantConversation(conversationId, { page, timeoutMs, provider });
    const pages = Number(result?.meta?.total_pages ?? 1);
    if (!Array.isArray(result?.data) || !Number.isSafeInteger(pages) || pages < 0) throw fail();
    if (result.meta?.page_number != null && Number(result.meta.page_number) !== page) throw fail();
    messages.push(...result.data);
    if (page >= pages || messages.length > MAX_TURNS) return messages;
    if (!result.data.length) throw fail();
  }
  throw fail();
}

export async function syncMonitorCalls(pool, { request = widgetAiRequest, config } = {}) {
  await ensureMonitorStore(pool);
  await pool.query(`DELETE FROM cc_assistant_monitor_sessions s WHERE
    s.ended_at < now()-interval '3 minutes' OR (s.ended_at IS NULL AND s.seen_at < now()-interval '2 minutes')
    OR NOT EXISTS (SELECT FROM cc_assistant_monitor_config c WHERE c.assistant_id=s.assistant_id AND c.enabled AND c.updated_at<=s.enrolled_at)`);
  let receiver = config;
  if (!receiver) {
    try {
      receiver = assistantEventConfig();
    } catch {
      return;
    }
  }
  // Lease work in one statement, then perform network I/O outside transactions.
  const claimed = await pool.query(
    `WITH due AS (
    SELECT s.id FROM cc_assistant_monitor_sessions s WHERE ${allowed} AND s.next_poll_at<=now()
      AND (s.ended_at IS NULL OR s.ended_at>now()-interval '90 seconds')
    ORDER BY s.next_poll_at LIMIT 10 FOR UPDATE SKIP LOCKED
  ) UPDATE cc_assistant_monitor_sessions s SET next_poll_at=now()+interval '20 seconds'
    FROM due WHERE s.id=due.id RETURNING s.id,s.assistant_id,s.conversation_id,s.connection_id`,
    scope(receiver),
  );
  await Promise.all(
    claimed.rows.map(async (call) => {
      try {
        const messages = await collectMonitorHistory(call.conversation_id, request);
        await transaction(pool, async (db) => {
          const row = (
            await db.query(
              `SELECT s.* FROM cc_assistant_monitor_sessions s WHERE ${allowed} AND s.id=$4
          AND s.connection_id=$5 AND s.next_poll_at IS NOT NULL FOR UPDATE`,
              [...scope(receiver), call.id, call.connection_id],
            )
          ).rows[0];
          if (!row || row.snapshot.handoff) return;
          if (reconcileMonitorHistory(row.snapshot, messages, call.assistant_id)) await persist(db, row);
          if (!row.snapshot.historyEnabled) return;
          const delay = row.ended_at ? 30 : !row.snapshot.connected ? 5 : 15;
          await db.query(
            "UPDATE cc_assistant_monitor_sessions SET next_poll_at=now()+$2*interval '1 second' WHERE id=$1",
            [row.id, delay],
          );
        });
      } catch {
        // The lease expires automatically. Never log provider bodies or transcripts.
      }
    }),
  );
}
