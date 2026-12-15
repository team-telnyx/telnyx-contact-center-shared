// One clock per tab for the phone and messaging sessions. A suspended page
// must not keep an unreachable phone alive from a worker on its own.
const subscribers = new Set();
let stopClock;

function startClock() {
  let worker, timer, stopped = false, hiddenByNavigation = false;
  let lastTick = -Infinity;
  function publish(offline) {
    lastTick = performance.now();
    for (const listener of subscribers) listener(offline);
  }
  function tick() {
    // Drop queued worker ticks after suspension or an immediate resume.
    if (!stopped && !hiddenByNavigation && performance.now() - lastTick >= 1000) publish(false);
  }
  function fallback() {
    worker?.terminate();
    if (!stopped && timer === undefined) timer = setInterval(tick, 15000);
  }
  try {
    worker = new Worker("/agent-heartbeat-worker.js");
    worker.onmessage = tick;
    worker.onerror = fallback;
  } catch {
    fallback();
  }
  function leave() {
    hiddenByNavigation = true;
    publish(true);
  }
  function resume() {
    if (!hiddenByNavigation) publish(false);
  }
  function show() {
    hiddenByNavigation = false;
    resume();
  }
  function visibility() {
    if (document.visibilityState === "visible") resume();
  }
  window.addEventListener("pagehide", leave);
  window.addEventListener("pageshow", show);
  window.addEventListener("online", resume);
  document.addEventListener("visibilitychange", visibility);
  return () => {
    stopped = true;
    worker?.terminate();
    clearInterval(timer);
    window.removeEventListener("pagehide", leave);
    window.removeEventListener("pageshow", show);
    window.removeEventListener("online", resume);
    document.removeEventListener("visibilitychange", visibility);
  };
}

export function startBrowserHeartbeat(listener) {
  if (!subscribers.size) stopClock = startClock();
  subscribers.add(listener);
  listener(false);
  return () => {
    if (subscribers.delete(listener) && !subscribers.size) stopClock();
  };
}
