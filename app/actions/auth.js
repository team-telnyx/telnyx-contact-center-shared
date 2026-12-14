"use server";

import { requireMfa } from "@/lib/mfa/service.mjs";
import { authenticateUser } from "@/lib/auth";
import { PgDb } from "@/lib/pgdb";
import { signAccessToken, signRefreshToken, hashToken } from "@/lib/jwt";
import { createUserTelephonyCredentials } from "@/lib/telnyx-credentials";
import { authErrorPayload, authUserPayload, logAuthEvent, normalizeAuthEmail, REDACTED } from "@/lib/auth-logging.mjs";

export async function loginAction(prevState, formData) {
  const username = normalizeAuthEmail(formData.get("username"));
  const password = (formData.get("password") || "").toString();
  logAuthEvent("info", "signin_attempt", { method: "credentials", email: username });
  const user = await authenticateUser(username, password);
  if (!user || user.active === false || (!user.verified && user.auth_strategy === "local")) {
    logAuthEvent("warn", "signin_failed", { method: "credentials", email: username, reason: "invalid_credentials" });
    return { ok: false, error: "Invalid credentials" };
  }

  const step = await requireMfa(user, "action:password", formData.get("proof"));
  if (step) return { ok: false, ...step };

  // Check if user has telephony credentials, create if missing
  if (!user.telephony_credentials_id && !user.telephonyCredentialsId) {
    try {
      const credential = await createUserTelephonyCredentials({
        email: user.username || username,
        firstName: user.first_name || user.firstName || "",
        lastName: user.last_name || user.lastName || "",
      });

      if (credential) {
        // Update user with telephony credentials
        await PgDb.updateUserById(String(user.id || user._id), {
          telephonyCredentialsId: credential.id,
          telephonyUserName: credential.username || credential.sip_username,
        });
        logAuthEvent("info", "auth_telephony_credentials_created", {
          ...authUserPayload(user, username),
          credentialId: credential.id,
          source: "login_action",
        });
      }
    } catch (credErr) {
      logAuthEvent("warn", "auth_telephony_credentials_failed", {
        ...authUserPayload(user, username),
        source: "login_action",
        ...authErrorPayload(credErr),
      });
      // Continue login even if credential creation fails
    }
  }

  const accessToken = await signAccessToken(
    {
      sub: String(user.id || user._id),
      email: user.username,
      username: user.username,
    },
    "1d"
  );
  const refreshToken = await signRefreshToken(
    { sub: String(user.id || user._id), purpose: "refresh" },
    "30d"
  );
  await PgDb.updateUserById(String(user.id || user._id), {
    refresh_tokens: [{ refreshToken: await hashToken(refreshToken) }],
  });
  logAuthEvent("info", "signin_success", { method: "credentials", ...authUserPayload(user, username) });
  const { cookies } = await import("next/headers");
  (await cookies()).set({
    name: "session",
    value: accessToken,
    httpOnly: true,
    path: "/",
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 1,
  });
  (await cookies()).set({
    name: "refresh_token",
    value: refreshToken,
    httpOnly: true,
    path: "/",
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 30,
  });
  return { ok: true };
}

export async function forgotPasswordAction(formData) {
  const { requestPasswordReset } = await import("@/lib/password-reset");
  return requestPasswordReset(formData.get("username"), {
    source: "server_action",
  });
}
