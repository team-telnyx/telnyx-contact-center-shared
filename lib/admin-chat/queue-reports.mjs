import { z } from 'zod';
import { reportingAccess } from '../ai-reporting/access.mjs';
import { readAcdCatalog } from '../ai-reporting/acd-data.mjs';
import { parseSpec } from '../ai-reporting/spec.mjs';
import { VISUALIZATIONS, visualizationReason } from '../ai-reporting/visualizations.mjs';
import { createRun } from '../ai-reporting/store.mjs';
import { queueReportTemplates, reportPeriod } from './report-templates.mjs';

export class ReportParameterError extends Error {}

export const canReport = (authz) =>
  ['reports:read', 'reports:ai', 'screen:supervisor.ai-reporting'].every((p) => authz.can(p));
export async function listReportingQueues(db, owner) {
  const { scope } = await reportingAccess(db, owner, 'reports:ai');
  return (await readAcdCatalog(db, scope)).queues;
}

export function queueReportCommand(db, owner, context = {}, authorize) {
  const { references = [], template, timezone = context.defaultTimezone || 'UTC', edited = false } = context;
  const selected = references.filter((r) => r.kind === 'reportQueue');
  const chart = references.find((r) => r.kind === 'chart')?.id;
  const period = references.find((r) => r.kind === 'period')?.id;
  const requestId = crypto.randomUUID();
  const field = {};
  if (!context.timezone)
    field.timezone = z.string().max(100).refine(value => {
      try { new Intl.DateTimeFormat('en', {timeZone:value}); return true; } catch { return false; }
    }).optional().describe('IANA timezone for this reporting window, for example Europe/Warsaw. Ask the user if unknown.');
  if (!template)
    field.template = z
      .enum(queueReportTemplates.map((t) => t.id))
      .describe(queueReportTemplates.map((t) => t.id + ' = ' + t.title).join('. '));
  if (!selected.length || edited)
    field.queues = z
      .array(z.string().trim().min(1).max(512))
      .min(1)
      .max(98)
      .describe(
        'Exact selected queue IDs or full names, including any manually typed names. Never assume all queues.',
      );
  if (!chart) field.chart = z.enum(VISUALIZATIONS.map((v) => v.id));
  if (!period)
    field.period = z
      .string()
      .max(21)
      .describe(
        'today, last_7_days, this_week, last_week, or inclusive YYYY-MM-DD/YYYY-MM-DD in the user timezone.',
      );
  return {
    description:
      'Generate an AI Reporting queue traffic or SLA chart from authorized historical data. The chat displays the run directly. Ask for missing filters before running.',
    schema: z.strictObject(field),
    async run(args) {
      await authorize();
      const access = await reportingAccess(db, owner, 'reports:ai');
      const available = (await readAcdCatalog(db, access.scope)).queues;
      const names = args.queues || [];
      const ids = new Set(selected.map((r) => r.id));
      for (const value of names) {
        const picked = selected.filter((r) => r.id === value || r.label === value);
        if (picked.length) continue;
        const idMatch = available.find((q) => q.id === value);
        const matches = idMatch
          ? [idMatch]
          : available.filter((q) => q.name.toLowerCase() === value.toLowerCase());
        if (matches.length !== 1)
          throw new ReportParameterError(
            'Choose a queue from the reporting list. The entered name has no unique match.',
          );
        ids.add(matches[0].id);
      }
      if (!ids.size || [...ids].some((id) => !available.some((q) => q.id === id)))
        throw new ReportParameterError(
          'One or more queues are unavailable for reporting. Choose from the reporting list.',
        );
      const dates = reportPeriod(period || args.period);
      if (!dates) throw new ReportParameterError('Choose a valid reporting period of up to 366 days.');
      const definition = queueReportTemplates.find((t) => t.id === (template || args.template));
      const { dataset, groupBy, metrics, title } = definition;
      const selectedChart = chart || args.chart;
      if (visualizationReason(definition, selectedChart)) {
        throw new ReportParameterError('Choose a compatible chart from the visualization gallery.');
      }
      const spec = parseSpec({
        schemaVersion: 2,
        dataset,
        groupBy,
        metrics,
        title,
        timezone: args.timezone || timezone,
        queueIds: [...ids],
        channels: definition.channels || [],
        charts: [selectedChart],
        ...dates,
      });
      const result = await createRun(db, {
        owner,
        scope: access.scope,
        scopeHash: access.scopeHash,
        copilotScopeHash: access.operationHash,
        spec,
        requestId,
        reauthorize: async () => {
          await authorize();
          const current = await reportingAccess(db, owner, 'reports:ai');
          if (current.operationHash !== access.operationHash || current.scopeHash !== access.scopeHash)
            throw Error('Reporting scope changed');
        },
      });
      return { runId: result.runId, timezone:spec.timezone, window: result.window, totals: result.totals, rows: result.rows.slice(0,25), truncated: result.rows.length>25 };
    },
  };
}
