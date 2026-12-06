import { resolveReportingScope } from "../acd/reporting-scope.mjs";
import { interactionScopeSql } from "../authz/scope.mjs";

const dimensions = {
  channel: "channel",
  queue: "queue_name",
  product: "product",
  direction: "direction",
};
const bad = (message) => Object.assign(new Error(message), { status: 400 });

export async function readInteractionCosts(db, params, restriction) {
  const scope = await resolveReportingScope(db, params, restriction);
  const interval = params.get("interval") || "day",
    group = params.get("group") || "channel";
  const page = Number(params.get("page") || 1),
    currency = params.get("currency") || null;
  const detail = params.get("interaction"),
    bucket = params.get("bucket"),
    member = params.get("member");
  if (
    !["day", "week", "month"].includes(interval) ||
    !Object.hasOwn(dimensions, group)
  )
    throw bad("Invalid cost grouping");
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000)
    throw bad("Invalid page");
  if (currency && !/^[A-Z]{3}$/.test(currency)) throw bad("Invalid currency");
  if (detail && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(detail))
    throw bad("Invalid interaction");
  if (bucket && !/^\d{4}-\d{2}-\d{2}$/.test(bucket))
    throw bad("Invalid bucket");
  const args = [
    scope.from,
    scope.to,
    scope.timezone,
    interval,
    scope.channels,
    params.get("queue") || null,
    currency,
    bucket,
    member,
    detail,
    (page - 1) * 30,
  ];
  // Grants apply at the service event's queue/agent, independently of other segments on the interaction.
  const conditions = interactionScopeSql(
    restriction,
    { queue: "f.queue_id", agent: "f.agent_id", channel: "f.channel" },
    args,
  );
  const dimension =
    group === "product"
      ? "CASE WHEN p.known IS NOT NULL THEN p.product END"
      : "p." + dimensions[group];
  const sql = `WITH sources AS MATERIALIZED (
    SELECT interaction_id,work_id,channel,direction,base_queue,kind,provider_id,min(service_at) service_at
    FROM cc_cost_sources GROUP BY 1,2,3,4,5,6,7,CASE WHEN provider_id IS NULL THEN service_at END
  ), evidence AS (
    SELECT s.*,e.event_key,e.product,e.amount,e.currency,e.details,
      COALESCE(e.occurred_at,s.service_at) AS service_time,c.checked_at,
      CASE WHEN s.provider_id IS NULL THEN 'unavailable' ELSE COALESCE(c.status,'pending') END AS state
    FROM sources s LEFT JOIN cc_cost_lookups c USING(channel,kind,provider_id)
    LEFT JOIN cc_cost_events e USING(channel,kind,provider_id)
    WHERE c.status IS DISTINCT FROM 'empty'
  ), identities AS (
    SELECT e.*,min(interaction_id::text) OVER by_event AS first_owner,max(interaction_id::text) OVER by_event AS last_owner,
      row_number() OVER(PARTITION BY event_key ORDER BY service_time,kind,provider_id) AS copy
    FROM evidence e WINDOW by_event AS (PARTITION BY event_key)
  ), dated AS (
    SELECT i.*,
      CASE WHEN event_key IS NULL OR first_owner=last_owner THEN amount END AS known,
      CASE WHEN event_key IS NOT NULL AND first_owner<>last_owner THEN 'unavailable' ELSE state END AS coverage
    FROM identities i WHERE (event_key IS NULL OR first_owner<>last_owner OR copy=1)
      AND service_time >= $1::timestamptz AND service_time < $2::timestamptz AND channel=ANY($5::text[])
  ), located AS (
    SELECT d.*,COALESCE(segment.queue_id,CASE WHEN segment.seq IS NULL AND NOT EXISTS(
      SELECT 1 FROM acd_segments different WHERE different.work_item_id=d.work_id
        AND different.queue_id IS NOT NULL AND different.queue_id IS DISTINCT FROM d.base_queue) THEN d.base_queue END) AS queue_id,segment.agent_id
    FROM dated d LEFT JOIN LATERAL (
      SELECT seg.queue_id,seg.agent_id,seg.seq FROM acd_segments seg
      WHERE seg.work_item_id=d.work_id AND seg.started_at<=d.service_time AND (seg.ended_at IS NULL OR seg.ended_at>d.service_time)
      ORDER BY seg.started_at DESC,seg.seq DESC LIMIT 1
    ) segment ON true
  ), permitted AS MATERIALIZED (
    SELECT f.*,COALESCE(q.name,'Unassigned') AS queue_name,
      to_char(date_trunc($4,service_time AT TIME ZONE $3),'YYYY-MM-DD') AS bucket
    FROM located f LEFT JOIN cc_queues q ON q.id=f.queue_id
    WHERE ($6::text IS NULL OR q.name=$6) ${conditions.map((c) => " AND " + c).join("")}
  ), currencies AS (SELECT DISTINCT currency FROM permitted WHERE known IS NOT NULL),
  selection AS (SELECT COALESCE($7::text,(SELECT min(currency) FROM currencies),'USD') AS currency),
  selected AS MATERIALIZED (
    SELECT p.*,${dimension} AS category FROM permitted p,selection sel
    WHERE (p.known IS NULL OR p.currency=sel.currency) AND ($8::text IS NULL OR p.bucket=$8)
      AND ($9::text IS NULL OR (${dimension})=$9) AND ($10::uuid IS NULL OR p.interaction_id=$10)
  ), interactions AS (
    SELECT interaction_id,work_id,channel,direction,string_agg(DISTINCT queue_name,', ' ORDER BY queue_name) AS queues,
      max(service_time) AS at,sum(known) AS spend,
      CASE WHEN count(known)>0 THEN CASE WHEN bool_and(coverage='matched') THEN 'matched' ELSE 'partial' END
        WHEN bool_or(coverage IN ('pending','retry')) THEN 'pending' ELSE 'unavailable' END AS status
    FROM selected GROUP BY interaction_id,work_id,channel,direction
  ), totals AS (
    SELECT count(*) AS interactions,count(spend) AS priced,sum(spend)::text AS spend,avg(spend)::text AS average,
      count(*) FILTER(WHERE status='matched') AS matched,count(*) FILTER(WHERE status='partial') AS partial,
      count(*) FILTER(WHERE status='pending') AS pending,count(*) FILTER(WHERE status='unavailable') AS unavailable
    FROM interactions
  ), breakdown AS (
    SELECT category,count(DISTINCT interaction_id) AS interactions,
      count(DISTINCT interaction_id) FILTER(WHERE known IS NOT NULL) AS priced,sum(known)::text AS spend
    FROM selected WHERE category IS NOT NULL GROUP BY category ORDER BY sum(known) DESC NULLS LAST,category
  ), buckets AS (
    SELECT to_char(day,'YYYY-MM-DD') AS bucket FROM generate_series(date_trunc($4,$1::timestamptz AT TIME ZONE $3),
      date_trunc($4,($2::timestamptz-interval '1 microsecond') AT TIME ZONE $3),('1 '||$4)::interval) AS day
  ), series AS (
    SELECT bucket,category,sum(known)::text AS spend FROM selected WHERE known IS NOT NULL GROUP BY bucket,category
  ), list AS (
    SELECT interaction_id,work_id,channel,direction,queues,at,spend::text,status FROM interactions ORDER BY at DESC,interaction_id LIMIT 30 OFFSET $11
  )
  SELECT (SELECT row_to_json(t) FROM totals t) AS totals,(SELECT currency FROM selection) AS currency,
    ARRAY(SELECT currency FROM currencies ORDER BY currency) AS currencies,
    (SELECT max(checked_at) FROM selected) AS refreshed,
    COALESCE((SELECT json_agg(b) FROM breakdown b),'[]') AS groups,
    COALESCE((SELECT json_agg(json_build_object('bucket',b.bucket,'spend',(SELECT sum(spend::numeric)::text FROM series s WHERE s.bucket=b.bucket),'amounts',COALESCE((
      SELECT json_object_agg(category,spend) FROM series s WHERE s.bucket=b.bucket AND category IS NOT NULL),'{}'::json))
      ORDER BY b.bucket) FROM buckets b WHERE $8 IS NULL OR b.bucket=$8),'[]') AS timeline,
    COALESCE((SELECT json_agg(l) FROM list l),'[]') AS items,
    COALESCE((SELECT json_agg(json_build_object('product',product,'cost',known::text,'record',details) ORDER BY product,event_key)
      FROM selected WHERE $10 IS NOT NULL AND known IS NOT NULL),'[]') AS events`;
  const {
    rows: [result],
  } = await db.query(sql, args);
  if (detail && !result.items.length)
    throw Object.assign(new Error("Interaction unavailable"), { status: 404 });
  return { ...result, page, pageSize: 30 };
}
