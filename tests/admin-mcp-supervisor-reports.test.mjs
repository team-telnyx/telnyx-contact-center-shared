import test from 'node:test';
import assert from 'node:assert/strict';
import { workspaceTool } from '../lib/admin-chat/workspaces.mjs';
import { supervisorGroups } from '../lib/admin-chat/supervisor-templates.mjs';
import { supervisorSpec, reportPage, admitsDataset } from '../lib/admin-chat/supervisor-reports.mjs';
import { copilotStep } from '../lib/admin-chat/tool-steps.mjs';
import { effectiveAccess } from '../lib/authz/effective.mjs';

test('each supervisor preset resolves to a valid report and a single native tool turn', () => {
  const seen = new Set();
  for (const group of supervisorGroups) {
    assert.ok(group.prompts.length > 0 && group.prompts.length <= 10);
    for (const preset of group.reports) {
      assert.ok(!seen.has(preset.prompt));
      seen.add(preset.prompt);
      const spec = supervisorSpec(
        {},
        {
          preset,
          timezone: 'Europe/Warsaw',
          references: [
            { kind: 'period', id: '2026-10-24/2026-10-26' },
            { kind: 'chart', id: 'table' },
            ...(preset.prompt.includes('<REPORT_AGENT>') ? [{ kind: 'reportAgent', id: 'agent-1' }] : []),
            ...(preset.prompt.includes('<REPORT_TEAM>') ? [{ kind: 'reportTeam', id: 'team-1' }] : []),
            ...(preset.prompt.includes('<QUEUES>')
              ? [
                  { kind: 'reportQueue', id: 'q1' },
                  { kind: 'reportQueue', id: 'q2' },
                ]
              : []),
          ],
        },
      );
      assert.equal(spec.toDateExclusive, '2026-10-27');
      assert.deepEqual(spec.metrics, preset.metrics);
      if (preset.id === 'offers-by-agent') assert.deepEqual(spec.queueIds, ['q1', 'q2']);
    }
  }
  const opts = { supervisorReport: true, tools: { generate_supervisor_report: {} } };
  assert.equal(
    copilotStep({ stepNumber: 0, steps: [] }, opts).toolChoice.toolName,
    'generate_supervisor_report',
  );
  assert.equal(copilotStep({ stepNumber: 1, steps: [] }, opts).toolChoice, 'none');
});

test('refinement retains the actual dates, timezone, queue and comparison across a page or later session', () => {
  const spec = supervisorSpec({
    dataset: 'routing_offers',
    period: 'last_week',
    timezone: 'Europe/Warsaw',
    filters: { queueIds: ['q1', 'q2'] },
    groupBy: 'queue_agent_channel',
    metrics: ['accepted', 'no_answer'],
    compareTo: 'previous_period',
  });
  const window = { fromDate: '2026-10-19', toDateExclusive: '2026-10-26' };
  const refined = supervisorSpec({ filters: { teamIds: ['evening'] } }, {}, { spec, window });
  assert.deepEqual(refined.queueIds, ['q1', 'q2']);
  assert.deepEqual(refined.teamIds, ['evening']);
  assert.deepEqual(refined.comparison, { period: 'previous_period' });
  assert.equal(refined.period, 'custom');
  assert.equal(refined.toDateExclusive, window.toDateExclusive);
  assert.equal(refined.timezone, spec.timezone);
  assert.throws(() => supervisorSpec({ dataset: 'agent_time' }, {}, { spec, window }));
  assert.throws(() => supervisorSpec({ dataset: 'queue_traffic', filters: { agentIds: ['someone'] } }));
  assert.throws(() => supervisorSpec({ dataset: 'routing_offers', compareTo: 'tomorrow' }));
  const rows = Array.from({ length: 28 }, (_, id) => ({ id }));
  const result = {
    spec,
    window,
    totals: { accepted: 20 },
    rows: [],
    comparison: { rows, baseline: { window }, totals: {}, notes: [] },
  };
  assert.equal(reportPage(result).nextOffset, 25);
  assert.deepEqual(reportPage(result, 25).rows, rows.slice(25));
  assert.equal(reportPage(result, 25).nextOffset, null);
});

test('report discovery needs delegated reporting and the matching domain permission', async () => {
  for (const tool of ['export_report_chart', 'export_report_document']) {
    const scopes = new Set(['cc.reports.read', 'cc.reports.export']);
    for (const workspace of ['supervisor', 'admin']) {
      assert.ok(workspaceTool(workspace, tool, scopes));
      for (const single of scopes) assert.ok(!workspaceTool(workspace, tool, new Set([single])));
    }
    assert.ok(!workspaceTool('agent', tool, scopes));
  }
  assert.ok(workspaceTool('admin', 'generate_image', new Set(['cc.images.generate'])));
  assert.ok(!workspaceTool('admin', 'generate_image', new Set(['cc.config.read'])));
  assert.ok(!workspaceTool('supervisor', 'generate_image', new Set(['cc.images.generate'])));
  for (const name of [
    'describe_supervisor_reports',
    'generate_supervisor_report',
    'read_supervisor_report',
  ]) {
    assert.ok(workspaceTool('supervisor', name, new Set(['cc.reports.read'])));
    assert.ok(!workspaceTool('agent', name, new Set(['cc.reports.read'])));
    assert.ok(!workspaceTool('supervisor', name, new Set(['cc.supervisor.read'])));
  }
  const definitions = new Map([
    ['test', { id: 'test', permissions: ['quality_evaluations:read'], scopes: {} }],
  ]);
  const access = await effectiveAccess({ roles: ['test'] }, definitions);
  assert.ok(admitsDataset({ access, scope: {} }, 'quality_evaluations'));
  assert.ok(!admitsDataset({ access, scope: {} }, 'workflow_sessions'));
  assert.ok(!admitsDataset({ access, scope: { campaignIds: ['c1'] } }, 'routing_offers'));
  assert.ok(!admitsDataset({ access, scope: { channels: ['sms'] } }, 'agent_time'));
  assert.ok(workspaceTool('supervisor', 'get_queue_staffing', new Set(['cc.supervisor.read'])));
});

test('queue wait percentiles use individual timed visits across groups and exclude open or invalid waits', async () => {
  const { aggregateAcd } = await import('../lib/ai-reporting/acd-data.mjs');
  const spec = supervisorSpec({
    dataset: 'queue_traffic',
    metrics: ['waitSecondsP50', 'waitSecondsP95'],
    groupBy: 'queue',
    chart: 'bar',
  });
  const start = '2026-10-25T01:00Z';
  const visits = [
    ['q1', 10],
    ['q1', 20],
    ['q2', 90],
    ['q2', null],
    ['q2', -1],
  ].map(([queue_id, seconds]) => ({
    channel: 'voice',
    queue_id,
    started_at: start,
    ended_at: seconds === null ? null : new Date(Date.parse(start) + seconds * 1000),
    outcome: 'abandoned',
  }));
  const r = aggregateAcd(visits, spec, Date.parse('2026-10-26'));
  assert.equal(r.totals.waitSecondsP50, 20);
  assert.equal(r.totals.waitSecondsP95, 83);
  assert.equal(r.rows.find((row) => row.queueId === 'q1').waitSecondsP50, 15);
  assert.equal(aggregateAcd([], spec, Date.parse(start)).totals.waitSecondsP50, null);
});
