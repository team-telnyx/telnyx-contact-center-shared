"use client";
import { useEffect, useState } from "react";

const endpoint = "/api/contact-center/monitor/assistants";
export const enabledHere = (a) => a?.state === "local" && a.enrolled;

export function useAssistantDirectory() {
  const [generation, reload] = useState(0);
  const [result, put] = useState({});
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    let failures = 0;
    async function refresh() {
      try {
        const response = await fetch(endpoint, {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]),
        });
        if (!response.ok) throw Object.assign(Error("Assistant lookup failed"), { status: response.status });
        const { assistants } = await response.json();
        failures = 0;
        if (!controller.signal.aborted) put({ generation, assistants });
      } catch (e) {
        if (!controller.signal.aborted) {
          if (!e.status || e.status >= 500 || e.status === 429) failures++;
          put({ generation, error: e.status || 503 });
        }
      } finally {
        if (!controller.signal.aborted)
          timer = setTimeout(refresh, failures ? Math.min(60000, 3000 * 2 ** failures) : 60000);
      }
    }
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [generation]);
  return { ...(generation === result.generation ? result : {}), refresh: () => reload((n) => n + 1) };
}

// An EventSource belongs to just one assistant/call selection. Ignore late
// snapshots from the previous subscription, including reconnect callbacks.
export function useAssistantCalls(assistantId, callId) {
  const [record, setRecord] = useState({});
  const [attempt, retry] = useState(0);
  const key = JSON.stringify([assistantId, callId, attempt]);
  useEffect(() => {
    if (!assistantId) return;
    const params = new URLSearchParams({ assistantId });
    if (callId) params.set("callId", callId);
    const source = new EventSource(endpoint + "?" + params);
    let closed = false;
    function fail(reason) {
      if (closed) return;
      if (reason !== "reconnecting") {
        closed = true;
        source.close();
      }
      setRecord({ key, error: reason });
    }
    source.addEventListener("authz_changed", () => fail("access"));
    source.onmessage = (e) => {
      if (closed) return;
      try {
        const update = JSON.parse(e.data);
        if (update.type === "heartbeat") return;
        if (update.type !== "snapshot") return fail(update.type);
        setRecord((prev) => ({ ...prev, ...update, key, assistantId, error: null }));
      } catch {
        fail("unavailable");
      }
    };
    source.onerror = () => fail(source.readyState === EventSource.CLOSED ? "unavailable" : "reconnecting");
    return () => {
      closed = true;
      source.close();
    };
  }, [assistantId, callId, key]);
  return {
    ...(record.key === key
      ? record
      : assistantId && assistantId === record.assistantId
        ? { calls: record.calls, loading: true }
        : {}),
    retry: () => retry((n) => n + 1),
  };
}
