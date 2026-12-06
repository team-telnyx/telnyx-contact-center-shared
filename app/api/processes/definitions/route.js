import { withPermission } from "@/lib/authz/guard";
import { permittedDefinition, processPool } from "@/lib/processes/http";
export const GET = withPermission(
  "process_instances:start",
  async (request, _context, authz) => {
    const source =
      new URL(request.url).searchParams.get("source") === "assist"
        ? "assist"
        : "forms";
    const rows = (
      await processPool()
        .query(`SELECT DISTINCT ON (flow_id) flow_id,name,version,retired_at,
    (SELECT n->'data'->'config'->'sources' FROM jsonb_array_elements(graph->'nodes') n WHERE n->'data'->>'nodeType'='process_start') sources
    FROM cc_process_versions ORDER BY flow_id,version DESC`)
    ).rows;
    return Response.json({
      definitions: rows
        .filter(
          (f) =>
            !f.retired_at &&
            f.sources?.includes(source) &&
            permittedDefinition(authz, "process_instances:start", f.flow_id),
        )
        .map(({ sources, ...f }) => f),
    });
  },
);
