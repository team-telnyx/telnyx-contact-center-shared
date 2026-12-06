'use client';
import { useState, useEffect } from 'react';
import { Copy, Download } from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import { useUiText } from '@/components/i18n/use-ui-text';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { notify } from '@/components/ToastNotify';
import ReportChart from '@/components/ai-reporting/ReportChart';
import { ReportTable } from '@/components/ai-reporting/ReportTable';
import { PivotTable } from '@/components/ai-reporting/ExplorationPanel';
import { visualization } from '@/lib/ai-reporting/visualizations.mjs';
import { reportDateLabel } from '@/lib/ai-reporting/date-label.mjs';
import { chartCaption } from '@/lib/ai-reporting/chart-extended.mjs';

export function ChatReport({ runId }) {
  const { can, canScreen } = useAuth();
  const tUi = useUiText();
  if (!can('reports:read') || !canScreen('supervisor.ai-reporting')) return <p className="text-sm">{tUi('Access denied')}</p>;
  return <AuthorizedReport key={runId} runId={runId} can={can} />;
}

function AuthorizedReport({ runId, can }) {
  const tUi = useUiText();
  const [result, setResult] = useState(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const url = '/api/contact-center/ai-reporting/runs/' + encodeURIComponent(runId);
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { cache: 'no-store', signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) throw Error();
          const data = await res.json();
          if (!controller.signal.aborted) setResult(data);
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(true);
        });
    return () => controller.abort();
  }, [url, attempt]);
  if (error)
    return (
      <div role="alert">
        {tUi('Could not load data.')}{' '}
        <Button size="sm" onClick={() => { setError(false); setAttempt((a) => a + 1); }}>
          {tUi('Retry')}
        </Button>
      </div>
    );
  if (!result) return <Skeleton className="h-52 w-full rounded-xl" />;
  const kind = result.spec.charts[0];
  const table = ['pivot', 'table'].includes(kind);
  async function exportView(format, copy) {
    const widget = ['pptx', 'docx'].includes(format) ? 'report' : kind;
    setBusy(true);
    try {
      const type = format === 'png' ? 'image/png' : 'text/plain';
      const load = async () => {
        const res = await fetch(url + '/export?' + new URLSearchParams({ format, widget }), {
          cache: 'no-store',
        });
        if (!res.ok) throw Error();
        return res.blob();
      };
      if (copy && window.ClipboardItem && navigator.clipboard?.write) {
        const bytes = load().then((blob) => blob.slice(0, blob.size, type));
        await navigator.clipboard.write([new ClipboardItem({ [type]: bytes })]);
      } else if (copy) {
        if (format !== 'csv' || !navigator.clipboard?.writeText) throw Error();
        await navigator.clipboard.writeText(await (await load()).text());
      } else {
        const href = URL.createObjectURL(await load());
        const a = document.createElement('a');
        a.href = href;
        a.download = result.spec.title + (widget === 'report' ? '' : '-' + kind) + '.' + format;
        a.click();
        setTimeout(() => URL.revokeObjectURL(href), 30000);
      }
      if (copy) notify({ title: tUi('Copied'), variant: 'success' });
    } catch {
      notify({
        title: copy ? tUi('Could not copy the report. Try downloading it.') : tUi('Export failed.'),
        variant: 'error',
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="min-w-0 space-y-3 rounded-xl border bg-card p-3 sm:p-4"
      aria-label={tUi(result.spec.title)}
    >
      <header>
        <h3 className="text-sm font-semibold">{tUi(result.spec.title)}</h3>
        <p className="text-xs text-muted-foreground">
          {tUi(visualization(kind).label)} · {reportDateLabel(result.spec, result.window)} ·{' '}
          {result.spec.timezone}
        </p>
      </header>
      {!result.rows.length ? (
        <p>{tUi('No historical records match this selection. Adjust the filters.')}</p>
      ) : kind === 'pivot' ? (
        <PivotTable result={result} />
      ) : table ? (
        <ReportTable result={result} />
      ) : (
        <>
          <ReportChart result={result} kind={kind} />
          <p className="text-xs text-muted-foreground">{tUi(chartCaption(result.spec, kind))}</p>
          <details>
            <summary className="cursor-pointer text-xs">{tUi('View report data')}</summary>
            <ReportTable result={result} />
          </details>
        </>
      )}
      {can('reports:export') && (!result.spec.dataset?.startsWith('wfm_') || can('workforce:export')) && (
        <div className="flex flex-wrap gap-1">
          {(table ? ['csv'] : ['png', 'csv']).flatMap((format) =>
            [true, false].map((copy) => (
              <Button
                type="button"
                key={format + copy}
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => exportView(format, copy)}
              >
                {copy ? <Copy /> : <Download />}
                {copy ? tUi('Copy') : tUi('Download')} {format.toUpperCase()}
              </Button>
            )),
          )}
          {['pptx','docx'].map(format => (
            <Button type="button" key={format} size="sm" variant="outline" disabled={busy}
              onClick={() => exportView(format, false)}>
              <Download />{format === 'pptx' ? 'PowerPoint' : 'Word'}
            </Button>
          ))}
        </div>
      )}
    </section>
  );
}
