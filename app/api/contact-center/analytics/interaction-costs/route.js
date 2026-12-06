import { NextResponse } from "next/server";
import { withPermission } from "@/lib/authz/guard";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { readInteractionCosts } from "@/lib/interaction-costs/report.mjs";

export const dynamic = "force-dynamic";
const reply = (body, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
async function getCosts(request, _context, authz) {
  if (!authz.can("screen:supervisor.analytics.interaction-costs"))
    return reply({ error: "Forbidden" }, 403);
  const pool = getPostgresPool();
  if (!pool) return reply({ error: "Service unavailable" }, 503);
  try {
    return reply(
      await readInteractionCosts(
        pool,
        new URL(request.url).searchParams,
        authz.scope,
      ),
    );
  } catch (error) {
    return reply(
      { error: error.status ? error.message : "Interaction costs unavailable" },
      error.status || 500,
    );
  }
}
export const GET = withPermission("reports:read", getCosts, {
  route: "/api/contact-center/analytics/interaction-costs",
});
