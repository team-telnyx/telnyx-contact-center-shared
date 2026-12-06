import { readTransferQueues } from "../acd/transfer-directory.mjs";
import { getPostgresPool } from "../postgres.mjs";
import { resolveScopeForKeys } from "../authz/scope.mjs";

export async function flowQueues(authz) {
  // Match the editor. Never union an administrator's queue scope with an agent grant.
  const permission = authz.can("queues:read") ? "queues:read" : "agent:self";
  if (!authz.can(permission)) return [];
  const scope = await resolveScopeForKeys(
    getPostgresPool(),
    authz.user,
    authz.access,
    [permission],
  );
  return (
    await readTransferQueues(getPostgresPool(), new URLSearchParams(), scope)
  ).queues;
}
export async function queuesForSave(nodes, authz) {
  if (
    !nodes.some(
      (n) =>
        n.data?.copilot &&
        ["enqueue", "set_queue_options"].includes(n.data.nodeType),
    )
  )
    return;
  return flowQueues(authz);
}
