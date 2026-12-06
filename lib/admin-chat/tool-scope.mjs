import { scopeFor } from '../authz/effective.mjs';
import { interactionScopeSql, channelInScope, mergeScopes, queueScopeSql, resolveGrantScope } from '../authz/scope.mjs';

// Keep each role's object selection attached to its own queue, team and channel grants.
export async function toolScope(scope, access, permission, db, user) {
  if (!access || access.wildcard) return scope;
  const resource = permission.split(':')[0];
  const grants = scopeFor(access, permission)?.grants || [];
  if (!grants.some(grant => grant.objects?.[resource]?.mode === 'list')) return scope;
  const clauses = await Promise.all(grants.map(async grant => {
    const selection = grant.objects?.[resource];
    const anchors = await resolveGrantScope(db, user, grant);
    return { ...anchors, objectIds: selection?.mode === 'list' ? selection.ids : null };
  }));
  return { ...scope, restricted: true, objectClauses: clauses };
}

export function scopeForObject(scope, id) {
  if (!scope.objectClauses) return scope;
  const matching = scope.objectClauses.filter(clause => !clause.objectIds || clause.objectIds.includes(id));
  if (!matching.length) throw Object.assign(Error('Object permission required'), { status: 403 });
  return matching.reduce((result, clause) => mergeScopes(result, clause), null);
}

export function channelObjectConditions(scope, channel, params) {
  const grants = (scope.objectClauses || scope.clauses || [scope]).filter(clause => channelInScope(clause, channel) && clause.teamIds == null && clause.campaignIds == null);
  if (!grants.length) return ['FALSE'];
  const alternatives = grants.map(clause => {
    const terms = queueScopeSql(clause, 'queue_id', params);
    if (clause.objectIds) {
      params.push(clause.objectIds);
      terms.push('id::text = ANY($' + params.length + '::text[])');
    }
    return '(' + (terms.join(' AND ') || 'TRUE') + ')';
  });
  return ['(' + alternatives.join(' OR ') + ')'];
}

// Preserve each grant's associated anchors when an object selection is present.
export function visibleIds(scope, axis) {
  const clauses = scope.objectClauses || scope.clauses || [scope];
  const visible = new Set();
  for (const grant of clauses) {
    const ids = axis ? grant[axis] : null;
    if (grant.restricted && !ids) continue;
    // A grant narrowed by a second, incompatible dimension cannot authorize a whole config.
    if (grant.channels != null || grant.campaignIds != null ||
        (axis !== 'teamIds' && grant.teamIds != null) || (axis !== 'queueIds' && grant.queueIds != null)) continue;
    if (ids == null && grant.objectIds == null) return null;
    for (const id of grant.objectIds || ids) if (!ids || ids.includes(id)) visible.add(id);
  }
  return [...visible];
}
export function accessible(scope, id, axis) {
  const ids = visibleIds(scope, axis);
  if (ids && !ids.includes(id)) throw Object.assign(Error('Configuration outside the permitted scope'), {status:403});
}

export function queueConfigConditions(scope, column, params) {
  const ids = visibleIds(scope, 'queueIds');
  if (ids === null) return [];
  params.push(ids);
  return [column + '=ANY($' + params.length + '::text[])'];
}

export function operationalScopeWhere(scope, columns, params) {
  // These operational facts have no campaign attribution. Keep each granting role's anchors together.
  const grants = (scope.clauses || [scope]).filter((g) => g.campaignIds == null);
  return (
    grants
      .map((g) => '(' + (interactionScopeSql(g, columns, params).join(' AND ') || 'TRUE') + ')')
      .join(' OR ') || 'FALSE'
  );
}
