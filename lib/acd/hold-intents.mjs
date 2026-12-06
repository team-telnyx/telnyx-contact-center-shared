import { createHash, randomUUID } from "node:crypto";
import { appendEvent } from "./events.mjs";
import { applySagaEvent, driveSaga } from "./saga-engine.mjs";
import { normalizeAgentHoldSettings } from "./consult-hold-settings.mjs";
import { startAgentHoldSaga } from "./sagas/agent-hold.mjs";
import { resolveHoldParticipant } from "./hold-participants.mjs";

function fail(message, status) {
  throw Object.assign(new Error(message), { status });
}

function fingerprint({ interactionId, action }) {
  return createHash("sha256")
    .update(JSON.stringify({ interactionId: String(interactionId), action }))
    .digest("hex");
}

/**
 * Apply a confirmed browser or native phone hold transition. The endpoint
 * negotiates hold; Core owns authorization, timestamps and opposite-side media.
 */
export async function recordHoldIntent(pool, {
  interactionId,
  agentId,
  stationId = null,
  action,
  requestId = randomUUID(),
  provider = null,
  holdSettings = {},
  observed = false,
}) {
  if (!pool) fail("ACD database unavailable", 503);
  if (!interactionId) fail("Work item is required", 400);
  if (!agentId && !stationId) fail("Agent or station identity is required", 401);
  if (stationId && !observed) fail("Station hold requires a device observation", 403);
  const actor = agentId ? `agent:${agentId}` : `station:${stationId}`;
  const requestOwner = agentId || actor;
  if (!['hold', 'unhold'].includes(action)) fail("Unsupported hold intent", 400);
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) fail("Invalid hold request id", 400);
  const requestFingerprint = fingerprint({ interactionId, action });

  const db = await pool.connect();
  let sagaId = null;
  let sagaStarted = false;
  let observedUnchanged = false;
  let workItemId = null;
  let result = null;
  try {
    await db.query("BEGIN");
    await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [requestId]);
    const prior = (
      await db.query(`SELECT * FROM acd_action_requests WHERE request_id = $1`, [requestId])
    ).rows[0];
    if (prior) {
      if (prior.agent_id !== requestOwner || prior.fingerprint !== requestFingerprint) {
        fail("Request id already used", 409);
      }
      await db.query("COMMIT");
      return {
        accepted: true,
        requestId,
        eventId: prior.event_id == null ? null : Number(prior.event_id),
        idempotent: true,
      };
    }

    const item = (
      await db.query(
        `SELECT * FROM acd_work_items
          WHERE id::text = $1
            AND channel = 'voice'
          LIMIT 1
          FOR UPDATE`,
        [String(interactionId)],
      )
    ).rows[0];
    if (!item) fail("Work item not found", 404);
    if (item.handoff_saga_id) fail("Wait for the device move or transfer to finish before changing hold.",409);
    if (item.state !== "active" || item.terminal_at) fail("Call is not active", 409);

    const participant = await resolveHoldParticipant(db, item, agentId, stationId);
    if (!participant) fail("Call belongs to another agent", 403);
    const { leg, peer } = participant;
    if (!leg?.provider_call_id) fail("Live agent leg unavailable", 409);
    workItemId = item.id;

    const activeHold = (
      await db.query(
        `SELECT id FROM acd_sagas
          WHERE work_item_id = $1 AND type = 'agent_hold'
            AND state IN ('running', 'compensating')
            AND (data->>'holdingLegId' = $2 OR
              (data->>'holdingLegId' IS NULL AND $3='agent_device'))
          ORDER BY created_at DESC LIMIT 1
          FOR UPDATE`,
        [item.id, leg.id, leg.role],
      )
    ).rows[0];
    sagaId = activeHold?.id || null;

    const latest = (
      await db.query(
        `SELECT id, type, occurred_at
           FROM acd_events
          WHERE work_item_id = $1
            AND type IN ('hold_started', 'hold_ended')
            AND payload->>'leg_id' = $2
          ORDER BY id DESC
          LIMIT 1`,
        [item.id, leg.id],
      )
    ).rows[0];
    const desiredType = action === "hold" ? "hold_started" : "hold_ended";
    // Device snapshots are retried until acknowledged. An unchanged snapshot
    // is not a new action (and an initially active phone is not an unhold).
    if (observed && (latest?.type === desiredType || (!latest && action === "unhold"))) {
      await db.query("COMMIT");
      observedUnchanged = true;
      result = { accepted: true, idempotent: true, state: action === "hold" ? "held" : "active" };
    } else {
      let recorded = null;
      if (latest?.type !== desiredType) {
        const durationSeconds = action === "unhold" && latest?.type === "hold_started"
          ? Math.max(0, Math.floor((Date.now() - new Date(latest.occurred_at).getTime()) / 1000))
          : null;
        recorded = await appendEvent(db, {
          workItemId: item.id,
          agentId,
          type: desiredType,
          actor,
          payload: {
            request_id: requestId,
            leg_id: leg.id,
            provider_call_id: leg.provider_call_id,
            previous_leg_state: leg.state,
            ...(durationSeconds == null ? {} : { duration_seconds: durationSeconds }),
          },
        });
        await db.query(
          `UPDATE acd_legs
              SET state = CASE
                WHEN $2 = 'hold' THEN 'held'
                WHEN bridged_at IS NOT NULL THEN 'bridged'
                ELSE 'answered'
              END
            WHERE id = $1 AND ended_at IS NULL`,
          [leg.id, action],
        );
      }

      if (provider && action === "hold" && !sagaId) {
        const settings = normalizeAgentHoldSettings(holdSettings);
        const enabled = settings.announcement_enabled || Boolean(settings.media_name);
        if (enabled && !peer?.provider_call_id) fail("Live opposite call leg unavailable", 409);
        if (enabled) {
          const started = await startAgentHoldSaga(db, {
            workItemId: item.id,
            customerProviderCallId: peer.provider_call_id,
            holdingLegId: leg.id,
            holdingProviderCallId: leg.provider_call_id,
            settings,
          });
          sagaId = started.sagaId;
          sagaStarted = true;
        }
      }

      const eventId = recorded?.eventId || latest?.id || null;
      await db.query(
        `INSERT INTO acd_action_requests
           (request_id, agent_id, work_item_id, action, fingerprint, saga_id, leg_id, event_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [requestId, requestOwner, item.id, action, requestFingerprint, sagaId, leg.id, eventId],
      );
      await db.query("COMMIT");
      result = {
        accepted: true,
        requestId,
        workItemId: item.id,
        legId: leg.id,
        sagaId,
        eventId: eventId == null ? null : Number(eventId),
        state: action === "hold" ? "held" : "active",
        idempotent: false,
      };
    }
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    db.release();
  }

  if (provider && sagaId) {
    if (action === "hold" && (sagaStarted || observedUnchanged)) {
      await driveSaga(pool, sagaId, { provider, node: "hold-intent" });
    } else if (action === "unhold") {
      await applySagaEvent(pool, {
        workItemId,
        name: "intent.unhold",
        payload: { hold_saga_id: sagaId },
        provider,
        node: "hold-intent",
        actor,
      });
    }
  }
  return result;
}
