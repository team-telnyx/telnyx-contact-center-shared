"use client";
import { useRef, useState } from 'react';
import { ArrowLeftRight, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useUiText } from '@/components/i18n/use-ui-text';
import { Choice, commandId, ErrorState, Feedback, Field, Pages, useCommand, useResource } from './shared';
import { Skeleton } from '@/components/ui/skeleton';

export default function ShiftTradeForm({ shift, onSubmitted }) {
  const tUi = useUiText();
  const [page, setPage] = useState(1);
  const [target, setTarget] = useState('');
  const [reason, setReason] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const retry = useRef(null);
  const query = new URLSearchParams({ unitId: shift.unitId, scheduleId: shift.scheduleId, shiftId: shift.id, page: String(page), pageSize: '100' });
  const candidates = useResource('me/trade-candidates?' + query);
  const command = useCommand();
  const options = candidates.data?.items || [];
  const candidate = options.find(item => item.shiftId === target);
  const stamp = new Intl.DateTimeFormat(tUi.locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  async function submit() {
    if (!candidate || !reason.trim() || command.busy) return;
    const payload = { kind: 'trade', unitId: shift.unitId, scheduleId: shift.scheduleId, shiftId: shift.id,
      targetAgentId: candidate.agentId, targetShiftId: candidate.shiftId, reason: reason.trim() };
    const signature = JSON.stringify(payload);
    if (retry.current?.signature !== signature) retry.current = { signature, id: commandId() };
    const request = await command.run('me/requests', { ...payload, commandId: retry.current.id });
    if (request) {
      setSubmitted(true);
      onSubmitted?.();
    }
  }

  if (submitted) return <p role="status" className="flex items-center gap-2 text-sm"><Check className="size-4 text-emerald-600" />{tUi('Trade request submitted')}</p>;
  if (candidates.loading) return <div aria-busy="true" className="space-y-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-10 w-full" /></div>;
  if (candidates.error) return <ErrorState error={candidates.error} />;
  if (!options.length) return <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{tUi('No eligible replacement shifts for this shift.')}</p>;
  return <div className="space-y-4">
    <Feedback command={command} />
    <Choice label="Eligible replacement shift" value={target} onChange={setTarget}
      options={options.map(item => ({ value: item.shiftId, label: item.agentName + ' · ' + stamp.formatRange(new Date(item.start), new Date(item.end)) }))} />
    {candidates.data.pagination.total > candidates.data.pagination.pageSize && <Pages pagination={candidates.data.pagination} onChange={n => { setTarget(''); setPage(n); }} />}
    <Field label="Reason or explanation" value={reason} onChange={setReason} maxLength={1000} />
    <p className="text-xs leading-relaxed text-muted-foreground">{tUi('Both agents must consent. The manager checks current rules again before publishing the swap.')}</p>
    <Button disabled={!candidate || !reason.trim() || command.busy} onClick={submit}><ArrowLeftRight />{tUi('Submit request')}</Button>
  </div>;
}
