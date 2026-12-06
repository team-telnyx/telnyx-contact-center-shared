import { randomUUID } from "node:crypto";
import { fetchCostReference } from "./provider.mjs";

export async function discoverCostReferences(db) {
  const result =
    await db.query(`INSERT INTO cc_cost_lookups(channel,kind,provider_id,service_at)
    SELECT s.channel,s.kind,s.provider_id,min(s.service_at) FROM cc_cost_sources s
    WHERE s.provider_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM cc_cost_lookups c
      WHERE (c.channel,c.kind,c.provider_id)=(s.channel,s.kind,s.provider_id))
    GROUP BY s.channel,s.kind,s.provider_id ORDER BY max(s.service_at) DESC LIMIT 2000
    ON CONFLICT DO NOTHING`);
  return result.rowCount;
}

export async function processCostBatch(
  pool,
  { limit = 2, fetchReference = fetchCostReference } = {},
) {
  const lease = randomUUID();
  const { rows } = await pool.query(
    `WITH due AS (SELECT channel,kind,provider_id FROM cc_cost_lookups
    WHERE next_at<=now() AND NOT EXISTS (SELECT 1 FROM cc_cost_collection_limits WHERE provider='telnyx' AND retry_at>now()) ORDER BY next_at,service_at DESC FOR UPDATE SKIP LOCKED LIMIT $1)
    UPDATE cc_cost_lookups c SET lease=$2,next_at=now()+interval '10 minutes' FROM due d
    WHERE (c.channel,c.kind,c.provider_id)=(d.channel,d.kind,d.provider_id) RETURNING c.*`,
    [limit, lease],
  );
  async function respectRateLimit(seconds) {
    await pool.query(
      `INSERT INTO cc_cost_collection_limits(provider,retry_at) VALUES('telnyx',now()+$1*interval '1 second')
      ON CONFLICT(provider) DO UPDATE SET retry_at=GREATEST(cc_cost_collection_limits.retry_at,EXCLUDED.retry_at)`,
      [seconds],
    );
  }
  async function process(ref) {
    const key = [ref.channel, ref.kind, ref.provider_id, lease];
    const age = (Date.now() - new Date(ref.service_at)) / 86400000;
    let result;
    try {
      if (ref.kind === "email-lookup") {
        const { rows } = await pool.query(
          `SELECT jsonb_array_length(COALESCE(e.envelope->'to','[]'::jsonb))
          + jsonb_array_length(COALESCE(e.envelope->'cc','[]'::jsonb))
          + jsonb_array_length(COALESCE(e.envelope->'bcc','[]'::jsonb)) AS recipients
          FROM cc_email_messages e JOIN acd_messages m ON e.message_id=m.id
          WHERE provider_message_id=$1 AND m.sender_role IN ('agent','assistant') ORDER BY recipients DESC LIMIT 1`,
          [ref.provider_id],
        );
        ref.expectedRecipients = rows[0]?.recipients;
      }
      result = await fetchReference(ref);
      if (result.status === "unavailable" && age < 2) result.status = "pending";
      if (result.rateLimited) await respectRateLimit(result.retrySeconds);
    } catch (error) {
      const wait = Math.max(
        60,
        Math.min(86400, Number(error.retrySeconds) || 0),
        Math.min(3600, 60 * 2 ** Math.min(ref.attempts, 6)),
      );
      if (error.status === 429) await respectRateLimit(wait);
      await pool.query(
        `UPDATE cc_cost_lookups SET lease=NULL,attempts=attempts+1,next_at=now()+$5*interval '1 second',
        status=CASE WHEN status IN ('matched','partial') THEN 'partial' ELSE 'retry' END
        WHERE channel=$1 AND kind=$2 AND provider_id=$3 AND lease=$4`,
        [...key, wait],
      );
      return;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // A transient missing or incomplete response must preserve previous evidence.
      const complete = ["matched", "empty"].includes(result.status);
      const wait =
        result.retrySeconds ||
        (age < 2
          ? complete
            ? 1800
            : 300
          : age < 14
            ? complete
              ? 86400
              : 3600
            : complete
              ? 2592000
              : 604800);
      const lock = await client.query(
        `UPDATE cc_cost_lookups SET checked_at=now(),lease=NULL,attempts=0,
        status=CASE WHEN NOT $6 AND EXISTS(SELECT 1 FROM cc_cost_events e WHERE
          (e.channel,e.kind,e.provider_id)=($1,$2,$3)) THEN 'partial' ELSE $5 END,next_at=now()+$7*interval '1 second'
        WHERE channel=$1 AND kind=$2 AND provider_id=$3 AND lease=$4 RETURNING 1`,
        [...key, result.status, complete, wait],
      );
      if (lock.rowCount) {
        if (complete)
          await client.query(
            "DELETE FROM cc_cost_events WHERE channel=$1 AND kind=$2 AND provider_id=$3",
            key.slice(0, 3),
          );
        if (result.events.length)
          await client.query(
            `INSERT INTO cc_cost_events(channel,kind,provider_id,event_key,product,amount,currency,occurred_at,details)
          SELECT $1,$2,$3,e.* FROM jsonb_to_recordset($4::jsonb) e(event_key text,product text,amount numeric,currency text,occurred_at timestamptz,details jsonb)
          ON CONFLICT(channel,kind,provider_id,event_key) DO UPDATE SET (product,amount,currency,occurred_at,details)=
          (EXCLUDED.product,EXCLUDED.amount,EXCLUDED.currency,EXCLUDED.occurred_at,EXCLUDED.details)`,
            [...key.slice(0, 3), JSON.stringify(result.events)],
          );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  await Promise.all(rows.map(process));
  return rows.length;
}

export function startInteractionCostWorker(pool, onError) {
  let running = false,
    lastDiscovery = 0;
  async function tick() {
    if (running) return;
    running = true;
    try {
      if (Date.now() - lastDiscovery >= 60000) {
        await discoverCostReferences(pool);
        lastDiscovery = Date.now();
      }
      await processCostBatch(pool);
    } catch (error) {
      onError(error);
    } finally {
      running = false;
    }
  }
  const timer = setInterval(tick, 5000);
  timer.unref?.();
  void tick();
  return { stop: () => clearInterval(timer) };
}
