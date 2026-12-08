import { createHmac, timingSafeEqual } from "node:crypto";
import { widgetAiRequest } from "../widgets/ai-provider.js";
import { isPostgresConnectionFailure } from "../postgres-resilience.mjs";
import {
  assistantEventConfig,
  assistantEventDestinationConflict,
  configureAssistantEvents,
  displayDestination,
  matchesReceiver,
  restoreAssistantEventChanges,
  usesClientDelegation,
} from "./assistant-event-config.mjs";

const initialized = new WeakMap();
const revisionLifetime = 5 * 60 * 1000;
const failure = (status, message) => Object.assign(new Error(message), { status, monitorError: true });
const stale = () =>
  failure(
    409,
    "The assistant configuration changed or the confirmation expired. Refresh and review the current destination.",
  );
const unavailable = () =>
  failure(
    503,
    "The monitoring configuration is unavailable. Check the database and the public WebSocket settings.",
  );

export function ensureMonitorConfig(pool) {
  if (!pool) throw unavailable();
  if (!initialized.has(pool)) {
    // A single implicit transaction serializes schema creation across sidecar and web processes.
    const ready = pool
      .query(
        `
      SELECT pg_advisory_xact_lock(814029,1);
      CREATE TABLE IF NOT EXISTS cc_assistant_monitor_config (
        assistant_id text PRIMARY KEY,
        enabled boolean NOT NULL,
        receiver_url text NOT NULL,
        auth_ref text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        updated_by text NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cc_assistant_monitor_audit (
        id bigserial PRIMARY KEY,
        assistant_id text NOT NULL,
        actor_id text NOT NULL,
        action text NOT NULL,
        previous_destination text,
        new_destination text,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
    `,
      )
      .then(() => undefined)
      .catch((error) => {
        initialized.delete(pool);
        throw error;
      });
    initialized.set(pool, ready);
  }
  return initialized.get(pool);
}

function receiver() {
  try {
    return assistantEventConfig();
  } catch {
    return null;
  }
}

function assistantRow(assistant, config, enrolled) {
  const socket = assistant.websocket_settings;
  const state = !config
    ? "unavailable"
    : !socket?.enabled
      ? "off"
      : socket.url !== config.url
        ? "remote"
        : matchesReceiver(assistant, config)
          ? "local"
          : "mismatch";
  return {
    id: assistant.id,
    name: assistant.name || assistant.id,
    state,
    enrolled: Boolean(enrolled),
    currentUrl: socket?.enabled ? displayDestination(socket.url) : null,
    targetUrl: config?.url || null,
  };
}

async function getAssistant(id, request) {
  if (!/^assistant-[a-zA-Z0-9_-]{1,150}$/.test(id)) throw failure(400, "Invalid assistant ID.");
  const result = await request(`/ai/assistants/${encodeURIComponent(id)}`);
  const assistant = result.data || result;
  if (assistant.id !== id) throw failure(502, "Unable to verify the selected assistant.");
  return assistant;
}

// Never include instructions, phone numbers, provider credentials or secret references in the list.
export async function listMonitorAssistants(pool, { request = widgetAiRequest, config = receiver() } = {}) {
  await ensureMonitorConfig(pool);
  const enrolled = new Set(
    config
      ? (
          await pool.query(
            "SELECT assistant_id FROM cc_assistant_monitor_config WHERE enabled AND receiver_url=$1 AND auth_ref=$2",
            [config.url, config.identifier],
          )
        ).rows.map((row) => row.assistant_id)
      : [],
  );
  const rows = new Map();
  let pages = 1;
  for (let page = 1; page <= pages; page++) {
    const result = await request(`/ai/assistants?page[number]=${page}&page[size]=100`);
    pages = Number(result.meta?.total_pages ?? 1);
    if (!Array.isArray(result.data) || !Number.isSafeInteger(pages) || pages > 1000) {
      throw failure(502, "Unable to verify the assistant inventory.");
    }
    for (const assistant of result.data) {
      if (assistant?.id) rows.set(assistant.id, assistantRow(assistant, config, enrolled.has(assistant.id)));
    }
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function monitorEnrolled(pool, assistantId, { config = receiver() } = {}) {
  if (!config) return false;
  await ensureMonitorConfig(pool);
  const result = await pool.query(
    "SELECT 1 FROM cc_assistant_monitor_config WHERE assistant_id=$1 AND enabled AND receiver_url=$2 AND auth_ref=$3",
    [assistantId, config.url, config.identifier],
  );
  return result.rows.length > 0;
}

export async function verifyMonitorAssistant(
  pool,
  assistantId,
  { request = widgetAiRequest, config = receiver() } = {},
) {
  if (!(await monitorEnrolled(pool, assistantId, { config }))) return null;
  const assistant = await getAssistant(assistantId, request);
  if (!matchesReceiver(assistant, config) || usesClientDelegation(assistant)) return null;
  return {
    ...assistantRow(assistant, config, true),
    historyEnabled: assistant.privacy_settings?.data_retention !== false,
    redactPii: assistant.privacy_settings?.pii_redaction === "redact",
  };
}

async function localState(db, id, config) {
  const {
    rows: [state],
  } = await db.query(
    `
    SELECT enabled AND receiver_url=$2 AND auth_ref=$3 AS enrolled,
           updated_at::text AS revision
    FROM cc_assistant_monitor_config WHERE assistant_id=$1`,
    [id, config?.url, config?.identifier],
  );
  // Existing flow saves hold the same advisory lock through the flow write.
  const {
    rows: [flows],
  } = await db.query(
    `
    SELECT count(*)::int AS count FROM voice_flows f WHERE EXISTS (
      SELECT 1 FROM jsonb_array_elements(f.nodes) node
      WHERE node->'data'->>'nodeType'='agent_assist'
        AND node->'data'->'config'->'enabled' IS DISTINCT FROM 'false'::jsonb
        AND node->'data'->'config'->'enable_assistant_invite'='true'::jsonb
        AND (node->'data'->'config'->'invite_assistant_ids') ? $1
    )`,
    [id],
  );
  return { ...state, flowCount: flows.count };
}

function revision(assistant, config, local, actor, expires) {
  const ws = assistant.websocket_settings;
  const payload = [
    "monitor-v1",
    expires,
    actor,
    assistant.id,
    assistant.version_id,
    ws?.enabled,
    ws?.url,
    ws?.auth_ref,
    usesClientDelegation(assistant),
    config.url,
    config.identifier,
    local.enrolled,
    local.revision,
    local.flowCount,
  ];
  return expires + "." + createHmac("sha256", config.token).update(JSON.stringify(payload)).digest("base64url");
}

function details(assistant, config, local, actor) {
  return {
    ...assistantRow(assistant, config, local.enrolled),
    clientDelegation: usesClientDelegation(assistant),
    flowCount: local.flowCount,
    revision: config ? revision(assistant, config, local, actor, Date.now() + revisionLifetime) : null,
  };
}

export async function readMonitorSettings(
  pool,
  id,
  actor,
  { request = widgetAiRequest, config = receiver() } = {},
) {
  await ensureMonitorConfig(pool);
  const assistant = await getAssistant(id, request);
  return details(assistant, config, await localState(pool, id, config), actor);
}

function checkRevision(value, assistant, config, local, actor) {
  if (typeof value !== "string" || value.length > 128) throw stale();
  const expires = Number(value.split(".")[0]);
  if (!Number.isSafeInteger(expires) || expires <= Date.now()) throw stale();
  const expected = Buffer.from(revision(assistant, config, local, actor, expires));
  const submitted = Buffer.from(value);
  if (submitted.length !== expected.length || !timingSafeEqual(submitted, expected)) throw stale();
}

// Call with the dedicated assistant configuration pool. No provider connection
// can occupy the shared application pool while a remote change is in flight.
export async function updateMonitorSettings(
  pool,
  id,
  actor,
  input,
  { request = widgetAiRequest, config = receiver() } = {},
) {
  if (!config || !pool) throw unavailable();
  if (
    typeof input?.enabled !== "boolean" ||
    (input.enabled && input.disconnect) ||
    ["confirmed", "disconnect"].some((key) => input[key] !== undefined && typeof input[key] !== "boolean")
  ) {
    throw failure(400, "Choose whether to monitor this assistant.");
  }
  await ensureMonitorConfig(pool);
  const db = await pool.connect();
  const changes = [];
  let committing = false,
    discard = false;
  try {
    await db.query("BEGIN");
    const lock = await db.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,814028)) AS acquired", [id]);
    if (!lock.rows[0]?.acquired) throw failure(409, "This assistant is being configured. Try again shortly.");
    const local = await localState(db, id, config);
    const current = await getAssistant(id, request);
    const before = details(current, config, local, actor);
    const check = (assistant) => checkRevision(input.revision, assistant, config, local, actor);
    check(current);
    const conflict = assistantEventDestinationConflict(current, config);
    if ((conflict || !input.enabled) && input.confirmed !== true) {
      throw failure(409, "Confirm the change to this assistant’s monitoring settings.");
    }
    if ((input.enabled || input.disconnect) && before.clientDelegation) {
      throw failure(409, "This assistant relies on client delegation. Keep its WebSocket responder connected.");
    }
    let next = current;
    if (input.enabled) {
      if (!matchesReceiver(current, config)) {
        await configureAssistantEvents(current, {
          request,
          config,
          canUpdateAssistant: true,
          changes,
          confirmations: conflict ? [conflict] : [],
          beforeWrite: check,
        });
        next = await getAssistant(id, request);
        if (!matchesReceiver(next, config) || usesClientDelegation(next)) throw stale();
      }
    } else if (input.disconnect === true) {
      if (!before.enrolled || before.state !== "local" || local.flowCount > 0) {
        throw failure(
          409,
          "The WebSocket is shared or belongs to another instance. Disable local monitoring only.",
        );
      }
      const latest = await getAssistant(id, request);
      check(latest);
      const after = { ...latest.websocket_settings, enabled: false };
      changes.push({ id, before: latest.websocket_settings, after });
      await request(`/ai/assistants/${encodeURIComponent(id)}`, {
        method: "POST",
        body: { websocket_settings: after },
      });
      next = await getAssistant(id, request);
      if (next.websocket_settings?.enabled !== false)
        throw failure(502, "The WebSocket change could not be verified.");
    }
    const action = input.enabled ? (conflict ? "replace" : "enable") : input.disconnect ? "disconnect" : "disable";
    const saved = await db.query(
      `
      INSERT INTO cc_assistant_monitor_config (assistant_id,enabled,receiver_url,auth_ref,updated_by)
      VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (assistant_id) DO UPDATE SET enabled=EXCLUDED.enabled, receiver_url=EXCLUDED.receiver_url,
        auth_ref=EXCLUDED.auth_ref, updated_by=EXCLUDED.updated_by, updated_at=clock_timestamp()
      RETURNING enabled AS enrolled, updated_at::text AS revision`,
      [id, input.enabled, config.url, config.identifier, actor],
    );
    const result = details(next, config, { ...saved.rows[0], flowCount: local.flowCount }, actor);
    await db.query(
      `INSERT INTO cc_assistant_monitor_audit
      (assistant_id,actor_id,action,previous_destination,new_destination) VALUES ($1,$2,$3,$4,$5)`,
      [id, actor, action, before.currentUrl, result.currentUrl],
    );
    committing = true;
    await db.query("COMMIT");
    return result;
  } catch (error) {
    // If the COMMIT acknowledgement was lost, the enrollment may already be durable.
    const unknown = committing && isPostgresConnectionFailure(error);
    if (!unknown && changes.length) {
      const failed = await restoreAssistantEventChanges(changes, request);
      if (failed.length)
        error = failure(503, "The previous destination could not be restored. Verify this assistant in Telnyx.");
    }
    try {
      await db.query("ROLLBACK");
    } catch {
      discard = true;
    }
    if (unknown) throw failure(503, "The save could not be confirmed. Refresh before retrying.");
    throw error;
  } finally {
    db.release(discard);
  }
}
