import { randomUUID } from 'node:crypto';
import { aligned, fail, hash, instant, integer, localParts, range, STEP, text, version } from './domain.mjs';
import { audit, readUnit, serialize, transaction } from './store.mjs';
import { effectiveWorkPlan } from './scheduling.mjs';
import { authorizeWfmOperation } from './authorization.mjs';
export async function remainingBalance(db, unitId, agentId) {
  const row = (await db.query('SELECT * FROM wfm_time_off_balances WHERE unit_id=$1 AND agent_id=$2 ORDER BY as_of DESC,created_at DESC LIMIT 1', [unitId, agentId])).rows[0];
  if (!row) return null;
  const used = Number((await db.query("SELECT COALESCE(sum((decision->>'balanceConsumedMinutes')::int),0) used FROM wfm_requests WHERE unit_id=$1 AND agent_id=$2 AND kind='time_off' AND status='approved' AND (decision->>'at')::timestamptz>$3", [unitId, agentId, row.as_of])).rows[0].used);
  return {
    ...serialize(row),
    consumedSinceSnapshot: used,
    availableMinutes: Math.max(0, row.remaining_minutes - used)
  };
}
export function leaveCost(unit, agentId, period) {
  const rule = unit.config.agents.find(a => a.id === agentId);
  let cost = 0;
  for (let t = Date.parse(period.from); t < Date.parse(period.to); t += STEP) {
    const at = new Date(t).toISOString(),
      parts = localParts(at, unit.timezone),
      plan = effectiveWorkPlan(unit, rule, at);
    if (!plan) fail('A work plan is required to debit an HR leave balance.');
    const offset = (parts.minute - plan.startMinute + 1440) % 1440,
      weekday = parts.minute < plan.startMinute ? (parts.weekday + 6) % 7 : parts.weekday;
    if (plan.days.includes(weekday) && offset < plan.durationMinutes && !plan.breaks.some(b => !b.paid && offset >= b.offset && offset < b.offset + b.minutes)) cost += 15;
  }
  return cost;
}
export function createIntegrations(store, operations) {
  const pool = store.pool;
  return {
    async sources(unitId, scope) {
      await readUnit(pool, unitId, scope);
      return (await pool.query('SELECT * FROM wfm_sources WHERE unit_id=$1 ORDER BY name,id', [unitId])).rows.map(serialize);
    },
    async saveSource(unitId, id, input, actor, scope) {
      return transaction(pool, async db => {
        const unit = await readUnit(db, unitId, scope, true);
        if (unit.config.sandbox) fail('Scheduled native ingestion requires an operational unit.');
        const config = {
          cadenceHours: integer(input.cadenceHours, 'Cadence hours', 1, 168, 24),
          initialDays: integer(input.initialDays, 'Initial history days', 1, 90, 7),
          autoCommit: input.autoCommit === true
        };
        if (id) {
          const old = (await db.query('SELECT * FROM wfm_sources WHERE id=$1 AND unit_id=$2 FOR UPDATE', [id, unitId])).rows[0];
          if (!old) fail('Source not found.', 'not_found', 404);
          version(input.version, old.version);
          await db.query('UPDATE wfm_sources SET name=$2,config=$3,enabled=$4,version=version+1,updated_at=now(),created_by=$5,next_run_at=CASE WHEN $6 THEN now() ELSE next_run_at END WHERE id=$1', [id, text(input.name), JSON.stringify(config), input.enabled === true, actor, input.runNow === true]);
        } else {
          id = randomUUID();
          await db.query('INSERT INTO wfm_sources(id,unit_id,name,config,enabled,created_by) VALUES($1,$2,$3,$4,$5,$6)', [id, unitId, text(input.name), JSON.stringify(config), input.enabled === true, actor]);
        }
        await audit(db, unitId, actor, 'source.saved', id, {
          config,
          enabled: input.enabled === true
        });
        return serialize((await db.query('SELECT * FROM wfm_sources WHERE id=$1', [id])).rows[0]);
      });
    },
    async importBalances(unitId, input, actor, scope) {
      return transaction(pool, async db => {
        const unit = await readUnit(db, unitId, scope, true);
        if (!Array.isArray(input.balances) || input.balances.length > 1000) fail('Provide at most 1000 balance snapshots.');
        let inserted = 0;
        for (const b of input.balances) {
          if (!unit.config.agents.some(a => a.id === b.agentId)) fail('Unknown agent.');
          const value = {
            agentId: b.agentId,
            minutes: integer(b.remainingMinutes, 'Remaining paid leave minutes', 0, 1e7),
            asOf: instant(b.asOf),
            source: text(b.source),
            externalKey: text(b.externalKey, 'External key', 160)
          };
          if (Date.parse(value.asOf) > Date.now()) fail('Balance snapshots cannot be future-dated.');
          const old = (await db.query('SELECT * FROM wfm_time_off_balances WHERE unit_id=$1 AND external_key=$2', [unitId, value.externalKey])).rows[0];
          if (old) {
            if (hash({
              agentId: old.agent_id,
              minutes: old.remaining_minutes,
              asOf: old.as_of.toISOString(),
              source: old.source,
              externalKey: old.external_key
            }) !== hash(value)) fail('This HR reference already contains different data.', 'idempotency_conflict', 409);
            continue;
          }
          await db.query('INSERT INTO wfm_time_off_balances(id,unit_id,agent_id,remaining_minutes,as_of,source,external_key,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [randomUUID(), unitId, value.agentId, value.minutes, value.asOf, value.source, value.externalKey, actor]);
          inserted++;
        }
        await audit(db, unitId, actor, 'balances.imported', unitId, {
          inserted
        });
        return {
          inserted
        };
      });
    },
    async balances(unitId, scope, agentId) {
      const unit = await readUnit(pool, unitId, scope);
      if (agentId && (unit.config.sandbox || !unit.config.agents.some(a => a.id === agentId))) fail('Planning unit not found.', 'not_found', 404);
      const result = [];
      for (const a of unit.config.agents.filter(a => !agentId || a.id === agentId)) {
        const balance = await remainingBalance(pool, unitId, a.id);
        if (balance) result.push(balance);
      }
      return result;
    },
    async importAbsences(unitId, input, actor, scope) {
      await readUnit(pool, unitId, scope);
      if (!Array.isArray(input.absences) || input.absences.length > 100) fail('Provide at most 100 absences.');
      const results = [];
      // Each row is an independent, idempotent command with an explicit outcome.
      for (const a of input.absences) {
        try {
          const externalKey = text(a.externalKey, 'External reference', 100),
            source = text(a.source || 'HR', 'HR source', 80),
            request = await operations.createRequest(unitId, {
              kind: 'time_off',
              ...range(aligned(a.from), aligned(a.to)),
              reason: text(a.reason || 'HR absence import'),
              paid: a.paid !== false,
              hrReference: source + ':' + externalKey,
              commandId: 'hr:' + hash({
                unitId,
                source,
                externalKey
              })
            }, a.agentId);
          let status = request.status;
          if (a.approved === true && request.status === 'pending') {
            await operations.decideRequest(unitId, request.id, {
              version: request.version,
              status: 'approved',
              reason: 'HR approval: ' + externalKey
            }, actor, scope);
            status = 'approved';
          }
          results.push({
            externalKey,
            id: request.id,
            status
          });
        } catch (error) {
          results.push({
            externalKey: a.externalKey,
            code: error.code || 'import_failed',
            error: error.code ? error.message : 'HR import failed.'
          });
        }
      }
      return {
        results
      };
    }
  };
}
async function authorizeSource(pool, source, unit) {
  return authorizeWfmOperation(pool, source.created_by, unit, 'workforce:import');
}
export async function queueDueSources(pool, {
  authorize = authorizeSource
} = {}) {
  const sources = (await pool.query('SELECT id,unit_id FROM wfm_sources WHERE enabled=true AND next_run_at<=now() ORDER BY next_run_at LIMIT 5')).rows;
  let queued = 0;
  for (const candidate of sources) await transaction(pool, async db => {
    const unit = await readUnit(db, candidate.unit_id, null, true),
      source = (await db.query('SELECT * FROM wfm_sources WHERE id=$1 AND enabled=true AND next_run_at<=now() FOR UPDATE', [candidate.id])).rows[0];
    if (!source) return;
    if (!(await authorize(pool, source, unit))) {
      await db.query("UPDATE wfm_sources SET enabled=false,last_error='{\"code\":\"authorization_revoked\"}',version=version+1 WHERE id=$1", [source.id]);
      await audit(db, unit.id, source.created_by, 'source.disabled', source.id, {
        reason: 'authorization_revoked'
      });
      return;
    }
    const availableTo = new Date(Math.floor(Date.now() / STEP) * STEP).toISOString(),
      from = source.last_to ? source.last_to.toISOString() : new Date(Date.parse(availableTo) - source.config.initialDays * 86400000).toISOString(),
      to = new Date(Math.min(Date.parse(availableTo), Date.parse(from) + Math.floor(100000 / Math.max(1, unit.config.groups.length)) * STEP)).toISOString();
    if (from >= to) {
      await db.query('UPDATE wfm_sources SET next_run_at=$2,updated_at=now() WHERE id=$1', [source.id, new Date(Date.parse(availableTo) + STEP).toISOString()]);
      return;
    }
    const input = {
        name: source.name,
        from,
        to,
        jobKind: 'native_history',
        sourceId: source.id,
        autoCommit: source.config.autoCommit,
        unitSnapshot: unit
      },
      requestKey = 'source:' + source.id + ':' + source.next_run_at.toISOString();
    await db.query('INSERT INTO wfm_jobs(id,unit_id,kind,input,request_key,request_hash,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(unit_id,created_by,request_key) DO NOTHING', [randomUUID(), unit.id, 'native_history', JSON.stringify(input), requestKey, hash(input), source.created_by]);
    await db.query("UPDATE wfm_sources SET next_run_at=now()+make_interval(hours=>$2),last_error=NULL,updated_at=now() WHERE id=$1", [source.id, source.config.cadenceHours]);
    queued++;
  });
  return queued;
}
