import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

// Exercise the actual SSE route with a delayed bus subscription, including an
// abort before that subscription is ready. No persistent or cross-user stream.
const compiled=await build({entryPoints:['app/api/user/status-stream/route.js'],bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'route-fixture',setup(b){
 b.onResolve({filter:/^next\/server$|^@\/lib\//},args=>({path:args.path,namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},args=>{
  const p=args.path;let contents;
  if(p==='next/server')contents='export class NextResponse extends Response {}';
  else if(p.endsWith('/guard'))contents='export const withPermission=(_p,handler)=>request=>handler(request,null,{user:{id:"selected-user"}});';
  else if(p.endsWith('/sse'))contents='export const addSseClient=(key,writer)=>globalThis.fixture.writers.set(key,writer);export const removeSseClient=key=>globalThis.fixture.writers.delete(key);';
  else if(p.includes('runtime-logging'))contents='export const platformApiLogger={error(){},warn(){}};export const runtimePayload=x=>x;';
  else if(p.endsWith('/event-bus.js'))contents='export const subscribe=(topic,handler)=>{globalThis.fixture.topic=topic;globalThis.fixture.notice=handler;return globalThis.fixture.processSubscription;};';
  else contents='export const subscribeNativePhoneChanges=(user,handler)=>{globalThis.fixture.user=user;globalThis.fixture.handler=handler;return globalThis.fixture.subscription;};';
  return {contents,loader:'js'};
 });
}}]});
const {GET}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const tick=()=>new Promise(r=>setImmediate(r));
for(const earlyAbort of [false,true])test(`native phone SSE is user scoped and cleans up ${earlyAbort?'before':'after'} subscription readiness`,async()=>{
 let ready,processReady,unsubscribed=0,processUnsubscribed=0;
 globalThis.fixture={writers:new Map(),subscription:new Promise(r=>{ready=r;}),processSubscription:new Promise(r=>{processReady=r;})};
 const controller=new AbortController();
 const response=await GET(new Request('http://fixture/api/user/status-stream',{signal:controller.signal}));
 const reader=response.body.getReader();assert.match(new TextDecoder().decode((await reader.read()).value),/event: connected/);
 await tick();assert.equal(fixture.user,'selected-user');
 assert.equal(fixture.topic,'process.selected-user.notice');
 if(earlyAbort)controller.abort();
 ready(()=>{unsubscribed++;});await tick();
 processReady(()=>{processUnsubscribed++;});await tick();
 if(!earlyAbort){
  await fixture.handler({stationId:'test-station'});
  assert.match(new TextDecoder().decode((await reader.read()).value),/event: native_phone_changed\ndata: {"stationId":"test-station"}/);
  await fixture.notice({id:'test-notice'});
  assert.match(new TextDecoder().decode((await reader.read()).value),/event: process_notice\ndata: {"id":"test-notice"}/);
  controller.abort();
 }
 await tick();assert.equal(unsubscribed,1);assert.equal(processUnsubscribed,1);assert.equal(fixture.writers.size,0);
 await fixture.handler({stationId:'late'});assert.equal((await reader.read()).done,true);
 delete globalThis.fixture;
});
