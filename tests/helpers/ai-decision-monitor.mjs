import { randomUUID } from 'node:crypto';
import { loadRoute } from './route-harness.mjs';
import { evaluateDecisionRouting } from '../../lib/ai/decision-routing.mjs';
import * as monitor from '../../lib/call-monitor-store.js';

export const queues = [{ id: 'controlled-support', name: 'Support', description: 'Existing bookings, cancellations and rebooking' }, { id: 'controlled-sales', name: 'Sales', description: 'Buying a new ticket or planning a future trip' }];
export const skills = [{ name: 'Language (EN)', description: 'English language support', proficiency: 2 }, { name: 'Accessibility', description: 'Wheelchair assistance and accessible travel', proficiency: 3 }];
export const config = { allowed_queue_ids: queues.map(q => q.id), fallback_queue_id: queues[0].id, allowed_skills: skills, fallback_priority: 3, resultVariable: 'routing', timeout_ms: 8000 };

// Run the real node, routing evaluator, flow engine and monitor store. Only the
// resource database and unrelated engine dependencies are controlled fixtures.
export async function controlledDecisionEngine({ request = fetch, apiKey } = {}) {
  const db = { query: async sql => {
    if (sql.includes('FROM cc_queues')) return { rows: queues };
    if (sql.includes('FROM skills')) return { rows: skills };
    throw new Error(`Unexpected fixture query: ${sql}`);
  } };
  const decisionNode = await loadRoute('lib/ai/decision-node.mjs', {
    '../acd/pre-transfer-context.mjs': { readPreTransferContext: async () => null },
    './decision-routing.mjs': { evaluateDecisionRouting: options => evaluateDecisionRouting({ ...options, request, apiKey }) },
  });
  const engine = await loadRoute('lib/voice-flow-engine.js', {
    './ai/decision-node.mjs': decisionNode,
    '@/lib/postgres.mjs': { getPostgresPool: () => db },
    '@/config/voice-flow-nodes.js': { getNodeById: () => ({ id: 'ai_decision' }) },
    '@/lib/variable-utils.js': { replaceTemplateVariables: value => value },
    '@/lib/call-monitor-store.js': monitor,
    './voice/logging.mjs': { voiceRuntimePayload: value => value, voiceFlowLogger: { debug() {}, info() {}, warn() {}, error() {} } },
  });
  return async (context, overrides = {}) => {
    const id = randomUUID(), flowId = `decision-monitor-${id}`, callId = `controlled:${id}`;
    const node = { id: 'decision', data: { nodeType: 'ai_decision', label: 'AI Decision', config: { ...config, ...overrides, context } } };
    const result = await engine.executeFlowNode(node, callId, { data: { payload: {} } }, { flowId, variables: {} });
    const events = monitor.getFlowEvents(flowId);
    monitor.clearCallEvents(callId);
    monitor.clearFlowExecutionEvents(flowId);
    return { result, event: events[0], flowId };
  };
}
