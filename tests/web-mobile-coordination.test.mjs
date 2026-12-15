import {candidatesForQueue,routeOne} from '../lib/acd/router.mjs';
import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {prepareAcdTestPool,seedAgent,seedQueue,makeTxRunner} from './helpers/acd-test-db.mjs';
import {mutateRefreshSession,hasAuthSession} from '../lib/auth-refresh-sessions.mjs';
import {registerVoiceEndpoint,chooseVoiceEndpoint,readVoiceEndpoints,authenticateVoiceEndpoint,withVoiceControl,revokeAuthVoiceEndpoints} from '../lib/acd/voice-endpoints.mjs';
import {heartbeatAgentSession,expireAgentSessions} from '../lib/acd/sessions.mjs';
import {effectiveAgentStatus,readAgentStatusPresentation,setManualAgentStatus,setWorkflowState} from '../lib/acd/agent-state.mjs';
import {createWorkItem,applyTransition} from '../lib/acd/lifecycle.mjs';
import {tryOfferAndReserve} from '../lib/acd/reservations.mjs';
import {upsertDevice} from '../lib/mobile/devices.mjs';
import {drainMobileAlerts,mobileAlertPayload} from '../lib/mobile/alerts.mjs';
const pool=await prepareAcdTestPool('cc_web_mobile_coordination_test');
after(()=>pool.end());
const tx=makeTxRunner(pool);
const provision=async id=>({id:`cred-${id}`,username:`sip-${id}`});
async function setup(kind = 'ios'){
  const id=randomUUID(); await seedAgent(pool,id);
  const web={id,username:`${id}@test.local`,authSessionId:randomUUID()};
  const mobile={...web,authSessionId:randomUUID()};
  for(const user of [web,mobile])await mutateRefreshSession(id,{add:{sessionId:user.authSessionId,refreshToken:user.authSessionId}},pool);
  const a=await registerVoiceEndpoint(pool,web,{kind:'web',deviceId:randomUUID(),label:'Computer'},provision);
  const deviceId=randomUUID();
  const b=await registerVoiceEndpoint(pool,mobile,{kind,deviceId,label:kind === 'android' ? 'Android' : 'Phone'},provision);
  for(const [user,state] of [[web,a],[mobile,b]]){
    const endpoint=await authenticateVoiceEndpoint(pool,user,state.registration.token);
    await heartbeatAgentSession(pool,{agentId:id,sessionId:endpoint.id,voiceEndpoint:endpoint,voiceReady:true});
  }
  return {id,web,mobile,a,b,deviceId};
}
const request=(registration,generation)=>({headers:new Headers({'x-cc-endpoint-token':registration.token,'x-cc-voice-generation':generation})});

test('independent concurrent logins, single-use rotations and per-session revocation',async()=>{
  const id=randomUUID();await seedAgent(pool,id);
  await Promise.all(['phone','web'].map(sessionId=>mutateRefreshSession(id,{add:{sessionId,refreshToken:sessionId}},pool)));
  const results=await Promise.allSettled([1,2].map(n=>mutateRefreshSession(id,{consume:'phone',add:{sessionId:'phone',refreshToken:`rotated-${n}`}},pool)));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const winner=results[0].status==='fulfilled'?'rotated-1':'rotated-2';
  await mutateRefreshSession(id,{revoke:winner},pool);
  const user=(await pool.query('SELECT * FROM users WHERE id=$1',[id])).rows[0];
  assert.equal(hasAuthSession(user,'phone'),false);assert.equal(hasAuthSession(user,'web'),true);
});

test('selection is explicit; heartbeat never takes ownership; stale and forged controls fail',async()=>{
  const {id,web,mobile,a,b}=await setup();
  assert.equal((await readVoiceEndpoints(pool,id)).endpointId,null);
  const webState=await chooseVoiceEndpoint(pool,web,{endpointId:a.registration.id,expectedGeneration:'0'});
  assert.equal(webState.generation,'1');
  const phone=await authenticateVoiceEndpoint(pool,mobile,b.registration.token);
  await heartbeatAgentSession(pool,{agentId:id,sessionId:phone.id,voiceEndpoint:phone,voiceReady:true});
  assert.equal((await readVoiceEndpoints(pool,id)).endpointId,a.registration.id);
  const sessions=(await pool.query("SELECT id,capabilities FROM acd_agent_sessions WHERE agent_id=$1 AND capabilities->>'voice'='true'",[id])).rows;
  assert.deepEqual(sessions.map(s=>s.id),[a.registration.id]);
  await assert.rejects(withVoiceControl(pool,mobile,request(b.registration,'1'),()=>true),{status:409});
  await assert.rejects(withVoiceControl(pool,mobile,request(a.registration,'1'),()=>true),{status:403});
  await chooseVoiceEndpoint(pool,mobile,{endpointId:b.registration.id,expectedGeneration:'1'});
  await assert.rejects(withVoiceControl(pool,web,request(a.registration,'1'),()=>true),{status:409});
  assert.equal(await withVoiceControl(pool,mobile,request(b.registration,'2'),async()=>true),true);
});

test('a new companion registration never disables the selected device',async()=>{
  const {id,web,a}=await setup();
  await chooseVoiceEndpoint(pool,web,{endpointId:a.registration.id,expectedGeneration:'0'});
  await registerVoiceEndpoint(pool,web,{kind:'web',deviceId:randomUUID(),label:'Other tab'},provision);
  const live=(await pool.query("SELECT id FROM acd_agent_sessions WHERE agent_id=$1 AND capabilities->>'voice'='true'",[id])).rows;
  assert.deepEqual(live.map(row=>row.id),[a.registration.id]);
});

test('busy and wrap-up cannot be released by another UI, stale status and handoff are rejected',async()=>{
  const {id,web,mobile,a,b}=await setup();
  await chooseVoiceEndpoint(pool,web,{endpointId:a.registration.id,expectedGeneration:'0'});
  const old=await readAgentStatusPresentation(pool,id);
  await tx(db=>setWorkflowState(db,id,'handling',{actor:'test',reason:'answered'}));
  await assert.rejects(setManualAgentStatus(pool,{agentId:id,status:'Available',expectedVersion:old.version}),{status:409});
  const busy=await readAgentStatusPresentation(pool,id);
  await setManualAgentStatus(pool,{agentId:id,status:'Available',expectedVersion:busy.version});
  assert.equal((await readAgentStatusPresentation(pool,id)).status,'Busy');
  await assert.rejects(chooseVoiceEndpoint(pool,mobile,{endpointId:b.registration.id,expectedGeneration:'1'}),{status:409});
  await assert.rejects(revokeAuthVoiceEndpoints(pool,web,web.authSessionId),{status:409});
  await revokeAuthVoiceEndpoints(pool,mobile,mobile.authSessionId);
  assert.equal((await readAgentStatusPresentation(pool,id)).status,'Busy');
  await tx(db=>setWorkflowState(db,id,'wrapup',{actor:'test',reason:'ended'}));
  assert.equal((await readAgentStatusPresentation(pool,id)).status,'Wrapup');
});

test('idle handoff serializes against a command that starts handling',async()=>{
  const {id,web,mobile,a,b}=await setup();
  await chooseVoiceEndpoint(pool,web,{endpointId:a.registration.id,expectedGeneration:'0'});
  let release,started;
  const gate=new Promise(resolve=>{release=resolve;});
  const entered=new Promise(resolve=>{started=resolve;});
  const command=withVoiceControl(pool,web,request(a.registration,'1'),async()=>{
    started();await gate;await tx(db=>setWorkflowState(db,id,'handling',{actor:'test',reason:'outbound'}));
  });
  await entered;
  const handoff=chooseVoiceEndpoint(pool,mobile,{endpointId:b.registration.id,expectedGeneration:'1'});
  release();await command;
  await assert.rejects(handoff,{status:409});
});

test('committed offers notify the companion once and retry transient APNs failures',async()=>{
  const {id,web,mobile,a,deviceId}=await setup();
  await chooseVoiceEndpoint(pool,web,{endpointId:a.registration.id,expectedGeneration:'0'});
  await upsertDevice(id,{deviceId,kind:'ios',voipToken:'a'.repeat(64),alertToken:'b'.repeat(64),bundleIdentifier:'test.bundle',environment:'test',authSessionId:mobile.authSessionId},pool);
  await tx(async db=>{
    const work=await createWorkItem(db,{channel:'voice',direction:'inbound',actor:'test'});
    const offer=await tryOfferAndReserve(db,{workItemId:work.id,agentId:id,channel:'voice',offerDeadlineMs:60000,actor:'test'});
    assert.ok(offer);
  });
  let calls=0;
  await drainMobileAlerts(pool,{send:async()=>{calls++;return {status:503,reason:'Unavailable'};}});
  assert.equal(calls,1);
  await pool.query("UPDATE cc_mobile_alerts SET next_attempt_at=now() WHERE user_id=$1",[id]);
  await drainMobileAlerts(pool,{send:async notification=>{calls++;assert.equal(notification.user_id,id);return {status:200};}});
  await drainMobileAlerts(pool,{send:async()=>{calls++;return {status:200};}});
  assert.equal(calls,2);
});

test('multiple subscribers receive updates; removing one does not evict the other',async()=>{
  const {addSseClient,removeSseClient,broadcastToKey}=await import('../lib/sse.js');
  const key=`test:${randomUUID()}`, first=[], second=[];
  const a={write:async value=>first.push(value)},b={write:async value=>second.push(value)};
  addSseClient(key,a);addSseClient(key,b);
  await broadcastToKey(key,{status:'Busy'},'status_changed');
  assert.equal(first.length,1);assert.equal(second.length,1);
  removeSseClient(key,a);
  await broadcastToKey(key,{status:'Wrapup'},'status_changed');
  assert.equal(first.length,1);assert.equal(second.length,2);
  removeSseClient(key,b);
});


test('first enrollment while busy is rejected before remote provisioning, then succeeds when idle', async () => {
  const id = randomUUID(); await seedAgent(pool, id);
  const user = { id, authSessionId: randomUUID() };
  const body = { kind: 'web', deviceId: randomUUID(), label: 'Computer' };
  let provisions = 0;
  const create = async endpointId => { provisions++; return provision(endpointId); };
  await tx(db => setWorkflowState(db, id, 'handling', { actor: 'test', reason: 'existing_work' }));
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(registerVoiceEndpoint(pool, user, body, create), { status: 409 });
  }
  assert.equal(provisions, 0);
  assert.equal((await readVoiceEndpoints(pool, id)).endpoints.length, 0);
  assert.equal((await readAgentStatusPresentation(pool, id)).status, 'Busy');
  await tx(db => setWorkflowState(db, id, 'idle', { actor: 'test', reason: 'work_finished' }));
  const result = await registerVoiceEndpoint(pool, user, body, create);
  assert.ok(result.registration.id);
  assert.equal(result.endpointId, null);
  assert.equal(provisions, 1);
});


test('messaging reservations and workflow do not lock the selected voice device',async()=>{
  const {id,web,mobile,a,b}=await setup();
  await chooseVoiceEndpoint(pool,web,{endpointId:a.registration.id,expectedGeneration:'0'});
  await tx(async db=>{
    const work=await createWorkItem(db,{channel:'sms',direction:'inbound',actor:'test'});
    await db.query(`INSERT INTO acd_reservations(id,work_item_id,agent_id,channel,state,weight,lease_expires_at)
      VALUES($1,$2,$3,'sms','active',0.2,now()+interval '1 minute')`,[randomUUID(),work.id,id]);
    await setWorkflowState(db,id,'handling',{workItemId:work.id,actor:'test',reason:'sms_active'});
  });
  const before=(await pool.query('SELECT * FROM acd_agent_state WHERE agent_id=$1',[id])).rows[0];
  const selected=await chooseVoiceEndpoint(pool,mobile,{endpointId:b.registration.id,expectedGeneration:'1'});
  assert.equal(selected.endpointId,b.registration.id);
  await chooseVoiceEndpoint(pool,web,{endpointId:a.registration.id,expectedGeneration:'2'});
  const after=(await pool.query('SELECT * FROM acd_agent_state WHERE agent_id=$1',[id])).rows[0];
  assert.equal(after.workflow_state,before.workflow_state);
  assert.equal(after.workflow_work_item_id,before.workflow_work_item_id);
});

test('notification content carries channel, queue, customer and interaction deep link',()=>{
  const payload=mobileAlertPayload({channel:'whatsapp',queue_name:'Sales',customer_name:'Ada Lovelace',customer_address:'+15555550123',work_item_id:'work-1',event_id:12});
  assert.match(payload.aps.alert.title,/WhatsApp.*Sales/);
  assert.match(payload.aps.alert.body,/Ada Lovelace.*\+15555550123/);
  assert.equal(payload.interactionId,'work-1');
  assert.equal(payload.aps.category,'CC_INTERACTION');
  assert.ok(Buffer.byteLength(JSON.stringify(payload))<4096);
});


async function pushPhone(kind = 'ios') {
  const f=await setup(kind);
  const endpoint=await authenticateVoiceEndpoint(pool,f.mobile,f.b.registration.token);
  await upsertDevice(f.id,{deviceId:f.deviceId,kind,voipToken:kind === 'ios' ? 'a'.repeat(64) : null,fcmToken:kind === 'android' ? 'android:fcm-token-original' : null,bundleIdentifier:'test.bundle',environment:'test',authSessionId:f.mobile.authSessionId},pool);
  const beat=overrides=>heartbeatAgentSession(pool,{agentId:f.id,sessionId:endpoint.id,voiceEndpoint:endpoint,...overrides});
  await beat({voiceReady:true,pushReady:true});
  await chooseVoiceEndpoint(pool,f.mobile,{endpointId:endpoint.id,expectedGeneration:'0'});
  const queue=randomUUID();await seedQueue(pool,queue,[f.id]);
  // Only the selected handset is online; the companion browser is gone.
  await pool.query("UPDATE acd_agent_sessions SET state='offline' WHERE id=$1",[f.a.registration.id]);
  return {...f,endpoint,beat,queue};
}

for (const kind of ['ios', 'android']) {
const pushTest = (name, body) => test(`${kind}: ${name}`, body);
pushTest('background socket disconnect preserves authenticated push readiness beyond one hour',async()=>{
  const f=await pushPhone(kind);
  const first=await f.beat({voiceReady:false,pushReady:true});
  assert.ok(first.expiresInSeconds>3600);
  // A delayed SDK disconnect from an older client must not clear the lease.
  await f.beat({voiceReady:false,pushReady:false});
  await pool.query("UPDATE cc_voice_endpoints SET socket_ready_until=now()-interval '2 hours' WHERE id=$1",[f.endpoint.id]);
  await pool.query("UPDATE acd_agent_sessions SET heartbeat_at=now()-interval '2 hours' WHERE id=$1",[f.endpoint.id]);
  await expireAgentSessions(pool);
  const state=await readVoiceEndpoints(pool,f.id);
  assert.equal(state.endpointId,f.endpoint.id);
  assert.equal(state.endpoints.find(e=>e.id===f.endpoint.id).availability,'standby');
  assert.equal((await candidatesForQueue(pool,f.queue)).length,1);
  assert.equal((await readAgentStatusPresentation(pool,f.id)).status,'Available');
  const work=await tx(async db=>{
    const work=await createWorkItem(db,{channel:'voice',direction:'inbound',queueId:f.queue,actor:'test'});
    await applyTransition(db,{workItemId:work.id,to:'queued',eventType:'work_item_queued',actor:'test',patch:{queueId:f.queue,enqueuedAt:new Date().toISOString()}});
    return work;
  });
  assert.equal((await routeOne(pool,work.id)).routed,true,'a queue call is actually offered to the sleeping phone');
});

for(const failure of ['token revoked','token rotated','session expired','session revoked','device moved','device removed','user disabled','endpoint revoked']) {
  pushTest(`push readiness ends when ${failure}`,async()=>{
    const f=await pushPhone(kind);await f.beat({voiceReady:false,pushReady:false});
    const tokenColumn = kind === 'android' ? 'fcm_token' : 'voip_token';
    if(failure==='token revoked')await pool.query(`UPDATE cc_mobile_devices SET ${tokenColumn}=NULL WHERE device_id=$1`,[f.deviceId]);
    if(failure==='token rotated')await pool.query(`UPDATE cc_mobile_devices SET ${tokenColumn}=$2 WHERE device_id=$1`,[f.deviceId,'b'.repeat(64)]);
    if(failure==='session expired')await pool.query(`UPDATE users SET refresh_tokens=jsonb_build_array(jsonb_build_object('sessionId',$2::text,'expiresAt','2000-01-01T00:00:00Z')) WHERE id=$1`,[f.id,f.mobile.authSessionId]);
    if(failure==='session revoked')await pool.query("UPDATE users SET refresh_tokens='[]' WHERE id=$1",[f.id]);
    if(failure==='device removed')await pool.query('DELETE FROM cc_mobile_devices WHERE device_id=$1',[f.deviceId]);
    if(failure==='user disabled')await pool.query('UPDATE users SET active=false WHERE id=$1',[f.id]);
    if(failure==='endpoint revoked')await revokeAuthVoiceEndpoints(pool,f.mobile,f.mobile.authSessionId);
    if(failure==='device moved')await pool.query("UPDATE cc_mobile_devices SET auth_session_id='another-login' WHERE device_id=$1",[f.deviceId]);
    assert.equal((await candidatesForQueue(pool,f.queue)).length,0); // even before the sweep
    assert.equal(Boolean((await readVoiceEndpoints(pool,f.id)).endpoints.find(e=>e.id===f.endpoint.id)?.reachable),false);
    await expireAgentSessions(pool);
    assert.equal((await pool.query('SELECT presence FROM acd_agent_state WHERE agent_id=$1',[f.id])).rows[0].presence,'offline');
  });
}

pushTest('push cannot arm without a recent authenticated SDK registration and does not survive explicit offline',async()=>{
  const f=await pushPhone(kind);
  await f.beat({offline:true});
  const result=await f.beat({voiceReady:false,pushReady:true});
  assert.equal(result.voiceReady,false);
  assert.equal(result.expiresInSeconds,45);
});

pushTest('voice standby does not extend foreground messaging/video readiness',async()=>{
  const f=await pushPhone(kind);await f.beat({voiceReady:false,pushReady:true});
  await pool.query(`UPDATE acd_agent_sessions SET capabilities=capabilities || '{"chat":true,"video":true}',heartbeat_at=now()-interval '2 hours' WHERE id=$1`,[f.endpoint.id]);
  await pool.query("UPDATE cc_voice_endpoints SET video_ready_until=now()-interval '1 hour' WHERE id=$1",[f.endpoint.id]);
  assert.equal((await candidatesForQueue(pool,f.queue,'chat')).length,0);
  assert.equal((await candidatesForQueue(pool,f.queue,'video')).length,0);
  await expireAgentSessions(pool);
  const caps=(await pool.query('SELECT capabilities FROM acd_agent_sessions WHERE id=$1',[f.endpoint.id])).rows[0].capabilities;
  assert.equal(caps.voice,true);assert.equal(caps.video,false);assert.equal(caps.chat,false);
});


pushTest('a push lease never outlives the authenticated login',async()=>{
  const f=await pushPhone(kind);
  const expiresAt=new Date(Date.now()+2*3600_000).toISOString();
  await pool.query(`UPDATE users SET refresh_tokens=jsonb_build_array(jsonb_build_object('sessionId',$2::text,'expiresAt',$3::text)) WHERE id=$1`,[f.id,f.mobile.authSessionId,expiresAt]);
  const result=await f.beat({voiceReady:true,pushReady:true});
  assert.ok(result.expiresInSeconds>7100 && result.expiresInSeconds<=7200);
  const end=(await pool.query('SELECT expires_at FROM cc_voice_endpoints WHERE id=$1',[f.endpoint.id])).rows[0].expires_at;
  assert.ok(new Date(end)<=new Date(expiresAt));
});

}

test('a hidden browser stays routable across a minute gap and still expires or disconnects', async () => {
  const agentId = randomUUID(), queue = randomUUID();
  await seedAgent(pool, agentId, {voiceReady:false});
  await seedQueue(pool, queue, [agentId]);
  const user = {id:agentId, authSessionId:randomUUID()};
  const {registration} = await registerVoiceEndpoint(pool,user,{kind:'web',deviceId:randomUUID()},provision);
  const endpoint = await authenticateVoiceEndpoint(pool,user,registration.token);
  const beat = (offline=false) => heartbeatAgentSession(pool,{agentId, sessionId:endpoint.id, voiceEndpoint:endpoint, voiceReady:true, offline});
  await beat();
  await chooseVoiceEndpoint(pool,user,{endpointId:endpoint.id,expectedGeneration:'0'});
  await setManualAgentStatus(pool,{agentId,status:'Available'});
  const eligible = async () => (await candidatesForQueue(pool,queue,'voice')).length;
  for (const [seconds, expected] of [[61,1],[91,0]]) {
    assert.equal((await beat()).expiresInSeconds,90);
    await pool.query(`UPDATE acd_agent_sessions SET heartbeat_at=heartbeat_at-make_interval(secs=>$2),
      expires_at=expires_at-make_interval(secs=>$2) WHERE id=$1`,[endpoint.id,seconds]);
    await pool.query(`UPDATE cc_voice_endpoints SET expires_at=expires_at-make_interval(secs=>$2),
      socket_ready_until=socket_ready_until-make_interval(secs=>$2) WHERE id=$1`,[endpoint.id,seconds]);
    assert.equal(await eligible(),expected);
    await expireAgentSessions(pool);
    assert.equal(await eligible(),expected);
    assert.equal((await pool.query('SELECT presence FROM acd_agent_state WHERE agent_id=$1',[agentId])).rows[0].presence,expected?'online':'offline');
  }
  await beat();
  assert.equal(await eligible(),1);
  await beat(true);
  assert.equal(await eligible(),0);
});
