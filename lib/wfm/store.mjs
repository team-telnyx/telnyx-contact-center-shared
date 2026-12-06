import { randomUUID } from 'node:crypto';
import { getPostgresPool } from '../postgres.mjs';
import { fail, hash, ids, normalizeUnit, object, requireUnit, text, unitInScope, version } from './domain.mjs';
import { mergeFacts } from './history.mjs';
import { applyForecastAdjustments, normalizeForecastAdjustments, staffing } from './forecast.mjs';
import { normalizeSkills } from '../acd/skills.mjs';
export const uuid = value => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value))) fail('Record not found.', 'not_found', 404);
  return value;
};
const iso = value => value instanceof Date ? value.toISOString() : value;
export function serialize(row) {
  return row ? Object.fromEntries(Object.entries(row).map(([key, value]) => [key, iso(value)])) : null;
}
export async function transaction(pool, run) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await run(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
export async function audit(db, unitId, actor, action, id, data = {}) {
  await db.query('INSERT INTO wfm_audit(unit_id,actor_id,action,resource_id,data) VALUES($1,$2,$3,$4,$5)', [unitId, actor, action, id, JSON.stringify(data)]);
}
export async function notifyAgents(db, unitId, agents, kind, data) {
  for (const agent of new Set(agents)) await db.query('INSERT INTO wfm_notifications(unit_id,agent_id,kind,data) VALUES($1,$2,$3,$4)', [unitId, agent, kind, JSON.stringify(data)]);
}
export async function readUnit(db, id, scope, lock = false) {
  const row = (await db.query(`SELECT * FROM wfm_units WHERE id=$1 ${lock ? 'FOR UPDATE' : ''}`, [uuid(id)])).rows[0];
  return requireUnit(serialize(row), scope);
}
export async function readResource(db, table, id, unitId, lock = false) {
  if (!['wfm_datasets', 'wfm_forecasts', 'wfm_schedules', 'wfm_jobs', 'wfm_requests', 'wfm_rounds'].includes(table)) throw Error('Invalid resource');
  const row = (await db.query(`SELECT * FROM ${table} WHERE id=$1 AND unit_id=$2 ${lock ? 'FOR UPDATE' : ''}`, [uuid(id), uuid(unitId)])).rows[0];
  if (!row) fail('Record not found.', 'not_found', 404);
  return serialize(row);
}
export async function readAgents(db, unit) {
  const agentIds = unit.config.agents.map(a => a.id);
  if (!agentIds.length) return [];
  const simulation = await readSimulation(db, unit);
  if (simulation) return simulation.agents.filter(a => agentIds.includes(a.id));
  const users = await db.query(`SELECT u.id,COALESCE(NULLIF(concat_ws(' ',u.first_name,u.last_name),''),u.username) name,u.active,u.skills,u.preferred_languages,COALESCE(x.budget,1) budget FROM users u LEFT JOIN cc_agent_utilization x ON x.agent_id=u.id WHERE u.id=ANY($1)`, [agentIds]);
  const members = await db.query('SELECT user_id,queue_id,enabled,activated_at,deactivated_at FROM cc_queue_user_assignments WHERE user_id=ANY($1)', [agentIds]);
  const policies = await db.query(`SELECT a.agent_id,q.queue_id,a.channel,(a.enabled AND q.enabled AND COALESCE(aq.enabled,true) AND cq.enabled AND cq.active) enabled,
      LEAST(a.max_concurrent,q.max_concurrent) max_concurrent,GREATEST(a.weight,q.weight)::float8 weight
      FROM cc_agent_channel_policies a JOIN cc_queue_channels q ON a.channel=q.channel JOIN cc_queues cq ON cq.id=q.queue_id
      LEFT JOIN cc_agent_queue_channels aq ON aq.agent_id=a.agent_id AND aq.queue_id=q.queue_id AND aq.channel=a.channel WHERE a.agent_id=ANY($1)`, [agentIds]);
  const catalog = (await db.query('SELECT id,name,is_active FROM skills')).rows;
  return users.rows.map(a => ({
    id: a.id,
    name: a.name,
    active: a.active,
    skills: normalizeSkills(a.skills, catalog).skills,
    languages: a.preferred_languages,
    budget: Number(a.budget),
    queues: members.rows.filter(m => m.user_id === a.id).map(m => ({
      queueId: m.queue_id,
      enabled: m.enabled,
      from: iso(m.activated_at),
      to: iso(m.deactivated_at)
    })),
    policies: policies.rows.filter(p => p.agent_id === a.id).map(p => ({
      queueId: p.queue_id,
      channel: p.channel,
      enabled: p.enabled,
      maxConcurrent: p.max_concurrent,
      weight: p.weight
    }))
  }));
}
// Simulation evidence is isolated from operational users, routing and calendars.
// It is installed only by the local development seed, never through public APIs.
export async function readSimulation(db, unit) {
  if (!unit.config.sandbox) return null;
  return (await db.query('SELECT data FROM wfm_simulations WHERE unit_id=$1', [unit.id])).rows[0]?.data || null;
}
async function checkReferences(db, unit) {
  if (unit.config.sandbox) return;
  const queues = [...new Set(unit.config.groups.map(g => g.queueId))],
    agents = unit.config.agents.map(a => a.id);
  if (queues.length && (await db.query('SELECT id FROM cc_queues WHERE id=ANY($1)', [queues])).rowCount !== queues.length) fail('Select existing queues. Use a sandbox unit for external demo queue IDs.');
  if (agents.length && (await db.query('SELECT id FROM users WHERE id=ANY($1) AND active=true', [agents])).rowCount !== agents.length) fail('Select existing active agents.');
  const catalog = (await db.query('SELECT id,name,is_active FROM skills')).rows;
  for (const group of unit.config.groups) {
    const normalized = normalizeSkills(group.skills, catalog, {
      requirements: true
    });
    if (normalized.unknown.length || normalized.invalid.length) fail('Select active routing skills.', 'invalid_skills', 400, {
      unknown: normalized.unknown,
      invalid: normalized.invalid
    });
    group.skills = normalized.skills;
  }
}
export async function insertDataset(db, unit, input, result, actor) {
  const kind = input.kind || 'history',
    checksum = hash({ factsChecksum: result.checksum, validation: result.validation }),
    candidates = (await db.query('SELECT * FROM wfm_datasets WHERE unit_id=$1 AND kind=$2 AND checksum=ANY($3::text[])', [unit.id, kind, [checksum, result.checksum]])).rows,
    // Preserve deduplication for older imports, but only with the same validation result.
    existing = candidates.find(row => row.checksum === checksum) || candidates.find(row => hash(row.validation) === hash(result.validation));
  if (existing) return serialize(existing);
  const id = randomUUID(),
    status = result.validation.valid ? 'validated' : 'invalid';
  const row = (await db.query(`INSERT INTO wfm_datasets(id,unit_id,name,kind,source,status,checksum,mapping,metadata,validation,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`, [id, unit.id, text(input.name || 'Traffic import'), kind, input.source || 'csv', status, checksum, JSON.stringify(input.mapping || {}), JSON.stringify(result.metadata), JSON.stringify(result.validation), actor])).rows[0];
  // Invalid batches are retained for diagnostics but never become forecast inputs.
  if (result.validation.valid) for (let start = 0; start < result.facts.length; start += 1000) await db.query(`INSERT INTO wfm_interval_facts(dataset_id,group_id,interval_start,offered,handled,handle_seconds,effort_seconds,backlog,flags,service_metrics)
    SELECT $1,x."groupId",x.at::timestamptz,x.offered,x.handled,x."handleSeconds",x."effortSeconds",x.backlog,x.flags,x."serviceMetrics"
    FROM jsonb_to_recordset($2::jsonb) AS x("groupId" text,at text,offered float8,handled float8,"handleSeconds" float8,"effortSeconds" float8,backlog float8,flags jsonb,"serviceMetrics" jsonb)`, [id, JSON.stringify(result.facts.slice(start, start + 1000))]);
  await audit(db, unit.id, actor, 'dataset.validated', id, {
    status,
    rows: result.validation.rows
  });
  return serialize(row);
}
export async function datasetFacts(db, datasetId) {
  return (await db.query('SELECT group_id,interval_start,offered,handled,handle_seconds,effort_seconds,backlog,flags,service_metrics FROM wfm_interval_facts WHERE dataset_id=$1 ORDER BY interval_start,group_id', [uuid(datasetId)])).rows.map(r => ({
    groupId: r.group_id,
    at: iso(r.interval_start),
    offered: r.offered,
    handled: r.handled,
    handleSeconds: r.handle_seconds,
    effortSeconds: r.effort_seconds,
    backlog: r.backlog,
    flags: r.flags,
    serviceMetrics: r.service_metrics
  }));
}
export async function forecastInputs(db, unit, input) {
  const selected = ids(input.datasetIds, 'Datasets', 50);
  if (!selected.length) fail('Select committed datasets.');
  const datasets = [];
  for (const id of selected) {
    const row = await readResource(db, 'wfm_datasets', id, unit.id);
    if (row.status !== 'committed') fail('Only committed datasets can be used.');
    datasets.push({
      ...row,
      facts: await datasetFacts(db, id)
    });
  }
  const kinds = new Set(datasets.map(d => d.kind));
  if (kinds.size !== 1) fail('History and already-forecast data cannot be combined.');
  return {
    facts: mergeFacts(datasets, input.precedence || []),
    datasets: datasets.map(({
      facts,
      ...d
    }) => d),
    kind: datasets[0].kind
  };
}
export async function readForecast(db, id, unitId) {
  const row = await readResource(db, 'wfm_forecasts', id, unitId);
  return {
    ...row,
    intervals: (await db.query('SELECT data FROM wfm_forecast_intervals WHERE forecast_id=$1 ORDER BY interval_start,group_id', [id])).rows.map(r => r.data)
  };
}
export function assertForecastCompatible(forecast, unit) {
  const snapshot = forecast.input?.unitSnapshot,
    shape = u => ({
      timezone: u.timezone,
      groups: u.config.groups,
      calendar: u.config.calendar
    });
  if (!snapshot || hash(shape(snapshot)) !== hash(shape(unit))) fail('Workload definitions or service assumptions changed. Generate and approve a new forecast.', 'forecast_settings_changed', 409);
}
export async function insertForecast(db, unit, input, result, actor) {
  const id = randomUUID();
  await db.query('INSERT INTO wfm_forecasts(id,unit_id,name,input,summary,created_by) VALUES($1,$2,$3,$4,$5,$6)', [id, unit.id, text(input.name || 'Forecast'), JSON.stringify(input), JSON.stringify(result.summary), actor]);
  for (let start = 0; start < result.intervals.length; start += 1000) await db.query(`INSERT INTO wfm_forecast_intervals(forecast_id,group_id,interval_start,data) SELECT $1,x->>'groupId',(x->>'at')::timestamptz,x FROM jsonb_array_elements($2::jsonb) x`, [id, JSON.stringify(result.intervals.slice(start, start + 1000))]);
  await audit(db, unit.id, actor, 'forecast.created', id, {
    summary: result.summary
  });
  return {
    id,
    summary: result.summary
  };
}
export function importForecast(unit, facts, input) {
  const adjustments = normalizeForecastAdjustments(input);
  const selected = facts.filter(f => f.at >= input.from && f.at < input.to);
  if (!selected.length) fail('The selected forecast data does not cover this period.');
  const intervals = selected.map(f => {
    const g = unit.config.groups.find(g => g.id === f.groupId);
    if (!g) fail('Dataset contains a removed workload group.');
    const aht = f.handled && f.handleSeconds != null ? f.handleSeconds / f.handled : ['voice', 'video'].includes(g.channel) ? g.effortSeconds : null,
      effort = f.handled && f.effortSeconds != null ? f.effortSeconds / f.handled : g.effortSeconds;
    const values = applyForecastAdjustments(unit, adjustments, g.id, f.at, { offered: f.offered, aht, effort });
    return {
      groupId: f.groupId,
      at: f.at,
      ...values,
      flags: ['external_forecast'],
      ...staffing(g, {
        ...values,
        backlog: f.backlog || 0
      })
    };
  });
  const expected = (Date.parse(input.to) - Date.parse(input.from)) / 900000 * unit.config.groups.length;
  return {
    intervals,
    summary: {
      from: input.from,
      to: input.to,
      intervalSeconds: 900,
      method: 'Imported forecast; no model fit or historical backtest',
      missingIntervals: expected - intervals.length,
      volumeComplete: expected === intervals.length && intervals.every(i => i.offered != null),
      capacityComplete: expected === intervals.length && intervals.every(i => i.productive != null),
      offered: intervals.reduce((s, r) => s + (r.offered || 0), 0)
    }
  };
}
export function createWfmStore(pool) {
  if (!pool) fail('PostgreSQL is required for Workforce.', 'service_unavailable', 503);
  const store = {
    pool,
    transaction: run => transaction(pool, run),
    async units(scope) {
      return (await pool.query('SELECT * FROM wfm_units ORDER BY name,id')).rows.map(serialize).filter(u => unitInScope(u, scope));
    },
    unit: (id, scope) => readUnit(pool, id, scope),
    async saveUnit(input, actor, scope, id) {
      return transaction(pool, async db => {
        let value = normalizeUnit(input);
        requireUnit(value, scope);
        await checkReferences(db, value);
        value = normalizeUnit(value);
        let row;
        if (id) {
          const old = await readUnit(db, id, scope, true);
          version(input.version, old.version);
          if (old.config.sandbox !== value.config.sandbox) fail('A unit cannot switch between sandbox and operational data.');
          // IDs are durable references. Removing or reinterpreting a used route would corrupt history.
          for (const group of old.config.groups) {
            const next = value.config.groups.find(g => g.id === group.id);
            if (!next || hash([group.queueId, group.channel, group.direction, group.skills, group.language]) !== hash([next.queueId, next.channel, next.direction, next.skills, next.language])) {
              const used = (await db.query('SELECT 1 FROM wfm_interval_facts f JOIN wfm_datasets d ON d.id=f.dataset_id WHERE d.unit_id=$1 AND f.group_id=$2 LIMIT 1', [id, group.id])).rowCount;
              if (used) fail('A workload group with history cannot be removed or remapped. Create a new group.', 'route_in_use', 409);
            }
          }
          row = (await db.query('UPDATE wfm_units SET name=$2,timezone=$3,config=$4,version=version+1,updated_at=now() WHERE id=$1 RETURNING *', [id, value.name, value.timezone, JSON.stringify(value.config)])).rows[0];
        } else {
          row = (await db.query('INSERT INTO wfm_units(id,name,timezone,config,created_by) VALUES($1,$2,$3,$4,$5) RETURNING *', [randomUUID(), value.name, value.timezone, JSON.stringify(value.config), actor])).rows[0];
        }
        await audit(db, row.id, actor, 'unit.saved', row.id, {
          version: row.version,
          config: value
        });
        return serialize(row);
      });
    },
    async list(unitId, scope, resource, {
      page = 1,
      pageSize = 25
    } = {}) {
      await readUnit(pool, unitId, scope);
      const table = {
        datasets: 'wfm_datasets',
        forecasts: 'wfm_forecasts',
        schedules: 'wfm_schedules',
        jobs: 'wfm_jobs',
        requests: 'wfm_requests',
        rounds: 'wfm_rounds',
        audit: 'wfm_audit'
      }[resource];
      if (!table) fail('Unknown collection.');
      const selection = resource === 'jobs' ? 'id,unit_id,kind,status,stage,result,error,attempts,created_by,created_at,updated_at' : resource === 'schedules' ? 'id,unit_id,name,from_at,to_at,forecast_id,version,published_revision,created_at,updated_at' : '*';
      const rows = (await pool.query(`SELECT ${selection},count(*) OVER()::int AS _total FROM ${table} WHERE unit_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3`, [unitId, pageSize, (page - 1) * pageSize])).rows;
      const total = rows[0] ? rows[0]._total : Number((await pool.query(`SELECT count(*) FROM ${table} WHERE unit_id=$1`, [unitId])).rows[0].count);
      return {
        items: rows.map(({
          _total,
          ...row
        }) => serialize(row)),
        pagination: {
          page,
          pageSize,
          total,
          hasMore: page * pageSize < total
        }
      };
    },
    async enqueue(unitId, input, actor, scope) {
      return transaction(pool, async db => {
        const unit = await readUnit(db, unitId, scope, true),
          kind = input.jobKind;
        if (!['import', 'native_history', 'forecast', 'schedule', 'sample'].includes(kind)) fail('Unknown job type.');
        if (kind === 'sample' && !unit.config.sandbox) fail('Sample traffic is restricted to sandbox units.');
        const requestKey = text(input.commandId, 'Command ID', 120),
          requestHash = hash(input);
        const existing = (await db.query('SELECT * FROM wfm_jobs WHERE unit_id=$1 AND created_by=$2 AND request_key=$3', [unitId, actor, requestKey])).rows[0];
        if (existing) {
          if (existing.request_hash !== requestHash) fail('Command ID was already used with a different payload.', 'idempotency_conflict', 409);
          return {
            id: existing.id,
            status: existing.status
          };
        }
        const payload = {
          ...input,
          unitSnapshot: unit
        };
        if (kind === 'forecast') {
          const source = await forecastInputs(db, unit, input);
          payload.datasetSnapshot = source.datasets.map(d => ({
            id: d.id,
            checksum: d.checksum,
            kind: d.kind
          }));
        }
        if (kind === 'schedule') {
          const forecast = await readForecast(db, input.forecastId, unitId);
          if (forecast.status !== 'approved') fail('Approve the forecast before generating a schedule.');
          assertForecastCompatible(forecast, unit);
        }
        const id = randomUUID();
        await db.query('INSERT INTO wfm_jobs(id,unit_id,kind,input,request_key,request_hash,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, unitId, kind, JSON.stringify(payload), requestKey, requestHash, actor]);
        await audit(db, unitId, actor, 'job.queued', id, {
          kind
        });
        return {
          id,
          status: 'queued'
        };
      });
    },
    async cancelJob(unitId, id, actor, scope) {
      return transaction(pool, async db => {
        await readUnit(db, unitId, scope, true);
        const job = await readResource(db, 'wfm_jobs', id, unitId, true);
        if (!['queued', 'running'].includes(job.status)) fail('Only pending jobs can be canceled.', 'invalid_transition', 409);
        await db.query("UPDATE wfm_jobs SET status='canceled',stage='canceled',input='{}',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1", [id]);
        await audit(db, unitId, actor, 'job.canceled', id);
        return {
          id,
          status: 'canceled'
        };
      });
    },
    async commitDataset(unitId, id, input, actor, scope) {
      return transaction(pool, async db => {
        await readUnit(db, unitId, scope, true);
        const dataset = await readResource(db, 'wfm_datasets', id, unitId, true);
        if (dataset.status === 'committed') return dataset;
        if (dataset.status !== 'validated') fail('Only validated datasets can be committed.');
        const overlaps = (await db.query(`SELECT DISTINCT d.id,d.name FROM wfm_interval_facts a JOIN wfm_interval_facts b ON a.group_id=b.group_id AND a.interval_start=b.interval_start AND a.dataset_id<>b.dataset_id JOIN wfm_datasets d ON d.id=b.dataset_id WHERE a.dataset_id=$1 AND d.unit_id=$2 AND d.kind=$3 AND d.status='committed'`, [id, unitId, dataset.kind])).rows;
        if (overlaps.length && input.acknowledgeOverlap !== true) fail('Overlapping committed data requires an explicit source precedence choice when forecasting.', 'overlapping_history', 409, {
          overlaps
        });
        await db.query("UPDATE wfm_datasets SET status='committed',committed_at=now() WHERE id=$1", [id]);
        await audit(db, unitId, actor, 'dataset.committed', id, {
          overlaps
        });
        return {
          ...dataset,
          status: 'committed'
        };
      });
    },
    async forecast(unitId, id, scope) {
      await readUnit(pool, unitId, scope);
      return readForecast(pool, id, unitId);
    },
    async approveForecast(unitId, id, input, actor, scope) {
      return transaction(pool, async db => {
        const unit = await readUnit(db, unitId, scope, true);
        const f = await readResource(db, 'wfm_forecasts', id, unitId, true);
        version(input.version, f.version);
        assertForecastCompatible(f, unit);
        if (!f.summary.volumeComplete || !f.summary.capacityComplete) fail('Resolve missing demand and effort before approval.', 'incomplete_forecast', 409);
        if (input.acknowledgeAssumptions !== true) fail('Acknowledge model assumptions and diagnostics before approval.');
        await db.query("UPDATE wfm_forecasts SET status='approved',version=version+1,approved_at=now() WHERE id=$1", [id]);
        await audit(db, unitId, actor, 'forecast.approved', id, {
          input
        });
        return {
          id,
          version: f.version + 1,
          status: 'approved'
        };
      });
    },
    async directory(unitId, scope) {
      const unit = await readUnit(pool, unitId, scope);
      const simulation = await readSimulation(pool, unit);
      const agents = simulation ? simulation.agents.filter(a => unit.config.agents.some(r => r.id === a.id)).map(a => ({id:a.id, name:a.name})) : (await pool.query("SELECT id,COALESCE(NULLIF(concat_ws(' ',first_name,last_name),''),username) name FROM users WHERE id=ANY($1) ORDER BY name", [unit.config.agents.map(a => a.id)])).rows;
      const positive = (simulation?.facts || []).filter(f => f.offered > 0).sort((a,b) => a.at.localeCompare(b.at));
      const lastDay = positive.at(-1)?.at.slice(0,10);
      const preview = positive.filter(f => f.at.startsWith(lastDay));
      return { agents, groups: unit.config.groups.map(g => ({ id: g.id, name: g.name })), workPlans: unit.config.workPlans.map(p => ({ id: p.id, name: p.name })), simulation: simulation ? { from: simulation.from, to: simulation.to, previewPeriod: preview.length ? { from: preview[0].at, to: new Date(Date.parse(preview.at(-1).at) + 900000).toISOString() } : null } : null };
    },
    async catalog(scope) {
      const queues = (await pool.query('SELECT id,COALESCE(display_name,name) name FROM cc_queues WHERE active=true ORDER BY name')).rows;
      const users = (await pool.query("SELECT id,COALESCE(NULLIF(concat_ws(' ',first_name,last_name),''),username) name FROM users WHERE active=true ORDER BY name")).rows;
      const clauses = (scope?.clauses || [scope]).filter(s => !s?.restricted || s.campaignIds == null || s.queueIds != null),
        includes = (values, id) => values == null || values.includes(id),
        allowed = (kind, id) => !scope?.restricted || clauses.some(s => !s?.restricted || (kind === 'queues' ? includes(s.queueIds, id) : kind === 'channels' ? includes(s.channels, id) : includes(s.agentIds, id) && includes(s.teamAgentIds, id)));
      return {
        queues: queues.filter(q => allowed('queues', q.id)),
        agents: users.filter(u => allowed('agents', u.id)),
        skills: clauses.length ? (await pool.query('SELECT id,name FROM skills WHERE is_active=true ORDER BY name')).rows : [],
        channels: ['voice', 'video', 'chat', 'email', 'sms', 'whatsapp'].filter(id => allowed('channels', id))
      };
    }
  };
  return store;
}
export function wfmStore() {
  return createWfmStore(getPostgresPool());
}
