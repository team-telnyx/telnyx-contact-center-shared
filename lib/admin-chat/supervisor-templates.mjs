// Fixed report definitions drive the composer pickers and the MCP report arguments.
const report = (id, title, prompt, dataset, groupBy, metrics) => ({
  id,
  title,
  prompt,
  dataset,
  groupBy,
  metrics,
});

export const supervisorGroups = [
  {
    id: 'team-performance',
    label: 'Team performance',
    topic: 'Compare offers, handling and workload.',
    reports: [
      report(
        'offers-by-agent',
        'Offer outcomes by queue, agent and channel',
        'For <QUEUES> during <DATE_RANGE>, compare accepted, rejected and unanswered offers by queue, agent and channel as <CHART_TYPE>.',
        'routing_offers',
        'queue_agent_channel',
        ['accepted', 'rejected', 'no_answer'],
      ),
      report(
        'handled-work',
        'Distinct interactions by agent',
        'For <QUEUES> in <DATE_RANGE>, compare distinct handled interactions by agent and channel using <CHART_TYPE>. Count a transferred interaction once in the overall total.',
        'agent_handling',
        'queue_agent_channel',
        ['handledInteractions'],
      ),
      report(
        'handling-tail',
        'Typical and long handling times',
        'For team <REPORT_TEAM> during <DATE_RANGE>, show median and p95 handling time by agent as <CHART_TYPE>. Include the number of complete measurements.',
        'agent_handling',
        'agent',
        ['handlingSecondsP50', 'handlingSecondsP95'],
      ),
      report(
        'wrapup-by-queue',
        'After-call work by queue',
        'For <DATE_RANGE>, compare average after-call time by queue as <CHART_TYPE>.',
        'agent_handling',
        'queue',
        ['wrapupSecondsAverage'],
      ),
      report(
        'agent-status-time',
        'Observed agent status time',
        'How much time did <REPORT_AGENT> spend available, busy or in wrap-up each day during <DATE_RANGE>? Show <CHART_TYPE>.',
        'agent_time',
        'day',
        ['available', 'busy', 'wrapup'],
      ),
    ],
  },
  {
    id: 'service-exceptions',
    label: 'Service exceptions',
    topic: 'Find failures and gaps in service evidence.',
    reports: [
      report(
        'queue-wait-tail',
        'Median and long queue waits',
        'Compare median and p95 wait for closed visits in <QUEUES> during <DATE_RANGE> as <CHART_TYPE>. Include abandoned visits.',
        'queue_traffic',
        'queue',
        ['waitSecondsP50', 'waitSecondsP95'],
      ),
      report(
        'failed-interactions',
        'Interaction outcomes by channel',
        'Which channels had failed or abandoned interactions during <DATE_RANGE>? Show the counts as <CHART_TYPE>.',
        'interaction_outcomes',
        'channel',
        ['failed', 'abandoned', 'completed'],
      ),
      report(
        'unanswered-offers',
        'Missed and cancelled offers by day',
        'Show unanswered, cancelled and unclassified offers by day in <DATE_RANGE> as <CHART_TYPE>.',
        'routing_offers',
        'day',
        ['no_answer', 'cancelled', 'unavailable'],
      ),
    ],
  },
  {
    id: 'incident-review',
    label: 'Incident review',
    topic: 'Find individual exceptions from the event history.',
    permission: 'interactions_history:read',
    reports: [],
    examples: [
      'List the most recent failed or abandoned voice interactions today, with the time, last queue and interaction ID.',
      'Find recent rejected, unanswered or cancelled offers. Show the queue, offered agent, channel, time and recorded outcome for each.',
    ],
  },
  {
    id: 'staffing',
    label: 'Staffing and adherence',
    topic: 'Compare published staffing, observed adherence and demand.',
    permission: 'workforce:read',
    reports: [
      report(
        'staffing-coverage',
        'Planned queue coverage',
        'Compare planned on-queue and off-queue time by planning group in <DATE_RANGE> as <CHART_TYPE>.',
        'wfm_schedule',
        'planning_group',
        ['onQueueSeconds', 'offQueueSeconds'],
      ),
      report(
        'adherence-coverage',
        'Adherence and evidence coverage',
        'Show adherence and observation coverage by agent for <DATE_RANGE> as <CHART_TYPE>.',
        'wfm_adherence',
        'agent',
        ['adherencePct', 'coveragePct'],
      ),
      report(
        'forecast-demand',
        'Forecast versus actual demand',
        'Compare forecast and observed arrivals by planning group in <DATE_RANGE> as <CHART_TYPE>. Include matched interval counts.',
        'wfm_forecast',
        'planning_group',
        ['forecastOffered', 'actualOffered', 'pairedIntervals'],
      ),
    ],
  },
  {
    id: 'quality-coaching',
    label: 'Quality and coaching',
    topic: 'Review final scores and evaluations.',
    permission: 'quality_evaluations:read',
    reports: [
      report(
        'coaching-criteria',
        'Quality scores by criterion',
        'Which quality criteria had low scores in <DATE_RANGE>? Show final evaluation scores by criterion as <CHART_TYPE>.',
        'quality_criteria',
        'criterion',
        ['criterionScorePct'],
      ),
      report(
        'evaluation-review',
        'Evaluation review workload',
        'Show final, draft and disputed evaluations by form version in <DATE_RANGE> as <CHART_TYPE>.',
        'quality_evaluations',
        'form_version',
        ['final', 'draft', 'disputed'],
      ),
    ],
  },
  {
    id: 'campaign-results',
    label: 'Campaign outcomes',
    topic: 'Review outbound calls and message delivery.',
    permission: 'campaigns:read',
    reports: [
      report(
        'campaign-dials',
        'Outbound call outcomes',
        'Compare answered, failed and suppressed outbound attempts by campaign in <DATE_RANGE> as <CHART_TYPE>.',
        'outbound_attempts',
        'campaign',
        ['answered', 'failed', 'suppressed'],
      ),
      report(
        'campaign-delivery',
        'Outbound delivery failures',
        'Show failed, unconfirmed and delivered outbound messages by channel in <DATE_RANGE> as <CHART_TYPE>.',
        'outbound_messages',
        'channel',
        ['failed', 'unconfirmed', 'delivered'],
      ),
    ],
  },
  {
    id: 'assisted-service',
    label: 'AI-to-human service',
    topic: 'Follow calls and chats into human service.',
    permission: 'interactions_history:read',
    reports: [
      report(
        'human-service-outcomes',
        'Service after an AI handoff',
        'Which queues received AI handoffs in <DATE_RANGE>? Show confirmed human responses, abandonments and unresolved outcomes as <CHART_TYPE>.',
        'assisted_intake',
        'queue',
        ['served', 'abandoned', 'unconfirmed'],
      ),
      report(
        'human-service-wait',
        'Time to a human after AI',
        'Compare the average time from queue entry to the first confirmed human response for voice and chat in <DATE_RANGE> as <CHART_TYPE>.',
        'assisted_intake',
        'channel',
        ['averageWaitSeconds'],
      ),
    ],
  },
  {
    id: 'workflow-health',
    label: 'Workflow and AI handoffs',
    topic: 'Track workflow completion and handoff processing.',
    permission: 'workflows:read',
    reports: [
      report(
        'workflow-outcomes',
        'Workflow session outcomes',
        'Compare completed, in-progress and abandoned sessions by workflow in <DATE_RANGE> as <CHART_TYPE>.',
        'workflow_sessions',
        'workflow',
        ['completed', 'inProgress', 'abandoned'],
      ),
      report(
        'handoff-processing',
        'AI handoff processing',
        'Show processed, pending and failed AI handoff events by channel in <DATE_RANGE> as <CHART_TYPE>.',
        'ai_handoffs',
        'channel',
        ['processed', 'pending', 'failed'],
      ),
    ],
  },
].map((group) => ({ ...group, prompts: group.examples || group.reports.map((r) => r.prompt) }));

export const supervisorReportTemplates = supervisorGroups.flatMap((g) => g.reports);

// An untouched template with complete picker values is already an executable report.
export function selectedSupervisorInput(preset, references) {
  const period = references.find((r) => r.kind === 'period')?.id,
    chart = references.find((r) => r.kind === 'chart')?.id;
  if (!period || !chart) return null;
  const filters = {};
  for (const [token, kind, key] of [
    ['QUEUES', 'reportQueue', 'queueIds'],
    ['REPORT_TEAM', 'reportTeam', 'teamIds'],
    ['REPORT_AGENT', 'reportAgent', 'agentIds'],
  ]) {
    if (!preset.prompt.includes('<' + token + '>')) continue;
    const ids = references.filter((r) => r.kind === kind).map((r) => r.id);
    if (!ids.length) return null;
    filters[key] = ids;
  }
  return { period, chart, filters };
}
