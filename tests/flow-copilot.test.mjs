import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { messageId, UI_LOCALES } from "../lib/i18n/locales.mjs";
import { flowPromptGroups } from "../components/flows/flow-copilot-prompts.mjs";
import { generateFlow, buildFlowRequest } from "../lib/flows/copilot.mjs";
import { applyFlowPlan, flowContext } from "../lib/flows/copilot-graph.mjs";
import { validateFlow } from "./helpers/flow-validator.mjs";
import { checkTemplateGoal } from "../lib/flows/template-goals.mjs";
import { loadRoute } from "./helpers/route-harness.mjs";
import { z } from "zod";

const blank = {
  kind: "call",
  flowId: "draft",
  origin: "https://example.test",
  nodes: [],
  edges: [],
  prompt: "Route to XYZ after Hello",
  queues: [{ name: "XYZ" }],
};
const call = {
  message: "Preview",
  nodes: [
    { id: "a", type: "incoming_call" },
    { id: "b", type: "answer" },
    { id: "c", type: "speak", config: { payload: "Hello" } },
    { id: "d", type: "enqueue", config: { queue_name: "XYZ" } },
  ],
  edges: [
    ["a", 0, "b"],
    ["b", 0, "c"],
    ["c", 1, "d"],
  ],
};
const plan = (types, configs = {}) => ({
  message: "Draft",
  nodes: types.map((type, i) => ({ id: "x" + i, type, config: configs[type] })),
  edges: types.slice(1).map((_, i) => ["x" + i, 0, "x" + (i + 1)]),
});
const settings = {
  ai_default_model: "platform",
  ai_operations: { "flow-builder": { model: "flow-model" } },
};
const complete = (value) =>
  Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });

test("all eight locales expose five groups of five editable requests per flow kind", () => {
  for (const { id } of UI_LOCALES) {
    const dict = JSON.parse(
      readFileSync(new URL("../messages/" + id + ".json", import.meta.url)),
    ).ui;
    for (const kind of ["call", "app", "process"]) {
      const groups = flowPromptGroups(kind, (s) => {
        assert.ok(dict[messageId(s)], id + " " + s);
        return dict[messageId(s)];
      });
      assert.equal(groups.length, 5);
      assert(groups.every((g) => g.prompts.length === 5));
      assert.equal(
        new Set(groups.flatMap((g) => g.prompts.map((p) => p.prompt))).size,
        25,
      );
    }
  }
});
test("answer, speech Ended and explicitly named queue produce a usable graph", () => {
  const graph = applyFlowPlan(blank, call);
  assert.equal(
    graph.nodes[0].data.config.webhook_url,
    "https://example.test/api/voice/webhook/incoming/draft",
  );
  assert.equal(graph.edges[2].sourceHandle, "output-1");
  assert.equal(graph.edges[2].targetHandle, "input-execute");
  assert.equal(graph.nodes[3].data.config.queue_name, "XYZ");
  assert(validateFlow({ ...graph, flowKind: "call" }, blank.queues).valid);
  assert.throws(
    () =>
      applyFlowPlan(blank, {
        ...call,
        edges: [...call.edges.slice(0, 2), ["c", 0, "d"]],
      }),
    /Ended/,
  );
});
test("unknown, omitted, ambiguous and fabricated queue names block save until fixed", () => {
  for (const extra of [
    { queues: [] },
    { prompt: "Pick a queue" },
    { queues: [{ name: "XYZ" }, { display_name: "XYZ", name: "Other" }] },
  ]) {
    const graph = applyFlowPlan({ ...blank, ...extra }, call),
      n = graph.nodes.at(-1);
    assert.equal(n.data.config.queue_name, "");
    const before = validateFlow(graph, blank.queues);
    assert(!before.valid);
    assert.equal(before.issues[0].nodeId, n.id);
    assert.equal(before.issues[0].field, "queue_name");
    n.data.config.queue_name = "not real";
    assert(!validateFlow(graph, blank.queues).valid);
    n.data.config.queue_name = "XYZ";
    assert(validateFlow(graph, blank.queues).valid);
    const skills = [{ name: "XYZ", routing_strategy: "Skill-based" }];
    assert(
      validateFlow(graph, skills).issues.some(
        (i) => i.field === "routing_skills",
      ),
    );
    n.data.config.routing_skills = [{ name: "EN", proficiency: 4 }];
    assert(validateFlow(graph, skills).valid);
  }
});
test("existing manual process drafts remain editable, new tasks require real form, queue and field mapping", () => {
  const ctx = { ...blank, kind: "process" };
  const graph = applyFlowPlan(
    ctx,
    plan(["process_start", "process_form", "process_end"], {
      process_start: { sla: { hours: 48 } },
      process_form: { formId: "invented", queueId: "invented" },
    }),
  );
  const flow = { ...graph, flowKind: "process" };
  assert.deepEqual(
    validateFlow(flow)
      .issues.map((i) => i.field)
      .sort(),
    ["fields", "formId", "queueId"],
  );
  const task = flow.nodes[1].data;
  delete task.copilot;
  assert(validateFlow(flow).valid);
  task.copilot = true;
  Object.assign(task.config, {
    formId: "form",
    queueId: "queue",
    fields: { accepted: { mode: "edit", path: "accepted" } },
  });
  assert(validateFlow(flow).valid);
  assert.throws(
    () => applyFlowPlan(ctx, plan(["process_start", "process_form"])),
    /Connect/,
  );
});
test("App Flow needs valid feedback and binds both result paths", () => {
  const ctx = { ...blank, kind: "app" };
  const app = plan(["form_submit", "data_action", "form_submit_status"], {
    data_action: {
      action: "create",
      dataSource: "contacts",
      fields: {
        first_name: "{{form_payload.first_name}}",
        email_address_1: "{{form_payload.email}}",
      },
    },
  });
  assert.throws(
    () =>
      checkTemplateGoal(
        { ...ctx, templateId: "form0" },
        applyFlowPlan(ctx, app),
      ),
    /statuses/,
  );
  app.nodes.push({
    id: "error",
    type: "form_submit_status",
    config: { status: "error" },
  });
  app.edges.push(["x1", 1, "error"]);
  const graph = applyFlowPlan(ctx, app);
  checkTemplateGoal({ ...ctx, templateId: "form0" }, graph);
  assert(validateFlow({ ...graph, flowKind: "app" }).valid);
  assert.throws(
    () =>
      applyFlowPlan(
        ctx,
        plan(["form_submit", "mcp_tool", "form_submit_status"]),
      ),
    /incompatible/,
  );
  assert.throws(() => applyFlowPlan(ctx, call), /Unsupported/);
  assert.deepEqual(
    applyFlowPlan(ctx, { message: "New draft?", kind: "call", ...call }),
    { message: "Preview", suggestedKind: "call" },
  );
});
test("partial edits preserve unrelated settings, IDs, layout and mappings without mutating input", () => {
  const graph = applyFlowPlan(blank, call);
  graph.nodes[1].data.config.custom = "untouched";
  graph.edges[0].data.variableMappings = [
    { variableName: "foo", sourcePath: "payload.foo" },
  ];
  const snapshot = structuredClone(graph);
  const next = applyFlowPlan(
    { ...blank, ...graph },
    {
      message: "edit",
      nodes: [{ id: "n3", type: "speak", config: { payload: "Welcome" } }],
    },
  );
  assert.deepEqual(graph, snapshot);
  assert.equal(next.nodes[2].data.config.payload, "Welcome");
  assert.equal(next.nodes[2].id, graph.nodes[2].id);
  assert.deepEqual(next.nodes[1], graph.nodes[1]);
  assert.deepEqual(next.edges, graph.edges);
  assert.throws(
    () =>
      applyFlowPlan(
        { ...blank, ...graph },
        { message: "drop", disconnect: [["n1", 0, "n2"]] },
      ),
    /Connect/,
  );
  assert.throws(
    () =>
      applyFlowPlan(blank, { ...call, edges: [...call.edges, ["a", 0, "c"]] }),
    /already/,
  );
});
test("model payload excludes stored secrets and proposals cannot set credentials or run code", () => {
  const graph = applyFlowPlan(blank, call);
  Object.assign(graph.nodes[0].data.config, {
    auth_token: "secret",
    headers: { Authorization: "secret" },
    url: "https://secret",
  });
  assert(
    !JSON.stringify(buildFlowRequest({ ...blank, ...graph })).includes(
      "secret",
    ),
  );
  assert.equal(
    flowContext({ ...graph, selectedId: graph.nodes[2].id }).selected,
    "n3",
  );
  const ctx = { ...blank, kind: "app" };
  const out = applyFlowPlan(
    ctx,
    plan(["http_request", "http_request_action", "flow_end"], {
      http_request_action: {
        url: "https://unrequested.invalid",
        headers: { Authorization: "token" },
      },
    }),
  );
  assert(!out.nodes[1].data.config.url);
  assert(!out.nodes[1].data.config.headers?.Authorization);
  assert(validateFlow(out).issues.some((i) => i.field === "url"));
  assert.throws(
    () =>
      applyFlowPlan(
        ctx,
        plan(["http_request", "set_variable", "flow_end"], {
          set_variable: { expression: "globalThis.run()" },
        }),
      ),
    /literal/,
  );
});
test("malformed output and a wrong graph are repaired with the selected model", async () => {
  const requests = [];
  const res = await generateFlow(
    { ...blank, templateId: "phone0" },
    {
      apiKey: "test",
      settings,
      preferredModel: "chosen",
      fetchImpl: async (_, options) => {
        requests.push(JSON.parse(options.body));
        return requests.length === 1
          ? complete({ message: "nothing" })
          : requests.length === 2
            ? complete({ ...call, edges: [] })
            : complete(call);
      },
    },
  );
  assert.equal(res.attempts, 3);
  assert(requests.every((r) => r.model === "chosen"));
  assert(res.result.nodes.length === 4);
  assert.throws(
    () => checkTemplateGoal({ ...blank, templateId: "check0" }, res.result),
    /Review only/,
  );
});
test("the API rejects unauthorized, cross-kind, malformed and unlisted-model requests before generation", async () => {
  const user = { email: "test@example.invalid" };
  let used = false,
    access = false;
  const route = await loadRoute("app/api/voice/flows/[id]/ai/route.js", {
    zod: { z },
    "next/server": { NextResponse: Response },
    "next-auth": { getServerSession: async () => ({ user }) },
    "@/lib/authz/guard": { withPermission: (_, fn) => fn },
    "@/lib/processes/http": {
      permittedDefinition: () => false,
      permittedObject: () => access,
    },
    "@/lib/pgdb-voice-flows": {
      VoiceFlowDb: {
        getFlowById: async () => ({ metadata: { flowKind: "call" } }),
      },
    },
    "@/lib/telnyx": { buildTelnyxV2Url: () => "/models" },
    "@/lib/flows/copilot.mjs": {
      generateFlow: async () => {
        used = true;
      },
    },
    "@/lib/quality/models.mjs": { isQualityInferenceModel: () => false },
    env: { TELNYX_API_KEY: "test" },
    fetch: async () => Response.json({ data: [] }),
  });
  const post = async (body) =>
    route.POST(
      { json: async () => body, signal: new AbortController().signal },
      { params: { id: "test" } },
      { can: () => true },
    );
  assert.equal((await post(blank)).status, 403);
  access = true;
  assert.equal((await post({ ...blank, prompt: "" })).status, 400);
  assert.equal((await post({ ...blank, kind: "app" })).status, 409);
  assert.equal((await post({ ...blank, model: "invalid" })).status, 400);
  assert(!used);
});

test("free-form call intent cannot silently lose a queue or turn into an App Flow", () => {
  const context = {
    ...blank,
    prompt: "Odbierz połączenie przychodzące i przekaż do kolejki.",
  };
  const incomplete = applyFlowPlan(context, {
    ...call,
    nodes: call.nodes.slice(0, 3),
    edges: call.edges.slice(0, 2),
  });
  assert.throws(() => checkTemplateGoal(context, incomplete), /enqueue/);
  assert.doesNotThrow(() =>
    checkTemplateGoal(
      { ...context, prompt: "Nie przekazuj do kolejki." },
      incomplete,
    ),
  );
  assert.equal(
    applyFlowPlan(
      { ...context, kind: "app" },
      { kind: "app", message: "Use a Call Flow." },
    ).suggestedKind,
    "call",
  );
});
test("HTTP switches accept JSON-encoded case arrays and reject unusable cases", () => {
  const ctx = { ...blank, kind: "app" };
  const route = (cases) =>
    applyFlowPlan(ctx, {
      message: "Events",
      nodes: [
        { id: "a", type: "http_request" },
        {
          id: "b",
          type: "switch",
          config: { variable: "{{request_payload.event}}", cases },
        },
        ...["c", "d", "e"].map((id) => ({ id, type: "flow_end" })),
      ],
      edges: [
        ["a", 0, "b"],
        ["b", 0, "c"],
        ["b", 1, "d"],
        ["b", 2, "e"],
      ],
    });
  const result = route(
    JSON.stringify([{ value: "created" }, { value: "updated" }]),
  );
  assert.equal(result.nodes[1].data.dynamicOutputs, 3);
  assert(validateFlow({ ...result, flowKind: "app" }).valid);
  assert.throws(() => route("[]"), /cases/);
  assert.throws(() => route(["created", "created"]), /distinct/);
});
test("an answer alone cannot satisfy a targeted insertion into an existing diagram", () => {
  const graph = applyFlowPlan(blank, call);
  const context = {
    ...blank,
    ...graph,
    selectedId: graph.nodes[2].id,
    templateId: "pencil2",
  };
  assert.throws(
    () => checkTemplateGoal(context, { message: "Pick audio" }),
    /play_audio/,
  );
  assert.throws(
    () => checkTemplateGoal({ ...context, templateId: "check0" }, graph),
    /Review only/,
  );
});

test("routing admins can list, resolve and save scoped queues without agent:self", async () => {
  const scope = { restricted: true, queueIds: ["qa"] };
  const pool = {};
  const authz = { can: (key) => key === "queues:read", scope };
  const readTransferQueues = async (db, params, resolved) => {
    assert.equal(db, pool);
    assert.equal(resolved, scope);
    assert.equal(params.size, 0);
    return { queues: blank.queues };
  };
  const { GET } = await loadRoute(
    "app/api/admin/queues/flow-options/route.js",
    {
      "next/server": { NextResponse: Response },
      "@/lib/authz/guard": {
        withPermission: (key, handler) => {
          assert.equal(key, "queues:read");
          return handler;
        },
      },
      "@/lib/postgres.mjs": { getPostgresPool: () => pool },
      "@/lib/acd/transfer-directory.mjs": { readTransferQueues },
    },
  );
  const visible = (await (await GET(null, null, authz)).json()).queues;
  const { flowQueues, queuesForSave } = await loadRoute(
    "lib/flows/queues.mjs",
    {
      "../postgres.mjs": { getPostgresPool: () => pool },
      "../authz/scope.mjs": {
        resolveScopeForKeys: async (db, user, access, keys) => {
          assert.deepEqual(keys, ["queues:read"]);
          return scope;
        },
      },
      "../acd/transfer-directory.mjs": { readTransferQueues },
    },
  );
  const queues = await flowQueues(authz);
  assert.deepEqual(visible, queues);
  const graph = applyFlowPlan({ ...blank, queues }, call);
  assert(validateFlow(graph, await queuesForSave(graph.nodes, authz)).valid);
  assert.deepEqual(await flowQueues({ can: () => false }), []);
  await flowQueues({ ...authz, can: () => true });
});
test("contact writes use schema fields, preserve email input and reject bogus destinations", async () => {
  const ctx = { ...blank, kind: "app", templateId: "form0" };
  const make = (fields) =>
    applyFlowPlan(
      ctx,
      plan(["form_submit", "data_action", "form_submit_status"], {
        data_action: { dataSource: "contacts", action: "create", fields },
      }),
    );
  const graph = make({
    first_name: "{{form_payload.first_name}}",
    email: "{{form_payload.email}}",
  });
  const fields = graph.nodes[1].data.config.fields;
  assert.equal(fields.email_address_1, "{{form_payload.email}}");
  assert(!Object.hasOwn(fields, "email"));
  const source = {
    "{{form_payload.first_name}}": "Alex",
    "{{form_payload.email}}": "alex@example.invalid",
  };
  const payload = Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, source[value]]),
  );
  let inserted;
  const { POST } = await loadRoute("app/api/contacts/route.js", {
    "next/server": { NextResponse: Response },
    "@/lib/authz/guard": { withPermission: (_, fn) => fn },
    "@/lib/custom-data-utils": { normalizeCustomDataValue: () => ({}) },
    crypto: { randomUUID: () => "fixture" },
    "@/lib/postgres.mjs": {
      getPostgresPool: () => ({
        query: async (sql, values) => {
          const columns = sql
            .split("contacts (")[1]
            .split(")")[0]
            .split(",")
            .map((s) => s.trim());
          inserted = Object.fromEntries(
            columns.map((column, index) => [column, values[index]]),
          );
          return { rows: [inserted] };
        },
      }),
    },
  });
  const response = await POST({ json: async () => payload }, null, {
    user: { id: "test" },
  });
  assert.equal(response.status, 201);
  assert.equal(inserted.email_address_1, "alex@example.invalid");
  assert.equal(inserted.first_name, "Alex");
  assert.throws(
    () => make({ typo: "{{form_payload.email}}" }),
    /writable fields/,
  );
  delete fields.email_address_1;
  assert.throws(() => checkTemplateGoal(ctx, graph), /email_address_1/);
  fields.email = "{{form_payload.email}}";
  assert(
    validateFlow({ ...graph, flowKind: "app" }).issues.some(
      (i) => i.field === "fields.email",
    ),
  );
});

test("search and external API templates keep required filters and body fields through save validation", () => {
  for (const [templateId, entry, type, group, key, ref] of [
    [
      "database0",
      "form_submit",
      "data_action",
      "queryParams",
      "email",
      "{{form_payload.email}}",
    ],
    [
      "database3",
      "http_request",
      "data_action",
      "queryParams",
      "q",
      "{{request_payload.subject}}",
    ],
    [
      "form3",
      "form_submit",
      "http_request_action",
      "bodyParams",
      "description",
      "{{form_payload.description}}",
    ],
    [
      "http2",
      "http_request",
      "http_request_action",
      "queryParams",
      "case_id",
      "{{request_payload.case_id}}",
    ],
  ]) {
    const ctx = { ...blank, kind: "app", templateId };
    const end = entry === "form_submit" ? "form_submit_status" : "flow_end";
    const edit = plan([entry, type, end], { [end]: { status: "success" } });
    edit.nodes.push({ id: "error", type: end, config: { status: "error" } });
    edit.edges.push(["x1", 1, "error"]);
    const graph = applyFlowPlan(ctx, edit);
    checkTemplateGoal(ctx, graph);
    const cfg = graph.nodes[1].data.config;
    assert.equal(cfg[group][key], ref);
    if (templateId === "form3") {
      assert.equal(cfg.bodyType, "params");
      assert.equal(cfg.method, "POST");
      assert.equal(cfg.bodyParams.subject, "{{form_payload.subject}}");
    }
    if (type === "http_request_action") cfg.url = "https://example.invalid/";
    delete cfg[group][key];
    assert.throws(() => checkTemplateGoal(ctx, graph), /input mappings/);
    assert(
      validateFlow({ ...graph, flowKind: "app" }).issues.some(
        (i) => i.field === group + "." + key,
      ),
    );
  }
});
test("custom request parameters support explicit payload paths and exclude arbitrary credentials", () => {
  const ctx = { ...blank, kind: "app" };
  const request = (queryParams) =>
    applyFlowPlan(
      ctx,
      plan(["http_request", "http_request_action", "flow_end"], {
        http_request_action: {
          method: "GET",
          pathParams: { id: "{{request_payload.id}}" },
          queryParams,
        },
      }),
    );
  const config = request({ term: "{{request_payload.filter.term}}" }).nodes[1]
    .data.config;
  assert.deepEqual(config.pathParams, { id: "{{request_payload.id}}" });
  assert.equal(config.queryParams.term, "{{request_payload.filter.term}}");
  for (const map of [
    { term: "{{secrets.key}}" },
    { term: "literal" },
    { term: "{{request_payload.cookie}}" },
    { constructor: "{{request_payload.id}}" },
  ])
    assert.throws(() => request(map), /named inputs/);
});

test("custom generated list filters are required at save and execution, with pagination excluded", () => {
  const node = {
    id: "search",
    data: {
      nodeType: "data_action",
      copilot: true,
      config: {
        action: "list",
        dataSource: "contacts",
        queryParams: { page: "1" },
      },
    },
  };
  const issues = () =>
    validateFlow({ nodes: [node], edges: [], flowKind: "app" }).issues;
  assert(issues().some((i) => i.field === "queryParams"));
  node.data.config.queryParams.email = "{{form_payload.email}}";
  assert(!issues().some((i) => i.field.startsWith("queryParams")));
  delete node.data.copilot;
  node.data.config.queryParams = {};
  assert(!issues().some((i) => i.field.startsWith("queryParams")));
});

test("valid generated mappings pass execution checks while unresolved values cannot be written", async () => {
  const { missingInputs } = await import("../lib/flows/app-inputs.mjs");
  const { replaceTemplateVariables } = await import("../lib/variable-utils.js");
  const config = {
    dataSource: "contacts",
    action: "create",
    fields: {
      first_name: "{{form_payload.first_name}}",
      email_address_1: "{{form_payload.email}}",
    },
  };
  const context = { ...blank, kind: "app", templateId: "form0" };
  const graph = applyFlowPlan(
    context,
    plan(["form_submit", "data_action", "form_submit_status"], {
      data_action: config,
    }),
  );
  const data = graph.nodes[1].data;
  assert.equal(data.inputTemplate, "form0");
  const resolve = (form_payload) => ({
    ...data,
    config: {
      ...data.config,
      fields: Object.fromEntries(
        Object.entries(data.config.fields).map(([key, ref]) => [
          key,
          replaceTemplateVariables(ref, { form_payload }),
        ]),
      ),
    },
  });
  assert.deepEqual(
    missingInputs(
      resolve({ first_name: "Alex", email: "alex@example.invalid" }),
      true,
    ),
    [],
  );
  assert.deepEqual(missingInputs(resolve({ first_name: "Alex" }), true), [
    "fields.email_address_1",
  ]);
  assert.deepEqual(
    missingInputs(
      {
        nodeType: "data_action",
        copilot: true,
        config: {
          action: "update",
          recordId: "42",
          fields: { count: 0, enabled: false },
        },
      },
      true,
    ),
    [],
  );
});

test("queue resolution requires a complete unambiguous directory name, including longer aliases", () => {
  const queues = [
    { name: "Sales" },
    { name: "Sales PL", display_name: "Sprzedaż PL" },
    { name: "Sprzedaż" },
  ];
  const route = (prompt, name) => {
    const plan = structuredClone(call);
    plan.nodes.at(-1).config.queue_name = name;
    return applyFlowPlan({ ...blank, queues, prompt }, plan).nodes.at(-1).data
      .config.queue_name;
  };
  assert.equal(route("Route to Sales PL.", "Sales"), "");
  assert.equal(route("Route to Presales or Sales-Europe.", "Sales"), "");
  assert.equal(route("Przekaż do Sprzedaż PL.", "Sprzedaż"), "");
  assert.equal(route("Przekaż do Sprzedaż PL.", "Sprzedaż PL"), "Sales PL");
  assert.equal(route("Use Sales PL or Sales.", "Sales"), "Sales");
  assert.equal(route("Use Sales PL or Sales.", "Sales PL"), "Sales PL");
});
test("data field references must match the App Flow entry payload at generation and save", () => {
  for (const [entry, right, wrong] of [
    ["form_submit", "form_payload", "request_payload"],
    ["http_request", "request_payload", "form_payload"],
  ]) {
    const ctx = { ...blank, kind: "app" };
    const make = (root) =>
      applyFlowPlan(
        ctx,
        plan(
          [
            entry,
            "data_action",
            entry === "form_submit" ? "form_submit_status" : "flow_end",
          ],
          {
            data_action: {
              dataSource: "contacts",
              action: "create",
              fields: {
                first_name: "{{" + root + ".first_name}}",
                email_address_1: "{{" + root + ".email}}",
              },
            },
          },
        ),
      );
    assert.throws(() => make(wrong), /named inputs/);
    const graph = make(right);
    graph.nodes[1].data.config.fields.email_address_1 =
      "{{" + wrong + ".email}}";
    assert(
      validateFlow({ ...graph, flowKind: "app" }).issues.some(
        (i) => i.field === "fields.email_address_1",
      ),
    );
  }
});
