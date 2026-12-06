import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {prepareAcdTestPool,seedAgent} from './helpers/acd-test-db.mjs';
import {ensureStationSchema} from '../lib/telephony/stations-schema.mjs';
import {publishNativePhoneChange,subscribeNativePhoneChanges} from '../lib/telephony/native-phone-events.mjs';
import {closeEventBus} from '../lib/events/event-bus.js';
import {getPostgresPool} from '../lib/postgres.mjs';

const database='acd_core_test_native_phone_events';
const pool=await prepareAcdTestPool(database);
process.env.POSTGRES_DB=database;
process.env.SSE_FANOUT='false';
after(async()=>{await closeEventBus();await pool.end();await getPostgresPool()?.end();});
await pool.query(`DROP TABLE IF EXISTS cc_station_leases,cc_voice_login_choices,cc_extension_assignments,
  cc_extension_pool_types,cc_extension_pools,cc_phone_stations,hp_phones CASCADE;
  CREATE TABLE hp_phones(id UUID PRIMARY KEY,local_bridge_id TEXT,provisioning_state TEXT);`);
await ensureStationSchema(pool);

test('only the selected live lease receives an inventory-scoped hint via real PostgreSQL notifications',async()=>{
 const agent=randomUUID(),phone=randomUUID(),station=randomUUID(),endpoint=randomUUID();
 await seedAgent(pool,agent);
 await pool.query("INSERT INTO hp_phones VALUES($1,'own-bridge','provisioned')",[phone]);
 await pool.query("INSERT INTO cc_phone_stations(id,name,kind,phone_id) VALUES($1,'Test','deskphone',$2)",[station,phone]);
 await pool.query(`INSERT INTO cc_voice_endpoints(id,agent_id,auth_session_id,device_id,kind,label,secret_hash,station_id)
  VALUES($1,$2,'test-session','test-device','deskphone','Test','unused',$3)`,[endpoint,agent,station]);
 await pool.query('INSERT INTO cc_agent_voice_preferences(agent_id,endpoint_id) VALUES($1,$2)',[agent,endpoint]);
 await pool.query(`INSERT INTO cc_station_leases(station_id,agent_id,auth_session_id,endpoint_id,expires_at)
  VALUES($1,$2,'test-session',$3,now()+interval '1 hour')`,[station,agent,endpoint]);
 const received=[],others=[];
 const unsubscribe=await subscribeNativePhoneChanges(agent,data=>received.push(data));
 const other=await subscribeNativePhoneChanges(randomUUID(),data=>others.push(data));
 try{
  assert.equal(await publishNativePhoneChange(pool,'other-bridge',phone),false);
  assert.equal(await publishNativePhoneChange(pool,'own-bridge','invalid/phone'),false);
  assert.equal(await publishNativePhoneChange(pool,'own-bridge',phone),true);
  const deadline=Date.now()+3000;
  while(!received.length&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));
  assert.deepEqual(received,[{stationId:station}]);assert.deepEqual(others,[]);
  const sent=[];
  for(const [disable,restore] of [
   ["UPDATE hp_phones SET provisioning_state='disabled'","UPDATE hp_phones SET provisioning_state='provisioned'"],
   ["UPDATE cc_phone_stations SET enabled=false","UPDATE cc_phone_stations SET enabled=true"],
   ["UPDATE cc_station_leases SET expires_at=now()-interval '1 second'","UPDATE cc_station_leases SET expires_at=now()+interval '1 hour'"],
   ["UPDATE cc_station_leases SET purpose='identify'","UPDATE cc_station_leases SET purpose='work'"],
   ["UPDATE cc_voice_endpoints SET revoked_at=now()","UPDATE cc_voice_endpoints SET revoked_at=NULL"],
   ["UPDATE cc_agent_voice_preferences SET endpoint_id=NULL",`UPDATE cc_agent_voice_preferences SET endpoint_id='${endpoint}'`],
  ]){
   await pool.query(disable);assert.equal(await publishNativePhoneChange(pool,'own-bridge',phone,async(...args)=>sent.push(args)),false);await pool.query(restore);
  }
  assert.deepEqual(sent,[]);
 }finally{unsubscribe();other();}
});

test('the real WebSocket relay routes hints across processes and rejects a foreign phone inventory',async()=>{
 const {WebSocketServer,WebSocket}=await import('ws');
 const {once}=await import('node:events');
 const {registerBridgeConnection}=await import('../lib/hardphones/bridge-relay.mjs');
 await pool.query(`CREATE TABLE IF NOT EXISTS hp_local_bridges(bridge_id text PRIMARY KEY,status text,last_seen_at timestamptz,metadata jsonb DEFAULT '{}',updated_at timestamptz)`);
 const phone=(await pool.query('SELECT id FROM hp_phones LIMIT 1')).rows[0].id;
 const lease=(await pool.query('SELECT agent_id,station_id FROM cc_station_leases LIMIT 1')).rows[0];
 const previous=process.env.HARDPHONE_BRIDGE_TOKEN;process.env.HARDPHONE_BRIDGE_TOKEN='synthetic-test-token-'+randomUUID();
 const server=new WebSocketServer({host:'127.0.0.1',port:0});await once(server,'listening');
 server.on('connection',(socket,request)=>void registerBridgeConnection(socket,request));
 const received=[];const unsubscribe=await subscribeNativePhoneChanges(lease.agent_id,payload=>received.push(payload));
 let socket;
 async function connect(bridge){
  const client=new WebSocket(`ws://127.0.0.1:${server.address().port}/?bridge_id=${bridge}`,{headers:{Authorization:`Bearer ${process.env.HARDPHONE_BRIDGE_TOKEN}`}});
  const [raw]=await once(client,'message');assert.equal(JSON.parse(String(raw)).type,'registered');return client;
 }
 try{
  socket=await connect('foreign-bridge');socket.send(JSON.stringify({type:'phone_state_changed',phone_id:phone}));
  await new Promise(r=>setTimeout(r,40));assert.deepEqual(received,[]);socket.terminate();
  socket=await connect('own-bridge');socket.send(JSON.stringify({type:'phone_state_changed',phone_id:phone}));
  const deadline=Date.now()+3000;while(!received.length&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));
  assert.deepEqual(received,[{stationId:lease.station_id}]);
 }finally{
  unsubscribe();socket?.terminate();for(const client of server.clients)client.terminate();await new Promise(r=>server.close(r));
  if(previous===undefined)delete process.env.HARDPHONE_BRIDGE_TOKEN;else process.env.HARDPHONE_BRIDGE_TOKEN=previous;
 }
});
