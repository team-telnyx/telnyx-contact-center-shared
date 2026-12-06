import { randomUUID } from "node:crypto";
import {
  evaluateSchedule,
  localParts,
  timeMinutes,
} from "../schedules/evaluator.mjs";
import { processError } from "./catalog.mjs";

function boundaries(policy) {
  const minutes = new Set([0, 1440]);
  const periods = [
    ...policy.schedule.weekly.flatMap((day) => day.periods),
    ...(policy.calendars || []).flatMap((c) =>
      c.definition.entries.flatMap((e) => e.periods || []),
    ),
  ];
  for (const period of periods) {
    minutes.add(timeMinutes(period.start));
    minutes.add(timeMinutes(period.end, true));
  }
  return [...minutes].sort((a, b) => a - b);
}
function spanEnd(cursor, p, points) {
  const local = localParts(cursor, p.schedule.timeZone);
  const next = points.find((m) => m > local.minute) ?? 1440;
  const end =
    Math.floor(cursor / 60000) * 60000 +
    Math.min(60, next - local.minute) * 60000;
  const last = localParts(end - 1, p.schedule.timeZone);
  const expected =
    local.minute + Math.floor((end - 1) / 60000) - Math.floor(cursor / 60000);
  return last.date === local.date && last.minute === expected
    ? end
    : Math.floor(cursor / 60000) * 60000 + 60000;
}
function eligibleDuration(begin, end, p) {
  let cursor = Number(new Date(begin)),
    until = Number(new Date(end)),
    total = 0;
  if (!p.schedule) return Math.max(0, until - cursor);
  const points = boundaries(p);
  while (cursor < until) {
    const next = Math.min(until, spanEnd(cursor, p, points));
    if (
      evaluateSchedule({
        schedule: p.schedule,
        calendars: p.calendars || [],
        instant: cursor,
      }).matched
    )
      total += next - cursor;
    cursor = next;
  }
  return total;
}
export function clockInstants(
  start,
  p,
  total = Math.round(p.hours * 3600000),
  warn = Math.round((total * (p.warningPercent ?? 80)) / 100),
) {
  let cursor = new Date(start).getTime();
  if (!p.schedule)
    return { warning: new Date(cursor + warn), due: new Date(cursor + total) };
  let elapsed = 0,
    warning;
  const points = boundaries(p);
  const limit = cursor + 370 * 86400000;
  while (cursor < limit) {
    const end = spanEnd(cursor, p, points);
    if (
      evaluateSchedule({
        schedule: p.schedule,
        calendars: p.calendars || [],
        instant: cursor,
      }).matched
    ) {
      const delta = end - cursor;
      if (!warning && elapsed + delta >= warn)
        warning = new Date(cursor + warn - elapsed);
      if (elapsed + delta >= total)
        return { warning, due: new Date(cursor + total - elapsed) };
      elapsed += delta;
    }
    cursor = end;
  }
  throw processError("Schedule does not cover the SLA duration");
}
export async function startClock(db, instance, step, policy, start) {
  if (!policy) return;
  const { warning, due } = clockInstants(start, policy);
  await db.query(
    `INSERT INTO cc_process_clocks(id,instance_id,step_id,policy,started_at,warning_at,due_at)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [randomUUID(), instance, step, policy, start, warning, due],
  );
}
export async function pauseClock(db, instance, step) {
  const c = (
    await db.query(
      "SELECT *,now() instant FROM cc_process_clocks WHERE instance_id=$1 AND step_id IS NOT DISTINCT FROM $2::uuid AND paused_at IS NULL AND ended_at IS NULL AND due_at>now() FOR UPDATE",
      [instance, step],
    )
  ).rows[0];
  if (!c) return;
  await db.query(
    "UPDATE cc_process_clocks SET paused_at=$2,remaining_target_ms=$3,remaining_warning_ms=$4 WHERE id=$1",
    [
      c.id,
      c.instant,
      eligibleDuration(c.instant, c.due_at, c.policy),
      eligibleDuration(c.instant, c.warning_at, c.policy),
    ],
  );
}
export async function resumeClocks(db, instance) {
  const clocks = (
    await db.query(
      "SELECT *,now() instant FROM cc_process_clocks WHERE instance_id=$1 AND paused_at IS NOT NULL AND ended_at IS NULL FOR UPDATE",
      [instance],
    )
  ).rows;
  for (const c of clocks) {
    const { warning, due } = clockInstants(
      c.instant,
      c.policy,
      Number(c.remaining_target_ms),
      Number(c.remaining_warning_ms),
    );
    await db.query(
      "UPDATE cc_process_clocks SET paused_at=NULL,due_at=$2,warning_at=$3 WHERE id=$1",
      [c.id, due, Number(c.remaining_warning_ms) > 0 ? warning : c.warning_at],
    );
  }
}
export async function endClock(db, instance, step) {
  await db.query(
    `UPDATE cc_process_clocks SET ended_at=now(),breached=now()>due_at WHERE instance_id=$1 AND step_id IS NOT DISTINCT FROM $2::uuid AND ended_at IS NULL`,
    [instance, step],
  );
}
export async function dispatchAlerts(db) {
  const clocks = (
    await db.query(`SELECT c.*,s.assignee,s.queue_id,s.id AS owner_step FROM cc_process_clocks c LEFT JOIN cc_process_steps s ON s.instance_id=c.instance_id AND (s.id=c.step_id OR (c.step_id IS NULL AND s.ended_at IS NULL))
    WHERE c.paused_at IS NULL AND ((NOT c.warned AND c.warning_at<=COALESCE(c.ended_at,now())) OR (NOT c.breach_dispatched AND c.due_at<COALESCE(c.ended_at,now())))
    ORDER BY c.due_at LIMIT 50 FOR UPDATE OF c SKIP LOCKED`)
  ).rows;
  for (const c of clocks) {
    const overdue = Number(c.due_at) < Number(c.ended_at || new Date());
    for (const kind of [
      ...(!c.warned && !c.ended_at && !overdue ? ["warning"] : []),
      ...(overdue && !c.breach_dispatched ? ["breach"] : []),
    ]) {
      const rules = c.policy[kind + "Recipients"] || [];
      const recipients = new Set();
      for (const rule of rules) {
        if (rule === "assignee") {
          const owner =
            c.assignee ||
            (
              await db.query(
                "SELECT a.agent_id FROM acd_text_assignments a JOIN cc_process_steps s ON s.work_id=a.work_item_id WHERE s.id=$1 AND a.state='active'",
                [c.owner_step],
              )
            ).rows[0]?.agent_id;
          if (owner) recipients.add(owner);
        } else if (rule === "supervisors") {
          const { effectiveAccess, can, loadRoleDefinitions } =
            await import("../authz/effective.mjs");
          const { resolveScope, interactionInScope } =
            await import("../authz/scope.mjs");
          const roles = await loadRoleDefinitions(db);
          const candidates = (
            await db.query("SELECT id,roles FROM users WHERE active")
          ).rows;
          for (const user of candidates) {
            const access = await effectiveAccess(user, roles);
            if (!can(access, "process_instances:monitor")) continue;
            const scope = await resolveScope(
              db,
              user,
              access,
              "process_instances:monitor",
            );
            if (
              interactionInScope(scope, {
                channel: "task",
                queueIds: c.queue_id ? [c.queue_id] : [],
                agentIds: c.assignee ? [c.assignee] : [],
              })
            )
              recipients.add(user.id);
          }
        } else if (rule === "queue" && c.queue_id) {
          const members = (
            await db.query(
              "SELECT user_id FROM cc_queue_user_assignments WHERE queue_id=$1 AND enabled AND deactivated_at IS NULL",
              [c.queue_id],
            )
          ).rows;
          for (const m of members) recipients.add(m.user_id);
        } else if (typeof rule === "string" && rule.startsWith("team:")) {
          const members = (
            await db.query(
              "SELECT id FROM users WHERE agent_groups @> ARRAY[$1]::text[] AND active=true",
              [rule.slice(5)],
            )
          ).rows;
          for (const m of members) recipients.add(m.id);
        } else if (typeof rule === "string" && rule.startsWith("user:"))
          recipients.add(rule.slice(5));
      }
      for (const recipient of recipients)
        await db.query(
          `WITH delivered AS (INSERT INTO cc_process_alerts(clock_id,kind,recipient) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id,kind,recipient)
           SELECT pg_notify('cc_events',json_build_object('topic','process.'||recipient||'.notice','payload',json_build_object('id',id,'kind',kind,'instanceId',$4::text))::text) FROM delivered`,
          [c.id, kind, recipient, c.instance_id],
        );
    }
    await db.query(
      "UPDATE cc_process_clocks SET warned=true, breached=breached OR $2,breach_dispatched=breach_dispatched OR $2 WHERE id=$1",
      [c.id, overdue],
    );
  }
}
