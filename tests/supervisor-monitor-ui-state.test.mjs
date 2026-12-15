import assert from "node:assert/strict";
import { readFile } from "./helpers/ui-source.mjs";
import test from "node:test";

test("supervisor monitor restores and persists the last selected section", async () => {
  const source = await readFile(new URL("../app/(portal)/supervisor/monitor/page.jsx", import.meta.url), "utf8");
  const navSource = await readFile(new URL("../components/contact-center/MonitorSectionNav.jsx", import.meta.url), "utf8");
  const pageStart = source.indexOf("export default function MonitorPage");
  const pageEnd = source.indexOf("const selectMonitorSection", pageStart);
  assert.ok(pageStart > -1 && pageEnd > pageStart, "MonitorPage should exist before selectMonitorSection");

  const pageSource = source.slice(pageStart, pageEnd);

  assert.match(navSource, /MONITOR_ACTIVE_SECTION_STORAGE_KEY\s*=\s*"supervisor\.monitor\.activeSection"/, "Shared nav should define the scoped storage key for the selected section");
  assert.match(source, /activeSection: MONITOR_ACTIVE_SECTION_STORAGE_KEY/, "Monitor should use the shared scoped storage key for the selected section");
  const layout = await readFile(new URL("../components/contact-center/SupervisorPageLayout.jsx", import.meta.url), "utf8");
  assert.match(pageSource, /initialRailSection\(MONITOR_RAIL_ITEMS, MONITOR_UI_STATE_STORAGE_KEYS\.activeSection/);
  assert.match(layout, /localStorage\.getItem\(storageKey\)/);
  assert.match(layout, /items\.some\(\(item\) => item\.id === saved\)/);
  assert.match(pageSource, /localStorage\.setItem\(MONITOR_UI_STATE_STORAGE_KEYS\.activeSection, activeTab\)/);
  assert.doesNotMatch(source, /dashboard-settings/);
});

test("expanded agent interactions show queue routing requirements and priority", async () => {
  const source = await readFile(
    new URL("../app/(portal)/supervisor/monitor/page.jsx", import.meta.url),
    "utf8",
  );
  const agentPanelStart = source.indexOf("{activeCalls.map((call) => {");
  const agentTableStart = source.lastIndexOf("<TableHeader>", agentPanelStart);
  const agentPanelEnd = source.indexOf("</TableBody>", agentPanelStart);
  assert.ok(
    agentTableStart > -1 &&
      agentPanelStart > agentTableStart &&
      agentPanelEnd > agentPanelStart,
  );
  const agentPanel = source.slice(agentTableStart, agentPanelEnd);

  assert.match(agentPanel, /<TableHead>Queue<\/TableHead>/);
  assert.match(agentPanel, /Required Skills/);
  assert.match(agentPanel, /<TableHead>Priority<\/TableHead>/);
  assert.match(agentPanel, /\{call\.queueName \|\| "—"\}/);
  assert.match(agentPanel, /<RelaxationIndicator/);
  assert.match(agentPanel, /requiredSkills=\{[\s\S]*?call\.requiredSkills/);
  assert.match(agentPanel, /relaxedSkills=\{[\s\S]*?call\.relaxedSkills/);
  assert.match(agentPanel, /isRelaxed=\{[\s\S]*?call\.isRelaxed/);
  assert.match(agentPanel, /<CallPriorityIndicator[\s\S]*?priority=\{call\.priority\}/);
});
