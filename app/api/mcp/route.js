import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { beginMcpRequest, controlRules, trackGrant } from '@/lib/admin-chat/control-store.mjs';
import { createAdminMcpServer } from '@/lib/admin-chat/mcp';
import { mcpResourceConfig, verifyMcpAccessToken, proposeScope, readScope, configRead, configPropose, providerManage } from '@/lib/admin-chat/oauth-resource.mjs';
import {resolveImageGenerator} from '@/lib/ai-operations/runtime.mjs';
import {defaultWorkspace} from '@/lib/admin-chat/workspaces.mjs';
import { effectiveAccess, can, loadRoleDefinitions } from '@/lib/authz/effective.mjs';
import { resolveScope } from '@/lib/authz/scope.mjs';
import { getPostgresPool } from '@/lib/postgres.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const externalReadPermissions = new Set([
  'queues:read',
  'teams:read',
  'skills:read',
  'schedules:read','schedules:test','statuses:read',
  'wrapup_codes:read',
  'email_admin:read',
  'system_settings:read',
  'messaging_admin:read',
  'ai_assistants:read','ai_insights:read','sms_admin:read','call_flows:read','workflows:read','process_definitions:read','ai_tools:read','widgets:read','whatsapp_admin:read','telephony_connections:read','numbers:read','users:read','roles:read','sla:read','forms:read',

]);
const empty = (status, headers) => new Response(null, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

async function localAuthorization(db, grant) {
  if (grant.expiresAt <= Date.now() / 1000) return null;
  const {
    rows: [user],
  } = await db.query(
    `SELECT u.id,u.username,u.roles,u.agent_groups,to_jsonb(u)->>'timezone' AS timezone FROM cc_mcp_subjects b JOIN users u ON u.id=b.user_id
     WHERE b.issuer=$1 AND b.subject=$2 AND u.active IS TRUE`,
    [grant.issuer, grant.subject],
  );
  if (!user) return null;
  const access = await effectiveAccess(user,await loadRoleDefinitions(db,{force:true}));
  const workspace=defaultWorkspace(p=>can(access,p),grant.scopes);
  if(!workspace)return null;
  const grantId = await trackGrant(db,grant,String(user.id));
  if(!grantId) return null;
  const permitted = (key) =>
    can(access, key) &&
    ((workspace==='admin' && grant.scopes.has(configRead) && grant.scopes.has('cc.diagnostics.read') && ['logging:read','interactions_history:read','campaigns:read','sms_admin:delivery.read','whatsapp_admin:delivery.read','email_admin:delivery.read'].includes(key)) ||
      (['agent:self','workforce:self'].includes(key) && grant.scopes.has('cc.self.read')) ||
      (workspace==='admin' && grant.scopes.has('cc.images.generate') && key==='ai_models:read') ||
      (workspace!=='agent' && grant.scopes.has('cc.reports.read') && grant.scopes.has('cc.reports.export') && key==='reports:export') ||
      (key==='monitor:read' && grant.scopes.has('cc.supervisor.read')) ||
      (workspace!=='agent' && key==='interactions_history:read' && grant.scopes.has('cc.supervisor.read') && grant.scopes.has('cc.reports.read')) ||
      (workspace==='supervisor' && grant.scopes.has('cc.assistant.analytics.read') && grant.scopes.has('cc.reports.read') && ['ai_assistants:read','ai_insights:read','interactions_history:read'].includes(key)) ||
      (workspace==='admin' && externalReadPermissions.has(key) && (grant.scopes.has(readScope)||grant.scopes.has(configRead))) ||
      (grant.scopes.has('cc.reports.read') && ['reports:read','reports:ai','screen:supervisor.ai-reporting'].includes(key)) ||
      (['ai_assistants:chat','ai_insights:create','ai_assistants:create','ai_assistants:clone','ai_assistants:delete','numbers:create','numbers:delete','ai_assistants:update','ai_assistants:test','ai_assistants:promote','sms_admin:profile.manage','email_admin:mailboxes.manage','email_admin:domain.manage','email_admin:filters.manage','email_admin:templates.manage','call_flows:update','telephony_connections:update','numbers:update','numbers:assign','sms_admin:numbers.manage'].includes(key) && grant.scopes.has(providerManage) && grant.scopes.has(configPropose)) ||
      (['teams:create','teams:delete','schedules:create','schedules:delete','teams:update','teams:members.assign','statuses:create','statuses:update','statuses:delete','skills:create','skills:update','skills:delete','wrapup_codes:create','wrapup_codes:update','wrapup_codes:delete','schedules:publish','users:create','users:update','users:delete','users:roles.assign','extensions:assign','queues:update','queues:create','queues:delete','queues:agents.assign','skills:read','sla:update','system_settings:update','workflows:update','process_definitions:publish','schedules:update','widgets:update','whatsapp_admin:numbers.manage'].includes(key) && (grant.scopes.has(configPropose)||(key==='queues:update'&&grant.scopes.has(proposeScope)))));
  return { user, access, workspace, oauthScopes:grant.scopes, can: permitted, grantId, providerManage:grant.scopes.has(providerManage) };
}

async function handle(request) {
  const config = mcpResourceConfig();
  if (!config) return empty(404);
  const origin = request.headers.get('origin');
  if ((origin && origin !== config.origin) || new URL(config.resource).host !== request.headers.get('host'))
    return empty(403);
  const challenge = 'Bearer resource_metadata="' + config.metadata + '"';
  const match = /^Bearer ([^\s,]+)$/i.exec(request.headers.get('authorization') || '');
  if (!match || match[1].length > 16384) return empty(401, { 'WWW-Authenticate': challenge });
  let grant;
  try {
    grant = await verifyMcpAccessToken(match[1], config);
  } catch {
    return empty(401, { 'WWW-Authenticate': challenge + ', error="invalid_token"' });
  }
  if (![readScope,configRead,'cc.help.read','cc.self.read','cc.supervisor.read','cc.reports.read'].some(s=>grant.scopes.has(s)))
    return empty(403, { 'WWW-Authenticate': challenge + ', error="insufficient_scope"' });
  const db = getPostgresPool();
  const authz = await localAuthorization(db, grant);
  if (!authz) return empty(403);
  if (request.method !== 'POST') return empty(405, { Allow: 'POST' });
  async function authorize(permission) {
    const current = await localAuthorization(db, grant);
    if (current?.workspace!==authz.workspace || !current?.can(permission)) throw Error('Permission required');
    return { user: current.user, access:current.access, scope: await resolveScope(db, current.user, current.access, permission) };
  }
  const rules = await controlRules(db,'external');
  const externalImageEnabled = authz.workspace==='admin' && authz.can('ai_models:read') && Boolean((await resolveImageGenerator()).provider);
  const server = createAdminMcpServer({ authz, authorize, externalImageEnabled, reportContext:{defaultTimezone:authz.user.timezone || 'UTC'}, publicOrigin: config.origin, signal: request.signal,
    verifyPrincipal: async()=>{if((await localAuthorization(db,grant))?.workspace!==authz.workspace) throw Error('Grant revoked');}, control:{surface:'external',rules,db} });
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    maxRequestBodySize: 65536,
  });
  const lease=await beginMcpRequest(db,String(authz.user.id),grant.clientId);
  if(!lease)return empty(429,{'Retry-After':'60'});
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } finally {
    try{await server.close();}finally{await db.query('UPDATE cc_mcp_requests SET finished=true WHERE id=$1',[lease]);}
  }
}

export { handle as POST, handle as GET, handle as DELETE };
