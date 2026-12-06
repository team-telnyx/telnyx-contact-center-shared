import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultWorkspace,workspaceTool,canOpenCopilot} from '../lib/admin-chat/workspaces.mjs';
import {workspaceCommands} from '../lib/admin-chat/workspace-tools.mjs';
import {helpPrompts,personalPrompts,monitoringPrompts} from '../lib/admin-chat/workspace-prompts.mjs';
import {UNRESTRICTED} from '../lib/authz/scope.mjs';

test('workspace membership and OAuth scopes independently cap discovery and execution',()=>{
  const keys=['copilot:use','screen:agent.ai-copilot','agent:self'];
  const can=p=>keys.includes(p);
  assert(!canOpenCopilot(can,'admin'));assert(!canOpenCopilot(can,'supervisor'));
  assert.equal(defaultWorkspace(can,new Set(['cc.config.read'])),null);
  assert.equal(defaultWorkspace(can,new Set(['cc.config.read','cc.self.read'])),'agent');
  for(const w of ['agent','supervisor'])assert(!workspaceTool(w,'propose_queue_routing',new Set(['cc.config.read','cc.config.propose','cc.provider.manage'])));
  assert(!workspaceTool('agent','live_queue_activity',new Set(['cc.supervisor.read'])));
  assert(!workspaceTool('supervisor','my_schedule',new Set(['cc.help.read'])));
  assert(workspaceTool('supervisor','live_queue_activity',new Set(['cc.supervisor.read'])));
});
test('personal tools accept no agent identifier and bind the SQL to the verified subject',async()=>{
  const period={from:'2026-12-01T00:00:00Z',to:'2026-12-02T00:00:00Z'};
  const db={async query(sql,args){assert.equal(args[0],'agent-1');assert.match(sql,/s.agent_id=\$1|WHERE agent_id=\$1/);return {rows:[]};}};
  const tools=workspaceCommands({user:{id:'agent-1'},can:()=>true},async()=>UNRESTRICTED,db,'agent');
  for(const name of ['my_schedule','my_performance']){
    assert(!tools[name].schema.safeParse({...period,agentId:'other'}).success);
    assert(!tools[name].schema.safeParse({...period,to:period.from}).success);
    await tools[name].run(period);
  }
  assert(!tools.contact_center_help.schema.safeParse({topic:'permissions'}).success);
  assert.match((await tools.contact_center_help.run({topic:'transfers'})).text,/consult/i);
});
test('workspace groups contain at most ten distinct examples', () => {
  for (const group of [helpPrompts, personalPrompts, monitoringPrompts]) {
    assert.ok(group.prompts.length > 0 && group.prompts.length <= 10, group.id);
    assert.equal(new Set(group.prompts).size, group.prompts.length, group.id);
  }
});

test('object selection from a second role never widens the first role’s queue grant', async () => {
  const { toolScope, scopeForObject, channelObjectConditions } = await import('../lib/admin-chat/tool-scope.mjs');
  const roles = [
    { permissions: ['whatsapp_admin:read'], scopes: { queues: { mode: 'list', ids: ['q1'] }, objects: { whatsapp_admin: { mode: 'list', ids: ['n1'] } } } },
    { permissions: ['whatsapp_admin:read'], scopes: { queues: { mode: 'list', ids: ['q2'] }, objects: { whatsapp_admin: { mode: 'list', ids: ['n2'] } } } },
  ];
  const db = { query: async () => ({rows: []}) };
  const scope = await toolScope(UNRESTRICTED, {definitions: roles}, 'whatsapp_admin:read', db, {id:'alice'});
  assert.deepEqual(scopeForObject(scope,'n1').queueIds,['q1']);
  assert.deepEqual(scopeForObject(scope,'n2').queueIds,['q2']);
  assert.throws(()=>scopeForObject(scope,'other'),{status:403});
  const params = [];
  assert.match(channelObjectConditions(scope, 'whatsapp', params)[0],/ OR /);
  assert.deepEqual(params, [['q1'],['n1'],['q2'],['n2']]);
});

test('a custom admin-only account may choose a narrower consent for personal or monitoring tools',()=>{
  const can=key=>['screen:admin.administration-chat','administration_chat:use','monitor:read','agent:self'].includes(key);
  for(const scope of ['cc.self.read','cc.supervisor.read']){
    const scopes=new Set([scope]);
    assert.equal(defaultWorkspace(can,scopes),'admin');
    assert.equal(workspaceTool('admin','propose_queue_routing',scopes),false);
  }
});
