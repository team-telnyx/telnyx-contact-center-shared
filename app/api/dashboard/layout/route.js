import { withPermission } from "@/lib/authz/guard";
import { getPostgresPool } from "@/lib/postgres.mjs";
import {
  dashboardCardAvailable,
  defaultDashboard,
  parseDashboard,
} from "@/lib/contact-center/dashboard-layout.mjs";
import { readBody, reply } from "@/lib/mfa/http.mjs";

const options = { route: "/api/dashboard/layout" };

async function layout(request, context, { user, can }) {
  const scope = new URL(request.url).searchParams.get("scope") ?? "agent";
  const permissions = {
    agent: ["screen:agent.desktop.dashboard", ["reports:read", "agent:self"]],
    supervisor: ["screen:supervisor.monitor.dashboard", "reports:read"],
    admin: ["screen:admin.system.dashboard", "system_dashboard:read"],
  };
  if (!Object.hasOwn(permissions, scope))
    return reply({ error: "Invalid dashboard scope." }, 400);
  const [screen, read] = permissions[scope];
  if (!can(screen) || !can(read)) return reply({ error: "Forbidden" }, 403);
  const db = getPostgresPool();
  if (request.method !== "PUT") {
    const { rows } = await db.query(
      "SELECT layout FROM cc_dashboard_layouts WHERE user_id=$1 AND workspace=$2",
      [user.id, scope],
    );
    return reply({
      layout: parseDashboard(rows[0]?.layout, scope) ?? defaultDashboard(scope),
    });
  }
  const value = parseDashboard((await readBody(request))?.layout, scope);
  if (
    !value?.some((tab) =>
      tab.cards.some((card) => dashboardCardAvailable(scope, card.id, can)),
    )
  )
    return reply({ error: "Invalid dashboard layout." }, 400);
  await db.query(
    `INSERT INTO cc_dashboard_layouts(user_id,layout,workspace) VALUES($1,$2,$3)
    ON CONFLICT(user_id,workspace) DO UPDATE SET layout=excluded.layout`,
    [user.id, JSON.stringify(value), scope],
  );
  return reply({ layout: value });
}

export const GET = withPermission(
  ["reports:read", "agent:self", "system_dashboard:read"],
  layout,
  options,
);
export const PUT = withPermission(
  ["reports:read", "agent:self", "system_dashboard:read"],
  layout,
  options,
);
