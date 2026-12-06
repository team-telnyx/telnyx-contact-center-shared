import assert from 'node:assert/strict';
import test from 'node:test';
import { voiceNumberBinding, voiceFlowPublication } from '../lib/admin-chat/voice-routing.mjs';
import { whatsappRoutingChange } from '../lib/admin-chat/whatsapp-routing.mjs';
import { messagingChanges } from '../lib/admin-chat/messaging-changes.mjs';

const all = { restricted: false };
const scope = (...ids) => ({ objectClauses: [{ ...all, objectIds: ids }] });

test('voice assignment uses the authorized account number and application and verifies OPUS', async () => {
  const args = { numberId: 'number1', applicationId: '123', kind: 'texml' };
  const db = { query: async () => ({ rows: [] }) };
  const source = { id: 'number1', phone_number: '+12025550123', connection_id: '125' };
  const app = { id: '123', inbound: { codecs: ['PCMU'] }, voice_url: 'https://voice.example.com/callback' };
  const voice = async (path) => ({ data: path.startsWith('/phone_numbers/') ? source : app });
  const keys = voiceNumberBinding.permissions;
  const scopes = [scope('number1'), scope('number1'), scope('123', '125')];
  voiceNumberBinding.authorize(db, args, scopes, { keys });
  assert.throws(() => voiceNumberBinding.authorize(db, args, [all, scope('another-number'), all], { keys }), { status: 403 });
  await assert.rejects(voiceNumberBinding.snapshot(db, args, { voice }), { status: 409 });
  app.inbound.codecs.push('OPUS');
  const preview = await voiceNumberBinding.snapshot(db, args, { voice });
  assert.deepEqual(preview.before, { applicationId: '125' });
  assert.deepEqual(preview.after, { applicationId: '123' });
  voiceNumberBinding.authorize(db, args, scopes, { keys, preview });
  assert.throws(() => voiceNumberBinding.authorize(db, args, [all, all, scope('123')], { keys, preview }), { status: 403 });
  app.id = 'other';
  await assert.rejects(voiceNumberBinding.snapshot(db, args, { voice }), { status: 404 });
});

test('standalone Call Control applications do not require a Contact Center flow', async () => {
  const args = { numberId: 'n', applicationId: '123', kind: 'call-control' };
  const db = { query: async () => ({ rows: [] }) };
  const voice = async path => ({ data: path.startsWith('/phone_numbers/')
    ? { id: 'n', phone_number: '+12025550123' }
    : { id: '123', webhook_event_url: 'https://service.example.com/inbound' } });
  const preview = await voiceNumberBinding.snapshot(db, args, { voice });
  assert.deepEqual(voiceNumberBinding.reviewPermissions(preview), []);
  assert.equal(preview.impact.flowId, null);
  preview.impact.previousFlows.push('previous');
  const keys = [...voiceNumberBinding.permissions, ...voiceNumberBinding.reviewPermissions(preview)];
  assert.throws(() => voiceNumberBinding.authorize(db, args, [all, all, all, all, scope('other')], { keys, preview }), { status: 403 });
});

test('publication validates the saved call graph before accessing its provider application', async () => {
  const flow = {
    id: 'q-flow',
    telnyx_voice_app_id: '123',
    nodes: [{ data: { nodeType: 'incoming_call' } }],
    edges: [],
    variables: {},
    metadata: { flowKind: 'call' },
  };
  const db = { query: async (sql) => ({ rows: sql.includes('FROM voice_flows') ? [flow] : [] }) };
  const change = voiceFlowPublication(() => {
    throw Error('Unexpected provider inventory');
  });
  const args = { flowId: flow.id, applicationId: '123' };
  await assert.rejects(change.authorize(db, { ...args, applicationId: '124' }, change.permissions.map(() => all), { keys: change.permissions }), { status: 404 });
  await assert.rejects(
    change.snapshot(db, args, {
      validate(graph) {
        assert.equal(graph.flowKind, 'call');
        return { valid: false };
      },
      voice() {
        throw Error('Unexpected provider call');
      },
    }),
    { status: 409 },
  );
});

test('WhatsApp routing requires access to the existing and requested queues and an enabled channel', async () => {
  const number = { id: 'phone', name: 'Test', queue_id: 'old', routing_enabled: false, version: 4 };
  const args = { numberId: 'phone', queueId: 'new', enabled: true };
  const db = {
    query: async (sql) => ({
      rows: sql.includes('cc_whatsapp_numbers') ? [number] : [{ name: 'New queue', usable: false }],
    }),
  };
  await assert.rejects(
    whatsappRoutingChange.authorize(db, args, [{ restricted: true, queueIds: ['new'], channels: ['whatsapp'] }]),
    { status: 404 },
  );
  await assert.rejects(whatsappRoutingChange.snapshot(db, args), { status: 404 });
});

test('a callback change checks every impacted number against the reviewer’s number scope', async () => {
  const { authorizeNumberImpact } = await import('../lib/admin-chat/voice-changes.mjs');
  const preview = { impact: { numbers:['+12025550101','+12025550102'], numberIds:['n1','n2'] } };
  authorizeNumberImpact(preview, { 'numbers:read': scope('n1','n2') });
  assert.throws(() => authorizeNumberImpact(preview, { 'numbers:read': scope('n1') }), {status:403});
  // Old previews only recorded dial strings. A selected-ID grant cannot establish ownership from those strings.
  assert.throws(() => authorizeNumberImpact({impact:{numbers:['+12025550101']}}, { 'numbers:read': scope('n1') }), {status:403});
});

test('SMS reassignment checks the existing mapping and both queues before showing the preview', () => {
  const change = messagingChanges().propose_sms_number_route;
  const preview = {before:{queueId:'source'},after:{queueId:'destination'},impact:{mappingId:'mapping'}};
  const scopes = {'sms_admin:read':scope('mapping'),'sms_admin:numbers.manage':scope('mapping'),'queues:read':scope('source','destination')};
  change.authorizePreview(preview,scopes);
  assert.throws(() => change.authorizePreview(preview,{...scopes,'queues:read':scope('destination')}), {status:403});
  assert.throws(() => change.authorizePreview(preview,{...scopes,'sms_admin:numbers.manage':scope('other')}), {status:403});
  assert.throws(() => change.authorizePreview({...preview,impact:{mappingId:null}},scopes), {status:403});
});
