"use client";

import { useEffect, useRef, useState } from "react";

async function post(input, signal) {
  const endpoint =
    input.section === "history"
      ? "/api/contact-center/interactions/history/copilot"
      : "/api/contact-center/monitor/copilot";
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(input.days ? 100000 : 40000)]),
    body: JSON.stringify(input),
  });
  if (!response.ok) throw Object.assign(Error("Live analysis unavailable"), { status: response.status });
  return response.json();
}

export function useLiveInteraction(id, section, locale, days) {
  const closed = section === "history";
  const [data, setData] = useState(null);
  const [brief, setBrief] = useState(null);
  const [error, setError] = useState(null);
  const [messages, setMessages] = useState([]);
  const [asking, setAsking] = useState(false);
  const [retry, setRetry] = useState(0);
  const active = useRef(null);
  const context = useRef(null);
  useEffect(() => {
    if (days === null) return;
    const controller = new AbortController();
    const signal = controller.signal;
    const input = { id, section, locale, days };
    let timer,
      analyzing = false,
      completed,
      failedAt = 0;
    const expired = (err) => {
      if (![401, 403, 404].includes(err.status) && !(closed && err.status === 409)) return false;
      setError(err.status);
      setData(null);
      setBrief(null);
      setMessages([]);
      setAsking(false);
      controller.abort();
      return true;
    };
    active.current = { input, signal, expired };
    async function refresh() {
      try {
        const snapshot = await post({ ...input, mode: "snapshot" }, signal);
        if (signal.aborted) return;
        if (context.current !== snapshot.context) {
          context.current = snapshot.context;
          setBrief(null);
          setMessages([]);
          completed = null;
          failedAt = 0;
        }
        setData(snapshot);
        setError(null);
        if (
          (!days || snapshot.journey?.coverage) &&
          (closed || snapshot.turns.length || snapshot.handoff?.summary) &&
          !analyzing &&
          completed !== snapshot.revision &&
          Date.now() - failedAt > 30000
        ) {
          analyzing = true;
          post({ ...input, mode: "brief" }, signal)
            .then((value) => {
              if (signal.aborted) return;
              if (closed && value.revision !== snapshot.revision) return expired({ status: 409 });
              if (value.context !== context.current) return;
              completed = value.revision;
              setBrief(value);
            })
            .catch((err) => {
              if (signal.aborted || expired(err) || context.current !== snapshot.context) return;
              if (err.status !== 409) {
                failedAt = Date.now();
                setBrief({ failed: true });
              }
            })
            .finally(() => {
              analyzing = false;
            });
        }
      } catch (err) {
        if (!signal.aborted && !expired(err)) setError(503);
      } finally {
        if (!closed && !signal.aborted) timer = setTimeout(refresh, 8000);
      }
    }
    refresh();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [id, section, locale, retry, closed, days]);

  async function ask(question) {
    const { input, signal, expired } = active.current;
    if (!question.trim() || asking || signal.aborted) return;
    setAsking(true);
    const history = messages
      .filter((m) => m.answer)
      .slice(-3)
      .flatMap((m) => [m.question, m.answer.slice(0, 1500)]);
    try {
      const response = await post({ ...input, mode: "question", question, history }, signal);
      if (!signal.aborted && closed && response.revision !== data.revision) return expired({ status: 409 });
      if (!signal.aborted && response.context === context.current)
        setMessages((prev) => [...prev, { question, answer: response.result.answer, asOf: response.asOf }]);
    } catch (err) {
      if (!signal.aborted && !expired(err)) setMessages((prev) => [...prev, { question, error: true }]);
    } finally {
      if (!signal.aborted) setAsking(false);
    }
  }
  return {
    data,
    brief,
    error,
    ask,
    asking,
    messages,
    reload: () => {
      setAsking(false);
      if (closed) {
        setBrief(null);
        setData(null);
        setError(null);
        setMessages([]);
      }
      setRetry((v) => v + 1);
    },
  };
}
