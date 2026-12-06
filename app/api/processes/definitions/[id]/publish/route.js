import { withPermission } from "@/lib/authz/guard";
import {
  processPool,
  requireDefinition,
  permittedObject,
} from "@/lib/processes/http";
import { publish, transaction } from "@/lib/processes/runtime.mjs";
import { resolveScope, queueInScope } from "@/lib/authz/scope.mjs";
import { processError } from "@/lib/processes/catalog.mjs";
export const POST = withPermission(
  "process_definitions:publish",
  async (request, { params }, authz) => {
    const { id } = await params,
      body = await request.json();
    requireDefinition(authz, "process_definitions:publish", id);
    const version = await transaction(processPool(), (db) =>
      publish(db, id, String(authz.user.id), body.revision, async (flow) => {
        const scope = await resolveScope(
          db,
          authz.user,
          authz.access,
          "queues:read",
        );
        for (const node of flow.nodes.filter(
          (n) => n.data?.nodeType === "process_form",
        )) {
          const c = node.data.config;
          if (
            !permittedObject(authz, "forms:read", "forms", c.formId) ||
            !authz.can("queues:read") ||
            !queueInScope(scope, c.queueId)
          )
            throw processError("Form or queue outside publication scope", 403);
        }
        for (const node of flow.nodes.filter(
          (n) => n.data?.nodeType === "ai_decision",
        )) {
          const queueIds = node.data.config?.allowed_queue_ids;
          if (
            !authz.can("queues:read") ||
            (Array.isArray(queueIds) && queueIds.some((id) => !queueInScope(scope, id)))
          )
            throw processError("AI Decision queue outside publication scope", 403);
        }
      }),
    );
    return Response.json({ ok: true, ...version });
  },
);
