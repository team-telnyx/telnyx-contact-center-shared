import test from "node:test";
import assert from "node:assert/strict";
import { createBlankForm, createDefaultForm, normalizeFormDefinition } from "../lib/forms/form-schema.js";
import { applyFormAiResponse } from "../lib/forms/form-ai-validation.js";
import { buildFormAiRequest } from "../lib/forms/form-ai-instructions.js";
import { generateFormEdits } from "../lib/forms/form-ai.js";
import { buildOperationPreview, validateOperationOutput } from "../lib/ai-operations/playground.mjs";

const draft = normalizeFormDefinition(createDefaultForm());
const email = { id: "email", label: "Email", type: "text", variableName: "email", required: true };
const addEmail = { type: "addField", field: email };
const context = { currentForm: draft, prompt: "Dodaj adres e-mail.", apiKey: "test" };
const settings = { ai_default_model: "platform/model", ai_operations: { "form-builder": { model: "forms/model", instructions: "Prefer short labels." } } };
const completion = (content, finish_reason = "stop") => Response.json({ choices: [{ message: { content }, finish_reason }] });

test("a new blank form never reintroduces starter fields on generation or reload", () => {
  const blank = normalizeFormDefinition(createBlankForm());
  assert.deepEqual(blank.schema.fields, []);
  const { form } = applyFormAiResponse(blank, { operations: [addEmail] });
  assert.deepEqual(normalizeFormDefinition(form).layout.order, ["email"]);
  assert.deepEqual(form.schema.pages[0].fields, ["email"]);
});

test("the operation lab and Forms share the request and simulate the resulting form", () => {
  const sample = { prompt: context.prompt, currentForm: draft };
  const preview = buildOperationPreview({ id: "form-builder", sample, config: {} }, { defaultModel: "platform/model" });
  assert.deepEqual(preview.baseline, buildFormAiRequest(sample));
  assert.equal(preview.request.enable_thinking, false);
  assert.equal(preview.request.guided_json, undefined);
  assert.equal(validateOperationOutput("form-builder", JSON.stringify({ operations: [addEmail] }), sample, "stop").valid, true);
  const invalid = { operations: [{ type: "removeField", "fieldId:": "notes" }] };
  assert.equal(validateOperationOutput("form-builder", JSON.stringify(invalid), sample, "stop").valid, false);
});

test("nested fields remain reachable exactly once through save normalization and moves", () => {
  const operations = [
    { type: "updatePage", pageId: "page_1", patch: { title: "Contact" } },
    { type: "addPage", pageId: "details", title: "Details" },
    { type: "setFormSchemaOptions", showNavigationButtons: false },
    addEmail,
    { type: "addField", field: { id: "pair", type: "columns", props: { columns: 2, slots: [["customer_name"], ["email"]] } } },
    { type: "addField", field: { id: "card", type: "card", props: { children: ["pair"] } } },
    { type: "moveField", fieldId: "notes", targetPageId: "details" },
  ];
  const { form } = applyFormAiResponse(draft, { operations });
  assert.deepEqual(form.schema.pages.map(page => page.fields), [["card"], ["notes"]]);
  assert.deepEqual(form.layout.order, ["card", "pair", "customer_name", "email", "notes"]);
  assert.equal(form.schema.showNavigationButtons, false);
  assert.deepEqual(normalizeFormDefinition(form), form);
  const moved = applyFormAiResponse(form, { operations: [
    { type: "moveField", fieldId: "email", targetPageId: "details", index: 0 },
    { type: "addField", field: { ...email, id: "phone", variableName: "phone" } },
  ] }, "details").form;
  assert.deepEqual(moved.schema.pages[1].fields, ["email", "notes", "phone"]);
  assert.deepEqual(moved.schema.fields.find(field => field.id === "pair").props.slots, [["customer_name"], []]);
  const ungrouped = applyFormAiResponse(form, { operations: [
    { type: "moveField", fieldId: "card", targetPageId: "details" },
    { type: "moveField", fieldId: "email", index: 0 },
  ] }).form;
  assert.deepEqual(ungrouped.schema.pages[1].fields, ["email", "notes", "card"]);
});

test("invalid batches fail atomically before normalization can hide broken model output", () => {
  const original = structuredClone(draft);
  for (const op of [
    null, { type: "removeField", "fieldId:": "notes" }, { type: "unsupported" },
    { type: "addField", field: { ...email, id: "other", type: "tel" } },
    { ...addEmail, pageId: "unknown" }, addEmail,
    { type: "updateField", fieldId: "notes", patch: { id: "replacement" } },
    { type: "updateField", fieldId: "notes", patch: { variableName: "email" } },
    { type: "updateField", fieldId: "notes", patch: { label: {} } },
    { type: "updateField", fieldId: "notes", patch: { type: "select", options: [] } },
    { type: "addField", field: { id: "block", type: "card", props: { children: ["missing"] } } },
    { type: "addField", field: { id: "block", type: "section", props: { children: ["block"] } } },
    { type: "addField", field: { id: "block", type: "columns", props: { slots: [["email"], ["email"]] } } },
    { type: "addField", field: { id: "block", type: "grid", props: { rows: 1, cells: { "1:1": ["email"] } } } },
  ]) assert.throws(() => applyFormAiResponse(draft, { operations: [addEmail, op] }), JSON.stringify(op));
  assert.throws(() => applyFormAiResponse(draft, { operations: [{ type: "updateField", fieldId: "notes", patch: { required: false } }] }));
  assert.throws(() => applyFormAiResponse(draft, { reason: "Done" }));
  assert.deepEqual(draft, original);
});

test("a conversational follow-up includes bounded context and retries once from the original draft", async () => {
  const calls = [];
  const history = Array.from({ length: 8 }, (_, i) => ({ role: "user", text: String(i).repeat(2500) }));
  const result = await generateFormEdits({ ...context, history, selectedFieldId: "notes", activePageId: "page_1", prompt: "Teraz ustaw je jako obowiązkowe." }, {
    settings, fetchImpl: async (url, request) => {
      calls.push(JSON.parse(request.body));
      if (calls.length === 1) return completion(JSON.stringify({ operations: [addEmail, { type: "removeField", fieldId: "unknown" }] }));
      return completion(JSON.stringify({ reason: "Gotowe", operations: [{ type: "updateField", fieldId: "notes", patch: { required: true } }] }));
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(result.model, "forms/model");
  assert.match(calls[0].messages[0].content, /Prefer short labels/);
  const payload = JSON.parse(calls[0].messages[1].content);
  assert.equal(payload.selectedFieldId, "notes");
  assert.equal(payload.activePageId, "page_1");
  assert.equal(payload.history.length, 6);
  assert.equal(payload.history[0].text, "2".repeat(2000));
  assert.match(calls[1].messages.at(-1).content, /Unknown fieldId/);
  assert.equal(result.form.schema.fields.length, 2);
  assert.equal(result.form.schema.fields[1].required, true);
  assert.equal(draft.schema.fields[1].required, false);
});

test("clarifications leave the draft intact and one-off model choices override the configured model", async () => {
  const result = await generateFormEdits({ ...context, preferredModel: "selected/model" }, {
    settings, fetchImpl: async () => completion('{"reason":"Which field?","operations":[]}'),
  });
  assert.equal(result.model, "selected/model");
  assert.equal(result.attempts, 1);
  assert.equal(result.form, draft);
});

test("a retry drops only the inference options rejected by the provider", async () => {
  for (const [status, error, rejected] of [
    [400, { error: "response_format is unsupported" }, ["response_format"]],
    [422, { errors: [{ title: "Unknown enable_thinking" }] }, ["enable_thinking"]],
    [400, { errors: [{ title: "Unsupported response_format", detail: "Also remove enable_thinking" }] }, ["response_format", "enable_thinking"]],
  ]) {
    const calls = [];
    const result = await generateFormEdits(context, {
      settings, fetchImpl: async (_url, request) => {
        calls.push(JSON.parse(request.body));
        if (calls.length === 1) return Response.json(error, { status });
        return completion(JSON.stringify({ operations: [addEmail] }));
      },
    });
    const expected = { ...calls[0] };
    for (const key of rejected) delete expected[key];
    assert.equal(result.attempts, 2);
    assert.deepEqual(calls[1], expected);
  }
});

test("truncated, malformed and reasoning-only completions never apply edits or leak upstream bodies", async () => {
  const json = JSON.stringify({ operations: [addEmail] });
  for (const reply of [
    () => completion(json, "length"), () => completion("{"),
    () => Response.json({ choices: [{ message: { reasoning_content: json } }] }),
    () => new Response("<html>private proxy diagnostic</html>", { status: 502 }),
    () => Response.json({ error: "private provider error" }, { status: 401 }),
  ]) {
    let calls = 0;
    await assert.rejects(generateFormEdits(context, { settings, fetchImpl: async () => { calls++; return reply(); } }),
      error => !error.message.includes("private") && /validation|HTTP/.test(error.message));
    assert.equal(calls, reply().status === 401 ? 1 : 2);
  }
});
