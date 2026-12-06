import test from "node:test";
import assert from "node:assert/strict";
import useActiveCallStore from "../lib/stores/active-call-store.js";
import { loadRoute } from "./helpers/route-harness.mjs";

test("translation SSE updates survive pending interaction hydration and reject known mismatches", async () => {
  const effects = [];
  const previousState = useActiveCallStore.getState();
  const previousEventSource = globalThis.EventSource;
  const previousWindow = globalThis.window;
  let stream;
  const cleanups = [];
  globalThis.window = new EventTarget();
  globalThis.EventSource = class {
    constructor() { stream = this; }
    addEventListener() {}
    close() {}
  };
  try {
    useActiveCallStore.setState({ call: { id: "hydrating-call" }, contactCenter: {}, transcriptions: [] });
    const { ContactCenterStreamProvider } = await loadRoute("components/contact-center/ContactCenterStreamProvider.jsx", {
      react: { useEffect: (effect) => effects.push(effect) },
      "@/components/i18n/use-ui-text": { useUiText: () => text => text },
      "@/lib/status-stream-client": { subscribeStatusStream: () => () => {} },
      "@/lib/stores/active-call-store": { default: useActiveCallStore },
    });
    ContactCenterStreamProvider({ children: null });
    for (const effect of effects) cleanups.push(effect());
    const send = (data) => stream.onmessage({ data: JSON.stringify(data) });
    send({ type: "transcription", interactionId: "current", callControlId: "customer-leg", transcriptionKey: "turn-1",
      transcription: { transcript: "Hello", is_final: true, speech_final: true, track: "inbound" } });
    assert.equal(useActiveCallStore.getState().transcriptions.length, 1);
    send({ type: "transcription_update", interactionId: "current", transcriptionKey: "turn-1", updates: { translation: { text: "Cześć" } } });
    assert.equal(useActiveCallStore.getState().transcriptions[0].translation.text, "Cześć");
    useActiveCallStore.setState({ contactCenter: { interactionId: "current" } });
    send({ type: "transcription_update", interactionId: "previous", transcriptionKey: "turn-1", updates: { translation: { text: "Wrong call" } } });
    assert.equal(useActiveCallStore.getState().transcriptions[0].translation.text, "Cześć");
  } finally {
    for (const cleanup of cleanups.reverse()) cleanup?.();
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    globalThis.EventSource = previousEventSource;
    useActiveCallStore.setState(previousState, true);
  }
});
