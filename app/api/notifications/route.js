import { withPermission } from "@/lib/authz/guard";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { feed } from "@/lib/accounts/tasks.mjs";
import { readBody, reply } from "@/lib/mfa/http.mjs";
async function list(request, context, auth) {
  return reply(
    await feed(getPostgresPool(), auth, null, new URL(request.url).searchParams.get("badge") === "1"),
  );
}
async function read(request, context, auth) {
  return reply(await feed(getPostgresPool(), auth, (await readBody(request)).id));
}
export const GET = withPermission("authenticated", list, { route: "/api/notifications" });
export const POST = withPermission("authenticated", read, { route: "/api/notifications" });
