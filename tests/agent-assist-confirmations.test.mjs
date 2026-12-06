import test from "node:test";
import assert from "node:assert/strict";
import {
  conversationFocus,
  planAdaptiveTurn,
  validateAdaptiveUpdates,
  typedAnswer,
} from "../lib/agent-assist/adaptive-assist.mjs";

const field = (key, label, type, hints = []) => ({
  type: "slot",
  item_id: key,
  slot_name: "opaque_" + key,
  label,
  slot_type: type,
  hints,
  completion_trigger: "customer",
  current_status: "pending",
  stage_id: key,
});
const insurance = field("1", "Insurance required", "boolean", ["insurance"]);
const wrapping = field("2", "Gift wrapping required", "boolean", ["gift wrapping"]);
const delivery = field("3", "Distance (mi or km)", "text");
const seats = field("4", "Seat count", "number");
function run(items, question, transcript, inputs = [], overrides = {}) {
  const plan = planAdaptiveTurn({
    items,
    candidates: items,
    speaker: "customer",
    transcript,
    recentContext: [{ speaker: "agent", text: question }],
    ...overrides,
  });
  const updates = inputs.map(([i, value, score = 1, text = transcript]) => [i, value, score, text]);
  const hits = validateAdaptiveUpdates({ updates }, items, plan, transcript, "customer", 0.95).completed_items;
  return {
    local: plan.local?.extracted_value ?? null,
    autos: hits.filter((h) => h.confidence >= 0.95).map((h) => [h.item_id, h.extracted_value]),
    reviews: hits.filter((h) => h.confidence < 0.95).map((h) => h.extracted_value),
  };
}
test("unique request aliases and a full repeated denial resolve to the same direct field", () => {
  for (const answer of ["No.", "No insurance."]) {
    const r = run([wrapping, insurance], "Do you need insurance?", answer, [
      [1, false],
      [0, true],
    ]);
    assert.equal(r.local, false);
    assert.deepEqual(r.autos, [["1", false]]);
  }
  const waiting = field("w", "Other vehicles currently waiting?", "boolean");
  assert.equal(run([waiting], "Any other vehicles waiting?", "No other vehicles are waiting.").local, false);
});
test("aliases never settle competing fields, opposite predicates or stale and compound questions", () => {
  for (const other of [
    { ...field("x", "Another request", "boolean", ["insurance"]), current_status: "completed" },
    field("y", "Cover details", "text", ["insurance"]),
  ])
    assert.equal(run([insurance, other], "Do you need insurance?", "No").local, null);
  for (const label of ["Insurance declined", "Insurance paid", "Insurance not required"])
    assert.equal(run([{ ...insurance, label }], "Do you need insurance?", "Yes").local, null);
  for (const q of [
    "No insurance, right?",
    "Do you need insurance or gift wrapping?",
    "Do you need insurance? Anything else?",
    "Is your insurance active?",
  ])
    assert.equal(run([insurance, wrapping], q, "Yes").local, null);
  for (const text of [
    "No insurance information yet.",
    "No insurance, actually yes.",
    "No insurance?",
    "No insurance today, maybe later.",
  ]) {
    const r = run([insurance], "Do you need insurance?", text, [[0, false]]);
    assert.equal(r.local, null);
    assert.deepEqual(r.autos, []);
  }
});
test("distinct predicates can share a turn without sharing the first polarity", () => {
  const answer = "No. Gift wrapping is required.";
  for (const second of [false, true]) {
    const r = run([insurance, wrapping], "Do you need insurance?", answer, [
      [0, false],
      [1, second],
    ]);
    assert.equal(r.local, null);
    assert.deepEqual(
      r.autos,
      second
        ? [
            ["1", false],
            ["2", true],
          ]
        : [["1", false]],
    );
    assert.deepEqual(r.reviews, []);
  }
  const scoped = run([insurance, wrapping], "Do you need insurance?", answer, [
    [0, false, 0.97, "No"],
    [1, true, 0.98, "Gift wrapping is required"],
  ]);
  assert.deepEqual(scoped.autos, [
    ["1", false],
    ["2", true],
  ]);
  for (const t of [
    "No. Insurance is required.",
    "No. Gift wrapping is not required.",
    "No. Gift wrapping is required. Actually, wait.",
  ])
    assert.deepEqual(
      run([insurance, wrapping], "Do you need insurance?", t, [
        [0, false],
        [1, true],
      ]).autos,
      [],
    );
});
test("unit normalization uses explicit workflow metadata and never converts", () => {
  const q = "What is the distance in kilometers?";
  for (const text of ["Seventy kilometers.", "70 km", "70 kilometres"]) {
    const r = run([delivery], q, text, [[0, "70 km"]]);
    assert.equal(r.local, "70 km");
    assert.deepEqual(r.autos, [["3", "70 km"]]);
  }
  for (const [text, proposed] of [
    ["Seventy.", "70"],
    ["70 miles", "70 mi"],
    ["70 km or 80 km", "70 km"],
    ["-70 km", "70 km"],
    ["about 70 km", "70 km"],
    ["070 km", "70 km"],
  ]) {
    const r = run([delivery], q, text, [[0, proposed]]);
    assert.equal(r.local, null);
    assert.deepEqual(r.autos, []);
  }
  for (const value of ["7 km", "70 mi", "70", "42 miles"])
    assert.deepEqual(run([delivery], q, "Seventy kilometers", [[0, value]]).autos, []);
  assert.equal(run([delivery, { ...delivery, item_id: "other", slot_name: "other" }], q, "70 km").local, null);
  assert.equal(run([delivery], "What is the distance in yards?", "70 km").local, null);
});
test("spoken integers and typed full-label replies are exact, not partial parses", () => {
  for (const [answer, expected] of [
    ["Zero", 0],
    ["Thirty-one.", 31],
    ["Eighteen", 18],
    ["The seat count is twenty two.", 22],
    ["Ninety nine", 99],
  ])
    assert.equal(run([seats], "What is the seat count?", answer).local, expected);
  for (const s of [
    "One two",
    "Two hundred",
    "Ten one",
    "Thirty zero",
    "About twenty",
    "One or two",
    "Twenty?",
    "Two point five",
    "Twenty-seven seats",
  ])
    assert.equal(typedAnswer(seats, s), null);
  const tier = { ...field("t", "Tier", "select"), slot_options: ["Gold", "Silver"] };
  assert.equal(run([tier], "Which tier?", "My tier is silver.").local, "Silver");
  assert.equal(run([tier], "Which tier?", "My old tier is silver.").local, null);
  assert.equal(run([tier], "Which tier?", "My tier is Gold or Silver.").local, null);
  assert.equal(
    run([field("d", "Start date", "date")], "Start date?", "The start date is 2027-02-29.").local,
    null,
  );
});
test("new shortcuts retain review, ownership, confidence and correction constraints", () => {
  const q = "Do you need insurance?";
  for (const patch of [
    { slot_validation: "custom" },
    { mcp_binding: { trigger: "on_fill" } },
    { current_status: "completed" },
    { is_manual_edit: true },
    { current_status: "skipped" },
  ])
    assert.equal(run([{ ...insurance, ...patch }], q, "No").local, null);
  for (const patch of [
    { correction: true },
    { slotsFilled: { opaque_1: false } },
    { speaker: "agent" },
    {
      recentContext: [
        { speaker: "agent", text: q },
        { speaker: "customer", text: "Hold on" },
      ],
    },
  ])
    assert.equal(run([insurance], q, "No", [], patch).local, null);
  assert.deepEqual(run([insurance], q, "No insurance", [[0, false, 0.94]]).reviews, [false]);
  assert.deepEqual(
    run([insurance], q, "No insurance", [[0, false]], { slotsFilled: { opaque_1: true } }).autos,
    [],
  );
  assert.deepEqual(run([insurance], q, "No insurance", [[0, false, 1, "insurance"]]).autos, []);
});
test("ignore unsupported coded choices and unasked digit guesses, preserve genuine uncertainty", () => {
  const tier = { ...field("t", "Tier", "select"), slot_options: ["A", "B"] };
  const ref = field("r", "Booking reference", "text");
  assert.deepEqual(
    run([tier, ref], "", "Line two.", [
      [0, "A"],
      [1, "2"],
    ]).reviews,
    [],
  );
  assert.deepEqual(run([tier, ref], "Which tier?", "It might be A.", [[0, "A"]]).reviews, ["A"]);
});

test("a new topic replaces a prior alias for guidance only", () => {
  const items = [insurance, seats];
  const recentContext = [
    { speaker: "agent", text: "Do you need insurance?" },
    { speaker: "customer", text: "Yes." },
    { speaker: "agent", text: "What about the seats?" },
  ];
  const count = { ...seats, label: "Reserved seats" };
  const focus = conversationFocus([insurance, count], recentContext);
  assert.equal(focus.field, count);
  assert.equal(focus.direct, false);
  assert.equal(run([insurance, count], "", "Two", [], { recentContext }).local, null);
  assert.equal(conversationFocus(items, recentContext), null);
});

test("a pure non-answer avoids inference only when every candidate is a slot", () => {
  const check = (transcript, overrides = {}) =>
    planAdaptiveTurn({
      items: [seats],
      candidates: [seats],
      speaker: "customer",
      recentContext: [{ speaker: "agent", text: "What is the seat count?" }],
      transcript,
      ...overrides,
    });
  for (const text of ["I do not know.", "Just a moment.", "Let me check.", "Nie wiem.", "لا أعرف."]) {
    const plan = check(text);
    assert.equal(plan.abstain, true);
    assert.equal(plan.local, null);
  }
  for (const text of [
    "I do not know. The other number is 3.",
    "Let me check, it is 15.",
    "One moment please.",
    "Zero.",
  ])
    assert.ok(!check(text).abstain);
  for (const patch of [
    { correction: true },
    { speaker: "agent" },
    { recentContext: [] },
    { candidates: [seats, { type: "action", completion_trigger: "agent" }] },
  ])
    assert.ok(!check("Just a moment", patch).abstain);
  const option = { ...seats, slot_type: "select", slot_options: ["I do not know"] };
  assert.equal(
    check("I do not know", { items: [option], candidates: [option] }).local.extracted_value,
    "I do not know",
  );
});
