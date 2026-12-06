import { randomUUID } from 'node:crypto';
import { aligned, fail, hash, ids, integer, normalizeUnit, number, pagination, range, text, version } from './domain.mjs';
import { allocateBids, normalizeSchedule, scheduleCoverage, scorecards, validateSchedule } from './scheduling.mjs';
import { assertForecastCompatible, audit, notifyAgents, readAgents, readForecast, readResource, readUnit, serialize, transaction, uuid } from './store.mjs';
import { placeActivity, proposeActivity } from './activities.mjs';
import { leaveCost, remainingBalance } from './integrations.mjs';
import { authorizeWfmOperation } from './authorization.mjs';
import { requestPublishesSchedule } from './request-permissions.mjs';
export async function scheduleContext(db, unit, document, excludeId = null) {
  const agentIds = unit.config.agents.map(a => a.id);
  const revisions = (await db.query(`SELECT s.unit_id,r.document FROM wfm_schedules s JOIN wfm_schedule_revisions r ON r.schedule_id=s.id AND r.revision=s.published_revision JOIN wfm_units u ON u.id=s.unit_id
    WHERE s.id IS DISTINCT FROM $1::uuid AND s.from_at<$3::timestamptz+interval '14 days' AND s.to_at>$2::timestamptz-interval '14 days'
    AND (s.unit_id=$4 OR (NOT $5 AND COALESCE((u.config->>'sandbox')::boolean,false)=false))`, [excludeId, document.from, document.to, unit.id, unit.config.sandbox])).rows;
  const otherShifts = revisions.flatMap(r => r.document.shifts.map(s => ({
    ...s,
    planningUnitId: r.unit_id
  }))).filter(s => agentIds.includes(s.agentId) || s.planningUnitId === unit.id);
  const timeOff = (await db.query("SELECT r.agent_id,r.data FROM wfm_requests r JOIN wfm_units u ON u.id=r.unit_id WHERE r.status='approved' AND r.kind='time_off' AND r.agent_id=ANY($1) AND (r.unit_id=$2 OR (NOT $3 AND COALESCE((u.config->>'sandbox')::boolean,false)=false))", [agentIds, unit.id, unit.config.sandbox])).rows.map(r => ({
    agentId: r.agent_id,
    ...r.data
  }));
  return {
    otherShifts,
    timeOff
  };
}
export async function insertSchedule(db, unit, input, document, actor) {
  document = {
    ...document,
    ...normalizeSchedule(document, unit)
  };
  const id = randomUUID();
  await db.query('INSERT INTO wfm_schedules(id,unit_id,name,from_at,to_at,forecast_id,draft,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [id, unit.id, text(input.name || 'Schedule'), document.from, document.to, input.forecastId || null, JSON.stringify(document), actor]);
  await audit(db, unit.id, actor, 'schedule.created', id);
  return {
    id,
    document
  };
}
async function lockAgents(db, agentIds) {
  for (const id of [...new Set(agentIds)].sort()) await db.query("SELECT pg_advisory_xact_lock(hashtextextended('wfm-agent:'||$1,0))", [id]);
}
async function publish(db, unit, schedule, input, actor) {
  await lockAgents(db, unit.config.agents.map(a => a.id));
  const document = normalizeSchedule(schedule.draft, unit),
    agents = await readAgents(db, unit),
    context = await scheduleContext(db, unit, document, schedule.id);
  const validation = validateSchedule(document, unit, agents, context);
  if (!validation.valid) fail('The schedule violates workforce rules.', 'infeasible_schedule', 409, validation);
  const forecast = schedule.forecast_id ? await readForecast(db, schedule.forecast_id, unit.id) : null,
    coverage = forecast ? scheduleCoverage(document, forecast) : null;
  if (forecast) {
    if (forecast.status !== 'approved') fail('Approve the linked forecast before publishing.', 'unapproved_forecast', 409);
    assertForecastCompatible(forecast, unit);
  }
  if (coverage && (coverage.uncoveredMinutes || coverage.unknownIntervals) && input.acknowledgeCoverage !== true) fail('Review and acknowledge uncovered demand before publishing.', 'coverage_gap', 409, {
    uncoveredMinutes: coverage.uncoveredMinutes,
    unknownIntervals: coverage.unknownIntervals
  });
  const revision = schedule.published_revision + 1;
  await db.query('INSERT INTO wfm_schedule_revisions(schedule_id,revision,document,published_by) VALUES($1,$2,$3,$4)', [schedule.id, revision, JSON.stringify({
    ...document,
    unitVersion: unit.version,
    coverage
  }), actor]);
  await db.query('UPDATE wfm_schedules SET published_revision=$2,version=version+1,updated_at=now() WHERE id=$1', [schedule.id, revision]);
  const previous = (await db.query('DELETE FROM wfm_agent_calendar WHERE schedule_id=$1 RETURNING agent_id', [schedule.id])).rows.map(r => r.agent_id);
  if (!unit.config.sandbox) {
    for (const shift of document.shifts) for (const a of shift.activities) await db.query('INSERT INTO wfm_agent_calendar(id,unit_id,schedule_id,revision,agent_id,starts_at,ends_at,activity,group_id,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [randomUUID(), unit.id, schedule.id, revision, shift.agentId, a.start, a.end, a.activity, a.groupId, JSON.stringify({
      shiftId: shift.id,
      activityId: a.id,
      shiftLocked: shift.locked,
      shiftStart: shift.start,
      shiftEnd: shift.end,
      paid: a.paid,
      timezone: unit.timezone
    })]);
    await notifyAgents(db, unit.id, [...previous, ...document.shifts.map(s => s.agentId)], 'schedule_published', {
      scheduleId: schedule.id,
      revision,
      from: document.from,
      to: document.to
    });
  }
  await audit(db, unit.id, actor, 'schedule.published', schedule.id, {
    revision,
    sandbox: unit.config.sandbox,
    acknowledgeCoverage: input.acknowledgeCoverage === true
  });
  return {
    id: schedule.id,
    revision,
    version: schedule.version + 1,
    validation,
    coverage
  };
}
export function createOperations(store) {
  const pool = store.pool;
  return {
    async retention(unitId, input, actor, scope) {
      return transaction(pool, async db => {
        await readUnit(db, unitId, scope, true);
        const before = aligned(input.before);
        if (Date.parse(before) > Date.now() - 30 * 86400000) fail('Retain at least thirty days of operational records.');
        const jobs = (await db.query("SELECT id FROM wfm_jobs WHERE unit_id=$1 AND created_at<$2 AND status IN ('completed','failed','canceled') ORDER BY id", [unitId, before])).rows.map(r => r.id),
          datasets = (await db.query("SELECT id FROM wfm_datasets WHERE unit_id=$1 AND created_at<$2 AND status='invalid' ORDER BY id", [unitId, before])).rows.map(r => r.id),
          notifications = (await db.query('SELECT id FROM wfm_notifications WHERE unit_id=$1 AND acknowledged_at<$2 ORDER BY id', [unitId, before])).rows.map(r => r.id);
        const counts = {
            jobs: jobs.length,
            invalidDatasets: datasets.length,
            acknowledgedNotifications: notifications.length
          },
          previewHash = hash({
            unitId,
            before,
            jobs,
            datasets,
            notifications
          });
        if (input.apply === true) {
          if (input.previewHash !== previewHash) fail('Retention candidates changed. Refresh the preview.', 'version_conflict', 409);
          await db.query('DELETE FROM wfm_jobs WHERE id=ANY($1::uuid[])', [jobs]);
          await db.query('DELETE FROM wfm_interval_facts WHERE dataset_id=ANY($1::uuid[])', [datasets]);
          await db.query('DELETE FROM wfm_datasets WHERE id=ANY($1::uuid[])', [datasets]);
          await db.query('DELETE FROM wfm_notifications WHERE id=ANY($1::bigint[])', [notifications]);
          await audit(db, unitId, actor, 'retention.applied', unitId, {
            before,
            counts
          });
        }
        return {
          before,
          counts,
          previewHash,
          applied: input.apply === true,
          retained: 'Committed history, forecasts, schedule revisions, pending notifications, HR balances and audit records are retained.'
        };
      });
    },
    async engagementPreferences(unitId, agentId, input) {
      const read = async db => {
        const unit = await readUnit(db, unitId, null, input != null);
        if (unit.config.sandbox || !unit.config.agents.some(a => a.id === agentId)) fail('Planning unit not found.', 'not_found', 404);
        const old = (await db.query('SELECT opt_in,display_name,version FROM wfm_engagement_preferences WHERE unit_id=$1 AND agent_id=$2', [unitId, agentId])).rows[0];
        if (input == null) return {
          enabled: unit.config.engagement.enabled && unit.config.engagement.publicRanking,
          optIn: old?.opt_in || false,
          displayName: old?.display_name || 'Agent',
          version: old?.version || 0
        };
        if (old) version(input.version, old.version);else if (input.version !== 0) fail('Preference changed. Reload before saving.', 'version_conflict', 409);
        if (typeof input.optIn !== 'boolean') fail('Provide an explicit ranking preference.');
        const name = text(input.displayName, 'Public display name', 40);
        const row = (await db.query('INSERT INTO wfm_engagement_preferences(unit_id,agent_id,opt_in,display_name) VALUES($1,$2,$3,$4) ON CONFLICT(unit_id,agent_id) DO UPDATE SET opt_in=EXCLUDED.opt_in,display_name=EXCLUDED.display_name,version=wfm_engagement_preferences.version+1,updated_at=now() RETURNING version', [unitId, agentId, input.optIn, name])).rows[0];
        await audit(db, unitId, agentId, 'engagement.preference', agentId, {
          optIn: input.optIn
        });
        return {
          optIn: input.optIn,
          displayName: name,
          version: row.version
        };
      };
      return input == null ? read(pool) : transaction(pool, read);
    },
    async leaderboard(unitId, agentId) {
      const unit = await readUnit(pool, unitId);
      if (unit.config.sandbox || !unit.config.agents.some(a => a.id === agentId)) fail('Planning unit not found.', 'not_found', 404);
      if (!unit.config.engagement.enabled || !unit.config.engagement.publicRanking) return [];
      const preferences = (await pool.query('SELECT agent_id,display_name FROM wfm_engagement_preferences WHERE unit_id=$1 AND opt_in=true', [unitId])).rows,
        observations = (await pool.query('SELECT *,day::text AS "day" FROM wfm_metric_observations WHERE unit_id=$1', [unitId])).rows;
      const cards = scorecards(unit, observations).filter(c => c.eligible && preferences.some(p => p.agent_id === c.agentId)).sort((a, b) => b.score - a.score || a.agentId.localeCompare(b.agentId));
      return cards.map(c => ({
        rank: cards.filter(x => x.score > c.score).length + 1,
        displayName: preferences.find(p => p.agent_id === c.agentId).display_name,
        score: c.score,
        me: c.agentId === agentId
      }));
    },
    async activity(unitId, id, input, actor, scope, preview = false) {
      return transaction(pool, async db => {
        const unit = await readUnit(db, unitId, scope, true),
          s = await readResource(db, 'wfm_schedules', id, unitId, true);
        version(input.version, s.version);
        if (preview) {
          if (!s.forecast_id) fail('Activity proposals require a forecast-linked schedule.');
          return {
            proposals: proposeActivity(s.draft, await readForecast(db, s.forecast_id, unitId), input),
            version: s.version
          };
        }
        const result = placeActivity(s.draft, input),
          document = normalizeSchedule(result.document, unit),
          validation = validateSchedule(document, unit, await readAgents(db, unit), await scheduleContext(db, unit, document, s.id));
        if (!validation.valid) fail('The activity violates workforce rules.', 'infeasible_activity', 409, validation);
        await db.query('UPDATE wfm_schedules SET draft=$2,version=version+1,updated_at=now() WHERE id=$1', [id, JSON.stringify(document)]);
        await audit(db, unitId, actor, 'activity.placed', id, {
          activity: input.activity,
          from: input.from,
          to: input.to,
          agentIds: input.agentIds,
          resourceIds: input.resourceIds
        });
        return {
          id,
          version: s.version + 1,
          validation
        };
      });
    },
    async schedule(unitId, id, scope) {
      const unit = await readUnit(pool, unitId, scope),
        s = await readResource(pool, 'wfm_schedules', id, unitId);
      const context = await scheduleContext(pool, unit, s.draft, id);
      const forecast = s.forecast_id ? await readForecast(pool, s.forecast_id, unitId) : null;
      return {
        ...s,
        validation: validateSchedule(s.draft, unit, await readAgents(pool, unit), context),
        coverage: forecast ? scheduleCoverage(s.draft, forecast) : null,
        revisions: (await pool.query('SELECT revision,published_by,published_at FROM wfm_schedule_revisions WHERE schedule_id=$1 ORDER BY revision DESC', [id])).rows.map(serialize)
      };
    },
    async saveSchedule(unitId, id, input, actor, scope) {
      return transaction(pool, async db => {
        const unit = await readUnit(db, unitId, scope, true),
          document = normalizeSchedule(input.document, unit);
        let s;
        if (id) {
          s = await readResource(db, 'wfm_schedules', id, unitId, true);
          version(input.version, s.version);
          const unlocked = ids(input.unlockShiftIds || [], 'Unlocked shifts', 10000);
          for (const locked of normalizeSchedule(s.draft, unit).shifts.filter(s => s.locked && !unlocked.includes(s.id))) if (hash(locked) !== hash(document.shifts.find(s => s.id === locked.id) || null)) fail('Unlock a committed shift explicitly before changing it.', 'locked_shift', 409);
        }
        const validation = validateSchedule(document, unit, await readAgents(db, unit), await scheduleContext(db, unit, document, id));
        // Invalid drafts may be saved and reviewed, but never published.
        if (!id) {
          if (input.forecastId) await readResource(db, 'wfm_forecasts', input.forecastId, unitId);
          return {
            ...(await insertSchedule(db, unit, input, document, actor)),
            validation
          };
        }
        await db.query('UPDATE wfm_schedules SET name=$2,from_at=$3,to_at=$4,draft=$5,version=version+1,updated_at=now() WHERE id=$1', [id, text(input.name || s.name), document.from, document.to, JSON.stringify(document)]);
        await audit(db, unitId, actor, 'schedule.saved', id, {
          validation
        });
        return {
          id,
          version: s.version + 1,
          validation
        };
      });
    },
    async publishSchedule(unitId, id, input, actor, scope) {
      return transaction(pool, async db => {
        const unit = await readUnit(db, unitId, scope, true),
          s = await readResource(db, 'wfm_schedules', id, unitId, true);
        version(input.version, s.version);
        return publish(db, unit, s, input, actor);
      });
    },
    async revision(unitId, id, revision, scope) {
      await readUnit(pool, unitId, scope);
      await readResource(pool, 'wfm_schedules', id, unitId);
      const row = (await pool.query('SELECT * FROM wfm_schedule_revisions WHERE schedule_id=$1 AND revision=$2', [id, integer(revision, 'Revision', 1, 1e9)])).rows[0];
      if (!row) fail('Revision not found.', 'not_found', 404);
      return serialize(row);
    },
    async selfUnits(agentId) {
      return (await store.units()).filter(u => !u.config.sandbox && u.config.agents.some(a => a.id === agentId)).map(u => ({
        id: u.id,
        name: u.name,
        timezone: u.timezone,
        workPlans: u.config.workPlans,
        agent: u.config.agents.find(a => a.id === agentId),
        groups: u.config.groups.map(g => ({
          id: g.id,
          name: g.name,
          channel: g.channel
        })),
        engagementEnabled: u.config.engagement.enabled
      }));
    },
    async selfSchedule(agentId, input) {
      const period = range(input.from, input.to, 62);
      return (await pool.query('SELECT id,unit_id,schedule_id,revision,starts_at,ends_at,activity,group_id,data FROM wfm_agent_calendar WHERE agent_id=$1 AND starts_at<$3 AND ends_at>$2 AND ($4::uuid IS NULL OR unit_id=$4) ORDER BY starts_at,id', [agentId, period.from, period.to, input.unitId ? uuid(input.unitId) : null])).rows.map(serialize);
    },
    async selfNotifications(agentId, after = 0) {
      const rows = (await pool.query('SELECT id,unit_id,kind,data,created_at,acknowledged_at FROM wfm_notifications WHERE agent_id=$1 AND id>$2 ORDER BY id LIMIT 100', [agentId, integer(after, 'Cursor', 0, Number.MAX_SAFE_INTEGER)])).rows.map(serialize);
      return {
        items: rows,
        nextCursor: rows.at(-1)?.id || String(after),
        hasMore: rows.length === 100
      };
    },
    async acknowledge(agentId, notificationId) {
      const row = (await pool.query('UPDATE wfm_notifications SET acknowledged_at=COALESCE(acknowledged_at,now()) WHERE id=$1 AND agent_id=$2 RETURNING id,acknowledged_at', [integer(notificationId, 'Notification', 1, Number.MAX_SAFE_INTEGER), agentId])).rows[0];
      if (!row) fail('Notification not found.', 'not_found', 404);
      return serialize(row);
    },
    async selfRequests(agentId, {
      page = 1,
      pageSize = 25
    } = {}) {
      const where = "agent_id=$1 OR (kind='trade' AND data->>'targetAgentId'=$1)",
        total = (await pool.query(`SELECT count(*)::int total FROM wfm_requests WHERE ${where}`, [agentId])).rows[0].total;
      const rows = (await pool.query(`SELECT * FROM wfm_requests WHERE ${where} ORDER BY created_at DESC,id LIMIT $2 OFFSET $3`, [agentId, pageSize, (page - 1) * pageSize])).rows;
      return {
        items: rows.map(serialize),
        pagination: pagination(page, pageSize, total)
      };
    },
    async tradeCandidates(agentId, input) {
      const unit = await readUnit(pool, input.unitId);
      if (unit.config.sandbox || !unit.config.agents.some(a => a.id === agentId)) fail('Planning unit not found.', 'not_found', 404);
      const schedule = await readResource(pool, 'wfm_schedules', input.scheduleId, unit.id),
        revision = (await pool.query('SELECT document FROM wfm_schedule_revisions WHERE schedule_id=$1 AND revision=$2', [schedule.id, schedule.published_revision])).rows[0];
      if (!revision) fail('Published schedule not found.', 'not_found', 404);
      const own = revision.document.shifts.find(s => s.id === input.shiftId && s.agentId === agentId),
        now = new Date().toISOString();
      if (!own || own.locked || own.start <= now) fail('Choose your future unlocked shift.');
      const agents = await readAgents(pool, unit),
        context = await scheduleContext(pool, unit, revision.document, schedule.id),
        out = [];
      const shiftsByAgent = new Map();
      for (const shift of revision.document.shifts) {
        if (!shiftsByAgent.has(shift.agentId)) shiftsByAgent.set(shift.agentId, []);
        shiftsByAgent.get(shift.agentId).push(shift);
      }
      for (const candidate of revision.document.shifts.filter(s => s.agentId !== agentId && !s.locked && s.start > now)) {
        const swap = s => s.id === own.id ? { ...s, agentId: candidate.agentId } : s.id === candidate.id ? { ...s, agentId } : s;
        const affected = new Set([agentId, candidate.agentId]);
        // Reject infeasible pairs cheaply before revalidating the complete revision.
        const pairUnit = { ...unit, config: { ...unit.config, agents: unit.config.agents.filter(a => affected.has(a.id)), activityResources: [] } },
          pairDocument = { ...revision.document, shifts: [...shiftsByAgent.get(agentId), ...shiftsByAgent.get(candidate.agentId)].map(swap) },
          pairContext = { ...context, otherShifts: context.otherShifts.filter(s => affected.has(s.agentId)) };
        if (!validateSchedule(pairDocument, pairUnit, agents, pairContext).valid) continue;
        const document = {
          ...revision.document,
          shifts: revision.document.shifts.map(swap)
        };
        if (validateSchedule(document, unit, agents, context).valid) out.push({
          scheduleId: schedule.id,
          revision: schedule.published_revision,
          shiftId: candidate.id,
          agentId: candidate.agentId,
          agentName: agents.find(a => a.id === candidate.agentId)?.name || candidate.agentId,
          start: candidate.start,
          end: candidate.end
        });
        if (out.length === 200) break;
      }
      return out;
    },
    async createRequest(unitId, input, agentId) {
      return transaction(pool, async db => {
        const unit = await readUnit(db, unitId, null, true);
        if (unit.config.sandbox || !unit.config.agents.some(a => a.id === agentId)) fail('Planning unit not found.', 'not_found', 404);
        const kind = input.kind;
        if (!['time_off', 'availability', 'preference', 'trade', 'opportunity', 'explanation'].includes(kind)) fail('Unknown request type.');
        const commandId = text(input.commandId, 'Command ID', 120),
          data = {
            reason: text(input.reason || 'Agent request', 'Reason', 1000)
          };
        if (['time_off', 'availability', 'explanation'].includes(kind)) Object.assign(data, range(aligned(input.from), aligned(input.to), 366));
        if (kind === 'time_off') {
          data.paid = input.paid !== false;
          data.hrReference = String(input.hrReference || '').slice(0, 200);
        }
        if (kind === 'preference') {
          data.preferredStart = integer(input.preferredStart, 'Preferred start', 0, 1439, 540);
          data.preferredChannels = ids(input.preferredChannels, 'Preferred channels', 6);
        }
        if (kind === 'trade') {
          data.scheduleId = uuid(input.scheduleId);
          data.shiftId = text(input.shiftId, 'Shift ID', 80);
          data.targetShiftId = text(input.targetShiftId, 'Target shift ID', 80);
          data.targetAgentId = text(input.targetAgentId, 'Target agent', 120);
          data.consented = false;
          const s = await readResource(db, 'wfm_schedules', data.scheduleId, unitId),
            r = (await db.query('SELECT document FROM wfm_schedule_revisions WHERE schedule_id=$1 AND revision=$2', [s.id, s.published_revision])).rows[0];
          if (!r?.document.shifts.some(s => s.id === data.shiftId && s.agentId === agentId) || !r.document.shifts.some(s => s.id === data.targetShiftId && s.agentId === data.targetAgentId) || agentId === data.targetAgentId) fail('Select two distinct published shifts and their owners.');
          data.revision = s.published_revision;
        }
        if (kind === 'opportunity') {
          data.roundId = uuid(input.roundId);
          data.optionId = text(input.optionId, 'Option ID', 80);
          const round = await readResource(db, 'wfm_rounds', data.roundId, unitId);
          if (round.kind !== 'opportunity' || round.status !== 'open' || !round.data.agentIds.includes(agentId) || !round.data.options.some(o => o.id === data.optionId && o.quota > 0 && (!o.agentIds?.length || o.agentIds.includes(agentId)))) fail('Opportunity is not available.');
        }
        if (kind === 'explanation') data.activity = text(input.activity, 'Activity', 80);
        const existing = (await db.query('SELECT * FROM wfm_requests WHERE agent_id=$1 AND request_key=$2', [agentId, commandId])).rows[0];
        if (existing) {
          if (existing.unit_id !== unitId || existing.kind !== kind || JSON.stringify(existing.data) !== JSON.stringify(JSON.parse(JSON.stringify(data)))) {
            // JSONB key order differs: compare canonical key ordering below.
            const canonical = v => JSON.stringify(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)));
            if (existing.unit_id !== unitId || existing.kind !== kind || canonical(existing.data) !== canonical(data)) fail('Command ID was reused.', 'idempotency_conflict', 409);
          }
          return serialize(existing);
        }
        const id = randomUUID();
        const row = (await db.query('INSERT INTO wfm_requests(id,unit_id,agent_id,kind,data,request_key) VALUES($1,$2,$3,$4,$5,$6) RETURNING *', [id, unitId, agentId, kind, JSON.stringify(data), commandId])).rows[0];
        await audit(db, unitId, agentId, 'request.created', id, {
          kind
        });
        return serialize(row);
      });
    },
    async selfRequestAction(id, input, agentId) {
      return transaction(pool, async db => {
        const row = (await db.query('SELECT * FROM wfm_requests WHERE id=$1 AND (agent_id=$2 OR (kind=\'trade\' AND data->>\'targetAgentId\'=$2)) FOR UPDATE', [uuid(id), agentId])).rows[0];
        if (!row) fail('Request not found.', 'not_found', 404);
        version(input.version, row.version);
        if (row.status !== 'pending') fail('Request is no longer pending.', 'invalid_transition', 409);
        if (input.action === 'consent' && row.kind === 'trade' && row.data.targetAgentId === agentId) {
          row.data.consented = true;
          await db.query('UPDATE wfm_requests SET data=$2,version=version+1,updated_at=now() WHERE id=$1', [id, JSON.stringify(row.data)]);
        } else if (input.action === 'cancel' && row.agent_id === agentId) await db.query("UPDATE wfm_requests SET status='canceled',version=version+1,updated_at=now() WHERE id=$1", [id]);else fail('This action is not allowed.', 'forbidden', 403);
        await audit(db, row.unit_id, agentId, 'request.' + input.action, id);
        return {
          id,
          version: row.version + 1
        };
      });
    },
    async decideRequest(unitId, id, input, actor, scope) {
      return transaction(pool, async db => {
        const unit = await readUnit(db, unitId, scope, true),
          request = await readResource(db, 'wfm_requests', id, unitId, true);
        version(input.version, request.version);
        if (request.status !== 'pending') fail('Request is no longer pending.', 'invalid_transition', 409);
        if (!['approved', 'denied'].includes(input.status)) fail('Choose approved or denied.');
        if (requestPublishesSchedule(request, input.status) && !await authorizeWfmOperation(db, actor, unit, 'workforce:publish')) fail('Publishing permission for this unit is required to approve this request.', 'forbidden', 403);
        const reason = text(input.reason, 'Decision reason', 1000);
        let balanceConsumedMinutes = null;
        if (input.status === 'approved') {
          const rule = unit.config.agents.find(a => a.id === request.agent_id);
          if (!rule) fail('The agent no longer belongs to this unit.');
          if (request.kind === 'time_off') {
            await lockAgents(db, [request.agent_id]);
            const approved = (await db.query("SELECT agent_id,data FROM wfm_requests WHERE unit_id=$1 AND kind='time_off' AND status='approved' AND (data->>'from')::timestamptz<$3 AND (data->>'to')::timestamptz>$2", [unitId, request.data.from, request.data.to])).rows;
            if (approved.some(r => r.agent_id === request.agent_id)) fail('This agent already has approved time off in the requested period.', 'overlapping_time_off', 409);
            const boundaries = [request.data.from, ...approved.map(r => r.data.from).filter(at => at >= request.data.from && at < request.data.to)];
            if (boundaries.some(at => new Set(approved.filter(r => r.data.from <= at && r.data.to > at).map(r => r.agent_id)).size >= unit.config.timeOffLimit)) fail('The time-off allowance is exhausted.', 'allowance_exhausted', 409);
            const conflict = await db.query("SELECT 1 FROM wfm_agent_calendar WHERE agent_id=$1 AND starts_at<$3 AND ends_at>$2 AND activity NOT IN ('time_off','unavailable') LIMIT 1", [request.agent_id, request.data.from, request.data.to]);
            if (conflict.rowCount) fail('Adjust and publish the affected shifts before approving time off.', 'published_shift_conflict', 409);
            const balance = await remainingBalance(db, unitId, request.agent_id);
            if (balance && request.data.paid !== false) {
              balanceConsumedMinutes = leaveCost(unit, request.agent_id, request.data);
              if (balanceConsumedMinutes > balance.availableMinutes) fail('The HR leave balance is insufficient.', 'insufficient_leave_balance', 409, {
                requestedMinutes: balanceConsumedMinutes,
                availableMinutes: balance.availableMinutes
              });
            }
          } else if (['availability', 'preference'].includes(request.kind)) {
            if (request.kind === 'availability') {
              await lockAgents(db, [request.agent_id]);
              const conflict = await db.query("SELECT 1 FROM wfm_agent_calendar WHERE agent_id=$1 AND ends_at>now() AND activity NOT IN ('time_off','unavailable') AND (starts_at<$2 OR ends_at>$3) LIMIT 1", [request.agent_id, request.data.from, request.data.to]);
              if (conflict.rowCount) fail('The new availability excludes published work. Resolve the affected schedules first.', 'published_shift_conflict', 409);
              rule.availability = [{
                from: request.data.from,
                to: request.data.to
              }];
            } else Object.assign(rule, {
              preferredStart: request.data.preferredStart,
              preferredChannels: request.data.preferredChannels
            });
            const normalized = normalizeUnit(unit);
            await db.query('UPDATE wfm_units SET config=$2,version=version+1,updated_at=now() WHERE id=$1', [unitId, JSON.stringify(normalized.config)]);
          } else if (request.kind === 'trade') {
            if (!request.data.consented) fail('The other agent must consent to the trade.', 'consent_required', 409);
            const s = await readResource(db, 'wfm_schedules', request.data.scheduleId, unitId, true);
            if (s.published_revision !== request.data.revision) fail('The published schedule changed. Submit a new trade.', 'revision_conflict', 409);
            const previous = (await db.query('SELECT document FROM wfm_schedule_revisions WHERE schedule_id=$1 AND revision=$2', [s.id, s.published_revision])).rows[0].document;
            if (hash(normalizeSchedule(s.draft, unit).shifts) !== hash(previous.shifts)) fail('Publish or resolve existing draft changes before a trade.', 'draft_conflict', 409);
            const a = s.draft.shifts.find(s => s.id === request.data.shiftId),
              b = s.draft.shifts.find(s => s.id === request.data.targetShiftId);
            if (!a || !b || a.locked || b.locked || a.start < new Date().toISOString() || b.start < new Date().toISOString()) fail('Only future unlocked whole shifts can be traded.');
            [a.agentId, b.agentId] = [b.agentId, a.agentId];
            await db.query('UPDATE wfm_schedules SET draft=$2 WHERE id=$1', [s.id, JSON.stringify(s.draft)]);
            await publish(db, unit, s, {
              acknowledgeCoverage: true
            }, actor);
          } else if (request.kind === 'opportunity') {
            const r = await readResource(db, 'wfm_rounds', request.data.roundId, unitId, true),
              o = r.data.options.find(o => o.id === request.data.optionId);
            if (r.status !== 'open' || !o || o.quota < 1 || o.agentIds?.length && !o.agentIds.includes(request.agent_id)) fail('Opportunity is no longer available.', 'capacity_exhausted', 409);
            if (o.type === 'vto') {
              const s = await readResource(db, 'wfm_schedules', o.scheduleId, unitId, true),
                previous = (await db.query('SELECT document FROM wfm_schedule_revisions WHERE schedule_id=$1 AND revision=$2', [s.id, s.published_revision])).rows[0];
              if (s.published_revision !== o.revision || !previous || hash(normalizeSchedule(s.draft, unit).shifts) !== hash(previous.document.shifts)) fail('The offered schedule changed. Create a new VTO option.', 'revision_conflict', 409);
              const shift = s.draft.shifts.find(s => s.id === o.shiftId && s.agentId === request.agent_id);
              if (!shift || shift.locked || shift.start <= new Date().toISOString()) fail('VTO requires the offered future unlocked shift.');
              s.draft.shifts = s.draft.shifts.filter(s => s.id !== shift.id);
              await db.query('UPDATE wfm_schedules SET draft=$2 WHERE id=$1', [s.id, JSON.stringify(s.draft)]);
              await publish(db, unit, s, {
                acknowledgeCoverage: input.acknowledgeCoverage === true
              }, actor);
            } else {
              const draft = normalizeSchedule({
                from: r.data.from,
                to: r.data.to,
                shifts: [{
                  ...o.shift,
                  agentId: request.agent_id,
                  id: randomUUID()
                }]
              }, unit);
              const created = await insertSchedule(db, unit, {
                  name: r.name
                }, draft, actor),
                s = await readResource(db, 'wfm_schedules', created.id, unitId, true);
              await publish(db, unit, s, {
                acknowledgeCoverage: true
              }, actor);
            }
            o.quota--;
            await db.query('UPDATE wfm_rounds SET data=$2,version=version+1 WHERE id=$1', [r.id, JSON.stringify(r.data)]);
          }
        }
        await db.query('UPDATE wfm_requests SET status=$2,decision=$3,version=version+1,updated_at=now() WHERE id=$1', [id, input.status, JSON.stringify({
          actor,
          reason,
          balanceConsumedMinutes,
          acknowledgedCoverage: input.acknowledgeCoverage === true,
          at: new Date().toISOString()
        })]);
        await notifyAgents(db, unitId, [request.agent_id, ...(request.kind === 'trade' ? [request.data.targetAgentId] : [])], 'request_decided', {
          requestId: id,
          status: input.status,
          reason
        });
        await audit(db, unitId, actor, 'request.decided', id, {
          status: input.status,
          acknowledgedCoverage: input.acknowledgeCoverage === true,
          reason
        });
        return {
          id,
          status: input.status,
          version: request.version + 1
        };
      });
    },
    async saveRound(unitId, id, input, actor, scope) {
      return transaction(pool, async db => {
        const unit = await readUnit(db, unitId, scope, true);
        if (!['work_plan', 'schedule_set', 'opportunity', 'contest'].includes(input.kind)) fail('Unknown round kind.');
        const period = range(input.from, input.to, 366),
          agentIds = ids(input.agentIds || unit.config.agents.map(a => a.id), 'Eligible agents', 1000);
        if (agentIds.some(id => !unit.config.agents.some(a => a.id === id))) fail('Unknown eligible agent.');
        if (!Array.isArray(input.options) || input.options.length > 100) fail('Provide at most 100 options.');
        const options = input.options.map(o => {
          const value = {
            id: text(o.id, 'Option ID', 80),
            name: text(o.name),
            quota: integer(o.quota, 'Quota', 0, 1000, 1),
            agentIds: ids(o.agentIds || [], 'Eligible agents', 1000)
          };
          if (input.kind === 'work_plan') {
            if (!unit.config.workPlans.some(p => p.id === o.workPlanId)) fail('Unknown work plan.');
            value.workPlanId = o.workPlanId;
          }
          if (input.kind === 'schedule_set') {
            value.shifts = normalizeSchedule({
              ...period,
              shifts: (o.shifts || []).map(s => ({
                ...s,
                agentId: agentIds[0]
              }))
            }, unit).shifts;
          }
          if (input.kind === 'opportunity') {
            value.type = o.type === 'vto' ? 'vto' : 'extra_shift';
            if (value.type === 'vto') {
              value.scheduleId = uuid(o.scheduleId);
              value.shiftId = text(o.shiftId, 'Shift ID', 80);
              value.revision = integer(o.revision, 'Published revision', 1, 1e9);
              value.quota = Math.min(value.quota, 1);
            } else value.shift = normalizeSchedule({
              ...period,
              shifts: [{
                ...o.shift,
                agentId: agentIds[0]
              }]
            }, unit).shifts[0];
          }
          return value;
        });
        if (new Set(options.map(o => o.id)).size !== options.length) fail('Option IDs must be unique.');
        for (const option of options) {
          if (option.agentIds.some(id => !agentIds.includes(id))) fail('Option eligibility must be part of the round cohort.');
          if (option.type === 'vto') {
            const schedule = await readResource(db, 'wfm_schedules', option.scheduleId, unitId),
              revision = (await db.query('SELECT document FROM wfm_schedule_revisions WHERE schedule_id=$1 AND revision=$2', [schedule.id, option.revision])).rows[0],
              shift = revision?.document.shifts.find(s => s.id === option.shiftId);
            if (schedule.published_revision !== option.revision || !shift || shift.locked || shift.start <= new Date().toISOString() || !agentIds.includes(shift.agentId)) fail('VTO must reference a current future unlocked published shift in this cohort.');
            option.agentIds = [shift.agentId];
            option.shift = {
              start: shift.start,
              end: shift.end
            };
          }
        }
        const data = {
          ...period,
          agentIds,
          options,
          policy: input.policy === 'seniority' ? 'seniority' : 'submission_time',
          reward: String(input.reward || 'Recognition').slice(0, 200),
          metricIds: ids(input.metricIds || [], 'Metrics', 10),
          acknowledgedFairness: input.acknowledgedFairness === true
        };
        if (id) {
          const r = await readResource(db, 'wfm_rounds', id, unitId, true);
          version(input.version, r.version);
          if (r.status !== 'draft') fail('Only draft rounds can be edited.');
          await db.query('UPDATE wfm_rounds SET name=$2,kind=$3,data=$4,version=version+1,updated_at=now() WHERE id=$1', [id, text(input.name), input.kind, JSON.stringify(data)]);
        } else {
          id = randomUUID();
          await db.query('INSERT INTO wfm_rounds(id,unit_id,kind,name,data,created_by) VALUES($1,$2,$3,$4,$5,$6)', [id, unitId, input.kind, text(input.name), JSON.stringify(data), actor]);
        }
        await audit(db, unitId, actor, 'round.saved', id);
        return readResource(db, 'wfm_rounds', id, unitId);
      });
    },
    async roundAction(unitId, id, input, actor, scope) {
      return transaction(pool, async db => {
        const unit = await readUnit(db, unitId, scope, true),
          r = await readResource(db, 'wfm_rounds', id, unitId, true);
        version(input.version, r.version);
        const bids = (await db.query('SELECT * FROM wfm_bids WHERE round_id=$1', [id])).rows.map(serialize);
        if (input.action === 'preview') return allocateBids(r, bids, unit);
        let status,
          result = r.result;
        if (input.action === 'open' && r.status === 'draft') {
          if (!r.data.acknowledgedFairness) fail('Review eligibility and the allocation/reward policy before opening.');
          r.data.policySnapshot = {
            unitVersion: unit.version,
            agents: unit.config.agents.map(a => ({
              id: a.id,
              hiredAt: a.hiredAt
            })),
            workPlans: unit.config.workPlans,
            metrics: unit.config.engagement.metrics
          };
          status = 'open';
          await notifyAgents(db, unitId, r.data.agentIds, 'round_opened', {
            roundId: id,
            kind: r.kind,
            name: r.name
          });
        } else if (input.action === 'close' && r.status === 'open') status = 'closed';else if (input.action === 'cancel' && ['draft', 'open', 'closed'].includes(r.status)) status = 'canceled';else if (input.action === 'finalize' && r.status === 'closed') {
          status = 'finalized';
          if (r.kind === 'contest') {
            if (!unit.config.engagement.enabled) fail('Enable engagement first.');
            const observations = (await db.query('SELECT *,day::text AS "day" FROM wfm_metric_observations WHERE unit_id=$1', [unitId])).rows;
            const cohort = {
              ...unit,
              config: {
                ...unit.config,
                agents: unit.config.agents.filter(a => r.data.agentIds.includes(a.id)),
                engagement: {
                  ...unit.config.engagement,
                  metrics: (r.data.policySnapshot?.metrics || unit.config.engagement.metrics).filter(m => r.data.metricIds.includes(m.id))
                }
              }
            };
            const cards = scorecards(cohort, observations, {
              from: r.data.from.slice(0, 10),
              to: r.data.to.slice(0, 10)
            }).filter(c => c.eligible).sort((a, b) => b.score - a.score || a.agentId.localeCompare(b.agentId));
            result = {
              cards,
              winners: cards.filter(c => c.score === cards[0]?.score).map(c => c.agentId),
              reward: r.data.reward,
              rewardStatus: 'Recognition approved; external fulfillment is manual'
            };
          } else if (r.kind === 'opportunity') {
            result = {
              approvedRequests: (await db.query("SELECT count(*)::int n FROM wfm_requests WHERE unit_id=$1 AND kind='opportunity' AND status='approved' AND data->>'roundId'=$2", [unitId, r.id])).rows[0].n
            };
          } else {
            result = allocateBids(r, bids, unit);
            if (result.allocations.some(a => !unit.config.agents.some(x => x.id === a.agentId))) fail('The eligible workforce changed. Review and reopen a new round.', 'eligibility_changed', 409);
            if (r.kind === 'work_plan') {
              for (const a of result.allocations) {
                const planId = r.data.options.find(o => o.id === a.optionId).workPlanId;
                if (hash(unit.config.workPlans.find(p => p.id === planId) || null) !== hash(r.data.policySnapshot.workPlans.find(p => p.id === planId) || null)) fail('A published bid option changed. Start a new round.', 'bid_option_changed', 409);
                const agent = unit.config.agents.find(x => x.id === a.agentId);
                if ((agent.workPlanAssignments || []).some(a => a.from < r.data.to && a.to > r.data.from)) fail('A work-plan assignment already covers this bidding period.', 'assignment_conflict', 409);
                agent.workPlanAssignments = [...(agent.workPlanAssignments || []), { workPlanId: planId, from: r.data.from, to: r.data.to, roundId: r.id }];
              }
              await db.query('UPDATE wfm_units SET config=$2,version=version+1 WHERE id=$1', [unitId, JSON.stringify(normalizeUnit(unit).config)]);
            }
            if (r.kind === 'schedule_set') {
              const shifts = result.allocations.flatMap(a => r.data.options.find(o => o.id === a.optionId).shifts.map(s => ({
                  ...s,
                  id: randomUUID(),
                  agentId: a.agentId
                }))),
                document = normalizeSchedule({
                  from: r.data.from,
                  to: r.data.to,
                  shifts
                }, unit);
              const validation = validateSchedule(document, unit, await readAgents(db, unit), await scheduleContext(db, unit, document));
              if (!validation.valid) fail('Allocated schedules violate workforce rules.', 'infeasible_allocation', 409, validation);
              result.schedule = await insertSchedule(db, unit, {
                name: r.name
              }, document, actor);
            }
          }
          await notifyAgents(db, unitId, r.data.agentIds, 'round_finalized', {
            roundId: id,
            kind: r.kind
          });
        } else fail('This round transition is not allowed.', 'invalid_transition', 409);
        await db.query('UPDATE wfm_rounds SET status=$2,result=$3,data=$4,version=version+1,updated_at=now() WHERE id=$1', [id, status, JSON.stringify(result), JSON.stringify(r.data)]);
        await audit(db, unitId, actor, 'round.' + input.action, id, {
          status
        });
        return {
          id,
          status,
          result,
          version: r.version + 1
        };
      });
    },
    async selfRounds(agentId) {
      return (await pool.query("SELECT r.*,b.preferences AS my_preferences,b.version AS my_version FROM wfm_rounds r JOIN wfm_units u ON u.id=r.unit_id LEFT JOIN wfm_bids b ON b.round_id=r.id AND b.agent_id=$1 WHERE r.status IN ('open','closed','finalized') AND r.data->'agentIds' ? $1 AND COALESCE((u.config->>'sandbox')::boolean,false)=false ORDER BY r.created_at DESC", [agentId])).rows.map(r => ({
        id: r.id,
        unit_id: r.unit_id,
        kind: r.kind,
        name: r.name,
        status: r.status,
        version: r.version,
        bid: r.my_version ? {
          version: r.my_version,
          preferences: r.my_preferences
        } : null,
        data: {
          ...r.data,
          agentIds: undefined,
          policySnapshot: undefined,
          options: r.data.options.filter(o => !o.agentIds?.length || o.agentIds.includes(agentId)).map(({
            agentIds,
            ...o
          }) => ({
            ...o,
            shift: o.shift ? {
              ...o.shift,
              agentId: undefined
            } : undefined,
            shifts: o.shifts?.map(s => ({
              ...s,
              agentId: undefined
            }))
          }))
        },
        allocation: r.result?.allocations?.find(a => a.agentId === agentId) || null,
        recognition: r.result?.winners?.includes(agentId) ? r.result.reward : null
      }));
    },
    async bid(unitId, id, input, agentId) {
      return transaction(pool, async db => {
        const unit = await readUnit(db, unitId, null, true),
          r = await readResource(db, 'wfm_rounds', id, unitId, true);
        if (unit.config.sandbox || !r.data.agentIds.includes(agentId)) fail('Round not found.', 'not_found', 404);
        if (r.status !== 'open' || !['work_plan', 'schedule_set'].includes(r.kind)) fail('This round does not accept bids.');
        const preferences = ids(input.preferences, 'Ranked options', 100);
        if (!preferences.length || preferences.some(id => !r.data.options.some(o => o.id === id && (!o.agentIds.length || o.agentIds.includes(agentId))))) fail('Choose eligible options.');
        const old = (await db.query('SELECT * FROM wfm_bids WHERE round_id=$1 AND agent_id=$2 FOR UPDATE', [id, agentId])).rows[0];
        if (old) {
          if (input.version === 0) fail('Bid changed.', 'version_conflict', 409);
          version(input.version, old.version);
        } else if (input.version != null && input.version !== 0) fail('Bid changed.', 'version_conflict', 409);
        const row = (await db.query('INSERT INTO wfm_bids(round_id,agent_id,preferences) VALUES($1,$2,$3) ON CONFLICT(round_id,agent_id) DO UPDATE SET preferences=EXCLUDED.preferences,version=wfm_bids.version+1,updated_at=now() RETURNING *', [id, agentId, JSON.stringify(preferences)])).rows[0];
        await audit(db, unitId, agentId, 'bid.saved', id);
        return serialize(row);
      });
    },
    async recordMetrics(unitId, input, actor, scope) {
      return transaction(pool, async db => {
        const unit = await readUnit(db, unitId, scope, true);
        if (!Array.isArray(input.observations) || input.observations.length > 1000) fail('Provide at most 1000 observations.');
        let inserted = 0;
        for (const o of input.observations) {
          if (!unit.config.agents.some(a => a.id === o.agentId) || !unit.config.engagement.metrics.some(m => m.id === o.metric)) fail('Unknown metric or agent.');
          if (!/^\d{4}-\d{2}-\d{2}$/.test(o.day) || !Number.isFinite(Date.parse(o.day))) fail('Use an ISO day.');
          const values = [randomUUID(), unitId, o.agentId, o.metric, o.day, number(o.value, 'Value', 0, 1e9), integer(o.samples, 'Samples', 1, 1e9), text(o.source, 'Source'), text(o.externalKey, 'External key', 160), actor];
          const existing = (await db.query('SELECT agent_id,metric,day::text AS "day",value,sample_size,source FROM wfm_metric_observations WHERE unit_id=$1 AND external_key=$2', [unitId, o.externalKey])).rows[0];
          if (existing && hash(existing) !== hash({
            agent_id: values[2],
            metric: values[3],
            day: values[4],
            value: values[5],
            sample_size: values[6],
            source: values[7]
          })) fail('Evidence reference already contains a different observation.', 'idempotency_conflict', 409);
          const result = await db.query('INSERT INTO wfm_metric_observations(id,unit_id,agent_id,metric,day,value,sample_size,source,external_key,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(unit_id,external_key) DO NOTHING', values);
          inserted += result.rowCount;
        }
        await audit(db, unitId, actor, 'metrics.imported', unitId, {
          inserted
        });
        return {
          inserted
        };
      });
    },
    async scorecards(unitId, input, scope, agentId) {
      for (const key of ['from', 'to']) if (input[key] && !/^\d{4}-\d{2}-\d{2}$/.test(input[key])) fail('Scorecard dates must use YYYY-MM-DD.');
      if (input.from && input.to && input.from >= input.to) fail('The scorecard range must be positive.');
      const unit = await readUnit(pool, unitId, scope);
      if (agentId && (unit.config.sandbox || !unit.config.agents.some(a => a.id === agentId))) fail('Planning unit not found.', 'not_found', 404);
      const rows = (await pool.query('SELECT *,day::text AS "day" FROM wfm_metric_observations WHERE unit_id=$1', [unitId])).rows;
      return scorecards(unit, rows, {
        ...input,
        agentId
      });
    }
  };
}
