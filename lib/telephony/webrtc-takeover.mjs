import { BROWSER_LEASE_SECONDS } from "../acd/browser-lease.mjs";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { stationTransaction, readLoginChoice } from './stations.mjs';
import { hasVoiceWork, applyVoiceSelection, readVoiceEndpoints, activateStationVoiceSession } from '../acd/voice-endpoints.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const hash = value => createHash('sha256').update(value).digest('hex');
const tx = (pool, user, work) => stationTransaction(pool, async () => [String(user.id)], work);

async function validate(db, user, body, state) {
  const agentId = String(user.id);
  if (!(await db.query(`SELECT 1 FROM cc_user_sessions WHERE session_token=$1 AND user_id=$2 AND logout_at IS NULL`,
    [user.authSessionId, agentId])).rowCount) throw fail(401, 'This application session has ended');
  if ((await db.query("SELECT 1 FROM cc_agent_channel_policies WHERE agent_id=$1 AND channel='voice' AND enabled=false", [agentId])).rowCount)
    throw fail(403, 'Voice is disabled for this account');
  const station = (await db.query('SELECT * FROM cc_phone_stations WHERE id=$1', [body.stationId])).rows[0];
  if (!station?.enabled || station.kind !== 'webrtc' || station.owner_id !== agentId)
    throw fail(403, 'Only your own WebRTC phone can be taken over');
  const lease = (await db.query('SELECT * FROM cc_station_leases WHERE station_id=$1 FOR UPDATE', [station.id])).rows[0];
  if (!lease || lease.agent_id !== agentId || lease.purpose !== 'work' || lease.auth_session_id === user.authSessionId
    || lease.generation !== body.expectedLeaseGeneration)
    throw fail(409, 'The phone session changed. Refresh before taking it over.');
  if (await hasVoiceWork(db, agentId, state))
    throw fail(409, 'Finish the voice/video interaction and wrap-up before taking over this phone.');
  return { station, lease };
}

// A prepared credential is deliberately NOT an endpoint. Neither explicit selection,
// computer fallback nor inbound routing can use it until the new SDK is connected.
export async function prepareWebRtcTakeover(pool, user, body, { provision, release }) {
  if (!/^[0-9a-f-]{36}$/i.test(body.stationId || '') || !/^[0-9a-f-]{36}$/i.test(body.expectedLeaseGeneration || '')
    || !body.deviceId || String(body.deviceId).length > 128) throw fail(400, 'Invalid phone takeover');
  await tx(pool, user, (db, states) => validate(db, user, body, states.get(String(user.id))));
  const id = randomUUID(), secret = randomBytes(32).toString('base64url');
  const credential = await provision(id);
  try {
    if (!credential?.id || !credential.username) throw fail(503, 'Could not prepare the WebRTC phone');
    await tx(pool, user, async (db, states) => {
      const { lease } = await validate(db, user, body, states.get(String(user.id)));
      await db.query(`INSERT INTO cc_webrtc_takeovers(id,agent_id,auth_session_id,station_id,previous_generation,
        previous_auth_session_id,device_id,secret_hash,credential_id,sip_username,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()+interval '2 minutes')`,
      [id,String(user.id),user.authSessionId,body.stationId,lease.generation,lease.auth_session_id,body.deviceId,hash(secret),credential.id,credential.username]);
    });
    return { registration: { id, token: `${id}.${secret}`, deviceId: body.deviceId }, credentialId: credential.id };
  } catch (error) {
    if (credential?.id) await release(credential.id).catch(() => {});
    throw error;
  }
}

async function attempt(db, user, token) {
  const [id, secret] = String(token || '').split('.');
  if (!/^[0-9a-f-]{36}$/i.test(id || '') || !secret) throw fail(403, 'Invalid phone takeover');
  const row = (await db.query(`SELECT * FROM cc_webrtc_takeovers WHERE id=$1 AND agent_id=$2 AND auth_session_id=$3 FOR UPDATE`,
    [id,String(user.id),user.authSessionId])).rows[0];
  if (!row || !timingSafeEqual(Buffer.from(hash(secret)), Buffer.from(row.secret_hash))) throw fail(403, 'Invalid phone takeover');
  return row;
}
async function committedResult(db, user, row, token) {
  const choice = await readLoginChoice(db, user);
  if (choice?.endpoint_id !== row.id) throw fail(409, 'The phone session changed. Refresh before taking it over.');
  return { choice, ...await readVoiceEndpoints(db, String(user.id)),
    registration: { id: row.id, token, deviceId: row.device_id, autoSelect: false } };
}

export async function commitWebRtcTakeover(pool, user, token, { ready } = {}) {
  if (ready !== true) throw fail(409, 'Connect the WebRTC phone before taking it over');
  return tx(pool, user, async (db, states) => {
    const row = await attempt(db, user, token);
    if (row.committed_at) return committedResult(db, user, row, token); // Lost HTTP response: safe to retry.
    if (new Date(row.expires_at) <= new Date()) throw fail(409, 'Phone takeover expired. Please try again.');
    const { lease } = await validate(db, user, { stationId: row.station_id, expectedLeaseGeneration: row.previous_generation }, states.get(String(user.id)));
    const preference = (await db.query('SELECT * FROM cc_agent_voice_preferences WHERE agent_id=$1', [String(user.id)])).rows[0];
    await db.query(`INSERT INTO cc_agent_voice_preferences(agent_id) VALUES($1) ON CONFLICT DO NOTHING`, [String(user.id)]);
    await db.query(`INSERT INTO cc_voice_endpoints(id,agent_id,auth_session_id,device_id,kind,label,secret_hash,
      credential_id,sip_username,station_id,ready,expires_at,socket_ready_until,last_seen_at)
      VALUES($1,$2,$3,$4,'web','Computer',$5,$6,$7,$8,true,now()+interval '${BROWSER_LEASE_SECONDS} seconds',now()+interval '${BROWSER_LEASE_SECONDS} seconds',now())`,
    [row.id,row.agent_id,row.auth_session_id,row.device_id,row.secret_hash,row.credential_id,row.sip_username,row.station_id]);
    // Persist no-voice, not a missing choice: a sleeping tab must not silently re-enrol.
    await db.query(`INSERT INTO cc_voice_login_choices(auth_session_id,agent_id,kind,pending_selection,no_voice_reason)
      VALUES($1,$2,'none',false,'webrtc_taken_over') ON CONFLICT(auth_session_id) DO UPDATE
      SET station_id=NULL,kind='none',pending_selection=false,no_voice_reason='webrtc_taken_over',selected_at=now()`,
    [lease.auth_session_id,row.agent_id]);
    await db.query(`UPDATE cc_voice_endpoints SET revoked_at=now(),ready=false,video_ready=false,push_ready=false,
      expires_at=now(),socket_ready_until=now() WHERE station_id=$1 AND agent_id=$2 AND auth_session_id=$3`,
    [row.station_id,row.agent_id,lease.auth_session_id]);
    await db.query(`UPDATE cc_station_leases SET auth_session_id=$2,endpoint_id=$3,generation=gen_random_uuid(),
      claimed_at=now(),heartbeat_at=now(),expires_at=now()+interval '${BROWSER_LEASE_SECONDS} seconds' WHERE station_id=$1`,
    [row.station_id,row.auth_session_id,row.id]);
    await db.query(`INSERT INTO cc_voice_login_choices(auth_session_id,agent_id,station_id,kind,pending_selection)
      VALUES($1,$2,$3,'webrtc',false) ON CONFLICT(auth_session_id) DO UPDATE
      SET station_id=$3,kind='webrtc',pending_selection=false,no_voice_reason=NULL,selected_at=now()`,
    [row.auth_session_id,row.agent_id,row.station_id]);
    await activateStationVoiceSession(db, { stationId: row.station_id, agentId: row.agent_id,
      previousAuthSessionId: lease.auth_session_id, endpointId: row.id, deviceId: row.device_id });
    await applyVoiceSelection(db, row.agent_id, { id: row.id, credential_id: row.credential_id, sip_username: row.sip_username, video_reachable: false },
      { generation: preference?.generation || '0', actor: `agent:${user.id}`, reason: 'webrtc_taken_over' });
    await db.query(`UPDATE cc_webrtc_takeovers SET committed_at=now(),credential_id=NULL WHERE id=$1`, [row.id]);
    await db.query(`INSERT INTO cc_station_audit(actor_id,action,target_id,detail) VALUES($1,'webrtc_taken_over',$2,$3)`,
      [row.agent_id,row.station_id,JSON.stringify({ endpointId:row.id,previousGeneration:lease.generation })]);
    return committedResult(db, user, row, token);
  });
}

export async function cancelWebRtcTakeover(pool, user, token, { release }) {
  const result = await tx(pool, user, async db => {
    const row = await attempt(db, user, token);
    if (row.committed_at) return { committed: true, ...await committedResult(db, user, row, token) };
    await db.query("UPDATE cc_webrtc_takeovers SET expires_at=now() WHERE id=$1", [row.id]);
    return { credentialId: row.credential_id, id: row.id };
  });
  if (result.committed) return result;
  if (result.credentialId && await release(result.credentialId))
    await pool.query('DELETE FROM cc_webrtc_takeovers WHERE id=$1 AND committed_at IS NULL', [result.id]);
  return { cancelled: true };
}

// Invoked by the existing credential reconciler. Failed deletions remain retryable.
export async function sweepWebRtcTakeovers(pool, { release, limit = 50 }) {
  if (!(await pool.query("SELECT to_regclass('cc_webrtc_takeovers') AS table_name")).rows[0].table_name) return;
  const rows = (await pool.query(`SELECT id,agent_id,credential_id FROM cc_webrtc_takeovers
    WHERE committed_at IS NULL AND expires_at<now() ORDER BY expires_at LIMIT $1`, [limit])).rows;
  for (const candidate of rows) {
    const row = await tx(pool, { id: candidate.agent_id }, async db => (await db.query(
      'SELECT * FROM cc_webrtc_takeovers WHERE id=$1 AND committed_at IS NULL AND expires_at<now() FOR UPDATE', [candidate.id])).rows[0]);
    if (!row) continue; // Commit won the same lock; its credential now belongs to the endpoint.
    if (!row.credential_id || await release(row.credential_id))
      await pool.query('DELETE FROM cc_webrtc_takeovers WHERE id=$1 AND committed_at IS NULL AND expires_at<now()', [row.id]);
  }
  await pool.query("DELETE FROM cc_webrtc_takeovers WHERE committed_at<now()-interval '1 day'");
}
