import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prepareAcdTestPool } from './helpers/acd-test-db.mjs';
import { ensureStationSchema } from '../lib/telephony/stations-schema.mjs';
import { syncStationInventory, saveExtensionPool, assignExtension } from '../lib/telephony/extensions.mjs';
import { claimStation, releaseStation, withStationMaintenance } from '../lib/telephony/stations.mjs';
import { lookupExtension, resolveDialTarget } from '../lib/telephony/dialing.mjs';
import { yealinkPhoneConfig } from '../lib/hardphones/config-generators.mjs';
let db;
before(async () => {
  db = await prepareAcdTestPool('cc_phone_review_regressions_test');
  await db.query(`DROP TABLE IF EXISTS cc_webrtc_takeovers,cc_station_leases,cc_voice_login_choices,cc_extension_assignments,
    cc_extension_pool_types,cc_extension_pools,cc_station_audit,cc_phone_stations,hp_phones,cc_user_sessions CASCADE;
    ALTER TABLE users ADD COLUMN extension TEXT, ADD COLUMN experimental_features BOOLEAN DEFAULT true;
    CREATE TABLE cc_user_sessions(id TEXT PRIMARY KEY,user_id TEXT,session_token TEXT,logout_at TIMESTAMPTZ);
    CREATE TABLE hp_phones(id UUID PRIMARY KEY,mac TEXT,phone_name TEXT,label TEXT,model TEXT,vendor TEXT,agent_id TEXT,
      sip_username TEXT,telnyx_connection_id TEXT,telnyx_credential_id TEXT,provisioning_state TEXT,settings JSONB DEFAULT '{}');`);
  await ensureStationSchema(db);
  await saveExtensionPool(db, 'test', {name:'Users',digits:4,start:7000,end:7099,types:['user']});
  await saveExtensionPool(db, 'test', {name:'Phones',digits:4,start:7100,end:7199,types:['phone']});
});
after(async () => { await db?.end(); });
async function user(extension = null, active = true) {
  const id = randomUUID(), authSessionId = randomUUID();
  await db.query('INSERT INTO users(id,username,extension,active) VALUES($1,$1,$2,$3)', [id,extension,active]);
  await db.query('INSERT INTO cc_user_sessions VALUES($1,$2,$1,NULL)', [authSessionId,id]);
  return {id,authSessionId,experimental_features:true};
}
async function phone() {
  const id = randomUUID();
  await db.query(`INSERT INTO hp_phones(id,mac,model,vendor,sip_username,telnyx_connection_id,provisioning_state)
    VALUES($1,'0004f2000001','VVX 300','polycom',$2,$3,'provisioned')`,[id,`phone-${id}`,`connection-${id}`]);
  await syncStationInventory(db);
  return {id,stationId:(await db.query('SELECT id FROM cc_phone_stations WHERE phone_id=$1',[id])).rows[0].id};
}
const check = async () => ({registration_status:'registered'});

test('legacy user extension still resolves to the currently selected phone, without creating assignments', async () => {
  const agent = await user('6500'), target = await phone();
  const selected = await claimStation(db, agent, {stationId:target.stationId,deviceId:'legacy'}, {check});
  try {
    assert.equal((await lookupExtension(db,'6500')).user_id,agent.id);
    const route = await resolveDialTarget(db,'6500',{callerId:'another-agent'});
    assert.equal(route.userId,agent.id);
    assert.equal(route.destination,`sip:phone-${target.id}@sip.telnyx.com`);
    assert.equal((await db.query('SELECT 1 FROM cc_extension_assignments WHERE number=$1',['6500'])).rowCount,0);
    await assert.rejects(resolveDialTarget(db,'6500',{callerId:agent.id}),{status:409});
  } finally { await releaseStation(db,agent,{stationId:target.stationId,generation:selected.leaseGeneration}); }
  await assert.rejects(resolveDialTarget(db,'6500'),{status:409});
});
test('legacy fallback rejects duplicate, inactive and reserved extensions', async () => {
  await user('6501'); await user('6501'); await user('6502',false); await user('112');
  for (const value of ['6501','6502','112','6503']) await assert.rejects(lookupExtension(db,value),{status:404});
});
test('explicit assignments win and an already migrated user has no stale legacy alias', async () => {
  const legacy = await user('6504'), explicit = await user(), target = await phone();
  await assignExtension(db,'test',{type:'user',targetId:legacy.id,number:'7001'});
  await db.query('UPDATE users SET extension=$2 WHERE id=$1',[legacy.id,'6504']);
  await assert.rejects(lookupExtension(db,'6504'),{status:404});
  await assignExtension(db,'test',{type:'phone',targetId:target.id,number:'7101'});
  await db.query('UPDATE users SET extension=$2 WHERE id=$1',[explicit.id,'7101']);
  assert.equal((await lookupExtension(db,'7101')).station_id,target.stationId);
});
for (const change of ['disabled','credentials','cleared credentials','owner']) test(`station claim rejects ${change} changed during the provider registration check`, async () => {
  const agent = await user(), target = await phone();
  const guardedCheck = async () => {
    await withStationMaintenance(db,target.id,async () => {
      if (change === 'disabled') await db.query("UPDATE hp_phones SET provisioning_state='disabled' WHERE id=$1",[target.id]);
      if (change === 'credentials') await db.query("UPDATE hp_phones SET sip_username='new-identity',telnyx_connection_id='new-connection' WHERE id=$1",[target.id]);
      if (change === 'cleared credentials') await db.query("UPDATE hp_phones SET sip_username=NULL,telnyx_connection_id=NULL WHERE id=$1",[target.id]);
      if (change === 'owner') await db.query("UPDATE cc_phone_stations SET shared=false,owner_id=$2 WHERE id=$1",[target.stationId,(await user()).id]);
    });
    return check();
  };
  await assert.rejects(claimStation(db,agent,{stationId:target.stationId,deviceId:'racing'},{check:guardedCheck}),{status:change === 'owner' ? 403 : 409});
  for (const table of ['cc_station_leases','cc_voice_endpoints','cc_voice_login_choices']) {
    assert.equal((await db.query(`SELECT 1 FROM ${table} WHERE agent_id=$1`,[agent.id])).rowCount,0);
  }
  if (change === 'credentials') {
    const selected = await claimStation(db,agent,{stationId:target.stationId,deviceId:'retry'},{check});
    const endpoint = (await db.query('SELECT * FROM cc_voice_endpoints WHERE id=$1',[selected.registration.id])).rows[0];
    assert.equal(endpoint.sip_username,'new-identity');assert.equal(endpoint.credential_id,'new-connection');
    await releaseStation(db,agent,{stationId:target.stationId,generation:selected.leaseGeneration});
  }
});
test('Yealink direct and bridge CTI enable Action URI independently of the allowlist', () => {
  for (const model of ['T22P','T46U']) for (const cti_mode of [undefined,'direct','local_bridge','desktop_bridge','telnyx']) {
    const phone = {vendor:'yealink',model,sip_username:'unchanged',sip_password:'unchanged-secret',settings:{cti_mode}};
    const config = yealinkPhoneConfig(phone);
    assert.ok(config.includes(`features.action_uri.enable = ${cti_mode === 'telnyx' ? 0 : 1}`));
    assert.ok(!config.includes('features.action_uri_limit_ip = any'));
    const restricted = yealinkPhoneConfig({...phone,settings:{cti_mode,cti_allow_ip:'192.0.2.10'}});
    assert.ok(restricted.includes(`features.action_uri.enable = ${cti_mode === 'telnyx' ? 0 : 1}`));
    assert.ok(restricted.includes('features.action_uri_limit_ip = 192.0.2.10'));
    assert.ok(restricted.includes('account.1.user_name = unchanged'));
  }
});
