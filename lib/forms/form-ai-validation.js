import { z } from "zod";
import { applyFormOperation, navigationSetting, normalizeAiFieldPatch, validateFormOperations } from "./form-operations.js";
import {
  FORM_COMPONENT_TYPES, FORM_COMPONENT_REGISTRY, flattenPageOrder, getFieldChildIds,
  normalizeFormDefinition, validateFormDefinition,
} from "./form-schema.js";

const id = z.string().regex(/^[A-Za-z0-9_:-]+$/);
const scalar = z.union([z.string(), z.number(), z.boolean()]);
const option = z.union([scalar, z.object({ label: z.string(), value: scalar })]);
const props = z.object({
  children: z.array(id).optional(),
  columns: z.number().int().min(1).max(6).optional(),
  rows: z.number().int().min(1).max(12).optional(),
  slots: z.array(z.array(id)).optional(),
  cells: z.record(z.string(), z.array(id)).optional(),
  layoutByChild: z.record(id, z.record(z.string(), scalar)).optional(),
  items: z.array(z.record(z.string(), scalar)).optional(),
  buttons: z.array(z.record(z.string(), scalar)).optional(),
}).catchall(scalar);
const fieldPatch = z.object({
  id: id.optional(), type: z.enum(FORM_COMPONENT_TYPES).optional(), label: z.string().optional(),
  variableName: z.string().optional(), required: z.boolean().optional(), hidden: z.boolean().optional(),
  placeholder: z.string().optional(), helpText: z.string().optional(), contextPath: z.string().optional(),
  defaultValue: z.union([scalar, z.array(scalar), z.null()]).optional(),
  options: z.array(option).optional(), props: props.optional(),
});
const pagePatch = z.object({ title: z.string().min(1).optional(), description: z.string().optional(), icon: z.string().optional() });
const assignment = z.object({
  queue_ids: z.array(z.string()).optional(),
  queue_names: z.array(z.string()).optional(),
  auto_open: z.boolean().optional(),
});

function requireValid(condition, message) {
  if (!condition) throw new Error(message);
}

function checkOperation(form, op) {
  const type = op.type || op.op;
  const fieldId = op.fieldId || op.id;
  const pageId = op.pageId || op.targetPageId || op.page_id;
  const field = form.schema.fields.find(item => item.id === fieldId);
  const pages = form.schema.pages;
  const hasPage = key => pages.some(page => page.id === key);
  if (op.index != null) requireValid(Number.isInteger(op.index) && op.index >= 0, "Expected a zero-based index");
  if (["updateField", "removeField", "moveField", "addToLayout", "setBinding"].includes(type)) {
    requireValid(field, `Unknown fieldId: ${fieldId}`);
  }
  if (["addField", "moveField", "addToLayout"].includes(type) && pageId != null) {
    requireValid(hasPage(pageId), `Unknown pageId: ${pageId}`);
  }
  if (type === "addField" || type === "updateField") {
    const adding = type === "addField";
    const source = adding ? op.field : op.patch || op.field;
    requireValid(source && typeof source === "object" && !Array.isArray(source), "Expected a field or patch object");
    requireValid(source.props === undefined || (source.props && typeof source.props === "object" && !Array.isArray(source.props)), "Invalid field props");
    const patch = normalizeAiFieldPatch(adding ? {} : field, source);
    const result = fieldPatch.safeParse(patch);
    requireValid(result.success, `Invalid field property: ${result.error?.issues[0].path.join(".")}`);
    if (adding) {
      requireValid(patch.id && patch.type, "addField needs field.id and field.type");
      requireValid(!form.schema.fields.some(item => item.id === patch.id), `Duplicate field: ${patch.id}`);
    } else {
      requireValid(!patch.id || patch.id === fieldId, "Field ids cannot change");
      requireValid(Object.keys(result.data).length, "Missing field patch");
    }
    const settings = { ...(adding ? {} : field.props), ...patch.props };
    if (settings.slots) requireValid(settings.slots.length <= (settings.columns ?? 2), "Too many column slots");
    for (const key of Object.keys(settings.cells || {})) {
      const [row, col] = key.split(/[:-]/).map(Number);
      requireValid(/^\d+[:-]\d+$/.test(key) && row < (settings.rows ?? 2) && col < (settings.columns ?? 2), "Grid cell outside layout");
    }
  }
  if (type === "addPage") {
    const key = pageId || op.id;
    requireValid(id.safeParse(key).success && !hasPage(key), "Missing or duplicate page id");
    requireValid(typeof op.title === "string" && op.title.trim() && pagePatch.safeParse(op).success, "Invalid page title or description");
    requireValid(!op.fields?.length, "Use addField after addPage");
  }
  if (["updatePage", "removePage", "movePage"].includes(type)) {
    requireValid(hasPage(pageId || op.id), "Unknown page id");
    if (type === "removePage") requireValid(pages.length > 1, "Reuse the last page");
    if (type === "updatePage") {
      const patch = pagePatch.safeParse(op.patch || op.page || op);
      requireValid(patch.success && Object.keys(patch.data).length, "Invalid page patch");
    }
  }
  if (type === "setQueueAssignment") {
    const parsed = assignment.safeParse(op);
    requireValid(parsed.success && Object.keys(parsed.data).length, "Invalid queue assignment");
  }
  if (type === "setBinding") requireValid("binding" in op || "value" in op, "Missing binding");
  if (type === "setDataTargetProposal") requireValid(op.proposal || op.value, "Missing data target proposal");
  if (type === "setFormSchemaOptions") {
    requireValid(typeof navigationSetting(op) === "boolean", "Expected showNavigationButtons boolean");
  }
}

function checkLayout(form) {
  const { fields, pages } = form.schema;
  const ids = new Set(fields.map(field => field.id));
  const assigned = new Set(pages.flatMap(page => page.fields));
  for (const field of fields) {
    for (const child of getFieldChildIds(field)) {
      requireValid(ids.has(child) && !assigned.has(child), `Missing or repeated child: ${child}`);
      assigned.add(child);
    }
    if (FORM_COMPONENT_REGISTRY[field.type]?.options) {
      const values = field.options.map(option => String(option.value));
      requireValid(values.length && values.every(value => value.trim()) && new Set(values).size === values.length, `Invalid choices: ${field.id}`);
    }
  }
  requireValid(flattenPageOrder(pages, fields).length === fields.length, "Circular or unreachable layout");
}

export function applyFormAiResponse(currentForm, response, activePageId) {
  const validation = validateFormOperations(response?.operations);
  requireValid(validation.ok, validation.errors[0]?.message);
  const operations = response.operations.map(op => {
    if (activePageId && (op.type || op.op) === "addField" && !op.pageId && !op.targetPageId && !op.page_id) {
      return { ...op, pageId: activePageId };
    }
    return op;
  });
  const reason = typeof response.reason === "string" ? response.reason.trim() : "";
  if (!operations.length) {
    requireValid(reason, "An empty edit needs a clarification");
    return { form: currentForm, reason, operations, validation };
  }
  const original = normalizeFormDefinition(currentForm);
  let form = original;
  for (const op of operations) {
    checkOperation(form, op);
    form = applyFormOperation(form, op);
  }
  const checked = validateFormDefinition(form);
  requireValid(checked.ok, checked.errors[0]?.message);
  checkLayout(form);
  requireValid(JSON.stringify(form) !== JSON.stringify(original), "Operations made no changes");
  return { form, reason, operations, validation: checked };
}
