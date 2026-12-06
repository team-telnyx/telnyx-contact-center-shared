import { withPermission } from "@/lib/authz/guard";
import {
  processPool,
  readProcessJson,
  visibleCase,
} from "@/lib/processes/http";
import {
  formView,
  lockedStep,
  saveForm,
  transaction,
} from "@/lib/processes/runtime.mjs";
import { processError } from "@/lib/processes/catalog.mjs";
async function handle(request, { params }, authz) {
  const { id } = await params,
    actor = String(authz.user.id);
  const body =
    request.method === "POST" ? await readProcessJson(request) : null;
  const result = await transaction(processPool(), async (db) => {
    const ctx = await lockedStep(db, id);
    if (
      !visibleCase(authz.scope, {
        queue_id: ctx.step.queue_id,
        assignee: actor,
      })
    )
      throw processError("Outside work scope", 403);
    return body ? saveForm(db, ctx, actor, body) : formView(db, ctx, actor);
  });
  return Response.json(result);
}
export const GET = withPermission("process_work:handle", handle);
export const POST = withPermission("process_work:handle", handle);
