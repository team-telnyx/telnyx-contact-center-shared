import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantChanges } from '../lib/admin-chat/assistant-changes.mjs';

const draft = assistantChanges.propose_assistant_draft;
const evaluation = assistantChanges.propose_assistant_version_test;
const promotion = assistantChanges.propose_assistant_promotion;

test('promotion requires a server-recorded evaluation of the same version and an independent passing result', async () => {
  const args = { assistantId: 'assistant-one', versionId: 'v2', testId: 'test-one', runId: 'run-one' };
  let status = 'running',
    mainVersion = 'v1',
    instructions = 'Run the greeting test';
  const services = {
    voice: async (path, options) => {
      if (path === '/ai/assistants/tests/test-one')
        return {
          data: {
            test_id: 'test-one',
            telnyx_conversation_channel: 'web_chat',
            destination: 'assistant-one',
            instructions,
            rubric: [],
          },
        };
      if (path.endsWith('/runs/run-one')) return { data: { run_id: 'run-one', test_id: 'test-one', status } };
      if (path.endsWith('/versions/v2/promote')) {
        assert.equal(options.method, 'POST');
        mainVersion = 'v2';
        return { data: {} };
      }
      return { data: { id: 'assistant-one', version_id: path.endsWith('/versions/v2') ? 'v2' : mainVersion } };
    },
  };
  const stamp = await evaluation.snapshot(null, args, services);
  const proof = {
    query: async (sql, params) => {
      assert.match(sql, /status='verified'/);
      assert.deepEqual(params, ['assistant-one', 'v2', 'test-one', 'run-one']);
      return { rowCount: 1, rows: [{ definition: stamp.revision }] };
    },
  };
  await assert.rejects(promotion.snapshot({ query: async () => ({ rowCount: 0 }) }, args, services), { status: 409 });
  await assert.rejects(promotion.snapshot(proof, args, services), { status: 409 });
  status = 'passed';
  const valid = await promotion.snapshot(proof, args, services);
  assert(!valid.matches);
  await promotion.dispatch(null, args, valid, services);
  assert((await promotion.snapshot(proof, args, services)).matches);
  instructions = 'Different scenario';
  await assert.rejects(promotion.snapshot(proof, args, services), { status: 409 });
});

test('a provider returning main for a draft cannot verify it or silently promote a new main', async () => {
  const a = { assistantId: 'assistant-one', description: 'Controlled draft' };
  const service = {
    voice: async () => ({ data: { id: a.assistantId, version_id: 'old-main', description: a.description } }),
  };
  const original = await draft.snapshot(null, a, service);
  const saved = { preview: original, receipt: { versionId: 'old-main' } };
  assert.equal((await draft.snapshot(null, a, service, saved)).matches, false);
  await assert.rejects(
    draft.snapshot(null, a, { voice: async () => ({ data: { id: a.assistantId, version_id: 'new-main' } }) }, saved),
    { status: 409 },
  );
});
