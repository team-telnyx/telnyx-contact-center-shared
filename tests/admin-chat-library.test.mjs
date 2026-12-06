import test from 'node:test';
import assert from 'node:assert/strict';
import {
  libraryAccess,
  groupSchema,
  listPromptGroups,
  savePromptGroup,
} from '../lib/admin-chat/prompt-library.mjs';
import { variableCompletion, templateTokens, promptVariables } from '../lib/admin-chat/prompt-variables.mjs';
import { readCommands } from '../lib/admin-chat/read-commands.mjs';

const parameters = (view, audience = 'agent') => new URLSearchParams({ workspace: 'agent', view, audience });
const agent = {
  user: { id: 'agent-a' },
  can: (p) => ['screen:agent.ai-copilot', 'copilot:use', 'agent:self'].includes(p),
};
const own = libraryAccess(agent, parameters('mine'), true);
const ten = Array.from({ length: 10 }, (_, i) => 'Template ' + (i + 1));
const sample = { version: 0, label: 'My group', topic: '', position: 1, published: true, prompts: ten };
test('shared editing, impersonation fields and cross-workspace personal libraries are rejected', () => {
  assert.equal(own.actor, 'agent-a');
  for (const [view, target] of [
    ['shared', 'agent'],
    ['chat', 'agent'],
    ['mine', 'admin'],
  ])
    assert.throws(() => libraryAccess(agent, parameters(view, target), true), { status: 403 });
  assert.equal(groupSchema.safeParse({ ...sample, owner_id: 'someone-else' }).success, false);
  assert.equal(groupSchema.safeParse({ ...sample, prompts: ['duplicate', 'duplicate'] }).success, false);
  const admin = { user: { id: 'admin' }, can: () => true };
  assert.throws(
    () =>
      libraryAccess(admin, new URLSearchParams({ workspace: 'admin', audience: 'supervisor', view: 'mine' })),
    { status: 403 },
  );
  assert.equal(
    libraryAccess(
      admin,
      new URLSearchParams({ workspace: 'admin', audience: 'supervisor', view: 'shared' }),
      true,
    ).target,
    'supervisor',
  );
});
test('draft overrides suppress the default in chat and stay available to managers', async () => {
  const override = {
    id: 'override',
    sourceKey: 'personal',
    published: false,
    prompts: [],
    label: 'Draft',
    position: 0,
  };
  const db = { query: async () => ({ rows: [override] }) };
  const chat = libraryAccess(agent, parameters('chat'));
  assert.deepEqual(
    (await listPromptGroups(db, chat)).map((g) => g.id),
    ['my-calls', 'help'],
  );
  assert.ok(
    (await listPromptGroups(db, { ...chat, view: 'shared', manager: true })).some((g) => g.id === 'override'),
  );
  await assert.rejects(savePromptGroup(db, own, { ...sample, sourceKey: 'help' }), { status: 400 });
});

test('shared publication accepts one to ten prompts and keeps longer drafts editable', async () => {
  const shared = { ...own, manager: true, view: 'shared' };
  const db = { query: async () => ({ rowCount: 1, rows: [{ id: 'group', version: 1 }] }) };
  const eleven = [...ten, 'One more'];
  for (const prompts of [[], eleven])
    await assert.rejects(savePromptGroup(db, shared, { ...sample, prompts }), { status: 400 });
  for (const prompts of [['Only example'], ten])
    await savePromptGroup(db, shared, { ...sample, prompts });
  await savePromptGroup(db, shared, { ...sample, prompts: eleven, published: false });
  await savePromptGroup(db, own, { ...sample, prompts: eleven });
});

test('legacy groups keep their saved order and full editable contents', async () => {
  const prompts = [...ten, 'Older template'];
  const old = { id: 'legacy', sourceKey: 'help', private: false, published: true, label: 'Help', position: 0, prompts };
  const db = { query: async () => ({ rows: [old] }) };
  const find = async (view, manager) => (await listPromptGroups(db, { ...own, view, manager })).find(g => g.id === old.id).prompts;
  assert.deepEqual(await find('chat', true), ten);
  assert.deepEqual(await find('shared', false), ten);
  assert.deepEqual(await find('shared', true), prompts);
  const privateGroup = { ...old, private: true, sourceKey: null };
  const personal = await listPromptGroups({ query: async () => ({ rows: [privateGroup] }) }, { ...own, view: 'chat' });
  assert.deepEqual(personal.find(g => g.private).prompts, prompts);
});
test('variable completion preserves surrounding text, supports mixed case aliases and respects workspace', () => {
  assert.deepEqual(variableCompletion('Show <qNaME> now', 9), { start: 5, end: 12, query: 'QNA' });
  assert.equal(variableCompletion('Show <Q> now', 8), null);
  assert.deepEqual(
    promptVariables('<QName> <QID> <username> <USER_A> <DATE_RANGE>').map((v) => [v.kind, v.useId]),
    [
      ['queue', false],
      ['queue', true],
      ['user', false],
      ['user', false],
      ['period', false],
    ],
  );
  assert.ok(!templateTokens('agent').includes('QID'));
});
test('user reads enforce the same directory grant and keep role-specific object and agent constraints together', async () => {
  const db = {
    query: async (sql, params) => {
      assert.match(sql, /u\.id = ANY.*AND u\.id = ANY.* OR .*u\.id = ANY/);
      assert.deepEqual(params, [['a'], ['a', 'b'], ['b'], ['b'], 'x', 0]);
      assert.doesNotMatch(sql, /u\.\*|hash|salt|credential|password/i);
      return { rows: [] };
    },
  };
  const scope = {
    objectClauses: [
      { restricted: true, selfId: 'a', agentIds: ['a'], objectIds: ['a', 'b'] },
      { restricted: true, selfId: 'b', agentIds: ['b'], objectIds: ['b'] },
    ],
  };
  const tools = readCommands(
    { can: (p) => p === 'users:read' },
    async (p) => {
      assert.equal(p, 'users:read');
      return scope;
    },
    db,
  );
  assert.deepEqual(await tools.list_users.run({ search: 'x' }), { items: [], nextOffset: null });
  await assert.rejects(tools.get_user.run({ userId: 'x' }), /User unavailable/);
  assert.ok(!readCommands({ can: () => false }, null, null).list_users);
});

test('private groups remain account-bound across reads, edits and deletes in PostgreSQL', async () => {
  const { readDotEnvPostgres } = await import('./helpers/acd-test-db.mjs');
  const { Client } = (await import('pg')).default;
  const { deletePromptGroup } = await import('../lib/admin-chat/prompt-library.mjs');
  const db = new Client({ ...readDotEnvPostgres(), connectionTimeoutMillis: 3000 });
  await db.connect();
  try {
    await db.query(`CREATE TEMP TABLE cc_chat_prompt_groups(
      id uuid PRIMARY KEY, workspace text, locale text, owner_id text, source_key text, version integer DEFAULT 1,
      label text, topic text, position integer, published boolean, prompts jsonb)`);
    const created = await savePromptGroup(db, own, { ...sample, prompts: ['My account <USERNAME>'] });
    const other = { ...own, actor: 'agent-b' };
    for (const access of [other, { ...own, target: 'supervisor' }, { ...own, locale: 'pl-PL' }]) {
      assert.deepEqual(await listPromptGroups(db, access), []);
      await assert.rejects(savePromptGroup(db, access, { ...sample, ...created }), { status: 409 });
      await assert.rejects(deletePromptGroup(db, access, created), { status: 409 });
    }
    const mine = await listPromptGroups(db, { ...own, view: 'chat' });
    assert.deepEqual(mine.find((g) => g.id === created.id).prompts, ['My account <USERNAME>']);
    const revised = await savePromptGroup(db, own, { ...sample, ...created, label: 'Edited' });
    await assert.rejects(deletePromptGroup(db, own, created), { status: 409 });
    await deletePromptGroup(db, own, revised);
    assert.deepEqual(await listPromptGroups(db, own), []);
  } finally {
    await db.end();
  }
});

test('localized workspace catalogs preserve template variables and featured reports', async () => {
  const { readFile } = await import('node:fs/promises');
  const { createTranslator } = await import('next-intl');
  const { messageId, UI_LOCALES } = await import('../lib/i18n/locales.mjs');
  const { reportTemplates, assistantPeriodTemplate } = await import('../lib/admin-chat/report-templates.mjs');
  const { knownDiagnostic } = await import('../lib/admin-chat/diagnostic-stream.mjs');
  const db = { query: async () => ({ rows: [] }) };
  const tokens = (s) => (s.match(/<[\p{L}\d_ ]+>/gu) || []).sort();
  for (const { id: locale } of UI_LOCALES) {
    const messages = JSON.parse(await readFile(new URL('../messages/' + locale + '.json', import.meta.url)));
    const t = createTranslator({ locale, messages, namespace: 'ui' });
    const translate = (s) => {
      assert.ok(Object.hasOwn(messages.ui, messageId(s)), locale + ': ' + s);
      const text = t(messageId(s));
      assert.deepEqual(tokens(text), tokens(s), locale + ': ' + s);
      return text;
    };
    for (const target of ['admin', 'supervisor', 'agent']) {
      const groups = await listPromptGroups(db, { ...own, view: 'chat', target, locale, can: () => true }, translate);
      for (const group of groups) {
        assert.ok(group.prompts.length > 0 && group.prompts.length <= 10);
        assert.equal(new Set(group.prompts).size, group.prompts.length);
      }
      if (target !== 'agent') {
        const reports = groups.find(g => g.id === 'reporting').prompts;
        const byId = new Map(reportTemplates.map(r => [r.id, translate(r.prompt)]));
        assert.ok(reports.includes(byId.get('voice-queue-arrivals')));
        assert.ok(reports.every(p => [...byId.values()].includes(p)));
        assert.ok(byId.has('pending-sla') && !reports.includes(byId.get('pending-sla')));
      }
      if (target !== 'admin') continue;
      assert.equal(groups.find(g => g.id === 'telnyx-conversations').prompts[0], translate(assistantPeriodTemplate.prompt));
      if (!['en-US', 'pl-PL'].includes(locale)) continue;
      const diagnostics = groups.find(g => g.id === 'interaction-diagnostics').prompts;
      for (const [value, token, tool] of [
        ['+12025550122', '<SOURCE_ADDRESS>', 'trace_latest_voice_call'],
        ['sender@example.com', '<SOURCE_ADDRESS>', 'trace_latest_email'],
        ['61bd69f4-4f34-4669-98e0-5885354c30bd', '<SESSION_ID>', 'trace_interaction'],
      ]) {
        assert.ok(diagnostics.some(p => knownDiagnostic(p.replace(token, value))?.name === tool), locale + ': ' + tool);
      }
    }
  }
});
