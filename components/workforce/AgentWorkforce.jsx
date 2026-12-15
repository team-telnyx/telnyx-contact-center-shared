"use client";

import { useState } from 'react';
import { AgentPageHeader, AgentPageShell } from '@/components/contact-center/WorkspacePageLayout';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useUiText } from '@/components/i18n/use-ui-text';
import { useAuth } from '@/components/auth-provider';
import PersonalScheduleCalendar from './PersonalScheduleCalendar';
import ShiftTradeForm from './ShiftTradeForm';
import { usePublishedSchedule } from './use-published-schedule';
import { amount, Choice, commandId, DataTable, date, DateRange, Empty, ErrorState, Feedback, Field, initialRange, Loading, Pages, Stat, Status, Toggle, useCommand, useResource } from './shared';
function RankedBid({
  round,
  onChanged
}) {
  const t = useUiText(),
    [ranked, setRanked] = useState(round.bid?.preferences || round.data.options.map(o => o.id)),
    command = useCommand(onChanged);
  const move = (index, delta) => {
    const next = [...ranked];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    setRanked(next);
  };
  return <div className="space-y-3 rounded-xl border p-4"><h3 className="font-semibold">{round.name}</h3><p className="text-xs text-muted-foreground">{t('Allocation order')}: {round.data.policy} · {t('Tie breaker: stable agent ID')}</p><Feedback command={command} />{ranked.map((id, i) => <div key={id} className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm"><span>{i + 1}. {round.data.options.find(o => o.id === id)?.name}</span><div className="flex gap-2"><Button variant="outline" size="sm" disabled={i === 0 || round.status !== 'open'} aria-label={'Move preference ' + (i + 1) + ' up'} onClick={() => move(i, -1)}>↑</Button><Button variant="outline" size="sm" disabled={i === ranked.length - 1 || round.status !== 'open'} aria-label={'Move preference ' + (i + 1) + ' down'} onClick={() => move(i, 1)}>↓</Button></div></div>)}{round.status === 'open' ? <Button disabled={command.busy} onClick={() => command.run(`me/rounds/${round.id}/bid`, {
      unitId: round.unit_id,
      preferences: ranked,
      version: round.bid?.version || 0
    })}>{t('Submit ranked preferences')}</Button> : <p className="text-sm">{round.allocation ? t('Allocated option') + ': ' + round.allocation.optionId : t('No allocation yet')}</p>}</div>;
}
export default function AgentWorkforce() {
  const t = useUiText(),
    {
      loaded,
      user
    } = useAuth(),
    [refresh, setRefresh] = useState(0),
    [tab, setTab] = useState('schedule'),
    [period, setPeriod] = useState(initialRange(14, true)),
    [day, setDay] = useState(() => new Date()),
    [selected, setSelected] = useState(''),
    [kind, setKind] = useState('time_off'),
    [reason, setReason] = useState(''),
    [preferredStart, setPreferredStart] = useState(540),
    [tradeKey, setTradeKey] = useState(''),
    [publicName, setPublicName] = useState(''),
    [publicOptIn, setPublicOptIn] = useState(null),
    [notificationCursor, setNotificationCursor] = useState('0'),
    [requestPage, setRequestPage] = useState(1),
    [requestRefresh, setRequestRefresh] = useState(0),
    [roundPage, setRoundPage] = useState(1);
  const units = useResource(loaded ? 'me/units?pageSize=100' : null, refresh),
    unit = units.data?.items.find(u => u.id === selected) || units.data?.items[0],
    schedule = usePublishedSchedule(loaded && units.data ? user?.id : null, day, refresh, unit?.id),
    requests = useResource(loaded && tab === 'requests' ? 'me/requests?page=' + requestPage : null, refresh + requestRefresh),
    rounds = useResource(loaded ? 'me/rounds?page=' + roundPage : null, refresh),
    notifications = useResource(loaded ? 'me/notifications?after=' + notificationCursor : null, refresh),
    scorecards = useResource(unit ? 'me/scorecards?unitId=' + unit.id : null, refresh),
    balances = useResource(unit ? 'me/balances?unitId=' + unit.id : null, refresh),
    rankingPreferences = useResource(unit ? 'me/engagement/preferences?unitId=' + unit.id : null, refresh),
    leaderboard = useResource(unit ? 'me/leaderboard?unitId=' + unit.id : null, refresh),
    command = useCommand(() => setRefresh(r => r + 1));
  const tradeShifts = (schedule.shifts || []).filter(s => s.id && !s.locked && Date.parse(s.start) > schedule.asOf);
  const tradeShift = tradeShifts.find(s => s.key === tradeKey);
  return <AgentPageShell className="bg-background">
    <AgentPageHeader title={t('My Workforce')} actionsClassName="min-w-0 max-w-full flex-nowrap items-end" actions={<>
      {units.loading ? <Skeleton className="h-9 w-48" /> : unit && <div className="w-48 min-w-0">
        <Choice label="Planning unit" value={unit.id} onChange={id => {
          setSelected(id); setPublicName(''); setPublicOptIn(null); setTradeKey('');
        }} options={units.data.items.map(u => ({ value: u.id, label: u.name }))} />
      </div>}
      <Button variant="outline" size="sm" onClick={() => setRefresh(r => r + 1)}>{t('Refresh')}</Button>
    </>} />
    <div className="min-h-0 flex-1 p-3"><div className="h-full overflow-y-auto rounded-2xl border bg-card px-3 pb-4 sm:px-5">
      <Feedback command={command} />
      {units.error ? <ErrorState error={units.error} /> : units.data && !unit && <Empty title="No planning unit assigned">{t('Your Workforce Manager will assign a planning unit before you submit requests.')}</Empty>}
      <Tabs value={tab} onValueChange={setTab}><TabsList className="sticky top-0 z-20 bg-card pt-3"><TabsTrigger value="schedule">{t('My schedule')}</TabsTrigger><TabsTrigger value="requests">{t('Requests')}</TabsTrigger><TabsTrigger value="market">{t('Shift market')}</TabsTrigger><TabsTrigger value="scorecards">{t('Scorecards')}</TabsTrigger><TabsTrigger value="changes">{t('Changes')}</TabsTrigger></TabsList>
      <TabsContent value="schedule" className="pt-3">{units.loading && <Loading />}{units.data && <PersonalScheduleCalendar key={unit?.id || user?.id}
        day={day} onDay={setDay} schedule={schedule} units={units.data.items} unitId={unit?.id} onRefresh={() => setRefresh(r => r + 1)} />}</TabsContent>
      <TabsContent value="requests" className="space-y-5 pt-4">{balances.data?.items.map(b => <Stat key={b.id} label="Available paid leave (hours)" value={amount(b.availableMinutes / 60)} note={b.source} />)}{unit ? <div className="space-y-4 rounded-xl border p-4"><Choice label="Request type" value={kind} onChange={setKind} options={[{
                  value: 'time_off',
                  label: 'Time off'
                }, {
                  value: 'availability',
                  label: 'Availability window'
                }, {
                  value: 'preference',
                  label: 'Preferred start'
                }, {
                  value: 'trade',
                  label: 'Whole-shift trade'
                }, {
                  value: 'explanation',
                  label: 'Adherence explanation'
                }]} />{['time_off', 'availability', 'explanation'].includes(kind) ? <DateRange value={period} onChange={setPeriod} /> : kind === 'preference' ? <Field label="Preferred start (minutes after midnight)" type="number" value={preferredStart} onChange={setPreferredStart} /> : <div className="space-y-3">
                    {schedule.loading ? <Loading /> : schedule.error ? <ErrorState error={schedule.error} /> : <>
                      <Choice label="My published shift" value={tradeKey} onChange={setTradeKey} options={tradeShifts.map(s => ({
                        value: s.key, label: date(s.start) + ' → ' + date(s.end)
                      }))} />
                      <Button variant="outline" size="sm" onClick={() => setTab('schedule')}>{t('Calendar')}</Button>
                      {tradeShift && <ShiftTradeForm key={tradeShift.key} shift={tradeShift} onSubmitted={() => setRequestRefresh(r => r + 1)} />}
                    </>}
                  </div>}{kind !== 'trade' && <><Field label="Reason or explanation" value={reason} onChange={setReason} /><Button disabled={!reason.trim() || command.busy} onClick={() => command.run('me/requests', {
                  unitId: unit.id,
                  kind,
                  ...period,
                  reason,
                  commandId: commandId(),
                  preferredStart,
                  preferredChannels: unit.agent.preferredChannels,
                  activity: 'on_queue'
                })}>{t('Submit request')}</Button></>}</div> : null}{requests.loading ? <Loading /> : requests.error ? <ErrorState error={requests.error} /> : requests.data ? <><DataTable rows={requests.data.items} columns={[{
                  key: 'kind',
                  label: 'Request'
                }, {
                  key: 'status',
                  label: 'Status',
                  render: r => <Status>{r.status}</Status>
                }, {
                  key: 'reason',
                  label: 'Reason',
                  render: r => r.decision?.reason || r.data.reason
                }, {
                  key: 'action',
                  label: 'Actions',
                  render: r => r.status === 'pending' ? <div className="flex flex-wrap gap-2">{r.agent_id === String(user?.id) ? <Button size="sm" variant="outline" disabled={command.busy} onClick={() => command.run(`me/requests/${r.id}/action`, {
                      version: r.version,
                      action: 'cancel'
                    })}>{t('Cancel')}</Button> : null}{r.kind === 'trade' && !r.data.consented && r.data.targetAgentId === String(user?.id) ? <Button size="sm" variant="outline" disabled={command.busy} onClick={() => command.run(`me/requests/${r.id}/action`, {
                      version: r.version,
                      action: 'consent'
                    })}>{t('Accept trade')}</Button> : null}</div> : null
                }]} /><Pages pagination={requests.data.pagination} onChange={setRequestPage} /></> : null}</TabsContent>
      <TabsContent value="market" className="space-y-4 pt-4">{rounds.loading ? <Loading /> : rounds.error ? <ErrorState error={rounds.error} /> : rounds.data?.items.length ? rounds.data.items.map(r => ['work_plan', 'schedule_set'].includes(r.kind) ? <RankedBid key={r.id + ':' + (r.bid?.version || 0)} round={r} onChanged={() => setRefresh(v => v + 1)} /> : <div key={r.id} className="space-y-3 rounded-xl border p-4"><h3 className="font-semibold">{r.name}</h3><Status>{r.status}</Status>{r.recognition ? <p>{r.recognition}</p> : null}{r.kind === 'opportunity' ? r.data.options.map(o => <div key={o.id} className="flex items-center justify-between gap-3"><span>{o.name} · {o.quota} {t('places')}</span><Button size="sm" variant="outline" disabled={r.status !== 'open' || o.quota < 1 || command.busy} onClick={() => command.run('me/requests', {
                    unitId: r.unit_id,
                    kind: 'opportunity',
                    roundId: r.id,
                    optionId: o.id,
                    reason: 'Volunteer for open shift',
                    commandId: commandId()
                  })}>{t('Volunteer')}</Button></div>) : <p className="text-sm text-muted-foreground">{r.data.reward}</p>}</div>) : <Empty title="No open rounds or opportunities" />}<Pages pagination={rounds.data?.pagination} onChange={setRoundPage} /></TabsContent>
      <TabsContent value="scorecards" className="space-y-4 pt-4">{rankingPreferences.data?.item.enabled ? <div className="space-y-3 rounded-xl border p-4"><Field label="Public display name" value={publicName || rankingPreferences.data.item.displayName} onChange={setPublicName} /><Toggle label="Show my score in the optional leaderboard" checked={publicOptIn ?? rankingPreferences.data.item.optIn} onChange={setPublicOptIn} /><Button disabled={command.busy} onClick={() => command.run('me/engagement/preferences', {
                  unitId: unit.id,
                  version: rankingPreferences.data.item.version,
                  optIn: publicOptIn ?? rankingPreferences.data.item.optIn,
                  displayName: publicName || rankingPreferences.data.item.displayName
                })}>{t('Save ranking preference')}</Button><DataTable rows={leaderboard.data?.items || []} columns={[{
                  key: 'rank',
                  label: 'Rank'
                }, {
                  key: 'displayName',
                  label: 'Participant'
                }, {
                  key: 'score',
                  label: 'Points'
                }]} /></div> : null}{scorecards.loading ? <Loading /> : scorecards.error ? <ErrorState error={scorecards.error} /> : scorecards.data?.items.map(card => <div key={card.agentId} className="space-y-4"><p className="text-xl font-semibold">{t('My points')}: {amount(card.score)}</p><DataTable rows={card.metrics} columns={[{
                  key: 'name',
                  label: 'Goal'
                }, {
                  key: 'value',
                  label: 'Result',
                  render: r => amount(r.value)
                }, {
                  key: 'target',
                  label: 'Target'
                }, {
                  key: 'samples',
                  label: 'Sample size'
                }, {
                  key: 'points',
                  label: 'Points',
                  render: r => amount(r.points)
                }]} /></div>)}</TabsContent>
      <TabsContent value="changes" className="space-y-4 pt-4">{notifications.loading ? <Loading /> : notifications.error ? <ErrorState error={notifications.error} /> : notifications.data ? <DataTable rows={notifications.data.items} columns={[{
                key: 'kind',
                label: 'Change'
              }, {
                key: 'created_at',
                label: 'Time',
                render: r => date(r.created_at)
              }, {
                key: 'data',
                label: 'Details',
                render: r => r.data.reason || r.data.name || 'Revision ' + (r.data.revision || '')
              }, {
                key: 'ack',
                label: 'Acknowledgement',
                render: r => r.acknowledged_at ? <Status>{t('Acknowledged')}</Status> : <Button size="sm" variant="outline" disabled={command.busy} onClick={() => command.run(`me/notifications/${r.id}/acknowledge`, {})}>{t('Acknowledge')}</Button>
              }]} /> : null}{notifications.data?.hasMore ? <Button variant="outline" onClick={() => setNotificationCursor(notifications.data.nextCursor)}>{t('More changes')}</Button> : null}</TabsContent>
    </Tabs></div></div></AgentPageShell>;
}
