// Run with node tests/browser/ai-operation-lab.browser.cjs. No account or browser session required.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const output = path.join(root, "output/ai-operation-lab");
const { build } = require("esbuild");
const puppeteer = require("puppeteer");

async function assets() {
  fs.mkdirSync(output, { recursive: true });
  await build({
    entryPoints: [path.join(__dirname, "ai-operation-lab.fixture.jsx")],
    bundle: true,
    outfile: path.join(output, "lab.js"),
    platform: "browser",
    jsx: "automatic",
    alias: {
      "@": root,
      "next/image": path.join(__dirname, "shims/next-image.js"),
      "next/dynamic": path.join(__dirname, "shims/next-dynamic.js"),
    },
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".module.css": "local-css" },
  });
  const file = path.join(root, "app/globals.css");
  const css = await require("postcss")([require("@tailwindcss/postcss")()]).process(fs.readFileSync(file, "utf8"), {
    from: file,
  });
  return {
    "/": {
      contentType: "text/html",
      body: '<!doctype html><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/lab.js"></script>',
    },
    "/app.css": { contentType: "text/css", body: css.css + fs.readFileSync(path.join(output, "lab.css"), "utf8") },
    "/lab.js": { contentType: "text/javascript", body: fs.readFileSync(path.join(output, "lab.js")) },
  };
}

async function main() {
  const { AI_OPERATIONS } = await import("../../lib/ai-operations/catalog.mjs");
  const { AI_OPERATION_USAGE } = await import("../../lib/ai-operations/usage.mjs");
  const { operationSample, buildOperationPreview, validateOperationOutput } = await import(
    "../../lib/ai-operations/playground.mjs"
  );
  const files = await assets();
  const models = [{ id: "moonshotai/example" }, { id: "meta-llama/alternate" }];
  const defaultModel = models[0].id;
  const preview = (input) => buildOperationPreview(input, { defaultModel });
  const errors = [],
    tests = [];
  let rejectNext = false;
  const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    await page.setRequestInterception(true);
    page.on("request", async (req) => {
      const url = new URL(req.url()),
        route = url.pathname;
      if (files[route]) return req.respond(files[route]);
      if (/^\/brands\/[\w-]+\.svg$/.test(route))
        return req.respond({ contentType: "image/svg+xml", body: fs.readFileSync(path.join(root, "public", route)) });
      const json = (body, status = 200) =>
        req.respond({ status, contentType: "application/json", body: JSON.stringify(body) });
      if (route === "/api/admin/ai-operations/preview") {
        if (req.method() === "GET") return json({ sample: operationSample(url.searchParams.get("id")) });
        try {
          return json(preview(JSON.parse(req.postData())));
        } catch (e) {
          return json({ error: e.message }, 400);
        }
      }
      if (route === "/api/admin/ai-operations/test") {
        const input = JSON.parse(req.postData());
        tests.push(input);
        if (rejectNext) {
          rejectNext = false;
          return json({ error: "Test unavailable" }, 502);
        }
        const { request } = preview(input);
        const output =
          input.id === "workflow-analysis"
            ? JSON.stringify({
                completed_items: [{ item_id: "preferred_day", extracted_value: "Thursday", confidence: 0.98 }],
              })
            : "Example response";
        return json({
          request,
          model: request.model,
          usage: { inputTokens: 17, outputTokens: 5 },
          elapsedMs: 81,
          finishReason: "stop",
          output,
          validation: validateOperationOutput(input.id, output, input.sample, "stop"),
        });
      }
      return req.respond({ status: 404 });
    });
    await page.setViewport({ width: 1440, height: 960 });
    await page.goto("http://localhost/");
    const waitText = (text) => page.waitForFunction((t) => document.body.innerText.includes(t), {}, text);
    const click = async (text) => {
      const button = await page.waitForFunction(
        (t) => [...document.querySelectorAll("button")].find((b) => !b.disabled && b.textContent.trim() === t),
        {},
        text,
      );
      await button.asElement().click();
    };
    const context = '[data-slot="accordion-item"]:first-child';
    const results = '[data-slot="accordion-item"]:last-child';
    const trigger = '[data-slot="accordion-trigger"]';
    const toggle = async (item, expanded) => {
      await page.click(item + " " + trigger);
      await page.waitForSelector(item + " " + trigger + '[aria-expanded="' + expanded + '"]');
      await page.waitForSelector(item + ' [data-slot="accordion-content"]', { hidden: !expanded, visible: expanded });
    };
    const checkDock = async (width) => {
      await page.waitForFunction(
        (w) => {
          const rect = document.querySelector('[data-slot="sheet-content"]').getBoundingClientRect();
          return rect.width === w && rect.top === 0 && rect.height === innerHeight && rect.right === innerWidth;
        },
        {},
        width,
      );
    };
    const open = async (id, canTest = true) => {
      const operation = { ...AI_OPERATIONS.find((o) => o.id === id), usage: AI_OPERATION_USAGE[id] };
      await page.evaluate((props) => window.showLab(props), {
        operation,
        config: { model: "", instructions: "" },
        models,
        canTest,
      });
      await click("Full prompt & test lab");
      await page.waitForSelector('select[aria-label="Prompt section"]');
      await page.waitForSelector(context + " .linenumber");
      assert.deepEqual(await page.$$eval(trigger, (nodes) => nodes.map((n) => n.ariaExpanded)), ["true", "true"]);
      await checkDock(672);
    };
    const close = async () => {
      await page.click('[aria-label="Close"]');
      await page.waitForSelector("[role=dialog]", { hidden: true });
    };
    const screenshot = async (name) => {
      await page.mouse.move(0, 0);
      await new Promise((resolve) => setTimeout(resolve, 250));
      await page.screenshot({ path: path.join(output, name + ".png") });
    };
    await open("workflow-analysis");
    await screenshot("prompt");
    const fullContext = JSON.stringify(operationSample("workflow-analysis"), null, 2);
    const lineCount = () =>
      page.$$eval(context + " .linenumber", (nodes) => nodes.filter((n) => n.getClientRects().length).length);
    assert.equal(await lineCount(), 7);
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, "writeText", {
        value: async (text) => {
          window.copied = text;
        },
      });
    });
    await page.click(context + ' [aria-label="Copy"]');
    assert.equal(await page.evaluate(() => window.copied), fullContext);
    await click("Show all " + fullContext.split("\n").length + " lines");
    await waitText("Show fewer lines");
    assert.equal(await lineCount(), fullContext.split("\n").length);
    await click("Show fewer lines");
    await page.select('select[aria-label="Prompt section"]', "parameters");
    await waitText("json_object");
    await toggle(results, false);
    await toggle(context, false);
    await screenshot("collapsed");
    await toggle(results, true);
    assert.equal(await page.$eval("select", (e) => e.value), "parameters");
    await toggle(results, false);
    await click("Run test");
    await waitText("Finish reason");
    await waitText("Confidence");
    await screenshot("response");
    assert.equal(await page.$eval(context + " " + trigger, (e) => e.ariaExpanded), "false");
    await toggle(context, true);
    await toggle(results, false);
    await toggle(results, true);
    await waitText("Confidence");
    await page.click('[aria-label="Widen panel"]');
    await checkDock(920);
    await page.click('[aria-label="Restore panel width"]');
    await checkDock(672);
    await page.click('[aria-label="Dark mode"]');
    await screenshot("dark");
    await click("Request");
    await waitText("Exact request used by this test");
    await page.waitForSelector("[role=tabpanel] .linenumber");
    await screenshot("request");
    await page.$eval('[data-slot="accordion"]', (el) => {
      const body = el.parentElement;
      body.scrollTop = body.scrollHeight;
    });
    const positions = await page.evaluate(() => {
      const bottom = (selector) => document.querySelector(selector).getBoundingClientRect().bottom;
      const top = (selector) => document.querySelector(selector).getBoundingClientRect().top;
      return {
        header: bottom('[role="dialog"] header'),
        section: top('[data-slot="accordion-item"]:last-child [data-slot="accordion-trigger"]'),
        tabs: top('[role="tablist"]'),
        footer: bottom('[role="dialog"] footer'),
        height: window.innerHeight,
      };
    });
    assert.equal(positions.section, positions.header);
    assert.equal(positions.tabs, positions.section + 48);
    assert.equal(positions.footer, positions.height);
    await click("Full prompt");
    await waitText("json_object");
    await click("Request");
    await toggle(results, false);
    await toggle(results, true);
    assert.equal(await page.$eval("[role=tab][aria-selected=true]", (n) => n.textContent), "Request");
    await page.click('[aria-label="Light mode"]');
    await click("Edit");
    const setInput = async (text) =>
      page.$eval(
        "textarea",
        (el, value) => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, value);
          el.dispatchEvent(new Event("input", { bubbles: true }));
        },
        text,
      );
    await setInput("{");
    await waitText("Sample data must be valid JSON.");
    await toggle(context, false);
    await toggle(context, true);
    assert.equal(await page.$eval("textarea", (e) => e.value), "{");
    assert.equal(
      await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Run test").disabled),
      true,
    );
    await setInput(JSON.stringify({ ...operationSample("workflow-analysis"), transcript: "Friday instead." }));
    await click("Apply");
    await waitText("Inputs changed");
    assert.ok(!(await page.$eval("[role=tabpanel]", (el) => el.textContent)).includes("Friday instead."));
    await page.click("[role=combobox]");
    await page.waitForSelector("[role=listbox] input");
    await page.type("[role=listbox] input", "alternate");
    await page.click('[data-model-id="meta-llama/alternate"]');
    await page.waitForSelector("[role=listbox]", { hidden: true });
    await waitText("alternate");
    rejectNext = true;
    await click("Run test");
    await waitText("Test unavailable");
    assert.equal(tests.at(-1).model, "meta-llama/alternate");
    assert.equal(tests.at(-1).sample.transcript, "Friday instead.");
    await click("Reset example");
    await click("Run test");
    await waitText("Finish reason");
    assert.equal(tests.at(-1).model, "");
    await page.setViewport({ width: 390, height: 844 });
    await checkDock(390);
    await screenshot("mobile");
    assert.equal(await page.$eval("[role=dialog]", (e) => e.clientWidth === e.scrollWidth), true);
    await close();
    await page.setViewport({ width: 1280, height: 800 });
    await open("call-summary", false);
    assert.equal(
      await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent === "Run test").disabled),
      true,
    );
    await close();
    for (const { id } of AI_OPERATIONS) {
      await open(id);
      await click("Run test");
      await waitText("Finish reason");
      assert.equal(tests.at(-1).id, id);
      if (id === "call-summary") await waitText("Example response");
      if (id === "sentiment-intent") await waitText("Output is not strict JSON.");
      await close();
    }
    assert.deepEqual(errors, []);
    console.log(
      "Passed",
      AI_OPERATIONS.length,
      "operation sheets, right docking, accordion state, full copy, draft edits, invalid JSON, stale requests, test override, provider failure, reset, read-only mode and mobile layout.",
    );
  } catch (error) {
    const page = (await browser.pages()).at(-1);
    await page.screenshot({ path: path.join(output, "error.png") });
    console.log("Last operation", tests.at(-1)?.id, await page.evaluate(() => document.body.innerText.slice(-350)));
    throw error;
  } finally {
    await browser.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
