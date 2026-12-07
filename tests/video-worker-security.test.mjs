import test from "node:test";
import assert from "node:assert/strict";
import { startWorkerPage, refreshWorkerToken } from "../lib/video/worker-page.mjs";
import { visionImageFrame } from "../lib/video/vision-policy.mjs";

const port = 43123;
const origin = "http://127.0.0.1:43123";
const config = { roomId: "room-1", token: "test-room", capability: "test-capability" };

function mockPage({ url = origin + "/", chain = [], ok = true } = {}) {
  return {
    calls: [],
    url: () => url,
    async goto(destination) {
      assert.equal(destination, origin);
      return { ok: () => ok, request: () => ({ redirectChain: () => chain }) };
    },
    async evaluate(...args) { this.calls.push(args); return true; },
  };
}

test("video worker derives fixed loopback URLs and sends data separately from the function", async () => {
  const page = mockPage();
  const name = "https://example.invalid/room";
  await startWorkerPage(page, port, { ...config, name, relayUrl: name, state: { injected: true }, extra: "omit" });
  const [[fn, expected, args]] = page.calls;
  assert.equal(typeof fn, "function");
  assert.equal(expected, origin + "/");
  assert.equal(args.name, name);
  assert.equal(args.relayUrl, "ws://127.0.0.1:43123/conversation");
  assert.equal("state" in args, false);
  assert.equal("extra" in args, false);
  await startWorkerPage(page, port, { ...config, name: "Other participant" });
  const [secondFn, secondOrigin, secondArgs] = page.calls[1];
  assert.equal(secondFn.toString(), fn.toString());
  assert.equal(secondOrigin, expected);
  assert.equal(secondArgs.relayUrl, args.relayUrl);
  assert.equal(secondArgs.name, "Other participant");
});

test("bad ports, failed loads and redirects cannot receive credentials", async () => {
  for (const value of [0, 65536, -1, 1.5, NaN, "443", "444@other.invalid"]) {
    await assert.rejects(startWorkerPage(mockPage(), value, config), /Invalid video worker port/);
  }
  for (const opts of [{ ok: false }, { chain: [{}] }, { url: origin + "/other" }, { url: "https://example.invalid/" }]) {
    const page = mockPage(opts);
    await assert.rejects(startWorkerPage(page, port, config), /Unexpected video worker document/);
    assert.equal(page.calls.length, 0);
  }
  const page = mockPage({ url: origin + ".example.invalid/" });
  await assert.rejects(refreshWorkerToken(page, port, "test"), /Unexpected video worker document/);
  assert.equal(page.calls.length, 0);
});

test("video image commands accept bounded inline images and reject URLs or executable content", () => {
  for (const url of ["https://example.invalid/image.png", "file:///test.png", "data:text/html;base64,AA==",
    "data:image/svg+xml;base64,AA==", "javascript:void(0)", "data:image/png;base64," + "A".repeat(1024 * 1024)]) {
    assert.throws(() => visionImageFrame(url), /Invalid Vision image|exceeds/);
  }
  const inline = "data:image/png;base64,AQID";
  assert.equal(visionImageFrame(inline).item.content[0].image_url, inline);
});
