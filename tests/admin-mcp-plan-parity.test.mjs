import test from 'node:test';
import assert from 'node:assert/strict';
import {workspaceTool} from '../lib/admin-chat/workspaces.mjs';
import {workspaceScopes} from '../lib/admin-chat/delegated-scopes.mjs';
import {auditCommands} from '../lib/admin-chat/audit-reads.mjs';
import {reconciliationChange,reconciliationReads} from '../lib/admin-chat/handoff-reconciliation.mjs';

const all={restricted:false};
const who={workspace:'admin',can:()=>true};
const args={objectType:'queue',objectId:'sales',from:'2026-10-01T00:00:00Z',to:'2026-10-02T00:00:00Z'};

test('a provider cohort requires explicit supervisor consent and the relevant source grants',()=>{
  const keys=['copilot:use','screen:supervisor.ai-copilot','reports:read','reports:ai','screen:supervisor.ai-reporting','ai_assistants:read','ai_insights:read'];
  for (const omitted of keys) assert.ok(!workspaceScopes(k=>k!==omitted,'supervisor').includes('cc.assistant.analytics.read'));
  const allScopes=new Set(workspaceScopes(k=>keys.includes(k),'supervisor'));
  for(const name of ['list_reporting_assistants','generate_assistant_period_report','summarize_assistant_handoffs']){
    assert.ok(workspaceTool('supervisor',name,allScopes));
    assert.ok(!workspaceTool('agent',name,allScopes));
    assert.ok(!workspaceTool('supervisor',name,new Set(['cc.reports.read'])));
    assert.ok(!workspaceTool('supervisor',name,new Set(['cc.assistant.analytics.read'])));
  }
  assert.ok(!workspaceTool('supervisor','get_assistant_conversation',allScopes));
});

test('object history enforces both audit and target grants and projects only allowed values',async()=>{
  let queries=0;
  const db={async query() {queries++;return {rows:[{source:'verified_mcp_receipt',before:{enabled:true,credentials:'private'},after:{enabled:false,url:'private'}}]};}};
  const tools=scope=>auditCommands(who,async key=>key==='queues:read'?scope:all,db);
  const scope={restricted:true,queueIds:['sales']};
  await assert.rejects(tools(scope).get_object_change_history.run({...args,objectId:'support'}),{status:403});
  assert.equal(queries,0);
  const result=await tools(scope).get_object_change_history.run(args);
  assert.deepEqual(result.items[0].before,{enabled:true});assert.deepEqual(result.items[0].after,{enabled:false});
  assert.ok(!JSON.stringify(result).includes('private'));
  await assert.rejects(auditCommands(who,()=>scope,db).search_system_events.run(args),{status:403});
  assert.equal(queries,1);
});

test('reconciliation cannot publish or read source-wide counts with a single missing permission or scope',async()=>{
  const a={assistantId:'assistant-a',channel:'web_chat'};
  assert.ok(!workspaceTool('admin','get_assistant_handoff_reconciliation',new Set(['cc.config.read','cc.reports.read'])));
  for(const key of reconciliationChange.permissions){
    const granted=k=>k!==key;
    if(key!=='system_settings:update') assert.ok(!reconciliationReads({can:granted},()=>all,{}).get_assistant_handoff_reconciliation);
    const scopes=reconciliationChange.permissions.map(k=>k===key?{restricted:true,queueIds:['sales']}:all);
    assert.throws(()=>reconciliationChange.authorize({},a,scopes,{keys:reconciliationChange.permissions}),{status:403});
  }
  const opts=reconciliationReads(who,k=>k==='interactions_history:read'?{restricted:true}:all,{query(){assert.fail('read denied snapshots')}});
  await assert.rejects(opts.get_assistant_handoff_reconciliation.run(a),{status:403});
  assert.ok(!reconciliationChange.schema.safeParse({...a,enabled:true,days:32}).success);
});
