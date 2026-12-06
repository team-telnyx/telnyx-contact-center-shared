import test from 'node:test';
import assert from 'node:assert/strict';
import {workflowAssistantApiKey} from '../lib/ai/workflow-assistant-account.mjs';
import {findTransferredAiWorkItemId,loadAiHandoffPrefill} from '../lib/agent-assist/handoff-correlation.mjs';
import {readTransferredInsights} from '../lib/agent-assist/handoff-insights-fallback.mjs';
const env={TELNYX_API_KEY:'primary-test',TELNYX_DEMO_PORTAL_API_KEY:'secondary-test'};
for(const linked of [false,true])test(`secondary account requires explicit workflow binding (${linked})`,async()=>{
 const seen=[];const request=async(_url,options)=>{seen.push(options.headers.Authorization);return new Response('{}',{status:seen.length===1?404:200})};
 const key=await workflowAssistantApiKey('assistant-test',{env,db:{query:async()=>({rowCount:linked?1:0})},request});
 assert.equal(key,linked?'secondary-test':'primary-test');assert.equal(seen.length,linked?2:0);
});
for(const status of [200,401,403,500])test(`primary status ${status} does not switch accounts`,async()=>{
 let calls=0;assert.equal(await workflowAssistantApiKey('assistant-test',{env,db:{query:async()=>({rowCount:1})},request:async()=>{calls++;return new Response('{}',{status})}}),'primary-test');assert.equal(calls,1);
});
test('ambiguous transferred call IDs cannot attach context to an arbitrary work item',async()=>{
 assert.equal(await findTransferredAiWorkItemId({query:async()=>({rows:[{id:'one'},{id:'two'}]})},{aiCallControlId:'ai',workflowId:'wf'}),null);
 assert.equal(await findTransferredAiWorkItemId({query:async()=>({rows:[{id:'one'}]})},{aiCallControlId:'ai',workflowId:'wf'}),'one');
});
test('prefill excludes unknown and low-confidence facts',async()=>{
 const result=await loadAiHandoffPrefill({query:async()=>({rows:[{llm_confidence_threshold:.95,processed_slots:{slots:{booking_reference:{value:'DEMO001',confidence:1},gate:{value:'A1',confidence:.7},market:{value:'',confidence:1}}}}]})},{aiCallControlId:'ai',workflowId:'wf'});
 assert.deepEqual(Object.keys(result.slots),['booking_reference']);
});
const input={aiCallControlId:'ai-origin',assistantId:'assistant-test',groupId:'group',insightIds:['slots','summary','sentiment'],apiKey:'test'};
for(const invalid of ['assistant','call','group','incomplete','none'])test(`API fallback rejects ${invalid} context`,async()=>{
 let n=0;const data={id:'conversation',metadata:{assistant_id:invalid==='assistant'?'other':input.assistantId,call_control_id:invalid==='call'?'other':input.aiCallControlId}};
 const value=await readTransferredInsights(input,async()=>new Response(JSON.stringify({data:++n===1?[data]:[{id:'result',status:invalid==='none'?'pending':'completed',insight_group_id:invalid==='group'?'other':'group',conversation_insights:input.insightIds.slice(0,invalid==='incomplete'?1:3).map(insight_id=>({insight_id,result:'synthetic'}))}]})));
 assert.equal(value,null);
});
test('API fallback preserves Telnyx result provenance without storing unrelated metadata',async()=>{
 let n=0;const value=await readTransferredInsights(input,async()=>new Response(JSON.stringify({data:++n===1?[{id:'conversation',metadata:{assistant_id:input.assistantId,call_control_id:input.aiCallControlId,unrelated_secret:'exclude'}}]:[{id:'result',status:'completed',insight_group_id:'group',conversation_insights:input.insightIds.map(insight_id=>({insight_id,result:'synthetic'}))}]})));
 assert.equal(value.source,'telnyx_api');assert.equal(value.data.payload.results.length,3);assert(!JSON.stringify(value).includes('exclude'));
});
