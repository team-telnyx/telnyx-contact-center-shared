const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");

async function run() {
  const { dashboardCatalogs, defaultDashboard, parseDashboard } = await import(
    "../../lib/contact-center/dashboard-layout.mjs"
  );
  const mocks = {
    "@/components/auth-provider":
      'export const Can=({children})=>children; export const useAuth=()=>({loaded:true,user:{id:"u"},can:()=>true,canScreen:()=>true})',
    "@/lib/experimental-features-client":
      "export const useExperimentalFeatures=()=>({enabled:false})",
    "next/navigation":
      "export const useSearchParams=()=>new URLSearchParams(location.search),useRouter=()=>({push:path=>location.href=path})",
    "@/lib/status-stream-client":
      "export const subscribeStatusStream=()=>()=>{}",
    "@/components/ToastNotify": "export const notify=()=>{}",
    "@/components/contact-center/InteractionPreviewAction":
      "export default ()=>null",
    "@/components/contact-center/live-copilot/LiveCopilotPanel":
      "export default ()=>null",
    "@/components/contact-center/InteractionDetailsSheet":
      "export default ()=>null",
    "./live-copilot/HistoryReview": "export default ()=>null",
    "@/components/assistants/ConversationMessagesSheet":
      "export default ()=>null",
    "@/components/assistants/AIModels": "export default ()=>null",
    "@/components/profile/speech/Dictation": "export const Dictation=()=>null",
    "./Transcript": "export const Transcript=()=>null",
    "./ConnectionHelp": "export const ConnectionHelp=()=>null",
    "./InteractionPreviewAction": "export default ()=>null",
    "./ConversationPreview":
      "export default ()=>null; export const ConversationReader=()=>null",
    "echarts-gl": "export {}",
    "next/link": 'export default "a"',
    "./AgentShiftSchedule": "export default ()=>null",
    "@/components/workforce/use-published-schedule":
      "export const usePublishedSchedule=()=>({shifts:[]})",
  };
  const { outputFiles } = await require("esbuild").build({
    stdin: {
      resolveDir: root,
      loader: "jsx",
      contents: `
    import {createRoot} from "react-dom/client";
    import {useState} from "react";
    import Copilot from "@/app/(portal)/supervisor/ai-copilot/page.jsx";
    import Analytics from "@/app/(portal)/supervisor/analytics/page.jsx";
    import History from "@/app/(portal)/supervisor/call-history/page.jsx";
    import Monitor from "@/app/(portal)/supervisor/monitor/page.jsx";
    window.EventSource=class { addEventListener(){} close(){} };
    import { AgentPageHeader, AgentPageShell } from "@/components/contact-center/WorkspacePageLayout";
    import AgentDashboard from "@/components/contact-center/AgentDashboard";
    import System from "@/app/(portal)/admin/system/dashboard/page.jsx";
    function Demo(){
      const [actions,setActions]=useState(null);
      if(location.pathname.startsWith("/admin")) return <System/>;
      if(location.pathname==="/supervisor/ai-copilot") return <Copilot/>;
      if(location.pathname==="/supervisor/analytics") return <Analytics/>;
      if(location.pathname==="/supervisor/call-history") return <History/>;
      if(location.pathname.startsWith("/supervisor")) return <Monitor/>;
      return <AgentPageShell><AgentPageHeader title="Agent Desktop" actions={<div className="contents" ref={setActions}/>}/>
        <main className="grid min-h-0 flex-1 grid-cols-[100px_minmax(0,1fr)] gap-3 p-3"><aside/>
          <AgentDashboard actions={actions}/>
        </main>
      </AgentPageShell>;
    }
    createRoot(document.getElementById("root")).render(<Demo/>);
  `,
    },
    bundle: true,
    outdir: "out",
    jsx: "automatic",
    alias: { "@": root },
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    write: false,
    plugins: [
      {
        name: "fixture",
        setup(build) {
          build.onResolve({ filter: /.*/ }, (args) =>
            mocks[args.path] ||
            /ConversationPreview$|InteractionRecordPreview$|SupervisorReportContent$/.test(
              args.path,
            )
              ? { path: args.path, namespace: "mock" }
              : undefined,
          );
          build.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({
            contents: mocks[args.path] || "export default ()=>null",
            loader: "jsx",
          }));
        },
      },
    ],
  });
  const css =
    (
      await require("postcss")([
        require("@tailwindcss/postcss")({ base: root }),
      ]).process(fs.readFileSync(path.join(root, "app/globals.css"), "utf8"), {
        from: path.join(root, "app/globals.css"),
      })
    ).css +
    (outputFiles.find((file) => file.path.endsWith(".css"))?.text || "");
  const layouts = new Map();
  const stats = {
    scope: { bucket: "hour" },
    totals: {
      closed: 42,
      received: 47,
      waiting: 1,
      offered: 1,
      active: 3,
      avgHandlingSeconds: 141,
    },
    workload: { interactions: [], budget: 1, used: 0 },
    workforce: { agents: [] },
    sla: { rate: 90, met: 9, breached: 1, denominator: 10 },
    channels: [
      { channel: "voice", label: "Voice", closed: 42, sla: { rate: 90 } },
    ],
    trend: [],
    queues: [],
    filters: { queues: [] },
    timestamp: new Date(),
    breaches: [],
  };
  const server = http.createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    if (pathname === "/test.js" || pathname === "/test.css") {
      res.setHeader(
        "Content-Type",
        pathname.endsWith("js") ? "application/javascript" : "text/css",
      );
      return res.end(pathname.endsWith("js") ? outputFiles[0].contents : css);
    }
    if (pathname.startsWith("/api/")) {
      const scope = searchParams.get("scope");
      res.setHeader("Content-Type", "application/json");
      if (pathname.endsWith("/analytics/interaction-costs")) {
        return res.end(
          JSON.stringify({
            currency: "USD",
            currencies: ["USD"],
            groups: [],
            items: [],
            timeline: [],
            pageSize: 10,
            totals: { interactions: 0, priced: 0, spend: null, average: null },
          }),
        );
      }
      if (pathname.endsWith("/analytics")) {
        return res.end(JSON.stringify({ applicability: "No activity" }));
      }
      if (pathname.endsWith("/processes/monitor")) {
        return res.end(
          JSON.stringify({ instances: [], total: 0, counts: {}, choices: {} }),
        );
      }
      if (pathname.endsWith("/monitor/assistants")) {
        return res.end(JSON.stringify({ assistants: [] }));
      }
      if (pathname.endsWith("/monitor/interactions")) {
        return res.end(
          JSON.stringify({
            interactions: [],
            totals: { interactions: 0, legs: 0 },
          }),
        );
      }
      if (pathname.includes("/administration-chat")) {
        return res.end(
          JSON.stringify({
            messages: [],
            models: [],
            grants: [],
            operations: [],
            groups: [],
          }),
        );
      }
      if (searchParams.has("directory")) {
        return res.end(JSON.stringify({ contacts: [], total: 0 }));
      }
      if (pathname.endsWith("/layout")) {
        if (req.method === "PUT") {
          let body = "";
          for await (const chunk of req) body += chunk;
          const parsed = parseDashboard(JSON.parse(body).layout, scope);
          if (!parsed) {
            res.statusCode = 400;
            return res.end("{}");
          }
          layouts.set(scope, parsed);
        }
        return res.end(
          JSON.stringify({
            layout: layouts.get(scope) || defaultDashboard(scope),
          }),
        );
      }
      return res.end(
        JSON.stringify(
          pathname.endsWith("/system-dashboard")
            ? {
                ok: true,
                inventory: { users: 12 },
                traffic: [],
                roleDistribution: [],
                recentActivity: [],
              }
            : stats,
        ),
      );
    }
    res.setHeader("Content-Type", "text/html");
    res.end(
      '<!doctype html><html class="dark" style="--header-height:0px"><meta charset="utf-8"><link rel="stylesheet" href="/test.css"><body class="bg-background text-foreground py-6"><div id="root"></div><script src="/test.js"></script></body></html>',
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    browser = await require("puppeteer").launch({
      headless: true,
      executablePath:
        process.env.CHROME_PATH || (fs.existsSync(mac) ? mac : undefined),
    });
    const page = await browser.newPage(),
      errors = [];
    page.on("pageerror", (error) => {
      errors.push(error.message);
      console.error(error.stack);
    });
    page.setDefaultTimeout(5000);
    await page.setViewport({ width: 1280, height: 800 });
    await page.evaluateOnNewDocument(() => {
      document.addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.innerHTML =
          "*,*::before,*::after{animation-duration:0s!important;transition-duration:0s!important}";
        document.head.append(style);
      });
    });
    async function capture(name) {
      const dir = process.env.CC_UI_SCREENSHOTS;
      if (dir) await page.screenshot({ path: path.join(dir, name + ".png") });
    }
    const gallery = '[data-testid="dashboard-gallery"]';
    const click = async (text) => {
      const el = await page.waitForFunction(
        (t) =>
          Array.from(document.querySelectorAll("button,[role=option]")).find(
            (el) => el.textContent.trim() === t && !el.disabled,
          ),
        {},
        text,
      );
      await el.asElement().click();
    };
    async function openSettings() {
      const action = await page.waitForFunction(() =>
        [...document.querySelectorAll("header button")].find(
          (b) => b.textContent === "Settings" && !b.disabled,
        ),
      );
      await action.asElement().click();
      await page.waitForSelector(gallery);
    }
    for (const [scope, catalog] of Object.entries(dashboardCatalogs)) {
      const route =
        scope === "admin"
          ? "/admin/system/dashboard"
          : scope === "supervisor"
            ? "/supervisor/monitor?section=dashboard"
            : "/agent";
      const url = "http://127.0.0.1:" + server.address().port + route;
      await page.goto(url);
      if (scope === "supervisor") {
        await page.waitForFunction(() =>
          document.querySelector("header")?.textContent.includes("Updated"),
        );
        assert.equal(
          await page.$$eval(
            "header button",
            (buttons) =>
              new Set(buttons.map((b) => b.getBoundingClientRect().height))
                .size,
          ),
          1,
        );
      }
      await openSettings();
      await capture(scope + "-dashboard-settings");
      await click("Preview");
      await page.waitForSelector(gallery, { hidden: true });
      await page.waitForSelector("[role=tab][aria-selected=true]");
      await capture(scope + "-dashboard");
      await openSettings();
      if (scope !== "agent") {
        const layout = await page.evaluate(() => {
          const rail = document.querySelector('[data-testid="section-rail"]');
          const dashboard = rail.querySelector('[data-section-id="dashboard"]');
          const card = document.querySelector('fieldset [data-slot="tabs"]');
          const header = document.querySelector("header");
          return {
            heading: header.querySelector("h1").textContent,
            controls: [...header.querySelectorAll("button")].map(
              (b) => b.textContent,
            ),
            aligned:
              Math.abs(
                rail.getBoundingClientRect().top -
                  card.getBoundingClientRect().top,
              ) < 1,
            railSettings: rail.querySelectorAll(
              '[data-section-id="dashboard-settings"]',
            ).length,
            active: dashboard.getAttribute("aria-current"),
          };
        });
        assert.deepEqual(layout, {
          heading:
            scope === "admin" ? "System Dashboard" : "Monitoring dashboard",
          controls: ["Preview", "Save changes"],
          aligned: true,
          railSettings: 0,
          active: "page",
        });
      }
      const state = await page.$eval(gallery, (g) => ({
        total: g.children.length,
        checked: g.querySelectorAll("[aria-pressed=true]").length,
        scroll: g.scrollHeight > g.clientHeight,
        overflow: getComputedStyle(g).overflowY,
      }));
      console.log(scope, state);
      assert.deepEqual(state, {
        total: Object.keys(catalog.cards).length,
        checked: defaultDashboard(scope)[0].cards.length,
        scroll: true,
        overflow: "auto",
      });
      await page.setViewport({ width: 850, height: 740 });
      await page.evaluate(() =>
        document.documentElement.classList.remove("dark"),
      );
      assert.equal(
        await page.$eval(
          gallery,
          (g) =>
            g.scrollHeight > g.clientHeight &&
            g.clientHeight > 0 &&
            g.scrollWidth <= g.clientWidth &&
            getComputedStyle(g).overflowY === "auto",
        ),
        true,
      );
      await page.setViewport({ width: 1280, height: 800 });
      await page.evaluate(() => document.documentElement.classList.add("dark"));
      for (const [id, title] of Object.entries(catalog.tabs)) {
        await page.click('[aria-label="Card category"]');
        await page.waitForSelector("[role=option]");
        await page.evaluate(
          (title) =>
            Array.from(document.querySelectorAll("[role=option]"))
              .find((el) => el.textContent === title)
              .click(),
          title,
        );
        await page.waitForFunction(
          (g, n) => document.querySelector(g).children.length === n,
          {},
          gallery,
          catalog.groups[id].length,
        );
      }
      await page.click('[aria-label="Card category"]');
      await page.waitForSelector("[role=option]");
      await page.evaluate(() =>
        document.querySelector("[role=option]").click(),
      );
      await page.waitForSelector("[role=option]", { hidden: true });
      await page.waitForFunction(
        (g, n) => document.querySelector(g).children.length === n,
        {},
        gallery,
        Object.keys(catalog.cards).length,
      );
      await click("Tab config");
      await page.waitForSelector('[aria-label="New tab name"]');
      await page.type('[aria-label="New tab name"]', "Late shift");
      await click("Add tab");
      await page.waitForFunction(
        () =>
          document.querySelector('[role="tab"][aria-selected="true"]')
            ?.textContent === "Late shift",
      );
      await page.evaluate(() => {
        const tabs = [...document.querySelectorAll("span[draggable=true]")],
          dataTransfer = new DataTransfer();
        tabs
          .at(-1)
          .dispatchEvent(
            new DragEvent("dragstart", { bubbles: true, dataTransfer }),
          );
        tabs[0].dispatchEvent(
          new DragEvent("drop", { bubbles: true, dataTransfer }),
        );
      });
      assert.equal(
        await page.$eval("[role=tab]", (x) => x.textContent),
        "Late shift",
      );
      const name = '[aria-label="Tab name 1"]';
      await page.$eval(name, (el) => {
        el.focus();
        el.select();
      });
      await page.keyboard.type("My shift");
      for (let i = 0; i < 4; i++) {
        await page.click(
          'button[aria-label^="Delete tab "]:not([aria-label="Delete tab My shift"])',
        );
        await click("Delete tab");
        await page.waitForSelector("[role=alertdialog]", { hidden: true });
      }
      assert.equal(
        await page.$eval(
          'button[aria-label^="Delete tab "]',
          (x) => x.disabled,
        ),
        true,
      );
      assert.equal(
        await page.evaluate(
          () =>
            Array.from(document.querySelectorAll("button")).find(
              (el) => el.textContent === "Save changes",
            ).disabled,
        ),
        true,
      );
      for (let n = 0; n < state.total; n++) {
        await page.click(gallery + " button[aria-pressed=false]");
      }
      await click("Preview");
      await page.waitForSelector("[role=tab][aria-selected=true]");
      await page.waitForFunction(
        (scope) =>
          document.body.innerText.includes(
            scope === "admin" ? "Recent platform activity" : "00:02:21",
          ),
        {},
        scope,
      );
      assert.equal(layouts.has(scope), false);
      await openSettings();
      assert.equal(
        await page.$eval("[role=tab]", (x) => x.textContent),
        "My shift",
      );
      await click("Preview");
      await page.waitForSelector(gallery, { hidden: true });
      await click("Save changes");
      await page.waitForFunction(
        () =>
          !Array.from(document.querySelectorAll("header button")).some(
            (el) => ["Save changes", "Saving…"].includes(el.textContent),
          ),
      );
      assert.equal(layouts.get(scope)[0].name, "My shift");
      if (scope === "supervisor") {
        await page.waitForFunction(() =>
          document.querySelector("header").textContent.includes("Updated"),
        );
        assert.deepEqual(
          await page.$$eval("header button", (buttons) =>
            buttons.map((b) => b.textContent),
          ),
          ["Refresh", "Settings"],
        );
        assert.equal(
          await page.$$eval(
            "button",
            (buttons) =>
              buttons.filter((b) => b.textContent === "Refresh").length,
          ),
          1,
        );
        const refreshed = page.waitForResponse((response) =>
          response.url().includes("/api/contact-center/reporting?"),
        );
        await click("Refresh");
        await refreshed;
        await page.click('[data-section-id="overview"]');
        await page.waitForSelector('[data-testid="monitoring-filters"]');
        assert.equal(
          await page.$eval("header h1", (h) => h.textContent),
          "Monitoring",
        );
        assert.equal(
          await page.$eval("header button", (button) => button.textContent),
          "Refresh",
        );
        await page.click('[data-section-id="dashboard"]');
        await openSettings();
      }
      await page.goto(url);
      await openSettings();
      assert.equal(
        await page.$eval("[role=tab]", (x) => x.textContent),
        "My shift",
      );
      assert.equal(
        await page.$$eval(
          gallery + " [aria-pressed=true]",
          (els) => els.length,
        ),
        state.total,
      );
    }
    const base = "http://127.0.0.1:" + server.address().port + "/supervisor/";
    async function checkHeader(title, request, buttons = ["Refresh"]) {
      await page.waitForSelector("header:has(h1) button:not(:disabled)");
      const layout = await page.evaluate(() => {
        const heading = document.querySelector("h1");
        const header = heading.closest("header");
        const rail = document.querySelector('[data-testid="section-rail"]');
        const rect = header.getBoundingClientRect();
        const actions = [...header.querySelectorAll("button")];
        return {
          count: document.querySelectorAll("h1").length,
          title: heading.textContent,
          actions: actions.map((b) => b.textContent),
          aboveRail: rect.bottom <= rail.getBoundingClientRect().top,
          alignedRight:
            Math.abs(
              rect.right - actions.at(-1).getBoundingClientRect().right - 20,
            ) < 2,
          refreshCount: [...document.querySelectorAll("button")].filter(
            (b) => b.textContent === "Refresh",
          ).length,
        };
      });
      assert.deepEqual(layout, {
        count: 1,
        title,
        actions: buttons,
        aboveRail: true,
        alignedRight: true,
        refreshCount: 1,
      });
      const refreshed = page.waitForResponse((r) => r.url().includes(request));
      await click("Refresh");
      await refreshed;
    }
    await page.goto(base + "monitor?section=overview");
    await checkHeader("Monitoring", "/monitor/dashboard?");
    for (const [section, request] of [
      ["agents", "/monitor/dashboard?"],
      ["queues", "/monitor/dashboard?"],
      ["interactions", "/monitor/interactions?"],
      ["ai-assistants", "/monitor/assistants"],
      ["operations", "/acd/operations?"],
    ]) {
      await page.click('[data-section-id="' + section + '"]');
      await checkHeader("Monitoring", request);
    }
    await page.click('[data-section-id="processes"]');
    await page.waitForSelector('section[aria-label="Processes"]');
    assert.deepEqual(
      await page.$$eval("header:has(h1) button", (list) =>
        list.map((b) => b.textContent),
      ),
      ["Reset filters"],
    );
    await page.goto(base + "analytics");
    await checkHeader("Analytics", "directory=list");
    await capture("supervisor-analytics");
    for (const section of [
      "queue-performance",
      "agent-performance",
      "abandonment",
      "wrapup-codes",
    ]) {
      await page.click('[data-section-id="' + section + '"]');
      await checkHeader("Analytics", "/api/contact-center/reporting?");
    }
    await page.click('[data-section-id="interaction-costs"]');
    await checkHeader("Analytics", "/analytics/interaction-costs?");
    for (const section of [
      "agent-adherence",
      "transfers-holds",
      "ai-handoffs",
      "outbound-campaigns",
      "skills-gap",
    ]) {
      await page.click('[data-section-id="' + section + '"]');
      await checkHeader("Analytics", "/api/contact-center/analytics?");
    }
    await page.click('[data-section-id="call-history"]');
    await checkHeader("Analytics", "/interactions/history?", [
      "Refresh",
      "AI Copilot",
    ]);
    await page.goto(base + "call-history");
    await checkHeader("Analytics", "/interactions/history?", [
      "Refresh",
      "AI Copilot",
    ]);
    await page.goto(base + "ai-copilot");
    await checkHeader("AI Copilot", "&thread=");
    await page.click('[data-section-id="access"]');
    await checkHeader("AI Copilot", "/administration-chat/access?");
    await page.click('[data-section-id="library"]');
    await checkHeader("AI Copilot", "/administration-chat/prompt-groups?");
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    server.close();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
