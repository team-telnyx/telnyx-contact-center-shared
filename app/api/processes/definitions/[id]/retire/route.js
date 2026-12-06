import { withPermission } from "@/lib/authz/guard";
import { processPool, requireDefinition } from "@/lib/processes/http";
import { processError } from "@/lib/processes/catalog.mjs";
import { transaction } from "@/lib/processes/runtime.mjs";

export const POST = withPermission(
  "process_definitions:retire",
  async (request, { params }, authz) => {
    const { id } = await params,
      { version } = await request.json();
    requireDefinition(authz, "process_definitions:retire", id);
    return Response.json(
      await transaction(processPool(), async (db) => {
        await db.query("SELECT id FROM voice_flows WHERE id=$1 FOR UPDATE", [
          id,
        ]);
        const row = (
          await db.query(
            "SELECT version,retired_at FROM cc_process_versions WHERE flow_id=$1 ORDER BY version DESC LIMIT 1",
            [id],
          )
        ).rows[0];
        if (!row || row.version !== version)
          throw processError("Reload the published version first", 409);
        if (!row.retired_at)
          await db.query(
            "UPDATE cc_process_versions SET retired_at=now(),retired_by=$3 WHERE flow_id=$1 AND version=$2",
            [id, version, String(authz.user.id)],
          );
        return { version, retired: true };
      }),
    );
  },
);
