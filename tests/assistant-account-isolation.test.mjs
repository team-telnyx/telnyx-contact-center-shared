import test from 'node:test';
import assert from 'node:assert/strict';
import {loadRoute} from './helpers/route-harness.mjs';
import {insightsApiKey,withInsightsApiKey} from '../lib/ai/insights-account-context.mjs';
import {handoffMessageText,readHandoffTranscript} from '../lib/ai/decision-node.mjs';
import {workflowAssistantApiKey} from '../lib/ai/workflow-assistant-account.mjs';

test('structured conversation parts retain user and assistant text for routing',async()=>{
 const messages=[{role:'user',content:[{type:'input_text',text:'My flight '},{type:'text',text:'is cancelled.'},{type:'image_url',image_url:'ignore'}]},{role:'assistant',content:[{type:'output_text',text:'I can help.'}]},{role:'user',text:'Please transfer me.'},{role:'system',content:'not conversation'},{role:'user',content:{invalid:true}}];
 const db={query:async()=>({rows:[{ai_assistant_id:'assistant-test'}],rowCount:0})};
 const request=async url=>Response.json({data:url.includes('/messages')?messages:[{id:'conversation-test',metadata:{assistant_id:'assistant-test',call_control_id:'call-test'}}]});
 const result=await readHandoffTranscript(db,{aiCallControlId:'call-test',workflowId:'workflow-test'},request);
 assert.equal(result.transcript,'user: My flight is cancelled.\nassistant: I can help.\nuser: Please transfer me.');
 assert.equal(handoffMessageText({content:[null,{type:'text',text:42}]}),'');
 assert.equal(handoffMessageText({text:'',content:'fallback'}),'fallback');
});

test('concurrent Insight operations keep each account and restore the default',async()=>{
 const initial=insightsApiKey();
 await Promise.all(['primary-test','secondary-test'].map(key=>withInsightsApiKey(key,async()=>{
  await new Promise(resolve=>setTimeout(resolve,10));assert.equal(insightsApiKey(),key);
  await withInsightsApiKey('nested',async()=>assert.equal(insightsApiKey(),'nested'));
  assert.equal(insightsApiKey(),key);
 })));
 assert.equal(insightsApiKey(),initial);
});

for (const method of ['PUT','POST','DELETE']) test(`${method} uses the linked assistant account throughout the operation`,async()=>{
 const calls=[];let selected=0,checked=0,vision=0;
 const route=await loadRoute('app/api/ai/assistants/[id]/route.js',{
  env:{TELNYX_API_KEY:'wrong-primary'},
  '@/lib/authz/guard':{withPermission:(_p,handler)=>handler},
  '@/lib/ai/workflow-assistant-account.mjs':{workflowAssistantApiKey:async id=>{assert.equal(id,'assistant-linked');selected++;return 'secondary-test';}},
  '@/lib/telnyx':{buildTelnyxV2Url:path=>'https://api.telnyx.com/v2'+path},
  '@/lib/ai/assistant-payload.mjs':{normalizeAssistantPayload:x=>x,assistantUpdateWirePayload:x=>x},
  '@/lib/ai/shared-tool-sync.mjs':{fetchAssistant:async key=>{assert.equal(key,'secondary-test');return {name:'old'};}},
  '@/lib/ai/assistant-verification.mjs':{verifyAssistantWrite:async key=>{assert.equal(key,'secondary-test');checked++;return {assistant:{name:'updated'},verification:{ok:true}};}},
  '@/lib/ai/vision-validation.mjs':{validateAssistantVisionTools:async(_a,{request})=>{await request('/ai/tools/vision-test');}},
  '@/lib/widgets/ai-provider.js':{widgetAiRequest:async(_p,options)=>{assert.equal(options.apiKey,'secondary-test');vision++;}},
  fetch:async(url,options)=>{calls.push({url,options});assert.equal(options.headers.Authorization,'Bearer secondary-test');return Response.json({data:{name:'updated'}});},
 });
 const result=await route[method](new Request('http://localhost/api/ai/assistants/assistant-linked',{method,body:JSON.stringify({name:'updated'})}),{params:Promise.resolve({id:'assistant-linked'})});
 assert.equal(result.status,200,JSON.stringify(result));assert.equal(selected,1);assert.equal(calls.length,1);assert.equal(calls[0].options.method,method==='DELETE'?'DELETE':'POST');assert.equal(checked,method==='DELETE'?0:1);assert.equal(vision,checked);
});

for(const step of ['instructions','insights','group'])test(`workflow ${step} uses the linked account`,async()=>{
 const workflow={id:'wf',name:'Test',ai_assistant_id:'assistant-linked',insight_group_id:'group-test'};
 const db={query:async sql=>({rows:sql.includes('aa_workflows')?[workflow]:sql.includes('aa_workflow_stages')?[{id:'stage'}]:sql.includes('aa_workflow_items')?[{stage_id:'stage',type:'slot',slot_name:'name'}]:[]})};
 const route=await loadRoute('app/api/admin/workflows/[id]/update-assistant/route.js',{
  env:{TELNYX_API_KEY:'wrong-primary',TELNYX_WEBHOOK_BASE_URL:'http://localhost'},
  '@/lib/authz/guard':{withPermission:(_p,handler)=>handler},
  'next-auth':{getServerSession:async()=>({user:{id:'owner'}})},
  '@/lib/postgres.mjs':{getPostgresPool:()=>db},
  '@/lib/ai/workflow-assistant-account.mjs':{workflowAssistantApiKey:async()=> 'secondary-test'},
  '@/lib/ai/insights-account-context.mjs':{withInsightsApiKey},
  '@/lib/agent-assist/workflow-instructions':{generateWorkflowInstructions:()=> 'Test instructions'},
  '@/lib/agent-assist/logging.mjs':{agentAssistRuntimePayload:x=>x,workflowLogger:{info(){},warn(){},error(){}}},
  '@/lib/telnyx':{buildTelnyxV2Url:path=>'https://api.telnyx.com/v2'+path},
  '@/lib/telnyx-insights':{syncWorkflowInsights:async()=>{assert.equal(insightsApiKey(),'secondary-test');return {groupId:'group-test'};}},
  fetch:async(_url,options)=>{assert.equal(options.headers.Authorization,'Bearer secondary-test');return Response.json({data:{id:'assistant-linked'}});},
 });
 const result=await route.POST(new Request('http://localhost/update?step='+step,{method:'POST'}),{params:Promise.resolve({id:'wf'})});
 assert.equal(result.status,200,JSON.stringify(result));
});

test('deletion can resolve the bound Insight account after the assistant is removed',async()=>{
 const seen=[];const result=await workflowAssistantApiKey('deleted-assistant',{env:{TELNYX_API_KEY:'primary',TELNYX_DEMO_PORTAL_API_KEY:'secondary'},allowInsightFallback:true,db:{query:async()=>({rowCount:1,rows:[{insight_group_id:'bound-group'}]})},request:async(url,options)=>{seen.push([url,options.headers.Authorization]);return new Response('',{status:url.includes('insight-groups')&&options.headers.Authorization==='Bearer secondary'?200:404});}});
 assert.equal(result,'secondary');assert.equal(seen.length,4);assert(seen[3][0].endsWith('/bound-group'));
});

test('a pending brief followed by Insights broadcasts the enriched summary and all slot details',async()=>{
 const brief={slots:{booking_reference:{value:'SKY001',confidence:1}},summary:'Preparing handoff',sentiment:null};
 const insight={slots:{traveller_request:{value:'Rebook today',confidence:1}},summary:'Cancelled flight; needs rebooking today',sentiment:'Concerned'};
 const events=[{id:'brief',raw_payload:{source:'pre_transfer'},processed_slots:brief},{id:'insight',raw_payload:{source:'webhook'},processed_slots:insight}];
 const processed=[];let slots={};const published=[];
 const db={query:async(sql,values)=>{
  if(sql.includes('SELECT e.*'))return {rows:events.length?[events[0]]:[]};
  if(sql.includes("SET status = 'processed'")){processed.push(values[0]);events.shift();return {rows:[]};}
  if(sql.includes("status='pending_session'"))return {rowCount:events.length,rows:events};
  if(sql.includes('SELECT s.workflow_id'))return {rows:[{workflow_id:'wf',llm_confidence_threshold:.95}]};
  if(sql.includes('WITH previous AS MATERIALIZED')){const previous_slots=slots;slots={...JSON.parse(values[0]),...slots};return {rows:[{previous_slots,slots_filled:slots}]};}
  if(sql.includes('FROM users'))return {rows:[{id:'agent-id',username:'agent@example.test'}]};
  if(sql.includes('SELECT s.slots_filled'))return {rows:[{slots_filled:slots,llm_confidence_threshold:.95}]};
  return {rows:[]};
 }};
 const processor=await loadRoute('lib/agent-assist/ai-handoff-processor.js',{
  '../acd/pre-transfer-context.mjs':{ensurePreTransferEvent:async()=>{}},
  './handoff-insights-fallback.mjs':{ensureTransferredInsightsEvent:async()=>false},
  '@/lib/postgres.mjs':{getPostgresPool:()=>db},
  '@/lib/sse':{broadcastToKey:async(key,payload)=>published.push({key,payload})},
  './logging.mjs':{agentAssistRuntimePayload:x=>x,handoffLogger:{info(){},warn(){},error(){}}},
 });
 const data=await processor.applyPendingAiHandoff('interaction','session');
 assert.deepEqual(processed,['brief','insight']);assert.equal(data.summary,insight.summary);assert.equal(data.sentiment,insight.sentiment);
 await processor.broadcastAiHandoffToAgent({id:'interaction',agent_username:'agent@example.test'},'session',data);
 assert.equal(published.length,2);
 for(const event of published){assert.equal(event.payload.data.summary,insight.summary);assert.equal(event.payload.data.sentiment,'Concerned');assert.deepEqual(Object.keys(event.payload.data.slots_details).sort(),['booking_reference','traveller_request']);assert.equal(event.payload.data.slots_filled.booking_reference,'SKY001');}
});

test('AI Decision sends additional context alongside a pre-transfer brief',async()=>{
 let captured;
 const node=await loadRoute('lib/ai/decision-node.mjs',{
  '../acd/pre-transfer-context.mjs':{readPreTransferContext:async()=>({summary:'Cancelled flight',slots:{booking_reference:{value:'SKY001'}}})},
  './workflow-assistant-account.mjs':{workflowAssistantApiKey:async()=> 'test'},
  './decision-routing.mjs':{evaluateDecisionRouting:async input=>{captured=input.context;return {status:'ok'};}},
 });
 await node.runAiDecisionNode({query:async()=>({rows:[]})},{},{},'Customer selected accessibility support');
 assert(captured.summary.includes('Cancelled flight'));assert(captured.summary.includes('Customer selected accessibility support'));assert(captured.slots.booking_reference);
});

const graphModule=await import('../lib/ai/decision-graph.mjs');
const graphNode=(id,type)=>({id,data:{nodeType:type,config:{resultVariable:'routing',allowed_queue_ids:['q'],fallback_queue_id:'q',...(type==='enqueue'?{routing_decision_variable:'routing'}:{})}}});
const graphNodes=[graphNode('start','incoming_call'),graphNode('decision','ai_decision'),graphNode('enqueue','enqueue'),graphNode('elsewhere','flow_end')];
const edge=(source,target,port=0)=>({source,target,sourceHandle:'output-'+port});
const validGraph=[edge('start','decision'),edge('decision','enqueue'),edge('decision','enqueue',1)];
for(const [name,edges,expected] of [
 ['both outcomes precede enqueue',validGraph,['decision']],
 ['decision is after enqueue',[edge('start','enqueue'),edge('enqueue','decision'),edge('decision','elsewhere'),edge('decision','elsewhere',1)],[]],
 ['decision is unreachable',[edge('start','enqueue'),edge('decision','enqueue'),edge('decision','enqueue',1)],[]],
 ['another entry path bypasses decision',[...validGraph,edge('start','enqueue',1)],[]],
 ['both decision outcomes lead elsewhere',[edge('start','enqueue'),edge('start','decision',1),edge('decision','elsewhere'),edge('decision','elsewhere',1)],[]],
 ['a cycle after decision terminates graph traversal',[...validGraph,edge('enqueue','decision')],['decision']],
])test('decision predecessor: '+name,()=>assert.deepEqual(graphModule.availableDecisionPredecessors('enqueue',graphNodes,edges).map(n=>n.id),expected));

test('flow validation rejects a decision bypass accepted by result-name lookup',async()=>{
 const validator=await loadRoute('lib/voice-flow-validator.js',{
  './ai/decision-graph.mjs':graphModule,
  '@/config/voice-flow-nodes.js':{getNodeById:id=>({id,config:{}})},
  '@/lib/variable-utils.js':{getAllVariableNames:()=>[],validateVariableReferences:()=>({valid:true,errors:[],warnings:[]}),validateVariableName:()=>({valid:true})},
  '@/lib/expression-engine.js':{validateExpression:()=>({valid:true})},
 });
 assert.equal(validator.validateFlow({nodes:graphNodes,edges:validGraph}).valid,true);
 assert.match(validator.validateFlow({nodes:graphNodes,edges:[...validGraph,edge('start','enqueue',1)]}).errors.join('\n'),/every entry path before Enqueue/);
});

test('post-response Insight recovery is bounded and stops after native enrichment',async()=>{
 for(const source of ['pre_transfer','webhook']){
  let reads=0,pauses=0;
  const processor=await loadRoute('lib/agent-assist/ai-handoff-processor.js',{
   '@/lib/postgres.mjs':{getPostgresPool:()=>({query:async()=>({rows:[{ai_handoff_source:source}]})})},
   './handoff-insights-fallback.mjs':{ensureTransferredInsightsEvent:async(_db,_id,{signal})=>{assert(signal instanceof AbortSignal);reads++;return false;}},
   './logging.mjs':{agentAssistRuntimePayload:x=>x,handoffLogger:{info(){},warn(){},error(){}}},
  });
  await processor.enrichPreparedHandoff('interaction','session',{sleep:async ms=>{assert.equal(ms,6000);pauses++;}});
  assert.equal(reads,source==='pre_transfer'?3:0);assert.equal(pauses,source==='pre_transfer'?2:0);
 }
});


for (const [query, assistantId, account] of [
 ['?assistantId=assistant-linked','assistant-linked','secondary'],
 ['?metadata-%3Eassistant_id=eq.assistant-linked','assistant-linked','secondary'],
 ['', '', 'primary'],
 ['?assistantId=assistant-primary','assistant-primary','primary'],
]) test('conversation history resolves its assistant account: '+query, async()=>{
 let selected=0;
 const route=await loadRoute('app/api/ai/conversations/route.js',{
  env:{TELNYX_API_KEY:'primary',TELNYX_DEMO_PORTAL_API_KEY:'secondary'},
  '@/lib/authz/guard':{withPermission:(_p,handler)=>handler},
  '@/lib/ai/workflow-assistant-account.mjs':{workflowAssistantApiKey:async id=>{assert.equal(id,assistantId);selected++;return account;}},
  '@/lib/telnyx':{buildTelnyxV2Url:path=>'https://api.telnyx.com/v2'+path},
  fetch:async(url,options)=>{
   assert.equal(options.headers.Authorization,'Bearer '+account);
   assert.equal(new URL(url).searchParams.get('metadata->assistant_id'),assistantId||null);
   return Response.json({data:[{id:'controlled-conversation'}],meta:{total_results:1}});
  },
 });
 const result=await route.GET(new Request('http://localhost/api/ai/conversations'+query));
 assert.equal(result.status,200);assert.equal(selected,1);assert.equal(result.body.useDemoApiKey,account==='secondary');
 assert.equal(result.body.items[0].id,'controlled-conversation');
 assert(!JSON.stringify(result.body).includes('Bearer'));
});


test('duplicate decision results cannot overwrite the Enqueue selection on a branch',async()=>{
 const branch=graphNode('branch','ai_decision');
 const nodes=[...graphNodes,branch];
 const edges=[...validGraph,edge('decision','branch'),edge('branch','enqueue'),edge('branch','enqueue',1)];
 assert.deepEqual(graphModule.availableDecisionPredecessors('enqueue',nodes,edges),[]);
 const validator=await loadRoute('lib/voice-flow-validator.js',{
  './ai/decision-graph.mjs':graphModule,
  '@/config/voice-flow-nodes.js':{getNodeById:id=>({id,config:{}})},
  '@/lib/variable-utils.js':{getAllVariableNames:()=>[],validateVariableReferences:()=>({valid:true,errors:[],warnings:[]}),validateVariableName:()=>({valid:true})},
  '@/lib/expression-engine.js':{validateExpression:()=>({valid:true})},
 });
 assert.match(validator.validateFlow({nodes,edges}).errors.join(' '),/requires a unique result variable/);
 branch.data.config.resultVariable='branch_routing';
 assert.deepEqual(graphModule.availableDecisionPredecessors('enqueue',nodes,edges).map(n=>n.id),['decision']);
 assert.equal(validator.validateFlow({nodes,edges}).valid,true);
 const defaults=[graphNode('default1','ai_decision'),graphNode('default2','ai_decision')];
 for(const node of defaults)delete node.data.config.resultVariable;
 assert.equal(graphModule.hasUniqueDecisionResult(defaults[0],defaults),false);
});
