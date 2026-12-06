import { can, effectiveAccess } from '../authz/effective.mjs';
import { normalizeScopes } from '../authz/permissions.mjs';
import { resolveScopeForKeys } from '../authz/scope.mjs';
import { fail, unitInScope } from './domain.mjs';
import { JOB_PERMISSIONS } from './job-permissions.mjs';

export function jobPermission(kind) {
  if (Object.hasOwn(JOB_PERMISSIONS, kind)) return JOB_PERMISSIONS[kind];
  fail('Unknown Workforce job kind.');
}

// Background execution must observe revocation even before the role cache expires.
export async function authorizeWfmOperation(db, actor, unit, permission) {
  const user = (await db.query('SELECT id,username,roles,agent_groups,active FROM users WHERE id=$1', [actor])).rows[0];
  if (!user?.active) return false;
  const roles = user.roles?.length ? user.roles.map(role => String(role).toLowerCase()) : ['agent'];
  const rows = (await db.query('SELECT id,permissions,scopes FROM cc_roles WHERE id=ANY($1::text[])', [roles])).rows;
  const definitions = new Map(rows.map(row => [row.id, { key: row.id, permissions: row.permissions || [], scopes: normalizeScopes(row.scopes || {}, { strict: false }).scopes }]));
  const access = await effectiveAccess(user, definitions);
  return can(access, permission) && unitInScope(unit, await resolveScopeForKeys(db, user, access, [permission]));
}
