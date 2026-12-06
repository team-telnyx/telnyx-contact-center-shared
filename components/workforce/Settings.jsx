"use client";

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useUiText } from '@/components/i18n/use-ui-text';
import { DataTable, Empty, Properties, Stat, useLabel, Choice, DateRange, Feedback, Field, Panel, Toggle, useCommand, useResource } from './shared';
const channels = ['voice', 'video', 'chat', 'email', 'sms', 'whatsapp'];
const blank = () => ({
  name: '',
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  config: {
    groups: [],
    agents: [],
    workPlans: [],
    calendar: [],
    sandbox: false,
    timeOffLimit: 5,
    engagement: {
      enabled: false,
      publicRanking: false,
      metrics: []
    }
  }
});
const time = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
const minute = s => s.split(':').reduce((a, n, i) => a + Number(n) * (i ? 1 : 60), 0);
function EditorCard({
  title,
  onRemove,
  children
}) {
  return <div className="space-y-4 rounded-xl border bg-background p-4"><div className="flex items-center justify-between"><h3 className="font-medium">{title}</h3><Button size="sm" variant="ghost" onClick={onRemove}>Remove</Button></div><div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{children}</div></div>;
}
export default function Settings({
  unit,
  onSaved,
  canConfigure,
  showUnits = false,
  units = [],
  onChooseUnit,
  onCreateUnit,
  initialTab = 'groups'
}) {
  const t = useUiText(),
    [draft, setDraft] = useState(() => unit ? structuredClone(unit) : blank()),
    [tab, setTab] = useState(showUnits ? 'organization' : initialTab),
    [selectedIndex, setSelectedIndex] = useState(0),
    labelOf = useLabel(),
    [agentId, setAgentId] = useState(''),
    [advanced, setAdvanced] = useState('');
  const catalog = useResource(canConfigure ? 'catalog' : null),
    command = useCommand(result => {
      setDraft(structuredClone(result.item));
      onSaved(result.item);
    });
  const config = draft.config,
    change = patch => setDraft({
      ...draft,
      ...patch
    }),
    patchConfig = patch => {
      const key = {
        groups: 'groups',
        agents: 'agents',
        plans: 'workPlans',
        calendar: 'calendar'
      }[tab];
      if (key && patch[key]?.length > config[key].length) setSelectedIndex(patch[key].length - 1);
      if (tab === 'engagement' && patch.engagement?.metrics?.length > config.engagement.metrics.length) setSelectedIndex(patch.engagement.metrics.length - 1);
      change({
        config: {
          ...config,
          ...patch
        }
      });
    };
  const update = (key, index, patch) => patchConfig({
      [key]: config[key].map((r, i) => i === index ? {
        ...r,
        ...patch
      } : r)
    }),
    remove = (key, index) => {
      setSelectedIndex(Math.max(0, index - 1));
      patchConfig({
        [key]: config[key].filter((_, i) => i !== index)
      });
    };
  const sample = () => setDraft({
    ...blank(),
    name: 'Omnichannel sandbox',
    config: {
      ...blank().config,
      sandbox: true,
      groups: channels.map(channel => ({
        id: channel,
        name: channel.toUpperCase() + ' support',
        channel,
        queueId: 'sample-' + channel,
        direction: 'inbound',
        skills: {},
        effortSeconds: ['voice', 'video'].includes(channel) ? 300 : 120
      })),
      workPlans: [{
        id: 'weekday',
        name: 'Weekdays 09:00–17:00',
        days: [0, 1, 2, 3, 4],
        startMinute: 540,
        durationMinutes: 480,
        startFlexMinutes: 30,
        breaks: [{
          offset: 120,
          minutes: 15,
          activity: 'break',
          paid: true
        }, {
          offset: 240,
          minutes: 30,
          activity: 'meal',
          paid: false
        }]
      }]
    }
  });
  return <Panel fixed title={showUnits ? "Planning units" : "Workforce configuration"} description="Select an object to review and edit its properties. Follow the tabs from workloads through work plans to agents." actions={showUnits && canConfigure ? <Button onClick={onCreateUnit}>New unit</Button> : null}><Tabs value={tab} onValueChange={value => {
      setTab(value);
      setSelectedIndex(0);
    }} className="flex min-h-0 flex-1 flex-col gap-4">{showUnits ? null : <TabsList className="shrink-0 overflow-x-auto bg-card"><TabsTrigger value="groups">{t('Workload groups')}</TabsTrigger><TabsTrigger value="plans">{t('Work plans')}</TabsTrigger><TabsTrigger value="agents">{t('Agents')}</TabsTrigger><TabsTrigger value="calendar">{t('Events')}</TabsTrigger><TabsTrigger value="engagement">{t('Engagement')}</TabsTrigger><TabsTrigger value="advanced">{t('Advanced')}</TabsTrigger></TabsList>}{showUnits ? <div className="flex min-h-0 flex-1 flex-col gap-4"><div className="grid grid-cols-2 gap-3"><Stat label="Planning units" value={units.length} /><Stat label="Selected timezone" value={draft.timezone} /></div><DataTable fill selected={unit?.id} rows={units} onRow={onChooseUnit} columns={[{
          key: 'name',
          label: 'Planning unit'
        }, {
          key: 'timezone',
          label: 'Timezone'
        }, {
          key: 'groups',
          label: 'Workloads',
          render: r => r.config.groups.length
        }, {
          key: 'agents',
          label: 'Agents',
          render: r => r.config.agents.length
        }, {
          key: 'sandbox',
          label: 'Mode',
          render: r => r.config.sandbox ? 'Sandbox' : 'Operational'
        }]} /><p className="text-xs text-muted-foreground">Create a unit, then configure workloads, work plans and agents in Configuration.</p></div> : <div className="flex min-h-0 flex-1 flex-col gap-4"><ConfigurationList config={config} tab={tab} selectedIndex={selectedIndex} onSelect={setSelectedIndex} catalog={catalog.data} labelOf={labelOf} /></div>}<Properties title={showUnits ? unit ? draft.name : "New planning unit" : "Configuration properties"} description={showUnits ? "Planning unit · organization and timezone" : "Select an object in the list to edit its properties"} actions={<div className="flex gap-2">{!unit ? <Button variant="outline" onClick={sample}>{t('Use sandbox template')}</Button> : null}{canConfigure ? <Button disabled={command.busy} onClick={() => command.run(unit ? 'units/' + unit.id : 'units', draft, unit ? 'PUT' : 'POST')}>{t('Save settings')}</Button> : null}</div>}><Feedback command={command} /><TabsContent value="organization" className="space-y-5 pt-4"><div className="grid max-w-3xl gap-4 sm:grid-cols-2"><Field label="Planning unit name" value={draft.name} onChange={name => change({
              name
            })} /><Field label="IANA timezone" value={draft.timezone} onChange={timezone => change({
              timezone
            })} /><Field label="Business unit" value={config.businessUnit} onChange={businessUnit => patchConfig({
              businessUnit
            })} /><Field label="Management unit" value={config.managementUnit} onChange={managementUnit => patchConfig({
              managementUnit
            })} /><Field label="Concurrent time-off allowance" type="number" value={config.timeOffLimit} onChange={timeOffLimit => patchConfig({
              timeOffLimit
            })} min="0" /><Toggle label="Sandbox — synthetic data only, no agent publication" checked={config.sandbox} onChange={sandbox => !unit && patchConfig({
              sandbox
            })} /></div><p className="text-sm text-muted-foreground">{t('Routing remains authoritative. Planning preferences never enable a channel or grant an agent new skills. Work plan times use the planning timezone; import and forecast timestamps carry UTC offsets.')}</p></TabsContent><TabsContent value="groups" className="space-y-4 pt-4">{config.groups.map((g, i) => i === selectedIndex ? <EditorCard key={g.id || i} title={g.name || t('New workload group')} onRemove={() => remove('groups', i)}>
        <Field label="Group name" value={g.name} onChange={name => update('groups', i, {
              name
            })} /><Field label="Stable group ID" value={g.id} onChange={id => update('groups', i, {
              id
            })} />{config.sandbox ? <Field label="Queue key" value={g.queueId} onChange={queueId => update('groups', i, {
              queueId
            })} /> : <Choice label="Routing queue" value={g.queueId} onChange={queueId => update('groups', i, {
              queueId
            })} options={(catalog.data?.queues || []).map(q => ({
              value: q.id,
              label: q.name
            }))} />}
        <Choice label="Channel" value={g.channel} onChange={channel => update('groups', i, {
              channel
            })} options={channels} /><Choice label="Direction" value={g.direction || 'inbound'} onChange={direction => update('groups', i, {
              direction
            })} options={['inbound', 'outbound']} /><Field label="Required language (optional)" value={g.language} onChange={language => update('groups', i, {
              language
            })} />
        <Field label="Service target (%)" type="number" value={g.target ?? 80} onChange={target => update('groups', i, {
              target
            })} /><Field label="Answer threshold (seconds)" type="number" value={g.answerSeconds ?? 20} onChange={answerSeconds => update('groups', i, {
              answerSeconds
            })} /><Field label="Deferred deadline (minutes)" type="number" value={g.deadlineMinutes ?? 240} onChange={deadlineMinutes => update('groups', i, {
              deadlineMinutes
            })} />
        <Field label="Occupancy ceiling (0–1)" type="number" step="0.01" value={g.occupancy ?? 0.85} onChange={occupancy => update('groups', i, {
              occupancy
            })} /><Field label="Residual shrinkage (0–1)" type="number" step="0.01" value={g.shrinkage ?? 0.1} onChange={shrinkage => update('groups', i, {
              shrinkage
            })} hint="Exclude breaks already in the schedule." /><Field label="Effort assumption (seconds/contact)" type="number" value={g.effortSeconds} onChange={effortSeconds => update('groups', i, {
              effortSeconds: effortSeconds === '' ? null : effortSeconds
            })} hint="Only used when measured handling or effort is missing." />
        <Field label="Channel concurrency ceiling" type="number" value={g.maxConcurrent ?? 1} onChange={maxConcurrent => update('groups', i, {
              maxConcurrent
            })} /><Field label="Initial deferred backlog" type="number" value={g.initialBacklog ?? 0} onChange={initialBacklog => update('groups', i, {
              initialBacklog
            })} /><Choice label="Service mode" value={g.mode || (['voice', 'video', 'chat'].includes(g.channel) ? 'realtime' : 'deferred')} onChange={mode => update('groups', i, {
              mode
            })} options={['realtime', 'deferred']} />
        <div className="col-span-full"><p className="mb-2 text-sm font-medium">{t('Required skills and proficiency')}</p><div className="space-y-2">{Object.entries(g.skills || {}).map(([key, level]) => <div className="flex items-end gap-2" key={key}><Field label="Skill ID" value={key} onChange={next => {
                    const skills = {
                      ...g.skills
                    };
                    delete skills[key];
                    skills[next] = level;
                    update('groups', i, {
                      skills
                    });
                  }} /><Field label="Level (1–5)" type="number" min="1" max="5" value={level} onChange={value => update('groups', i, {
                    skills: {
                      ...g.skills,
                      [key]: value
                    }
                  })} /><Button variant="ghost" onClick={() => {
                    const skills = {
                      ...g.skills
                    };
                    delete skills[key];
                    update('groups', i, {
                      skills
                    });
                  }}>{t('Remove')}</Button></div>)}<Button variant="outline" size="sm" onClick={() => update('groups', i, {
                  skills: {
                    ...g.skills,
                    ['skill-' + Object.keys(g.skills || {}).length]: 1
                  }
                })}>{t('Add skill')}</Button></div></div>
      </EditorCard> : null)}<Button variant="outline" onClick={() => patchConfig({
            groups: [...config.groups, {
              id: 'group-' + (config.groups.length + 1),
              name: 'New workload',
              queueId: '',
              channel: 'voice',
              skills: {}
            }]
          })}>{t('Add workload group')}</Button></TabsContent><TabsContent value="agents" className="space-y-4 pt-4"><div className="flex max-w-xl items-end gap-3"><div className="flex-1"><Choice label="Agent" value={agentId} onChange={setAgentId} options={(catalog.data?.agents || []).filter(a => !config.agents.some(x => x.id === a.id)).map(a => ({
                value: a.id,
                label: a.name
              }))} /></div><Button disabled={!agentId} variant="outline" onClick={() => {
              patchConfig({
                agents: [...config.agents, {
                  id: agentId,
                  workPlanId: config.workPlans[0]?.id || null,
                  preferredChannels: [],
                  availability: [],
                  maxWeeklyMinutes: 2400,
                  regularWeeklyMinutes: 2400,
                  minRestMinutes: 660,
                  maxConsecutiveDays: 5,
                  preferredStart: 540
                }]
              });
              setAgentId('');
            }}>{t('Add agent')}</Button></div>{config.agents.map((a, i) => i === selectedIndex ? <EditorCard key={a.id} title={catalog.data?.agents.find(x => x.id === a.id)?.name || labelOf(a.id)} onRemove={() => remove('agents', i)}><Choice label="Work plan" value={a.workPlanId} onChange={workPlanId => update('agents', i, {
              workPlanId
            })} options={config.workPlans.map(p => ({
              value: p.id,
              label: p.name
            }))} /><Field label="Site ID (optional)" value={a.siteId} onChange={siteId => update('agents', i, {
              siteId
            })} /><Field label="Vendor ID (optional)" value={a.vendorId} onChange={vendorId => update('agents', i, {
              vendorId
            })} /><Field label="Rotation plan IDs (comma-separated)" value={(a.rotationPlanIds || []).join(',')} onChange={v => update('agents', i, {
              rotationPlanIds: v.split(',').map(s => s.trim()).filter(Boolean)
            })} /><Field label="Rotation anchor (local date)" type="date" value={a.rotationAnchor || '2026-01-05'} onChange={rotationAnchor => update('agents', i, {
              rotationAnchor
            })} />{a.workPlanAssignments?.length ? <div className="col-span-full space-y-2"><h4 className="text-sm font-medium">{t('Dated work-plan assignments')}</h4><p className="text-xs text-muted-foreground">{t('Bidding assignments apply to shifts starting within the shown period. The default plan or rotation resumes afterwards.')}</p><DataTable rows={a.workPlanAssignments} columns={[{ key: 'workPlanId', label: 'Work plan', render: assignment => config.workPlans.find(p => p.id === assignment.workPlanId)?.name || assignment.workPlanId }, { key: 'from', label: 'From (UTC)' }, { key: 'to', label: 'To (UTC, exclusive)' }]} /></div> : null}<Field label="Contract weekly paid minutes" type="number" min="0" max="10080" step="15" value={a.regularWeeklyMinutes ?? a.maxWeeklyMinutes} hint="Contract hours used in capacity planning. Keep this at or below the weekly limit." onChange={regularWeeklyMinutes => update('agents', i, {
              regularWeeklyMinutes
            })} /><Field label="Maximum weekly paid minutes" type="number" min="0" max="10080" step="15" value={a.maxWeeklyMinutes} hint="Scheduling limit, including any allowed overtime." onChange={maxWeeklyMinutes => update('agents', i, {
              maxWeeklyMinutes
            })} /><Field label="Minimum rest (minutes)" type="number" value={a.minRestMinutes} onChange={minRestMinutes => update('agents', i, {
              minRestMinutes
            })} /><Field label="Maximum consecutive days" type="number" value={a.maxConsecutiveDays} onChange={maxConsecutiveDays => update('agents', i, {
              maxConsecutiveDays
            })} /><Field label="Preferred start" type="time" step="900" value={time(a.preferredStart)} onChange={v => update('agents', i, {
              preferredStart: minute(v)
            })} /><Field label="Hire date (seniority)" type="date" value={a.hiredAt?.slice(0, 10) || ''} onChange={v => update('agents', i, {
              hiredAt: v ? v + 'T00:00:00Z' : null
            })} /><div className="col-span-full flex flex-wrap gap-4">{channels.map(channel => <Toggle key={channel} label={channel} checked={a.preferredChannels.includes(channel)} onChange={yes => update('agents', i, {
                preferredChannels: yes ? [...a.preferredChannels, channel] : a.preferredChannels.filter(c => c !== channel)
              })} />)}</div></EditorCard> : null)}</TabsContent><TabsContent value="plans" className="space-y-4 pt-4">{config.workPlans.map((p, i) => i === selectedIndex ? <EditorCard key={p.id} title={p.name} onRemove={() => remove('workPlans', i)}><Field label="Plan name" value={p.name} onChange={name => update('workPlans', i, {
              name
            })} /><Field label="Start time" type="time" step="900" value={time(p.startMinute)} onChange={v => update('workPlans', i, {
              startMinute: minute(v)
            })} /><Field label="Shift duration (minutes)" type="number" step="15" value={p.durationMinutes} onChange={durationMinutes => update('workPlans', i, {
              durationMinutes
            })} /><Field label="Start flexibility (± minutes)" type="number" step="15" value={p.startFlexMinutes} onChange={startFlexMinutes => update('workPlans', i, {
              startFlexMinutes
            })} /><div className="col-span-full flex flex-wrap gap-4">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day, index) => <Toggle key={day} label={day} checked={p.days.includes(index)} onChange={yes => update('workPlans', i, {
                days: yes ? [...p.days, index] : p.days.filter(d => d !== index)
              })} />)}</div><div className="col-span-full space-y-3">{p.breaks.map((b, j) => <div className="grid items-end gap-3 sm:grid-cols-4" key={j}><Field label="Offset from shift start" type="number" step="15" value={b.offset} onChange={offset => update('workPlans', i, {
                  breaks: p.breaks.map((x, k) => k === j ? {
                    ...x,
                    offset
                  } : x)
                })} /><Field label="Duration (minutes)" type="number" step="15" value={b.minutes} onChange={minutes => update('workPlans', i, {
                  breaks: p.breaks.map((x, k) => k === j ? {
                    ...x,
                    minutes
                  } : x)
                })} /><Choice label="Activity" value={b.activity} onChange={activity => update('workPlans', i, {
                  breaks: p.breaks.map((x, k) => k === j ? {
                    ...x,
                    activity
                  } : x)
                })} options={['break', 'meal', 'training', 'meeting', 'coaching', 'unavailable']} /><div className="flex items-center gap-2"><Toggle label="Paid" checked={b.paid} onChange={paid => update('workPlans', i, {
                    breaks: p.breaks.map((x, k) => k === j ? {
                      ...x,
                      paid
                    } : x)
                  })} /><Button size="sm" variant="ghost" onClick={() => update('workPlans', i, {
                    breaks: p.breaks.filter((_, k) => k !== j)
                  })}>{t('Remove')}</Button></div></div>)}<Button variant="outline" size="sm" onClick={() => update('workPlans', i, {
                breaks: [...p.breaks, {
                  offset: 120,
                  minutes: 15,
                  activity: 'break',
                  paid: true
                }]
              })}>{t('Add break or activity')}</Button></div></EditorCard> : null)}<Button variant="outline" onClick={() => patchConfig({
            workPlans: [...config.workPlans, {
              id: 'plan-' + crypto.randomUUID().slice(0, 8),
              name: 'New work plan',
              days: [0, 1, 2, 3, 4],
              startMinute: 540,
              durationMinutes: 480,
              startFlexMinutes: 0,
              breaks: []
            }]
          })}>{t('Add work plan')}</Button></TabsContent><TabsContent value="calendar" className="space-y-4 pt-4">{config.calendar.map((e, i) => i === selectedIndex ? <EditorCard key={i} title={e.reason} onRemove={() => remove('calendar', i)}><div className="sm:col-span-2"><DateRange value={e} onChange={v => update('calendar', i, v)} /></div><Field label="Volume multiplier" type="number" step="0.1" value={e.factor} onChange={factor => update('calendar', i, {
              factor
            })} /><Field label="Reason" value={e.reason} onChange={reason => update('calendar', i, {
              reason
            })} /></EditorCard> : null)}<Button variant="outline" onClick={() => patchConfig({
            calendar: [...config.calendar, {
              from: new Date(new Date().setUTCHours(0, 0, 0, 0)).toISOString(),
              to: new Date(new Date().setUTCHours(24, 0, 0, 0)).toISOString(),
              factor: 1,
              reason: 'Event'
            }]
          })}>{t('Add event')}</Button></TabsContent><TabsContent value="engagement" className="space-y-4 pt-4"><Toggle label="Enable scorecards and recognition" checked={config.engagement.enabled} onChange={enabled => patchConfig({
            engagement: {
              ...config.engagement,
              enabled
            }
          })} /><Toggle label="Allow optional public leaderboard participation" checked={config.engagement.publicRanking} onChange={publicRanking => patchConfig({
            engagement: {
              ...config.engagement,
              publicRanking
            }
          })} /><p className="text-sm text-muted-foreground">{t('Agents see their own scorecards. Contest cohorts and sample thresholds are reviewed before opening. Rewards are recognition records; fulfillment remains a supervised process.')}</p>{config.engagement.metrics.map((m, i) => i === selectedIndex ? <EditorCard key={m.id} title={m.name} onRemove={() => patchConfig({
            engagement: {
              ...config.engagement,
              metrics: config.engagement.metrics.filter((_, j) => j !== i)
            }
          })}>{['id', 'name', 'target', 'weight', 'minimumSamples'].map(key => <Field key={key} label={key} type={['target', 'weight', 'minimumSamples'].includes(key) ? 'number' : 'text'} value={m[key]} onChange={value => patchConfig({
              engagement: {
                ...config.engagement,
                metrics: config.engagement.metrics.map((x, j) => j === i ? {
                  ...x,
                  [key]: value
                } : x)
              }
            })} />)}</EditorCard> : null)}<Button variant="outline" onClick={() => patchConfig({
            engagement: {
              ...config.engagement,
              metrics: [...config.engagement.metrics, {
                id: 'quality-' + config.engagement.metrics.length,
                name: 'Quality score',
                target: 90,
                weight: 1,
                direction: 'higher',
                minimumSamples: 5
              }]
            }
          })}>{t('Add metric')}</Button></TabsContent><TabsContent value="advanced" className="space-y-3 pt-4"><p className="text-sm text-muted-foreground">{t('Bulk configuration for availability windows and activity-to-status mappings. Loading this editor does not save changes.')}</p><Button variant="outline" onClick={() => setAdvanced(JSON.stringify(config, null, 2))}>{t('Load configuration')}</Button><Textarea aria-label="Advanced Workforce configuration" className="min-h-96 font-mono text-xs" value={advanced} onChange={e => setAdvanced(e.target.value)} /><Button variant="outline" onClick={() => {
            try {
              const next = JSON.parse(advanced);
              if (!Array.isArray(next.groups) || !Array.isArray(next.agents) || !Array.isArray(next.workPlans)) throw Error();
              patchConfig(next);
              setAdvanced('');
            } catch {
              setAdvanced('Invalid configuration. Use Load configuration to restore the editor.');
            }
          }}>{t('Apply to draft')}</Button></TabsContent></Properties></Tabs></Panel>;
}
function ConfigurationList({
  config,
  tab,
  selectedIndex,
  onSelect,
  catalog,
  labelOf
}) {
  const key = {
    groups: 'groups',
    agents: 'agents',
    plans: 'workPlans',
    calendar: 'calendar'
  }[tab];
  const items = tab === 'engagement' ? config.engagement.metrics : key ? config[key] : [{
    id: 'advanced',
    name: 'Availability, resources and state mappings'
  }];
  const rows = items.map((item, index) => ({
    ...item,
    index,
    id: item.id || String(index),
    name: tab === 'agents' ? catalog?.agents.find(a => a.id === item.id)?.name || labelOf(item.id) : item.name || item.reason || 'New object'
  }));
  const details = row => tab === 'groups' ? row.channel + ' · ' + (row.mode || 'realtime') : tab === 'agents' ? config.workPlans.find(p => p.id === row.workPlanId)?.name || 'Assign a work plan' : tab === 'plans' ? time(row.startMinute) + ' · ' + row.durationMinutes + ' minutes' : tab === 'calendar' ? row.from?.slice(0, 10) + ' → ' + row.to?.slice(0, 10) : tab === 'engagement' ? 'Target ' + row.target + ' · minimum ' + row.minimumSamples + ' samples' : 'Bulk configuration';
  return <><DataTable fill selected={rows[selectedIndex]?.id} rows={rows} onRow={r => onSelect(r.index)} columns={[{
      key: 'name',
      label: 'Object'
    }, {
      key: 'details',
      label: 'Configuration',
      render: details
    }, {
      key: 'rules',
      label: 'Planning rules',
      render: r => tab === 'groups' ? 'SLA ' + (r.target ?? 80) + '% · concurrency ' + (r.maxConcurrent ?? 1) : tab === 'agents' ? r.maxWeeklyMinutes / 60 + ' h/week · ' + (r.preferredChannels || []).join(', ') : tab === 'plans' ? (r.days || []).length + ' days · ' + (r.breaks || []).length + ' breaks' : 'Configured'
    }]} empty="No objects configured" /><p className="text-xs text-muted-foreground">Use Properties to add or edit an object, then save settings. Changes stay in the draft until saved.</p></>;
}
