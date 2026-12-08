import { z } from "zod";
import { validateWorkflowItems } from "./workflow-plan.mjs";

const id = z.string().uuid();
const string = z.string().trim().min(1);
const item = z.object({
  id: id.optional(),
  type: z.enum(["slot", "question", "topic", "action"]),
  label: string.max(500),
  description: z.string().max(8000).nullish(),
  prompt_hint: z.string().max(4000).nullish(),
  hints: z.array(string.max(500)).max(100).nullish(),
  is_required: z.boolean(),
  completion_trigger: z.enum(["customer", "agent", "either"]),
  slot_name: string.max(100).nullish(),
  slot_type: string.max(50).nullish(),
  slot_validation: z.string().max(4000).nullish(),
  slot_options: z.array(string.max(500)).max(250).nullish(),
  lookup: z
    .object({ purpose: string.max(500), output: string.max(100) })
    .nullish(),
  mcp_binding: z.record(z.string(), z.unknown()).nullish(),
});
export const workflowDraft = z.object({
  name: string.max(255),
  description: z.string().max(8000).nullish(),
  category: z.string().max(100).nullish(),
  stages: z
    .array(
      z
        .object({
          id: id.optional(),
          name: string.max(255),
          description: z.string().max(4000).nullish(),
          is_required: z.boolean(),
          items: z.array(item).max(100),
        })
        .refine((stage) => stage.id || stage.items.length > 0, {
          message: "New stages must include at least one item",
          path: ["items"],
        }),
    )
    .min(1)
    .max(40),
});
export function revisionOf(w) {
  if (!w?.id) return null;
  return JSON.stringify([
    w.id,
    w.updated_at,
    w.is_active,
    w.ai_assistant_id,
    ...w.stages.flatMap((s) => [
      [s.id, s.updated_at, s.order_index],
      ...s.items.map((i) => [i.id, i.updated_at, i.order_index]),
    ]),
  ]);
}
function validOutputPath(value) {
  return (
    typeof value === "string" &&
    /^(?:[\w-]+|\d+)(?:\.[\w-]+|\[\d+\])*$/.test(value) &&
    !/(?:^|\.)(constructor|prototype|__proto__)(?:\.|$)/.test(value)
  );
}
export function needsMapping(i) {
  if (!i.lookup) return false;
  const b = i.mcp_binding;
  return (
    !b?.server_id ||
    !b.tool_name ||
    b.trigger !== "on_fill" ||
    !Object.values(b.arguments || {}).some(
      (v) => v === "{{slots." + i.slot_name + "}}",
    ) ||
    !validOutputPath(b.outputs?.[i.lookup.output])
  );
}

export function checkedDraft(input, original) {
  const draft = workflowDraft.parse(input);
  validateWorkflowItems(draft);
  const oldStages = new Set(original?.stages.map((s) => s.id));
  const oldItems = new Map(
    original?.stages.flatMap((s) => s.items.map((i) => [i.id, i])),
  );
  for (const s of draft.stages) {
    if (s.id && !oldStages.delete(s.id)) throw Error("Invalid stage reference");
    for (const i of s.items) {
      const prev = oldItems.get(i.id);
      if (
        i.id &&
        (!prev ||
          prev.type !== i.type ||
          (prev.slot_name || null) !== (i.slot_name || null) ||
          (prev.slot_type || null) !== (i.slot_type || null))
      )
        throw Error("Invalid item reference");
      if (
        !prev &&
        (!i.hints?.length ||
          !i.description ||
          (i.type === "slot" &&
            (!i.slot_validation || i.completion_trigger !== "customer")))
      )
        throw Error("Incomplete item");
      if (i.lookup) {
        if (prev?.mcp_binding || needsMapping(i))
          throw Error("Incomplete MCP lookup");
        const b = i.mcp_binding;
        // Only verified read mappings are constructed here. No model supplied actions.
        i.mcp_binding = z
          .object({
            server_id: string.max(255),
            tool_name: string.max(255),
            arguments: z.record(string, string),
            outputs: z.record(string, string),
          })
          .parse(b);
        i.mcp_binding.trigger = "on_fill";
        i.mcp_binding.result_key = i.slot_name + "_lookup";
        if (
          Object.keys(b.outputs).length !== 1 ||
          Object.keys(b.arguments).length !== 1 ||
          Object.values(b.arguments).some(
            (v) => v !== "{{slots." + i.slot_name + "}}",
          )
        )
          throw Error("Invalid mapping");
        delete i.lookup;
      } else {
        if (i.mcp_binding && !prev?.mcp_binding)
          throw Error("Unexpected binding");
        i.mcp_binding = prev?.mcp_binding ?? null;
      }
      oldItems.delete(i.id);
    }
  }
  if (
    oldStages.size ||
    [...oldItems.values()].some(
      (i) => i.type === "slot" || i.is_required || i.mcp_binding,
    )
  )
    throw Error("Missing protected items");
  return draft;
}
