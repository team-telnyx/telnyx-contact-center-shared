import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { conversationCommands } from '../lib/admin-chat/conversation-analytics.mjs';
import { userChanges } from '../lib/admin-chat/user-changes.mjs';
import { queueReportTemplates } from '../lib/admin-chat/report-templates.mjs';

const unrestricted = { restricted: false };
const args = {
  assistantId: 'assistant-a',
  from: '2026-10-01T00:00:00Z',
  to: '2026-10-02T00:00:00Z',
  page: 1,
};
const entry = (id, created_at = args.from) => ({
  id,
  created_at,
  metadata: { assistant_id: args.assistantId, telnyx_conversation_channel: 'phone_call' },
});
const commands = (read, scope = () => unrestricted) =>
  conversationCommands({ can: () => true }, scope, null, async () => read);

test('user proposals publish input schemas and keep access to roles, membership and extensions separate', () => {
  for (const tool of Object.values(userChanges)) {
    assert.equal(tool.localTransaction, true);
    assert.deepEqual(z.toJSONSchema(tool.schema, { io: 'input' }).additionalProperties, false);
  }
  const input = { username: 'new@example.test', firstName: 'First', lastName: 'Last' };
  const create = userChanges.propose_user_creation;
  assert.equal(create.schema.parse(input).sendInvite, false);
  assert.deepEqual(create.extraPermissions(input), []);
  assert.deepEqual(
    create.extraPermissions({ ...input, roles: ['supervisor'], queueIds: ['sales'], extension: '111' }),
    ['users:roles.assign', 'queues:agents.assign', 'extensions:assign'],
  );
  assert.deepEqual(userChanges.propose_user_roles.schema.parse({ userId: 'a', roles: ['Agent', 'agent'] }), {
    userId: 'a',
    roles: ['agent'],
  });
  const update = userChanges.propose_user_settings;
  for (const settings of [
    { roles: ['owner'] },
    { password: 'x' },
    { authStrategy: 'sso' },
    {},
    { inviteToken: 'x' },
  ])
    assert.equal(update.schema.safeParse({ userId: 'a', settings }).success, false);
  assert.deepEqual(update.extraPermissions({ userId: 'a', settings: { queueIds: [] } }), [
    'queues:agents.assign',
  ]);
});

test('queue scope also covers memberships removed by a proposed settings replacement', async () => {
  const tool = userChanges.propose_user_settings;
  const db = { query: async () => ({ rows: [{ id: 'a', roles: ['agent'], queueIds: ['outside'] }] }) };
  const ctx = {
    user: { id: 'actor' },
    keys: ['users:read', 'users:update', 'queues:agents.assign'],
    write: true,
  };
  await assert.rejects(
    tool.authorize(
      db,
      { userId: 'a', settings: { queueIds: [] } },
      [
        unrestricted,
        unrestricted,
        { restricted: true, objectClauses: [{ ...unrestricted, objectIds: ['sales'] }] },
      ],
      ctx,
    ),
    { status: 403 },
  );
});

test('Telnyx analysis computes weighted turn metrics and topic coverage without leaking dialogue by default', async () => {
  const read = async (path) => {
    if (path.startsWith('/ai/conversations?')) {
      const q = new URL(path, 'https://provider.test').searchParams;
      assert.equal(q.get('metadata->assistant_id'), 'eq.assistant-a');
      assert.equal(q.get('created_at'), 'gte.' + args.from);
      return { data: [entry('a'), entry('b'), entry('excluded', args.to)], meta: { total_pages: 2 } };
    }
    const a = path.includes('/a/');
    if (path.includes('messages?')) {
      const values = a ? [0, 30, 60] : [150];
      return {
        data: [
          { role: 'system', text: 'private' },
          { role: 'user', text: 'Question', metadata: { end_user_perceived_latency_ms: 999 } },
          ...values.map((n) => ({ role: 'assistant', metadata: { end_user_perceived_latency_ms: n } })),
        ],
      };
    }
    return {
      data: [
        {
          status: 'completed',
          conversation_insights: a ? [{ result: '{"topics":["billing","billing"]}' }] : [],
        },
        { status: 'pending', conversation_insights: [{ result: { topic: 'unfinished' } }] },
      ],
    };
  };
  const tool = commands(read).analyze_assistant_conversations;
  const result = await tool.run(args);
  assert.equal(result.nextPage, null);
  assert.equal(result.conversations, 2);
  assert.deepEqual(result.latency.end_user_perceived_latency_ms, {
    samples: 4,
    sumMs: 240,
    meanMs: 60,
    p95Ms: 150,
  });
  assert.equal(result.latency.transcription_duration_ms.meanMs, null);
  assert.equal(result.conversationsWithTopics, 1);
  assert.deepEqual(result.topics, [{ value: 'billing', count: 1 }]);
  assert(!JSON.stringify(result).includes('Question'));
  assert.deepEqual((await tool.run({ ...args, includeTopicEvidence: true })).dialogueEvidence, [
    { conversationId: 'b', customerExcerpts: ['Question'] },
  ]);
});

test('reviewing a conversation rejects another assistant before fetching messages and enforces both read grants', async () => {
  assert.deepEqual(conversationCommands({ can: (key) => key === 'ai_assistants:read' }, null, null), {});
  const seen = [];
  const cmds = commands(async (path) => {
    seen.push(path);
    return { data: { ...entry('a'), metadata: { assistant_id: 'other' } } };
  });
  await assert.rejects(cmds.get_assistant_conversation.run({ ...args, conversationId: 'a' }), {
    status: 403,
  });
  assert.deepEqual(seen, ['/ai/conversations/a']);
  const scoped = commands(
    () => assert.fail(),
    (key) => (key === 'ai_insights:read' ? { restricted: true } : unrestricted),
  );
  await assert.rejects(scoped.list_assistant_conversations.run(args), { status: 403 });
  const visible = commands(
    () => ({ data: [] }),
    (key) =>
      key === 'ai_insights:read'
        ? unrestricted
        : { ...unrestricted, objectClauses: [{ ...unrestricted, objectIds: ['assistant-a'] }] },
  );
  assert.deepEqual((await visible.list_assistant_conversations.run(args)).items, []);
  await assert.rejects(visible.list_assistant_conversations.run({ ...args, assistantId: 'other' }), {
    status: 403,
  });
  assert.deepEqual(queueReportTemplates.find((t) => t.id === 'voice-queue-arrivals').channels, ['voice']);
});

test('plain text uses its named Insight definition and shares lookups across conversations', async () => {
  let definitionReads = 0;
  const tools = commands(async (path) => {
    if (path.includes('conversations?')) return { data: [entry('a'), entry('b')] };
    if (path.includes('/messages?')) return { data: [] };
    if (path.endsWith('/insights/label-id')) {
      definitionReads++;
      return { data: { id: 'label-id', name: 'Primary topic' } };
    }
    return {
      data: { status: 'completed', conversation_insights: [{ insight_id: 'label-id', result: 'Billing' }] },
    };
  });
  const result = await tools.analyze_assistant_conversations.run(args);
  assert.equal(definitionReads, 1);
  assert.deepEqual(result.topics, [{ value: 'Billing', count: 2 }]);
});

test('routine user settings use browser approval, while sensitive, mixed and external changes require step-up', () => {
  const settings = userChanges.propose_user_settings;
  const args = {userId:'example', settings:{skills:{billing:5}}};
  assert.equal(settings.requiresStepUp(args, null), false);
  assert.equal(settings.requiresStepUp(args, 'external-grant'), true);
  for (const field of ['active','verified','username','extension','queueIds','voiceNumber','unknown']) {
    assert.equal(settings.requiresStepUp({...args,settings:{...args.settings,[field]:true}}, null),true);
  }
  for (const change of [userChanges.propose_user_roles,userChanges.propose_user_deletion,userChanges.propose_user_creation]) {
    assert.notEqual(change.highImpact,false);
    assert.equal(change.requiresStepUp,undefined);
  }
});
