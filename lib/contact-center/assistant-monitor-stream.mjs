// Read committed revisions from the database shared by the streaming and web
// processes. One stream serves the directory of calls and the chosen detail.
// Reconnect starts with a fresh snapshot, so no browser event replay is needed.
export function assistantStream({ pool, assistantId, callId, signal, enrolled, list, read, interval = 600 }) {
  const encoder = new TextEncoder();
  let stop;
  const body = new ReadableStream({
    start(controller) {
      let timer,
        closed = false,
        previous,
        previousDetail,
        lastSent = 0,
        selected = callId;
      stop = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        try {
          controller.close();
        } catch {
          /* already cancelled */
        }
      };
      const send = (data) => {
        if (closed) return;
        controller.enqueue(encoder.encode("data: " + JSON.stringify(data) + "\n\n"));
        lastSent = Date.now();
      };
      async function refresh() {
        if (closed) return;
        let delay = interval;
        try {
          if (!(await enrolled(pool, assistantId))) {
            send({ type: "disabled" });
            return stop();
          }
          const calls = await list(pool, assistantId);
          if (closed) return;
          if (!calls.length) delay = Math.max(interval, 1500);
          // Keep the current conversation as new calls arrive. An ended
          // conversation may remain visible briefly for its final events.
          const key = JSON.stringify(calls.map((c) => [c.id, c.revision, c.status]));
          if (!selected) selected = calls[0]?.id;
          const next = calls.find((c) => c.id === selected);
          const detailKey = next && [next.id, next.revision, next.status].join(":");
          const update = { type: "snapshot" };
          if (previous !== key) update.calls = calls;
          if (!previousDetail || detailKey !== previousDetail || (!next && selected)) {
            let detail = selected ? await read(pool, assistantId, selected) : null;
            if (!detail && selected && !callId) {
              selected = calls.find((c) => c.id !== selected)?.id;
              detail = selected ? await read(pool, assistantId, selected) : null;
            }
            const revision = detail ? [detail.id, detail.revision, detail.status].join(":") : "-";
            if (revision !== previousDetail) update.detail = detail || null;
            previousDetail = revision;
          }
          if (update.calls || Object.hasOwn(update, "detail")) send(update);
          else if (Date.now() - lastSent > 12000) send({ type: "heartbeat" });
          previous = key;
        } catch {
          if (!closed) send({ type: "unavailable" });
          stop();
        } finally {
          if (!closed) timer = setTimeout(refresh, delay);
        }
      }
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      void refresh();
    },
    cancel() {
      stop?.();
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "private, no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
