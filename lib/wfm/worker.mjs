import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { aligned, fail, range, WfmError } from './domain.mjs';
import { nativeHistory } from './history.mjs';
import { audit, datasetFacts, importForecast, insertDataset, insertForecast, readAgents, readForecast, readUnit, transaction } from './store.mjs';
import { mergeFacts } from './history.mjs';
import { insertSchedule, scheduleContext } from './operations.mjs';
import { getPostgresPool } from '../postgres.mjs';
import { adminRuntimeLogger } from '../runtime-logging.mjs';
import { queueDueSources } from './integrations.mjs';
import { authorizeWfmOperation, jobPermission } from './authorization.mjs';
export async function claimJob(pool, jobId = null) {
  return transaction(pool, async db => {
    await db.query("UPDATE wfm_jobs SET status='failed',stage='failed',error='{\"code\":\"retry_exhausted\",\"message\":\"Worker lease expired three times. Submit a new command.\"}',input='{}' WHERE status='running' AND lease_until<now() AND attempts>=3 AND ($1::uuid IS NULL OR id=$1)", [jobId]);
    const row = (await db.query("SELECT * FROM wfm_jobs WHERE ($1::uuid IS NULL OR id=$1) AND (status='queued' OR (status='running' AND lease_until<now())) AND attempts<3 ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1", [jobId])).rows[0];
    if (!row) return null;
    const token = randomUUID();
    await db.query("UPDATE wfm_jobs SET status='running',stage='computing',lease_token=$2,lease_until=now()+interval '90 seconds',attempts=attempts+1,updated_at=now() WHERE id=$1", [row.id, token]);
    return {
      ...row,
      lease_token: token
    };
  });
}
function compute(payload, onWorker) {
  return new Promise((resolve, reject) => {
    // An actual Node worker keeps CPU-bound forecasting off the Next.js event loop.
    const worker = new Worker(path.resolve(process.cwd(), 'lib/wfm/compute-worker.mjs'), {
      workerData: payload,
      resourceLimits: {
        maxOldGenerationSizeMb: 512
      }
    });
    onWorker(worker);
    const timeout = setTimeout(() => {
      void worker.terminate();
      reject(new WfmError('Computation exceeded five minutes. Reduce the planning scope.', 'compute_timeout', 408));
    }, 300000);
    worker.once('message', message => {
      clearTimeout(timeout);
      if (message.error) reject(new WfmError(message.error.message, message.error.code, message.error.status, message.error.details));else resolve(message.result);
    });
    worker.once('error', error => {
      clearTimeout(timeout);
      reject(error);
    });
    worker.once('exit', code => {
      clearTimeout(timeout);
      if (code !== 0) reject(new Error(`Workforce compute worker exited (${code}).`));
    });
  });
}
export async function runNextJob(pool, {
  inlineCompute,
  jobId
} = {}) {
  const job = await claimJob(pool, jobId);
  if (!job) return null;
  let child,
    stopped = false;
  const timer = setInterval(async () => {
    try {
      const result = await pool.query("UPDATE wfm_jobs SET lease_until=now()+interval '90 seconds',updated_at=now() WHERE id=$1 AND status='running' AND lease_token=$2 RETURNING id", [job.id, job.lease_token]);
      if (!result.rowCount) {
        stopped = true;
        await child?.terminate();
      }
    } catch (error) {
      adminRuntimeLogger.warn('wfm_lease_refresh_failed', {
        jobId: job.id,
        error: error.message
      });
    }
  }, 15000);
  timer.unref();
  try {
    const input = job.input,
      unit = input.unitSnapshot,
      current = await readUnit(pool, job.unit_id);
    if (current.version !== unit.version) fail('Planning settings changed. Submit a new job.', 'unit_version_conflict', 409);
    const permission = jobPermission(job.kind);
    if (!(await authorizeWfmOperation(pool, job.created_by, current, permission))) fail('The submitting user no longer has permission for this planning unit.', 'authorization_revoked', 403);
    const payload = {
      kind: job.kind,
      unit,
      input
    };
    let result;
    if (job.kind === 'native_history') result = await nativeHistory(pool, unit, input);else if (job.kind === 'forecast') {
      Object.assign(input, range(aligned(input.from), aligned(input.to), 42));
      const datasets = [];
      for (const d of input.datasetSnapshot) datasets.push({
        ...d,
        facts: await datasetFacts(pool, d.id)
      });
      payload.facts = mergeFacts(datasets, input.precedence || []);
      if (datasets[0].kind === 'forecast') result = importForecast(unit, payload.facts, input);
    } else if (job.kind === 'schedule') {
      payload.forecast = await readForecast(pool, input.forecastId, unit.id);
      payload.agents = await readAgents(pool, unit);
      payload.context = await scheduleContext(pool, unit, {
        from: input.from || payload.forecast.summary.from,
        to: input.to || payload.forecast.summary.to
      });
    }
    if (!result) result = inlineCompute ? await inlineCompute(payload) : await compute(payload, value => {
      child = value;
    });
    if (stopped) return {
      id: job.id,
      status: 'canceled'
    };
    return await transaction(pool, async db => {
      // Lock the unit, then fence the job before writing output. Canceled workers cannot commit.
      const live = await readUnit(db, unit.id, null, true);
      if (live.version !== unit.version) fail('Planning settings changed during computation. Submit a new job.', 'unit_version_conflict', 409);
      if (!(await authorizeWfmOperation(db, job.created_by, live, permission))) fail('The submitting user lost access while this job was running.', 'authorization_revoked', 403);
      const owned = (await db.query("SELECT id FROM wfm_jobs WHERE id=$1 AND status='running' AND lease_token=$2 FOR UPDATE", [job.id, job.lease_token])).rowCount;
      if (!owned) return {
        id: job.id,
        status: 'canceled'
      };
      let saved;
      if (['import', 'sample', 'native_history'].includes(job.kind)) {
        saved = await insertDataset(db, unit, {
          ...input,
          source: job.kind === 'sample' ? 'synthetic' : job.kind === 'native_history' ? 'native' : 'csv'
        }, result, job.created_by);
        if (input.sourceId) {
          if (result.validation.valid) {
            if (input.autoCommit) await db.query("UPDATE wfm_datasets SET status='committed',committed_at=COALESCE(committed_at,now()) WHERE id=$1", [saved.id]);
            await db.query('UPDATE wfm_sources SET last_to=GREATEST(last_to,$2::timestamptz),last_error=NULL,updated_at=now() WHERE id=$1 AND unit_id=$3', [input.sourceId, input.to, unit.id]);
          } else await db.query("UPDATE wfm_sources SET last_error='{\"code\":\"invalid_history\"}',updated_at=now() WHERE id=$1", [input.sourceId]);
        }
        saved = {
          id: saved.id,
          status: saved.status,
          validation: saved.validation
        };
      } else if (job.kind === 'forecast') saved = await insertForecast(db, unit, {
        ...input,
        unitSnapshot: unit
      }, result, job.created_by);else saved = await insertSchedule(db, unit, input, result, job.created_by);
      const output = {
        resource: ['import', 'native_history', 'sample'].includes(job.kind) ? 'datasets' : job.kind === 'forecast' ? 'forecasts' : 'schedules',
        id: saved.id,
        ...(saved.validation ? {
          validation: saved.validation
        } : {}),
        ...(saved.summary ? {
          summary: saved.summary
        } : {})
      };
      await db.query("UPDATE wfm_jobs SET status='completed',stage='completed',result=$3,input=$4,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2", [job.id, job.lease_token, JSON.stringify(output), JSON.stringify({
        name: input.name,
        unitVersion: unit.version,
        datasetSnapshot: input.datasetSnapshot
      })]);
      await audit(db, unit.id, job.created_by, 'job.completed', job.id, {
        output
      });
      return {
        id: job.id,
        status: 'completed',
        result: output
      };
    });
  } catch (error) {
    const detail = {
      code: error instanceof WfmError ? error.code : 'worker_failed',
      message: error instanceof WfmError ? error.message : 'Workforce processing failed. Check the worker logs.',
      details: error instanceof WfmError ? error.details : {}
    };
    adminRuntimeLogger.error('wfm_job_failed', {
      jobId: job.id,
      error: error.message
    });
    const failed = await pool.query("UPDATE wfm_jobs SET status='failed',stage='failed',error=$3,input='{}',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND lease_token=$2 AND status='running'", [job.id, job.lease_token, JSON.stringify(detail)]);
    if (failed.rowCount && job.input.sourceId) await pool.query('UPDATE wfm_sources SET last_error=$2,updated_at=now() WHERE id=$1', [job.input.sourceId, JSON.stringify(detail)]);
    return {
      id: job.id,
      status: failed.rowCount ? 'failed' : 'canceled',
      ...(failed.rowCount ? {
        error: detail
      } : {})
    };
  } finally {
    clearInterval(timer);
    await child?.terminate();
  }
}
const KEY = Symbol.for('contact-center.wfm-worker');
export function startWfmWorker() {
  if (globalThis[KEY]) return globalThis[KEY];
  let running = false;
  const tick = async () => {
    if (running) return;
    const pool = getPostgresPool();
    if (!pool) return;
    running = true;
    try {
      await queueDueSources(pool);
      await runNextJob(pool);
    } catch (error) {
      adminRuntimeLogger.error('wfm_worker_failed', {
        error: error.message
      });
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, 3000);
  timer.unref();
  globalThis[KEY] = {
    timer,
    stop() {
      clearInterval(timer);
      delete globalThis[KEY];
    }
  };
  void tick();
  return globalThis[KEY];
}
