"use client";

import { createContext, useContext, useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconChartBar, IconUsers, IconCalendarWeek, IconDatabase, IconChecklist, IconTarget, IconClock, IconBuilding } from '@tabler/icons-react';
import { notify } from '@/components/ToastNotify';
export const WorkforceContext = createContext({ host: null, labels: {}, openProperties: () => {} });
export function useWorkforce() { return useContext(WorkforceContext); }
export function useLabel() { const { labels } = useWorkforce(); return value => labels[value] || (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(value)) ? 'Unavailable agent' : value); }
export function Properties({ title = 'Properties', description, children, actions }) {
  const { host } = useWorkforce(), t = useUiText();
  const body = <section className="wfm-properties flex h-full min-h-0 flex-col bg-card"><header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-3"><div><h2 className="text-sm font-semibold">{t(title)}</h2><p className="mt-1 text-xs text-muted-foreground">{t(description || 'Properties')}</p></div>{actions}</header><div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">{children}</div></section>;
  return host ? createPortal(body, host) : null;
}
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useUiText } from '@/components/i18n/use-ui-text';
export const BASE = '/api/contact-center/wfm/';
export async function api(path, {
  method = 'GET',
  body,
  signal
} = {}) {
  const response = await fetch(BASE + path, {
    method,
    signal,
    cache: 'no-store',
    headers: body ? {
      'Content-Type': 'application/json'
    } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error || 'Workforce request failed.'), {
    details: value.details,
    code: value.code
  });
  return value;
}
export function useResource(path, refresh = 0) {
  const [state, setState] = useState({
    path: null,
    refresh: null,
    data: null,
    error: null,
    loading: true
  });
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api(path, {
      signal: controller.signal
    }).then(data => setState({
      path,
      refresh,
      data,
      error: null,
      loading: false
    })).catch(error => {
      if (error.name !== 'AbortError') setState({
        path,
        refresh,
        data: null,
        error,
        loading: false
      });
    });
    return () => controller.abort();
  }, [path, refresh]);
  if (!path) return {
    data: null,
    error: null,
    loading: false
  };
  if (state.path !== path) return {
    data: null,
    error: null,
    loading: true
  };
  if (state.refresh !== refresh) return {
    ...state,
    loading: !state.data,
    refreshing: true
  };
  return state;
}
export function useCommand(onDone) {
  const [state, setState] = useState({
    busy: false,
    error: null,
    message: null
  });
  const run = async (path, body, method = 'POST') => {
    setState({
      busy: true,
      error: null,
      message: null
    });
    try {
      const result = await api(path, {
        method,
        body
      });
      setState({
        busy: false,
        error: null,
        message: result.job ? 'Job queued. Progress appears in Data → Jobs.' : 'Saved.'
      });
      if (method !== 'GET') notify({ title: result.job ? 'Processing started' : 'Changes saved', description: result.job ? 'Track progress in Traffic data → Jobs.' : undefined, variant: 'success' });
      onDone?.(result);
      return result;
    } catch (error) {
      notify({ title: 'Unable to complete action', description: error.message, variant: 'error' });
      setState({
        busy: false,
        error,
        message: null
      });
      return null;
    }
  };
  return {
    ...state,
    run
  };
}
export function Feedback({
  command
}) {
  const t = useUiText();
  return command.error ? <Alert variant="destructive" role="alert"><AlertDescription>{t(command.error.message)}{command.error.details && Object.keys(command.error.details).length > 0 ? <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(command.error.details, null, 2)}</pre> : null}</AlertDescription></Alert> : null;
}
export function Loading() {
  return <div aria-label="Loading Workforce" role="status" className="space-y-5 p-5"><div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-24 rounded-xl" />)}</div><Skeleton className="h-10 w-2/3" />{[0, 1, 2, 3, 4].map(i => <Skeleton key={i} className="h-12 w-full" />)}</div>;
}
export function Empty({
  title = 'No records yet',
  children
}) {
  const t = useUiText();
  return <div className="rounded-xl border border-dashed p-8 text-center"><h3 className="font-medium">{t(title)}</h3><div className="mx-auto mt-2 max-w-lg text-sm text-muted-foreground">{children}</div></div>;
}
export function ErrorState({
  error
}) {
  return <Alert variant="destructive"><AlertDescription>{error.message}</AlertDescription></Alert>;
}
export function Panel({
  title,
  description,
  actions,
  children,
  fixed = false
}) {
  const t = useUiText();
  return <section className="flex h-full min-h-0 min-w-0 flex-col rounded-2xl border bg-card shadow-sm"><header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-3 border-b px-5 py-3"><div><h2 className="text-sm font-semibold">{t(title)}</h2>{description ? <p className="mt-1 max-w-3xl text-xs text-muted-foreground">{t(description)}</p> : null}</div>{actions}</header><div className={fixed ? "wfm-fixed flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-5" : "min-h-0 flex-1 overflow-auto p-5"}>{children}</div></section>;
}
export function Field({
  label,
  value,
  onChange,
  type = 'text',
  hint,
  ...props
}) {
  const id = useId(),
    t = useUiText();
  return <div className="min-w-0 space-y-1.5"><Label htmlFor={id}>{t(label)}</Label><Input id={id} type={type} value={value ?? ''} onChange={e => onChange(type === 'number' ? e.target.value === '' ? '' : Number(e.target.value) : e.target.value)} {...props} />{hint ? <p className="text-xs text-muted-foreground">{t(hint)}</p> : null}</div>;
}
export function Choice({
  label,
  value,
  onChange,
  options,
  disabled
}) {
  const id = useId(),
    t = useUiText(), labelOf = useLabel();
  return <div className="min-w-0 space-y-1.5">{label ? <Label htmlFor={id}>{t(label)}</Label> : null}<Select value={value || '__none'} onValueChange={v => onChange(v === '__none' ? '' : v)} disabled={disabled}><SelectTrigger id={id} className="w-full min-w-0"><SelectValue placeholder={t('Select…')} /></SelectTrigger><SelectContent><SelectItem value="__none">{t('Select…')}</SelectItem>{options.map(o => typeof o === 'string' ? <SelectItem key={o} value={o}>{t(labelOf(o))}</SelectItem> : <SelectItem key={o.value} value={o.value}>{t(o.label)}</SelectItem>)}</SelectContent></Select></div>;
}
export function Toggle({
  label,
  checked,
  onChange
}) {
  const t = useUiText();
  return <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-emerald-600" checked={!!checked} onChange={e => onChange(e.target.checked)} />{t(label)}</label>;
}
export function Status({
  children
}) {
  return <Badge variant="outline" className="capitalize">{String(children || 'draft').replaceAll('_', ' ')}</Badge>;
}
const statIcons = [IconChartBar, IconUsers, IconCalendarWeek, IconDatabase, IconChecklist, IconTarget, IconClock, IconBuilding];
const statTones = ['bg-sky-500/10 text-sky-600 dark:text-sky-400','bg-violet-500/10 text-violet-600 dark:text-violet-400','bg-emerald-500/10 text-emerald-600 dark:text-emerald-400','bg-amber-500/10 text-amber-600 dark:text-amber-400'];
export function Stat({label, value, note, icon, tone}) {
  const t = useUiText(), index = /agent|fte/i.test(label) ? 1 : /schedule|published/i.test(label) ? 2 : /dataset|processing|history/i.test(label) ? 3 : /request|complete/i.test(label) ? 4 : /accuracy|wape|bias|target/i.test(label) ? 5 : /minutes|time|shrinkage/i.test(label) ? 6 : /unit/i.test(label) ? 7 : 0, Icon = icon || statIcons[index % statIcons.length];
  return <div className="min-w-0 rounded-2xl border bg-card p-4 shadow-sm"><div className={`inline-flex rounded-xl p-2.5 ${tone || statTones[index % statTones.length]}`}><Icon className="size-5" /></div><p className="mt-4 text-2xl font-semibold tracking-tight tabular-nums">{value ?? '—'}</p><p className="text-sm text-muted-foreground">{t(label)}</p>{note ? <p className="mt-2 text-xs text-muted-foreground">{t(note)}</p> : null}</div>;
}
export function DataTable({
  columns,
  rows,
  onRow,
  selected,
  fill = false,
  empty = 'No records yet'
}) {
  const t = useUiText();
  const labelOf = useLabel(), { openProperties } = useWorkforce();
  const cell = (c, r) => c.render ? c.render(r) : ['agentId', 'agent_id', 'actor_id', 'groupId'].includes(c.key) ? labelOf(r[c.key]) : String(r[c.key] ?? '—');
  return rows?.length ? <div data-testid="workforce-table-scroll" className={fill ? 'min-h-0 flex-1 overflow-auto rounded-xl border' : 'max-h-[50vh] max-w-full overflow-auto rounded-xl border'}><table className="w-full text-left text-sm"><thead className="sticky top-0 z-10 bg-muted"><tr>{columns.map(c => <th key={c.key} className="whitespace-nowrap px-3 py-3 text-xs font-medium text-muted-foreground">{t(c.label)}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={r.id || i} className={"border-t align-top hover:bg-muted/40 " + (selected === r.id ? "bg-muted/60" : "")}>{columns.map((c, index) => <td key={c.key} className="whitespace-nowrap px-3 py-3">{onRow && index === 0 ? <button type="button" className="text-left font-medium text-emerald-700 underline-offset-4 hover:underline dark:text-telnyx-green" onClick={() => { onRow(r); openProperties(); }}>{cell(c, r)}</button> : cell(c, r)}</td>)}</tr>)}</tbody></table></div> : <Empty title={empty} />;
}
export function Pages({
  pagination: pg,
  onChange
}) {
  const t = useUiText();
  return pg ? <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground"><span>{t('Page')} {pg.page} · {pg.total} {t('records')}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={pg.page <= 1} onClick={() => onChange(pg.page - 1)}>{t('Previous')}</Button><Button variant="outline" size="sm" disabled={!pg.hasMore} onClick={() => onChange(pg.page + 1)}>{t('Next')}</Button></div></div> : null;
}
export function DateRange({
  value,
  onChange
}) {
  return <div className="grid grid-cols-2 gap-3"><Field label="From (UTC)" type="datetime-local" step="900" value={value.from.slice(0, 16)} onChange={v => onChange({
      ...value,
      from: v + ':00Z'
    })} /><Field label="To (UTC, exclusive)" type="datetime-local" step="900" value={value.to.slice(0, 16)} onChange={v => onChange({
      ...value,
      to: v + ':00Z'
    })} /></div>;
}
export function initialRange(days = 7, future = false) {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  if (future) start.setUTCDate(start.getUTCDate() + 1);else start.setUTCDate(start.getUTCDate() - days);
  return {
    from: start.toISOString(),
    to: new Date(start.getTime() + days * 86400000).toISOString()
  };
}
export const amount = value => value == null ? '—' : Number(value).toLocaleString(undefined, {
  maximumFractionDigits: 1
});
export const date = value => value ? new Date(value).toLocaleString() : '';
export const commandId = () => crypto.randomUUID();

export const planningDate = (value, timezone) => value ? new Intl.DateTimeFormat('en-CA', {timeZone: timezone, year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date(value)) : '';
