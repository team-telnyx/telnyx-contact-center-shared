import test from 'node:test';
import assert from 'node:assert/strict';
import { generateText, stepCountIs, tool } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { z } from 'zod';
import { conversationCommands } from '../lib/admin-chat/conversation-analytics.mjs';
import { conversationEvidence, conversationFallback } from '../lib/admin-chat/conversation-results.mjs';
import { copilotStep, maxToolSteps } from '../lib/admin-chat/tool-steps.mjs';

const assistantId = 'assistant-a';
const available = () => ({ restricted: false });
const command = (read, scope = available) =>
  conversationCommands({ can: () => true }, scope, null, async () => read).analyze_recent_assistant_conversations;
const row = (id, day, channel = 'websocket_call') => ({
  id, created_at: '2026-11-' + day + 'T09:00:00Z',
  metadata: { assistant_id: assistantId, telnyx_conversation_channel: channel },
});
const turn = ms => ({ role: 'assistant', metadata: { end_user_perceived_latency_ms: ms } });
const translate = (str, args) => str.replace(/\{(value\d+)\}/g, (_, key) => args[key]);
translate.locale = 'en-US';

test('recent sample selects the newest distinct conversations before measuring all their turns', async () => {
  const calls = [];
  const cmd = command(async path => {
    const { pathname, searchParams } = new URL(path, 'https://provider.test');
    calls.push(pathname);
    const page = Number(searchParams.get('page[number]'));
    if (pathname === '/ai/conversations') {
      assert.equal(searchParams.get('order'), 'created_at.desc');
      assert(!searchParams.has('created_at'));
      assert(!searchParams.has('metadata->telnyx_conversation_channel'));
      assert.equal(searchParams.get('metadata->assistant_id'), 'eq.' + assistantId);
      assert.equal(searchParams.get('page[size]'), '3');
      assert(page <= 2);
      return { data: page === 1 ? [row('a',28),row('b',27)] : [row('b',27),row('c',26),row('d',25)], meta: { total_pages: 9 } };
    }
    if (pathname.endsWith('/messages')) {
      if (pathname.includes('/a/')) return {
        data: page === 1 ? [turn(0),turn(100),turn(200)] : [turn(100)],
        meta: { total_pages:2, page_number:page },
      };
      return { data: pathname.includes('/b/') ? [turn(1000)] : [turn(null)] };
    }
    return { data: [{ status: 'completed', conversation_insights: [{ result: { topic: 'Support' } }] }] };
  });
  assert.equal(cmd.schema.parse({assistantId}).limit,10);
  for (const limit of [-1,0,101,2.5]) assert(!cmd.schema.safeParse({assistantId,limit}).success);
  const output = await cmd.run(cmd.schema.parse({assistantId,limit:3}));
  assert.deepEqual(output.items.map(c => c.id), ['a','b','c']);
  assert.deepEqual(output.items.map(c => c.latency.meanMs), [100,1000,null]);
  assert.equal(output.conversations,3);
  assert.equal(output.conversationsWithLatency,2);
  assert.equal(output.latency.samples,5);
  assert.equal(output.latency.meanMs,280);
  assert.equal(output.latency.p95Ms,1000);
  assert.deepEqual(output.topics,[{value:'Support',count:3}]);
  assert(!calls.some(path => path.includes('/d/')));
  const part = {type:'tool-analyze_recent_assistant_conversations',state:'output-available',output};
  assert.match(conversationFallback([part],translate), /280 ms/);
  assert.equal(conversationEvidence([part])[0].items[2].latency.meanMs,null);
});

test('recent report enforces channel, order, grants, actual sample size and provider failure', async () => {
  const args = { assistantId, limit:10, channel:'phone_call' };
  const make = data => command(async path => {
    if (path.includes('/messages?') || path.includes('/conversations-insights?')) return { data: [] };
    assert.equal(new URL(path,'https://provider.test').searchParams.get('metadata->telnyx_conversation_channel'), 'eq.phone_call');
    return { data, meta: { total_pages: 1 } };
  });
  const result = await make([row('a',23,'phone_call')]).run(args);
  assert.equal(result.conversations,1);
  assert.equal(result.latency.meanMs,null);
  assert.equal((await make([]).run(args)).items.length,0);
  await assert.rejects(make([row('a',23)]).run(args),/filter mismatch/);
  await assert.rejects(make([row('a',23,'phone_call'),row('b',24,'phone_call')]).run(args),/order/);
  await assert.rejects(command(()=>assert.fail(),()=>({restricted:true})).run(args),{status:403});
  await assert.rejects(command(()=>{throw Error('Provider failed');}).run(args),/Provider failed/);
});

test('old list-only turns report distinct inventory and carry forward only bounded directory evidence', () => {
  const call = (ids,page) => ({ type:'tool-list_assistant_conversations', state:'output-available', output:{
    assistantId, page, nextPage:page+1, items:ids.map(id=>({id, text:'private data'})),
  } });
  const parts=[call(['a','b'],1),{type:'text',text:''},call(['b','c'],2)];
  assert.match(conversationFallback(parts,translate),/3 distinct conversations/);
  const evidence=conversationEvidence(parts);
  assert.deepEqual(evidence.map(x=>[x.page,x.returned,x.includesLatency]),[[1,2,false],[2,2,false]]);
  assert(!JSON.stringify(evidence).includes('private data'));
});

test('the fifth tool step is followed by a text-only answer using its actual result', async () => {
  let calls = 0, executions = 0;
  const model = new MockLanguageModelV3({doGenerate: async options => {
    const step = ++calls;
    const final = step === maxToolSteps + 1;
    if (final) {
      assert.equal(options.tools?.length ?? 0,0);
      assert(JSON.stringify(options.prompt).includes('reading-5'));
    }
    return {
      content: final ? [{type:'text',text:'Visible answer: reading-5'}]
        : [{type:'tool-call',toolCallId:'call-'+step,toolName:'read',input:'{}'}],
      finishReason: {unified: final ? 'stop' : 'tool-calls'},
      usage: {inputTokens:{total:1},outputTokens:{total:1}},warnings:[],
    };
  }});
  const tools = { read: tool({inputSchema:z.object({}),execute:async ()=>'reading-'+ ++executions}) };
  const result = await generateText({ model, prompt:'Read the data', tools,
    stopWhen:stepCountIs(maxToolSteps+1),prepareStep:step=>copilotStep(step,{tools}) });
  assert.equal(executions,5);
  assert.equal(result.text,'Visible answer: reading-5');
});
