import { requirePermission } from "@/lib/authz/guard";
import { integrationPrincipal } from "@/lib/processes/policy.mjs";
import { startInstance, transaction } from "@/lib/processes/runtime.mjs";
import { processError } from "@/lib/processes/catalog.mjs";
import {
  processPool,
  processResponse,
  readProcessJson,
  requireDefinition,
} from "@/lib/processes/http";
export function POST(request, { params }) {
  return processResponse(async () => {
    const pool = processPool(),
      { key: flow } = await params;
    let actor,
      source,
      inlineAgent = null;
    if (request.headers.has("authorization")) {
      const principal = integrationPrincipal(request);
      if (!principal.start || !principal.flows?.includes(flow))
        throw processError("Process launch not permitted", 403);
      actor = "integration:" + principal.id;
      source = "api";
    } else {
      const authz = await requirePermission("process_instances:start", {
        request,
      });
      requireDefinition(authz, "process_instances:start", flow);
      actor = "user:" + authz.user.id;
      inlineAgent = String(authz.user.id);
      source = "forms";
    }
    const body = await readProcessJson(request);
    if (source === "forms" && body.source === "assist") source = "assist";
    return transaction(pool, (db) =>
      startInstance(db, flow, {
        actor,
        source,
        key: request.headers.get("idempotency-key"),
        data: body.data ?? {},
        originId: inlineAgent ? body.originId : null,
        inlineAgent,
      }),
    );
  }, 202);
}
