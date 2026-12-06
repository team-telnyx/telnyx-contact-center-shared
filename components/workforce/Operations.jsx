"use client";

import { useState } from 'react';
import { requestPublishesSchedule } from '@/lib/wfm/request-permissions.mjs';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useUiText } from '@/components/i18n/use-ui-text';
import { Properties, useLabel, useWorkforce, amount, BASE, Choice, DataTable, date, DateRange, Empty, ErrorState, Feedback, Field, initialRange, Loading, Pages, Panel, Stat, Status, Toggle, useCommand, useResource } from './shared';
export function Requests({
  unit,
  refresh,
  onChanged,
  can
}) {
  const t = useUiText(),
    labelOf = useLabel(),
    {
      openProperties
    } = useWorkforce(),
    [page, setPage] = useState(1),
    [selected, setSelected] = useState(null),
    [reason, setReason] = useState(''),
    [coverageAck, setCoverageAck] = useState(false),
    [submittedRequestId, setSubmittedRequestId] = useState(null),
    [balance, setBalance] = useState({
      agentId: '',
      remainingMinutes: 480,
      asOf: new Date().toISOString(),
      source: 'HR',
      externalKey: ''
    }),
    root = `units/${unit.id}`,
    state = useResource(`${root}/requests?page=${page}`, refresh),
    command = useCommand(result => {
      setSelected(null);
      setReason('');
      setCoverageAck(false);
      setSubmittedRequestId(null);
      onChanged(result);
    });
  const coverageError = submittedRequestId === selected?.id && command.error?.code === 'coverage_gap' ? command.error.details : null;
  const balances = useResource(can('workforce:requests') ? `${root}/balances` : null, refresh);
  return <Panel title="Employee requests" description="Review time off, availability, preferences, trades and adherence explanations." fixed><div className="wfm-list-body flex min-h-0 flex-1 flex-col gap-4"><Feedback command={command} />{state.loading ? <Loading /> : state.error ? <ErrorState error={state.error} /> : <><DataTable rows={state.data.items} onRow={r => { setSelected(r); setCoverageAck(false); setSubmittedRequestId(null); }} columns={[{
          key: 'agent_id',
          label: 'Agent'
        }, {
          key: 'kind',
          label: 'Request'
        }, {
          key: 'status',
          label: 'Status',
          render: r => <Status>{r.status}</Status>
        }, {
          key: 'from',
          label: 'Period',
          render: r => r.data.from ? date(r.data.from) : '—'
        }, {
          key: 'reason',
          label: 'Reason',
          render: r => r.data.reason
        }]} /><Pages pagination={state.data.pagination} onChange={setPage} /></>}</div><Properties title="Request properties">{can('workforce:requests') ? <details className="space-y-4 rounded-xl border p-4"><summary className="cursor-pointer font-medium">{t('HR leave balances')}</summary>{balances.loading ? <Loading /> : balances.error ? <ErrorState error={balances.error} /> : <DataTable rows={balances.data?.items || []} columns={[{
          key: 'agent_id',
          label: 'Agent'
        }, {
          key: 'availableMinutes',
          label: 'Available minutes'
        }, {
          key: 'source',
          label: 'HR source'
        }, {
          key: 'as_of',
          label: 'As of',
          render: r => date(r.as_of)
        }]} />}<div className="grid gap-4 sm:grid-cols-2"><Choice label="Agent" value={balance.agentId} onChange={agentId => setBalance({
            ...balance,
            agentId
          })} options={unit.config.agents.map(a => a.id)} /><Field label="Remaining paid leave minutes" type="number" value={balance.remainingMinutes} onChange={remainingMinutes => setBalance({
            ...balance,
            remainingMinutes
          })} /><Field label="HR source" value={balance.source} onChange={source => setBalance({
            ...balance,
            source
          })} /><Field label="Unique HR snapshot reference" value={balance.externalKey} onChange={externalKey => setBalance({
            ...balance,
            externalKey
          })} /></div><Button disabled={!balance.agentId || !balance.externalKey || command.busy} onClick={() => command.run(`${root}/integrations/hr/balances`, {
          balances: [balance]
        })}>{t('Import balance snapshot')}</Button><p className="text-xs text-muted-foreground">{t('A snapshot represents remaining paid leave at import time. Later approvals debit paid work-plan minutes. HR integrations may supply an explicit as-of timestamp through the API.')}</p></details> : null}{selected ? <div className="space-y-3 rounded-xl border p-4"><h3 className="font-medium">{labelOf(selected.agent_id)} · {selected.kind}</h3><dl className="grid gap-2 text-sm sm:grid-cols-2">{Object.entries(selected.data).map(([key, value]) => <div key={key}><dt className="text-muted-foreground">{key}</dt><dd className="break-words">{typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd></div>)}</dl>{selected.status === 'pending' && can('workforce:requests') ? <><Field label="Decision reason" value={reason} onChange={setReason} />{coverageError ? <div className="space-y-2 rounded-xl border p-3"><p className="text-sm">{t('Coverage after approval')}: {amount(coverageError.uncoveredMinutes)} {t('uncovered agent-minutes')} · {amount(coverageError.unknownIntervals)} {t('unknown intervals')}</p><Toggle label="I reviewed and accept this coverage gap" checked={coverageAck} onChange={setCoverageAck} /></div> : null}<div className="flex gap-3"><Button disabled={!reason.trim() || command.busy || (!!coverageError && !coverageAck) || (requestPublishesSchedule(selected, 'approved') && !can('workforce:publish'))} onClick={() => { setSubmittedRequestId(selected.id); return command.run(`${root}/requests/${selected.id}/decision`, {
              acknowledgeCoverage: coverageAck,
              status: 'approved',
              reason,
              version: selected.version
            }); }}>{t('Approve')}</Button><Button variant="outline" disabled={!reason.trim() || command.busy} onClick={() => command.run(`${root}/requests/${selected.id}/decision`, {
              status: 'denied',
              reason,
              version: selected.version
            })}>{t('Decline')}</Button></div>{requestPublishesSchedule(selected, 'approved') && !can('workforce:publish') ? <p className="text-sm text-muted-foreground">{t('Publishing permission is required to approve changes to agent schedules.')}</p> : null}</> : null}</div> : null}</Properties></Panel>;
}
export function ShiftMarket({
  unit,
  refresh,
  onChanged,
  can
}) {
  const t = useUiText(),
    labelOf = useLabel(),
    {
      openProperties
    } = useWorkforce(),
    root = `units/${unit.id}`,
    [tab, setTab] = useState('rounds'),
    [selectedRound, setSelectedRound] = useState(null),
    [kind, setKind] = useState('work_plan'),
    [name, setName] = useState('Work-plan bidding'),
    [period, setPeriod] = useState(initialRange(7, true)),
    [policy, setPolicy] = useState('submission_time'),
    [quota, setQuota] = useState(1),
    [ack, setAck] = useState(false),
    [reward, setReward] = useState('Team recognition'),
    [complexOptions, setComplexOptions] = useState('[]'),
    [preview, setPreview] = useState(null),
    [page, setPage] = useState(1),
    [parseError, setParseError] = useState(null),
    [templateId, setTemplateId] = useState(''),
    [templateAgent, setTemplateAgent] = useState(''),
    [opportunityType, setOpportunityType] = useState('extra_shift');
  const state = useResource(`${root}/rounds?page=${page}`, refresh),
    command = useCommand(onChanged);
  const templates = useResource(`${root}/schedules?pageSize=100`, refresh),
    template = useResource(templateId ? `${root}/schedules/${templateId}` : null, refresh);
  const addTemplate = () => {
    try {
      const shifts = template.data.item.draft.shifts.filter(s => s.agentId === templateAgent);
      if (!shifts.length) throw Error('Choose an agent with shifts in this schedule.');
      const options = JSON.parse(complexOptions);
      options.push({
        id: crypto.randomUUID(),
        name: template.data.item.name + ' · ' + templateAgent,
        quota,
        ...(kind === 'schedule_set' ? {
          shifts
        } : opportunityType === 'vto' ? {
          type: 'vto',
          scheduleId: templateId,
          revision: template.data.item.published_revision,
          shiftId: shifts[0].id
        } : {
          type: 'extra_shift',
          shift: shifts[0]
        })
      });
      setComplexOptions(JSON.stringify(options, null, 2));
      setPeriod({
        from: template.data.item.draft.from,
        to: template.data.item.draft.to
      });
      setParseError(null);
    } catch (error) {
      setParseError(error);
    }
  };
  const create = () => {
    let options = [];
    try {
      options = kind === 'work_plan' ? unit.config.workPlans.map(p => ({
        id: p.id,
        name: p.name,
        workPlanId: p.id,
        quota
      })) : kind === 'contest' ? [] : JSON.parse(complexOptions);
      setParseError(null);
    } catch {
      setParseError(new Error('Provide a valid options array.'));
      return;
    }
    command.run(`${root}/rounds`, {
      name,
      kind,
      ...period,
      policy,
      options,
      acknowledgedFairness: ack,
      reward,
      metricIds: unit.config.engagement.metrics.map(m => m.id)
    });
  };
  return <Panel title="Shift market" description="Work-plan and schedule-set bidding, open shifts and recognition contests." actions={can('workforce:bidding') ? <Button onClick={() => {
    setTab('create');
    openProperties();
  }}>{t('Create round')}</Button> : null} fixed><div className="wfm-list-body flex min-h-0 flex-1 flex-col gap-4"><Feedback command={command} /><Tabs value={tab} onValueChange={value => {
        setTab(value);
        openProperties();
      }} className="flex min-h-0 flex-1 flex-col gap-4"><TabsList className="shrink-0 overflow-x-auto bg-card"><TabsTrigger value="rounds">{t('Rounds and opportunities')}</TabsTrigger><TabsTrigger value="create">{t('Create round')}</TabsTrigger></TabsList>{["create"].includes(tab) || tab === 'rounds' ? <div className="wfm-list-body flex min-h-0 flex-1 flex-col gap-4 overflow-hidden">{state.loading ? <Loading /> : state.error ? <ErrorState error={state.error} /> : <><DataTable rows={state.data.items} columns={[{
              key: 'name',
              label: 'Round'
            }, {
              key: 'kind',
              label: 'Type'
            }, {
              key: 'status',
              label: 'Status',
              render: r => <Status>{r.status}</Status>
            }, {
              key: 'cohort',
              label: 'Agents',
              render: r => r.data.agentIds.length
            }]} onRow={r => {
              setSelectedRound(r);
              setPreview(null);
              setTab('rounds');
            }} /><Pages pagination={state.data.pagination} onChange={setPage} /></>}{preview ? <div className="space-y-3 rounded-xl border p-4"><h3 className="font-medium">{t('Allocation preview')}</h3><DataTable rows={preview.allocations} columns={[{
              key: 'agentId',
              label: 'Agent'
            }, {
              key: 'optionId',
              label: 'Option'
            }, {
              key: 'preferenceRank',
              label: 'Preference rank'
            }]} /><p className="text-sm text-muted-foreground">{preview.unassigned.length} {t('unassigned agents')} · {preview.tieBreaker}</p>{preview.unassignedDetails?.length ? <DataTable rows={preview.unassignedDetails} columns={[{ key: 'agentId', label: 'Unassigned agent' }, { key: 'reason', label: 'Reason', render: r => t(r.reason === 'no_bid' ? 'No bid submitted' : 'No available eligible preference') }]} /> : null}</div> : null}</div> : null}<Properties title="Round properties"><TabsContent value="create" className="space-y-4 pt-4"><div className="grid gap-4 sm:grid-cols-2"><Field label="Round name" value={name} onChange={setName} /><Choice label="Round type" value={kind} onChange={setKind} options={[{
                value: 'work_plan',
                label: 'Work-plan bidding'
              }, {
                value: 'schedule_set',
                label: 'Concrete schedule-set bidding'
              }, {
                value: 'opportunity',
                label: 'Open shift opportunity'
              }, {
                value: 'contest',
                label: 'Recognition contest'
              }]} /><Choice label="Allocation order" value={policy} onChange={setPolicy} options={['submission_time', 'seniority']} /><Field label="Quota per work plan" type="number" value={quota} onChange={setQuota} /></div><DateRange value={period} onChange={setPeriod} />{kind === 'work_plan' ? <DataTable rows={unit.config.workPlans} columns={[{
              key: 'name',
              label: 'Option'
            }, {
              key: 'durationMinutes',
              label: 'Shift minutes'
            }, {
              key: 'days',
              label: 'Weekdays',
              render: r => r.days.map(d => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][d]).join(', ')
            }]} /> : kind === 'contest' ? <Field label="Approved recognition or reward" value={reward} onChange={setReward} /> : <div className="space-y-3"><p className="text-sm text-muted-foreground">{t('Concrete options use the same shift/activity schema as the schedule editor. Supply id, name, quota and shifts (schedule-set) or shift (opportunity). All assignments are validated before publication.')}</p>{kind === 'opportunity' ? <Choice label="Opportunity type" value={opportunityType} onChange={setOpportunityType} options={[{
                value: 'extra_shift',
                label: 'Extra shift'
              }, {
                value: 'vto',
                label: 'Voluntary time off (whole shift)'
              }]} /> : null}<Choice label="Schedule template" value={templateId} onChange={setTemplateId} options={(templates.data?.items || []).map(s => ({
                value: s.id,
                label: s.name
              }))} /><Choice label="Agent pattern to copy" value={templateAgent} onChange={setTemplateAgent} options={[...new Set(template.data?.item.draft.shifts.map(s => s.agentId) || [])]} /><Button variant="outline" disabled={!templateAgent || !template.data} onClick={addTemplate}>{t('Add concrete option')}</Button><Textarea aria-label="Concrete shift options" value={complexOptions} onChange={e => setComplexOptions(e.target.value)} className="min-h-56 font-mono text-xs" />{parseError ? <ErrorState error={parseError} /> : null}</div>}<Toggle label="I reviewed eligible agents, quotas, allocation order and reward fairness" checked={ack} onChange={setAck} /><Button disabled={!ack || command.busy || !can('workforce:bidding')} onClick={create}>{t('Save draft round')}</Button><p className="text-xs text-muted-foreground">{t('Open the draft when agents may submit ranked preferences. Close bidding, inspect the allocation preview, then finalize. Schedule sets create a draft requiring explicit publication.')}</p></TabsContent>{!["create"].includes(tab) ? <div className="space-y-4"><p className="text-sm text-muted-foreground">Select an object in the list to review its details. Use the tabs above the list to create or configure objects.</p>{selectedRound ? <div className="space-y-4"><h3 className="font-semibold">{selectedRound.name}</h3><Status>{selectedRound.status}</Status><p className="text-xs text-muted-foreground">{selectedRound.data.agentIds.length} eligible agents · {selectedRound.data.policy}</p><p className="text-xs text-muted-foreground">{date(selectedRound.data.from)} → {date(selectedRound.data.to)}</p></div> : null}{selectedRound ? (r => <div className="flex flex-wrap gap-2">{can('workforce:bidding') ? [...(r.status === 'draft' ? ['open'] : r.status === 'open' ? ['close'] : r.status === 'closed' ? ['preview', 'finalize'] : []), ...(['draft', 'open', 'closed'].includes(r.status) ? ['cancel'] : [])].map(action => <Button key={action} variant="outline" size="sm" disabled={command.busy} onClick={async () => {
                const result = await command.run(`${root}/rounds/${r.id}/action`, {
                  version: r.version,
                  action
                });
                if (result?.item) {
                  if (action === 'preview') setPreview(result.item);
                  else { setSelectedRound({ ...r, ...result.item }); setPreview(null); }
                }
              }}>{t(action)}</Button>) : null}</div>)(selectedRound) : null}</div> : null}</Properties></Tabs></div></Panel>;
}
export function Engagement({
  unit,
  refresh,
  onChanged,
  can
}) {
  const t = useUiText(),
    labelOf = useLabel(),
    {
      openProperties
    } = useWorkforce(),
    root = `units/${unit.id}`,
    [agentId, setAgentId] = useState(''),
    [metric, setMetric] = useState(unit.config.engagement.metrics[0]?.id || ''),
    [value, setValue] = useState(90),
    [samples, setSamples] = useState(1),
    [day, setDay] = useState(new Date().toISOString().slice(0, 10)),
    [source, setSource] = useState('Quality review'),
    [reference, setReference] = useState(''),
    state = useResource(`${root}/scorecards?pageSize=100`, refresh),
    command = useCommand(onChanged);
  return <Panel title="Engagement and scorecards" description="Evidence-based goals, sample thresholds and comparable recognition cohorts." fixed><div className="wfm-list-body flex min-h-0 flex-1 flex-col gap-4"><Feedback command={command} />{!unit.config.engagement.enabled ? <Empty title="Engagement is disabled">{t('Enable scorecards and configure metrics in Settings → Engagement.')}</Empty> : state.loading ? <Loading /> : state.error ? <ErrorState error={state.error} /> : <DataTable rows={state.data.items} columns={[{
        key: 'agentId',
        label: 'Agent'
      }, {
        key: 'score',
        label: 'Points',
        render: r => amount(r.score)
      }, {
        key: 'eligible',
        label: 'Sample complete',
        render: r => r.eligible ? t('Yes') : t('No')
      }, {
        key: 'metrics',
        label: 'Metrics',
        render: r => r.metrics.map(m => `${m.name}: ${amount(m.value)} (${m.samples})`).join(' · ')
      }]} onRow={r => setAgentId(r.agentId)} />}</div><Properties title="Metric observation">{can('workforce:engagement') ? <div className="space-y-4 rounded-xl border p-4"><h3 className="font-medium">{t('Record a metric observation')}</h3><div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"><Choice label="Agent" value={agentId} onChange={setAgentId} options={unit.config.agents.map(a => a.id)} /><Choice label="Metric" value={metric} onChange={setMetric} options={unit.config.engagement.metrics.map(m => ({
            value: m.id,
            label: m.name
          }))} /><Field label="Day" type="date" value={day} onChange={setDay} /><Field label="Measured value" type="number" value={value} onChange={setValue} /><Field label="Sample size" type="number" value={samples} onChange={setSamples} /><Field label="Evidence source" value={source} onChange={setSource} /><Field label="Unique evidence reference" value={reference} onChange={setReference} /></div><Button disabled={!agentId || !metric || !reference || command.busy} onClick={() => command.run(`${root}/metrics`, {
          observations: [{
            agentId,
            metric,
            day,
            value,
            samples,
            source,
            externalKey: reference
          }]
        })}>{t('Record observation')}</Button><p className="text-xs text-muted-foreground">{t('Repeated evidence references are deduplicated. Use the API to import batches from approved quality or training systems.')}</p></div> : null}</Properties></Panel>;
}
export function Analytics({
  unit,
  refresh,
  mode,
  can
}) {
  const t = useUiText(),
    labelOf = useLabel(),
    {
      openProperties, simulation
    } = useWorkforce(),
    [period, setPeriod] = useState(() => mode === 'intraday' && simulation?.previewPeriod ? simulation.previewPeriod : initialRange(7)),
    [applied, setApplied] = useState(period),
    [forecastId, setForecastId] = useState(null),
    [page, setPage] = useState(1),
    root = `units/${unit.id}`,
    forecasts = useResource(`${root}/forecasts?pageSize=100`, refresh),
    comparisonId = forecastId ?? forecasts.data?.items.find(f => f.summary.from < applied.to && f.summary.to > applied.from)?.id ?? '',
    query = new URLSearchParams({
      ...applied,
      page: String(page),
      ...(comparisonId ? {
        forecastId: comparisonId
      } : {})
    }),
    state = useResource(mode === 'intraday' && !forecasts.data ? null : `${root}/${mode}?${query}`, refresh);
  return <Panel title={mode === 'intraday' ? 'Intraday control' : 'Workforce reports'} description={mode === 'intraday' ? 'Compare completed traffic intervals with demand and published coverage.' : 'Review adherence, planned shrinkage and allocation fairness.'} fixed><div className="wfm-analytics"><div className="shrink-0 bg-card" data-testid="workforce-filters"><DateRange value={period} onChange={setPeriod} />{mode === 'intraday' ? <Choice label="Comparison forecast" value={comparisonId} onChange={setForecastId} options={(forecasts.data?.items || []).map(f => ({
          value: f.id,
          label: f.name
        }))} /> : null}<Button variant="outline" onClick={() => {
          setApplied(period);
          setPage(1);
        }}>{t('Apply range')}</Button></div>{state.loading || forecasts.loading ? <Loading /> : forecasts.error ? <ErrorState error={forecasts.error} /> : state.error ? <ErrorState error={state.error} /> : mode === 'intraday' ? <><div className="grid gap-3 sm:grid-cols-3"><Stat label="WAPE (%)" value={amount(state.data.report.accuracy.wape)} /><Stat label="Bias (%)" value={amount(state.data.report.accuracy.bias)} /><Stat label="Suggested demand multiplier" value={amount(state.data.report.reforecastSuggestion?.factor)} note="Review in a new forecast scenario before applying." /></div><DataTable rows={state.data.items} columns={[{
          key: 'at',
          label: 'Interval',
          render: r => date(r.at)
        }, {
          key: 'groupId',
          label: 'Workload'
        }, {
          key: 'forecast',
          label: 'Forecast'
        }, {
          key: 'actual',
          label: 'Actual'
        }, {
          key: 'required',
          label: 'Required agents'
        }, {
          key: 'scheduled',
          label: 'Scheduled agents'
        }, {
          key: 'backlog',
          label: 'Waiting backlog'
        }, {
          key: 'answered',
          label: 'Answered',
          render: r => r.service?.answered ?? '—'
        }, {
          key: 'withinTarget',
          label: 'Within service threshold',
          render: r => r.service?.withinTarget ?? '—'
        }, {
          key: 'abandoned',
          label: 'Abandoned',
          render: r => r.service?.abandoned ?? '—'
        }]} /><Pages pagination={state.data.pagination} onChange={setPage} /><p className="text-xs text-muted-foreground">{state.data.report.source} · {t('Complete through')} {date(state.data.report.completeTo)}</p></> : <><div className="grid gap-3 sm:grid-cols-3"><Stat label="Planned paid minutes" value={amount(state.data.report.plannedPaidMinutes)} /><Stat label="Planned shrinkage (%)" value={state.data.report.plannedShrinkage == null ? '—' : amount(state.data.report.plannedShrinkage * 100)} /><Stat label="Unknown telemetry (minutes)" value={amount(state.data.report.adherence.totals.unknownSeconds / 60)} /></div><DataTable rows={state.data.items} columns={[{
          key: 'agentId',
          label: 'Agent'
        }, {
          key: 'activity',
          label: 'Scheduled activity'
        }, {
          key: 'from',
          label: 'Start',
          render: r => date(r.from)
        }, {
          key: 'adherence',
          label: 'Adherence (%)',
          render: r => amount(r.adherence)
        }, {
          key: 'unknownSeconds',
          label: 'Unknown seconds',
          render: r => amount(r.unknownSeconds)
        }]} /><Pages pagination={state.data.pagination} onChange={setPage} /><p className="text-xs text-muted-foreground">{state.data.report.adherence.definition}</p>{can('workforce:export') ? <Button variant="outline" asChild><a href={BASE + `${root}/export?kind=adherence&${new URLSearchParams(applied)}`}>{t('Export adherence')}</a></Button> : null}</>}</div><Properties title="Analysis properties"><p className="text-sm text-muted-foreground">Filters and summaries stay visible while interval rows scroll. Use an overlapping forecast to compare planned demand with actual traffic.</p>{mode === 'reports' && state.data ? <><details className="space-y-3"><summary className="cursor-pointer text-sm">{t('Conformance and planned overtime')}</summary><p className="text-xs text-muted-foreground">{state.data.report.labor.definition}</p><DataTable rows={state.data.report.labor.conformance} columns={[{
            key: 'agentId',
            label: 'Agent'
          }, {
            key: 'scheduledOnQueueMinutes',
            label: 'Scheduled minutes'
          }, {
            key: 'observedOnQueueMinutes',
            label: 'Observed minutes'
          }, {
            key: 'conformance',
            label: 'Conformance (%)',
            render: r => amount(r.conformance)
          }]} /><DataTable rows={state.data.report.labor.overtime} columns={[{
            key: 'agentId',
            label: 'Agent'
          }, {
            key: 'week',
            label: 'Week'
          }, {
            key: 'plannedPaidMinutes',
            label: 'Paid minutes'
          }, {
            key: 'plannedOvertimeMinutes',
            label: 'Overtime minutes',
            render: r => amount(r.plannedOvertimeMinutes)
          }]} /></details><details><summary className="cursor-pointer text-sm">{t('Allocation fairness')}</summary><DataTable rows={state.data.report.allocationFairness} columns={[{
            key: 'name',
            label: 'Round'
          }, {
            key: 'allocated',
            label: 'Allocated'
          }, {
            key: 'unassigned',
            label: 'Unassigned'
          }, {
            key: 'firstPreference',
            label: 'First preference'
          }]} /></details></> : null}</Properties></Panel>;
}
