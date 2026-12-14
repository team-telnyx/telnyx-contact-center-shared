import { agentInScope } from "@/lib/authz/scope.mjs";
import { privileged, readyForMfa } from "@/lib/accounts/policy.mjs";
import { userTask, resolveTasks } from "@/lib/accounts/tasks.mjs";
import { policyFor, requireMfa } from "@/lib/mfa/service.mjs";
import { reply } from "@/lib/mfa/http.mjs";
import { NextResponse } from "next/server";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { randomBytes } from "crypto";
import { withPermission } from "@/lib/authz/guard";
import { submitStoredInvitation } from "@/lib/email-notifications.js";

async function POST_handler(request, { params }, auth) {
  const resolvedParams = await params;
  const id = resolvedParams?.id;
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });

  const pool = getPostgresPool();
  if (!pool) return NextResponse.json({ error: "Server not ready" }, { status: 500 });

  if (!agentInScope(auth.scope, id)) return reply({ error: "User not found" }, 404);
  // Fetch the target user
  const userResult = await pool.query(
    "SELECT id, username, first_name, last_name, active, verified, hash, roles, mobile, account_stage, invite_status, invite_sent_at, invite_token, invite_token_expires FROM users WHERE id=$1 LIMIT 1",
    [id],
  );
  const targetUser = userResult.rows?.[0];
  if (!targetUser) return NextResponse.json({ error: "User not found" }, { status: 404 });

  if (targetUser.invite_status === "accepted")
    return NextResponse.json({ error: "Invitation already accepted" }, { status: 409 });

  if (
    !targetUser.username.includes("@") ||
    targetUser.hash ||
    targetUser.verified ||
    (targetUser.account_stage && !["inactive", "invited"].includes(targetUser.account_stage))
  )
    return reply({ error: "Invitation unavailable." }, 409);
  if (privileged(targetUser) && !auth.user.roles.includes("owner")) return reply({ error: "Forbidden" }, 403);
  if (!readyForMfa(await policyFor(pool), { ...targetUser, email_verified_at: true }))
    return reply({ error: "No supported sign-in method." }, 400);
  const step = await requireMfa(
    auth.user,
    "invite-user:" + id,
    (await request.json().catch(() => null))?.proof,
  );
  if (step) return reply(step, 403);
  // Generate invite token
  const inviteToken = randomBytes(32).toString("hex");
  const inviteExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days
  const sentAt = new Date();

  // Update user with invite token
  const updated = await pool.query(
    `UPDATE users SET
      invite_token=$1,
      invite_token_expires=$2,
      invite_sent_at=$3,
      invite_status='pending',
      updated_at=NOW()
    WHERE id=$4 AND hash IS NULL AND verified IS NOT TRUE AND username=$6 AND (account_stage IS NULL OR account_stage IN ('inactive','invited')) AND invite_token IS NOT DISTINCT FROM $5 AND invite_status IS DISTINCT FROM 'accepted'`,
    [
      inviteToken,
      inviteExpires.toISOString(),
      sentAt.toISOString(),
      id,
      targetUser.invite_token,
      targetUser.username,
    ],
  );

  if (!updated.rowCount)
    return NextResponse.json({ error: "Invitation changed. Refresh and retry." }, { status: 409 });
  if (!(await submitStoredInvitation(pool, targetUser, inviteToken))) {
    await userTask(pool, targetUser, "delivery", "Invitation delivery failed");
    return NextResponse.json(
      { error: "Could not send invitation. Check the Telnyx Email configuration." },
      { status: 502 },
    );
  }

  await resolveTasks(pool, "user", id, auth.user.id, "Invited", ["activation", "expired", "delivery"]);
  return NextResponse.json({ ok: true, sentAt: sentAt.toISOString() });
}

// Phase 2 migration: every export goes through the permission guard (the internal documentation).
export const POST = withPermission("users:invite", POST_handler, { route: "/api/admin/users/[id]/invite" });
