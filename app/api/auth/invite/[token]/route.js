import { resolveTasks } from "@/lib/accounts/tasks.mjs";
import { requireMfa } from "@/lib/mfa/service.mjs";
import { MfaError } from "@/lib/mfa/verify.mjs";
import { reply, failure } from "@/lib/mfa/http.mjs";
import { NextResponse } from "next/server";
import { passwordCredentials, passwordMinimum } from "@/lib/accounts/policy.mjs";
import {policyFor} from "@/lib/mfa/service.mjs";
import {notify} from "@/lib/email-notifications.js";
import { authErrorPayload, authUserPayload, logAuthEvent, normalizeAuthEmail } from "@/lib/auth-logging.mjs";

export async function GET(request, { params }) {
  try {
    const resolvedParams = await params;
    const token = resolvedParams?.token;
    logAuthEvent("info", "invite_lookup_attempt", { inviteToken: "[REDACTED]", source: "api" });
    if (!token) {
      logAuthEvent("warn", "invite_lookup_failed", { reason: "missing_token", inviteToken: "[REDACTED]", source: "api" });
      return NextResponse.json({ valid: false, reason: "not_found" });
    }

    const { getPostgresPool } = await import("@/lib/postgres.mjs");
    const pool = getPostgresPool();
    if (!pool) {
      return NextResponse.json(
        { valid: false, reason: "server_error" },
        { status: 500 }
      );
    }

    const result = await pool.query(
      "SELECT id, first_name, last_name, username, roles, invite_status, invite_token_expires FROM users WHERE invite_token=$1 LIMIT 1",
      [token]
    );

    const user = result.rows?.[0];

    if (!user) {
      logAuthEvent("warn", "invite_lookup_failed", { reason: "not_found", inviteToken: "[REDACTED]", source: "api" });
      return NextResponse.json({ valid: false, reason: "not_found" });
    }

    if (user.invite_status === "accepted") {
      return NextResponse.json({ valid: false, reason: "already_accepted" });
    }

    if (
      user.invite_token_expires &&
      new Date(user.invite_token_expires) < new Date()
    ) {
      return NextResponse.json({ valid: false, reason: "expired" });
    }

    logAuthEvent("info", "invite_lookup_success", { ...authUserPayload(user), source: "api" });
    return NextResponse.json({
      valid: true,
      minimum: passwordMinimum(await policyFor(pool), user),
      user: {
        firstName: user.first_name,
        lastName: user.last_name,
        email: user.username,
      },
    });
  } catch (error) {
    logAuthEvent("error", "invite_lookup_failed", { reason: "server_error", source: "api", ...authErrorPayload(error) });
    return NextResponse.json(
      { valid: false, reason: "server_error" },
      { status: 500 }
    );
  }
}

export async function POST(request, { params }) {
  try {
    const resolvedParams = await params;
    const token = resolvedParams?.token;
    logAuthEvent("info", "invite_accept_attempt", { inviteToken: "[REDACTED]", source: "api" });
    if (!token) {
      logAuthEvent("warn", "invite_accept_failed", { reason: "missing_token", inviteToken: "[REDACTED]", source: "api" });
      return NextResponse.json(
        { ok: false, error: "Invalid token" },
        { status: 400 }
      );
    }

    const body = await request.json();
    const { password } = body;

    if (!password) {
      logAuthEvent("warn", "invite_accept_failed", { reason: "missing_password", inviteToken: "[REDACTED]", source: "api" });
      return NextResponse.json(
        { ok: false, error: "Password is required" },
        { status: 400 }
      );
    }

    const { getPostgresPool } = await import("@/lib/postgres.mjs");
    const pool = getPostgresPool();
    if (!pool) {
      logAuthEvent("error", "invite_accept_failed", { reason: "server_not_ready", source: "api" });
      return NextResponse.json(
        { ok: false, error: "Server not ready" },
        { status: 500 }
      );
    }

    const result = await pool.query(
      "SELECT * FROM users WHERE invite_token=$1 LIMIT 1",
      [token]
    );

    const user = result.rows?.[0];

    if (!user) {
      logAuthEvent("warn", "invite_accept_failed", { reason: "invalid_or_expired", inviteToken: "[REDACTED]", source: "api" });
      return NextResponse.json(
        { ok: false, error: "Invalid or expired invitation link" },
        { status: 400 }
      );
    }

    if (user.invite_status === "accepted") {
      return NextResponse.json(
        { ok: false, error: "This invitation has already been used" },
        { status: 400 }
      );
    }

    if (
      user.invite_token_expires &&
      new Date(user.invite_token_expires) < new Date()
    ) {
      return NextResponse.json(
        { ok: false, error: "This invitation has expired" },
        { status: 400 }
      );
    }

    const step = await requireMfa(user, "invite", body.proof);
    if (step) return reply(step, 403);

    const {hash,salt,iterations,previous}=await passwordCredentials(password,await policyFor(),user);
    // Update user: set password, accept invite, activate, verify email
    const changed = await pool.query(
      `UPDATE users SET
        hash=$1,
        salt=$2,
        iterations=$3,
        invite_status='accepted', email_verified_at=now(), account_stage='ready',password_history=$6,
        invite_accepted_at=NOW(),
        invite_token=NULL,
        invite_token_expires=NULL,
        verified=true,
        active=true,
        updated_at=NOW()
      WHERE id=$4 AND invite_token=$5 AND invite_token_expires>now()`,
      [hash, salt, iterations, user.id, token,JSON.stringify(previous)]
    );
    if (!changed.rowCount) return reply({ error: "Invitation expired." }, 400);

    await pool.query("DELETE FROM cc_activation_grants WHERE actor=$1",[user.id]);
    await resolveTasks(pool,"user",user.id,user.id,"Completed",["activation","expired","delivery"]);
    logAuthEvent("info", "invite_accept_success", { userId: String(user.id), source: "api" });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof MfaError) return failure(error);
    logAuthEvent("error", "invite_accept_failed", { reason: "server_error", source: "api", ...authErrorPayload(error) });
    return NextResponse.json(
      { ok: false, error: "Server error" },
      { status: 500 }
    );
  }
}
