"use client";

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useUiText } from '@/components/i18n/use-ui-text';
import { planningDate, Properties, useLabel, useWorkforce, amount, BASE, Choice, commandId, DataTable, DateRange, ErrorState, Feedback, Field, initialRange, Loading, Pages, Panel, Status, Toggle, useCommand, useResource } from './shared';
import { activityColors as colors } from './personal-calendar.mjs';
const activities = Object.keys(colors);
function Timeline({
  shifts,
  timezone,
  onSelect
}) {
  const labelOf = useLabel();
  return <div className="space-y-3">{shifts.slice(0, 100).map(s => <button key={s.id} type="button" onClick={() => onSelect(s)} className="block w-full rounded-xl border p-3 text-left hover:bg-muted/30"><div className="mb-2 flex flex-wrap justify-between gap-2 text-xs"><span className="font-medium">{labelOf(s.agentId)} {s.locked ? '· Locked' : ''}</span><span>{new Date(s.start).toLocaleString(undefined, {timeZone:timezone})} → {new Date(s.end).toLocaleTimeString(undefined, {timeZone:timezone})}</span></div><div className="flex h-8 overflow-hidden rounded-md">{s.activities.map((a, i) => <span key={i} title={`${a.activity} · ${labelOf(a.groupId) || ''} · ${a.start.slice(11, 16)}–${a.end.slice(11, 16)} UTC`} className="flex min-w-0 items-center justify-center overflow-hidden whitespace-nowrap px-1 text-[10px] text-white" style={{
          background: colors[a.activity],
          width: `${100 * (Date.parse(a.end) - Date.parse(a.start)) / (Date.parse(s.end) - Date.parse(s.start))}%`
        }}>{Date.parse(a.end) - Date.parse(a.start) >= 3600000 ? <span className="truncate">{a.activity === 'on_queue' ? labelOf(a.groupId).split(' · ')[0] : a.activity.replaceAll('_', ' ')}</span> : null}</span>)}</div></button>)}</div>;
}
export default function Schedules({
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
    root = 'units/' + unit.id,
    [tab, setTab] = useState('schedules'),
    [selected, setSelected] = useState(''),
    [page, setPage] = useState(1),
    [forecastId, setForecastId] = useState(''),
    [name, setName] = useState('Weekly schedule'),
    [period, setPeriod] = useState(initialRange(7, true)),
    [document, setDocument] = useState(null),
    [edited, setEdited] = useState(null),
    [ack, setAck] = useState(false),
    [day, setDay] = useState(''),
    [revision, setRevision] = useState(null),
    [revisionData, setRevisionData] = useState(null),
    [activity, setActivity] = useState('training'),
    [attendees, setAttendees] = useState([]),
    [minutes, setMinutes] = useState(30),
    [proposals, setProposals] = useState([]),
    [resourceIds, setResourceIds] = useState([]);
  const rows = useResource(`${root}/schedules?page=${page}`, refresh),
    forecasts = useResource(`${root}/forecasts?pageSize=100`, refresh),
    detail = useResource(selected ? `${root}/schedules/${selected}` : null, refresh),
    command = useCommand(onChanged);
  const current = document || detail.data?.item.draft,
    changeShift = patch => {
      const updated = {
        ...edited,
        ...patch
      };
      setEdited(updated);
      setDocument({
        ...current,
        shifts: current.shifts.map(s => s.id === updated.id ? updated : s)
      });
    };
  const load = r => {
    setTab('schedules');
    setSelected(r.id);
    setDocument(null);
    setEdited(null);
    setAck(false);
    setRevisionData(null);
  };
  const copy = () => {
    const delta = Date.parse(period.from) - Date.parse(current.from),
      move = v => new Date(Date.parse(v) + delta).toISOString();
    return {
      from: move(current.from),
      to: move(current.to),
      shifts: current.shifts.map(s => ({
        ...s,
        id: crypto.randomUUID(),
        locked: false,
        start: move(s.start),
        end: move(s.end),
        activities: s.activities.map(a => ({
          ...a,
          start: move(a.start),
          end: move(a.end)
        }))
      }))
    };
  };
  return <Panel title="Schedules" description="Generate, review and publish versioned schedules. Draft edits do not change agent calendars." actions={can('workforce:schedule') ? <Button onClick={() => {
    setTab('generate');
    openProperties();
  }}>{t('Build schedule')}</Button> : null} fixed>
    <div className="wfm-list-body flex min-h-0 flex-1 flex-col gap-4"><Feedback command={command} /><Tabs value={tab} onValueChange={value => {
        setTab(value);
        openProperties();
      }} className="flex min-h-0 flex-1 flex-col gap-4"><TabsList className="shrink-0 overflow-x-auto bg-card"><TabsTrigger value="schedules">{t('Schedules')}</TabsTrigger><TabsTrigger value="generate">{t('Generate or create')}</TabsTrigger><TabsTrigger value="activities">{t('Activities')}</TabsTrigger></TabsList>
      {["generate", "activities"].includes(tab) || tab === 'schedules' ? <div className="wfm-list-body flex min-h-0 flex-1 flex-col gap-4 overflow-hidden">{rows.loading ? <Loading /> : rows.error ? <ErrorState error={rows.error} /> : <><DataTable rows={rows.data.items} onRow={load} columns={[{
              key: 'name',
              label: 'Schedule'
            }, {
              key: 'from_at',
              label: 'Starts',
              render: r => planningDate(r.from_at, unit.timezone)
            }, {
              key: 'to_at',
              label: 'Last day',
              render: r => planningDate(new Date(Date.parse(r.to_at)-1), unit.timezone)
            }, {
              key: 'published_revision',
              label: 'Published revision',
              render: r => r.published_revision || 'Draft'
            }]} /><Pages pagination={rows.data.pagination} onChange={setPage} /></>}
        {selected ? detail.loading ? <Loading /> : detail.error ? <ErrorState error={detail.error} /> : <div className="space-y-4 rounded-xl border p-4"><div className="flex flex-wrap items-end justify-between gap-3"><div><h3 className="font-semibold">{detail.data.item.name}</h3><p className="text-xs text-muted-foreground">{t('Version')} {detail.data.item.version} · {t('Published revision')} {detail.data.item.published_revision}</p></div><Field label={"Filter day (" + unit.timezone + ")"} type="date" value={day} onChange={setDay} /></div>
          {detail.data.item.validation.valid ? <Status>{t('Hard rules satisfied')}</Status> : <div role="alert" className="space-y-2"><p className="text-sm text-destructive">{t('Resolve these conflicts before publication.')}</p><DataTable rows={detail.data.item.validation.errors} columns={[{
                key: 'agentId',
                label: 'Agent'
              }, {
                key: 'code',
                label: 'Conflict'
              }, {
                key: 'groupId',
                label: 'Workload'
              }]} /></div>}
          {detail.data.item.coverage ? <p className="text-sm text-muted-foreground">{amount(detail.data.item.coverage.uncoveredMinutes)} {t('uncovered agent-minutes')} · {detail.data.item.coverage.unknownIntervals} {t('unknown intervals')}</p> : null}<Timeline timezone={unit.timezone} shifts={current.shifts.filter(s => !day || planningDate(s.start, unit.timezone) === day)} onSelect={s => {
              setEdited(structuredClone(s));
              openProperties();
            }} />{current.shifts.length > 100 ? <p className="text-xs text-muted-foreground">{t('Filter by day to inspect more than 100 shifts.')}</p> : null}
          </div> : null}
      </div> : null}


    <Properties title="Schedule properties"><TabsContent value="generate" className="space-y-5 pt-4"><Field label="Schedule name" value={name} onChange={setName} /><Choice label="Approved forecast" value={forecastId} onChange={id => {
              setForecastId(id);
              const f = forecasts.data?.items.find(f => f.id === id);
              if (f) setPeriod({
                from: f.summary.from,
                to: f.summary.to
              });
            }} options={(forecasts.data?.items || []).filter(f => f.status === 'approved').map(f => ({
              value: f.id,
              label: f.name
            }))} /><DateRange value={period} onChange={setPeriod} /><p className="text-sm text-muted-foreground">{t('Generation respects work plans, breaks, weekly paid time, rest, availability, approved time off, routing skills and channel eligibility. Coverage gaps remain visible when staffing is insufficient.')}</p><div className="flex flex-wrap gap-3"><Button disabled={!forecastId || command.busy || !can('workforce:schedule')} onClick={() => command.run(`${root}/schedules/generate`, {
                name,
                forecastId,
                ...period,
                commandId: commandId()
              })}>{t('Generate schedule')}</Button><Button variant="outline" disabled={command.busy || !can('workforce:schedule')} onClick={() => command.run(`${root}/schedules`, {
                name,
                document: {
                  ...period,
                  shifts: []
                }
              })}>{t('Create empty draft')}</Button></div></TabsContent><TabsContent value="activities" className="space-y-4 pt-4"><Choice label="Schedule to edit" value={selected} onChange={id => load({
              id
            })} options={(rows.data?.items || []).map(s => ({
              value: s.id,
              label: s.name
            }))} /><Choice label="Activity" value={activity} onChange={setActivity} options={['training', 'meeting', 'coaching', 'break', 'meal']} /><DateRange value={period} onChange={setPeriod} /><Field label="Activity duration (minutes, for proposals)" type="number" step="15" value={minutes} onChange={setMinutes} /><div className="flex flex-wrap gap-4">{unit.config.agents.map(a => <Toggle key={a.id} label={labelOf(a.id)} checked={attendees.includes(a.id)} onChange={yes => setAttendees(yes ? [...attendees, a.id] : attendees.filter(id => id !== a.id))} />)}</div><div className="flex flex-wrap gap-4">{(unit.config.activityResources || []).map(r => <Toggle key={r.id} label={r.name} checked={resourceIds.includes(r.id)} onChange={yes => setResourceIds(yes ? [...resourceIds, r.id] : resourceIds.filter(id => id !== r.id))} />)}</div><div className="flex flex-wrap gap-3"><Button variant="outline" disabled={!detail.data || !selected || !attendees.length || command.busy || !can('workforce:schedule') || !!document} onClick={async () => {
                const result = await command.run(`${root}/schedules/${selected}/activities/propose`, {
                  version: detail.data.item.version,
                  ...period,
                  minutes,
                  activity,
                  agentIds: attendees,
                  resourceIds
                });
                if (result) setProposals(result.proposals);
              }}>{t('Suggest low-impact times')}</Button><Button disabled={!detail.data || !selected || !attendees.length || command.busy || !can('workforce:schedule') || !!document} onClick={() => command.run(`${root}/schedules/${selected}/activities`, {
                version: detail.data.item.version,
                ...period,
                activity,
                agentIds: attendees,
                resourceIds
              })}>{t('Place activity in draft')}</Button></div><DataTable rows={proposals} onRow={p => setPeriod({
              from: p.from,
              to: p.to
            })} columns={[{
              key: 'from',
              label: 'Suggested start'
            }, {
              key: 'to',
              label: 'End'
            }, {
              key: 'additionalUncoveredMinutes',
              label: 'Additional uncovered minutes'
            }, {
              key: 'unknownIntervals',
              label: 'Unknown intervals'
            }]} /><p className="text-xs text-muted-foreground">{t('Proposals rank coverage impact. Placement revalidates workforce and shared-resource constraints. Publish the draft to notify attendees.')}</p></TabsContent>{!["generate", "activities"].includes(tab) ? <div className="space-y-4"><p className="text-sm text-muted-foreground">Select an object in the list to review its details. Use the tabs above the list to create or configure objects.</p>{selected && detail.data ? <>{edited ? <div className="space-y-3 rounded-xl border bg-background p-4"><h4 className="font-medium">{t('Edit shift')} · {labelOf(edited.agentId)}</h4><Choice label="Assigned agent" value={edited.agentId} onChange={agentId => changeShift({
                  agentId
                })} options={unit.config.agents.map(a => a.id)} /><DateRange value={{
                  from: edited.start,
                  to: edited.end
                }} onChange={v => changeShift({
                  start: v.from,
                  end: v.to
                })} /><p className="text-xs text-muted-foreground">{t('Activity boundaries must cover the shift exactly. Adjust them below when changing shift times.')}</p><Button variant="outline" onClick={() => {
                  setDocument({
                    ...current,
                    shifts: current.shifts.filter(s => s.id !== edited.id)
                  });
                  setEdited(null);
                }}>{t('Remove shift from draft')}</Button><Toggle label="Locked commitment" checked={edited.locked} onChange={locked => changeShift({
                  locked
                })} />{edited.activities.map((a, i) => <div key={i} className="grid items-end gap-3 md:grid-cols-4"><Choice label="Activity" value={a.activity} onChange={activity => changeShift({
                    activities: edited.activities.map((x, j) => j === i ? {
                      ...x,
                      activity,
                      groupId: activity === 'on_queue' ? x.groupId || unit.config.groups[0]?.id : null
                    } : x)
                  })} options={activities} /><Choice label="Workload group" value={a.groupId} onChange={groupId => changeShift({
                    activities: edited.activities.map((x, j) => j === i ? {
                      ...x,
                      groupId
                    } : x)
                  })} options={unit.config.groups.map(g => ({
                    value: g.id,
                    label: g.name
                  }))} disabled={a.activity !== 'on_queue'} /><div className="md:col-span-2"><DateRange value={{
                      from: a.start,
                      to: a.end
                    }} onChange={v => changeShift({
                      activities: edited.activities.map((x, j) => j === i ? {
                        ...x,
                        start: v.from,
                        end: v.to
                      } : x)
                    })} /></div><Toggle label="Paid activity" checked={a.paid} onChange={paid => changeShift({
                    activities: edited.activities.map((x, j) => j === i ? {
                      ...x,
                      paid
                    } : x)
                  })} /><Button size="sm" variant="outline" disabled={Date.parse(a.end) - Date.parse(a.start) < 1800000} onClick={() => {
                    const split = new Date(Date.parse(a.start) + 900000).toISOString();
                    changeShift({
                      activities: edited.activities.flatMap((x, j) => j === i ? [{
                        ...x,
                        end: split
                      }, {
                        ...x,
                        id: undefined,
                        start: split
                      }] : [x])
                    });
                  }}>{t('Split after 15 minutes')}</Button></div>)}</div> : null}
          <div className="flex flex-wrap gap-3">{can('workforce:schedule') ? <><Button variant="outline" disabled={command.busy || !document} onClick={async () => {
                    const result = await command.run(`${root}/schedules/${selected}`, {
                      version: detail.data.item.version,
                      name: detail.data.item.name,
                      document,
                      unlockShiftIds: detail.data.item.draft.shifts.filter(s => s.locked && !document.shifts.find(x => x.id === s.id)?.locked).map(s => s.id)
                    }, 'PUT');
                    if (result) {
                      setDocument(null);
                      setEdited(null);
                    }
                  }}>{t('Save draft')}</Button><Button variant="outline" onClick={() => {
                    const start = current.from,
                      end = new Date(Date.parse(start) + 8 * 3600000).toISOString(),
                      shift = {
                        id: crypto.randomUUID(),
                        agentId: unit.config.agents[0]?.id || '',
                        start,
                        end,
                        activities: [{
                          start,
                          end,
                          activity: 'on_queue',
                          groupId: unit.config.groups[0]?.id,
                          paid: true
                        }],
                        locked: false
                      };
                    setDocument({
                      ...current,
                      shifts: [...current.shifts, shift]
                    });
                    setEdited(shift);
                  }} disabled={!unit.config.agents.length}>{t('Add shift')}</Button></> : null}{can('workforce:export') && detail.data.item.published_revision > 0 ? <Button asChild variant="outline"><a href={BASE + `${root}/export?kind=schedule&id=${selected}`}>{t('Export published schedule')}</a></Button> : null}</div>
          {can('workforce:publish') ? <><Toggle label="I reviewed coverage gaps and confirm this publication" checked={ack} onChange={setAck} /><Button disabled={!ack || command.busy || !!document || !detail.data.item.validation.valid} onClick={() => command.run(`${root}/schedules/${selected}/publish`, {
                  version: detail.data.item.version,
                  acknowledgeCoverage: ack
                })}>{t(unit.config.sandbox ? 'Publish sandbox revision' : 'Publish and notify agents')}</Button></> : null}
          <details className="space-y-3"><summary className="cursor-pointer text-sm">{t('Previous revisions and copy')}</summary><Choice label="Published revision" value={revision} onChange={setRevision} options={detail.data.item.revisions.map(r => ({
                  value: String(r.revision),
                  label: 'Revision ' + r.revision
                }))} /><Button variant="outline" onClick={async () => {
                  const r = await command.run(`${root}/schedules/${selected}/revisions/${revision}`, undefined, 'GET');
                  if (r) setRevisionData(r.item);
                }} disabled={!revision}>{t('View revision')}</Button>{revisionData ? <Timeline timezone={unit.timezone} shifts={revisionData.document.shifts} onSelect={() => {}} /> : null}<DateRange value={period} onChange={setPeriod} /><Button variant="outline" disabled={command.busy || !can('workforce:schedule')} onClick={() => command.run(`${root}/schedules`, {
                  name: detail.data.item.name + ' copy',
                  document: copy()
                })}>{t('Copy draft to new start date')}</Button><p className="text-xs text-muted-foreground">{t('Copy preserves elapsed UTC durations. Recheck local times across daylight-saving changes.')}</p></details>
        </> : null}</div> : null}</Properties></Tabs></div>
  </Panel>;
}
