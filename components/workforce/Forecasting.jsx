"use client";

import { useState } from 'react';
import { ResponsiveContainer, LineChart, CartesianGrid, XAxis, YAxis, Tooltip, Line, Legend } from 'recharts';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useUiText } from '@/components/i18n/use-ui-text';
import { sourcePrecedence } from './forecast-input.mjs';
import { planningDate, Properties, useLabel, useWorkforce, amount, BASE, Choice, commandId, DataTable, DateRange, ErrorState, Feedback, Field, initialRange, Loading, Pages, Panel, Stat, Status, Toggle, useCommand, useResource } from './shared';
export function ForecastChart({
  rows
}) {
  return <div className="h-64 min-w-0 w-full" aria-label="Forecast interval chart"><ResponsiveContainer width="100%" height="100%" minWidth={0}><LineChart data={rows}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="at" tickFormatter={v => v.slice(11, 16)} minTickGap={40} /><YAxis /><Tooltip labelFormatter={v => new Date(v).toLocaleString()} /><Legend /><Line name="Forecast contacts" dataKey="offered" stroke="#0f9f75" dot={false} connectNulls={false} /><Line name="Rostered agents" dataKey="rostered" stroke="#6366f1" dot={false} connectNulls={false} /></LineChart></ResponsiveContainer></div>;
}
export default function Forecasting({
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
    [tab, setTab] = useState('forecasts'),
    [selected, setSelected] = useState(''),
    [page, setPage] = useState(1),
    [intervalPage, setIntervalPage] = useState(1),
    [group, setGroup] = useState(unit.config.groups[0]?.id || ''),
    [checked, setChecked] = useState([]),
    [period, setPeriod] = useState(initialRange(14, true)),
    [name, setName] = useState('Weekly forecast'),
    [method, setMethod] = useState('auto'),
    [ack, setAck] = useState(false),
    [factor, setFactor] = useState(1),
    [reason, setReason] = useState(''),
    [precedence, setPrecedence] = useState(''),
    [capacity, setCapacity] = useState(null),
    [growth, setGrowth] = useState(0),
    [attrition, setAttrition] = useState(0),
    [weeks, setWeeks] = useState(26);
  const rows = useResource(`${root}/forecasts?page=${page}`, refresh),
    datasets = useResource(`${root}/datasets?pageSize=100`, refresh),
    detail = useResource(selected ? `${root}/forecasts/${selected}?pageSize=96&page=${intervalPage}&groupId=${encodeURIComponent(group)}` : null, refresh),
    command = useCommand(onChanged);
  const create = () => command.run(`${root}/forecasts`, {
    commandId: commandId(),
    name,
    ...period,
    method,
    datasetIds: checked,
    adjustments: factor !== 1 ? [{
      ...period,
      volume: factor,
      reason
    }] : [],
    precedence: sourcePrecedence((datasets.data?.items || []).find(d => d.id === precedence && checked.includes(d.id)))
  });
  return <Panel title="Forecasting" description="Build demand and effort forecasts from committed history or an imported forecast." actions={can('workforce:forecast') ? <Button onClick={() => {
    setTab('create');
    openProperties();
  }}>{t('New forecast')}</Button> : null} fixed>
    <div className="wfm-list-body flex min-h-0 flex-1 flex-col gap-4"><Feedback command={command} /><Tabs value={tab} onValueChange={value => {
        setTab(value);
        openProperties();
      }} className="flex min-h-0 flex-1 flex-col gap-4"><TabsList className="shrink-0 overflow-x-auto bg-card"><TabsTrigger value="forecasts">{t('Forecasts')}</TabsTrigger><TabsTrigger value="create">{t('Create scenario')}</TabsTrigger><TabsTrigger value="capacity">{t('Capacity outlook')}</TabsTrigger></TabsList>
      {["create", "capacity"].includes(tab) || tab === 'forecasts' ? <div className="wfm-list-body flex min-h-0 flex-1 flex-col gap-4 overflow-hidden">{rows.loading ? <Loading /> : rows.error ? <ErrorState error={rows.error} /> : <><DataTable rows={rows.data.items} onRow={r => {
              setSelected(r.id);
              setTab('forecasts');
              setIntervalPage(1);
              setAck(false);
            }} columns={[{
              key: 'name',
              label: 'Forecast'
            }, {
              key: 'status',
              label: 'Status',
              render: r => <Status>{r.status}</Status>
            }, {
              key: 'range',
              label: 'Period',
              render: r => planningDate(r.summary.from, unit.timezone) + ' → ' + planningDate(new Date(Date.parse(r.summary.to)-1), unit.timezone)
            }, {
              key: 'offered',
              label: 'Contacts',
              render: r => amount(r.summary.offered)
            }, {
              key: 'missing',
              label: 'Missing intervals',
              render: r => r.summary.missingIntervals
            }]} /><Pages pagination={rows.data.pagination} onChange={setPage} /></>}
        {selected ? detail.loading ? <Loading /> : detail.error ? <ErrorState error={detail.error} /> : <div className="space-y-4 rounded-xl border p-4"><div className="flex flex-wrap items-end justify-between gap-3"><h3 className="text-lg font-semibold">{detail.data.item.name}</h3><Choice label="Workload group" value={group} onChange={value => {
                setGroup(value);
                setIntervalPage(1);
              }} options={unit.config.groups.map(g => ({
                value: g.id,
                label: g.name
              }))} /></div><div className="grid gap-3 sm:grid-cols-3"><Stat label="Forecast contacts" value={amount(detail.data.item.summary.offered)} /><Stat label="Volume complete" value={detail.data.item.summary.volumeComplete ? t('Yes') : t('No')} /><Stat label="Capacity complete" value={detail.data.item.summary.capacityComplete ? t('Yes') : t('No')} /></div><ForecastChart rows={detail.data.items} /><Pages pagination={detail.data.pagination} onChange={setIntervalPage} /><p className="text-xs text-muted-foreground">{detail.data.item.summary.uncertainty || detail.data.item.summary.method}</p><p className="text-xs text-muted-foreground">{t('Standalone workload requirements. Schedule allocation prevents agents being counted across groups. Annual seasonality and digital service-level simulation are not established by this baseline.')}</p>
          </div> : null}
      </div> : null}


    <Properties title="Forecast properties"><TabsContent value="create" className="space-y-5 pt-4"><div className="grid gap-4 sm:grid-cols-2"><Field label="Forecast name" value={name} onChange={setName} /><Choice label="Model selection" value={method} onChange={setMethod} options={[{
                value: 'auto',
                label: 'Compare seasonal baselines'
              }, {
                value: 'seasonal_naive',
                label: 'Seasonal naïve'
              }, {
                value: 'weighted_seasonal',
                label: 'Weighted recent weeks'
              }, {
                value: 'ensemble',
                label: 'Seasonal ensemble'
              }]} /></div><DateRange value={period} onChange={setPeriod} /><div className="space-y-3"><h3 className="font-medium">{t('Committed input datasets')}</h3>{datasets.loading ? <Loading /> : datasets.error ? <ErrorState error={datasets.error} /> : datasets.data.items.filter(d => d.status === 'committed').map(d => <Toggle key={d.id} label={`${d.name} · ${d.kind} · ${d.source}`} checked={checked.includes(d.id)} onChange={yes => setChecked(yes ? [...checked, d.id] : checked.filter(id => id !== d.id))} />)}</div>
        <Choice label="Overlap resolution (optional)" value={precedence} onChange={setPrecedence} options={(datasets.data?.items || []).filter(d => checked.includes(d.id)).map(d => ({
              value: d.id,
              label: 'Prefer ' + d.name + ' across overlapping intervals'
            }))} /><p className="text-xs text-muted-foreground">{t('Without a choice, overlapping intervals are rejected. A selected source owns the chosen range; review migration cutovers through the API for different ownership by date or workload.')}</p><div className="grid gap-4 sm:grid-cols-2"><Field label="Volume scenario multiplier" type="number" step="0.1" min="0" value={factor} onChange={setFactor} /><Field label="Adjustment reason" value={reason} onChange={setReason} /></div><Button disabled={command.busy || !checked.length || !can('workforce:forecast') || factor !== 1 && !reason.trim()} onClick={create}>{t('Generate forecast')}</Button>
      </TabsContent><TabsContent value="capacity" className="space-y-5 pt-4"><Choice label="Baseline forecast" value={selected} onChange={setSelected} options={(rows.data?.items || []).map(f => ({
              value: f.id,
              label: f.name
            }))} /><div className="grid gap-4 sm:grid-cols-3"><Field label="Horizon (weeks)" type="number" value={weeks} onChange={setWeeks} /><Field label="Weekly volume growth (0–1)" type="number" step="0.01" value={growth} onChange={setGrowth} /><Field label="Weekly attrition (0–1)" type="number" step="0.01" value={attrition} onChange={setAttrition} /></div><Button disabled={!selected || command.busy} onClick={async () => {
              const result = await command.run(`${root}/capacity`, {
                forecastId: selected,
                weeks,
                weeklyGrowth: growth,
                weeklyAttrition: attrition
              });
              if (result) setCapacity(result);
            }}>{t('Calculate outlook')}</Button>{capacity ? <><p className="text-sm text-muted-foreground">{capacity.assumptions}</p><DataTable rows={capacity.weeks} columns={[{
                key: 'week',
                label: 'Week'
              }, {
                key: 'requiredFte',
                label: 'Required FTE'
              }, {
                key: 'availableFte',
                label: 'Available FTE'
              }, {
                key: 'gapFte',
                label: 'Gap FTE'
              }]} /></> : null}</TabsContent>{!["create", "capacity"].includes(tab) ? <div className="space-y-4"><p className="text-sm text-muted-foreground">Select an object in the list to review its details. Use the tabs above the list to create or configure objects.</p>{selected && detail.data ? <><details><summary className="cursor-pointer text-sm">{t('Backtest diagnostics and assumptions')}</summary><pre className="mt-3 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(detail.data.item.summary.metrics || detail.data.item.summary, null, 2)}</pre></details>
          {detail.data.item.status === 'draft' && can('workforce:forecast') ? <><Toggle label="I reviewed data completeness, assumptions and backtest diagnostics" checked={ack} onChange={setAck} /><Button disabled={!ack || command.busy || !detail.data.item.summary.capacityComplete} onClick={() => command.run(`${root}/forecasts/${selected}/approve`, {
                  version: detail.data.item.version,
                  acknowledgeAssumptions: ack
                })}>{t('Approve forecast')}</Button></> : null}{can('workforce:export') ? <Button variant="outline" asChild><a href={BASE + `${root}/export?kind=forecast&id=${selected}`}>{t('Export forecast CSV')}</a></Button> : null}
        </> : null}</div> : null}</Properties></Tabs></div>
  </Panel>;
}
