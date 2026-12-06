import { BUSINESS_DATASETS } from '../ai-reporting/business-catalog.mjs';
import { reportingAccess } from '../ai-reporting/access.mjs';
import { businessAccess } from '../ai-reporting/business-access.mjs';
import { createHash } from 'node:crypto';
import { getPostgresPool } from '@/lib/postgres.mjs';
import { resolveScope } from '@/lib/authz/scope.mjs';

// History may contain tool results. Re-evaluate the live data scope before
// returning a thread, including changes to dynamic queue membership.
export async function chatOwner(authz) {
  const scope = authz.can('queues:read')
    ? await resolveScope(getPostgresPool(), authz.user, authz.access, 'queues:read')
    : null;
  const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const scopes = [authz.access.definitions, authz.user.roles, scope];
  const legacyKey = digest(scopes);
  if(authz.workspace && authz.workspace!=='admin')scopes.push(authz.workspace);
  const reportPermissions = authz.workspace !== 'agent' ? [...new Set(BUSINESS_DATASETS.map(d=>d.permission))] : [];
  for (const key of new Set([...reportPermissions,'logging:read','roles:read','interactions_history:read','sms_admin:delivery.read','whatsapp_admin:delivery.read','email_admin:delivery.read','monitor:read','agent:self','workforce:self','teams:read','queues:update','email_admin:read','reports:read','reports:ai','sms_admin:read','sms_admin:numbers.manage','email_admin:mailboxes.manage','whatsapp_admin:read','queues:agents.assign','users:read','users:create','users:update','users:delete','users:roles.assign','extensions:assign','ai_assistants:read','ai_insights:read','sla:update','process_definitions:read','statuses:read','skills:read','wrapup_codes:read','schedules:read','schedules:test','call_flows:read','workflows:read','widgets:read','numbers:read','messaging_admin:read','ai_tools:read','sla:read'])) {
    if (!authz.can(key)) continue;
    const current = await resolveScope(getPostgresPool(), authz.user, authz.access, key);
    if (current.restricted) scopes.push([key, current]);
  }
  const flags=await getPostgresPool().query("SELECT family,reads,writes FROM cc_mcp_controls WHERE surface='internal' ORDER BY family");
  if (authz.workspace !== 'agent' && ['workforce:read','reports:read','reports:ai','screen:supervisor.ai-reporting'].every(p=>authz.can(p))) {
    const db = getPostgresPool();
    const report = await reportingAccess(db, authz.user.id, 'reports:ai');
    try {
      scopes.push(['wfm_schedule',(await businessAccess(db,report.scope,'wfm_schedule')).hash]);
    } catch (error) {
      if (error.status !== 422) throw error;
    }
  }
  if(flags.rows.length)scopes.push(flags.rows);
  return { legacyAllowed: scopes.length===3, userId: String(authz.user.id), key: digest(scopes), legacyKey };
}

export async function readThread(owner, id) {
  const { rows } = await getPostgresPool().query(
    `SELECT messages FROM cc_admin_chat_threads WHERE user_id=$1 AND id=$3
       AND (scope_key=$2 OR (scope_version=1 AND scope_key=$4 AND $5))
       ORDER BY (scope_key=$2) DESC LIMIT 1`,
    [owner.userId, owner.key, id, owner.legacyKey, owner.legacyAllowed]
  );
  return rows[0]?.messages || [];
}

export async function saveTurn(owner, id, parentId, messages, db = getPostgresPool()) {
  const tail = messages.slice(-24);
  const saved = await db.query(
    `INSERT INTO cc_admin_chat_threads(user_id,scope_key,id,messages,last_message,scope_version) VALUES($1,$2,$3,$4,$5,2)
     ON CONFLICT(user_id,scope_key,id) DO UPDATE SET messages=excluded.messages,last_message=excluded.last_message,scope_version=2
     WHERE cc_admin_chat_threads.last_message=$6 RETURNING id`,
    [owner.userId, owner.key, id, JSON.stringify(tail), tail.at(-1).id, parentId]
  );
  if (!saved.rowCount) throw new Error('Conversation changed in another window');
}
