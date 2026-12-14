import { sendingDomains, mailReady, options } from "@/lib/accounts/policy.mjs";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { notify } from "@/lib/email-notifications.js";
import { withPermission } from "@/lib/authz/guard";
import { policyFor, savePolicy, publicPolicy } from "@/lib/mfa/service.mjs";
import { failure, readBody, reply } from "@/lib/mfa/http.mjs";

async function GET_handler() {
  try {
    const p = await policyFor(),
      db = getPostgresPool();
    const domains = await sendingDomains(db).catch(() => null);
    return reply({
      ...publicPolicy(p),
      domains,
      mail: await mailReady(db, options(p)),
      phoneReady: !!process.env.TELNYX_API_KEY,
      googleReady: !!(process.env.GOOGLE_ID && process.env.GOOGLE_SECRET),
    });
  } catch (error) {
    return failure(error);
  }
}

async function PUT_handler(request, context, { user }) {
  try {
    const body = await readBody(request);
    if (body.test) {
      if (!user.username.includes("@")) return reply({ error: "Add an email address first." }, 400);
      const test = await notify("test", user.username, user.first_name, {});
      return reply(test, test.success ? 200 : 502);
    }
    const result = await savePolicy(user, body);
    return reply(result, result.mfaRequired ? 403 : 200);
  } catch (error) {
    return failure(error);
  }
}

export const GET = withPermission("system_settings:read", GET_handler, {
  route: "/api/admin/system-settings/mfa",
});
export const PUT = withPermission("system_settings:update", PUT_handler, {
  route: "/api/admin/system-settings/mfa",
});
