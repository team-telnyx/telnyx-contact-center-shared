import test from 'node:test';
import assert from 'node:assert/strict';
import { controlledDecisionEngine } from './helpers/ai-decision-monitor.mjs';
import { loadRoute } from './helpers/route-harness.mjs';
import * as monitor from '../lib/call-monitor-store.js';

const payload = { model: 'telnyx/decision-flash', answers: {
  queue: { type: 'choice', choice: 'q1', probabilities: { q0: .03, q1: .97 }, confidence: .8 },
  priority: { type: 'score', score: 1.2, confidence: .6, probabilities: { 0: .1, 1: .6, 2: .3 }, legend: { 0: 'Low', 1: 'Routine', 2: 'Normal' } },
  skill_0: { type: 'noul', noul: .95 }, skill_1: { type: 'noul', noul: .1 },
}, usage: { input_tokens: 123, output_tokens: 0 }, extra: { retained: true } };

test('real engine retains the exact response and question names only in monitor details', async () => {
  const run = await controlledDecisionEngine({ request: async () => Response.json(payload) });
  const { result, event, flowId } = await run('I want a new ticket next year. Please speak English.');
  assert.equal(result.success, true); assert.equal(result.output, 0);
  assert.equal(result.variables.routing.queue_name, 'Sales'); assert.equal(result.variables.routing.call_priority, 2);
  assert.deepEqual(result.variables.routing.required_skills, { 'Language (EN)': 2 });
  assert.equal(event.event_type, 'node_execution:ai_decision'); assert.equal(event.flow_id, flowId);
  assert.equal(event.payload.success, true); assert.equal(event.payload.output, 0);
  assert.deepEqual(event.payload.details.model_response.payload, payload);
  assert.equal(event.payload.details.model_response.http_status, 200);
  assert.equal(event.payload.details.model_response.queue_options.q1.name, 'Sales');
  assert.deepEqual(event.payload.details.model_response.skill_questions.skill_0, { name: 'Language (EN)', proficiency: 2 });
  assert.equal('model_response' in result.variables.routing, false);
  assert.equal('model_response' in result.responseData, false);
});

for (const [name, response, reason] of [
  ['provider error', () => Response.json({ error: { message: 'Rejected' } }, { status: 422 }), 'http_422'],
  ['invalid queue', () => Response.json({ ...payload, answers: { ...payload.answers, queue: { choice: 'invented' } } }), 'invalid_queue'],
  ['malformed response', () => new Response('upstream returned invalid JSON'), 'invalid_response'],
]) test(`${name} keeps the rejected response while routing through the configured fallback`, async () => {
  const expected = await response().text();
  const run = await controlledDecisionEngine({ request: async () => response() });
  const { result, event } = await run('Need assistance');
  assert.equal(result.success, true); assert.equal(result.output, 1);
  assert.equal(event.payload.success, false); assert.equal(event.payload.output, 1);
  assert.equal(event.payload.details.status, 'fallback'); assert.equal(event.payload.details.reason, reason);
  assert.equal(event.payload.details.queue_name, 'Support'); assert.equal(event.payload.details.call_priority, 3);
  assert.deepEqual(event.payload.details.required_skills, {});
  const actual = event.payload.details.model_response.payload;
  assert.equal(typeof actual === 'string' ? actual : JSON.stringify(actual), expected);
});

for (const [name, context, request, reason] of [
  ['missing context', '', () => { throw new Error('Must not call the provider'); }, 'missing_context'],
  ['timeout', 'Need help', () => { throw new DOMException('Timed out', 'TimeoutError'); }, 'timeout'],
]) test(`${name} records fallback without inventing a model payload`, async () => {
  const run = await controlledDecisionEngine({ request }); const { result, event } = await run(context);
  assert.equal(result.output, 1); assert.equal(event.payload.details.reason, reason);
  assert.equal(event.payload.details.model_response, null);
});

test('one configured queue is not presented as a model choice with fabricated confidence', async () => {
  const single = structuredClone(payload); delete single.answers.queue;
  const run = await controlledDecisionEngine({ request: async () => Response.json(single) });
  const { event } = await run('Need help', { allowed_queue_ids: ['controlled-support'] });
  assert.equal(event.payload.details.status, 'ok'); assert.equal(event.payload.details.queue_name, 'Support');
  assert.equal(event.payload.details.model_response.payload.answers.queue, undefined);
});

test('flow monitor endpoint serializes model payload and isolates another flow', async () => {
  const run = await controlledDecisionEngine({ request: async () => Response.json(payload) });
  const { event, flowId } = await run('Need help');
  monitor.addNodeExecutionEvent('monitor-api-test', 'ai_decision', 'decision', 'AI Decision', event.payload.details, true, 0, flowId);
  try {
    const route = await loadRoute('app/api/voice/flows/[id]/monitor/webhooks/route.js', {
      'next-auth': { getServerSession: async () => ({ user: { id: 'owner', email: 'owner@example.test', roles: ['owner'] } }) },
      '@/lib/call-monitor-store': monitor,
    });
    const response = await route.GET(new Request('http://localhost/api/voice/flows/test/monitor/webhooks'), { params: Promise.resolve({ id: flowId }) });
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(JSON.stringify(response.body)).webhooks[0].payload.details.model_response.payload, payload);
    const other = await route.GET(new Request('http://localhost/api/voice/flows/other/monitor/webhooks'), { params: Promise.resolve({ id: 'another-flow' }) });
    assert.deepEqual(other.body.webhooks, []);
  } finally { monitor.clearCallEvents('monitor-api-test'); }
});
