import { z } from "zod";
import { buildWorkflowExportBundle } from "./workflow-bundles.mjs";

const text = z.string().trim().min(1);
const hints = z.array(text.max(180)).min(1).max(24);
const key = text.max(100).regex(/^[a-z][a-z0-9_]*$/);
const common = {
  label: text.max(500),
  description: text.max(4000),
  hints,
  is_required: z.boolean(),
  completion_trigger: z.enum(["customer", "agent", "either"]),
};
const lookup = z.object({ output: key, purpose: text.max(500) }).strict();
const slot = {
  slot_name: key,
  slot_type: z.enum([
    "text",
    "email",
    "date",
    "number",
    "select",
    "boolean",
    "phone",
  ]),
  slot_options: z.array(text.max(200)).max(100).nullish(),
  slot_validation: text.max(1500),
  lookup: lookup.nullish(),
};
const itemSchema = z
  .object({
    ...common,
    type: z.enum(["slot", "question", "action", "topic"]),
    ...Object.fromEntries(
      Object.entries(slot).map(([k, v]) => [k, v.optional()]),
    ),
  })
  .strict();
const patchSchema = z
  .object({ ...common, slot_validation: slot.slot_validation, lookup })
  .partial()
  .extend({ ref: text })
  .strict();
const itemInput = z.union([text, patchSchema, itemSchema]);
const stageInput = z
  .object({
    ref: text.optional(),
    name: text.max(255).optional(),
    description: text.max(2000).optional(),
    is_required: z.boolean().optional(),
    items: z.array(itemInput).max(100),
  })
  .strict();
const response = z
  .object({
    message: text.max(3000),
    name: text.max(255).optional(),
    description: text.max(3000).optional(),
    category: text.max(100).nullish(),
    stages: z.array(stageInput).min(1).max(40).optional(),
    remove: z.array(text).max(100).optional(),
  })
  .strict();

export function workflowContext(workflow = {}) {
  const original = buildWorkflowExportBundle(workflow);
  return {
    name: workflow.name,
    description: workflow.description,
    category: workflow.category,
    stages: original.stages.map((s, j) => ({
      ref: "s" + j,
      name: s.name,
      description: s.description,
      is_required: s.is_required,
      items: s.items.map(({ mcp_binding, order_index, ...i }, k) => ({
        ref: "i" + j + "_" + k,
        ...i,
        bound: !!mcp_binding,
        lookup: workflow.stages[j].items[k].lookup ?? undefined,
      })),
    })),
  };
}

export function validateWorkflowItems(draft) {
  const slots = new Set(),
    items = draft.stages.flatMap((s) => s.items);
  if (items.length > 350) throw Error("Too many items");
  for (const i of items) {
    if (i.type !== "slot") {
      if (
        Object.keys(slot).some(
          (k) => i[k] != null && !(k === "slot_options" && i[k].length === 0),
        )
      )
        throw Error("Only slots can have slot fields: " + i.label);
      continue;
    }
    if (
      !key.safeParse(i.slot_name).success ||
      !slot.slot_type.safeParse(i.slot_type).success ||
      slots.has(i.slot_name)
    )
      throw Error(
        "Use unique snake_case slot keys and supported types: " + i.label,
      );
    slots.add(i.slot_name);
    if (i.slot_type === "select") {
      const opts = i.slot_options;
      if (
        !Array.isArray(opts) ||
        opts.length < 2 ||
        opts.some((x) => typeof x !== "string" || !x.trim()) ||
        new Set(opts.map((x) => x.trim().toLowerCase())).size !== opts.length
      )
        throw Error("Select requires distinct options: " + i.label);
    } else if (i.slot_options?.length)
      throw Error("Options only for select slots");
  }
  for (const i of items)
    if (
      i.lookup &&
      (!slots.has(i.lookup.output) ||
        i.lookup.output === i.slot_name ||
        (i.mcp_binding && !i.mcp_binding.server_id))
    )
      throw Error(
        "A lookup requires a separate existing output slot and an unbound input",
      );
  return draft;
}

const edits = z
  .object({
    message: text.max(3000),
    patch: z.array(patchSchema).max(350).default([]),
    addItems: z
      .array(z.object({ stage: text, item: itemSchema }).strict())
      .max(100)
      .default([]),
    addStages: z
      .array(stageInput.extend({ before: text.nullish() }))
      .max(20)
      .default([]),
    remove: z.array(text).max(100).default([]),
  })
  .strict();

function expandEdits(original, raw) {
  const changes = edits.safeParse(raw);
  if (!changes.success)
    throw Error(
      "Use edit mode. " +
        changes.error.issues
          .slice(0, 2)
          .map((i) => i.path.join(".") + " " + i.message)
          .join(", "),
    );
  const { message, patch, addItems, addStages, remove } = changes.data;
  const patches = new Map(patch.map((p) => [p.ref, p]));
  if (patches.size !== patch.length) throw Error("Duplicate patch");
  const stages = original.map((s, j) => ({
    ref: "s" + j,
    items: s.items
      .map((_, k) => {
        const ref = "i" + j + "_" + k;
        const p = patches.get(ref);
        patches.delete(ref);
        return p || ref;
      })
      .filter((r) => !remove.includes(r)),
  }));
  if (patches.size) throw Error("Unknown patch ref");
  for (const { stage, item } of addItems) {
    const s = stages.find((s) => s.ref === stage);
    if (!s) throw Error("Unknown destination stage");
    s.items.push(item);
  }
  for (const { before, ...stage } of addStages) {
    const index = before
      ? stages.findIndex((s) => s.ref === before)
      : stages.length;
    if (index < 0 || stage.ref) throw Error("Invalid new stage position");
    stages.splice(index, 0, stage);
  }
  return { message, stages, remove };
}

export function applyWorkflowPlan({ workflow = {}, prompt, templateId }, raw) {
  if (
    workflow.stages?.length &&
    raw &&
    !raw.stages &&
    ["patch", "addStages", "addItems", "remove"].some((k) => raw[k])
  )
    raw = expandEdits(workflow.stages, raw);
  const parsed = response.safeParse(raw);
  if (!parsed.success)
    throw Error(
      "Invalid proposal: " +
        parsed.error.issues
          .slice(0, 3)
          .map((x) => [x.path.join("."), x.message].join(" "))
          .join(", "),
    );
  const {
    message,
    stages,
    name,
    description,
    category,
    remove = [],
  } = parsed.data;
  if (!stages) return { message };
  const original = workflow.stages || [],
    pending = new Map(),
    seen = new Set();
  original.forEach((s, j) =>
    s.items.forEach((i, k) => pending.set("i" + j + "_" + k, i)),
  );
  for (const ref of remove) {
    const i = pending.get(ref);
    if (!i || i.is_required || i.type === "slot" || i.mcp_binding)
      throw Error("Only optional non-slot items may be removed");
    pending.delete(ref);
  }
  const draft = {
    // An empty stage list can still belong to a named, categorized workflow.
    name: workflow.name?.trim() || name,
    description: workflow.description?.trim() || description,
    category: workflow.category?.trim() || category || null,
    is_active: false,
    stages: stages.map((s, j) => {
      const base = s.ref ? original.find((_, k) => s.ref === "s" + k) : null;
      if (s.ref && (!base || seen.has(s.ref)))
        throw Error("Unknown or duplicate stage ref");
      if (s.ref) seen.add(s.ref);
      if (!base?.id && !s.items.length)
        throw Error("New stages must include at least one item");
      if (!(s.name || base?.name) || (!base && !s.description))
        throw Error("Each new stage needs name and description");
      return {
        ...base,
        name: s.name || base.name,
        description: s.description || base?.description,
        is_required: s.is_required ?? base?.is_required ?? true,
        order_index: j,
        items: s.items.map((entry, k) => {
          const patch = typeof entry === "string" ? { ref: entry } : entry;
          if (patch.ref) {
            const { ref, ...changes } = patch,
              prev = pending.get(ref);
            if (!prev) throw Error("Unknown or duplicate item " + ref);
            pending.delete(ref);
            return { ...prev, ...changes, order_index: k };
          }
          if (
            patch.type === "slot" &&
            (!patch.slot_validation || patch.completion_trigger !== "customer")
          )
            throw Error(
              "New slots need slot_validation and customer trigger: " +
                patch.label,
            );
          return { ...patch, order_index: k };
        }),
      };
    }),
  };
  if (!draft.name || (!original.length && !draft.description))
    throw Error("Supply workflow name and description");
  if (pending.size || seen.size !== original.length)
    throw Error(
      "Keep all original stage and item refs, missing " +
        [...pending.keys()].slice(0, 8).join(","),
    );
  if (
    /\bmcp\b/i.test(prompt) &&
    !draft.stages.some((s) => s.items.some((i) => i.lookup || i.mcp_binding))
  )
    throw Error(
      "Include lookup on an input slot and create a distinct output slot for MCP",
    );
  if (templateId?.startsWith("edit")) {
    if (remove.length && templateId !== "edit4")
      throw Error("This edit must preserve all items. Omit remove.");
    if (
      templateId === "edit2" &&
      draft.stages.some(
        (stage, n) => stage.items.length !== original[n]?.items.length,
      )
    )
      throw Error("Validation edits must only patch existing fields.");
    if (
      templateId === "edit1" &&
      original.length > 1 &&
      draft.stages.at(-1).items.length > original.at(-1).items.length
    )
      throw Error(
        "Add the callback phone in the identification stage, before closing.",
      );
    const before = original.flatMap((s) => s.items),
      after = draft.stages.flatMap((s) => s.items);
    const good = {
      edit0:
        draft.stages.length > original.length &&
        draft.stages.at(-1).name === original.at(-1)?.name,
      edit1:
        after.filter(
          (i) =>
            i.slot_type === "phone" &&
            !i.is_required &&
            i.completion_trigger === "customer",
        ).length >
        before.filter((i) => i.slot_type === "phone" && !i.is_required).length,
      edit2: after.some(
        (i) =>
          i.type === "slot" &&
          i.slot_validation !==
            before.find((p) => p.slot_name === i.slot_name)?.slot_validation,
      ),
      edit3: after.some(
        (i) => i.lookup && before.some((p) => p.slot_name === i.slot_name),
      ),
      edit4:
        !before.some(
          (i) =>
            !i.is_required &&
            i.type === "question" &&
            before.some((p) => p.is_required && p.label === i.label),
        ) || after.length < before.length,
    };
    if (good[templateId] === false)
      throw Error("The requested edit was not completed: " + templateId);
  }
  return { message, draft: validateWorkflowItems(draft) };
}
