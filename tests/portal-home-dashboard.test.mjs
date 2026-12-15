import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  dashboardCard,
  dashboardCatalogs,
  removeDashboardTab,
  maxDashboardTabs,
  defaultDashboard,
  parseDashboard,
  reorder,
} from "../lib/contact-center/dashboard-layout.mjs";
import {
  announcementInput,
  latestRelease,
  homeSchema,
  channelStatus,
  listAnnouncements,
  saveAnnouncement,
} from "../lib/contact-center/home.mjs";

test("the dashboard preserves tab order and independent presentation per tab", () => {
  const layout = defaultDashboard();
  const reordered = reorder(layout, 3, 0);
  assert.equal(layout[0].id, "overview");
  assert.equal(reordered[0].id, "schedule");
  reordered[0].cards = [];
  reordered[2].cards.push(dashboardCard("mix", "full", "Bars"));
  const parsed = parseDashboard(JSON.parse(JSON.stringify(reordered)));
  assert.deepEqual(parsed, reordered);
  assert.equal(parsed[1].cards.find((c) => c.id === "mix").format, "Donut");
  assert.equal(parsed[2].cards.at(-1).format, "Bars");
});

test("unknown, duplicate or invalid cards and tabs are rejected and extra properties are dropped", () => {
  for (const patch of [
    { id: "__proto__" },
    { format: "Table" },
    { width: "hidden" },
    { id: 42 },
  ]) {
    const layout = defaultDashboard();
    Object.assign(layout[0].cards[0], patch);
    assert.equal(parseDashboard(layout), null);
  }
  const layout = defaultDashboard();
  layout[0].cards[0].userId = "another";
  assert.deepEqual(parseDashboard(layout), defaultDashboard());
  layout[0].cards.push(layout[0].cards[0]);
  assert.equal(parseDashboard(layout), null);
  assert.deepEqual(
    parseDashboard(defaultDashboard().slice(1)),
    defaultDashboard().slice(1),
  );
  assert.equal(
    parseDashboard(defaultDashboard().fill(defaultDashboard()[0])),
    null,
  );
});

for (const [scope, catalog] of Object.entries(dashboardCatalogs)) {
  test(
    scope + " gallery covers every allowed card and supports custom tabs",
    () => {
      const defaults = defaultDashboard(scope);
      assert.deepEqual(parseDashboard(defaults, scope), defaults);
      assert.deepEqual(
        Object.values(catalog.groups).flat().sort(),
        Object.keys(catalog.cards).sort(),
      );
      const tab = {
        id: "custom-" + "0".repeat(32),
        name: "My shift",
        cards: Object.entries(catalog.cards).map(([id, [, format]]) =>
          dashboardCard(id, "half", format),
        ),
      };
      const layout = reorder([...defaults, tab], defaults.length, 0);
      assert.deepEqual(parseDashboard(layout, scope), layout);
      assert.deepEqual(parseDashboard([tab], scope), [tab]);
      assert.deepEqual(removeDashboardTab([tab], tab.id), [tab]);
      assert.deepEqual(removeDashboardTab(layout, tab.id), defaults);
      for (const name of ["", "   ", null, 123, "a".repeat(49), "a\nb"])
        assert.equal(parseDashboard([{ ...tab, name }], scope), null);
      assert.equal(
        parseDashboard([tab, { ...defaults[0], name: " my SHIFT " }], scope),
        null,
      );
      assert.equal(parseDashboard([{ ...tab, cards: [] }], scope), null);
      assert.equal(parseDashboard([], scope), null);
      assert.equal(
        parseDashboard(
          Array.from({ length: maxDashboardTabs + 1 }, (_, i) => ({
            ...tab,
            id: "custom-" + String(i).padStart(32, "0"),
            name: String(i),
          })),
          scope,
        ),
        null,
      );
      const foreign =
        scope === "admin"
          ? dashboardCard("shift")
          : dashboardCard("database", "half", "Status");
      assert.equal(parseDashboard([{ ...tab, cards: [foreign] }], scope), null);
    },
  );
}
test("an announcement requires explicit publication status, valid text and a revision for edits", () => {
  const valid = {
    title: " Schedule ",
    body: "Hours",
    published: false,
    pinned: true,
  };
  assert.equal(announcementInput(valid).title, "Schedule");
  for (const patch of [
    { published: "false" },
    { title: "  " },
    { body: "a".repeat(10001) },
    { id: "bad" },
    { id: crypto.randomUUID() },
  ])
    assert.equal(announcementInput({ ...valid, ...patch }), null);
});

test("release sheet uses the newest section from the published changelog", () => {
  const release = latestRelease(
    readFileSync("content/help/changelog.mdx", "utf8"),
  );
  assert.ok(release?.version);
  assert.match(release.body, /^### /m);
  assert.doesNotMatch(release.body, /^## /m);
  assert.equal(latestRelease("empty"), null);
  assert.equal(
    latestRelease(
      "## [3.0.0] - 2027-01-01\n\n**Update**\n\nAlpha\n## [2.0.0] - 2026-01-01\nBeta",
    ).body,
    "Alpha",
  );
});

test("home is shared and the logo points to it; dashboard editing follows the dashboard grant", () => {
  const page = readFileSync("app/(portal)/page.jsx", "utf8");
  assert.match(page, /<PortalHome/);
  assert.doesNotMatch(page, /AgentDashboard|resolveHomeDestination/);
  assert.match(
    readFileSync("components/app-sidebar.jsx", "utf8"),
    /<Link href="\/"[^>]*>\s*<SidebarLogo/,
  );
  for (const path of [
    "components/contact-center/AgentDesktop.jsx",
    "components/admin/SystemSectionNav.jsx",
    "components/contact-center/MonitorSectionNav.jsx",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /id: "dashboard"/);
    assert.doesNotMatch(
      source,
      /dashboard-settings|label: "Dashboard Settings"/i,
    );
  }
  assert.match(
    readFileSync("components/contact-center/AgentDesktop.jsx", "utf8"),
    /canScreen\("agent.desktop.dashboard"\)/,
  );
  assert.doesNotMatch(
    readFileSync("components/home/PortalHome.jsx", "utf8"),
    /dashboard&edit=1/,
  );
  assert.match(
    readFileSync("app/api/dashboard/layout/route.js", "utf8"),
    /WHERE user_id=\$1/,
  );
  assert.match(
    readFileSync("app/api/home/announcements/route.js", "utf8"),
    /POST = withPermission\(\s*"system_settings:update"/,
  );
});

test(
  "PostgreSQL: unpublished content, stale writes, widget status and personal layouts",
  { skip: !process.env.CC_HOME_TEST_SOCKET },
  async () => {
    const { Client } = await import("pg");
    const db = new Client({
      host: process.env.CC_HOME_TEST_SOCKET,
      port: 51489,
      database: "postgres",
      ssl: false,
    });
    await db.connect();
    try {
      await db.query("BEGIN");
      await db.query(
        "CREATE TEMP TABLE users(id text PRIMARY KEY); SET LOCAL search_path=pg_temp; INSERT INTO users VALUES ('u'),('v')",
      );
      await db.query(
        "CREATE TEMP TABLE cc_dashboard_layouts(user_id text PRIMARY KEY,layout jsonb NOT NULL)",
      );
      await db.query("INSERT INTO cc_dashboard_layouts VALUES ('u',$1)", [
        JSON.stringify(defaultDashboard()),
      ]);
      await db.query(homeSchema);
      await db.query(homeSchema);
      const a = {
        title: "Test",
        body: "Draft",
        pinned: false,
        published: false,
      };
      await saveAnnouncement(db, "u", a);
      assert.deepEqual(await listAnnouncements(db, false), []);
      const [draft] = await listAnnouncements(db, true);
      assert.equal(
        (await saveAnnouncement(db, "v", { ...draft, published: true }))
          .rowCount,
        1,
      );
      assert.equal(
        (await saveAnnouncement(db, "u", { ...draft, published: false }))
          .rowCount,
        0,
      );
      const [visible] = await listAnnouncements(db, false);
      assert.equal(visible.body, a.body);
      await saveAnnouncement(db, "v", { ...visible, published: false });
      assert.deepEqual(await listAnnouncements(db, false), []);
      await db.query(`CREATE TEMP TABLE cc_queues(id text,enabled boolean,active boolean);
    CREATE TEMP TABLE cc_queue_channels(queue_id text,channel text,enabled boolean);
    CREATE TEMP TABLE cc_widgets(id int,published_revision_id int,enabled boolean);
    CREATE TEMP TABLE cc_widget_revisions(id int,widget_id int,state text,config jsonb);
    INSERT INTO cc_queues VALUES ('one',true,true),('two',false,true);
    INSERT INTO cc_queue_channels VALUES ('one','video',true),('two','sms',true);
    INSERT INTO cc_widgets VALUES (1,1,true),(2,2,false);
    INSERT INTO cc_widget_revisions VALUES (1,1,'published','{"channels":{"voice":{"enabled":true},"video":{"enabled":true}}}'),
    (2,2,'published','{"channels":{"messaging":{"enabled":true}}}'),
    (3,1,'draft','{"channels":{"messaging":{"enabled":true}}}');`);
      assert.deepEqual((await channelStatus(db)).sort(), [
        "video",
        "voice",
        "widget-video",
        "widget-voice",
      ]);
      for (const scope of ["supervisor", "admin"]) {
        await db.query(
          "INSERT INTO cc_dashboard_layouts(user_id,layout,workspace) VALUES ('u',$1,$2)",
          [JSON.stringify(defaultDashboard(scope)), scope],
        );
      }
      assert.equal(
        (await db.query("SELECT * FROM cc_dashboard_layouts WHERE user_id='u'"))
          .rowCount,
        3,
      );
      assert.equal(
        (await db.query("SELECT * FROM cc_dashboard_layouts WHERE user_id='v'"))
          .rowCount,
        0,
      );
      assert.deepEqual(
        (
          await db.query(
            "SELECT layout FROM cc_dashboard_layouts WHERE user_id='u' AND workspace='agent'",
          )
        ).rows[0].layout,
        defaultDashboard(),
      );
    } finally {
      await db.query("ROLLBACK");
      await db.end();
    }
  },
);
