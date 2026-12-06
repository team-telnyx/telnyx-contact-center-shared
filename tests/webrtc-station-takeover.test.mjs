import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prepareAcdTestPool } from './helpers/acd-test-db.mjs';
import { ensureStationSchema } from '../lib/telephony/stations-schema.mjs';
import { ensureWebStation } from '../lib/telephony/extensions.mjs';
import { claimStation, bindWebStation, readLoginChoice, stationInventory, releaseAuthStations } from '../lib/telephony/stations.mjs';
import { registerVoiceEndpoint, authenticateVoiceEndpoint, chooseVoiceEndpoint, readVoiceEndpoints, followComputerSelection, revokeAuthVoiceEndpoints } from '../lib/acd/voice-endpoints.mjs';
import { reserveSupervisionVoice } from '../lib/acd/direct-capacity.mjs';
import { createWorkItem } from '../lib/acd/lifecycle.mjs';
import { heartbeatAgentSession } from '../lib/acd/sessions.mjs';
import { prepareWebRtcTakeover, commitWebRtcTakeover, cancelWebRtcTakeover, sweepWebRtcTakeovers } from '../lib/telephony/webrtc-takeover.mjs';
let db;
const provision = async id => ({ id: `credential-${id}`, username: `sip-${id}` });
const release = async () => true;
before(async () => {
  db = await prepareAcdTestPool('cc_webrtc_takeover_test');
  await db.query(`DROP TABLE IF EXISTS cc_webrtc_takeovers,cc_station_leases,cc_voice_login_choices,cc_extension_assignments,
    cc_extension_pool_types,cc_extension_pools,cc_station_audit,cc_phone_stations,hp_phones,cc_user_sessions CASCADE;
    CREATE TABLE cc_user_sessions(id TEXT PRIMARY KEY,user_id TEXT,session_token TEXT,logout_at TIMESTAMPTZ);
    ALTER TABLE users ADD COLUMN extension TEXT, ADD COLUMN experimental_features BOOLEAN DEFAULT true;
    CREATE TABLE hp_phones(id UUID PRIMARY KEY,mac TEXT,phone_name TEXT,label TEXT,model TEXT,vendor TEXT,agent_id TEXT,
      sip_username TEXT,telnyx_connection_id TEXT,telnyx_credential_id TEXT,provisioning_state TEXT,settings JSONB DEFAULT '{}');`);
  await ensureStationSchema(db); await ensureStationSchema(db);
});
after(async () => db?.end());
async function fixture() {
  const id = randomUUID(), first = { id, username: id, authSessionId: randomUUID(), experimental_features: true };
  const second = { ...first, authSessionId: randomUUID() }, third = { ...first, authSessionId: randomUUID() };
  await db.query('INSERT INTO users(id,username) VALUES($1,$1)', [id]);
  for (const user of [first,second,third]) await db.query('INSERT INTO cc_user_sessions(id,user_id,session_token) VALUES($1,$2,$1)', [user.authSessionId,id]);
  const station = await ensureWebStation(db, first);
  const claimed = await claimStation(db, first, { stationId: station.id, deviceId: randomUUID() });
  const original = await registerVoiceEndpoint(db, first, { kind: 'web', deviceId: randomUUID() }, provision);
  await bindWebStation(db, first, original.registration.id);
  const endpoint = await authenticateVoiceEndpoint(db, first, original.registration.token);
  await heartbeatAgentSession(db, { agentId: id, sessionId: endpoint.id, voiceEndpoint: endpoint, voiceReady: true, chatReady: true });
  const selected = await chooseVoiceEndpoint(db, first, { endpointId: endpoint.id, expectedGeneration: original.generation });
  await db.query("UPDATE acd_agent_sessions SET capabilities=jsonb_set(capabilities,'{chat}','true') WHERE id=$1",[endpoint.id]);
  await claimStation(db, second, { kind: 'none', deviceId: randomUUID() });
  return { first, second, third, station, original, endpoint, selected,
    body: { stationId: station.id, expectedLeaseGeneration: claimed.leaseGeneration, deviceId: randomUUID() } };
}
const prepare = (f, user = f.second, extra = {}) => prepareWebRtcTakeover(db, user, { ...f.body, deviceId: randomUUID(), ...extra }, { provision, release });
const commit = (f, p, user = f.second) => commitWebRtcTakeover(db, user, p.registration.token, { ready: true });
async function unchanged(f) {
  const selected = await readVoiceEndpoints(db, f.first.id);
  assert.equal(selected.endpointId, f.selected.endpointId); assert.equal(selected.generation, f.selected.generation);
  assert.equal((await readLoginChoice(db, f.first)).kind, 'webrtc');
  assert.equal((await db.query('SELECT telephony_user_name FROM users WHERE id=$1', [f.first.id])).rows[0].telephony_user_name, f.endpoint.sip_username);
}
test('preparation is invisible to routing, selection and computer fallback', async () => {
  const f = await fixture(), p = await prepare(f);
  await unchanged(f);
  assert.equal((await readVoiceEndpoints(db, f.first.id)).endpoints.some(e => e.id === p.registration.id), false);
  await assert.rejects(chooseVoiceEndpoint(db, f.second, { endpointId: p.registration.id, expectedGeneration: f.selected.generation }), { status: 409 });
  await db.query("UPDATE cc_voice_endpoints SET socket_ready_until=now()-interval '1 second' WHERE id=$1", [f.endpoint.id]);
  assert.equal(await followComputerSelection(db, f.first.id), null);
  await cancelWebRtcTakeover(db, f.second, p.registration.token, { release }); await unchanged(f);
});
test('commit atomically selects the ready endpoint and leaves the old login without voice', async () => {
  const f = await fixture(), p = await prepare(f), result = await commit(f, p);
  assert.equal(result.endpointId, p.registration.id);
  assert.equal(BigInt(result.generation), BigInt(f.selected.generation) + 1n);
  const choice = await readLoginChoice(db, f.first);
  assert.equal(choice.kind, 'none'); assert.equal(choice.station_id, null); assert.equal(choice.no_voice_reason, 'webrtc_taken_over');
  assert.equal((await readLoginChoice(db, f.second)).kind, 'webrtc');
  assert.equal((await db.query('SELECT logout_at FROM cc_user_sessions WHERE session_token=$1', [f.first.authSessionId])).rows[0].logout_at, null);
  const session = (await db.query('SELECT capabilities FROM acd_agent_sessions WHERE id=$1', [f.endpoint.id])).rows[0];
  assert.equal(session.capabilities.voice, false); assert.equal(session.capabilities.chat, true);
  assert.equal((await db.query('SELECT telephony_user_name FROM users WHERE id=$1', [f.first.id])).rows[0].telephony_user_name, `sip-${p.registration.id}`);
  assert.equal(await followComputerSelection(db, f.first.id), null);
  await assert.rejects(authenticateVoiceEndpoint(db, f.first, f.original.registration.token), { status: 403 });
  await assert.rejects(heartbeatAgentSession(db, { agentId:f.first.id, sessionId:f.endpoint.id, voiceEndpoint:f.endpoint, voiceReady:true }), { status: 403 });
  await assert.rejects(registerVoiceEndpoint(db, f.first, { kind:'web', deviceId:randomUUID() }, provision), { status: 409 });
  await releaseAuthStations(db, f.first); await revokeAuthVoiceEndpoints(db, f.first, f.first.authSessionId);
  assert.equal((await readVoiceEndpoints(db, f.first.id)).endpointId, result.endpointId, 'old logout cannot change the new phone');
});
test('lost commit response can be retried or reconciled by cancellation without a second switch', async () => {
  const f = await fixture(), p = await prepare(f), result = await commit(f, p);
  assert.equal((await commit(f, p)).generation, result.generation);
  let deleted = false;
  const recovered = await cancelWebRtcTakeover(db, f.second, p.registration.token, { release:async()=>{deleted=true;} });
  assert.equal(recovered.committed, true); assert.equal(recovered.endpointId, result.endpointId); assert.equal(deleted, false);
});
for (const workflow of ['offered','handling','wrapup']) test(`${workflow} work blocks preparation and exposes a badge`, async () => {
  const f = await fixture();
  await db.query('UPDATE acd_agent_state SET workflow_state=$2 WHERE agent_id=$1', [f.first.id,workflow]);
  let provisioned = false;
  await assert.rejects(prepareWebRtcTakeover(db, f.second, f.body, { provision:async()=>{provisioned=true;}, release }), { status:409 });
  assert.equal(provisioned,false); await unchanged(f);
  const phone = (await stationInventory(db,f.second)).find(s=>s.id===f.station.id);
  assert.equal(phone.can_take_over,false); assert.equal(phone.work_state,workflow==='wrapup'?'wrapup':'on_call');
});
test('a call arriving after preparation blocks commit and leaves the original route intact', async () => {
  const f = await fixture(), p = await prepare(f);
  await db.query("UPDATE acd_agent_state SET workflow_state='handling' WHERE agent_id=$1", [f.first.id]);
  await assert.rejects(commit(f,p), { status:409 }); await unchanged(f);
  await cancelWebRtcTakeover(db,f.second,p.registration.token,{release});
});
test('two concurrent takeover commits have exactly one winner', async () => {
  const f = await fixture(), a = await prepare(f), b = await prepare(f,f.third);
  const outcomes = await Promise.allSettled([commit(f,a),commit(f,b,f.third)]);
  assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(outcomes.find(r=>r.status==='rejected').reason.status,409);
  assert.equal(BigInt((await readVoiceEndpoints(db,f.first.id)).generation),BigInt(f.selected.generation)+1n);
});
test('another user, a hardware phone, stale generation and closed login cannot take over', async () => {
  const f = await fixture(), outsider = await fixture();
  await assert.rejects(prepare(f,outsider.second), { status:403 });
  await assert.rejects(prepare(f,f.second,{ expectedLeaseGeneration:randomUUID() }), { status:409 });
  const sip = randomUUID(); await db.query("INSERT INTO cc_phone_stations(id,name,kind,owner_id) VALUES($1,'SIP','sip',$2)",[sip,f.first.id]);
  await assert.rejects(prepare(f,f.second,{ stationId:sip }), { status:403 });
  const p = await prepare(f);
  await assert.rejects(commit(f,p,f.third), { status:403 });
  await db.query('UPDATE cc_user_sessions SET logout_at=now() WHERE session_token=$1',[f.second.authSessionId]);
  await assert.rejects(commit(f,p), { status:401 }); await unchanged(f);
});
test('SDK readiness, expiry and voice policy are rechecked before commit', async () => {
  const f = await fixture(), p = await prepare(f);
  await assert.rejects(commitWebRtcTakeover(db,f.second,p.registration.token,{ready:false}),{status:409});
  await db.query("INSERT INTO cc_agent_channel_policies(agent_id,channel,enabled,max_concurrent,weight) VALUES($1,'voice',false,1,1)",[f.first.id]);
  await assert.rejects(commit(f,p),{status:403});
  await db.query('DELETE FROM cc_agent_channel_policies WHERE agent_id=$1',[f.first.id]);
  await db.query("UPDATE cc_webrtc_takeovers SET expires_at=now()-interval '1 second' WHERE id=$1",[p.registration.id]);
  await assert.rejects(commit(f,p),{status:409}); await unchanged(f);
});
test('provisioning failure and failed remote cleanup preserve the original phone', async () => {
  const f = await fixture();
  await assert.rejects(prepareWebRtcTakeover(db,f.second,f.body,{provision:async()=>{throw new Error('provider down');},release}),/provider down/);
  const p = await prepare(f);
  await cancelWebRtcTakeover(db,f.second,p.registration.token,{release:async()=>false});
  assert.equal((await db.query('SELECT 1 FROM cc_webrtc_takeovers WHERE id=$1',[p.registration.id])).rowCount,1);
  const deleted=[]; await sweepWebRtcTakeovers(db,{release:async id=>{deleted.push(id);return true;}});
  assert.ok(deleted.includes(`credential-${p.registration.id}`)); await unchanged(f);
});
test('a late registration request that began before takeover cannot resurrect the old session', async () => {
  const f = await fixture(), p = await prepare(f);
  const deleted=[];
  let unblock, started; const entered = new Promise(r=>{started=r;});
  const late = registerVoiceEndpoint(db,f.first,{kind:'web',deviceId:randomUUID()},async id=>{started();await new Promise(r=>{unblock=r;});return provision(id);},{release:async id=>{deleted.push(id);}});
  await entered; const result = await commit(f,p); unblock();
  await assert.rejects(late,{status:409});
  assert.equal(deleted.length,1);
  assert.equal((await readVoiceEndpoints(db,f.first.id)).endpointId,result.endpointId);
});

test('held/transfer reservations block even an idle workflow and expired station lease', async () => {
  const f = await fixture();
  const work = await createWorkItem(db,{channel:'voice',direction:'inbound',idempotencyKey:randomUUID()});
  await db.query(`INSERT INTO acd_reservations(id,work_item_id,agent_id,channel,state,weight,lease_expires_at)
    VALUES($1,$2,$3,'voice','active',1,now()-interval '1 minute')`,[randomUUID(),work.id,f.first.id]);
  await db.query("UPDATE cc_station_leases SET expires_at=now()-interval '1 minute' WHERE station_id=$1",[f.station.id]);
  await assert.rejects(prepare(f),{status:409});
  const phone=(await stationInventory(db,f.second)).find(s=>s.id===f.station.id);
  assert.equal(phone.work_state,'on_call'); assert.equal(phone.can_take_over,false);
});

test('a no-voice supervisor cannot originate on another login before or after takeover', async () => {
  const f = await fixture();
  const supervise = user => reserveSupervisionVoice(db, { agentId:user.id, authSessionId:user.authSessionId,
    target:'sip:supervisor@sip.telnyx.com', supervisedCallControlId:'v3:controlled-call', role:'monitor' });
  await assert.rejects(supervise(f.second), {status:409, message:'Choose a phone in this session to supervise voice calls.'});
  await unchanged(f);
  const p = await prepare(f), selected = await commit(f,p);
  await assert.rejects(supervise(f.first), {status:409, message:'Choose a phone in this session to supervise voice calls.'});
  assert.equal((await readVoiceEndpoints(db,f.first.id)).endpointId,selected.endpointId);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM acd_reservations WHERE agent_id=$1 AND state<>'released'",[f.first.id])).rows[0].n,0);
});
