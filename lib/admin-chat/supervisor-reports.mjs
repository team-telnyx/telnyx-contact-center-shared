import { z } from 'zod';
export { canReportDataset as admitsDataset } from '../ai-reporting/access.mjs';
import { DATASETS, defaultDatasetSpec, groupsFor, metricsFor, parseSpec } from '../ai-reporting/spec.mjs';
import { BUSINESS_DIMENSIONS, businessDataset } from '../ai-reporting/business-catalog.mjs';
import { readBusinessCatalog } from '../ai-reporting/business-data.mjs';
import { businessAccess } from '../ai-reporting/business-access.mjs';
import { readOperationalCatalog } from '../ai-reporting/operational-data.mjs';
import { readAcdCatalog } from '../ai-reporting/acd-data.mjs';
import { readAgents, readTeams } from '../ai-reporting/data.mjs';
import {
  reportingAccess,
  assertResultAccess,
  canReportDataset as admitsDataset,
} from '../ai-reporting/access.mjs';
import { createRun, readRun } from '../ai-reporting/store.mjs';
import { VISUALIZATIONS } from '../ai-reporting/visualizations.mjs';
import { reportPeriod } from './report-templates.mjs';
import { ReportParameterError } from './queue-reports.mjs';

const datasetIds = z.enum(DATASETS.map((d) => d.id));
const names = z.array(z.string().trim().min(1).max(200)).max(100);
const filterKeys = [
  ...new Set([
    'agentIds',
    'teamIds',
    'queueIds',
    'channels',
    'directions',
    ...Object.values(BUSINESS_DIMENSIONS)
      .map((d) => d.filter)
      .filter(Boolean),
  ]),
];
const filterFields = z.strictObject(Object.fromEntries(filterKeys.map((key) => [key, names.optional()])));

function filterFacets(dataset) {
  const d = businessDataset(dataset);
  if (d)
    return Object.fromEntries([
      ...d.dimensions.map((id) => [BUSINESS_DIMENSIONS[id].filter, BUSINESS_DIMENSIONS[id].facet]),
      ...(d.filters.includes('teamIds') ? [['teamIds', 'teams']] : []),
    ]);
  if (dataset === 'agent_time') return { agentIds: 'agents', teamIds: 'teams' };
  if (['queue_traffic', 'sla'].includes(dataset)) return { queueIds: 'queues', channels: 'channels' };
  if (dataset === 'interaction_outcomes') return { channels: 'channels', directions: 'directions' };
  return {
    agentIds: 'agents',
    teamIds: 'teams',
    queueIds: 'queues',
    channels: 'channels',
    directions: 'directions',
  };
}

const deny = () => {
  throw Object.assign(new Error('Dataset permission required'), { status: 403 });
};

function definition(id) {
  const spec = defaultDatasetSpec(id);
  const dataset = DATASETS.find((d) => d.id === id);
  return {
    id,
    label: dataset.label,
    description: dataset.description,
    groupBy: groupsFor(spec).map(([key]) => key),
    metrics: metricsFor(spec).map(({ id, label, unit }) => ({ id, label, unit })),
    filters: Object.keys(filterFacets(id)),
  };
}

export function supervisorSpec(args, context = {}, previous) {
  const fixed = context.preset;
  const dataset = fixed?.dataset || args.dataset || previous?.spec.dataset || 'agent_time';
  if (
    (!previous && !fixed && !args.dataset) ||
    (previous && dataset !== (previous.spec.dataset || 'agent_time'))
  )
    throw new ReportParameterError(
      'Choose a dataset for a new report. A follow-up uses the dataset of its original run.',
    );
  const timezone = args.timezone || previous?.spec.timezone || context.timezone || context.defaultTimezone || 'UTC';
  const base = previous?.spec || defaultDatasetSpec(dataset, timezone);
  const references = context.references || [];
  const period = references.find((r) => r.kind === 'period')?.id || args.period;
  const dates = period
    ? reportPeriod(period)
    : previous
      ? {
          period: 'custom',
          fromDate: previous.window.fromDate,
          toDateExclusive: previous.window.toDateExclusive,
        }
      : { period: base.period };
  if (!dates) throw new ReportParameterError('Choose a valid reporting period of up to 366 days.');
  const filters = { ...args.filters };
  for (const [kind, key] of [
    ['reportTeam', 'teamIds'],
    ['reportAgent', 'agentIds'],
    ['reportQueue', 'queueIds'],
  ]) {
    const picked = references.filter((r) => r.kind === kind).map((r) => r.id);
    if (picked.length) filters[key] = picked;
  }
  if (Object.keys(filters).some((key) => !Object.hasOwn(filterFacets(dataset), key)))
    throw new ReportParameterError('Choose a filter supported by this dataset.');
  try {
    return parseSpec({
      ...base,
      fromDate: undefined,
      toDateExclusive: undefined,
      ...dates,
      ...filters,
      timezone,
      title: fixed?.title || args.title || base.title,
      groupBy: fixed?.groupBy || args.groupBy || base.groupBy,
      metrics: fixed?.metrics || args.metrics || base.metrics,
      charts: [
        references.find((r) => r.kind === 'chart')?.id || args.chart || previous?.spec.charts[0] || 'table',
      ],
      ...(args.compareTo && {
        comparison:
          args.compareTo === 'previous_period'
            ? { period: 'previous_period' }
            : comparisonDates(args.compareTo),
      }),
    });
  } catch (e) {
    throw new ReportParameterError(e.message);
  }
}

function comparisonDates(value) {
  const dates = reportPeriod(value);
  if (dates?.period !== 'custom')
    throw new ReportParameterError('Choose previous_period or an inclusive date range for the comparison.');
  return dates;
}

export function reportPage(result, offset = 0) {
  const comparison = result.comparison;
  const rows = comparison?.rows || result.rows;
  const metrics = metricsFor(result.spec)
    .filter((m) => result.spec.metrics.includes(m.id))
    .map(({ id, label, unit }) => ({ id, label, unit }));
  return {
    runId: result.runId,
    spec: result.spec,
    window: result.window,
    metricVersion: result.metricVersion,
    metrics,
    totals: result.totals,
    coverage: result.coverage,
    warnings: result.warnings,
    ...(comparison && {
      comparison: {
        baseline: comparison.baseline.window,
        totals: comparison.totals,
        notes: comparison.notes,
      },
    }),
    rows: rows.slice(offset, offset + 25),
    rowCount: rows.length,
    nextOffset: offset + 25 < rows.length ? offset + 25 : null,
  };
}

async function facetOptions(db, scope, dataset, key) {
  const facet = filterFacets(dataset)[key];
  if (!facet) throw new ReportParameterError('Choose a filter supported by this dataset.');
  if (dataset === 'agent_time') {
    const agents = await readAgents(db, scope);
    return key === 'teamIds' ? readTeams(db, agents) : agents;
  }
  const catalog = businessDataset(dataset)
    ? await readBusinessCatalog(db, scope, dataset)
    : ['queue_traffic', 'sla'].includes(dataset)
      ? await readAcdCatalog(db, scope)
      : await readOperationalCatalog(db, scope, dataset);
  return catalog[facet] || [];
}

export function supervisorReportCommands(db, owner, context, authorize) {
  async function access() {
    await authorize();
    return reportingAccess(db, owner, 'reports:ai');
  }
  async function recheck(initial, dataset) {
    const current = await access();
    if (
      !admitsDataset(current, dataset) ||
      current.scopeHash !== initial.scopeHash ||
      current.operationHash !== initial.operationHash
    )
      deny();
    return current;
  }
  const offset = z.int().min(0).max(50000).default(0);
  async function authorizedRun(initial, id) {
    const result = await readRun(db, id, owner, initial.scopeHash);
    const current = await recheck(initial, result.spec.dataset || 'agent_time');
    await assertResultAccess(db, result, current.scope);
    return result;
  }
  return {
    describe_supervisor_reports: {
      family: 'reporting',
      description:
        'Discover permitted reporting datasets. Select a dataset to get metric IDs, units, groupings and filters. Supply a filter key and optional search to find exact scoped IDs for a queue, team, agent, planning unit or other filter.',
      schema: z.strictObject({
        dataset: datasetIds.optional(),
        filter: z.enum(filterKeys).optional(),
        search: z.string().trim().max(120).optional(),
        offset,
      }),
      async run({ dataset, filter, search = '', offset = 0 }) {
        const current = await access();
        if (!dataset && filter)
          throw new ReportParameterError('Choose a dataset before requesting filter values.');
        if (!dataset)
          return {
            datasets: DATASETS.filter((d) => admitsDataset(current, d.id)).map(
              ({ id, label, description }) => ({ id, label, description }),
            ),
          };
        if (!admitsDataset(current, dataset)) deny();
        if (!filter) return definition(dataset);
        const source = businessDataset(dataset) && (await businessAccess(db, current.scope, dataset));
        const options = (await facetOptions(db, current.scope, dataset, filter))
          .map((v) => (typeof v === 'string' ? { id: v, name: v } : { id: v.id, name: v.name || v.id }))
          .filter((v) => [v.id, v.name].some((s) => s.toLowerCase().includes(search.toLowerCase())));
        const latest = await recheck(current, dataset);
        if (source && source.hash !== (await businessAccess(db, latest.scope, dataset)).hash) deny();
        return {
          items: options.slice(offset, offset + 25),
          nextOffset: offset + 25 < options.length ? offset + 25 : null,
        };
      },
    },
    generate_supervisor_report: {
      family: 'reporting',
      description:
        'Run a scoped AI Reporting analysis and render its chart or table. Start with a dataset, or pass baseRunId to refine an owned run and retain its window, filters, metrics and grouping. Use describe_supervisor_reports for allowed metric/filter IDs. For week-over-week use compareTo=previous_period and a completed period. Quote coverage, units and missing evidence.',
      schema: z.strictObject({
        ...(context.preset
          ? {}
          : {
              dataset: datasetIds.optional(),
              baseRunId: z.uuid().optional(),
              title: z.string().trim().min(1).max(160).optional(),
              groupBy: z.string().max(60).optional(),
              metrics: names.min(1).max(20).optional(),
            }),
        filters: filterFields.optional(),
        period: z
          .string()
          .max(21)
          .describe('today, this_week, last_week, last_7_days or inclusive YYYY-MM-DD/YYYY-MM-DD')
          .optional(),
        compareTo: z.string().max(21).optional(),
        timezone: z.string().max(100).optional(),
        chart: z.enum(VISUALIZATIONS.map((v) => v.id)).optional(),
      }),
      async run(args) {
        const initial = await access();
        const previous = args.baseRunId ? await authorizedRun(initial, args.baseRunId) : undefined;
        const spec = supervisorSpec(args, context, previous);
        const dataset = spec.dataset || 'agent_time';
        if (!admitsDataset(initial, dataset)) deny();
        const result = await createRun(db, {
          owner,
          scope: initial.scope,
          scopeHash: initial.scopeHash,
          copilotScopeHash: initial.operationHash,
          spec,
          requestId: crypto.randomUUID(),
          reauthorize: () => recheck(initial, dataset),
        });
        return reportPage(result);
      },
    },
    read_supervisor_report: {
      family: 'reporting',
      description:
        'Read the next page or revisit a reporting run owned by this user. Retains the exact time window, filters, metrics and comparisons. Returns up to 25 groups.',
      schema: z.strictObject({ runId: z.uuid(), offset }),
      async run({ runId, offset }) {
        return reportPage(await authorizedRun(await access(), runId), offset);
      },
    },
  };
}
