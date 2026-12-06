import test from 'node:test';
import assert from 'node:assert/strict';
import {workflowAssistantApiKey} from '../lib/ai/workflow-assistant-account.mjs';
const env={TELNYX_API_KEY:'primary',TELNYX_DEMO_PORTAL_API_KEY:'secondary'};
const db={query:async()=>({rowCount:1})};
test('only an explicit workflow binding may select the secondary account',async()=>{
 const result=await workflowAssistantApiKey('assistant-example',{env,db:{query:async()=>({rowCount:0})},request:async()=>{throw Error('Unexpected provider lookup');}});
 assert.equal(result,'primary');
});
test('an exact primary 404 and secondary success select the linked portal assistant',async()=>{
 const credentials=[];const result=await workflowAssistantApiKey('assistant-example',{env,db,request:async(_url,options)=>{credentials.push(options.headers.Authorization);return new Response('',{status:credentials.length===1?404:200});}});
 assert.equal(result,'secondary');assert.deepEqual(credentials,['Bearer primary','Bearer secondary']);
});
for(const status of [200,401,403,429,500])test(`primary HTTP ${status} does not spill into another account`,async()=>{
 let count=0;assert.equal(await workflowAssistantApiKey('assistant-example',{env,db,request:async()=>{count++;return new Response('',{status});}}),'primary');assert.equal(count,1);
});
test('a missing secondary assistant keeps the original account error',async()=>assert.equal(await workflowAssistantApiKey('assistant-example',{env,db,request:async()=>new Response('',{status:404})}),'primary'));

test('an inactive workflow retains administrative access to its linked assistant',async()=>{
 let requests=0;
 const result=await workflowAssistantApiKey('assistant-inactive',{env,
  db:{query:async(sql,params)=>{assert.deepEqual(params,['assistant-inactive']);return /is_active\s*=\s*true/.test(sql)?{rowCount:0,rows:[]}:{rowCount:1,rows:[{is_active:false}]};}},
  request:async()=>new Response('',{status:++requests===1?404:200})});
 assert.equal(result,'secondary');assert.equal(requests,2);
});
