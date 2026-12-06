import { withPermission } from "@/lib/authz/guard";
import {
  processPool,
  readProcessJson,
  requireDefinition,
} from "@/lib/processes/http";
import { infer } from "@/lib/processes/executors.mjs";
import {
  mapFields,
  parseSetting,
  processError,
} from "@/lib/processes/catalog.mjs";

export const POST = withPermission(
  "process_definitions:test",
  async (request, { params }, authz) => {
    const { id } = await params;
    requireDefinition(authz, "process_definitions:test", id);
    const pool = processPool(),
      body = await readProcessJson(request);
    const graph = (
      await pool.query("SELECT nodes,metadata FROM voice_flows WHERE id=$1", [
        id,
      ])
    ).rows[0];
    if (!graph || graph.metadata?.flowKind !== "process")
      throw processError("Process not found", 404);
    const c = graph.nodes.find(
      (n) => n.id === body.nodeId && n.data?.nodeType === "process_inference",
    )?.data.config;
    if (!c?.instructions || !c.model)
      throw processError("Save a configured inference stage before testing it");
    const input = mapFields(body.sample, parseSetting(c.inputMap, {}));
    let usage;
    const result = await infer(c, input, fetch, (metrics) => {
      usage = metrics;
    });
    return Response.json(
      {
        input,
        result,
        mapped: mapFields(result, parseSetting(c.outputMap, {})),
        usage,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  },
);
