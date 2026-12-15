import { withPermission } from "@/lib/authz/guard";
import { getPostgresPool } from "@/lib/postgres.mjs";
import {
  announcementInput,
  listAnnouncements,
  saveAnnouncement,
} from "@/lib/contact-center/home.mjs";
import { readBody, reply } from "@/lib/mfa/http.mjs";

const options = { route: "/api/home/announcements" };

async function list(request, context, { can }) {
  const manage = new URL(request.url).searchParams.has("manage");
  if (manage && !can("system_settings:update"))
    return reply({ error: "Forbidden" }, 403);
  return reply({ items: await listAnnouncements(getPostgresPool(), manage) });
}

async function save(request, context, { user }) {
  const item = announcementInput(await readBody(request));
  if (!item) return reply({ error: "Invalid announcement." }, 400);
  const result = await saveAnnouncement(getPostgresPool(), user.id, item);
  return result.rowCount
    ? reply({ ok: true })
    : reply(
        { error: "This announcement has changed. Refresh and retry." },
        409,
      );
}

export const GET = withPermission("authenticated", list, options);
export const POST = withPermission("system_settings:update", save, {
  ...options,
  webSessionOnly: true,
});
