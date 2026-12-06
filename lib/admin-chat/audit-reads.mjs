import { accessible, scopeForObject } from './tool-scope.mjs';
import { agentInScope } from '../authz/scope.mjs';
import { z } from 'zod';
import { getRuntimeLoggingConfig } from '../logger/runtime-config.mjs';
import { ensureLiveLoggingSchema } from '../logger/live-store.mjs';
import { queryLogEntries } from '../logger/log-reader.mjs';

const instant = z.iso.datetime({ offset: true });
const windows = { from: instant, to: instant, offset: z.int().min(0).max(100000).default(0) };
const windowSchema = fields => z.strictObject({ ...windows, ...fields }).refine(
  ({ from, to }) => Date.parse(to) > Date.parse(from) && Date.parse(to) - Date.parse(from) <= 31 * 86400000,
  'Choose a positive window of at most 31 days.');
const resources = {
  user: 'users:read', role: 'roles:read', team: 'teams:read', queue: 'queues:read',
  skill: 'skills:read', wrapup_code:'wrapup_codes:read', status: 'statuses:read', schedule: 'schedules:read',
  assistant: 'ai_assistants:read', number: 'numbers:read',
};
const forbidden = () => Object.assign(Error('Account-wide evidence permission required'), { status: 403 });
const page = (rows, offset) => ({ items: rows.slice(0, 25), nextOffset: rows.length > 25 ? offset + 25 : null });
const correlationKeys = ['runId', 'run_id', 'callSessionId', 'callControlId', 'interactionId', 'eventId', 'commandId'];

async function fileEvents(config, {from, to, topic, severity, correlationId, actorId, offset}) {
  const maxResults = 500;
  const until = Date.parse(to);
  const result = await queryLogEntries({
    logDir: config.logDir, from, to, topic, level: severity, limit: Math.min(offset + 26, maxResults),
    acceptEntry(entry) {
      return Date.parse(entry.time || entry.ts || entry.timestamp) < until &&
        (!actorId || (entry.actorId ?? entry.actor_id) === actorId) &&
        (!correlationId || correlationKeys.some(key => entry[key] === correlationId));
    },
  });
  const rows = result.entries.slice(offset).map(e => ({
    occurredAt: e.time || e.ts || e.timestamp, severity: e.level, topic: e.topic || e.scope,
    correlationId: correlationId ?? e.runId ?? e.run_id ?? null,
  }));
  return {
    source: 'recent-files', enabled: config.fileEnabled, from, to, filesExamined: result.files.length,
    fileLimit: 10, resultLimit: maxResults, truncated: result.truncated, invalidLines: result.skippedInvalid,
    ...page(rows, offset),
  };
}

// Only known configuration values can enter model context. Nested tools, credentials,
// user contact details, unstructured text and provider bodies are never returned.
const scalarFields = ['name','active','enabled','verified','routing_strategy','max_wait_time_secs','priority','color','model','language'];
function projection(value) {
  if (value == null) return null;
  const result = {};
  for (const key of scalarFields) {
    if (['boolean','number','string'].includes(typeof value[key])) {
      result[key] = typeof value[key] === 'string' ? value[key].slice(0, 160) : value[key];
    }
  }
  for (const key of ['roles','permissions']) {
    if (Array.isArray(value[key])) result[key] = value[key].filter(v => typeof v === 'string').slice(0, 200);
  }
  if (value.skills && typeof value.skills === 'object' && !Array.isArray(value.skills))
    result.skills = Object.fromEntries(Object.entries(value.skills).filter(([,v]) => typeof v === 'number'));
  return result;
}

export function auditCommands(authz, scopeFor, db) {
  const commands = {};
  if (authz.can('logging:read')) commands.search_system_events = {
    family: 'diagnostics',
    description: 'Find Contact Center system event metadata in [from,to). Choose the live database or the recent local log files for older events. Filter by topic, severity, run/call/interaction/event ID or recorded actor. Returns timestamps and source coverage.',
    schema: windowSchema({ source: z.enum(['postgres-live','recent-files']).default('postgres-live'), topic: z.string().max(120).optional(), severity: z.enum(['trace','debug','info','warn','error','fatal']).optional(),
      correlationId: z.string().max(200).optional(), actorId: z.string().max(160).optional() }),
    async run({ source = 'postgres-live',from,to,topic,severity,correlationId,actorId,offset = 0 }) {
      if ((await scopeFor('logging:read')).restricted) throw forbidden();
      const config = await getRuntimeLoggingConfig({pool:db,forceRefresh:true});
      if (source === 'recent-files') return fileEvents(config, {from,to,topic,severity,correlationId,actorId,offset});
      const coverage = { source:'postgres-live', enabled:config.liveEnabled, retentionMinutes:config.liveTtlMinutes, from, to };
      if (!config.liveEnabled) return { ...coverage, items:[], nextOffset:null };
      await ensureLiveLoggingSchema(db);
      const {rows} = await db.query(`SELECT id,event_time AS "occurredAt",level AS severity,topic,coalesce($6::text,run_id) AS "correlationId"
        FROM app_log_live_events WHERE event_time >= $1 AND event_time < $2
        AND created_at >= now() - make_interval(mins => $3)
        AND ($4::text IS NULL OR topic=$4) AND ($5::text IS NULL OR level=$5)
        AND ($6::text IS NULL OR run_id=$6 OR $6=ANY(ARRAY[payload->>'callSessionId',payload->>'callControlId',payload->>'interactionId',payload->>'eventId',payload->>'commandId']))
        AND ($7::text IS NULL OR coalesce(payload->>'actorId',payload->>'actor_id')=$7)
        ORDER BY event_time DESC,id DESC LIMIT 26 OFFSET $8`, [from,to,config.liveTtlMinutes,topic,severity,correlationId,actorId,offset]);
      return { ...coverage, ...page(rows,offset) };
    },
  };
  if (authz.can('roles:read')) commands.get_object_change_history = {
    family:'diagnostics',
    description:'Read retained domain audit and verified MCP change receipts for one object. Includes actor, recorded origin, safe before/after fields and timestamps. Requires account-level audit and object read access. An empty page means no matching retained evidence.',
    schema:windowSchema({objectType:z.enum(Object.keys(resources)), objectId:z.string().min(1).max(200)}),
    async run({objectType,objectId,from,to,offset = 0}) {
      if ((await scopeFor('roles:read')).restricted || !authz.can(resources[objectType])) throw forbidden();
      const scope = await scopeFor(resources[objectType]);
      if (objectType==='user') {
        const matched = scopeForObject(scope,objectId);
        if (!(matched.clauses || [matched]).some(g=>g.channels==null && g.campaignIds==null && agentInScope(g,objectId))) throw forbidden();
      } else accessible(scope,objectId,objectType==='queue'?'queueIds':objectType==='team'?'teamIds':undefined);
      const {rows} = await db.query(`WITH evidence AS (
        SELECT a.id,a.created_at AS at,a.actor_id AS actor,a.action,
          CASE WHEN p.id IS NULL THEN 'domain_audit' WHEN p.grant_id IS NULL THEN 'copilot' ELSE 'mcp' END AS origin,
          a.before,a.after,'cc_authz_audit' AS source
        FROM cc_authz_audit a LEFT JOIN cc_chat_queue_proposals p ON a.action='queue.description.update'
          AND p.id::text=a.after->>'proposalId' AND p.queue_id=a.target_id AND p.user_id=a.actor_id
        WHERE a.target_type=$1 AND a.target_id=$2 AND a.created_at >= $3 AND a.created_at < $4
        UNION ALL
        SELECT o.id::text,s.recorded_at,o.actor,o.tool,CASE WHEN o.grant_id IS NULL THEN 'copilot' ELSE 'mcp' END,
          o.preview->'before',o.preview->'after','verified_mcp_receipt'
        FROM cc_mcp_operations o JOIN LATERAL (
          SELECT recorded_at FROM cc_mcp_operation_steps WHERE operation=o.id AND status='verified'
          ORDER BY id LIMIT 1) s ON true
        WHERE (o.target=$5 OR ($1='user' AND o.tool='propose_user_creation' AND o.receipt->>'userId'=$2))
          AND o.status='verified' AND s.recorded_at >= $3 AND s.recorded_at < $4)
        SELECT * FROM evidence ORDER BY at DESC,source,id LIMIT 26 OFFSET $6`,[objectType,objectId,from,to,(objectType==='number'?'phone-number':objectType)+'/'+objectId,offset]);
      return {objectType,objectId,from,to,...page(rows.map(r => ({...r,before:projection(r.before),after:projection(r.after)})),offset)};
    },
  };
  return commands;
}
