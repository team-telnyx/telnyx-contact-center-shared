import { getPostgresPool } from "@/lib/postgres.mjs";
import { scopeFor } from "@/lib/authz/effective.mjs";
import { interactionInScope } from "@/lib/authz/scope.mjs";
import { processError } from "./catalog.mjs";
export function processPool() {
  const pool = getPostgresPool();
  if (!pool) throw processError("Database unavailable", 503);
  return pool;
}
export function permittedDefinition(authz, permission, id) {
  return permittedObject(authz, permission, "process_definitions", id);
}
export function permittedObject(authz, permission, resource, id) {
  if (!authz.can(permission)) return false;
  const scopes = scopeFor(authz.access, permission);
  return (scopes?.grants || [scopes]).some((scope) => {
    const selection = scope?.objects?.[resource];
    return (
      !selection || selection.mode === "all" || selection.ids?.includes(id)
    );
  });
}
export function requireDefinition(authz, permission, id) {
  if (!permittedDefinition(authz, permission, id))
    throw processError("Process outside authorized scope", 403);
}
export function visibleCase(scope, row) {
  return interactionInScope(scope, {
    channel: "task",
    queueIds: [row.queue_id],
    agentIds: [row.assignee],
  });
}
export async function readProcessJson(request) {
  if (!request.body) throw processError("A JSON body is required");
  const limit = 256 * 1024;
  if (Number(request.headers.get("content-length")) > limit)
    throw processError("Process payload too large", 413);
  const reader = request.body.getReader(),
    chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        throw processError("Process payload too large", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed;
  } catch {}
  throw processError("Expected a JSON object");
}
export async function processResponse(fn, status = 200) {
  try {
    return Response.json(await fn(), {
      status,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (e) {
    const status = e.status || 500;
    return Response.json(
      { error: status >= 500 ? "Process operation unavailable" : e.message },
      { status },
    );
  }
}
