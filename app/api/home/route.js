import { withPermission } from "@/lib/authz/guard";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { channelStatus } from "@/lib/contact-center/home.mjs";
import { reply } from "@/lib/mfa/http.mjs";

async function status() {
  return reply({ channels: await channelStatus(getPostgresPool()) });
}
export const GET = withPermission("authenticated", status, {
  route: "/api/home",
});
