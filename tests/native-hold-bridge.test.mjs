import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prepareAcdTestPool, seedAgent, makeFakeProvider } from './helpers/acd-test-db.mjs';
import { ensureStationSchema } from '../lib/telephony/stations-schema.mjs';
import { recordBridgeHoldObservation } from '../lib/telephony/native-hold.mjs';
import { clearSagaDeadlineWakeups } from '../lib/acd/saga-engine.mjs';

const pool = await prepareAcdTestPool('acd_core_test_native_hold');
after(() => { clearSagaDeadlineWakeups(); return pool.end(); });
await pool.query(`DROP TABLE IF EXISTS cc_station_leases,cc_voice_login_choices,cc_extension_assignments,
  cc_extension_pool_types,cc_extension_pools,cc_phone_stations,hp_phones CASCADE;
  CREATE TABLE hp_phones(id UUID PRIMARY KEY,local_bridge_id TEXT,provisioning_state TEXT);`);
await ensureStationSchema(pool);

test('bridge hold requires its own enabled inventory, selected live endpoint, lease and active participant', async () => {
  const agent = randomUUID(), work = randomUUID(), phone = randomUUID(), station = randomUUID(), endpoint = randomUUID();
  await seedAgent(pool, agent);
  await pool.query("INSERT INTO hp_phones VALUES($1,'own-bridge','provisioned')", [phone]);
  await pool.query("INSERT INTO cc_phone_stations(id,name,kind,phone_id) VALUES($1,'Test','deskphone',$2)", [station,phone]);
  await pool.query(`INSERT INTO cc_voice_endpoints(id,agent_id,auth_session_id,device_id,kind,label,secret_hash,station_id)
    VALUES($1,$2,'test-session','test-device','deskphone','Test','unused',$3)`, [endpoint,agent,station]);
  await pool.query('INSERT INTO cc_agent_voice_preferences(agent_id,endpoint_id) VALUES($1,$2)', [agent,endpoint]);
  await pool.query(`INSERT INTO cc_station_leases(station_id,agent_id,auth_session_id,endpoint_id,expires_at)
    VALUES($1,$2,'test-session',$3,now()+interval '1 hour')`, [station,agent,endpoint]);
  await pool.query("INSERT INTO acd_work_items(id,channel,direction,state) VALUES($1,'voice','inbound','active')", [work]);
  await pool.query(`INSERT INTO acd_legs(id,work_item_id,role,agent_id,provider_call_id,state,bridged_at)
    VALUES($1,$3,'agent_device',$4,'v3:native','bridged',now()),($2,$3,'customer',NULL,'v3:peer','bridged',now())`, [randomUUID(),randomUUID(),work,agent]);
  await pool.query("INSERT INTO acd_segments(id,work_item_id,seq,kind,agent_id,started_at) VALUES($1,$2,1,'agent',$3,now())", [randomUUID(),work,agent]);
  await pool.query("INSERT INTO acd_reservations(id,work_item_id,agent_id,channel,state) VALUES($1,$2,$3,'voice','active')", [randomUUID(),work,agent]);
  const provider = makeFakeProvider(), options = {provider,loadSettings:async()=>({media_name:'global-music'})};
  const message = {phone_id:phone,observation:{ok:true,call:[{Ref:'dialog',CallState:'held',LocalHeld:true}]}};
  assert.equal(await recordBridgeHoldObservation(pool,'another-bridge',message,options),null);
  for (const [disable,restore] of [
    ["UPDATE hp_phones SET provisioning_state='disabled'", "UPDATE hp_phones SET provisioning_state='provisioned'"],
    ['UPDATE cc_phone_stations SET enabled=false','UPDATE cc_phone_stations SET enabled=true'],
    ['UPDATE cc_voice_endpoints SET revoked_at=now()','UPDATE cc_voice_endpoints SET revoked_at=NULL'],
    ["UPDATE cc_station_leases SET purpose='identify'","UPDATE cc_station_leases SET purpose='work'"],
    ['UPDATE cc_agent_voice_preferences SET endpoint_id=NULL',`UPDATE cc_agent_voice_preferences SET endpoint_id='${endpoint}'`],
  ]) {
    await pool.query(disable);
    assert.equal(await recordBridgeHoldObservation(pool,'own-bridge',message,options),null);
    await pool.query(restore);
  }
  assert.equal(provider.calls.length,0);
  assert.equal((await recordBridgeHoldObservation(pool,'own-bridge',message,options)).accepted,true);
  await recordBridgeHoldObservation(pool,'own-bridge',message,options);
  assert.equal(provider.calls.length,1,'retry/reconnect cannot replay hold music');
  assert.match(provider.calls[0].endpoint,/v3%3Apeer\/actions\/playback_start$/);
  const unhold = {...message,observation:{ok:true,call:[{Ref:'dialog',CallState:'remote_hold',LocalHeld:false}]}};
  await recordBridgeHoldObservation(pool,'own-bridge',unhold,options);
  assert.equal(provider.calls.at(-1).operation,'agent_hold_stop_audio');
  await pool.query("UPDATE acd_reservations SET state='released'");
  assert.equal(await recordBridgeHoldObservation(pool,'own-bridge',message,options),null);
  // An unclaimed provisioned handset has no user reservation. Its own Core
  // routing identity authorizes the same audio policy on either call side.
  await pool.query('DELETE FROM cc_station_leases WHERE station_id=$1',[station]);
  await pool.query('UPDATE acd_work_items SET attributes=$2 WHERE id=$1',[work,JSON.stringify({native_station_id:station})]);
  assert.equal((await recordBridgeHoldObservation(pool,'own-bridge',message,options)).accepted,true);
  assert.match(provider.calls.at(-1).endpoint,/v3%3Apeer\/actions\/playback_start$/);
  await recordBridgeHoldObservation(pool,'own-bridge',unhold,options);
  await pool.query('UPDATE acd_work_items SET attributes=$2 WHERE id=$1',[work,JSON.stringify({dial_target:{internal:true,type:'phone',stationId:station}})]);
  assert.equal((await recordBridgeHoldObservation(pool,'own-bridge',message,options)).accepted,true);
  assert.match(provider.calls.at(-1).endpoint,/v3%3Anative\/actions\/playback_start$/);
  await recordBridgeHoldObservation(pool,'own-bridge',unhold,options);
  await pool.query("UPDATE acd_work_items SET state='completed',terminal_at=now() WHERE id=$1",[work]);
  assert.equal(await recordBridgeHoldObservation(pool,'own-bridge',message,options),null);
});
