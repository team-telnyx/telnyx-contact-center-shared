import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prepareAcdTestPool } from './helpers/acd-test-db.mjs';
import { ensureWfmSchema } from '../lib/wfm/schema.mjs';
import { agentDay, seedPersonalHistory } from './helpers/copilot-agent-fixture.mjs';
import { workspaceCommands } from '../lib/admin-chat/workspace-tools.mjs';
import { workspaceTool } from '../lib/admin-chat/workspaces.mjs';
import { listPromptGroups } from '../lib/admin-chat/prompt-library.mjs';
import { UNRESTRICTED } from '../lib/authz/scope.mjs';

const alice = randomUUID(), bob = randomUUID();
let db, ids;
const commands = (id, permissions = ['agent:self','workforce:self'], scope = UNRESTRICTED) =>
  workspaceCommands({ user: { id }, can: p => permissions.includes(p) }, async () => scope, db, 'agent');
before(async () => {
  db = await prepareAcdTestPool('cc_test_copilot_agent');
  await ensureWfmSchema(db);
  ids = await seedPersonalHistory(db, alice, bob);
});
after(async () => db?.end());

test('transferred calls expose only my queue and connected duration; the end of the local day is exclusive',async () => {
  const mine = await commands(alice).list_my_calls.run(agentDay);
  assert.deepEqual(mine.items.map(r=>r.interactionId),[ids.shared]);
  assert.deepEqual(mine.items[0].queues,[ids.firstQueue]);
  assert.equal(mine.items[0].connectedSeconds,120);
  assert.equal(mine.items[0].transferredSegments,1);
  const peer = commands(bob).list_my_calls;
  const first = await peer.run({...agentDay,limit:1});
  assert.equal(first.nextOffset,1);
  assert.equal(first.items[0].interactionId,ids.peerCall);
  const second = await peer.run({...agentDay,limit:1,offset:1});
  assert.equal(second.nextOffset,null);
  assert.deepEqual(second.items[0].queues,[ids.nextQueue]);
  assert.equal(second.items[0].connectedSeconds,480);
  assert.deepEqual((await peer.run({...agentDay,transferredOnly:true})).items,[]);
});

test('missed offers use the addressed agent and exact acceptance event, including later cancellation',async () => {
  const mine = commands(alice).list_my_missed_offers;
  const missed = await mine.run(agentDay);
  assert.deepEqual(missed.items.map(r=>r.offerId),[ids.offerIds[3],ids.offerIds[0]]);
  assert.ok(missed.items.every(r=>r.queue===ids.firstQueue));
  assert.deepEqual((await mine.run({...agentDay,outcome:'rejected'})).items.map(r=>r.offerId),[ids.offerIds[1]]);
  assert.deepEqual((await mine.run({...agentDay,outcome:'cancelled'})).items.map(r=>r.offerId),[ids.offerIds[5]]);
  assert.deepEqual((await commands(bob).list_my_missed_offers.run(agentDay)).items.map(r=>r.offerId),[ids.offerIds[2]]);
});

test('statistics count offers independently of answered calls and disclose duration coverage',async () => {
  const {channels} = await commands(alice).my_performance.run(agentDay);
  assert.deepEqual(channels,[{channel:'voice',offers:5,accepted:1,missed:2,rejected:1,cancelled:1,pending:0,unclassified:0,
    answered_interactions:1,average_connected_seconds:120,connected_samples:1,average_wrapup_seconds:60,wrapup_samples:1,
    average_handling_seconds:180,handling_samples:1}]);
  const peer = (await commands(bob).my_performance.run(agentDay)).channels[0];
  assert.equal(peer.answered_interactions,2);
  assert.equal(peer.average_connected_seconds,540);
  assert.equal(peer.average_handling_seconds,null);
  assert.equal(peer.handling_samples,0);
  assert.deepEqual((await commands(randomUUID()).my_performance.run(agentDay)).channels,[]);
  const smsOnly = commands(alice,['agent:self'],{restricted:true,channels:['sms']});
  assert.deepEqual((await smsOnly.my_performance.run(agentDay)).channels,[]);
  assert.deepEqual((await smsOnly.list_my_calls.run(agentDay)).items,[]);
  assert.deepEqual((await smsOnly.list_my_missed_offers.run(agentDay)).items,[]);
});

test('the published calendar excludes peers and drafts, and totals cover the full clipped range before pagination',async () => {
  const period = {...agentDay,from:'2026-10-25T11:00:00+01:00',limit:1};
  const schedule = commands(alice).my_schedule;
  const result = await schedule.run(period);
  assert.equal(result.activities[0].activity,'on_queue');
  assert.equal(result.paidSeconds,7200);
  assert.equal(result.activities[0].shiftStart,'2026-10-25T08:00:00.000Z');
  assert.equal(result.totalActivities,2);
  assert.equal(result.nextOffset,1);
  const next = await schedule.run({...period,offset:1});
  assert.deepEqual(next.activities.map(a=>a.activity),['meal']);
  assert.equal(next.paidSeconds,7200);
  assert.equal(next.nextOffset,null);
  const other = await commands(bob).my_schedule.run(agentDay);
  assert.deepEqual(other.activities.map(a=>a.activity),['training']);
  assert.deepEqual((await commands(randomUUID()).my_schedule.run(agentDay)).activities,[]);
});

test('local dates include the repeated autumn hour and use the actual UTC offset of each event', async () => {
  const agent = randomUUID(), tools = workspaceCommands({ user: { id: agent }, can: () => true }, async () => UNRESTRICTED, db, 'agent', undefined, 'Europe/Warsaw');
  const id = randomUUID();
  await db.query("INSERT INTO acd_work_items(id,channel,direction,state) VALUES($1,'voice','inbound','completed')",[id]);
  for (const [seq, hour] of ['00','01'].entries()) {
    await db.query(`INSERT INTO acd_segments(id,work_item_id,seq,kind,agent_id,started_at,answered_at,ended_at)
      VALUES($1,$2,$3,'agent',$4,$5,$5,$5::timestamptz+interval '1 minute')`,[randomUUID(),id,seq+1,agent,'2026-10-25T'+hour+':30:00Z']);
  }
  const wholeDay = { from:'2026-10-25',to:'2026-10-26' };
  const result = await tools.list_my_calls.run(wholeDay);
  assert.equal(result.from,'2026-10-25T00:00:00.000+02:00');
  assert.equal(result.to,'2026-10-26T00:00:00.000+01:00');
  assert.equal(result.items.length,1);
  assert.equal(result.items[0].firstStartedAt,'2026-10-25T02:30:00.000+02:00');
  assert.equal(result.items[0].lastStartedAt,'2026-10-25T02:30:00.000+01:00');
  const row = (await tools.my_performance.run(wholeDay)).channels[0];
  assert.equal(row.answered_interactions,1);
  assert.equal(row.connected_samples,2);
  assert.equal(row.offers,0);
  assert.ok(!tools.list_my_calls.schema.safeParse({...wholeDay,timezone:'Not/AZone'}).success);
});

test('the account and delegated token independently control personal tools and their distinct prompt groups',async () => {
  const database = {query:async()=>({rows:[]})};
  const tools=commands(alice);
  for(const name of ['list_my_calls','list_my_missed_offers','my_performance','my_schedule','my_schedule_adherence']){
    assert.ok(workspaceTool('agent',name,new Set(['cc.self.read'])));
    assert.ok(!workspaceTool('agent',name,new Set(['cc.help.read','cc.reports.read'])));
    for(const identity of [{agentId:bob},{agentIds:[bob]},{userId:bob},{username:bob}])
      assert.ok(!tools[name].schema.safeParse({...agentDay,...identity}).success);
    assert.ok(!tools[name].schema.safeParse({...agentDay,to:agentDay.from}).success);
  }
  for(const [keys,expected] of [
    [[],['help']], [['workforce:self'],['my-wfm','help']],
    [['agent:self'],['my-calls','personal','help']],
    [['agent:self','workforce:self'],['my-calls','personal','my-wfm','help']],
  ]){
    const available=commands(alice,keys);
    assert.equal(Boolean(available.my_schedule),keys.includes('workforce:self'));
    assert.equal(Boolean(available.list_my_calls),keys.includes('agent:self'));
    const groups=await listPromptGroups(database,{actor:alice,locale:'en-US',target:'agent',view:'chat',can:key=>keys.includes(key)});
    assert.deepEqual(groups.map(g=>g.id),expected);
    assert.ok(groups.every(g=>g.prompts.length>0&&g.prompts.length<=10));
    const prompts=groups.flatMap(g=>g.prompts);
    assert.equal(prompts.length,new Set(prompts).size);
  }
  assert.equal(workspaceTool('agent','list_users',new Set(['cc.config.read'])),false);
  assert.equal(workspaceTool('agent','generate_supervisor_report',new Set(['cc.reports.read'])),false);
});

test('personal comparisons use local calendar days across DST and scope both periods and sources', async () => {
  const args={from:'2026-10-25',to:'2026-10-26',timezone:'Europe/Warsaw',queueId:ids.firstQueue,channel:'voice',groupBy:'day_channel',compareTo:'previous_period'};
  const result=await commands(alice).my_performance.run(args);
  assert.equal(result.metricVersion,2);
  assert.equal(result.previous.from,'2026-10-23T22:00:00.000Z');
  assert.equal(result.channels[0].day,'2026-10-25');
  assert.equal(result.channels[0].offers,5);
  assert.deepEqual(result.previous.channels,[]);
  assert.deepEqual((await commands(alice).my_performance.run({...args,queueId:ids.nextQueue})).channels,[]);
});

test('schedule adherence keeps unmapped, missing and future evidence separate and excludes peers',async()=>{
  await db.query("UPDATE wfm_units SET config=jsonb_build_object('activityStates',jsonb_build_object('on_queue',jsonb_build_array('available'))) WHERE id IN (SELECT unit_id FROM wfm_agent_calendar WHERE agent_id=$1)",[alice]);
  for (const [agent,status] of [[alice,'available'],[bob,'break']]) {
    const id=randomUUID();
    await db.query(`INSERT INTO cc_agent_status_intervals(id,idempotency_key,user_id,status,status_type,next_status,started_at,ended_at,duration_seconds,source)
      VALUES($1,$1,$2,$3,'active','available','2026-10-25T08:00:00Z','2026-10-25T09:00:00Z',3600,'qa')`,[id,agent,status]);
  }
  const own=await commands(alice).my_schedule_adherence.run(agentDay);
  assert.equal(own.observedSeconds,3600);
  assert.equal(own.adherencePercent,100);
  assert.equal(own.unknownSeconds,12600);
  assert.equal((await commands(bob).my_schedule_adherence.run(agentDay)).adherencePercent,null);
  assert.equal(commands(alice,['workforce:self']).my_schedule_adherence,undefined);
  await assert.rejects(commands(alice,['agent:self','workforce:self'],{restricted:true,channels:['voice']}).my_schedule_adherence.run(agentDay),{status:403});
});
