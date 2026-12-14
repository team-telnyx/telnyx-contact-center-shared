import { requireMfa } from "@/lib/mfa/service.mjs";
import { MfaError } from "@/lib/mfa/verify.mjs";
import { reply, failure } from "@/lib/mfa/http.mjs";
import { NextResponse } from "next/server";
import { PgDb } from "@/lib/pgdb";
import {digest,passwordCredentials} from "@/lib/accounts/policy.mjs";
import {policyFor} from "@/lib/mfa/service.mjs";
import {notify} from "@/lib/email-notifications.js";
import { authErrorPayload, authUserPayload, logAuthEvent, normalizeAuthEmail } from "@/lib/auth-logging.mjs";

export async function POST(request) {
  try {
    const body = await request.json();
    const { token, password } = body;
    logAuthEvent("info", "password_reset_attempt", { resetToken: "[REDACTED]", source: "api" });

    if (!token || !password) {
      logAuthEvent("warn", "password_reset_failed", { reason: "missing_required_fields", resetToken: "[REDACTED]", source: "api" });
      return NextResponse.json(
        { success: false, error: "Missing required fields" },
        { status: 400 }
      );
    }

    const { getPostgresPool } = await import("@/lib/postgres.mjs");
    const pool = getPostgresPool();
    const result = await pool.query(
      "SELECT * FROM users WHERE reset_password_token IN ($1,$2) LIMIT 1",
      [/^[0-9a-f]{64}$/.test(token)?token:null,"sha256:"+digest(token)]
    );

    const user = result.rows?.[0];

    if (!user) {
      logAuthEvent("warn", "password_reset_failed", { reason: "invalid_or_expired_token", resetToken: "[REDACTED]", source: "api" });
      return NextResponse.json(
        { success: false, error: "Invalid or expired reset token" },
        { status: 400 }
      );
    }

    // Check if token has expired
    const tokenExpires = new Date(user.reset_password_token_expires);
    if (tokenExpires < new Date()) {
      logAuthEvent("warn", "password_reset_failed", { ...authUserPayload(user), reason: "expired_token", resetToken: "[REDACTED]", source: "api" });
      return NextResponse.json(
        { success: false, error: "Reset token has expired" },
        { status: 400 }
      );
    }

    if(!((await policyFor()).security?.emailReset??true))return reply({error:"Password reset unavailable."},403);
    const step = await requireMfa(user, "reset", body.proof);
    if (step) return reply(step, 403);

    const {hash,salt,iterations,previous}=await passwordCredentials(password,await policyFor(),user);
    // Update user password and clear reset token
    const changed = await pool.query(`UPDATE users SET hash=$1, salt=$2, iterations=$5,password_history=$6,credentials_changed_at=now(),
      reset_password_token=NULL, reset_password_token_expires=NULL, refresh_tokens='[]'::jsonb, updated_at=now()
      WHERE id=$3 AND reset_password_token=$4 AND reset_password_token_expires>now() AND active IS NOT FALSE`,
      [hash, salt, user.id, user.reset_password_token,iterations,JSON.stringify(previous)]);
    if (!changed.rowCount) return reply({ error: "Invalid or expired reset token" }, 400);

    if(user.email_verified_at)await notify("password",user.username,user.first_name,{});
    logAuthEvent("info", "password_reset_success", { ...authUserPayload(user), source: "api" });
    return NextResponse.json({
      success: true,
      message: "Password reset successful",
    });
  } catch (error) {
    if (error instanceof MfaError) return failure(error);
    logAuthEvent("error", "password_reset_failed", { reason: "server_error", source: "api", ...authErrorPayload(error) });
    return NextResponse.json(
      { success: false, error: "Server error" },
      { status: 500 }
    );
  }
}
