export const dashboardTabs = {
  overview: "Overview",
  interactions: "Interactions",
  service: "Service level",
  schedule: "Schedule",
};

export const dashboardCards = {
  handlingTime: ["Average handling time", "KPI"],
  talkTime: ["Total talk time", "KPI"],
  wrapup: ["Wrap-up codes by channel", "Table", "Bars"],
  closed: ["Closed interactions", "KPI", "Line"],
  mix: ["Closed by channel", "Donut", "Bars", "Table"],
  trend: ["Closed over time", "Columns", "Line", "Table"],
  sla: ["Service level", "Gauge", "KPI"],
  working: ["Working now", "List", "KPI"],
  schedule: ["Published schedules", "Timeline", "List"],
  received: ["Received interactions", "KPI", "Line"],
  queues: ["Queue participation", "Bars", "Table"],
  slaChannels: ["SLA by channel", "Bars", "Table"],
  active: ["Handling now", "KPI"],
  waiting: ["Waiting now", "KPI"],
  shift: ["Current shift", "Timeline", "List"],
  channels: ["Channel performance", "Table"],
  workforce: ["My workforce time", "KPI"],
  slaDetails: ["Service-level detail and trend", "Table"],
};

const agentDefaults = {
  overview: ["closed", "working", "mix", "trend", "sla"],
  interactions: [
    "received",
    "active",
    "waiting",
    "closed",
    "channels",
    "queues",
  ],
  service: ["sla", "slaChannels", "slaDetails"],
  schedule: ["shift", "schedule", "workforce"],
};

const sharedGroups = {
  overview: [
    "closed",
    "received",
    "active",
    "waiting",
    "handlingTime",
    "talkTime",
  ],
  interactions: ["mix", "trend", "queues", "channels", "wrapup"],
  service: ["sla", "slaChannels", "slaDetails"],
};
export const dashboardCatalogs = {
  agent: {
    tabs: dashboardTabs,
    cards: dashboardCards,
    groups: {
      ...sharedGroups,
      overview: [...sharedGroups.overview, "working"],
      schedule: ["schedule", "shift", "workforce"],
    },
    defaults: agentDefaults,
  },
  supervisor: {
    tabs: {
      overview: "Overview",
      interactions: "Interactions",
      service: "Service level",
      team: "Team",
    },
    cards: {
      ...Object.fromEntries(
        Object.values(sharedGroups)
          .flat()
          .map((id) => [id, dashboardCards[id]]),
      ),
      received: ["Received interactions", "KPI"],
      capacity: ["Workforce capacity", "Gauge"],
      breaches: ["SLA attention", "Table"],
      agents: ["Agent participation", "Table"],
      abandoned: ["Abandoned interactions", "KPI"],
      failed: ["Failed interactions", "KPI"],
      channelTrend: ["Closed by channel over time", "Columns"],
    },
    groups: {
      ...sharedGroups,
      interactions: [
        ...sharedGroups.interactions,
        "abandoned",
        "failed",
        "channelTrend",
      ],
      service: [...sharedGroups.service, "breaches"],
      team: ["capacity", "agents"],
    },
    defaults: {
      overview: [
        "received",
        "closed",
        "waiting",
        "active",
        "channelTrend",
        "sla",
        "capacity",
      ],
      interactions: [
        "handlingTime",
        "talkTime",
        "channels",
        "queues",
        "wrapup",
      ],
      service: ["sla", "slaChannels", "slaDetails", "breaches"],
      team: ["capacity", "agents"],
    },
  },
  admin: {
    tabs: {
      overview: "Overview",
      inventory: "Inventory",
      connections: "Connections",
      activity: "Activity",
    },
    cards: {
      users: ["Users", "KPI"],
      queues: ["Queues", "KPI"],
      numbers: ["Numbers", "KPI"],
      assistants: ["AI Assistants", "KPI"],
      flows: ["Call & App Flows", "KPI"],
      skills: ["Skills", "KPI"],
      database: ["Primary database", "Status"],
      telnyx: ["Telnyx account", "Status"],
      application: ["Application API", "Status"],
      traffic: ["Platform activity", "Line", "Columns"],
      roles: ["Role distribution", "Bars", "Table"],
      events: ["Recent platform activity", "List"],
    },
    groups: {
      overview: ["users", "queues", "traffic"],
      inventory: ["numbers", "assistants", "flows", "skills", "roles"],
      connections: ["database", "telnyx", "application"],
      activity: ["events"],
    },
    defaults: {
      overview: ["users", "queues", "traffic", "roles"],
      inventory: [
        "users",
        "queues",
        "numbers",
        "assistants",
        "flows",
        "skills",
        "roles",
      ],
      connections: ["database", "telnyx", "application"],
      activity: ["traffic", "events"],
    },
  },
};

export function dashboardCard(
  id,
  width = "half",
  format = dashboardCards[id][1],
) {
  return { id, width, format };
}

export function defaultDashboard(scope = "agent") {
  const { cards, defaults } = dashboardCatalogs[scope];
  return Object.entries(defaults).map(([id, keys]) => ({
    id,
    cards: keys.map((key) =>
      dashboardCard(
        key,
        [
          "channels",
          "slaDetails",
          "workforce",
          "schedule",
          "shift",
          "queues",
          "agents",
          "breaches",
          "wrapup",
          "channelTrend",
          "events",
          "traffic",
        ].includes(key) && !(scope === "admin" && key === "queues")
          ? "full"
          : "half",
        key === "queues" && scope !== "admin" ? "Table" : cards[key][1],
      ),
    ),
  }));
}

export function dashboardCardAvailable(scope, id, can) {
  return (
    scope !== "agent" ||
    !["shift", "schedule"].includes(id) ||
    can("workforce:self")
  );
}

export const maxDashboardTabs = 20;
export const maxTabName = 48;
export function validTabName(name) {
  return (
    typeof name === "string" &&
    name.trim().length > 0 &&
    name.length <= maxTabName &&
    !/\p{Cc}/u.test(name)
  );
}

export function removeDashboardTab(layout, id) {
  return layout.length <= 1 ? layout : layout.filter((row) => row.id !== id);
}

// Rebuild the value from the catalog. Never persist arbitrary client properties.
export function parseDashboard(value, scope = "agent") {
  if (!Object.hasOwn(dashboardCatalogs, scope)) return null;
  const { tabs: dashboardTabs, cards: dashboardCards } =
    dashboardCatalogs[scope];
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > maxDashboardTabs
  )
    return null;
  const names = new Set();
  const tabs = new Set(),
    result = [];
  for (const tab of value) {
    if (
      typeof tab?.id !== "string" ||
      (!Object.hasOwn(dashboardTabs, tab.id) &&
        (!/^custom-[a-f0-9]{32}$/.test(tab.id) || !tab.name)) ||
      (Object.hasOwn(tab, "name") && !validTabName(tab.name)) ||
      tabs.has(tab.id) ||
      !Array.isArray(tab.cards) ||
      tab.cards.length > Object.keys(dashboardCards).length
    )
      return null;
    const name = tab.name?.trim();
    const key = (name ?? dashboardTabs[tab.id]).normalize().toLowerCase();
    if (names.has(key)) return null;
    names.add(key);
    tabs.add(tab.id);
    const cards = [];
    for (const card of tab.cards) {
      if (
        typeof card?.id !== "string" ||
        !Object.hasOwn(dashboardCards, card.id) ||
        cards.some((c) => c.id === card.id) ||
        !["half", "full"].includes(card.width) ||
        !dashboardCards[card.id].slice(1).includes(card.format)
      )
        return null;
      cards.push(dashboardCard(card.id, card.width, card.format));
    }
    result.push({ id: tab.id, ...(name ? { name } : {}), cards });
  }
  return result.some((tab) => tab.cards.length) ? result : null;
}

export function reorder(items, from, to) {
  if (
    from < 0 ||
    from >= items.length ||
    to < 0 ||
    to >= items.length ||
    from === to
  )
    return items;
  const result = items.slice();
  result.splice(to, 0, ...result.splice(from, 1));
  return result;
}
