import { withPermission } from "@/lib/authz/guard";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { transact, policyFor, requireMfa } from "@/lib/mfa/service.mjs";
import { readBody, reply, failure } from "@/lib/mfa/http.mjs";
import { check, digest, privileged } from "@/lib/accounts/policy.mjs";
import { issueGrant, revoke } from "@/lib/accounts/onboarding.mjs";
import { audit, expireRequests, resolveTasks, publishTask } from "@/lib/accounts/tasks.mjs";
import { notify } from "@/lib/email-notifications.js";
import { agentInScope, resolveScopeForKeys } from "@/lib/authz/scope.mjs";

async function requests(request, ctx, { scope }) {
  if (scope.restricted) return reply({ items: [] });
  const db = getPostgresPool();
  await expireRequests(db);
  return reply({
    items: (
      await db.query(
        "SELECT id,username,first_name,last_name,mobile,email_checked,mobile_checked,kind,created_at,expires FROM cc_registration_requests WHERE state='approval' AND expires>now() ORDER BY created_at",
      )
    ).rows,
  });
}
async function manage(request, ctx, auth) {
  try {
    const body = await readBody(request),
      { action, id, method, proof } = body,
      by = auth.user.id;
    const perm =
      action === "reject"
        ? "users:registration.reject"
        : action === "activate"
          ? "users:activation.manage"
          : "users:recovery.manage";
    check(auth.can(perm) && id && id !== by, "Forbidden", 403);
    const scope = await resolveScopeForKeys(getPostgresPool(), auth.user, auth.access, [perm]);
    check(action === "reject" ? !scope.restricted : agentInScope(scope, id), "Forbidden", 403);
    const step = await requireMfa(auth.user, "admin:" + digest(JSON.stringify([id, action, method])), proof);
    if (step) return reply(step, 403);
    const result = await transact(async (db) => {
      const p = await policyFor(db, "FOR SHARE");
      if (action === "reject") {
        const row = (
          await db.query(
            "UPDATE cc_registration_requests SET state='rejected',credentials=NULL,decided_by=$2,decided_at=now() WHERE id=$1 AND state='approval' AND expires>now() RETURNING *",
            [id, by],
          )
        ).rows[0];
        check(row, "Already reviewed or expired.", 409);
        await resolveTasks(db, "registration", id, by, "Rejected");
        await audit(db, by, id, "rejected");
        return { notice: row.email_checked && "rejected", row };
      }
      const u = (await db.query("SELECT * FROM users WHERE id=$1 FOR UPDATE", [id])).rows[0];
      check(
        u && (!privileged(u) || auth.user.roles.includes("owner")) && !u.roles.includes("owner"),
        "Forbidden",
        403,
      );
      if (action === "activate") {
        if (u.hash || u.active || u.verified || u.account_stage === "suspended") {
          check(auth.can("users:recovery.manage"), "Recovery permission required.", 403);
          const recoveryScope = await resolveScopeForKeys(db, auth.user, auth.access, [
            "users:recovery.manage",
          ]);
          check(agentInScope(recoveryScope, id), "Forbidden", 403);
        }
        return {
          grant: await issueGrant(db, p, u, method, by),
          row: u,
          notice: u.email_verified_at && "password",
        };
      }
      if (action === "unlock") {
        await db.query("UPDATE users SET locked_until=NULL WHERE id=$1", [id]);
        await db.query("DELETE FROM cc_mfa_limits WHERE bucket=$1", [digest("login:" + id)]);
        await resolveTasks(db, "user", id, by, "Unlocked", ["locked"]);
      } else if (action === "suspend" || action === "revoke" || action === "resetMfa") {
        await revoke(db, id);
        if (action === "suspend") {
          await db.query("DELETE FROM cc_activation_grants WHERE actor=$1", [id]);
          await db.query(
            "UPDATE users SET active=false,account_stage='suspended',invite_token=NULL,activation_token=NULL,invite_status='none' WHERE id=$1",
            [id],
          );
          await resolveTasks(db, "user", id, by, "Suspended");
        }
        if (action === "resetMfa") {
          await db.query("DELETE FROM cc_mfa_factors WHERE actor=$1", [id]);
          await db.query("DELETE FROM cc_recovery_codes WHERE actor=$1", [id]);
          await resolveTasks(db, "user", id, by, "MFA reset", ["mfa"]);
          const grant = await issueGrant(db, p, u, "code", by);
          await audit(db, by, id, action);
          return { row: u, notice: u.email_verified_at && "factor", grant };
        }
      } else check(false);
      await audit(db, by, id, action);
      return {};
    });
    if (result.notice) await notify(result.notice, result.row.username, result.row.first_name, {});
    return reply({ ok: true, grant: result.grant });
  } catch (e) {
    return failure(e);
  }
}
export const GET = withPermission("users:registration.review", requests, { route: "/api/admin/accounts" });
export const POST = withPermission(
  ["users:registration.reject", "users:activation.manage", "users:recovery.manage"],
  manage,
  { route: "/api/admin/accounts" },
);
