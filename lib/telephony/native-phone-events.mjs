import { publish, subscribe } from '../events/event-bus.js';

const topic = userId => `native-phone:${userId}`;

// This is an invalidation hint, not call data or a control channel. The toolbar
// re-reads through its authenticated endpoint/lease before applying any state.
// Use the existing PG event bus even when generic SSE fan-out is disabled:
// the bridge relay and the Next server may run in different processes.
export async function publishNativePhoneChange(pool, bridgeId, phoneId, send = publish) {
  if (typeof phoneId !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(phoneId)) return false;
  const { rows } = await pool.query(`SELECT l.agent_id,s.id AS station_id
    FROM hp_phones p JOIN cc_phone_stations s ON s.phone_id=p.id AND s.enabled=true
    JOIN cc_station_leases l ON l.station_id=s.id AND l.purpose='work' AND l.expires_at>now()
    JOIN cc_voice_endpoints e ON e.id=l.endpoint_id AND e.revoked_at IS NULL AND e.station_id=s.id
    JOIN cc_agent_voice_preferences v ON v.agent_id=l.agent_id AND v.endpoint_id=e.id
    WHERE p.id::text=$1 AND p.local_bridge_id=$2 AND p.provisioning_state<>'disabled'
      AND e.agent_id=l.agent_id`, [phoneId,bridgeId]);
  for (const row of rows) await send(topic(row.agent_id), {stationId:String(row.station_id)});
  return rows.length > 0;
}

export function subscribeNativePhoneChanges(userId, handler) {
  return subscribe(topic(userId), handler);
}
