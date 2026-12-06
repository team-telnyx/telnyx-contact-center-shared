import test from 'node:test';
import assert from 'node:assert/strict';
import { investigationCommands } from '../lib/admin-chat/interaction-evidence.mjs';
import { assistantLifecycle } from '../lib/admin-chat/assistant-lifecycle.mjs';
import { numberLifecycle } from '../lib/admin-chat/number-lifecycle.mjs';
import { decideOperation } from '../lib/admin-chat/operations.mjs';
import { workspaceScopes } from '../lib/admin-chat/delegated-scopes.mjs';

const sessionId = '61bd69f4-4f34-4669-98e0-5885354c30bd';
const when = '2026-12-01T10:01:00Z';
const window = {
  channel: 'voice',
  from: '2026-12-01T10:00:00Z',
  to: '2026-12-01T10:05:00Z',
  source: '+12025550122',
  destination: '+12025550123',
};
const all = { restricted: false };
const db = { query: async () => ({ rows: [] }) };
function tools(scope, voice, can = () => true, database = db) {
  return investigationCommands({ can }, async () => scope, database, { voice });
}
const run = (tool, args) => tool.run(tool.schema.parse(args));

test('provider search discards unrelated calls even if upstream ignores filters, and reports a failed source separately', async () => {
  const base = {
    started_at: when,
    cli: window.source,
    cld: window.destination,
    telnyx_session_id: sessionId,
    unrelated_secret: 'omit-me',
  };
  const t = tools(all, async (path) => {
    const params = new URL('https://telnyx.test' + path).searchParams;
    assert.equal(params.get('filter[started_at][lt]'), window.to);
    if (params.get('filter[record_type]') === 'sip-trunking') throw Object.assign(Error(), { status: 429 });
    return {
      data: [
        { ...base, id: 'correct' },
        { ...base, id: 'other-person', cli: '+12025550124' },
        { ...base, id: 'at-end', started_at: window.to },
      ],
    };
  });
  const result = await run(t.search_interaction_evidence, window);
  assert.deepEqual(
    result.sources[1].items.map((r) => r.id),
    ['correct'],
  );
  assert.equal(result.sources[2].status, 'unavailable');
  assert(!JSON.stringify(result).includes('omit-me'));
  assert.throws(() => t.search_interaction_evidence.schema.parse({ ...window, to: window.from }));
});

test('queue-restricted history uses a whole-path check and never queries account-wide telemetry', async () => {
  let sql,
    network = 0;
  const scope = { restricted: true, queueIds: ['queue-a'], channels: ['voice'] };
  const t = tools(
    scope,
    async () => {
      network++;
      return { data: [] };
    },
    () => true,
    {
      async query(text, params) {
        sql = text;
        assert(params.some((v) => Array.isArray(v) && v.includes('queue-a')));
        return { rows: [] };
      },
    },
  );
  const result = await run(t.search_interaction_evidence, window);
  assert.equal(result.providerSearch, 'scope_limited');
  assert.match(sql, /NOT EXISTS\(SELECT 1 FROM acd_segments/);
  await assert.rejects(run(t.trace_interaction, { sessionId }), { status: 403 });
  await assert.rejects(run(t.search_interaction_evidence, { ...window, assistantId: 'assistant-a' }), {
    status: 403,
  });
  assert.equal(network, 0);
});

test('an assistant conversation belongs to its verified assistant; link by IDs even when dates and addresses overlap', async () => {
  const sql = [];
  const data = {
    async query(text, params) {
      sql.push({ text, params });
      return { rows: [] };
    },
  };
  const t = tools(
    all,
    async (url) => {
      if (url.includes('webhook-logs'))
        return { data: [{ created_at: when, status_code: 200, request_headers: 'secret' }] };
      if (url.includes('/messages?'))
        return {
          data: [
            {
              created_at: when,
              role: 'assistant',
              text: 'private transcript',
              metadata: { end_user_perceived_latency_ms: 324 },
            },
          ],
        };
      if (url === '/ai/conversations/conversation-a')
        return {
          data: {
            id: 'conversation-a',
            created_at: when,
            metadata: { assistant_id: 'assistant-a', call_control_id: 'v3:exact' },
          },
        };
      throw Error('Unexpected request');
    },
    () => true,
    data,
  );
  await assert.rejects(
    run(t.trace_interaction, { conversationId: 'conversation-a', assistantId: 'assistant-b' }),
    { status: 404 },
  );
  const result = await run(t.trace_interaction, {
    conversationId: 'conversation-a',
    assistantId: 'assistant-a',
    linkedWorkPage: 2,
  });
  assert.deepEqual(sql[0].params, ['conversation-a', 'v3:exact', null, 25]);
  assert.doesNotMatch(sql[0].text, /customer_address|cc_address/);
  assert.equal(result.sources[1].items[0].end_user_perceived_latency_ms, 324);
  assert.equal(result.timeline.events.length, 2);
  assert(!JSON.stringify(result).includes('private transcript'));
  assert(!JSON.stringify(result).includes('secret'));
});

test('a session traces only matching event IDs, and admin diagnostics require a separate delegated grant', async () => {
  const t = tools(all, async (url) =>
    url.startsWith('/application_events')
      ? {
          data: [
            { application_session_id: sessionId, name: 'call.answered', occurred_at: when },
            { application_session_id: 'another-session', name: 'foreign' },
          ],
        }
      : { data: [] },
  );
  const result = await run(t.trace_interaction, { sessionId });
  assert(!JSON.stringify(result).includes('foreign'));
  assert.equal(result.timeline.events[0].name, 'call.answered');
  assert.deepEqual(
    Object.keys(
      tools(
        all,
        async () => {},
        () => false,
      ),
    ),
    [],
  );
  assert(workspaceScopes(() => true, 'admin').includes('cc.diagnostics.read'));
  for (const workspace of ['agent', 'supervisor'])
    assert(!workspaceScopes(() => true, workspace).includes('cc.diagnostics.read'));
});

test('unknown human decisions fail before touching storage, and a proposal cannot release a locked number', async () => {
  await assert.rejects(decideOperation(null, 'actor', 'id', 'digest', 'reject'), { status: 422 });
  const op = numberLifecycle.propose_release_phone_number;
  await assert.rejects(
    op.snapshot(
      db,
      { numberId: 'n' },
      { voice: async () => ({ data: { id: 'n', deletion_lock_enabled: true } }) },
    ),
    { status: 409 },
  );
  await assert.rejects(
    op.snapshot(
      db,
      { numberId: 'n' },
      {
        voice: async () => {
          throw Object.assign(Error(), { status: 404 });
        },
      },
    ),
    { status: 404 },
  );
});

test('traffic versions must belong to the assistant and consume no more than 100 percent', async () => {
  const op = assistantLifecycle.propose_ai_assistant_traffic;
  assert.throws(() =>
    op.schema.parse({
      assistantId: 'a',
      versions: [
        { version_id: 'x', percentage: 60 },
        { version_id: 'y', percentage: 60 },
      ],
    }),
  );
  const voice = async (url) => {
    if (url.endsWith('canary-deploys')) throw Object.assign(Error(), { status: 404 });
    return {
      data: url.includes('/versions/') ? { id: 'other', version_id: 'v2' } : { id: 'a', version_id: 'main' },
    };
  };
  await assert.rejects(
    op.snapshot(db, { assistantId: 'a', versions: [{ version_id: 'v2', percentage: 10 }] }, { voice }),
    { status: 404 },
  );
});

test('clearing a messaging assignment sends the Telnyx unassign value and preserves scoped profile access', async () => {
  let body;
  const op = numberLifecycle.propose_phone_messaging_profile;
  await op.dispatch(
    null,
    { numberId: 'n', profileId: null },
    {},
    {
      voice: async (_, opts) => {
        body = opts.body;
      },
    },
  );
  assert.deepEqual(body, { messaging_profile_id: '' });
  assert.throws(
    () =>
      op.authorize(
        null,
        { numberId: 'n', profileId: null },
        [all, all, { objectClauses: [{ objectIds: ['other'] }] }],
        { keys: op.permissions, preview: { before: { profileId: 'restricted' } } },
      ),
    { status: 403 },
  );
});

test('large catalogs keep a requested specialist tool reachable in the next model step', async () => {
  const { copilotStep } = await import('../lib/admin-chat/tool-steps.mjs');
  const tools = Object.fromEntries(Array.from({ length: 135 }, (_, i) => ['tool_' + i, {}]));
  tools.select_copilot_tool_group = {};
  const first = copilotStep({ stepNumber: 0, steps: [] }, { tools });
  assert.equal(first.activeTools.length, 96);
  assert(first.activeTools.includes('select_copilot_tool_group'));
  const step = { toolResults: [{ toolName: 'select_copilot_tool_group', output: { names: ['tool_134'] } }] };
  assert(copilotStep({ stepNumber: 1, steps: [step] }, { tools }).activeTools.includes('tool_134'));
});

test('two overlapping calls in PostgreSQL link only the matching AI handoff and identify the answering segment', async () => {
  const { Client } = (await import('pg')).default;
  const { readDotEnvPostgres } = await import('./helpers/acd-test-db.mjs');
  const db = new Client({ ...readDotEnvPostgres(), connectionTimeoutMillis: 3000 });
  await db.connect();
  try {
    await db.query(`CREATE TEMP TABLE acd_work_items(id uuid,channel text,direction text,state text,created_at timestamptz,terminal_at timestamptz,
      queue_id text,customer_address text,cc_address text,terminal_reason text,provider_session_id text,attributes jsonb);
      CREATE TEMP TABLE cc_queues(id text,name text);
      CREATE TEMP TABLE acd_segments(id uuid,work_item_id uuid,seq int,kind text,queue_id text,agent_id text,started_at timestamptz,answered_at timestamptz,ended_at timestamptz,outcome text);
      CREATE TEMP TABLE users(id text,first_name text,last_name text);
      CREATE TEMP TABLE acd_legs(id uuid,work_item_id uuid,provider_call_id text,provider_session_id text,role text,agent_id text,state text,created_at timestamptz,answered_at timestamptz,bridged_at timestamptz,ended_at timestamptz,ended_reason text);
      CREATE TEMP TABLE aa_ai_handoff_events(id uuid,work_item_id uuid,ai_call_control_id text,workflow_session_id uuid,status text,created_at timestamptz,processed_at timestamptz);
      CREATE TEMP TABLE acd_assistant_invites(id uuid,work_item_id uuid,transcript_state jsonb,provider_call_id text,agent_id text,state text,created_at timestamptz,ended_at timestamptz);
      CREATE TEMP TABLE acd_offers(work_item_id uuid,agent_id text,generation int,state text,outcome_reason text,created_at timestamptz,terminal_at timestamptz);
      CREATE TEMP TABLE acd_events(work_item_id uuid,id int,type text,agent_id text,occurred_at timestamptz);
      CREATE TEMP TABLE acd_webhook_events(event_id text,event_type text,status text,attempt_count int,occurred_at timestamptz,received_at timestamptz,processed_at timestamptz,source_flow_id text,payload jsonb)`);
    const first = '28e8909a-f90f-4d08-984e-db0d4134b90d',
      second = 'cb5d6182-f0db-4281-a7e9-e0749f537182';
    for (const [w, call, q] of [
      [first, 'v3:exact', 'support'],
      [second, 'v3:other', 'sales'],
    ]) {
      await db.query(
        "INSERT INTO acd_work_items(id,channel,direction,state,created_at,queue_id,customer_address,cc_address,attributes) VALUES($1,'voice','inbound','completed',$2,$3,$4,$5,$6)",
        [w, when, q, window.source, window.destination, {}],
      );
      await db.query(
        "INSERT INTO aa_ai_handoff_events(work_item_id,ai_call_control_id,status,created_at) VALUES($1,$2,'applied',$3)",
        [w, call, when],
      );
      await db.query(
        "INSERT INTO acd_segments(work_item_id,seq,kind,queue_id,agent_id,started_at,answered_at,outcome) VALUES($1,1,'agent',$2,$3,$4,$4,'answered')",
        [w, q, w === first ? 'agent-1' : 'agent-2', when],
      );
    }
    const voice = async (url) =>
      url === '/ai/conversations/conversation-a'
        ? {
            data: {
              id: 'conversation-a',
              metadata: { assistant_id: 'assistant-a', call_control_id: 'v3:exact' },
            },
          }
        : { data: [] };
    const result = await run(tools(all, voice, () => true, db).trace_interaction, {
      assistantId: 'assistant-a',
      conversationId: 'conversation-a',
    });
    assert.deepEqual(
      result.linkedWork.items.map((w) => w.work_item_id),
      [first],
    );
    assert(
      result.timeline.events.some(
        (e) => e.phase === 'answered_at' && e.queue_id === 'support' && e.agent_id === 'agent-1',
      ),
    );
    assert(!JSON.stringify(result).includes('agent-2'));
    assert.equal(result.linkedWork.details[0].sources.find(s => s.source === 'Agent invitations to an AI assistant').status, 'no_matching_records');
    await db.query(
      "INSERT INTO acd_segments(work_item_id,seq,kind,queue_id) VALUES($1,2,'queue_wait','sales')",
      [first],
    );
    await db.query("ALTER TABLE users ADD COLUMN username text; INSERT INTO users VALUES('agent-1','Jamie','Ng','jn'); INSERT INTO cc_queues VALUES('support','Support')");
    await db.query("INSERT INTO acd_segments(work_item_id,seq,kind,queue_id,started_at,ended_at,outcome) VALUES($1,0,'queue_wait','support',$2::timestamptz-interval '10 seconds',$2,'answered')",[first,when]);
    const {incidentReports}=await import('../lib/admin-chat/incident-reports.mjs');
    const cohortVoice=async path=>path.includes('/messages?')?{data:[{role:'assistant',sent_at:window.from,tool_calls:[{function:{name:'transfer'}}]}]}:
      {data:[{id:'conversation-a',created_at:window.from,metadata:{assistant_id:'assistant-a',telnyx_conversation_channel:'phone_call',call_control_id:'v3:exact'}}]};
    const handoff=incidentReports({can:()=>true},async()=>all,db,{voice:cohortVoice}).analyze_ai_handoffs;
    const full=await run(handoff,{assistantId:'assistant-a',from:window.from,to:window.to});
    assert.equal(full.counts.answered,1);
    const visit=full.handoffs[0].visits[0];
    assert.deepEqual([visit.queue,visit.waitMs,visit.agent],['Support',10000,'Jamie Ng']);
    assert(!JSON.stringify(full).includes('agent-2'));
    const restricted = tools({ restricted: true, queueIds: ['support'] }, voice, () => true, db);
    await assert.rejects(run(restricted.trace_interaction, { workItemId: first }), { status: 404 });
  } finally {
    await db.end();
  }
});
