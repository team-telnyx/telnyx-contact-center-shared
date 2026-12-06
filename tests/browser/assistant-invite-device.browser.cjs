const path = require("node:path"), fs = require("node:fs"), os = require("node:os"), http = require("node:http"), assert = require("node:assert/strict");
const root = path.resolve(__dirname, "../.."), output = fs.mkdtempSync(path.join(os.tmpdir(), "cc-assistant-device-"));
(async () => {
  await require("esbuild").build({ entryPoints: [path.join(__dirname, "assistant-invite-device.fixture.jsx")], bundle: true, outfile: path.join(output, "app.js"), platform: "browser", jsx: "automatic", alias: { "@": root }, define: { "process.env.NODE_ENV": '"development"' }, plugins: [{ name: "locale", setup(build) {
    build.onResolve({ filter: /^@\/components\/i18n\/use-ui-text$/ }, args => ({ path: args.path, namespace: "fixture" }));
    build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'const text=(s,v)=>s.replace(/\\{(\\w+)\\}/g,(m,k)=>v?.[k]??m);export const useUiText=()=>text;' }));
  } }] });
  const css = await require("postcss")([require("@tailwindcss/postcss")()]).process(fs.readFileSync(path.join(root, "app/globals.css"), "utf8"), { from: path.join(root, "app/globals.css") });
  fs.writeFileSync(path.join(output, "app.css"), css.css);
  const server = http.createServer((request, response) => {
    const asset = ["/app.js", "/app.css"].includes(request.url) ? request.url.slice(1) : null;
    response.setHeader("Content-Type", asset === "app.js" ? "text/javascript" : asset === "app.css" ? "text/css" : "text/html");
    response.end(asset ? fs.readFileSync(path.join(output, asset)) : '<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body style="font-family:Arial,sans-serif"><div id="root"></div><script src="/app.js"></script></body></html>');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    browser = await require("puppeteer").launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : fs.existsSync(mac) ? { executablePath: mac } : {}), args: process.env.CI ? ["--no-sandbox"] : [] });
    const page = await browser.newPage(), errors = []; page.on("pageerror", e => errors.push(e.message));
    await page.setViewport({ width: 1100, height: 340 });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const join = '[data-testid="voice-assistant-join"]', remove = '[data-testid="voice-assistant-remove"]', select = '[data-testid="voice-assistant-select"]', info = '[data-testid="voice-assistant-device"]';
    const enabled = async selector => {
      try { await page.waitForFunction(s => document.querySelector(s)?.disabled === false, {}, selector); }
      catch (error) {
        console.error(await page.evaluate(() => ({ text: document.body.innerText, posts: fixture.posts, reads: fixture.reads.slice(-3), owner: fixture.owner, invite: fixture.invite })), errors);
        throw error;
      }
    };
    const disabled = selector => page.waitForFunction(s => document.querySelector(s)?.disabled === true, {}, selector);
    const choose = async () => {
      await page.click(select); await page.waitForSelector('[role="option"]'); await page.click('[role="option"]');
      await page.waitForSelector('[role="option"]', { hidden: true });
      await page.waitForFunction(() => getComputedStyle(document.body).pointerEvents !== "none");
    };
    await page.waitForSelector('[data-testid="voice-assistant-loading"]');
    assert.equal(await page.$(join), null);
    await page.evaluate(() => fixture.release()); await disabled(join); await disabled(select);
    assert.match(await page.$eval(info, e => e.textContent), /My iPhone/); assert.equal(await page.$('[role="alert"]'), null);
    await page.click(join); assert.equal(await page.evaluate(() => fixture.posts.length), 0);
    assert.deepEqual(await page.evaluate(() => fixture.reads[0]), { url: "/api/contact-center/interactions/call-1/assistant", token: "web-test-token", generation: "1" });
    for (const theme of ["light", "dark"]) {
      await page.evaluate(theme => document.documentElement.classList.toggle("dark", theme === "dark"), theme);
      await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))));
      await page.screenshot({ path: path.join(output, `${theme}-monitor.png`) });
    }
    await page.evaluate(() => fixture.changeOwner("web")); await enabled(select); await choose(); await enabled(join);
    await page.click(join, { clickCount: 2 }); await enabled(remove);
    assert.equal(await page.evaluate(() => fixture.posts.length), 1);
    await page.evaluate(() => { fixture.invite.state = "active"; fixture.changeOwner("phone"); });
    await disabled(remove); await page.waitForFunction(() => document.querySelector('[data-testid="voice-assistant-device"]')?.textContent.includes("My iPhone"));
    assert.match(await page.$eval('[data-testid="voice-assistant-invite"]', e => e.textContent), /Maya.*Active/s);
    await page.click(remove); assert.equal(await page.evaluate(() => fixture.posts.length), 1);
    await page.evaluate(() => fixture.changeOwner("web")); await enabled(remove); await page.click(remove); await disabled(remove);
    assert.equal(await page.evaluate(() => fixture.posts.at(-1).action), "remove");

    // Read failures disable stale controls; recovery retains the user's selection.
    await page.evaluate(() => { fixture.invite = null; fixture.notify(); }); await enabled(join);
    await page.evaluate(() => { fixture.failure = true; fixture.notify(); }); await disabled(join); await page.waitForSelector('[role="alert"]');
    await page.evaluate(() => { fixture.failure = false; fixture.notify(); }); await enabled(join); assert.equal(await page.$('[role="alert"]'), null);

    // A POST-time ownership change becomes a neutral owner notice, not a raw error.
    await page.evaluate(() => { fixture.conflict = true; }); await page.click(join); await disabled(join);
    await page.waitForFunction(() => document.querySelector('[data-testid="voice-assistant-device"]')?.textContent.includes("My iPhone"));
    assert.equal(await page.$('[role="alert"]'), null);

    // A response started before a device change cannot re-enable the old owner.
    await page.evaluate(() => fixture.changeOwner("web")); await enabled(join);
    await page.evaluate(() => { fixture.paused = true; fixture.notify(); });
    await page.waitForFunction(() => fixture.pending.length > 0);
    await page.evaluate(() => { fixture.changeOwner("phone"); fixture.release(); }); await disabled(join);
    await page.waitForFunction(() => document.querySelector('[data-testid="voice-assistant-device"]')?.textContent.includes("My iPhone"));

    // A local stale generation is refreshed through the existing endpoint client.
    await page.evaluate(() => { fixture.changeOwner("web", false); fixture.notify(); }); await enabled(join);
    await page.evaluate(() => { fixture.postFailure = true; }); await page.click(join); await page.waitForSelector('[role="alert"]'); await enabled(join);
    await page.click(join); await enabled(join);
    const retries = await page.evaluate(() => fixture.posts.slice(-2)); assert.equal(retries[0].requestId, retries[1].requestId);
    await page.evaluate(() => { fixture.postFailure = "terminal"; }); await page.click(join); await enabled(join);
    const failedRequest = await page.evaluate(() => fixture.posts.at(-1).requestId);
    await page.evaluate(() => { fixture.postFailure = false; }); await page.click(join); await enabled(remove);
    assert.notEqual(await page.evaluate(() => fixture.posts.at(-1).requestId), failedRequest, "terminal failure permits a new logical invitation");
    await page.evaluate(() => { fixture.invite = null; fixture.switchInteraction("call-2"); }); await enabled(select); await disabled(join);
    assert.equal(await page.$('[role="alert"]'), null, "new interactions do not inherit errors");
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, screenshots: output, checks: ["initial skeleton", "authenticated GET", "monitor invite/remove blocked", "owner invite/remove", "automatic ownership updates", "read failure and recovery", "POST conflict notice", "late response rejected", "generation refresh", "double tap and idempotent retry", "terminal failure retry", "interaction reset", "light/dark rendering"] }));
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
