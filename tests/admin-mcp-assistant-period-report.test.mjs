import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationCommands } from '../lib/admin-chat/conversation-analytics.mjs';
import { assistantPeriodTemplate } from '../lib/admin-chat/report-templates.mjs';
import { promptGroups } from '../lib/admin-chat/catalog.mjs';
import { promptVariables } from '../lib/admin-chat/prompt-variables.mjs';

const args = { assistantId: 'assistant-a', from: '2026-03-01T00:00:00Z', to: '2026-04-01T00:00:00Z' };
const tool = (read, scope = () => ({ restricted: false })) =>
  conversationCommands({ can: () => true }, scope, null, async () => read).generate_assistant_period_report;
const row = (id, created_at = args.from) => ({ id, created_at, metadata: { assistant_id: args.assistantId } });
const page = (data, number, total) => ({ data, meta: { page_number: number, total_pages: total } });
const turn = ms => ({ role: 'assistant', metadata: { end_user_perceived_latency_ms: ms } });
const insight = topics => ({ status: 'completed', conversation_insights: [{ result: { topics } }] });

test('one assistant/date template reports all pages, distinct conversations, global turn percentiles and topic coverage', async () => {
  const group = promptGroups.find(g => g.id === 'telnyx-conversations');
  assert.equal(group.prompts.filter(p => p === assistantPeriodTemplate.prompt).length, 1);
  assert.deepEqual(promptVariables(assistantPeriodTemplate.prompt, group.id).map(v => v.kind), ['assistant','period']);
  const calls = new Map();
  const report = tool(async path => {
    const url = new URL(path, 'https://provider.test');
    const n = Number(url.searchParams.get('page[number]'));
    calls.set(path, (calls.get(path) || 0) + 1);
    if (url.pathname === '/ai/conversations') {
      assert.equal(url.searchParams.get('metadata->assistant_id'), 'eq.assistant-a');
      return page(n === 1 ? [row('a'), row('b')] : [row('b'), row('c'), row('excluded',args.to)], n, 3);
    }
    const a = url.pathname.includes('/a/'), b = url.pathname.includes('/b/');
    if (url.pathname.endsWith('/messages')) {
      if (a) return page(n <= 3 ? Array.from({length:100}, () => turn(10)) : [turn(0),turn(2000)], n, 4);
      if (b) return page([turn(null),turn(-2),{role:'user',text:'private',metadata:{end_user_perceived_latency_ms:500}}], n, 1);
      return page(Array.from({length:5}, () => turn(900)), n, 1);
    }
    if (a) return page([insight(n === 1 ? ['billing','billing'] : ['Billing','returns'])], n, 2);
    return page(b ? [insight(['returns'])] : [], n, 1);
  });
  assert.equal(report.schema.safeParse({...args, page:1}).success,false);
  assert.equal(report.schema.safeParse({...args, to:args.from}).success,false);
  const result = await report.run(args);
  assert.equal(result.conversations,3);
  assert.equal(result.latency.samples,307);
  assert.equal(result.latency.meanMs,30.94);
  assert.equal(result.latency.p95Ms,10);
  assert.equal(result.conversationsWithLatency,2);
  assert.equal(result.conversationsWithTopics,2);
  assert.deepEqual(result.topics,[{value:'returns',count:2},{value:'Billing',count:1}]);
  assert([...calls.values()].every(n=>n===1));
  assert(!JSON.stringify(result).includes('private'));
});

test('missing data remains unknown, errors and revoked scopes cannot produce a partial report', async () => {
  const empty = await tool(() => page([],1,0)).run(args);
  assert.equal(empty.conversations,0);
  assert.equal(empty.latency.meanMs,null);
  assert.equal(empty.latency.p95Ms,null);
  assert.deepEqual(empty.topics,[]);
  const failing = tool(path => {
    if (path.includes('/messages?')) throw Object.assign(Error('later page failed'), {status:500});
    return page([row('a')],1,1);
  });
  await assert.rejects(failing.run(args),/later page failed/);
  const wrongPage = tool(() => page([row('a')],5,6));
  await assert.rejects(wrongPage.run(args),/Unexpected Telnyx page/);
  const repeatedMessages = tool(path => path.includes('/messages?')
    ? { data: Array.from({length:100}, () => turn(10)) }
    : page([row('a')],1,1));
  await assert.rejects(repeatedMessages.run(args),/Repeated Telnyx page/);
  let scopedReads = 0;
  const revoked = tool(() => page([],1,1), permission =>
    ({restricted: permission === 'ai_insights:read' && ++scopedReads > 1}));
  await assert.rejects(revoked.run(args),{status:403});
  let tried = 0;
  const retry = tool(() => {
    if (!tried++) throw Object.assign(Error('Rate limited'),{status:429,retryAfter:'0'});
    return page([],1,1);
  });
  assert.equal((await retry.run(args)).conversations,0);
  await assert.rejects(retry.run(args,{signal:AbortSignal.abort()}),{name:'AbortError'});
});

test('supervisor provider aggregates require complete reporting, insight and assistant population', async () => {
  const keys=['reports:ai','reports:read','screen:supervisor.ai-reporting','ai_assistants:read','ai_insights:read'];
  const authz={workspace:'supervisor',can:key=>keys.includes(key)};
  for(const key of keys){
    const missing=conversationCommands({...authz,can:p=>p!==key},()=>({restricted:false}),null);
    assert.equal(missing.generate_assistant_period_report,undefined);
    const tools=conversationCommands(authz,p=>({restricted:p===key}),null,()=>assert.fail('provider called'));
    await assert.rejects(tools.generate_assistant_period_report.run(args),{status:403});
  }
});
