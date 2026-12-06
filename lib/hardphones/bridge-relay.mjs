import crypto from "node:crypto";
import { createDiagnosticLogger } from "../diagnostic-logger.mjs";
import { recordBridgeHoldObservation } from '../telephony/native-hold.mjs';
import { publishNativePhoneChange } from '../telephony/native-phone-events.mjs';
import { bridgeRegistryAdminPassword } from './admin-password.mjs';

const relayLogger = createDiagnosticLogger("contact-center.hardphone-cti");
const DEFAULT_COMMAND_TIMEOUT_MS = 15000;
const bridges = new Map();
const pendingCommands = new Map();

async function postgresPool() {
  try {
    const { getPostgresPool } = await import("../postgres.mjs");
    return getPostgresPool();
  } catch {
    return null;
  }
}

function normalizedRegistrationStatus(value) {
  const raw = String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!raw) return null;
  if (["registered", "reg", "ok", "online", "up"].includes(raw)) return "registered";
  if (["not_registered", "unregistered", "notregister", "failed", "down", "offline"].includes(raw)) return "not_registered";
  if (["registering", "in_progress", "progress"].includes(raw)) return "registering";
  return raw;
}

function registrationStatusFromMessage(message = {}) {
  const candidates = [
    message.registration,
    message.registration_status,
    message.sip_registration_status,
    message.RegistrationStatus,
    message.LineState,
    message.SipStatus,
    message.result?.registration,
    message.result?.registration_status,
    message.result?.line,
    message.result?.line?.RegistrationStatus,
    message.result?.line?.LineState,
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      for (const entry of candidate) {
        const nested = registrationStatusFromMessage(entry);
        if (nested) return nested;
      }
      continue;
    }
    if (candidate && typeof candidate === "object") {
      const nested = registrationStatusFromMessage(candidate);
      if (nested) return nested;
      continue;
    }
    const normalized = normalizedRegistrationStatus(candidate);
    if (normalized) return normalized;
  }
  return null;
}

async function bridgePhoneRegistry(bridge_id) {
  const pool = await postgresPool();
  if (!pool || !bridge_id) return [];
  try {
    const { rows } = await pool.query(
      `SELECT p.id AS phone_id, p.mac, p.vendor, p.model, p.sip_username,
              p.settings->>'cti_mode' AS cti_mode,
              COALESCE(NULLIF(p.ip_address, ''), NULLIF(p.last_ip, '')) AS ip,
              CASE WHEN p.settings->>'cti_mode'='desktop_bridge' THEN NULL ELSE p.admin_password END AS admin_password,
              (SELECT a.number FROM cc_extension_assignments a JOIN cc_phone_stations s ON s.id=a.station_id WHERE s.phone_id=p.id LIMIT 1) AS extension
       FROM hp_phones p
       WHERE p.local_bridge_id = $1
         AND COALESCE(NULLIF(ip_address, ''), NULLIF(last_ip, '')) IS NOT NULL
       ORDER BY created_at DESC
       LIMIT 500`,
      [bridge_id],
    );
    return rows.map((row) => ({
      phone_id: row.phone_id,
      mac: row.mac,
      vendor: row.vendor,
      model: row.model,
      sip_username: row.sip_username,
      cti_mode: row.cti_mode,
      extension: row.extension,
      ip: row.ip,
      admin_password: bridgeRegistryAdminPassword(row),
    }));
  } catch (err) {
    relayLogger.debug?.("hardphone_bridge_registry_failed", { bridgeId: bridge_id, error: err?.message || String(err) });
    return [];
  }
}

async function updateBridgePresence(bridge_id, patch = {}) {
  const pool = await postgresPool();
  if (!pool || !bridge_id) return;
  try {
    await pool.query(
      `UPDATE hp_local_bridges SET status = $2, last_seen_at = COALESCE($3, last_seen_at), metadata = metadata || $4::jsonb, updated_at = NOW() WHERE bridge_id = $1`,
      [bridge_id, patch.status || "online", patch.last_seen_at || new Date().toISOString(), JSON.stringify(patch.metadata || {})],
    );
  } catch (err) {
    relayLogger.debug?.("hardphone_bridge_presence_update_failed", { bridgeId: bridge_id, error: err?.message || String(err) });
  }
}

async function recordObservedPhone(bridge_id, message = {}) {
  const pool = await postgresPool();
  const mac = String(message.mac || "").toLowerCase().replace(/[^0-9a-f]/g, "");
  const ip = String(message.ip || message.discovered_ip || "").trim();
  const phoneId = message.phone_id || null;
  if (!pool || !ip || (mac.length !== 12 && !phoneId)) return;
  try {
    const where = phoneId
      ? `id = $1`
      : `replace(replace(lower(mac), ':', ''), '-', '') = $1`;
    const key = phoneId || mac;
    const registrationStatus = registrationStatusFromMessage(message);
    await pool.query(
      `UPDATE hp_phones
       SET last_ip = $2,
           ip_address = COALESCE(NULLIF(ip_address, ''), $2),
           local_bridge_id = COALESCE(local_bridge_id, $3),
           sip_registration_status = COALESCE($4, sip_registration_status),
           sip_registration_status_at = CASE WHEN $4 IS NULL THEN sip_registration_status_at ELSE NOW() END,
           last_seen_at = NOW(),
           updated_at = NOW()
       WHERE ${where} AND local_bridge_id = $3`,
      [key, ip, bridge_id, registrationStatus],
    );
    await pool.query(
      `INSERT INTO hp_provisioning_events (phone_id, mac, event_type, detail)
       SELECT id, mac, CASE WHEN $4::text IS NULL THEN 'bridge_phone_observed' ELSE 'registration_status_event' END, $3::jsonb
       FROM hp_phones WHERE ${where} AND local_bridge_id = $5`,
      [key, ip, JSON.stringify({ bridge_id, detected_ip: ip, source: message.source || "bridge", registration_status: registrationStatus }), registrationStatus, bridge_id],
    );
  } catch (err) {
    relayLogger.debug?.("hardphone_bridge_phone_observed_failed", { bridgeId: bridge_id, error: err?.message || String(err) });
  }
}

async function insertCommandAudit(command) {
  const pool = await postgresPool();
  if (!pool) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO hp_local_bridge_commands (bridge_id, phone_id, vendor, phone_host, action, status, request)
       VALUES ($1, $2, $3, $4, $5, 'queued', $6)
       RETURNING id`,
      [command.bridge_id, command.phone_id || null, command.vendor || null, command.host || null, command.action,
        JSON.stringify(Object.fromEntries(Object.entries(command.payload || {}).filter(([key])=>!/(password|token|secret|authorization)/i.test(key))))],
    );
    return rows[0]?.id || null;
  } catch (err) {
    relayLogger.debug?.("hardphone_bridge_command_audit_insert_failed", { bridgeId: command.bridge_id, error: err?.message || String(err) });
    return null;
  }
}

async function finishCommandAudit(id, outcome) {
  const pool = await postgresPool();
  if (!pool || !id) return;
  try {
    await pool.query(
      `UPDATE hp_local_bridge_commands SET status = $2, result = $3, completed_at = NOW() WHERE id = $1`,
      [id, outcome?.ok === false ? "failed" : "completed", JSON.stringify(outcome || {})],
    );
  } catch (err) {
    relayLogger.debug?.("hardphone_bridge_command_audit_finish_failed", { commandAuditId: id, error: err?.message || String(err) });
  }
}


function isOpen(ws) {
  return ws && ws.readyState === (ws.OPEN ?? ws.constructor?.OPEN ?? 1);
}

function safeSend(ws, payload) {
  if (!isOpen(ws)) return false;
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch (err) {
    relayLogger.warn("hardphone_bridge_send_failed", { error: err?.message || String(err) });
    return false;
  }
}

function parseJsonMessage(raw) {
  try {
    return JSON.parse(String(raw));
  } catch {
    return null;
  }
}

function tokenMatches(got, expected) {
  if (!expected) return true;
  const a = Buffer.from(String(got || ""));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function tokenHash(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

async function bridgeTokenAuthorized(bridge_id, token) {
  if (!bridge_id || !token) return false;

  const expectedToken = process.env.HARDPHONE_BRIDGE_TOKEN || process.env.BRIDGE_TOKEN || "";
  if (expectedToken && tokenMatches(token, expectedToken)) return true;

  const pool = await postgresPool();
  if (!pool) return false;

  try {
    const { rows } = await pool.query(
      `SELECT 1 FROM hp_local_bridges WHERE bridge_id = $1 AND token_hash = $2 LIMIT 1`,
      [bridge_id, tokenHash(token)],
    );
    return Boolean(rows[0]);
  } catch (err) {
    relayLogger.warn("hardphone_bridge_token_lookup_failed", { bridgeId: bridge_id, error: err?.message || String(err) });
    return false;
  }
}

function bridgeSnapshot(entry) {
  return {
    bridge_id: entry.bridge_id,
    site: entry.site || null,
    online: isOpen(entry.ws),
    connected_at: entry.connected_at,
    last_seen_at: entry.last_seen_at,
    capabilities: entry.capabilities || {},
  };
}

export function listHardphoneBridges() {
  return Array.from(bridges.values()).map(bridgeSnapshot);
}

export async function registerBridgeConnection(ws, request) {
  const url = new URL(request.url || "/", "http://localhost");
  const bridge_id = url.searchParams.get("bridge_id") || `bridge_${crypto.randomUUID()}`;
  const token = String(request.headers?.authorization || "").replace(/^Bearer\s+/i, "") || url.searchParams.get("token") || url.searchParams.get("secret") || "";

  if (!(await bridgeTokenAuthorized(bridge_id, token))) {
    safeSend(ws, { type: "error", error: "unauthorized" });
    ws.close(4001, "Unauthorized");
    return null;
  }

  const now = new Date().toISOString();
  const previous = bridges.get(bridge_id);
  if (previous?.ws && previous.ws !== ws) {
    try { previous.ws.close(4000, "Replaced by a newer bridge connection"); } catch {}
  }

  const entry = {
    bridge_id,
    ws,
    site: url.searchParams.get("site") || null,
    connected_at: now,
    last_seen_at: now,
    capabilities: {},
  };
  bridges.set(bridge_id, entry);
  safeSend(ws, { type: "registered", bridge_id, timestamp: now });
  updateBridgePresence(bridge_id, { status: "online", last_seen_at: now, metadata: { site: entry.site, connected_at: now } });
  relayLogger.info("hardphone_bridge_connected", { bridgeId: bridge_id, site: entry.site });

  ws.on("message", (raw) => {
    const message = parseJsonMessage(raw);
    if (!message) return;
    entry.last_seen_at = new Date().toISOString();
    if (message.type === "hello") {
      entry.site = message.site || entry.site;
      entry.capabilities = message.capabilities || entry.capabilities || {};
      updateBridgePresence(bridge_id, { status: "online", last_seen_at: entry.last_seen_at, metadata: { site: entry.site, capabilities: entry.capabilities } });
      safeSend(ws, { type: "hello_ack", bridge_id, timestamp: entry.last_seen_at });
      return;
    }
    if (message.type === "heartbeat") {
      updateBridgePresence(bridge_id, { status: "online", last_seen_at: entry.last_seen_at });
      safeSend(ws, { type: "heartbeat_ack", bridge_id, timestamp: entry.last_seen_at });
      return;
    }
    if (message.type === "phone_registry_request") {
      bridgePhoneRegistry(bridge_id).then((phones) => safeSend(ws, { type: "phone_registry", bridge_id, phones, timestamp: new Date().toISOString() }));
      return;
    }
    if (message.type === "phone_observed") {
      recordObservedPhone(bridge_id, message);
      return;
    }
    if (message.type === 'phone_state_changed') {
      // Hints are independent of hold media processing and never delay commands.
      // Ignore replaced connections; ownership is rechecked on every publish.
      if (bridges.get(bridge_id)?.ws !== ws) return;
      postgresPool().then(pool => pool && publishNativePhoneChange(pool,bridge_id,message.phone_id))
        .catch(error => relayLogger.warn('native_phone_notify_failed',{bridgeId:bridge_id,error:error.message}));
      return;
    }
    if (message.type === 'phone_hold_observation' && typeof message.event_id === 'string' && message.event_id.length <= 64) {
      // Preserve the device's transition order and scope every observation to
      // this authenticated bridge's inventory and selected station lease.
      entry.holdChain = (entry.holdChain || Promise.resolve()).catch(() => {}).then(async () => {
        if (bridges.get(bridge_id)?.ws !== ws) return;
        const pool = await postgresPool();
        if (!pool) throw Error('hold_database_unavailable');
        const result = await recordBridgeHoldObservation(pool, bridge_id, message);
        if (result) safeSend(ws, {type:'phone_hold_ack', phone_id:message.phone_id, event_id:message.event_id});
      }).catch(error => relayLogger.warn('native_hold_sync_failed', {bridgeId:bridge_id, error:error.message}));
      return;
    }
    if (message.type === "command_result") {
      const command = pendingCommands.get(message.command_id);
      if (command?.ws === ws) {
        pendingCommands.delete(message.command_id);
        clearTimeout(command.timer);
        const result = message.result ?? null;
        const discoveredIp = result?.discovered_ip || result?.detected_ip || null;
        if (discoveredIp && command.phone_id) {
          recordObservedPhone(bridge_id, { phone_id: command.phone_id, ip: discoveredIp, result, source: "bridge_command_result" });
        }
        command.resolve({ ok: message.ok !== false, command_id: message.command_id, result, error: message.error || null, bridge_id });
      }
    }
  });

  ws.on("close", () => {
    if (bridges.get(bridge_id)?.ws === ws) bridges.delete(bridge_id);
    for (const [commandId, pending] of pendingCommands.entries()) {
      if (pending.bridge_id === bridge_id && pending.ws === ws) {
        pendingCommands.delete(commandId);
        clearTimeout(pending.timer);
        pending.resolve({ ok: false, command_id: commandId, bridge_id, error: "bridge_disconnected" });
      }
    }
    updateBridgePresence(bridge_id, { status: "offline", metadata: { disconnected_at: new Date().toISOString() } });
    relayLogger.info("hardphone_bridge_disconnected", { bridgeId: bridge_id });
  });

  return entry;
}

export async function sendBridgeCommand({ bridge_id, phone_id = null, vendor, host, action, payload = {}, timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS }) {
  const auditId = await insertCommandAudit({ bridge_id, phone_id, vendor, host, action, payload });
  const bridge = bridges.get(bridge_id);
  if (!bridge || !isOpen(bridge.ws)) {
    const outcome = { ok: false, bridge_id, error: "bridge_offline" };
    await finishCommandAudit(auditId, outcome);
    return outcome;
  }
  const command_id = crypto.randomUUID();
  return new Promise((resolve) => {
    const finish = (outcome) => {
      finishCommandAudit(auditId, outcome);
      resolve(outcome);
    };
    const timer = setTimeout(() => {
      pendingCommands.delete(command_id);
      finish({ ok: false, command_id, bridge_id, error: "result_timeout" });
    }, timeoutMs);
    timer.unref?.();
    pendingCommands.set(command_id, { bridge_id, phone_id, ws: bridge.ws, resolve: finish, timer });
    const sent = safeSend(bridge.ws, { type: "command", command_id, phone_id, vendor, host, action, payload });
    if (!sent) {
      clearTimeout(timer);
      pendingCommands.delete(command_id);
      finish({ ok: false, command_id, bridge_id, error: "send_failed" });
    }
  });
}

export async function readJsonRequest(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (!raw) return {};
  return JSON.parse(raw);
}

export function writeJsonResponse(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

export function requireBridgeAdminToken(req, res) {
  const expected = process.env.HARDPHONE_BRIDGE_ADMIN_TOKEN || process.env.HARDPHONE_BRIDGE_TOKEN || "";
  if (!expected) return true;
  const got = (req.headers.authorization || "").replace(/^Bearer\s+/i, "") || req.headers["x-bridge-token"] || "";
  if (tokenMatches(got, expected)) return true;
  writeJsonResponse(res, 401, { ok: false, error: "unauthorized" });
  return false;
}
