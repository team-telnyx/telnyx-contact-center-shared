import { NextResponse } from "next/server";
import { withPermission } from "@/lib/authz/guard";
import { resolveScope } from "@/lib/authz/scope.mjs";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { readJourneyCosts } from "@/lib/contact-center/customer-journey-costs.mjs";

export const dynamic = "force-dynamic";

async function GET_handler(request, context, authz) {
  const send = (body, status = 200) =>
    NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
  if (!authz.can("reports:read")) return send({ error: "Forbidden" }, 403);
  const db = getPostgresPool();
  if (!db) return send({ error: "Service unavailable" }, 503);
  const { id } = await context.params;
  try {
    const scopes = [authz.scope, await resolveScope(db, authz.user, authz.access, "reports:read")];
    return send(await readJourneyCosts(db, "work-" + id, scopes, request.signal));
  } catch (error) {
    return send({ error: error.status ? error.message : "Billing service unavailable" }, error.status || 502);
  }
}

export const GET = withPermission("interactions_history:read", GET_handler, {
  route: "/api/contact-center/interactions/[id]/costs",
});
