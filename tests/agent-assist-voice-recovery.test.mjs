import test from "node:test";
import assert from "node:assert/strict";
import {
  planAdaptiveTurn,
  typedAnswer,
  validateAdaptiveUpdates,
  conversationFocus,
} from "../lib/agent-assist/adaptive-assist.mjs";
import { proposeIdentifier, namesOpenIdentifier } from "../lib/agent-assist/identifier-format.mjs";
import { contextForFinal } from "../lib/agent-assist/turn-context.mjs";
import store from "../lib/stores/active-call-store.js";
const slot = (key, label, slot_type = "text", format) => ({
  type: "slot",
  id: key,
  item_id: key,
  slot_name: "v" + key,
  slot_type,
  label,
  slot_validation: format,
  current_status: "pending",
  completion_trigger: "customer",
});
const topic = slot("a", "Project title"),
  owner = slot("b", "Team lead"),
  ref = slot("c", "Order code", "text", "@identifier AA-####"),
  serial = slot("d", "Asset tag", "text", "@identifier #####"),
  day = slot("e", "Start date", "date"),
  email = slot("f", "Contact address", "email");
const ask = (i) => ({ id: "q" + i.id, speaker: "outbound", text: "What is the " + i.label + "?" });
function turn(items, transcript, opts = {}) {
  return planAdaptiveTurn({
    items,
    candidates: items,
    recentContext: items.map(ask),
    speaker: "inbound",
    speech: true,
    transcript,
    ...opts,
  });
}
test("single-field check is bound to the explicit label, never to a different question", () => {
  const p = turn([topic, owner], "The project title is Spring Breeze.");
  assert.equal(p.binding.field.id, topic.id);
  assert.equal(p.binding.text, "Spring Breeze");
  assert.equal(p.binding.modelText, "The project title is Spring Breeze.");
  assert(!p.local);
  for (const reply of [
    "The project title is Spring or Autumn.",
    "The project title is unknown.",
    "The project title is maybe Summer.",
    "The project title is Winter?",
    "The project title is Spring. Actually, Autumn.",
  ])
    assert(!turn([topic, owner], reply).binding);
  for (const flag of [
    { is_correction: true },
    { is_manual_edit: true },
    { mcp_binding: {} },
    { completion_trigger: "agent" },
    { current_status: "completed" },
    { current_status: "skipped" },
  ])
    assert(!turn([{ ...topic, ...flag }, owner], "Project title: Solstice").binding);
  assert(!turn([topic, owner, { ...topic, id: "duplicate", item_id: "dup" }], "Project title: Solstice").binding);
  assert(!turn([topic, owner], "Project title: Solstice", { candidates: [owner] }).binding);
});
test("a speech address with capitalization needs review without changing the literal", () => {
  const raw = "Ann.Smith@example.org";
  assert.equal(turn([email], raw).review.extracted_value, raw);
  assert.equal(turn([email], raw, { speech: false }).local.extracted_value, raw);
  assert.equal(turn([email], raw.toLowerCase()).local.extracted_value, raw.toLowerCase());
  assert(!turn([email], raw, { confidenceThreshold: 0 }).local);
  const p = turn([email], "My contact address is " + raw);
  assert.equal(p.review.confidence, 0.475);
  assert(
    validateAdaptiveUpdates(
      { updates: [[0, raw.toLowerCase(), 1, raw]] },
      [email],
      p,
      raw,
      "inbound",
      0.95,
    ).completed_items.every((h) => h.confidence < 0.95),
  );
});
test("regional date normalization requires a single valid interpretation and four year digits", () => {
  for (const value of ["02/29/2028", "29/02/2028", "2028-02-29"])
    assert.equal(typedAnswer(day, value), "2028-02-29");
  assert.equal(typedAnswer(day, "2/2/2028"), "2028-02-02");
  for (const value of ["01/02/2028", "1/2/28", "02/29/2027", "31/04/2028", "00/13/2027"]) {
    assert.equal(typedAnswer(day, value), null);
    const p = turn([day], value);
    assert(p.abstain);
    assert.deepEqual(
      validateAdaptiveUpdates({ updates: [[0, "2028-01-02", 1, value]] }, [day], p, value, "customer", 0.95)
        .completed_items,
      [],
    );
  }
  assert(!turn([{ ...day, slot_validation: "Ask for verification" }], "19/01/2029").local);
});
test("reconstructed identifiers never commit, even when a mask gives a unique repair", () => {
  for (const text of [
    "AJ0056",
    "a j zero zero five six",
    "The order code is A J dash zero zero five six.",
    "AJDash0056.",
    "AJ 0056",
  ]) {
    const p = turn([ref], text);
    assert.equal(p.review.extracted_value, "AJ-0056");
    assert(p.review.confidence < 0.95);
    assert(!p.local);
  }
  assert.equal(turn([ref], "AJ-0056").local.extracted_value, "AJ-0056");
  assert(!turn([ref], "AJ0056", { confidenceThreshold: 0 }).local);
  for (const raw of ["AJ 056", "AJ-0056 or 42", "AJ-0056?", "-AJ-0056", "Another field: AJ0056", "AJ 0056. Wait."])
    assert.equal(proposeIdentifier(ref, raw), null);
  assert.equal(proposeIdentifier({ ...ref, slot_validation: "@identifier AA-####|AA/####" }, "AJ0056"), null);
  assert.equal(proposeIdentifier({ ...ref, slot_validation: "@identifier AA-####\nCheck first" }, "AJ0056"), null);
});
test("a free text fragment is isolated, with only the typed answers pre-resolved", () => {
  const p = turn([topic, serial], "Spring Breeze. 00741,");
  assert.equal(p.binding.field.id, topic.id);
  assert.equal(p.binding.text, "Spring Breeze");
  assert.deepEqual(
    p.binding.known.map((h) => [h.item_id, h.extracted_value, h.confidence]),
    [[serial.id, "00741", 1]],
  );
  const triple = turn([ref, owner, day], "A J zero zero five six. Sam Lee. 06/19/1994.");
  assert.equal(triple.binding.text, "Sam Lee");
  assert.deepEqual(
    triple.binding.known.map((h) => [h.item_id, h.extracted_value, h.confidence]),
    [
      [ref.id, "AJ-0056", 0.475],
      [day.id, "1994-06-19", 1],
    ],
  );
  for (const text of [
    "00741. Spring Breeze.",
    "No. 00741.",
    "Not sure. 00741.",
    "Spring Breeze. 00741. Wait.",
    "Spring Breeze. 00741?",
  ])
    assert(!turn([topic, serial], text).binding);
  assert(!turn([topic, owner], "Spring Breeze. Sam Lee.").binding);
  assert(!turn([topic, serial], "Spring Breeze. 00741.", { correction: true }).binding);
  assert(!turn([topic, serial], "Spring Breeze. 00741.", { slotsFilled: { vd: "34567" } }).binding);
});
test("only three ordered, uniquely identified questions can anchor a three-part delayed answer", () => {
  const timed = (item, stamp) => ({
    id: item.id,
    track: "agent",
    transcript: ask(item).text,
    isFinal: true,
    timestamp: stamp,
  });
  const current = {
    id: "r",
    track: "inbound",
    isFinal: true,
    transcript: "AJ0056. Sam Lee. 06/19/1994.",
    timestamp: 900,
    firstObservedAt: 200,
  };
  const rows = [timed(ref, 100), current, timed(owner, 300), timed(day, 500)];
  const ctx = contextForFinal(rows, current);
  assert.equal(ctx.intervening.length, 2);
  assert.equal(turn([ref, owner, day], current.transcript, ctx).binding.field.id, owner.id);
  assert(!contextForFinal([...rows, timed(serial, 550)], current).intervening);
  assert(
    !contextForFinal([...rows, { ...current, id: "interruption", firstObservedAt: 400 }], current).intervening,
  );
  assert(
    !turn([ref, owner, day], current.transcript, { ...ctx, intervening: [ctx.intervening[0], ctx.intervening[0]] })
      .binding,
  );
});
test("presentation coalescing preserves question IDs and never promotes an interrupted interim to evidence", () => {
  const saved = store.getState();
  try {
    store.setState({ call: { id: "one" }, transcriptions: [] });
    const send = (key, track, ms, text, final = true) =>
      store.getState().addTranscription({
        timestamp: new Date(1800000000000 + ms).toISOString(),
        call_control_id: "one",
        transcription_track: track,
        transcription_key: key,
        transcript: text,
        is_final: final,
        speech_final: final,
      });
    send("q1", "outbound", 100, ask(ref).text);
    send("r", "inbound", 200, "A J zero zero", false);
    send("q2", "outbound", 300, "What is", false);
    send("q2", "outbound", 400, ask(owner).text);
    send("q3", "outbound", 500, "What is the start", false);
    send("q3", "outbound", 600, ask(day).text);
    const final = send("r", "inbound", 700, "AJ0056. Sam Lee. 06/19/1994.");
    const rows = store.getState().transcriptions;
    assert(rows.some((t) => t.supersededInterim));
    const ctx = contextForFinal(
      rows,
      rows.find((t) => t.id === final),
    );
    assert.deepEqual(
      ctx.recentContext.map((t) => t.id),
      ["q1", "q2", "q3"],
    );
    assert.equal(conversationFocus([ref, owner, day], rows).field.id, day.id);
  } finally {
    store.setState(saved, true);
  }
});
test("unknown bare replies do not use inference or default to the first linked field", () => {
  const qty = slot("qty", "Unit count", "number");
  const other = slot("b", "Team count", "number");
  for (const reply of ["Yes.", "No.", "42", "00217."]) {
    assert(turn([qty, other], reply, { recentContext: [{ speaker: "agent", text: "Which one?" }] }).abstain);
  }
  assert.equal(turn([qty], "The number of unit count is 21.").local.extracted_value, 21);
  assert(!turn([qty], "The number of team members is 21.").local);
  assert(!turn([qty], "The number of unit count is 21.", { correction: true }).local);
});
test("missing digits cannot become an invalid review suggestion", () => {
  const p = turn([ref], "AZ-041.");
  assert(p.abstain);
  assert.deepEqual(
    validateAdaptiveUpdates({ updates: [[0, "AZ-041", 1, "AZ-041"]] }, [ref], p, "AZ-041.", "customer", 0.95)
      .completed_items,
    [],
  );
  assert(!turn([ref], "AZ-041. Meeting time is 12.").abstain);
});
test("a correction keyword in a configured label never alters confirmed information", () => {
  const item = { ...ref, label: "Error reference" };
  const s = "The error reference is MT-0009.";
  assert(namesOpenIdentifier([item], s, {}));
  assert(!namesOpenIdentifier([item], s, { vc: "MT-1234" }));
  assert(!namesOpenIdentifier([{ ...item, current_status: "completed" }], s, {}));
  assert(!namesOpenIdentifier([item], "Sorry, " + s, {}));
  assert(!namesOpenIdentifier([item], "The error reference is MT0009.", {}));
});
