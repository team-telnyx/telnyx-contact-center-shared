import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeUnit, unitInScope, localParts } from '../lib/wfm/domain.mjs';
import { sampleCsv, validateHistory, mergeFacts } from '../lib/wfm/history.mjs';
import { buildForecast, erlangStaff, staffing, accuracy } from '../lib/wfm/forecast.mjs';
import { allocateBids, effectiveWorkPlan, eligible, generateSchedule, normalizeSchedule, scheduleCoverage, scorecards, validateSchedule } from '../lib/wfm/scheduling.mjs';
import { adherence, csvExport, calendarExport } from '../lib/wfm/analytics.mjs';
import { wfmBody } from '../lib/wfm/http.mjs';
import { importForecast } from '../lib/wfm/store.mjs';
import { placeActivity } from '../lib/wfm/activities.mjs';
import { sourcePrecedence } from '../components/workforce/forecast-input.mjs';

const unit=normalizeUnit({name:'Support',timezone:'Europe/Warsaw',config:{groups:[{id:'voice',name:'Voice',queueId:'q',channel:'voice',skills:{support:2}},{id:'chat',name:'Chat',queueId:'q',channel:'chat',skills:{support:2}}],agents:[{id:'a',workPlanId:'day',preferredChannels:['chat']}],workPlans:[{id:'day',name:'Day',days:[0,1,2,3,4],startMinute:540,durationMinutes:480,breaks:[{offset:120,minutes:15,activity:'break',paid:true}]}]}});
const agent={id:'a',active:true,skills:{support:3},languages:['en'],budget:1,queues:[{queueId:'q',enabled:true}],policies:[{queueId:'q',channel:'voice',enabled:true,maxConcurrent:1,weight:1},{queueId:'q',channel:'chat',enabled:true,maxConcurrent:3,weight:0.33}]};
const row={interval_start_utc:'2026-09-01T08:00:00Z',interval_seconds:900,group_id:'voice',offered_count:20,handled_count:18,total_handle_seconds:5400};
test('dated work-plan assignments affect only shifts starting in their interval and preserve the default rotation',()=>{
  const period={from:'2027-01-04T00:00:00.000Z',to:'2027-01-07T00:00:00.000Z'},assignment={workPlanId:'short',from:'2027-01-05T09:00:00.000Z',to:'2027-01-06T09:00:00.000Z'};
  const configured=normalizeUnit({...unit,timezone:'UTC',config:{...unit.config,agents:[{...unit.config.agents[0],rotationPlanIds:['day'],workPlanAssignments:[assignment]}],workPlans:[{id:'day',name:'Day',days:[0,1,2,3,4],startMinute:540,durationMinutes:120,breaks:[]},{id:'short',name:'Short',days:[0,1,2,3,4],startMinute:600,durationMinutes:60,breaks:[]}]}});
  const rule=configured.config.agents[0];assert.equal(effectiveWorkPlan(configured,rule,period.from).id,'day');assert.equal(effectiveWorkPlan(configured,rule,assignment.from).id,'short');assert.equal(effectiveWorkPlan(configured,rule,assignment.to).id,'day');
  const forecast={summary:period,intervals:[]};for(let t=Date.parse(period.from);t<Date.parse(period.to);t+=900000)forecast.intervals.push({groupId:'voice',at:new Date(t).toISOString(),rostered:1});
  const generated=generateSchedule(configured,[agent],forecast,period);
  assert.deepEqual(generated.shifts.map(s=>s.start),['2027-01-04T09:00:00.000Z','2027-01-05T10:00:00.000Z','2027-01-06T09:00:00.000Z']);
  assert.deepEqual(generated.shifts.map(s=>(Date.parse(s.end)-Date.parse(s.start))/60000),[120,60,120]);
  assert.equal(validateSchedule(generated,configured,[agent]).valid,true);
  const tooLong=structuredClone(generated);tooLong.shifts[1].end=tooLong.shifts[1].activities.at(-1).end='2027-01-05T12:00:00.000Z';
  assert.ok(validateSchedule(tooLong,configured,[agent]).errors.some(e=>e.code==='maximum_shift_duration'));
  assert.throws(()=>normalizeUnit({...configured,config:{...configured.config,agents:[{...rule,workPlanAssignments:[assignment,assignment]}]}}),/must not overlap/);
  assert.throws(()=>normalizeUnit({...configured,config:{...configured.config,agents:[{...rule,workPlanAssignments:[{...assignment,workPlanId:'missing'}]}]}}),/unknown work plan/);
});
test('history rejects duplicates, future intervals and mismatched denominators without silently averaging',()=>{
  assert.equal(validateHistory({rows:[row,row]},unit).validation.valid,false);
  assert.equal(validateHistory({rows:[{...row,interval_start_utc:'2099-01-01T00:00:00Z'}]},unit).validation.valid,false);
  assert.equal(validateHistory({rows:[{...row,handled_count:0}]},unit).validation.valid,false);
  assert.equal(validateHistory({rows:[{...row,handled_count:undefined}]},unit).validation.valid,false);
});
test('missing observations stay null and digital elapsed time never becomes active effort',()=>{
  const result=validateHistory({rows:[{...row,group_id:'chat',offered_count:''}]},unit);assert.equal(result.facts[0].offered,null);assert.equal(result.facts[0].effortSeconds,null);assert.ok(result.facts[0].flags.includes('missing_active_effort'));
  assert.equal(staffing(unit.config.groups[1],{offered:10,aht:600,effort:null}).productive,null);
});
test('imports support quoted CSV, ignored columns, mapped queues and units',()=>{
  const result=validateHistory({csv:'time,queue,media,handled,volume,minutes,note\n2026-09-01T08:00:00Z,external,call,2,3,10,"quoted, note"',mapping:{time:'interval_start_utc',queue:'source_queue_key',media:'channel',handled:'handled_count',volume:'offered_count',minutes:'total_handle_seconds',note:'__ignore'},metadata:{queueMap:{external:'q'},channelMap:{call:'voice'},handleUnits:'minutes'}},unit);
  assert.equal(result.validation.valid,true);assert.equal(result.facts[0].handleSeconds,600);
  assert.throws(()=>validateHistory({rows:[row],mapping:{a:'offered_count',b:'offered_count'}},unit),/only once/);
});
test('source overlap requires explicit ownership and does not double count',()=>{
  const facts=validateHistory({rows:[row]},unit).facts;assert.throws(()=>mergeFacts([{id:'a',facts},{id:'b',facts}]),e=>e.status===409);
  const merged=mergeFacts([{id:'a',facts},{id:'b',facts: facts.map(f=>({...f,offered:40}))}],[{groupId:'voice',from:'2026-09-01T00:00:00Z',to:'2026-09-02T00:00:00Z',datasetId:'b'}]);assert.equal(merged.length,1);assert.equal(merged[0].offered,40);
});
test('source precedence rejects a group present only in a different selected dataset',()=>{
  const voice=validateHistory({rows:[row]},unit).facts,chat=validateHistory({rows:[{...row,group_id:'chat'}]},unit).facts;
  const datasets=[{id:'voice-only',facts:voice},{id:'chat-only',facts:chat}],period={from:'2026-09-01T08:00:00Z',to:'2026-09-01T08:15:00Z'};
  assert.throws(()=>mergeFacts(datasets,[{...period,datasetId:'voice-only',groupId:'chat'}]),/group present in the selected dataset/);
  assert.equal(mergeFacts(datasets,[{...period,datasetId:'chat-only',groupId:'chat'}]).length,2);
});
test('UI source precedence preserves groups and dates absent from a partial preferred source',()=>{
  const earlier={...row,interval_start_utc:'2026-09-01T07:45:00Z'},later={...row,interval_start_utc:'2026-09-01T08:15:00Z'};
  const original=validateHistory({rows:[earlier,row,later,{...row,group_id:'chat'}]},unit);
  const preferred=validateHistory({rows:[{...row,offered_count:40}]},unit);
  const dataset={id:'preferred',status:'committed',validation:preferred.validation};
  const rules=sourcePrecedence(dataset);assert.deepEqual(rules,[{datasetId:'preferred',groupId:'voice',from:'2026-09-01T08:00:00.000Z',to:'2026-09-01T08:15:00.000Z'}]);
  const merged=mergeFacts([{id:'original',facts:original.facts},{id:'preferred',facts:preferred.facts}],rules);
  assert.equal(merged.length,4);assert.deepEqual(merged.filter(f=>f.groupId==='voice').map(f=>f.offered),[20,40,20]);assert.equal(merged.find(f=>f.groupId==='chat').offered,20);
  assert.deepEqual(sourcePrecedence(undefined),[]);
});
test('forecast learns only from preceding observations and computes weighted handling ratios',()=>{
  const history=validateHistory({csv:sampleCsv(unit,{weeks:8,end:new Date('2026-09-28T00:00:00Z')})},unit).facts;
  const input={from:'2026-09-28T00:00:00Z',to:'2026-10-05T00:00:00Z'},baseline=buildForecast(unit,history,input);
  const poisoned=buildForecast(unit,[...history,{...history[0],at:input.from,offered:1e9}],input);
  assert.deepEqual(baseline,poisoned);assert.equal(baseline.summary.volumeComplete,true);assert.equal(baseline.summary.capacityComplete,true);
  assert.ok(baseline.summary.metrics.voice.backtest.seasonal_naive.observations>0);
  assert.equal(accuracy([{actual:0,predicted:2}]).wape,null);
});
test('Erlang C covers occupancy and service goals; digital work does not multiply agent time by concurrency',()=>{
  const low=erlangStaff(60,300,{target:80,answerSeconds:20}),high=erlangStaff(60,300,{target:95,answerSeconds:10});assert.ok(low>20);assert.ok(high>=low);
  const a=staffing(unit.config.groups[1],{offered:30,effort:120}),b=staffing({...unit.config.groups[1],maxConcurrent:10},{offered:30,effort:120});assert.deepEqual(a,b);assert.equal(erlangStaff(0,null),0);
});
test('imported and historical forecasts apply the same scoped scenario and calendar corrections before staffing',()=>{
  const from='2026-09-28T00:00:00.000Z',boundary='2026-09-28T00:15:00.000Z',to='2026-09-28T00:30:00.000Z';
  const configured={...unit,config:{...unit.config,calendar:[{from,to:boundary,factor:1.5}]}};
  const facts=[from,boundary].flatMap(at=>unit.config.groups.map(g=>({groupId:g.id,at,offered:30,handled:30,handleSeconds:9000,effortSeconds:3600})));
  const input={from,to,method:'seasonal_naive',adjustments:[{from,to:boundary,groupId:'voice',volume:2,effort:2,reason:'Campaign scenario'}]};
  const imported=importForecast(configured,facts,input);
  const historical=buildForecast(configured,facts.map(f=>({...f,at:new Date(Date.parse(f.at)-7*86400000).toISOString()})),input);
  assert.deepEqual(imported.intervals.map(i=>i.offered),[90,45,30,30]);
  assert.deepEqual(imported.intervals.map(i=>i.aht),[600,300,300,300]);
  assert.deepEqual(imported.intervals.map(i=>i.effort),[240,120,120,120]);
  const capacity=rows=>rows.map(({offered,aht,effort,productive,rostered})=>({offered,aht,effort,productive,rostered}));
  assert.deepEqual(capacity(imported.intervals),capacity(historical.intervals));
  assert.ok(imported.intervals[0].rostered>staffing(unit.config.groups[0],{offered:30,aht:300,effort:120}).rostered);
  assert.equal(imported.summary.offered,195);
  assert.ok(facts.every(f=>f.offered===30&&f.handleSeconds===9000),'source observations remain unchanged');
});
test('external forecast corrections reject invalid multipliers and preserve missing volume',()=>{
  const from='2026-09-28T00:00:00.000Z',to='2026-09-28T00:15:00.000Z';
  const facts=[{groupId:'voice',at:from,offered:null,handled:null,handleSeconds:null,effortSeconds:null}];
  const adjustment={from,to,volume:0,effort:1};
  const result=importForecast(unit,facts,{from,to,adjustments:[adjustment]});
  assert.equal(result.intervals[0].offered,null);assert.equal(result.intervals[0].productive,null);assert.equal(result.summary.volumeComplete,false);
  for(const invalid of [{volume:11},{volume:-1},{effort:0},{from:to}])assert.throws(()=>importForecast(unit,facts,{from,to,adjustments:[{...adjustment,...invalid}]}),e=>e.status===400);
});
test('forecast uncertainty bounds scale with the complete scenario and calendar volume factor',()=>{
  const from='2026-09-28T08:00:00.000Z',to='2026-09-28T08:15:00.000Z';
  const facts=[20,40].map((offered,index)=>({groupId:'voice',at:new Date(Date.parse(from)-(2-index)*7*86400000).toISOString(),offered,handled:offered,handleSeconds:offered*300,effortSeconds:offered*120}));
  const input={from,to,method:'seasonal_naive'},base=buildForecast(unit,facts,input).intervals.find(i=>i.groupId==='voice');
  assert.ok(base.lower>0);assert.ok(base.upper>base.offered);
  const configured={...unit,config:{...unit.config,calendar:[{from,to,factor:1.5}]}};
  const scaled=buildForecast(configured,facts,{...input,adjustments:[{from,to,groupId:'voice',volume:2}]}).intervals;
  const voice=scaled.find(i=>i.groupId==='voice');for(const key of ['offered','lower','upper'])assert.ok(Math.abs(voice[key]-base[key]*3)<0.002,key);
  const zero=buildForecast(configured,facts,{...input,adjustments:[{from,to,volume:0}]}).intervals;
  assert.deepEqual(zero.filter(i=>i.groupId==='voice').map(({offered,lower,upper})=>({offered,lower,upper})),[{offered:0,lower:0,upper:0}]);
  assert.deepEqual(zero.filter(i=>i.groupId==='chat').map(({offered,lower,upper})=>({offered,lower,upper})),[{offered:null,lower:null,upper:null}]);
});
test('routing eligibility requires enabled queue membership, channel capacity and skills',()=>{
  assert.equal(eligible(agent,unit.config.groups[0],'2027-01-04T08:00:00Z'),true);
  assert.equal(eligible({...agent,skills:{support:1}},unit.config.groups[0],'2027-01-04T08:00:00Z'),false);
  assert.equal(eligible({...agent,queues:[]},unit.config.groups[0],'2027-01-04T08:00:00Z'),false);
  assert.equal(eligible({...agent,budget:0.5},unit.config.groups[0],'2027-01-04T08:00:00Z'),false);
});
test('joint schedule allocation never counts one agent in two groups and respects breaks',()=>{
  const from='2027-01-04T00:00:00Z',to='2027-01-05T00:00:00Z',intervals=[];for(let t=Date.parse(from);t<Date.parse(to);t+=900000)for(const g of unit.config.groups)intervals.push({groupId:g.id,at:new Date(t).toISOString(),rostered:2});
  const forecast={summary:{from,to},intervals},result=generateSchedule(unit,[agent],forecast,{});assert.equal(result.shifts.length,1);assert.ok(result.shifts[0].activities.some(a=>a.activity==='break'));
  const cover=scheduleCoverage(result,forecast);for(const at of new Set(intervals.map(i=>i.at)))assert.ok(cover.intervals.filter(i=>i.at===at).reduce((s,i)=>s+i.scheduled,0)<=1);
  assert.equal(validateSchedule(result,unit,[agent]).valid,true);
});
test('schedule generation adds no demand-free shifts and stops after eligible demand is covered',()=>{
  const configured={...unit,config:{...unit.config,agents:[unit.config.agents[0],{...unit.config.agents[0],id:'b'}]}};
  const agents=[agent,{...agent,id:'b'}],from='2027-01-04T00:00:00.000Z',to='2027-01-05T00:00:00.000Z',intervals=[];
  for(let t=Date.parse(from);t<Date.parse(to);t+=900000)for(const group of unit.config.groups)intervals.push({groupId:group.id,at:new Date(t).toISOString(),rostered:0});
  const zero={summary:{from,to},intervals};
  assert.equal(generateSchedule(configured,agents,zero,{}).shifts.length,0);
  const needed={...zero,intervals:intervals.map(i=>({...i,rostered:i.groupId==='voice'?1:0}))};
  const scheduled=generateSchedule(configured,agents,needed,{});assert.equal(scheduled.shifts.length,1);
  assert.ok(scheduled.diagnostics.some(d=>d.agentId==='b'&&d.code==='no_uncovered_demand'));
  const locked={...scheduled.shifts[0],locked:true};
  const fixed=generateSchedule(configured,agents,zero,{lockedShifts:[locked]});assert.equal(fixed.shifts.length,1);assert.equal(fixed.shifts[0].id,locked.id);
});
test('coverage excludes forecast demand and unknown intervals outside the schedule period',()=>{
  const from='2027-01-04T08:00:00.000Z',to='2027-01-04T08:15:00.000Z';
  const document={from,to,shifts:[{activities:[{start:from,end:to,activity:'on_queue',groupId:'voice'}]}]};
  const forecast={intervals:[{at:'2027-01-04T07:45:00.000Z',groupId:'voice',rostered:99},{at:from,groupId:'voice',rostered:1},{at:to,groupId:'voice',rostered:null}]};
  const result=scheduleCoverage(document,forecast);assert.equal(result.intervals.length,1);assert.equal(result.uncoveredMinutes,0);assert.equal(result.unknownIntervals,0);assert.equal(result.intervals[0].gap,0);
});
test('publication validation detects rest, overlapping shifts, time off and weekly limits',()=>{
  const start='2027-01-04T08:00:00Z',end='2027-01-04T16:00:00Z',doc=normalizeSchedule({from:'2027-01-04T00:00:00Z',to:'2027-01-06T00:00:00Z',shifts:[{id:'x',agentId:'a',start,end,activities:[{start,end,activity:'on_queue',groupId:'voice'}]}]},unit);
  const result=validateSchedule(doc,unit,[agent],{otherShifts:[{...doc.shifts[0],id:'other'}],timeOff:[{agentId:'a',from:start,to:end}]});assert.ok(result.errors.some(e=>e.code==='overlap'));assert.ok(result.errors.some(e=>e.code==='approved_time_off'));assert.ok(result.errors.some(e=>e.code==='required_break'));
});
test('manual shifts must start within the effective plan weekdays and flexible start window',()=>{
  const configured=normalizeUnit({...unit,config:{...unit.config,workPlans:[{...unit.config.workPlans[0],startFlexMinutes:30,breaks:[]}]}});
  const check=start=>{const end=new Date(Date.parse(start)+3600000).toISOString();return validateSchedule(normalizeSchedule({from:start,to:end,shifts:[{id:'manual',agentId:'a',start,end,activities:[{start,end,activity:'on_queue',groupId:'voice'}]}]},configured),configured,[agent]);};
  assert.equal(check('2027-01-04T07:30:00Z').valid,true);assert.equal(check('2027-01-04T08:30:00Z').valid,true);
  assert.ok(check('2027-01-04T08:45:00Z').errors.some(e=>e.code==='work_plan_start'));
  assert.ok(check('2027-01-10T08:00:00Z').errors.some(e=>e.code==='work_plan_day'));
});
test('manual schedules preserve every planned break interval rather than just total break minutes',()=>{
  const configured=normalizeUnit({...unit,timezone:'UTC',config:{...unit.config,workPlans:[{...unit.config.workPlans[0],breaks:[{offset:120,minutes:15,activity:'break',paid:true},{offset:360,minutes:15,activity:'break',paid:true}]}]}});
  const start='2027-01-04T09:00:00.000Z',end='2027-01-04T17:00:00.000Z';
  const document=breaks=>normalizeSchedule({from:'2027-01-04T00:00:00Z',to:'2027-01-05T00:00:00Z',shifts:[{id:'breaks',agentId:'a',start,end,activities:Array.from({length:32},(_,i)=>{const offset=i*15;return {start:new Date(Date.parse(start)+offset*60000).toISOString(),end:new Date(Date.parse(start)+(offset+15)*60000).toISOString(),activity:breaks.includes(offset)?'break':'on_queue',groupId:breaks.includes(offset)?null:'voice',paid:true};})}]},configured);
  assert.equal(validateSchedule(document([120,360]),configured,[agent]).valid,true);
  const wrong=validateSchedule(document([0,15]),configured,[agent]);assert.deepEqual(wrong.errors.filter(e=>e.code==='required_break').map(e=>e.offset),[120,360]);
  const missing=validateSchedule(document([120,135]),configured,[agent]);assert.deepEqual(missing.errors.filter(e=>e.code==='required_break').map(e=>e.offset),[360]);
});
test('DST folds are distinct UTC instants with the same local planning slot',()=>{const a=localParts('2026-10-25T00:30:00Z','Europe/Warsaw'),b=localParts('2026-10-25T01:30:00Z','Europe/Warsaw');assert.deepEqual(a,b);});
test('scope does not combine unrelated role axes or admit campaign-only grants',()=>{
  assert.equal(unitInScope(unit,{restricted:true,queueIds:['q'],channels:['voice']}),false);
  assert.equal(unitInScope(unit,{restricted:true,clauses:[{restricted:true,queueIds:['q'],channels:['voice']},{restricted:true,queueIds:['other'],channels:['chat']}]}),false);
  assert.equal(unitInScope(unit,{restricted:true,campaignIds:['campaign']}),false);
  assert.equal(unitInScope(unit,{restricted:true,queueIds:['q'],campaignIds:['campaign']}),true);
  assert.equal(unitInScope(unit,{restricted:true,queueIds:['outside'],campaignIds:['campaign']}),false);
  assert.equal(unitInScope(unit,{restricted:true,queueIds:['q'],campaignIds:['campaign'],channels:['voice']}),false);
});
test('bidding allocation is deterministic, quota bounded and honors option eligibility',()=>{
  const round={data:{options:[{id:'x',quota:1,agentIds:['a']},{id:'y',quota:1}],agentIds:['a','b'],policy:'submission_time'}};
  const result=allocateBids(round,[{agent_id:'b',preferences:['x','y'],updated_at:'2026-09-01'},{agent_id:'a',preferences:['x'],updated_at:'2026-09-01'}],unit);assert.deepEqual(result.allocations.map(a=>[a.agentId,a.optionId]),[['a','x'],['b','y']]);
});
test('bidding accounts for every eligible agent and distinguishes no bid from unavailable preferences',()=>{
  const round={data:{options:[{id:'day',quota:1}],agentIds:['d','b','a','c'],policy:'submission_time'}};
  const bids=['a','b','outside'].map(agent_id=>({agent_id,preferences:['day'],updated_at:'2026-09-01'}));
  const result=allocateBids(round,bids,unit);
  assert.deepEqual(result.allocations.map(a=>a.agentId),['a']);assert.deepEqual(result.unassigned,['b','c','d']);
  assert.deepEqual(result.unassignedDetails,[{agentId:'b',reason:'no_available_preference'},{agentId:'c',reason:'no_bid'},{agentId:'d',reason:'no_bid'}]);
  assert.equal(result.allocations.length+result.unassigned.length,round.data.agentIds.length);
  assert.deepEqual(allocateBids(round,[],unit).unassigned,['a','b','c','d']);
});
test('scorecards exclude insufficient samples and do not award credit for missing evidence',()=>{
  const u={...unit,config:{...unit.config,engagement:{enabled:true,metrics:[{id:'quality',target:90,weight:1,direction:'higher',minimumSamples:5}]}}};assert.equal(scorecards(u,[])[0].score,null);const card=scorecards(u,[{agent_id:'a',metric:'quality',day:'2026-09-01',value:90,sample_size:5}])[0];assert.equal(card.score,100);assert.equal(card.eligible,true);
});
test('adherence keeps missing telemetry unknown and overlapping intervals cannot inflate time',()=>{
  const schedule=[{agent_id:'a',activity:'on_queue',starts_at:'2026-09-01T08:00:00Z',ends_at:'2026-09-01T08:15:00Z'}],actual={user_id:'a',status:'available',started_at:'2026-09-01T08:00:00Z',ended_at:'2026-09-01T08:10:00Z'};
  const result=adherence(schedule,[actual,actual],{on_queue:['available']});assert.equal(result.rows[0].observedSeconds,600);assert.equal(result.rows[0].unknownSeconds,300);assert.equal(result.rows[0].adherence,100);
});
test('exports escape spreadsheet formulas and generate UTC calendar events',()=>{assert.match(csvExport([{name:'=1+1'}]),/'=1\+1/);assert.match(calendarExport([{id:'a',starts_at:'2027-01-04T08:00:00Z',ends_at:'2027-01-04T09:00:00Z',activity:'meeting',revision:1}]),/DTSTART:20270104T080000Z/);});
test('activity identity survives edits and legacy calendar conversion, while a split creates new identities',()=>{
  const start='2027-01-04T08:00:00.000Z',end='2027-01-04T10:00:00.000Z';
  const doc=normalizeSchedule({from:'2027-01-04T00:00:00Z',to:'2027-01-05T00:00:00Z',shifts:[{id:'shift',agentId:'a',start,end,activities:[{start,end,activity:'on_queue',groupId:'voice'}]}]},unit);
  assert.deepEqual(normalizeSchedule(doc,unit),doc);
  const legacy={id:'old-row',schedule_id:'schedule',data:{shiftId:'shift'},starts_at:start,ends_at:end,activity:'on_queue',revision:1};
  const stable={...legacy,id:'new-row',revision:2,data:{...legacy.data,activityId:doc.shifts[0].activities[0].id}};
  const uid=row=>calendarExport([row]).match(/^UID:.+$/m)[0];
  assert.equal(uid(legacy),uid(stable));assert.equal(uid(stable),uid({...stable,starts_at:'2027-01-04T08:15:00.000Z',activity:'training'}));
  const split=normalizeSchedule(placeActivity(doc,{from:'2027-01-04T08:30:00Z',to:'2027-01-04T09:00:00Z',agentIds:['a'],activity:'training'}).document,unit);
  assert.equal(split.shifts[0].activities[0].id,doc.shifts[0].activities[0].id);
  assert.equal(new Set(split.shifts[0].activities.map(a=>a.id)).size,3);
});
test('HTTP body validation rejects nonobjects and oversized streams',async()=>{await assert.rejects(wfmBody(new Request('http://localhost',{method:'POST',body:'[]'})),e=>e.status===400);await assert.rejects(wfmBody(new Request('http://localhost',{method:'POST',headers:{'content-length':String(10*1024*1024)},body:'{}'})),e=>e.status===413);});

test('configuration rejects malformed nested collections and impossible contract limits',()=>{
  for(const config of [{agents:[{id:'a',availability:{}}]},{workPlans:[{id:'p',name:'Plan',breaks:'invalid'}]},{engagement:{metrics:{}}},{activityResources:[{id:'r',name:'Room'},{id:'r',name:'Duplicate'}]},{agents:[{id:'a',regularWeeklyMinutes:3000,maxWeeklyMinutes:2400}]}])assert.throws(()=>normalizeUnit({name:'Invalid',config}),e=>e.status===400);
});
