'use client';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useUiText } from '@/components/i18n/use-ui-text';
import { datasetId, metricsFor } from '@/lib/ai-reporting/spec.mjs';
import { business, businessColumns } from '@/lib/ai-reporting/business-catalog.mjs';
import { operational, operationalColumns } from '@/lib/ai-reporting/operational-catalog.mjs';
import { ComparisonTable } from './ComparisonView';

export function duration(seconds) {
  if (seconds == null) return '—';
  const s = Math.round(seconds);
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
function AcdTable({ result, rows }) {
  const tUi = useUiText(),
    metrics = metricsFor(result.spec).filter((m) => result.spec.metrics.includes(m.id));
  const sla = result.spec.dataset === 'sla';
  const headers = [
    'Queue',
    'Date',
    'Channel',
    ...metrics.map((m) => m.label),
    'Total records',
    ...(sla ? ['Evaluated measurements', 'SLA (%)'] : ['Closed visits', 'Average wait']),
  ];
  return (
    <table className="w-full text-sm" data-testid="report-data-table">
      <thead>
        <tr className="border-b text-left">
          {headers.map((h) => (
            <th key={h} className="whitespace-nowrap p-2 font-medium">
              {tUi(h)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className="border-b">
            {[
              r.queue || '—',
              r.date || '—',
              r.channel || '—',
              ...metrics.map((m) => r[m.id]),
              r.total,
              ...(sla
                ? [r.evaluated, r.slaPct == null ? '—' : r.slaPct.toFixed(1) + '%']
                : [r.closedVisits, duration(r.averageWaitSeconds)]),
            ].map((value, i) => (
              <td key={i} className="p-2 tabular-nums">
                {value}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
export function ReportTable({ result }) {
  const tUi = useUiText(),
    [page, setPage] = useState(0),
    metrics = metricsFor(result.spec).filter((m) => m.id !== 'unknown' && result.spec.metrics.includes(m.id));
  const rows = result.rows.slice(page * 25, (page + 1) * 25);
  if (result.comparison) return <ComparisonTable result={result} />;
  const columns = business(result.spec)
    ? businessColumns(result.spec)
    : operational(result.spec)
      ? operationalColumns(result.spec)
      : null;
  return (
    <div>
      <div className="overflow-x-auto">
        {columns ? (
          <table className="w-full text-sm" data-testid="report-data-table">
            <thead>
              <tr className="border-b text-left">
                {columns.map((c) => (
                  <th key={c.id} className="whitespace-nowrap p-2">
                    {tUi(c.label)}
                    {c.unit === 'seconds' ? ' (' + tUi('Seconds') + ')' : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-b">
                  {columns.map((c) => (
                    <td key={c.id} className="p-2 tabular-nums">
                      {r[c.id] == null
                        ? '—'
                        : typeof r[c.id] === 'number'
                          ? r[c.id].toLocaleString(undefined, { maximumFractionDigits: 3 })
                          : r[c.id]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : datasetId(result.spec) !== 'agent_time' ? (
          <AcdTable result={result} rows={rows} />
        ) : (
          <table className="w-full text-sm" data-testid="report-data-table">
            <thead>
              <tr className="border-b text-left">
                {[
                  'Agent',
                  'Date',
                  ...metrics.map((m) => m.label),
                  'Logged in',
                  'Unknown time',
                  'Coverage',
                ].map((h, i) => (
                  <th key={i} className="whitespace-nowrap p-2 font-medium">
                    {tUi(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} className="border-b">
                  <td className="p-2">{row.agent || '—'}</td>
                  <td className="p-2">{row.date || '—'}</td>
                  {metrics.map((m) => (
                    <td key={m.id} className="p-2 tabular-nums">
                      {m.unit === 'seconds'
                        ? duration(row[m.id])
                        : row[m.id] == null
                          ? '—'
                          : row[m.id].toLocaleString(undefined, { maximumFractionDigits: 3 })}
                    </td>
                  ))}
                  <td className="p-2 tabular-nums">{duration(row.loggedInSeconds)}</td>
                  <td className="p-2 tabular-nums">{duration(row.unknown)}</td>
                  <td className="p-2 tabular-nums">
                    {row.coveragePct == null ? '—' : row.coveragePct.toFixed(1) + '%'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {business(result.spec)
            ? tUi(
                'Values follow the measure units. Missing evidence is unavailable. Exports include all groups.',
              )
            : operational(result.spec)
              ? tUi(
                  'Durations are seconds. Missing measurements are unavailable, not zero. Exports include all groups.',
                )
              : result.spec.dataset === 'sla'
                ? tUi('Exports include every group with exact counts and SLA percentages.')
                : tUi('Durations are hours:minutes:seconds. Exports include every group with exact seconds.')}
        </span>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={!page} onClick={() => setPage(page - 1)}>
            {tUi('Previous')}
          </Button>
          <span>
            {page + 1} / {Math.max(1, Math.ceil(result.rows.length / 25))}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={(page + 1) * 25 >= result.rows.length}
            onClick={() => setPage(page + 1)}
          >
            {tUi('Next')}
          </Button>
        </div>
      </div>
    </div>
  );
}
