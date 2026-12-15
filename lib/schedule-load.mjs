// Start work after the current commit's effects have settled. A superseded
// request (including the Strict Mode setup/cleanup probe) never starts.
// Once started, pass cleanup through to abort requests or stop polling.
export function scheduleLoad(start) {
  let cancelled = false;
  let dispose;
  queueMicrotask(() => {
    if (!cancelled) dispose = start();
  });
  return () => {
    cancelled = true;
    if (typeof dispose === "function") dispose();
  };
}
