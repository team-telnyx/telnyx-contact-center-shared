import { nativePhoneState } from './native-phone-state.mjs';
import { recordHoldIntent } from '../acd/hold-intents.mjs';
import { loadAgentHoldSettings } from '../acd/consult-hold-settings.mjs';
import { createTelnyxProvider } from '../acd/provider.mjs';

// Only authenticated, server/device-observed state reaches this function.
// An unknown/multiple-call snapshot must not start or stop anybody's media.
export async function recordNativeHoldObservation(pool, agentId, observation, {
  provider = createTelnyxProvider(), loadSettings = loadAgentHoldSettings, stationId = null,
} = {}) {
  const state = nativePhoneState(observation);
  if (observation?.ok === false || !state.controllable || !state.isConnected || (!agentId && !stationId)) return null;
  const work = agentId ? (await pool.query(`SELECT DISTINCT w.id FROM acd_reservations r
    JOIN acd_work_items w ON w.id=r.work_item_id WHERE r.agent_id=$1
      AND r.channel='voice' AND r.state='active' AND w.state='active'
      AND w.terminal_at IS NULL AND w.handoff_saga_id IS NULL`, [String(agentId)])).rows
    : (await pool.query(`SELECT id FROM acd_work_items WHERE channel='voice' AND state='active'
      AND terminal_at IS NULL AND handoff_saga_id IS NULL AND
      (attributes->>'native_station_id'=$1 OR
        (attributes->'dial_target'->>'internal'='true' AND attributes->'dial_target'->>'stationId'=$1))`, [stationId])).rows;
  if (work.length !== 1) return null;
  return recordHoldIntent(pool, { interactionId: work[0].id, agentId: agentId ? String(agentId) : null, stationId,
    action: state.isLocallyHeld ? 'hold' : 'unhold', observed: true,
    provider, holdSettings: await loadSettings(pool) });
}

export async function recordBridgeHoldObservation(pool, bridgeId, message, options) {
  const station = (await pool.query(`SELECT s.id,l.agent_id,l.purpose,
      (e.id IS NOT NULL AND e.revoked_at IS NULL AND v.endpoint_id=e.id) AS selected
    FROM hp_phones p
    JOIN cc_phone_stations s ON s.phone_id=p.id AND s.enabled=true
    LEFT JOIN cc_station_leases l ON l.station_id=s.id
    LEFT JOIN cc_voice_endpoints e ON e.id=l.endpoint_id
    LEFT JOIN cc_agent_voice_preferences v ON v.agent_id=l.agent_id
    WHERE p.id::text=$1 AND p.local_bridge_id=$2 AND p.provisioning_state<>'disabled'`,
  [String(message.phone_id || ''), bridgeId])).rows[0];
  if (!station || station.agent_id && (station.purpose !== 'work' || !station.selected)) return null;
  return recordNativeHoldObservation(pool, station.agent_id, message.observation,
    {...options,stationId:station.agent_id ? null : String(station.id)});
}
