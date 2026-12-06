import { test } from "node:test";
import assert from "node:assert/strict";
import {
  identifierRules,
  withIdentifierMask,
  validMask,
  matchesIdentifier,
  literalIdentifier,
} from "../lib/agent-assist/identifier-format.mjs";
import { contextForFinal } from "../lib/agent-assist/turn-context.mjs";
import { planAdaptiveTurn, validateAdaptiveUpdates } from "../lib/agent-assist/adaptive-assist.mjs";
import {
  intentSignal,
  linkedIntentId,
  signalsGoalChange,
  eligibleIntentProposal,
  suggestLinkedIntent,
} from "../lib/agent-assist/linked-intent.mjs";

const slot = (id, label, slot_type, extra = {}) => ({
  id,
  item_id: id,
  stage_id: "stage",
  type: "slot",
  slot_name: id,
  label,
  slot_type,
  completion_trigger: "customer",
  current_status: "pending",
  ...extra,
});
const tag = slot("tag", "Badge reference", "text", { slot_validation: "@identifier AA-####" });
const count = slot("qty", "Unit count", "number");
const signed = slot("signed", "Signature needed", "boolean");
const goal = slot("goal", "Service", "select", { slot_options: ["Start subscription", "Cancel subscription"] });
const question = (field) => ({
  id: "ask-" + field.id,
  speaker: "agent",
  text: "What is the " + field.label + "?",
});
function plan(fields, transcript, opts = {}) {
  return planAdaptiveTurn({
    items: fields,
    candidates: fields,
    speaker: "inbound",
    transcript,
    recentContext: fields.map(question),
    ...opts,
  });
}
test("opaque references preserve literal case, separators, alternative masks and leading zeroes", () => {
  const mask = "AA-####|aa/###|XX #";
  assert.deepEqual(identifierRules(withIdentifierMask(mask, "Keep original.")), {
    mask,
    instructions: "Keep original.",
  });
  assert.equal(identifierRules(withIdentifierMask("XX ")).mask, "XX ");
  for (const s of ["HK-0024", "hf/021", "A1 7"]) assert(matchesIdentifier(mask, s));
  for (const s of ["hk-0024", "HK0024", "HK 0024", "HK-24", "HK-0024 instead"])
    assert(!matchesIdentifier(mask, s));
  for (const m of ["", "(.*)", "##|", "#".repeat(97), "#|".repeat(8) + "#", "-##", "_##", ".."])
    assert(!validMask(m));
  assert.equal(plan([tag], "My badge reference is HK-0024.").local.extracted_value, "HK-0024");
  assert.equal(literalIdentifier({ ...tag, slot_validation: "@identifier AAA" }, "YES"), null);
  assert.equal(
    literalIdentifier({ ...tag, slot_validation: tag.slot_validation + "\nConsult records" }, "HK-0024"),
    null,
  );
});
test("reconstructed or incomplete codes cannot silently pass through the model", () => {
  for (const raw of ["HKDash0024", "H K dash zero zero two four", "HK0024", "HK 0024"]) {
    const p = plan([tag], raw);
    assert.equal(p.local, null);
    const r = validateAdaptiveUpdates({ updates: [[0, "HK-0024", 1, raw]] }, [tag], p, raw, "inbound", 0.95);
    assert(r.completed_items.every((i) => i.confidence < 0.95));
  }
});
test("independent named facts require full coverage and distinct eligible fields", () => {
  const answer = "Badge reference: HK-0042. Unit count: 3.";
  const items = [tag, count];
  assert.deepEqual(
    plan(items, answer).pair.map((i) => i.extracted_value),
    ["HK-0042", 3],
  );
  for (const text of [
    answer + " Wait.",
    answer + " Unit count: 8.",
    answer + " Actually, no.",
    "Unit count: 4. Unit count: 3.",
  ])
    assert(!plan(items, text).pair);
  for (const flag of [
    { is_manual_edit: true },
    { is_correction: true },
    { mcp_binding: {} },
    { current_status: "skipped" },
    { completion_trigger: "agent" },
  ])
    assert(!plan([{ ...tag, ...flag }, count], answer).pair);
  assert(!plan(items, answer, { slotsFilled: { tag: "HK-5555" } }).pair);
});
test("a delayed final uses the first fragment and two independently grounded question ids", () => {
  const first = { ...question(count), track: "outbound", timestamp: 100 };
  const second = { ...question(signed), track: "agent", timestamp: 300 };
  const row = (t) => ({ ...t, transcript: t.text, callControlId: "A", isFinal: true });
  const answer = row({ id: "answer", track: "customer", timestamp: 500, firstObservedAt: 200, text: "17. Yes." });
  const turns = [
    row(first),
    row(second),
    { ...row(first), id: "old", historyHydrated: true },
    { ...row(second), id: "other", callControlId: "B" },
    answer,
  ];
  const timing = contextForFinal(turns, answer);
  assert.equal(timing.intervening.id, second.id);
  assert.deepEqual(
    timing.recentContext.map((i) => i.id),
    [first.id],
  );
  const fields = [count, signed];
  assert.deepEqual(
    plan(fields, answer.transcript, timing).pair.map((i) => i.extracted_value),
    [17, true],
  );
  assert.deepEqual(
    plan(fields, "0. No.").pair.map((i) => i.extracted_value),
    [0, false],
  );
  assert(!plan(fields, "Yes. 17.").pair);
  assert(!plan(fields, "17. Yes.", { recentContext: [first, { ...second, id: first.id }] }).pair);
  assert(!plan(fields, "17. Yes.", { correction: true }).pair);
  assert(!contextForFinal([...turns, row({ ...second, id: "extra", timestamp: 400 })], answer).intervening);
});
test("a bare reply cannot choose between successive fields of the same type", () => {
  const fields = [count, slot("size", "Page size", "number")];
  assert(!plan(fields, "17. 20.").pair);
  const p = plan(fields, "17");
  assert(!p.local);
  assert(
    validateAdaptiveUpdates(
      { updates: [[1, 17, 1, "17"]] },
      fields,
      p,
      "17",
      "inbound",
      0.95,
    ).completed_items.every((i) => i.confidence < 0.95),
  );
});
test("retry only reopens a tentative answer, retaining corrections and manual edits", () => {
  const field = { ...count, current_status: "suggested" };
  const recentContext = [question(field), { speaker: "customer", text: "Just a moment." }, question(field)];
  const p = plan([field], "0", { recentContext });
  assert(p.retry);
  assert.equal(p.local.extracted_value, 0);
  assert(!plan([field], "0", { recentContext, slotsFilled: { qty: 3 } }).local);
  assert(!plan([{ ...field, is_correction: true }], "0", { recentContext }).local);
  assert(!plan([{ ...field, is_manual_edit: true }], "0", { recentContext }).local);
  assert(!plan([field], "0", { recentContext, correction: true }).retry);
});
const config = { adaptive_assist: true, intent_source: "slot", slot_item_id: "goal" };
const session = {
  id: "s",
  adaptive_assist: true,
  intent_item_id: "goal",
  workflow_id: "w",
  slots_filled: { goal: goal.slot_options[0] },
};
const transcript = "Actually, I want to cancel instead.";
const turn = {
  id: "new",
  isFinal: true,
  track: "inbound",
  intent: goal.slot_options[1],
  intentSourceText: transcript,
  transcript,
};
test("late intent must refer to the current final revision of the latest customer turn", () => {
  assert.equal(linkedIntentId(config), "goal");
  assert.equal(linkedIntentId({ ...config, intent_source: "open" }), null);
  assert(intentSignal(session, turn, [turn]));
  for (const flag of [
    { intent: "Chit-chat" },
    { intent: "__intent_unrecognized__" },
    { speechFinal: false },
    { historyHydrated: true },
    { track: "agent" },
    { transcript: "Another text" },
  ])
    assert.equal(intentSignal(session, { ...turn, ...flag }, [turn]), null);
  assert(!intentSignal(session, turn, [turn, { ...turn, id: "later" }]));
  for (const t of ["WAN-17", "Sorry, that address was wrong", "Maybe cancel it", "What if I cancel it?"])
    assert(!eligibleIntentProposal(t, turn.intent));
  assert(!signalsGoalChange("I do not want to cancel it."));
  const refusal = "Actually, please do not cancel my subscription.";
  assert(!signalsGoalChange(refusal));
  assert(!eligibleIntentProposal(refusal, turn.intent));
  const p = plan([goal], refusal, { intentId: goal.id });
  assert.deepEqual(
    validateAdaptiveUpdates({ updates: [[0, turn.intent, 1, refusal]] }, [goal], p, refusal, "inbound", 0.95)
      .completed_items,
    [],
  );
});
test("classifier only proposes a change, respecting dictionary, ownership, concurrent edits and prior goal", async () => {
  const signal = intentSignal(session, turn, [turn]);
  const run = async (fields, params = {}, rowCount = 1) => {
    let writes = 0;
    const client = {
      query: async (sql, args) => {
        if (sql.startsWith("SELECT")) {
          assert.deepEqual(args, ["w"]);
          return { rows: fields };
        }
        assert.match(sql, /is_manual_edit IS NOT TRUE/);
        assert.match(sql, /status='suggested'/);
        assert.equal(args[6], "completed");
        assert.equal(args[7], session.slots_filled.goal);
        writes++;
        return { rowCount };
      },
    };
    const result = await suggestLinkedIntent(client, session, config, { ...signal, ...params }, 0.95);
    return { writes, result };
  };
  const { result } = await run([goal]);
  assert(result[0].is_correction);
  assert.equal(result[0].status, "suggested");
  assert.deepEqual((await run([goal], {}, 0)).result, []);
  for (const params of [
    { intent: "Other" },
    { intent: goal.slot_options[0] },
    { intentItemId: "foreign" },
    { speaker: "agent" },
    { transcript: "The price is expensive." },
  ])
    assert.equal((await run([goal], params)).writes, 0);
  assert.equal((await run([goal, { mcp_binding: { outputs: { goal: "choice" } } }])).writes, 0);
  assert.equal((await run([{ ...goal, mcp_binding: {} }])).writes, 0);
});
