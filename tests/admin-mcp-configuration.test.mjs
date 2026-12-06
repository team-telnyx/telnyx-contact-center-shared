import test from 'node:test';
import assert from 'node:assert/strict';
import { configurationReads, configurationView } from '../lib/admin-chat/configuration-reads.mjs';
import { directoryChanges } from '../lib/admin-chat/directory-changes.mjs';
import { numberSettingsChange } from '../lib/admin-chat/voice-changes.mjs';
import { assistantChanges } from '../lib/admin-chat/assistant-changes.mjs';
import { queueConfigConditions, visibleIds } from '../lib/admin-chat/tool-scope.mjs';

const all = { restricted: false };
const scope = (...ids) => ({ restricted: true, objectClauses: [{ ...all, objectIds: ids }] });
const reader = (db, scopes = () => all, services = {}) =>
  configurationReads({ can: () => true }, scopes, db, services);

test('config reads and secondary queue references retain each role’s object selection', async () => {
  const limits = {
    restricted: true,
    objectClauses: [
      { restricted: true, queueIds: ['sales'], objectIds: ['sales', 'support'] },
      { restricted: true, queueIds: ['support'], objectIds: ['sales'] },
      { restricted: true, channels: ['email'], objectIds: ['other'] },
    ],
  };
  assert.deepEqual(visibleIds(limits, 'queueIds'), ['sales']);
  const params = [];
  assert.deepEqual(queueConfigConditions(limits, 'queue_id', params), ['queue_id=ANY($1::text[])']);
  assert.deepEqual(params, [['sales']]);
  const db = {
    query() {
      assert.fail('Denied scope reached the database');
    },
  };
  await assert.rejects(reader(db, () => limits).get_queue_configuration.run({ id: 'support' }), {
    status: 403,
  });
  assert.throws(
    () =>
      directoryChanges.propose_queue_settings.authorize(
        db,
        { id: 'sales', settings: { overflow_queue_id: 'support' } },
        [limits, all],
      ),
    { status: 403 },
  );
  await assert.rejects(
    reader(db, () => scope('hours')).evaluate_opening_hours.run({
      id: 'hours',
      instant: '2027-01-01T10:00:00Z',
      calendarIds: ['hidden'],
    }),
    { status: 403 },
  );
  assert.deepEqual(Object.keys(configurationReads({ can: () => false }, () => all, db)), []);
});

test('call graph exposes configured paths and counts while masking sensitive configuration', async () => {
  const db = {
    query: async () => ({
      rows: [
        {
          id: 'flow',
          kind: 'app',
          name: 'Intake',
          nodes: [
            { id: 'start', data: { nodeType: 'form_submit' } },
            {
              id: 'save',
              data: {
                nodeType: 'http_request',
                config: {
                  headers: { Authorization: 'secret' },
                  api_key: 'secret',
                  url: 'https://demo.test/api?token=secret',
                },
              },
            },
            { id: 'done', data: { nodeType: 'return' } },
          ],
          edges: [
            { source: 'start', target: 'save' },
            { source: 'save', sourceHandle: 'ok', target: 'done' },
          ],
          variables: { contactId: 'private' },
        },
      ],
    }),
  };
  const graph = await reader(db).inspect_call_app_flow.run({ id: 'flow' });
  assert.equal(graph.nodeCount, 3);
  assert.equal(graph.edgeCount, 2);
  assert.equal(graph.countByType.http_request, 1);
  assert.deepEqual(graph.entryNodeIds, ['start']);
  assert.deepEqual(graph.terminalNodeIds, ['done']);
  assert.equal(graph.edges[1].sourceHandle, 'ok');
  assert.deepEqual(graph.variableNames, ['contactId']);
  assert(!JSON.stringify(graph).includes('secret'));
  assert(!JSON.stringify(graph).includes('private'));
  assert.deepEqual(
    configurationView({ external_pin: '1234', api_key_ref: 'studio-voice', llm_max_output_tokens: 1200 }),
    { external_pin: '[redacted]', api_key_ref: 'studio-voice', llm_max_output_tokens: 1200 },
  );
});

test('Telnyx reads respect the selected assistant, number permission and channel binding', async () => {
  const paths = [];
  const request = async (path) => {
    paths.push(path);
    if (path === '/ai/assistants/a')
      return {
        data: {
          id: 'a',
          version_id: 'v',
          voice_settings: { voice: 'voice-a' },
          messaging_settings: { default_messaging_profile_id: 'profile' },
        },
      };
    if (path.startsWith('/messaging_profiles/profile/phone_numbers?'))
      return {
        data: [
          { id: 'one', phone_number: '+1001' },
          { id: 'other', phone_number: '+1002' },
        ],
        meta: { total_pages: 2 },
      };
    if (path === '/phone_numbers/one') return { data: { id: 'one', external_pin: '1234' } };
    if (path === '/phone_numbers/one/voice')
      return { data: { id: 'one', call_recording: { inbound_call_recording_enabled: false } } };
    if (path === '/phone_numbers/one/messaging') throw Error('Temporarily unavailable');
    throw Error('Unexpected request');
  };
  const tools = reader(null, (p) => (p === 'numbers:read' ? scope('one') : scope('a')), { voice: request });
  assert.equal(
    (await tools.get_ai_assistant_configuration.run({ id: 'a', section: 'voice_settings' })).configuration
      .voice,
    'voice-a',
  );
  assert.equal(
    (await tools.get_ai_assistant_configuration.run({ id: 'a', section: 'greeting' })).configuration,
    null,
  );
  await assert.rejects(tools.get_ai_assistant_configuration.run({ id: 'b' }), { status: 403 });
  const result = await tools.list_assistant_phone_numbers.run({ id: 'a', channel: 'messaging' });
  assert.deepEqual(result.items, [{ id: 'one', number: '+1001' }]);
  assert.equal(result.nextPage, 2);
  const number = await tools.get_phone_number.run({ id: 'one' });
  assert(number.voiceAvailable);
  assert.equal(number.messagingAvailable, false);
  assert.equal(number.external_pin, '[redacted]');
});

test('one approved number change has one provider endpoint and preserves recording siblings', async () => {
  const calls = [];
  let recording = {
    inbound_call_recording_enabled: false,
    inbound_call_recording_format: 'wav',
    inbound_call_recording_channels: 'dual',
  };
  const voice = async (path, options) => {
    assert.equal(path, '/phone_numbers/one/voice');
    if (options) {
      calls.push(options);
      recording = options.body.call_recording;
    }
    return { data: { id: 'one', call_recording: recording } };
  };
  const args = numberSettingsChange.schema.parse({
    numberId: 'one',
    settings: { inbound_call_recording_enabled: true },
  });
  const snap = await numberSettingsChange.snapshot(null, args, { voice });
  assert.equal(calls.length, 0);
  assert.equal(snap.matches, false);
  await numberSettingsChange.dispatch(null, args, snap, { voice });
  assert.equal(calls.length, 1);
  assert.equal(recording.inbound_call_recording_channels, 'dual');
  assert.equal(recording.inbound_call_recording_format, 'wav');
  assert((await numberSettingsChange.snapshot(null, args, { voice })).matches);
  assert.equal(
    numberSettingsChange.schema.safeParse({
      numberId: 'one',
      settings: { tags: [], inbound_call_recording_enabled: true },
    }).success,
    false,
  );
});

test('assistant versions merge individual voice settings and require an independent version readback', async () => {
  const command = assistantChanges.propose_ai_assistant_settings;
  const main = {
    id: 'a',
    version_id: 'main',
    model: 'test',
    instructions: 'hello',
    voice_settings: { voice: 'Telnyx.KokoroTTS.af_heart', voice_speed: 1 },
  };
  let draft;
  const voice = async (path, options) => {
    if (options) {
      assert.equal(options.body.promote_to_main, false);
      draft = { ...main, ...options.body, version_id: 'draft' };
      return { data: draft };
    }
    return { data: path.endsWith('/versions/draft') ? draft : main };
  };
  const input = { assistantId: 'a', settings: { voice_settings: { voice_speed: 1.2 } } };
  const preview = await command.snapshot(null, input, { voice });
  assert.equal(preview.after.voice_settings.voice, main.voice_settings.voice);
  const receipt = await command.dispatch(null, input, preview, { voice });
  const verified = await command.snapshot(null, input, { voice }, { receipt, preview });
  assert(verified.matches);
  assert.equal(main.voice_settings.voice_speed, 1);
  const modifiedDraft = { ...draft, voice_settings: { ...draft.voice_settings, voice_speed: 1.1 } };
  draft = modifiedDraft;
  assert.equal((await command.snapshot(null, input, { voice }, { receipt, preview })).matches, false);
  for (const settings of [
    { id: 'other' },
    { tools: [{}] },
    { external_llm: { extra_headers: { Authorization: 'x' } } },
  ]) {
    assert.equal(command.schema.safeParse({ assistantId: 'a', settings }).success, false);
  }
});

test('shared tool inspection binds the library entry and assistant version to both grants', async () => {
  const calls = [];
  const request = async (path) => {
    calls.push(path);
    if (path === '/ai/assistants/a/versions/v')
      return { data: { id: 'a', version_id: 'v', tools: [{ shared: true, tool_id: 't' }] } };
    if (path === '/ai/tools/t') return { data: { id: 't', type: 'hangup' } };
    throw Error('Unexpected request');
  };
  const tools = reader(
    null,
    (permission) => (permission === 'ai_tools:read' ? scope('t', 'unattached') : scope('a')),
    { voice: request },
  );
  const args = { id: 'a', toolId: 't', versionId: 'v' };
  assert.equal((await tools.get_assistant_shared_tool.run(args)).type, 'hangup');
  await assert.rejects(tools.get_assistant_shared_tool.run({ ...args, toolId: 'unattached' }), {
    status: 404,
  });
  await assert.rejects(tools.get_assistant_shared_tool.run({ ...args, toolId: 'forbidden' }), {
    status: 403,
  });
  assert.equal(calls.filter((path) => path.startsWith('/ai/tools')).length, 1);
});

test('assistant updates authorize the assistant and each newly referenced library tool', () => {
  const change = assistantChanges.propose_ai_assistant_settings;
  const args = { assistantId: 'target', settings: { greeting: 'Hello' } };
  const keys = change.permissions;
  assert.deepEqual(change.extraPermissions(args), []);
  change.authorize(null, args, [scope('target'), scope('target')], {keys});
  assert.throws(() => change.authorize(null, args, [scope('target'), scope('other')], {keys}), {status:403});
  const withTools = { ...args, settings: { tool_ids: ['first', 'second'] } };
  const libraryKeys = [...keys, ...change.extraPermissions(withTools)];
  assert.throws(() => change.authorize(null, withTools, [all, all, scope('first')], {keys: libraryKeys}), {status:403});
  change.authorize(null, withTools, [all, scope('target'), scope('first','second')], {keys: libraryKeys});
  const removed = {before:{tool_ids:['old']},after:{tool_ids:[]}};
  assert.deepEqual(change.reviewPermissions(removed), ['ai_tools:read']);
  assert.throws(() => change.authorizePreview(removed, {'ai_tools:read':scope('first','second')}), {status:403});
});

test('scoped number discovery skips a deleted resource and preserves provider failures', async () => {
  let failure = 404;
  const provider = async path => {
    if(path.endsWith('/gone')) throw Object.assign(Error('Provider error'), {status:failure});
    return {data:{id:'present',phone_number:'+12025550123'}};
  };
  const tools=reader(null,()=>scope('gone','present'),{voice:provider});
  assert.deepEqual((await tools.list_phone_numbers.run({page:1})).items.map(n=>n.id),['present']);
  failure=503;
  await assert.rejects(tools.list_phone_numbers.run({page:1}), {status:503});
});
