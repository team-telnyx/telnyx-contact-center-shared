import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnosticStream, knownDiagnostic } from '../lib/admin-chat/diagnostic-stream.mjs';
import {
  repairDiagnosticHistory,
  cleanModelText,
  diagnosticSummary,
} from '../lib/admin-chat/diagnostic-replies.mjs';
import { investigationCommands } from '../lib/admin-chat/interaction-evidence.mjs';
import { incidentReports } from '../lib/admin-chat/incident-reports.mjs';
import { latestEmail } from '../lib/admin-chat/latest-email.mjs';

const session = '61bd69f4-4f34-4669-98e0-5885354c30bd';
const output = {
  sessionId: session,
  sources: [
    { source: 'Telnyx sip-trunking CDR', status: 'observed', items: [{ hangup_cause: 'NORMAL_CLEARING' }] },
  ],
};
const trace = { type: 'tool-trace_interaction', state: 'output-available', output, toolCallId: 'one' };
const toolChunks = [
  {
    type: 'tool-input-available',
    toolName: 'trace_interaction',
    toolCallId: 'one',
    input: { sessionId: session },
  },
  { type: 'tool-output-available', toolCallId: 'one', output },
];
const malformed = '<tool_call>unexecuted<arg_key>source</arg_key><arg_value>test</arg_value></tool_call>';
async function stream(chunks, signal) {
  const values = [];
  await ReadableStream.from(chunks)
    .pipeThrough(diagnosticStream('Trace the session.', signal))
    .pipeTo(
      new WritableStream({
        write(chunk) {
          values.push(chunk);
        },
      }),
    );
  return values;
}
test('tool-only, malformed, timed-out and errored endings return a visible answer using the same evidence as replay', async () => {
  for (const ending of [
    [{ type: 'finish' }],
    [{ type: 'abort' }],
    [{ type: 'error', errorText: 'Inference unavailable' }],
    [
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: 'Retrying. <to' },
      { type: 'text-delta', id: 't', delta: malformed.slice(3) },
      { type: 'text-end', id: 't' },
      { type: 'finish' },
    ],
  ]) {
    const chunks = await stream([...toolChunks, ...ending]);
    assert.deepEqual(
      chunks.filter((c) => c.type === 'text-delta').map((c) => c.delta),
      [diagnosticSummary([trace])],
    );
    assert(!JSON.stringify(chunks).includes('Retrying'));
  }
  const old = repairDiagnosticHistory([
    { role: 'user', parts: [{ type: 'text', text: 'Pokaż sesję' }] },
    { role: 'assistant', parts: [trace, { type: 'text', text: 'Retrying.' + malformed }] },
  ]);
  assert.match(old[1].parts.at(-1).text, /Ostatni zarejestrowany etap/);
  assert(!JSON.stringify(old).includes('unexecuted'));
  assert.equal((await stream([...toolChunks, { type: 'abort' }], AbortSignal.abort())).at(-1).type, 'abort');
});
test('authored code samples and ordinary complete written responses survive exactly once', async () => {
  const text = 'Example:\n\n```xml\n' + malformed + '\n```';
  assert.equal(cleanModelText(text).text, text);
  const chunks = await stream([
    ...toolChunks,
    { type: 'text-start', id: 'a' },
    { type: 'text-delta', id: 'a', delta: text },
    { type: 'text-end', id: 'a' },
    { type: 'finish' },
  ]);
  assert.deepEqual(
    chunks.filter((c) => c.type === 'text-delta').map((c) => c.delta),
    [text],
  );
});
test('specific shortcuts retain exact sender, session or today; additional constraints stay with the model', () => {
  assert.equal(
    knownDiagnostic(
      'Find last email from demo@example.com. Show ingress, queue assignment and delivery receipts.',
    ).input.source,
    'demo@example.com',
  );
  assert.equal(knownDiagnostic('Trace last voice call from +12025550122 from today.').period, 'today');
  assert.equal(
    knownDiagnostic(
      'For ' +
        session +
        ' session ID, compare SIP and Call Control records. Show the hangup cause and the last confirmed call stage.',
    ).input.sessionId,
    session,
  );
  for (const p of [
    'Find last email from sender@example.org yesterday.',
    'Find last email from sender@example.org to me.',
    'Trace last voice call from 1234567 to 2345678 from today.',
  ])
    assert.equal(knownDiagnostic(p), null);
});
const db = { query: async () => ({ rows: [] }) };
const access = () => ({ restricted: false });
test('latest call groups legs by session and compares start times, using E.164 on both Telnyx sources', async () => {
  const newer = '71562098-3c4c-42d2-b9dd-f1f70b92f4bd';
  const args = { source: '12025550122', from: '2026-12-01T10:00:00Z', to: '2026-12-01T11:00:00Z' };
  const voice = async (path) => {
    const params = new URL('https://example.test' + path).searchParams;
    if (!params.has('filter[cli]')) return { data: [], meta: { total_pages: 1 } };
    assert.equal(params.get('filter[cli]'), '+12025550122');
    const page = Number(params.get('page[number]'));
    return {
      data: (page === 1
        ? [
            [session, '10:55'],
            [newer, '10:30'],
          ]
        : [[session, '10:05']]
      ).map(([id, t]) => ({
        id: id + t,
        cli: args.source,
        telnyx_session_id: id,
        started_at: '2026-12-01T' + t + ':00Z',
      })),
      meta: { total_pages: 2 },
    };
  };
  const t = investigationCommands({ can: (k) => k === 'interactions_history:read' }, access, db, { voice });
  const result = await t.trace_latest_voice_call.run(args);
  assert.equal(result.trace.sessionId, newer);
  assert(result.complete);
});
test('mailbox IDs are resolved server side; scoped users cannot enumerate provider mail', async () => {
  const calls = [];
  const data = {
    query: async (sql, [id]) => ({
      rows: ['local', 'provider'].includes(id) ? [{ provider_inbox_id: 'provider' }] : [],
    }),
  };
  const svc = {
    email: async (path) => {
      calls.push(path);
      return { data: [] };
    },
  };
  const base = { from: '2026-11-01T00:00:00Z', to: '2026-12-02T00:00:00Z', source: 'sender@example.org' };
  for (const inboxId of ['local', 'provider']) {
    const tool = investigationCommands({ can: () => true }, access, data, svc).search_email_inbox_evidence;
    assert.equal((await tool.run(tool.schema.parse({ ...base, inboxId }))).items.length, 0);
  }
  assert(calls.every((path) => path.startsWith('/email_inboxes/provider/messages?')));
  const t = investigationCommands(
    { can: () => true },
    async () => ({ restricted: true, queueIds: ['q'] }),
    data,
    svc,
  );
  await assert.rejects(t.trace_latest_email.run({ source: base.source }), { status: 403 });
  await assert.rejects(t.search_email_inbox_evidence.run({ ...base, inboxId: 'local' }), { status: 403 });
  assert.equal(calls.length, 2);
});
test('latest email follows cursors, accepts old results and distinguishes a failed source from an empty inbox', async () => {
  const db = {
    async query(sql) {
      if (sql.startsWith('SELECT id,provider_inbox_id'))
        return {
          rows: [
            { provider_inbox_id: 'good', address: 'one@example.org' },
            { provider_inbox_id: 'bad', address: 'two@example.org' },
          ],
        };
      return { rows: [] };
    },
  };
  const read = async (path) => {
    if (path.includes('/bad/')) throw Object.assign(Error(), { status: 403 });
    if (!path.includes('after'))
      return {
        data: [{ id: 'bad-envelope', from: {}, created_at: '2026-12-01' }],
        meta: { page_cursor: 'next' },
      };
    return {
      data: [{ id: 'old', from: { email: 'Sender@example.org' }, received_at: '2026-10-14T07:46:35Z' }],
    };
  };
  const report = await latestEmail(db, read, { source: 'sender@example.org' });
  assert.equal(report.latest.providerId, 'old');
  assert.equal(report.complete, false);
  assert.equal(report.sources[0].pagesRead, 2);
  assert.equal(report.sources[1].httpStatus, 403);
  assert.deepEqual(report.latest.receipts, []);
});
test('verified operation anchors adjacent equal reporting windows; narrowed access is checked again after provider work', async () => {
  const at = '2026-10-20T12:00:00.000Z',
    operationId = 'ef8b109f-cbbd-4984-8eed-8faa6e640525';
  const database = {
    query: async (sql, params) => {
      if (sql.includes('cc_mcp_operation_steps')) {
        assert.deepEqual([params[0], params[2]], ['phone-number/n1', operationId]);
        return { rows: [{ id: operationId, tool: 'propose_voice_number_binding', verified_at: at }] };
      }
      return { rows: [] };
    },
  };
  const provider = async (path) =>
    path === '/phone_numbers/n1'
      ? { data: { id: 'n1', phone_number: '+12025550122' } }
      : { data: [], meta: { total_pages: 0 } };
  const report = incidentReports({ can: () => true }, access, database, {
    voice: provider,
  }).analyze_change_impact;
  const r = await report.run(report.schema.parse({ operationId, numberId: 'n1', windowHours: 1 }));
  assert.equal(r.before.to, at);
  assert.equal(r.after.from, at);
  assert.equal(r.windowMs, 3600000);
  assert.equal(r.p95DifferenceMs, null);
  assert.equal(r.change.source, 'verified_contact_center_operation');
  let authorized = true;
  const restricted = incidentReports({ can: () => true }, async () => ({ restricted: !authorized }), db, {
    voice: async () => {
      authorized = false;
      return { data: [] };
    },
  }).analyze_call_failures;
  await assert.rejects(restricted.run({ from: '2026-10-20T11:00:00Z', to: at }), { status: 403 });
});
