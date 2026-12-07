// Only the worker's own ephemeral HTTP server may receive a room credential.
// Build both URLs from the bound port, never from a session or a relay setting.
function workerOrigin(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid video worker port");
  return `http://127.0.0.1:${port}`;
}

export async function startWorkerPage(page, port, { roomId, token, name, avatarEnabled, capabilities, capability }) {
  const origin = workerOrigin(port);
  const response = await page.goto(origin);
  if (!response?.ok() || response.request().redirectChain().length || page.url() !== origin + "/") {
    throw new Error("Unexpected video worker document");
  }
  // Read the initial snapshot through the same binding as subsequent polling.
  // Keep persisted state out of executable source, navigation and relay addresses.
  return page.evaluate(async (expected, config) => {
    if (window.location.href !== expected) throw new Error("Unexpected video worker location");
    const state = await window.conferenceHostState();
    if (state.stop) return false;
    await window.startConferenceBridge({ ...config, state });
    return true;
  }, origin + "/", {
    roomId, token, name, avatarEnabled, capabilities, capability,
    relayUrl: `ws://127.0.0.1:${port}/conversation`,
  });
}

export async function refreshWorkerToken(page, port, token) {
  const expected = workerOrigin(port) + "/";
  if (page.url() !== expected) throw new Error("Unexpected video worker document");
  await page.evaluate((url, value) => {
    if (window.location.href !== url) throw new Error("Unexpected video worker location");
    return window.conferenceRefreshToken?.(value);
  }, expected, token);
}
