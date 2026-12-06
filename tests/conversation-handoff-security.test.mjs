import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {loadRoute} from './helpers/route-harness.mjs';
import {canReadConversationCall} from '../lib/ai/conversation-call-access.mjs';
import {readHandoffBody} from '../lib/ai/handoff-body.mjs';
import {verifyHandoffSignature} from '../lib/ai/handoff-auth.mjs';
import {fetchConversationByCallControlId} from '../lib/ai/conversation-lookup.mjs';
const sign=(body,key,now)=>{const time=String(Math.floor(now/1000));return new Headers({'x-ai-handoff-timestamp':time,'x-ai-handoff-signature':'v1='+createHmac('sha256',key).update(`telnyx-agent-assist/pre-transfer:v1\n${time}\n${body}`).digest('hex')});};
test('brief signatures bind account, bytes, purpose and a short time window',()=>{
 const now=Date.now(),body='{"summary":"controlled"}',headers=sign(body,'account',now);
 assert(verifyHandoffSignature(body,headers,'account',now));
 for(const args of [[body+' ',headers,'account',now],[body,headers,'wrong-account',now],[body,headers,'account',now+300001],[body,headers,'account',now-301000]])assert.equal(verifyHandoffSignature(...args),false);
 assert.equal(verifyHandoffSignature(body,new Headers(),'account',now),false);
});
test('signed briefs do not depend on matching legacy webhook secrets',async()=>{
 let writes=0;
 const route=await loadRoute('app/api/agent-assist/pre-transfer/route.js',{
  env:{TELNYX_DEMO_PORTAL_API_KEY:'account'},
  '@/lib/ai/handoff-auth.mjs':{verifyHandoffSignature},
  '@/lib/ai/handoff-body.mjs':{readHandoffBody},
  '@/app/api/_utils/ai-auth':{requireAiApiKey:()=>({ok:false,status:401,error:'Different legacy key'})},
  '@/lib/postgres.mjs':{getPostgresPool:()=>({})},
  '@/lib/acd/pre-transfer-context.mjs':{receivePreTransferContext:async(_db,input)=>{writes++;assert.equal(input.summary,'controlled');return{accepted:true};}},
 });
 const body='{"summary":"controlled"}',headers=sign(body,'account',Date.now());
 const result=await route.POST(new Request('http://localhost/pre-transfer',{method:'POST',headers,body}));
 assert.equal(result.status,200);assert.equal((await result.json()).accepted,true);assert.equal(writes,1);
 const bad=await route.POST(new Request('http://localhost/pre-transfer',{method:'POST',headers,body:body+' '}));assert.equal(bad.status,401);assert.equal(writes,1);
});
for(const [name,foreign] of [['matching conversation',false],['unrelated provider response',true]])test('call history: '+name,async()=>{
 const call='v3:expected-call',conversation={id:'correct',metadata:{call_control_id:foreign?'v3:other-call':call}};
 const route=await loadRoute('app/api/ai/conversations/route.js',{
  env:{TELNYX_API_KEY:'primary',TELNYX_DEMO_PORTAL_API_KEY:'secondary'},
  '@/lib/authz/guard':{withPermission:(_p,handler)=>handler},
  '@/lib/ai/conversation-call-access.mjs':{canReadConversationCall:async id=>{assert.equal(id,call);return true;}},
  '@/lib/ai/workflow-assistant-account.mjs':{workflowAssistantApiKey:()=>assert.fail('Explicit account must be retained')},
  '@/lib/telnyx':{buildTelnyxV2Url:p=>'https://api.telnyx.com/v2'+p},
  fetch:async(url,options)=>{assert.equal(options.headers.Authorization,'Bearer secondary');const query=new URL(url).searchParams;assert.equal(query.get('metadata->call_control_id'),'eq.'+call);assert.equal(query.get('page[size]'),'1');assert(!query.has('useDemoApiKey'));return Response.json({data:[conversation]});},
 });
 const result=await route.GET(new Request('http://localhost/api/ai/conversations?'+new URLSearchParams({'metadata->call_control_id':'eq.'+call,useDemoApiKey:'true',limit:'1'})));
 assert.equal(result.status,foreign?502:200);if(!foreign)assert.equal(result.body.items[0].id,'correct');else assert(!JSON.stringify(result.body).includes('other-call'));
});
test('modal rejects a foreign conversation even from a successful list response',async()=>{
 const result=await fetchConversationByCallControlId('v3:expected',true,async()=>Response.json({ok:true,items:[{id:'foreign',metadata:{call_control_id:'v3:wrong'}}]}));
 assert.equal(result.conversation,null);assert.equal(result.ok,false);
});

test('secondary account cannot be enumerated or queried outside the caller scope',async()=>{
 let lookups=0;
 const route=await loadRoute('app/api/ai/conversations/route.js',{
  '@/lib/authz/guard':{withPermission:(_p,handler)=>handler},
  '@/lib/ai/conversation-call-access.mjs':{canReadConversationCall:async()=>{lookups++;return false;}},
  '@/lib/ai/workflow-assistant-account.mjs':{workflowAssistantApiKey:()=>assert.fail('Unauthorized provider account selection')},
  fetch:()=>assert.fail('Unauthorized Telnyx request'),
 });
 const missing=await route.GET(new Request('http://localhost/api/ai/conversations?useDemoApiKey=true'));
 assert.equal(missing.status,400);assert.equal(lookups,0);
 const denied=await route.GET(new Request('http://localhost/api/ai/conversations?useDemoApiKey=true&metadata-%3Ecall_control_id=eq.v3:unknown'));
 assert.equal(denied.status,404);assert.equal(lookups,1);
});
test('secondary call access requires one exact local work item inside the permission scope',async()=>{
 const row={id:'work',queue_id:'queue',channel:'voice'},scope={queueIds:['queue']};
 for(const [rows,allowed,expected] of [[[],true,false],[[row,row],true,false],[[row],false,false],[[row],true,true]]){
  let inspected=false;
  const result=await canReadConversationCall('v3:exact',scope,{db:{query:async(sql,args)=>{assert(sql.includes("attributes->>'ai_call_control_id'=$1"));assert.deepEqual(args,['v3:exact']);return{rows};}},inScope:async(_db,actualScope,id,details)=>{inspected=true;assert.equal(actualScope,scope);assert.equal(id,row.id);assert.deepEqual(details,{queueId:'queue',channel:'voice'});return allowed;}});
  assert.equal(result,expected);assert.equal(inspected,rows.length===1);
 }
 assert.equal(await canReadConversationCall('v3:exact',undefined,{db:{query:()=>assert.fail('Missing scope')}}),false);
});

test('handoff body rejects declared oversize before acquiring a stream reader',async()=>{
 await assert.rejects(readHandoffBody({headers:new Headers({'content-length':'1000000000'}),body:{getReader:()=>assert.fail('Oversize body read')}}),{status:413});
});
test('handoff body cancels chunked overflow even with a false Content-Length',async()=>{
 for(const headers of [new Headers(),new Headers({'content-length':'1'})]){
  let cancelled=false;
  const body=new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(12000));},cancel(){cancelled=true;}},{highWaterMark:0});
  await assert.rejects(readHandoffBody({headers,body}),{status:413});assert(cancelled);assert.equal(body.locked,false);
 }
 const text='{"summary":"Alex — Barcelona"}';
 assert.equal(await readHandoffBody(new Request('http://localhost',{method:'POST',body:text})),text);
});
test('anonymous legacy requests are rejected before reading the body',async()=>{
 const route=await loadRoute('app/api/agent-assist/pre-transfer/route.js',{
  '@/lib/ai/handoff-body.mjs':{readHandoffBody:()=>assert.fail('Anonymous body read')},
  '@/app/api/_utils/ai-auth':{requireAiApiKey:()=>({ok:false,status:401,error:'Unauthorized'})},
 });
 assert.equal((await route.POST(new Request('http://localhost',{method:'POST',body:'ignored'}))).status,401);
});
