import { createHash } from 'node:crypto';
// JSONB reorders object keys. Hash semantic JSON, not insertion order.
export const digest = value => createHash('sha256').update(JSON.stringify(value, (_key, item) =>
  item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)).digest('hex');
// Scope arrays are sets. PostgreSQL row order can change after an unrelated
// profile update; only changed membership must invalidate saved results.
export function scopeDigest(scope) {
  const canonical = value => Array.isArray(value) ? value.map(canonical).sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).filter(key=>!['_reportingOwner','_reportingPermission'].includes(key)).sort().map(key => [key, canonical(value[key])])) : value;
  return digest(canonical(scope));
}
