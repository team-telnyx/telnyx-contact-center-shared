import { randomUUID } from "node:crypto";
import { configOf, valueAt, nextNode } from "./catalog.mjs";
import {
  transaction,
  lockedStep,
  transition,
  queueForm,
  event,
} from "./runtime.mjs";
import { dispatchAlerts, pauseClock, resumeClocks } from "./sla.mjs";
import { executeExternal } from "./executors.mjs";

async function setState(db, ctx, stepState, caseState) {
  await db.query("UPDATE cc_process_steps SET state=$2 WHERE id=$1", [
    ctx.step.id,
    stepState,
  ]);
  await db.query("UPDATE cc_process_instances SET state=$2 WHERE id=$1", [
    ctx.instance.id,
    caseState,
  ]);
}
async function failure(db, ctx, message) {
  if (ctx.node.data.nodeType === "process_wait")
    await resumeClocks(db, ctx.instance.id);
  await db.query(
    "UPDATE cc_process_steps SET error=$2,lease=NULL,lease_until=NULL WHERE id=$1",
    [ctx.step.id, message],
  );
  if (
    nextNode(ctx.graph, ctx.node.id, 1) &&
    !["process_wait", "ai_decision"].includes(ctx.node.data.nodeType)
  ) {
    await transition(db, ctx, { port: 1, result: {} });
    return;
  }
  await setState(db, ctx, "incident", "incident");
  await event(db, ctx.instance.id, ctx.step.id, "incident", "worker", {
    message,
  });
}
async function claim(db) {
  const item = (
    await db.query(`SELECT s.id FROM cc_process_steps s JOIN cc_process_instances i ON i.id=s.instance_id
    WHERE s.ended_at IS NULL AND (s.state='ready' OR (s.state IN ('working','sending') AND s.lease_until<=now())
      OR (s.state='awaiting' AND (s.deadline<=now() OR s.poll_after<=now())) OR (s.state='human' AND s.assignee IS NOT NULL AND
      NOT EXISTS(SELECT 1 FROM acd_segments a WHERE a.work_item_id=i.origin_id AND a.ended_at IS NULL AND a.agent_id=s.assignee)))
    ORDER BY s.started_at,s.id LIMIT 1 FOR UPDATE OF i,s SKIP LOCKED`)
  ).rows[0];
  if (!item) return null;
  const ctx = await lockedStep(db, item.id);
  await db.query("SAVEPOINT run_stage");
  try {
    return await runClaim(db, ctx);
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT run_stage");
    await failure(
      db,
      ctx,
      error.status ? error.message : "Stage execution failed before dispatch",
    );
    return { done: true };
  }
}
async function runClaim(db, ctx) {
  const { instance, step, node } = ctx,
    c = configOf(node),
    type = node.data.nodeType;
  if (step.state === "human") {
    await queueForm(db, ctx);
    return { done: true };
  }
  if (
    step.state === "awaiting" &&
    c.pollConnection &&
    (!step.deadline || Date.parse(step.deadline) > Date.now())
  ) {
    const lease = randomUUID();
    await db.query(
      "UPDATE cc_process_steps SET lease=$2,poll_after=now()+interval '90 seconds' WHERE id=$1",
      [step.id, lease],
    );
    return { ...ctx, lease, poll: true };
  }
  if (step.state === "awaiting") {
    if (nextNode(ctx.graph, node.id, 1)) await transition(db, ctx, { port: 1 });
    else await failure(db, ctx, "External result deadline elapsed");
    return { done: true };
  }
  if (
    ["sending", "working"].includes(step.state) &&
    !["process_inference", "ai_decision"].includes(type)
  ) {
    await failure(
      db,
      ctx,
      "External outcome unknown. Reconcile the operation before retrying.",
    );
    return { done: true };
  }
  if (type === "process_form") {
    if (
      c.inline &&
      instance.origin_id &&
      instance.inline_agent &&
      (
        await db.query(
          "SELECT 1 FROM acd_segments WHERE work_item_id=$1 AND agent_id=$2 AND ended_at IS NULL",
          [instance.origin_id, instance.inline_agent],
        )
      ).rowCount
    ) {
      await db.query(
        "UPDATE cc_process_steps SET assignee=$2,queue_id=$3 WHERE id=$1",
        [step.id, instance.inline_agent, c.queueId],
      );
    } else await queueForm(db, ctx);
    await setState(db, ctx, "human", "waiting_human");
  } else if (
    [
      "process_wait",
      "process_request",
      "process_inference",
      "ai_decision",
      "process_child",
      "process_mcp",
    ].includes(type)
  ) {
    const wait = type === "process_wait",
      send = !wait || Boolean(c.connection);
    const lease = randomUUID();
    await db.query(
      `UPDATE cc_process_steps SET lease=$2,lease_until=now()+interval '90 seconds',
      poll_after=now()+$4::float8*interval '1 second',deadline=COALESCE(deadline,now()+$3::float8*interval '1 hour') WHERE id=$1`,
      [
        step.id,
        lease,
        wait ? Number(c.timeoutHours) || null : null,
        wait && c.pollConnection ? c.pollSeconds : null,
      ],
    );
    await setState(
      db,
      ctx,
      wait ? (send ? "sending" : "awaiting") : "working",
      wait ? "waiting_external" : "running",
    );
    if (wait && c.pauseOverallSla) await pauseClock(db, instance.id, null);
    if (wait && c.pauseStageSla) await pauseClock(db, instance.id, step.id);
    if (send) return { ...ctx, lease };
  } else {
    if (type === "process_status")
      await db.query(
        "UPDATE cc_process_instances SET business_status=$2 WHERE id=$1",
        [instance.id, c.status],
      );
    let port =
      type === "process_branch" &&
      String(valueAt(instance.data, c.field) ?? "") !== String(c.equals ?? "")
        ? 1
        : 0;
    if (type === "process_rework") {
      const visits = (
        await db.query(
          "SELECT count(*)::int visits FROM cc_process_steps WHERE instance_id=$1 AND node_id=$2",
          [instance.id, node.id],
        )
      ).rows[0].visits;
      port = visits > Number(c.limit) ? 1 : 0;
    }
    if (!nextNode(ctx.graph, node.id, port) && type !== "process_end")
      await failure(db, ctx, "Missing branch destination");
    else await transition(db, ctx, { port });
  }
  return { done: true };
}
export async function runProcessJob(pool, execute = executeExternal) {
  const job = await transaction(pool, claim);
  if (!job || job.done) return Boolean(job);
  let result, error, usage;
  job.onUsage = (metrics) => {
    usage = metrics;
  };
  try {
    result = await execute({ ...job, pool });
  } catch (e) {
    error = e.status
      ? e.message
      : "External execution failed. Check the integration before retrying.";
  }
  await transaction(pool, async (db) => {
    const ctx = await lockedStep(db, job.step.id);
    if (ctx.step.ended_at || ctx.step.lease !== job.lease) return;
    if (usage)
      await event(
        db,
        ctx.instance.id,
        ctx.step.id,
        "inference_usage",
        "worker",
        usage,
      );
    if (job.poll) {
      if (error || !result?.matched) {
        await db.query(
          "UPDATE cc_process_steps SET poll_after=now()+$2::float8*interval '1 second',error=$3 WHERE id=$1",
          [ctx.step.id, configOf(ctx.node).pollSeconds, error || null],
        );
        return;
      }
      if (ctx.step.deadline && Date.parse(ctx.step.deadline) <= Date.now())
        return;
      return transition(db, ctx, {
        result: result.data,
        actor: "integration:poll",
      });
    }
    if (error) return failure(db, ctx, error);
    if (ctx.node.data.nodeType === "process_wait") {
      await setState(db, ctx, "awaiting", "waiting_external");
      return;
    }
    await db.query("SAVEPOINT commit_output");
    try {
      const port =
        ctx.node.data.nodeType === "ai_decision" && result.status === "fallback"
          ? 1
          : 0;
      await transition(db, ctx, { result, port });
    } catch (error) {
      await db.query("ROLLBACK TO SAVEPOINT commit_output");
      await failure(
        db,
        ctx,
        error.status ? error.message : "Could not commit the stage output",
      );
    }
  });
  return true;
}
export function startProcessWorker(pool, { onError = () => {} } = {}) {
  let stopped = false;
  function schedule(run) {
    let busy = false;
    const tick = async () => {
      if (busy || stopped) return;
      busy = true;
      try {
        await run();
      } catch (error) {
        onError(error);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(tick, 1000);
    timer.unref?.();
    void tick();
    return timer;
  }
  const timers = [schedule(() => transaction(pool, dispatchAlerts))];
  for (let slot = 0; slot < 2; slot++)
    timers.push(
      schedule(async () => {
        for (let i = 0; i < 12 && !stopped; i++)
          if (!(await runProcessJob(pool))) break;
      }),
    );
  return () => {
    stopped = true;
    for (const timer of timers) clearInterval(timer);
  };
}
