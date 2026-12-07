// Run with node --test tests/browser/video-worker.browser.mjs. No provider account required.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import puppeteer from "puppeteer";
import { startWorkerPage, refreshWorkerToken } from "../../lib/video/worker-page.mjs";

test("Chromium receives inert room state, rejects navigation and skips stopped meetings", async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><script>
      window.calls = [];
      window.startConferenceBridge = config => window.calls.push(config);
      window.conferenceRefreshToken = token => { window.renewed = token; };
    </script>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const { port } = server.address();
  const origin = "http://127.0.0.1:" + port;
  const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const attempts = [];
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    if (request.url() === origin + "/" || request.url() === origin + "/favicon.ico") return void request.continue();
    attempts.push(request.url());
    void request.abort();
  });
  let state;
  await page.exposeFunction("conferenceHostState", () => state);
  for (const value of ['";window.injected=true;//', "</script><script>window.injected=true</script>",
    "https://example.invalid/probe", "data:text/html,probe", "javascript:window.injected=true", "${window.injected=true}"]) {
    state = { members: [{ name: value }], vision: { requestId: value }, commands: [{ payload: { imageUrl: value } }] };
    const config = { roomId: "sample", name: value, token: "initial", relayUrl: value, capability: "local" };
    assert.equal(await startWorkerPage(page, port, config), true);
    await refreshWorkerToken(page, port, value);
    const result = await page.evaluate(() => ({ injected: !!window.injected, calls: window.calls, renewed: window.renewed }));
    assert.equal(result.injected, false);
    assert.equal(result.calls.length, 1);
    assert.equal(result.calls[0].name, value);
    assert.equal(result.calls[0].relayUrl, "ws://127.0.0.1:" + port + "/conversation");
    assert.deepEqual(result.calls[0].state, state);
    assert.equal(result.renewed, value);
  }
  state = { stop: true };
  assert.equal(await startWorkerPage(page, port, { token: "unused" }), false);
  assert.equal(await page.evaluate(() => window.calls.length), 0);
  await page.evaluate(() => history.replaceState(null, "", "/other"));
  await assert.rejects(refreshWorkerToken(page, port, "wrong-document"), /Unexpected video worker document/);
  assert.deepEqual(attempts, []);
});
