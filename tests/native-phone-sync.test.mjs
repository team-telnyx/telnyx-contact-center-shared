import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativePhoneSync } from '../lib/telephony/native-phone-sync.mjs';
const state=(s,extra={})=>({ok:true,hasCallSnapshot:true,callStateKnown:true,call:s==='idle'?[]:[{Ref:'42',CallState:s}],...extra});
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {resolve,promise};};
const tick=()=>new Promise(r=>setImmediate(r));
function fixture(request){
 const observations=[],patches=[];
 const sync=createNativePhoneSync({request,publish:p=>patches.push(p),onObservation:o=>observations.push(o),canRefresh:()=>true,stateKnown:true});
 return {sync,observations,patches};
}
test('confirmed command snapshot updates the toolbar without a second status request',async()=>{
 const calls=[];const f=fixture(async(action,params)=>{calls.push({action,params});return state(action==='status'?'active':'held');});
 await f.sync.refresh();await f.sync.act({name:'hold'});
 assert.deepEqual(calls,[{action:'status',params:undefined},{action:'hold',params:{callRef:'42'}}]);
 assert.equal(f.observations.at(-1).call[0].CallState,'held');assert.equal(f.patches.at(-1).busy,false);f.sync.stop();
});
test('legacy and acceptance-only commands cannot manufacture an ended call',async()=>{
 for(const result of [{ok:true,call:null},{ok:true,hasCallSnapshot:false,call:null},{...state('idle'),callStateKnown:false}]){
  let reads=0;const f=fixture(async action=>action==='status'?state(++reads===1?'active':'held'):result);
  await f.sync.refresh();await f.sync.act({name:'hold'});
  assert.equal(reads,2);assert.equal(f.observations.length,2);assert.equal(f.observations.at(-1).call[0].CallState,'held');f.sync.stop();
 }
});
test('an event racing an in-flight read triggers one fresh read and bursts are coalesced',async()=>{
 const gate=deferred();let reads=0;const f=fixture(async()=>++reads===1?gate.promise:state('held'));
 const pending=f.sync.refresh();f.sync.changed();f.sync.changed();f.sync.changed();
 assert.equal(reads,1);gate.resolve(state('active'));await pending;await tick();
 assert.equal(reads,2);assert.equal(f.observations.at(-1).call[0].CallState,'held');f.sync.stop();
});
test('late handset events reconcile after a confirmed command without blocking its completion',async()=>{
 const command=deferred(),followup=deferred();let reads=0;const f=fixture(async action=>action==='status'?(++reads===1?state('active'):followup.promise):command.promise);
 await f.sync.refresh();const acting=f.sync.act({name:'hold'});await tick();
 f.sync.changed();command.resolve(state('held'));await acting;
 assert.equal(f.patches.findLast(p=>Object.hasOwn(p,'busy')).busy,false);
 assert.equal(f.observations.at(-1).call[0].CallState,'held');
 followup.resolve(state('idle'));await tick();assert.equal(f.observations.at(-1).call.length,0);f.sync.stop();
});
test('a station switch discards responses and prevents follow-up requests',async()=>{
 const gate=deferred();let calls=0;const f=fixture(async()=>{calls++;return gate.promise;});
 const pending=f.sync.refresh();f.sync.changed();f.sync.stop();gate.resolve(state('active'));await pending;await tick();
 assert.equal(calls,1);assert.equal(f.observations.length,0);assert.equal(await f.sync.act({name:'hold'}),false);
});
test('mutations wait for an earlier read, use its reference, and never overlap',async()=>{
 const gate=deferred();let calls=0;const f=fixture(async(action,params)=>{calls++;if(action==='status')return gate.promise;assert.equal(params.callRef,'new');return state('held');});
 f.sync.refresh();const acting=f.sync.act({name:'hold'});await tick();assert.equal(calls,1);
 assert.equal(await f.sync.act({name:'hangup'}),false);
 gate.resolve(state('active',{call:[{Ref:'new',CallState:'active'}]}));await acting;assert.equal(calls,2);f.sync.stop();
});
test('a failed mutation is not retried, reconciles actual state and retains its error',async()=>{
 const calls=[];const f=fixture(async action=>{calls.push(action);if(action!=='status')throw Error('device_confirmation_timeout');return state('active');});
 await f.sync.refresh();await assert.rejects(f.sync.act({name:'mute'}),/confirmation_timeout/);
 assert.deepEqual(calls,['status','mute','status']);assert.equal(f.patches.at(-1).error,'device_confirmation_timeout');f.sync.stop();
});

test('unknown and multiple calls cannot be changed even after a push notification',async()=>{
 for(const result of [state('active',{callStateKnown:false}),state('active',{call:[{Ref:'a',CallState:'active'},{Ref:'b',CallState:'active'}]})]){
  let mutations=0;const f=fixture(async action=>{if(action!=='status')mutations++;return result;});
  await f.sync.changed();await assert.rejects(f.sync.act({name:'hold'}),/unavailable/);assert.equal(mutations,0);f.sync.stop();
 }
});

test('device duration counters do not generate a stream of redundant status requests',async()=>{
 const {nativePhoneChangeKey}=await import('../lib/telephony/native-phone-state.mjs');
 const a={ok:true,call:[{Ref:'42',CallState:'active',Muted:false,Duration:1}]};
 assert.equal(nativePhoneChangeKey(a),nativePhoneChangeKey({...a,call:[{...a.call[0],Duration:2}]}));
 for(const change of [{Ref:'43'},{Muted:true},{LocalHeld:true},{CallState:'held'},{RemotePartyNumber:'1002'}])
  assert.notEqual(nativePhoneChangeKey(a),nativePhoneChangeKey({...a,call:[{...a.call[0],...change}]}));
});
