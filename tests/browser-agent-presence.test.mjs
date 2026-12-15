import test from "node:test";
import assert from "node:assert/strict";
import { startBrowserHeartbeat } from "../lib/acd/browser-heartbeat.mjs";
import { historySessionForAiLookup } from "../lib/ai/conversation-lookup.mjs";

test("call history lookup needs permission and an inbound session without an AI leg", () => {
  const request = { sessionId: "session", direction: "inbound", canReadHistory: true };
  for (const change of [{canReadHistory:false}, {canReadHistory:undefined}, {aiCallId:"known"}, {direction:"outbound"}, {sessionId:null}]) {
    assert.equal(historySessionForAiLookup({...request, ...change}), null);
  }
  assert.equal(historySessionForAiLookup(request), "session");
  assert.equal(historySessionForAiLookup({...request, direction:"Incoming"}), "session");
});

test("one clock serves both browser sessions, pauses after pagehide and survives worker failure", t => {
  t.mock.timers.enable({apis:["setInterval"]});
  const workers = [];
  globalThis.window = new EventTarget();
  globalThis.document = Object.assign(new EventTarget(), {visibilityState:"hidden"});
  globalThis.Worker = class {
    constructor() { workers.push(this); }
    terminate() { this.stopped = true; }
  };
  t.after(() => {
    delete globalThis.Worker;
    delete globalThis.document;
    delete globalThis.window;
  });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const calls = [], text = [];
  const stop = startBrowserHeartbeat(offline => calls.push(offline));
  const stopText = startBrowserHeartbeat(offline => text.push(offline));
  assert.equal(workers.length, 1);
  workers[0].onmessage();
  assert.deepEqual(calls, [false,false]);
  assert.deepEqual(text, calls);
  stopText();
  workers[0].onerror();
  assert.equal(workers[0].stopped, true);
  now += 15000;
  t.mock.timers.tick(15000);
  assert.equal(calls.length, 3);
  window.dispatchEvent(new Event("pagehide"));
  now += 15000;
  t.mock.timers.tick(15000);
  assert.deepEqual(calls.slice(3), [true]);
  window.dispatchEvent(new Event("pageshow"));
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("online"));
  stop();
  now += 15000;
  t.mock.timers.tick(15000);
  window.dispatchEvent(new Event("online"));
  assert.deepEqual(calls.slice(3), [true,false,false,false]);
  assert.equal(text.length, 2);
});
