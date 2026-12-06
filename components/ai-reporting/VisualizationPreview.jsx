'use client';
import { useUiText } from '@/components/i18n/use-ui-text';
import { metricsFor } from '@/lib/ai-reporting/spec.mjs';
import { businessDataset } from '@/lib/ai-reporting/business-catalog.mjs';
import { durationDataset } from '@/lib/ai-reporting/operational-catalog.mjs';
import ReportChart from './ReportChart';

export function sampleReport(spec) {
  return spec
    ? {
        spec: { ...spec, comparison: undefined },
        rows: ['A', 'B', 'C'].map((label, i) => ({
          key: label,
          ...(businessDataset(spec) && spec.groupBy !== 'day'
            ? { dimensions: { sample: { id: label, label } } }
            : {}),
          agent: spec.groupBy.includes('agent') ? 'Agent ' + label : null,
          queue: spec.groupBy.includes('queue') ? 'Queue ' + label : null,
          channel: spec.groupBy.includes('channel') ? 'Channel ' + label : null,
          direction: spec.groupBy === 'direction' ? ['inbound', 'outbound', 'internal'][i] : null,
          date: spec.groupBy === 'day' ? '2026-11-0' + (i + 1) : null,
          ...Object.fromEntries(
            metricsFor(spec).map((m, j) => [m.id, (i + 1) * (j + 2) * (durationDataset(spec) ? 1800 : 1)]),
          ),
        })),
        totals: {
          ...Object.fromEntries(
            metricsFor(spec).map((m, j) => [m.id, 6 * (j + 2) * (durationDataset(spec) ? 1800 : 1)]),
          ),
          coveragePct: 92,
          slaPct: 84,
        },
      }
    : null;
}

export function VisualizationPreview({ visualization: v, preview, selected, reason }) {
  const tUi = useUiText();
  return (
    <>
      <div className="flex justify-between gap-2 text-sm font-medium">
        <span>{tUi(v.label)}</span>
        {selected && <span className="text-emerald-600">✓</span>}
      </div>
      <p className="text-xs text-muted-foreground">{tUi(v.category)}</p>
      {['table', 'pivot'].includes(v.id) ? (
        <div className="my-4 grid grid-cols-3 gap-2">
          {Array.from({ length: 9 }, (_, i) => (
            <div key={i} className="h-5 rounded bg-muted" />
          ))}
        </div>
      ) : !reason ? (
        <ReportChart result={preview} kind={v.id} preview />
      ) : null}
      <p className="text-xs text-muted-foreground">{tUi(v.description)}</p>
      {reason && <p className="mt-2 text-xs">{tUi(reason)}</p>}
      <p className="mt-1 text-xs text-muted-foreground">{tUi('Sample preview')}</p>
    </>
  );
}
