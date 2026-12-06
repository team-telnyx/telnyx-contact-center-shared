'use client';
import { useState } from 'react';
import { useUiText } from '@/components/i18n/use-ui-text';
import { Button } from '@/components/ui/button';
import { comparisonData, COMPARISON_STATUS_LABELS, COMPARISON_UNIT_LABELS } from '@/lib/ai-reporting/comparison.mjs';

const number = value => value == null ? '—' : typeof value === 'number' ? value.toLocaleString(undefined,{maximumFractionDigits:3}) : value;
export function ComparisonSummary({ result }) {
  const tUi = useUiText(), comparison = result.comparison;
  if (!comparison) return null;
  return <details className="mb-5 rounded-lg border bg-background p-3" data-testid="comparison-summary">
    <summary className="cursor-pointer text-sm font-medium">{tUi('Period comparison')} · {comparison.baseline.window.fromDate} → {comparison.baseline.window.toDateExclusive} ({tUi('exclusive')})</summary>
    <div className="mt-3 overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b text-left">{['Measure','Current','Baseline','Change','Change (%)'].map(h => <th className="p-2" key={h}>{tUi(h)}</th>)}</tr></thead>
      <tbody>{comparison.metrics.map(m => {const v=comparison.totals[m.id];return <tr key={m.id} className="border-b"><td className="p-2">{tUi(m.label)} <span className="text-xs text-muted-foreground">({tUi(COMPARISON_UNIT_LABELS[m.unit])})</span></td>
        <td className="p-2 tabular-nums">{number(v.current)}</td><td className="p-2 tabular-nums">{number(v.baseline)}</td><td className="p-2 tabular-nums">{number(v.delta)}{m.unit === 'percent' && v.delta != null ? ' '+tUi('pp') : ''}</td><td className="p-2 tabular-nums">{number(v.changePct)}</td></tr>;})}</tbody></table></div>
    <div className="mt-3 space-y-1 text-xs text-muted-foreground">{comparison.notes.map(n => <p key={n}>{tUi(n)}</p>)}
      {comparison.baseline.warnings.map(n => <p key={n}>{tUi('Baseline')}: {tUi(n)}</p>)}</div>
  </details>;
}
export function ComparisonTable({ result }) {
  const tUi=useUiText(),[page,setPage]=useState(0),data=comparisonData(result);
  return <div><div className="overflow-x-auto"><table className="w-full text-sm" data-testid="report-data-table"><thead><tr className="border-b text-left">{data.headers.map(h => <th key={h} className="whitespace-nowrap p-2">{tUi(h)}</th>)}</tr></thead>
    <tbody>{data.rows.slice(page*25,(page+1)*25).map((row,i) => <tr key={page*25+i} className="border-b">{row.map((v,j) => <td key={j} className="p-2 tabular-nums">{j===9 ? tUi(COMPARISON_STATUS_LABELS[v]) : j===4 ? tUi(COMPARISON_UNIT_LABELS[v]) : j===3 ? tUi(v) : number(v)}</td>)}</tr>)}</tbody></table></div>
    <p className="mt-2 text-xs text-muted-foreground">{tUi('Rate changes are percentage points. Missing or incomplete evidence has no calculated change.')}</p>
    <div className="mt-3 flex items-center justify-end gap-2"><Button size="sm" variant="outline" disabled={!page} onClick={() => setPage(page-1)}>{tUi('Previous')}</Button><span className="text-xs">{page+1} / {Math.max(1,Math.ceil(data.rows.length/25))}</span><Button size="sm" variant="outline" disabled={(page+1)*25>=data.rows.length} onClick={() => setPage(page+1)}>{tUi('Next')}</Button></div>
  </div>;
}
