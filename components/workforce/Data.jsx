"use client";

import { useState } from 'react';
import Papa from 'papaparse';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useUiText } from '@/components/i18n/use-ui-text';
import { useAuth } from '@/components/auth-provider';
import { canCancelJob } from '@/lib/wfm/job-permissions.mjs';
import { Properties, useLabel, useWorkforce, Choice, commandId, DataTable, DateRange, date, ErrorState, Feedback, Field, initialRange, Loading, Pages, Panel, Status, Toggle, useCommand, useResource } from './shared';
export default function Data({
  unit,
  refresh,
  onChanged,
  can
}) {
  const t = useUiText(),
    { user } = useAuth(),
    labelOf = useLabel(),
    {
      openProperties
    } = useWorkforce(),
    [tab, setTab] = useState('datasets'),
    [page, setPage] = useState(1),
    [selected, setSelected] = useState(null),
    [kind, setKind] = useState('history'),
    [name, setName] = useState('Traffic history'),
    [csv, setCsv] = useState(''),
    [preview, setPreview] = useState([]),
    [mapping, setMapping] = useState({}),
    [fileError, setFileError] = useState(null),
    [units, setUnits] = useState('seconds'),
    [basis, setBasis] = useState('interaction_elapsed'),
    [defaultGroupId, setDefaultGroupId] = useState(''),
    [template, setTemplate] = useState(''),
    [period, setPeriod] = useState(initialRange(28)),
    [overlap, setOverlap] = useState(false),
    [source, setSource] = useState({
      name: 'Native history feed',
      cadenceHours: 24,
      initialDays: 7,
      enabled: false,
      autoCommit: false
    }),
    [retentionBefore, setRetentionBefore] = useState(() => new Date(Date.now() - 180 * 86400000).toISOString().slice(0, 10)),
    [retention, setRetention] = useState(null);
  const root = 'units/' + unit.id,
    resource = tab === 'jobs' ? 'jobs' : tab === 'audit' ? 'audit' : 'datasets',
    rows = useResource(`${root}/${resource}?page=${page}`, refresh),
    capabilities = useResource('capabilities'),
    detail = useResource(selected ? `${root}/datasets/${selected}` : null, refresh),
    command = useCommand(onChanged);
  const sources = useResource(`${root}/sources`, refresh);
  const selectFile = async file => {
    setFileError(null);
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      setFileError(new Error('CSV exceeds 8 MiB.'));
      return;
    }
    const text = await file.text(),
      parsed = Papa.parse(text, {
        header: true,
        skipEmptyLines: 'greedy',
        preview: 10
      });
    if (parsed.errors.length) {
      setFileError(new Error(parsed.errors[0].message));
      return;
    }
    setCsv(text);
    setName(file.name);
    setPreview(parsed.data);
    setMapping(Object.fromEntries((parsed.meta.fields || []).map(key => [key, capabilities.data?.historyColumns.includes(key) ? key : '__ignore'])));
  };
  return <Panel title="Traffic data and processing" description="Validate external traffic, keep source provenance and commit complete batches before forecasting." actions={can('workforce:import') ? <Button onClick={() => {
    setTab('import');
    openProperties();
  }}>{t('Import traffic')}</Button> : null} fixed>
    <div className="wfm-list-body flex min-h-0 flex-1 flex-col gap-4"><Feedback command={command} /><Tabs value={tab} onValueChange={v => {
        setTab(v);
        openProperties();
        setPage(1);
      }} className="flex min-h-0 flex-1 flex-col gap-4"><TabsList className="shrink-0 overflow-x-auto bg-card"><TabsTrigger value="datasets">{t('Datasets')}</TabsTrigger><TabsTrigger value="import">{t('CSV import')}</TabsTrigger><TabsTrigger value="native">{t('Native history')}</TabsTrigger><TabsTrigger value="sources">{t('Scheduled sources')}</TabsTrigger><TabsTrigger value="jobs">{t('Jobs')}</TabsTrigger><TabsTrigger value="audit">{t('Audit and retention')}</TabsTrigger></TabsList>
      {["import", "native"].includes(tab) || tab === 'datasets' ? <div className="wfm-list-body flex min-h-0 flex-1 flex-col gap-4 overflow-hidden">{rows.loading ? <Loading /> : rows.error ? <ErrorState error={rows.error} /> : <><DataTable rows={rows.data.items} onRow={r => {
              setSelected(r.id);
              setTab('datasets');
            }} columns={[{
              key: 'name',
              label: 'Dataset'
            }, {
              key: 'kind',
              label: 'Type'
            }, {
              key: 'source',
              label: 'Source'
            }, {
              key: 'status',
              label: 'Status',
              render: r => <Status>{r.status}</Status>
            }, {
              key: 'validation',
              label: 'Rows',
              render: r => r.validation.rows
            }, {
              key: 'created_at',
              label: 'Imported',
              render: r => date(r.created_at)
            }]} /><Pages pagination={rows.data.pagination} onChange={setPage} /></>}

      </div> : null}


      <TabsContent value="sources" className="wfm-list-body flex min-h-0 flex-1 flex-col gap-4 overflow-hidden">{sources.loading ? <Loading /> : sources.error ? <ErrorState error={sources.error} /> : <DataTable rows={sources.data.items} onRow={r => setSource({
            ...r,
            ...r.config
          })} columns={[{
            key: 'name',
            label: 'Source'
          }, {
            key: 'enabled',
            label: 'Enabled'
          }, {
            key: 'next_run_at',
            label: 'Next run',
            render: r => date(r.next_run_at)
          }, {
            key: 'last_to',
            label: 'Ingested through',
            render: r => date(r.last_to)
          }, {
            key: 'last_error',
            label: 'Last error',
            render: r => r.last_error?.code || '—'
          }]} />}</TabsContent>
      <TabsContent value="jobs" className="wfm-list-body flex min-h-0 flex-1 flex-col gap-4 overflow-hidden">{rows.loading ? <Loading /> : rows.error ? <ErrorState error={rows.error} /> : <><DataTable rows={rows.data.items} columns={[{
              key: 'kind',
              label: 'Operation'
            }, {
              key: 'status',
              label: 'Status',
              render: r => <Status>{r.status}</Status>
            }, {
              key: 'stage',
              label: 'Stage'
            }, {
              key: 'created_at',
              label: 'Submitted',
              render: r => date(r.created_at)
            }, {
              key: 'error',
              label: 'Result',
              render: r => r.error?.message || r.result?.resource || '—'
            }, {
              key: 'action',
              label: 'Actions',
              render: r => canCancelJob(r, user?.id, can) ? <Button size="sm" variant="outline" disabled={command.busy} onClick={() => command.run(`${root}/jobs/${r.id}/cancel`, {})}>{t('Cancel')}</Button> : null
            }]} /><Pages pagination={rows.data.pagination} onChange={setPage} /></>}</TabsContent>
      <TabsContent value="audit" className="wfm-list-body flex min-h-0 flex-1 flex-col gap-4 overflow-hidden">{rows.loading ? <Loading /> : rows.error ? <ErrorState error={rows.error} /> : <><DataTable rows={rows.data.items} columns={[{
              key: 'created_at',
              label: 'Time',
              render: r => date(r.created_at)
            }, {
              key: 'actor_id',
              label: 'Actor'
            }, {
              key: 'action',
              label: 'Action'
            }, {
              key: 'resource_id',
              label: 'Record'
            }, {
              key: 'data',
              label: 'Evidence',
              render: r => <details><summary>{t('Details')}</summary><pre className="max-h-64 max-w-md overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(r.data, null, 2)}</pre></details>
            }]} /><Pages pagination={rows.data.pagination} onChange={setPage} /></>}</TabsContent>
    <Properties title="Traffic properties"><TabsContent value="import" className="space-y-5 pt-4"><div className="grid gap-4 sm:grid-cols-2"><Field label="Dataset name" value={name} onChange={setName} /><Choice label="Dataset type" value={kind} onChange={setKind} options={[{
                value: 'history',
                label: 'Historical traffic'
              }, {
                value: 'forecast',
                label: 'External forecast'
              }]} /><Field label="CSV file (up to 8 MiB)" type="file" value={undefined} accept=".csv,text/csv" onChange={() => {}} onInput={e => selectFile(e.target.files?.[0])} /><Choice label="Duration units" value={units} onChange={setUnits} options={['seconds', 'minutes']} /><Choice label="Handling time basis" value={basis} onChange={setBasis} options={['interaction_elapsed', 'active_effort']} /></div>{fileError ? <ErrorState error={fileError} /> : null}
        {preview.length ? <><div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-medium">{t('Map source columns')}</h3><Button variant="outline" onClick={() => setMapping({
                  ...mapping,
                  ...capabilities.data?.importPresets.genesys
                })}>{t('Apply Genesys column hints')}</Button></div><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Object.keys(preview[0]).map(column => <Choice key={column} label={column} value={mapping[column]} onChange={value => setMapping({
                  ...mapping,
                  [column]: value
                })} options={[{
                  value: '__ignore',
                  label: 'Ignore column'
                }, ...(capabilities.data?.historyColumns || []), 'aht_seconds']} />)}</div><details><summary className="cursor-pointer text-sm">{t('Preview first 10 source rows')}</summary><DataTable columns={Object.keys(preview[0]).map(key => ({
                  key,
                  label: key
                }))} rows={preview} /></details></> : null}
        <div className="grid gap-4 sm:grid-cols-2"><Choice label="Single workload group for this file (optional)" value={defaultGroupId} onChange={setDefaultGroupId} options={unit.config.groups.map(g => ({
                value: g.id,
                label: g.name
              }))} /><Choice label="Saved import template" value={template} onChange={value => {
                setTemplate(value);
                const selected = unit.config.importTemplates?.find(x => x.name === value);
                if (selected) {
                  setMapping(selected.mapping);
                  setUnits(selected.metadata.handleUnits || 'seconds');
                  setBasis(selected.metadata.handleTimeBasis || 'interaction_elapsed');
                  setDefaultGroupId(selected.metadata.defaultGroupId || '');
                }
              }} options={(unit.config.importTemplates || []).map(x => x.name)} /></div>{can('workforce:configure') && csv ? <Button variant="outline" disabled={command.busy} onClick={() => command.run(root, {
              ...unit,
              config: {
                ...unit.config,
                importTemplates: [...(unit.config.importTemplates || []).filter(x => x.name !== name), {
                  name,
                  mapping,
                  metadata: {
                    handleUnits: units,
                    handleTimeBasis: basis,
                    defaultGroupId
                  }
                }]
              }
            }, 'PUT')}>{t('Save mapping template')}</Button> : null}<p className="text-sm text-muted-foreground">{t('Provide 15-minute UTC intervals and a stable workload group ID. Missing intervals remain unknown. AHT requires its handled count. Digital effort must measure active work or use an explicit planning assumption.')}</p><Button disabled={!csv || command.busy || !can('workforce:import')} onClick={() => command.run(`${root}/imports`, {
              name,
              kind,
              csv,
              mapping,
              metadata: {
                handleUnits: units,
                handleTimeBasis: basis,
                sourceTimezone: 'UTC',
                defaultGroupId
              },
              commandId: commandId()
            })}>{t('Validate import')}</Button>
      </TabsContent><TabsContent value="native" className="space-y-5 pt-4"><DateRange value={period} onChange={setPeriod} /><p className="text-sm text-muted-foreground">{t('Queue visits are counted as arrivals; answered agent segments are counted when handling completes. Digital session elapsed time is retained separately from active effort.')}</p><Button disabled={command.busy || !can('workforce:import')} onClick={() => command.run(`${root}/imports/native`, {
              ...period,
              name: 'Native traffic',
              commandId: commandId()
            })}>{t('Import native history')}</Button>{unit.config.sandbox ? <div className="space-y-3 rounded-xl border p-4"><h3 className="font-semibold">{t('Synthetic omnichannel sample')}</h3><p className="text-sm text-muted-foreground">{t('Generate up to eight weeks of reproducible example traffic for this sandbox (100,000 intervals maximum). Review and commit the resulting dataset.')}</p><Button variant="outline" disabled={command.busy || !can('workforce:import')} onClick={() => command.run(`${root}/imports/sample`, {
                name: 'Omnichannel sample',
                commandId: commandId()
              })}>{t('Generate sample history')}</Button></div> : null}</TabsContent>{tab === 'datasets' ? <div className="space-y-4"><p className="text-sm text-muted-foreground">Select an object in the list to review its details. Use the tabs above the list to create or configure objects.</p>{selected ? detail.loading ? <Loading /> : detail.error ? <ErrorState error={detail.error} /> : <div className="space-y-3 rounded-xl border p-4"><div className="flex items-center justify-between"><h3 className="font-semibold">{detail.data.item.name}</h3><Status>{detail.data.item.status}</Status></div><p className="text-sm text-muted-foreground">{detail.data.item.validation.accepted} {t('accepted')} · {detail.data.item.validation.rejected} {t('rejected')} · {detail.data.item.validation.warnings.length} {t('warnings')}</p>{detail.data.item.validation.errors.length ? <DataTable rows={detail.data.item.validation.errors} columns={[{
                key: 'row',
                label: 'CSV row'
              }, {
                key: 'message',
                label: 'Error'
              }]} /> : null}{detail.data.item.validation.warnings.length ? <DataTable rows={detail.data.item.validation.warnings} columns={[{
                key: 'groupId',
                label: 'Workload'
              }, {
                key: 'code',
                label: 'Warning'
              }, {
                key: 'count',
                label: 'Intervals'
              }]} /> : null}<p className="break-all text-xs text-muted-foreground">SHA-256: {detail.data.item.checksum}</p><p className="text-xs text-muted-foreground">{detail.data.item.metadata.accounting}</p>{detail.data.item.status === 'validated' && can('workforce:import') ? <><Toggle label="I reviewed overlap warnings; explicit precedence will be required in the forecast" checked={overlap} onChange={setOverlap} /><Button disabled={command.busy} onClick={() => command.run(`${root}/datasets/${selected}/commit`, {
                  acknowledgeOverlap: overlap
                })}>{t('Commit dataset')}</Button></> : null}</div> : null}</div> : null}{tab === 'sources' ? <><div className="grid gap-4 sm:grid-cols-3"><Field label="Source name" value={source.name} onChange={name => setSource({
                ...source,
                name
              })} /><Field label="Cadence (hours)" type="number" value={source.cadenceHours} onChange={cadenceHours => setSource({
                ...source,
                cadenceHours
              })} /><Field label="Initial history (days)" type="number" value={source.initialDays} onChange={initialDays => setSource({
                ...source,
                initialDays
              })} /></div><Toggle label="Enable scheduled ingestion" checked={source.enabled} onChange={enabled => setSource({
              ...source,
              enabled
            })} /><Toggle label="Automatically commit validated native batches" checked={source.autoCommit} onChange={autoCommit => setSource({
              ...source,
              autoCommit
            })} /><Button disabled={unit.config.sandbox || command.busy || !can('workforce:import')} onClick={async () => {
              const r = await command.run(`${root}/sources${source.id ? '/' + source.id : ''}`, source, source.id ? 'PUT' : 'POST');
              if (r) setSource({
                ...r.item,
                ...r.item.config
              });
            }}>{t('Save source')}</Button>{source.id ? <Button variant="outline" disabled={unit.config.sandbox || command.busy || !can('workforce:import')} onClick={async () => {
              const r = await command.run(`${root}/sources/${source.id}`, {
                ...source,
                enabled: true,
                runNow: true
              }, 'PUT');
              if (r) setSource({
                ...r.item,
                ...r.item.config
              });
            }}>{t('Run source now')}</Button> : null}<p className="text-sm text-muted-foreground">{t('The worker continues from the last successful interval. Scheduled ingestion rechecks the source owner’s current import permission and data scope. Overlapping sources still require explicit forecast precedence.')}</p></> : null}{tab === 'audit' ? <>{can('workforce:configure') ? <div className="space-y-3 rounded-xl border p-4"><h3 className="font-medium">{t('Retention cleanup')}</h3><Field label="Remove eligible records older than (UTC)" type="date" value={retentionBefore} onChange={setRetentionBefore} /><Button variant="outline" disabled={command.busy} onClick={async () => {
                const result = await command.run(`${root}/retention`, {
                  before: retentionBefore + 'T00:00:00Z'
                });
                if (result) setRetention(result);
              }}>{t('Preview cleanup')}</Button>{retention ? <><p className="text-sm">{retention.counts.jobs} {t('finished jobs')} · {retention.counts.invalidDatasets} {t('invalid imports')} · {retention.counts.acknowledgedNotifications} {t('acknowledged notifications')}</p><p className="text-xs text-muted-foreground">{retention.retained}</p><Button variant="outline" disabled={command.busy || retention.applied} onClick={async () => {
                  const result = await command.run(`${root}/retention`, {
                    before: retention.before,
                    previewHash: retention.previewHash,
                    apply: true
                  });
                  if (result) setRetention(result);
                }}>{t('Apply reviewed cleanup')}</Button></> : null}</div> : null}</> : null}</Properties></Tabs></div>
  </Panel>;
}
