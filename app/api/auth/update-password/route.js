import { requireMfa } from "@/lib/mfa/service.mjs";
import { MfaError } from "@/lib/mfa/verify.mjs";
import { reply, failure } from "@/lib/mfa/http.mjs";
import { NextResponse } from "next/server";
import { PgDb } from "@/lib/pgdb";
import { verifyUserPassword } from "@/lib/auth";
import {passwordCredentials} from "@/lib/accounts/policy.mjs";
import {policyFor} from "@/lib/mfa/service.mjs";
import {notify} from "@/lib/email-notifications.js";
import { authErrorPayload, authUserPayload, logAuthEvent } from "@/lib/auth-logging.mjs";
import { withPermission } from "@/lib/authz/guard";

async function POST_handler(request, _context, authz) {
  try {
    const email = authz.user.username;
    logAuthEvent("info", "password_change_attempt", { email, source: "api" });
    const body = await request.json();
    const { currentPassword, newPassword } = body;

    if (typeof newPassword !== "string" || (currentPassword != null && typeof currentPassword !== "string")) {
      return NextResponse.json({ success: false, error: "Invalid password fields" }, { status: 400 });
    }

    // Find user
    const user = await PgDb.findUserById(String(authz.user.id));
    if (!user) {
      logAuthEvent("warn", "password_change_failed", { email: email, reason: "user_not_found", source: "api" });
      return NextResponse.json(
        { success: false, error: "User not found" },
        { status: 404 }
      );
    }

    // If user has a password (credentials auth), verify current password
    if (user.hash && user.salt) {
      if (!currentPassword) {
        logAuthEvent("warn", "password_change_failed", { ...authUserPayload(user, email), reason: "missing_current_password", source: "api" });
        return NextResponse.json(
          { success: false, error: "Current password is required" },
          { status: 400 }
        );
      }

      const isValid = await verifyUserPassword(user, currentPassword);
      if (!isValid) {
        logAuthEvent("warn", "password_change_failed", { ...authUserPayload(user, email), reason: "invalid_current_password", source: "api" });
        return NextResponse.json(
          { success: false, error: "Current password is incorrect" },
          { status: 400 }
        );
      }
    }

    const step = await requireMfa(user, "password", body.proof);
    if (step) return reply(step, 403);

    const {hash,salt,iterations,previous}=await passwordCredentials(newPassword,await policyFor(),user);
    // Update user password
    await PgDb.updateUserById(user.id, {
      hash,
      salt,
      iterations,password_history:JSON.stringify(previous),credentials_changed_at:new Date().toISOString(),refresh_tokens:[],
      reset_password_token: null,
      reset_password_token_expires: null,
    });

    if(user.email_verified_at)await notify("password",user.username,user.first_name,{});
    logAuthEvent("info", "password_change_success", { ...authUserPayload(user, email), source: "api" });
    return NextResponse.json({
      success: true,
      message: "Password updated successfully",
    });
  } catch (error) {
    if (error instanceof MfaError) return failure(error);
    logAuthEvent("error", "password_change_failed", { reason: "server_error", source: "api", ...authErrorPayload(error) });
    return NextResponse.json(
      { success: false, error: "Server error" },
      { status: 500 }
    );
  }
}

// Phase 2 migration: every export goes through the permission guard (the internal documentation).
export const POST = withPermission("authenticated", POST_handler, { route: "/api/auth/update-password" });
