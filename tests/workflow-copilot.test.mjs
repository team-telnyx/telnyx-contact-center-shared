import test from "node:test";
import { z } from "zod";
import { loadRoute } from "./helpers/route-harness.mjs";
import { workflowDraft } from "../lib/agent-assist/workflow-draft.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { UI_LOCALES, messageId } from "../lib/i18n/locales.mjs";
import { workflowPromptGroups } from "../components/admin/workflow-copilot-prompts.mjs";
import {
  buildWorkflowRequest,
  generateWorkflow,
} from "../lib/agent-assist/workflow-copilot.mjs";
import { applyWorkflowPlan } from "../lib/agent-assist/workflow-plan.mjs";
import {
  checkedDraft,
  needsMapping,
  revisionOf,
} from "../lib/agent-assist/workflow-draft.mjs";
import { saveWorkflowDraft } from "../lib/agent-assist/save-workflow-draft.mjs";

const slot = {
  type: "slot",
  label: "Issue",
  description: "Collect the issue",
  hints: ["connection"],
  is_required: true,
  completion_trigger: "customer",
  slot_name: "issue",
  slot_type: "select",
  slot_options: ["VPN", "Email"],
  slot_validation: "One service only.",
};
const plan = (...items) => ({
  message: "Check",
  name: "Helpdesk",
  description: "Support",
  stages: [{ name: "Discovery", description: "Identify the issue", items }],
});
const action = {
  type: "action",
  label: "Greet",
  description: "Greet the caller",
  hints: ["hello"],
  is_required: true,
  completion_trigger: "agent",
};
const original = {
  ...plan(action, slot),
  id: randomUUID(),
  updated_at: new Date().toISOString(),
  is_active: false,
};
original.stages[0] = {
  ...original.stages[0],
  id: randomUUID(),
  is_required: true,
  items: [
    { ...action, id: randomUUID() },
    { ...slot, id: randomUUID() },
  ],
};
const draftOf = (...items) =>
  applyWorkflowPlan({ prompt: "Build" }, plan(...items)).draft;

test("Password reset preserves supplied metadata for new and saved empty workflows", () => {
  const reply = {
    ...plan(slot),
    name: "Safe Password Reset",
    category: "IT",
    description: "Reset securely",
  };
  for (const id of [undefined, randomUUID()]) {
    const workflow = {
      id,
      name: "IT Helpdesk",
      category: "Support",
      description: "Internal help",
      stages: [],
    };
    const { draft } = applyWorkflowPlan({ workflow, templateId: "it1" }, reply);
    for (const key of ["name", "category", "description"])
      assert.equal(draft[key], workflow[key]);
    const again = applyWorkflowPlan(
      { workflow: draft },
      {
        message: "Update",
        name: "Changed",
        category: "Changed",
        stages: [{ ref: "s0", items: ["i0_0"] }],
      },
    );
    assert.equal(again.draft.name, workflow.name);
    assert.equal(again.draft.category, workflow.category);
  }
  const { draft } = applyWorkflowPlan(
    { workflow: { name: "  ", category: "", stages: [] } },
    reply,
  );
  assert.equal(draft.name, reply.name);
  assert.equal(draft.category, reply.category);
});

test("all locales offer 25 distinct requests across five groups", () => {
  for (const { id } of UI_LOCALES) {
    const ui = JSON.parse(
      readFileSync(new URL("../messages/" + id + ".json", import.meta.url)),
    ).ui;
    const groups = workflowPromptGroups((s) => {
      assert.ok(ui[messageId(s)], id + " " + s);
      return ui[messageId(s)];
    });
    assert.equal(groups.length, 5);
    assert(groups.every((g) => g.prompts.length === 5));
    assert.equal(
      new Set(groups.flatMap((g) => g.prompts.map((p) => p.prompt))).size,
      25,
    );
  }
});
test("generated content stays inactive and controls cannot be injected", () => {
  const draft = draftOf(action, slot);
  assert.equal(draft.is_active, false);
  assert.equal(
    checkedDraft({ ...draft, is_active: true, ai_assistant_id: "injected" })
      .ai_assistant_id,
    undefined,
  );
  for (const changes of [
    { mcp_binding: {} },
    { type: "run" },
    { completion_trigger: "agent" },
    { slot_validation: "" },
    { slot_type: "sql" },
    { hints: [] },
    { slot_options: ["vpn", "VPN"] },
    { slot_name: "bad key" },
    { slot_name: "__proto__" },
  ])
    assert.throws(() => draftOf({ ...slot, ...changes }));
  assert.throws(() => draftOf(slot, slot));
  assert.throws(() => draftOf({ ...action, slot_name: "hidden" }));
  assert.throws(() =>
    applyWorkflowPlan({}, { ...plan(slot), is_active: true }),
  );
});
test("reference edits preserve other items, bindings and original records", () => {
  const w = structuredClone(original);
  const input = w.stages[0].items[1];
  input.mcp_binding = {
    server_id: "private",
    arguments: { authorization: "secret-value" },
  };
  const context = { workflow: w, prompt: "Improve validation" };
  assert.doesNotMatch(
    JSON.stringify(buildWorkflowRequest(context)),
    /secret-value|private|authorization/,
  );
  const { draft } = applyWorkflowPlan(context, {
    message: "OK",
    patch: [{ ref: "i0_1", slot_validation: "Choose the explicit answer." }],
  });
  const edited = checkedDraft(draft, w);
  assert.equal(edited.stages[0].items[1].id, input.id);
  assert.deepEqual(edited.stages[0].items[1].mcp_binding, input.mcp_binding);
  assert.equal(input.slot_validation, slot.slot_validation);
  for (const op of [
    { remove: ["i0_0"] },
    { patch: [{ ref: "i0_1", slot_name: "changed" }] },
    { patch: [{ ref: "i3_8", label: "unknown" }] },
    { addItems: [{ stage: "s4", item: action }] },
  ])
    assert.throws(() =>
      applyWorkflowPlan(context, { message: "Change", ...op }),
    );
  const fake = structuredClone(draft);
  fake.stages[0].items[0].id = randomUUID();
  assert.throws(() => checkedDraft(fake, w));
});
test("only persisted stages can stay empty or lose their last optional item", () => {
  const w = structuredClone(original);
  const empty = {
    id: randomUUID(),
    name: "Notes",
    is_required: false,
    items: [],
  };
  w.stages.unshift(empty);
  w.stages.push({
    ...empty,
    id: randomUUID(),
    items: [{ ...action, id: randomUUID(), is_required: false }],
  });
  const { draft } = applyWorkflowPlan(
    { workflow: w },
    { message: "OK", remove: ["i2_0"] },
  );
  assert.deepEqual(
    checkedDraft(draft, w).stages.map((s) => s.items.length),
    [0, 2, 0],
  );
  assert.throws(() => draftOf(), /at least one item/);
  delete draft.stages[0].id;
  assert.equal(workflowDraft.safeParse(draft).success, false);
});

test("insert stage, remove one optional duplicate and add a phone without replacing existing IDs", () => {
  const w = structuredClone(original);
  w.stages[0].items.push({ ...action, id: randomUUID(), is_required: false });
  const { draft } = applyWorkflowPlan(
    { workflow: w, prompt: "Update" },
    {
      message: "OK",
      remove: ["i0_2"],
      addStages: [
        {
          before: "s0",
          name: "Open",
          description: "Open the call",
          items: [action],
        },
      ],
      addItems: [
        {
          stage: "s0",
          item: {
            ...slot,
            slot_type: "phone",
            slot_options: null,
            slot_name: "phone",
            is_required: false,
          },
        },
      ],
    },
  );
  assert.equal(draft.stages[0].name, "Open");
  assert.equal(checkedDraft(draft, w).stages[1].items.length, 3);
  assert.equal(draft.stages[1].items[1].id, w.stages[0].items[1].id);
});
test("lookup must reference a separate slot, explicitly map input and output and cannot override trigger", () => {
  const input = {
    ...slot,
    lookup: { output: "status", purpose: "Read status" },
  };
  assert.throws(() => draftOf(input));
  const draft = draftOf(input, {
    ...slot,
    is_required: false,
    slot_name: "status",
  });
  const i = draft.stages[0].items[0];
  assert(needsMapping(i));
  assert.throws(() => checkedDraft(draft));
  i.mcp_binding = {
    server_id: randomUUID(),
    tool_name: "get_status",
    trigger: "on_fill",
    arguments: { id: "{{slots.issue}}" },
    outputs: { status: "data.status" },
  };
  assert(!needsMapping(i));
  assert.equal(
    checkedDraft(draft).stages[0].items[0].mcp_binding.trigger,
    "on_fill",
  );
  i.mcp_binding.trigger = "on_complete";
  assert.throws(() => checkedDraft(draft));
  i.mcp_binding.trigger = "on_fill";
  i.mcp_binding.outputs.status = "constructor.prototype";
  assert.throws(() => checkedDraft(draft));
  i.mcp_binding.outputs.status = "data.status";
  i.lookup.output = "missing";
  assert.throws(() => checkedDraft(draft));
});
test("model configuration is independent from live analysis, retries are bounded and invalid output is not applied", async () => {
  const calls = [];
  const fetchImpl = async (_, options) => {
    calls.push(JSON.parse(options.body));
    return Response.json({
      choices: [
        {
          message: {
            content: calls.length === 1 ? "bad" : JSON.stringify(plan(slot)),
          },
        },
      ],
    });
  };
  const settings = {
    ai_operations: {
      "workflow-builder": { model: "builder" },
      "workflow-analysis": { model: "runtime" },
    },
  };
  const generated = await generateWorkflow(
    { prompt: "support" },
    { settings, fetchImpl },
  );
  assert.equal(generated.model, "builder");
  assert.equal(generated.attempts, 2);
  assert.equal(calls[1].messages.length, 3);
  let attempts = 0;
  await assert.rejects(
    generateWorkflow(
      { prompt: "support" },
      {
        settings,
        preferredModel: "override",
        fetchImpl: async (_, options) => {
          assert.equal(JSON.parse(options.body).model, "override");
          attempts++;
          return Response.json({ choices: [] });
        },
      },
    ),
    /Invalid workflow proposal/,
  );
  assert.equal(attempts, 3);
});
test("offline requests and unrelated prompts never mutate the source", () => {
  assert.deepEqual(
    applyWorkflowPlan({ workflow: original }, { message: "Please clarify" }),
    { message: "Please clarify" },
  );
  assert.throws(() =>
    applyWorkflowPlan({ workflow: original, prompt: "add" }, plan(action)),
  );
  assert.throws(() =>
    applyWorkflowPlan(
      { workflow: original, templateId: "edit1" },
      { message: "OK", patch: [{ ref: "i0_0", description: "different" }] },
    ),
  );
});
test("a validation-only template cannot delete an optional question or change the stage length", () => {
  const w = structuredClone(original);
  w.stages[0].items[0].is_required = false;
  assert.throws(
    () =>
      applyWorkflowPlan(
        { workflow: w, templateId: "edit2" },
        {
          message: "Updated",
          patch: [
            { ref: "i0_1", slot_validation: "Only the two listed options." },
          ],
          remove: ["i0_0"],
        },
      ),
    /preserve all items/,
  );
});
test("generation checks AI, object and model permissions before calling Telnyx", async () => {
  let calls = 0;
  const route = await loadRoute("app/api/admin/workflows/copilot/route.js", {
    zod: { z },
    "@/lib/authz/guard": {
      withPermission: (permission, fn) => {
        assert.equal(permission, "workflows:ai");
        return fn;
      },
    },
    "@/lib/processes/http": { permittedObject: () => false },
    "@/lib/postgres.mjs": {
      getPostgresPool: () => {
        throw Error("No write");
      },
    },
    "@/lib/telnyx": { buildTelnyxV2Url: () => "/models" },
    "@/lib/quality/models.mjs": { isQualityInferenceModel: () => false },
    "@/lib/agent-assist/workflow-copilot.mjs": {
      generateWorkflow: async () => {
        calls++;
        return { result: { message: "OK" } };
      },
    },
    "@/lib/agent-assist/workflow-draft.mjs": { workflowDraft },
    "@/lib/agent-assist/save-workflow-draft.mjs": { saveWorkflowDraft },
    env: { TELNYX_API_KEY: "test" },
    fetch: async () => Response.json({ data: [] }),
  });
  const body = {
    action: "generate",
    prompt: "Create",
    workflow: { name: "", description: "", category: "", stages: [] },
  };
  const post = (args, can = () => true) =>
    route.POST(
      {
        text: async () => JSON.stringify({ ...body, ...args }),
        signal: new AbortController().signal,
      },
      {},
      { user: { id: "test" }, can },
    );
  assert.equal((await post({ workflowId: randomUUID() })).status, 403);
  assert.equal((await post({}, () => false)).status, 403);
  assert.equal(
    (await post({ model: "unlisted" }, (p) => p !== "ai_models:read")).status,
    403,
  );
  assert.equal((await post({ model: "unlisted" })).status, 400);
  assert.equal((await post({ prompt: "" })).status, 400);
  assert.equal(calls, 0);
  assert.equal((await post({})).status, 200);
  assert.equal(calls, 1);
});
test("a partial SQL write rolls back and releases its connection", async () => {
  const calls = [];
  const client = {
    query: async (sql) => {
      calls.push(sql.split(" ")[0]);
      if (sql.includes("aa_workflow_items")) throw Error("injected failure");
      return { rows: [{ id: randomUUID() }] };
    },
    release: () => calls.push("release"),
  };
  await assert.rejects(
    saveWorkflowDraft(
      { connect: async () => client },
      { draft: draftOf(slot), revision: null },
      { user: { id: randomUUID() } },
    ),
    /injected failure/,
  );
  assert.deepEqual(calls, [
    "BEGIN",
    "INSERT",
    "INSERT",
    "INSERT",
    "ROLLBACK",
    "release",
  ]);
  const copy = structuredClone(original);
  copy.stages[0].items[0].updated_at = new Date();
  assert.notEqual(revisionOf(copy), revisionOf(original));
});
