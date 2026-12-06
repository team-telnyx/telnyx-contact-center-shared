import { withPermission } from "@/lib/authz/guard";
import { actOnTextWork } from "@/lib/acd/text-lifecycle.mjs";
import { processPool } from "@/lib/processes/http";
import { workItemInScope } from "@/lib/authz/scope.mjs";
import { processError } from "@/lib/processes/catalog.mjs";
export const POST = withPermission(
  "process_work:handle",
  async (request, { params }, authz) => {
    const { id } = await params,
      body = await request.json(),
      pool = processPool();
    if (!(await workItemInScope(pool, authz.scope, id, { channel: "task" })))
      throw processError("Work outside scope", 403);
    return Response.json(
      await actOnTextWork(pool, {
        ...body,
        agentId: String(authz.user.id),
        workItemId: id,
        channel: "task",
      }),
    );
  },
);
