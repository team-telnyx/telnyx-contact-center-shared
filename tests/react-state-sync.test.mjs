import test from "node:test";
import assert from "node:assert/strict";
import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useInputsChanged } from "../hooks/use-inputs-changed.js";
import { scheduleLoad } from "../lib/schedule-load.mjs";

test("a draft survives refreshes of the same record and resets on selection change", () => {
  const values = [];
  function Draft() {
    const [step, setStep] = useState(0);
    const [draft, setDraft] = useState("");
    const phone = { id: step < 3 ? "a" : "b", name: "Phone " + step };
    if (useInputsChanged([phone.id])) setDraft(phone.name);
    values.push(draft);
    if (step === 1) setDraft("Unsaved");
    if (step < 3) setStep(step + 1);
    return draft;
  }
  assert.equal(renderToStaticMarkup(createElement(Draft)), "Phone 3");
  assert.deepEqual(values, ["", "Phone 0", "Unsaved", "Unsaved", "Phone 3"]);
});

test("cancelled setups never load and the committed setup cleans up on unmount", async () => {
  const calls = [];
  const load = () => {
    calls.push("start");
    return () => calls.push("stop");
  };
  const cancel = scheduleLoad(load);
  cancel();
  const dispose = scheduleLoad(load);
  await Promise.resolve();
  assert.deepEqual(calls, ["start"]);
  dispose();
  assert.deepEqual(calls, ["start", "stop"]);
});
