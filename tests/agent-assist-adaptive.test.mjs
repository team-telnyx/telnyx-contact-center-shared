import { test } from "node:test";
import assert from "node:assert/strict";
import {
  planAdaptiveTurn,
  conversationFocus,
  typedAnswer,
  validateAdaptiveUpdates,
  writableConversationItems,
  adaptivePrompt,
} from "../lib/agent-assist/adaptive-assist.mjs";
import { resolveSuggestedResponseTarget } from "../lib/agent-assist/suggestion-target-resolver.mjs";
import { validateTurnAnalysis, DEFAULT_TURN_ANALYSIS } from "../lib/agent-assist/turn-analysis-config.mjs";
import {
  buildWorkflowExportBundle,
  normalizeImportedWorkflowBundle,
} from "../lib/agent-assist/workflow-bundles.mjs";
import { resolveFastSuggestionTemplate } from "../lib/agent-assist/suggestion-templates.mjs";
import {
  planTestWorkflowAnalysis,
  applyTestWorkflowAnalysis,
} from "../lib/agent-assist/test-workflow-analysis.mjs";

const slot = (id, label, slot_type = "number", stage_id = "b") => ({
  id,
  item_id: id,
  slot_name: "key_" + id,
  label,
  slot_type,
  type: "slot",
  current_status: "pending",
  stage_id,
  completion_trigger: "customer",
  is_required: true,
});
const A = slot("1", "Account code", "text", "a"),
  B = slot("2", "Unit count"),
  C = slot("3", "Delivery date", "date");
const items = [A, B, C],
  stages = [
    { id: "a", name: "Profile", items: [A], order_index: 0 },
    { id: "b", name: "Order", items: [B, C], order_index: 1 },
  ];
const ask = (text) => ({ speaker: "outbound", text }),
  reply = (text) => ({ speaker: "inbound", text });
const args = {
  items,
  candidates: items,
  speaker: "customer",
  transcript: "0",
  recentContext: [ask("What is the unit count?")],
};
const target = (transcriptions, slotsFilled = {}, extra = {}) =>
  resolveSuggestedResponseTarget({ adaptive: true, stages, transcriptions, slotsFilled, ...extra })?.item.id;
test("policy is explicit and survives an inactive import, no assistant settings copied", () => {
  assert.equal(validateTurnAnalysis(DEFAULT_TURN_ANALYSIS).adaptive_assist, undefined);
  assert.throws(() => validateTurnAnalysis({ ...DEFAULT_TURN_ANALYSIS, adaptive_assist: "yes" }));
  const bundle = buildWorkflowExportBundle({
    name: "Demo",
    turn_analysis: { adaptive_assist: true, intents: ["X"] },
    stages,
  });
  const result = normalizeImportedWorkflowBundle(bundle);
  assert.equal(result.adaptive_assist, true);
  assert.equal(result.is_active, false);
  assert.ok(!bundle.turn_analysis);
});
test("follow a grounded group, then return to the earlier required gap", () => {
  const turns = [ask("What is the unit count?"), reply("0")];
  assert.equal(target(turns, { key_2: 0 }), C.id);
  assert.equal(target(turns, { key_2: 0, key_3: "2030-01-01" }), A.id);
  assert.equal(target(turns, { key_2: 0 }, { adaptive: false }), A.id);
  assert.equal(target([reply("Unit count is 5")], { key_2: 5 }), C.id);
  assert.equal(target([reply("5")], { key_2: 5 }), A.id);
  assert.equal(target([ask("What is the account code?"), reply("Unit count is 5")], { key_2: 5 }), A.id);
});
test("a mandatory instruction and pending correction take precedence over a topic", () => {
  const gate = { id: "g", type: "action", label: "Check permission", is_required: true, order_index: 0 };
  assert.equal(target(args.recentContext, {}, { stages: [{ ...stages[0], items: [gate, A] }, stages[1]] }), "g");
  assert.equal(
    target(
      args.recentContext,
      { key_1: "abc" },
      { itemStatuses: { 1: { status: "suggested", is_correction: true, extracted_value: "xyz" } } },
    ),
    "1",
  );
});
test("abstain on multi-question, negative, incomplete and stale or misattributed replies", () => {
  for (const text of [
    "No unit count, correct?",
    "Unit count? Account code?",
    "Unit count or delivery date?",
    "Is the unit count not known?",
  ]) {
    assert.equal(planAdaptiveTurn({ ...args, recentContext: [ask(text)] }).local, null);
  }
  for (const patch of [
    { recentContext: [ask("Unit count?"), reply("Hold on")] },
    { speaker: "agent" },
    { correction: true },
    { slotsFilled: { key_2: 0 } },
    { recentContext: [{ ...ask("Unit count?"), isFinal: false }] },
    { items: [...items, slot("4", "Unit count")] },
    { items: [{ ...B, mcp_binding: { trigger: "on_fill" } }] },
    { items: [{ ...B, slot_validation: "range" }] },
  ]) {
    assert.equal(planAdaptiveTurn({ ...args, ...patch }).local, null);
  }
});
test("1,200 direct-answer fixtures use opaque identities, mixed languages and changed order", () => {
  const languages = [
    ["Quantity", "What is the quantity?"],
    ["Liczba sztuk", "Jaka jest liczba sztuk?"],
    ["العدد", "ما العدد؟"],
  ];
  for (let n = 0; n < 1200; n++) {
    const [label, q] = languages[n % 3];
    const ref = slot("v" + ((n * 7919) % 104729), label);
    const list = [...Array.from({ length: n % 2 ? 48 : 1 }, (_, k) => slot("d" + k, "Auxiliary " + k)), ref];
    if (n % 5 === 0) list.reverse();
    const p = planAdaptiveTurn({
      ...args,
      items: list,
      candidates: list,
      recentContext: [ask(q)],
      transcript: String(n),
    });
    assert.equal(p.local.item_id, ref.id);
    assert.equal(p.local.extracted_value, n);
  }
});
test("strict typed input, precise canonical choices, no implicit unit conversions", () => {
  for (const t of ["01", "1,200", "1.234", "10 kg", "10 or 20", "-5", "45?", "1e2", "1/2", "12345678901"])
    assert.equal(typedAnswer(B, t), null);
  assert.equal(typedAnswer(C, "2028-02-29"), "2028-02-29");
  assert.equal(typedAnswer(C, "2027-02-29"), null);
  for (const t of ["No", "Nie.", "لا"]) assert.equal(typedAnswer({ slot_type: "boolean" }, t), false);
  assert.equal(typedAnswer({ slot_type: "select", slot_options: ["Basic", "Plus"] }, "plus"), "Plus");
  assert.equal(typedAnswer({ slot_type: "select", slot_options: ["A", "a"] }, "a"), null);
  assert.equal(typedAnswer({ slot_type: "email" }, "person@example.org"), "person@example.org");
});
test("the validator rejects fabricated references, wrong slots, duplicates, invalid scores and wrong speakers", () => {
  const plan = planAdaptiveTurn(args);
  const validate = (rows, text = "0", speaker = "customer") =>
    validateAdaptiveUpdates({ updates: rows }, items, plan, text, speaker, 0.95).completed_items;
  assert.equal(validate([[1, 0, 1, "0"]])[0].extracted_value, 0);
  for (const rows of [
    [[99, 0, 1, "0"]],
    [[0, "0", 1, "0"]],
    [[1, 0, 1, "1"]],
    [[1, 0, 1.2, "0"]],
    [
      [1, 0, 1, "0"],
      [1, 1, 1, "0"],
    ],
  ])
    assert.deepEqual(validate(rows), []);
  assert.deepEqual(validate([[1, 0, 1, "0"]], "0", "agent"), []);
  assert.equal(validate([[1, 18, 1, "The unit count is 18."]], "The unit count is 18.")[0].confidence, 1);
  for (const s of ["Not 18.", "18.5", "18,000", "18 or 19", "18%", "018", "around 18", "minus 18"]) {
    assert.ok(!validate([[1, 18, 1, s]], s).some((x) => x.confidence >= 0.95), s);
  }
  assert.ok(!adaptivePrompt(items, plan, { slotsFilled: {} }).includes("key_2"));
});
test("MCP ownership is based on metadata without tool names or account identifiers", () => {
  const control = { ...A, mcp_binding: { trigger: "manual_submit", outputs: { key_3: "out" } } };
  assert.deepEqual(writableConversationItems([control, B, C]), [B]);
  assert.equal(target([], {}, { stages: [{ id: "x", items: [control, B, C] }] }), B.id);
});
test("a direct typed answer also passes the test adapter, with false and zero intact", () => {
  const plan = planTestWorkflowAnalysis({ adaptive: true, items });
  const { local } = planAdaptiveTurn(args);
  const { slotsFilled } = applyTestWorkflowAnalysis({
    plan,
    analysisResult: { completed_items: [local] },
    speaker: "customer",
    confidenceThreshold: 0.95,
    transcript: "0",
  });
  assert.deepEqual(slotsFilled, { key_2: 0 });
  const bool = { ...B, slot_type: "boolean" };
  const boolPlan = planTestWorkflowAnalysis({ adaptive: true, items: [bool] });
  const no = planAdaptiveTurn({ ...args, items: [bool], candidates: [bool], transcript: "No." }).local;
  const second = applyTestWorkflowAnalysis({
    plan: boolPlan,
    analysisResult: { completed_items: [no] },
    speaker: "customer",
    confidenceThreshold: 0.95,
    transcript: "No.",
  });
  assert.deepEqual(second.slotsFilled, { key_2: false });
  assert.equal(conversationFocus(items, [ask("What is the delivery date?")]).field.id, C.id);
});
test("template substitution treats both opaque keys and replacement values literally", () => {
  assert.equal(
    resolveFastSuggestionTemplate({ suggestionTemplate: "Code {{x[1]}}", prefilledSlots: { "x[1]": "$&" } }),
    "Code $&",
  );
});

test("separate numeric statements stay with their labels, including a misleading focus and swapped candidate IDs", () => {
  const other = slot("4", "Extra seats");
  const fields = [B, other];
  const transcript = "Unit count is 12. Extra seats is 7.";
  const plan = planAdaptiveTurn({ ...args, items: fields, candidates: fields, transcript });
  const check = (updates) =>
    validateAdaptiveUpdates({ updates }, fields, plan, transcript, "customer", 0.95).completed_items.filter(
      (x) => x.confidence >= 0.95,
    );
  assert.equal(
    check([
      [0, 12, 1, "Unit count is 12."],
      [1, 7, 1, "Extra seats is 7."],
    ]).length,
    2,
  );
  assert.equal(
    check([
      [0, 7, 1, "Extra seats is 7."],
      [1, 12, 1, "Unit count is 12."],
    ]).length,
    0,
  );
});

test("broad group questions are navigation-only; manual, contradictory and partial answers remain protected", () => {
  const first = slot("4", "Recipient preferred name", "text"),
    last = slot("5", "Recipient family name", "text");
  const list = [A, first, last];
  const focus = conversationFocus(list, [ask("What is the recipient name?")]);
  assert.equal(focus.stage, "b");
  assert.equal(focus.direct, false);
  const plan = planAdaptiveTurn({
    ...args,
    items: list,
    candidates: list,
    recentContext: [ask("What is the recipient preferred name?")],
  });
  for (const [line, value] of [
    ["Her friend.", "friend"],
    ["Recipient preferred name is Alex, but please wait.", "Alex"],
  ]) {
    const { completed_items } = validateAdaptiveUpdates(
      { updates: [[1, value, 1, line]] },
      list,
      plan,
      line,
      "customer",
      0.95,
    );
    assert.ok(completed_items.every((x) => x.confidence < 0.95));
  }
  const typed = planAdaptiveTurn({ ...args, items: [{ ...B, is_manual_edit: true }] });
  assert.equal(typed.local, null);
  const protectedFields = planTestWorkflowAnalysis({
    items,
    adaptive: true,
    itemStatuses: { 2: { status: "completed", is_manual_edit: true } },
    transcript: "Actually, that is wrong.",
  });
  assert.ok(!protectedFields.analyzerItems.some((i) => i.item_id === B.id));
});
