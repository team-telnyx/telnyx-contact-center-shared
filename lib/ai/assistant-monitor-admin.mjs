import { toolScope, visibleIds } from "../admin-chat/tool-scope.mjs";
import { resolveScope } from "../authz/scope.mjs";

// Apply each granting role's object selection together with that role's
// anchors. An assistant configuration has no queue or team to match.
async function monitorAdminIds(pool, authz, permission) {
  if (!authz.can(permission)) return [];
  const { user, access } = authz;
  const scope = await resolveScope(pool, user, access, permission);
  return visibleIds(await toolScope(scope, access, permission, pool, user));
}

export async function monitorAdminAccess(pool, authz, id) {
  const [read, update] = await Promise.all(
    ["ai_assistants:read", "ai_assistants:update"].map((key) => monitorAdminIds(pool, authz, key)),
  );
  return {
    canRead: read == null || read.includes(id),
    canUpdate: update == null || update.includes(id),
  };
}

export const monitorResponse = (body, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

export function monitorAdminError(error) {
  if (error.monitorError) return monitorResponse({ ok: false, error: error.message }, error.status);
  if (error.providerStatus === 404)
    return monitorResponse(
      { ok: false, error: "This assistant is unavailable on the connected Telnyx account." },
      404,
    );
  return monitorResponse(
    { ok: false, error: "Unable to verify monitoring settings. Refresh and try again." },
    error.status === 429 ? 429 : 503,
  );
}
