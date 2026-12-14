import {googleAccess,googleRegistration} from "@/lib/accounts/onboarding.mjs";
import { authenticateUser as authenticateLocal } from "@/lib/auth";
import { cookies } from "next/headers";
import { requireMfa, consumeProof } from "@/lib/mfa/service.mjs";
import NextAuth from "next-auth";
import { consumeDesktopAuth } from "@/lib/desktop-auth.mjs";
import Google from "next-auth/providers/google";
import GitHub from "next-auth/providers/github";
import Facebook from "next-auth/providers/facebook";
import Credentials from "next-auth/providers/credentials";
import { PostgresNextAuthAdapter } from "@/lib/nextauth-pg-adapter";
import { PgDb } from "@/lib/pgdb";

import { getPostgresPool } from "@/lib/postgres.mjs";
import { createUserTelephonyCredentials } from "@/lib/telnyx-credentials";
import { authErrorPayload, authUserPayload, logAuthEvent, normalizeAuthEmail } from "@/lib/auth-logging.mjs";
import {
  completeTrackedLogout,
  openTrackedAuthSession,
} from "@/lib/auth-session-tracking.mjs";
import { authzSnapshotFor } from "@/lib/authz/page-access-server.mjs";

async function voiceProvisioningEnabled(userId) {
  const result = await getPostgresPool().query(
    "SELECT enabled FROM cc_agent_channel_policies WHERE agent_id=$1 AND channel='voice'",[userId]);
  return result.rows[0]?.enabled !== false;
}

export const authOptions = {
  adapter: PostgresNextAuthAdapter(),
  session: { strategy: "jwt" },
  pages: { signIn: "/signin", error: "/signin" },
  trustHost: true,
  // debug: process.env.NODE_ENV !== "production",
  providers: [
    Credentials({
      id: "desktop", name: "Desktop browser sign-in", credentials: {},
      async authorize(creds) {
        const id = await consumeDesktopAuth(getPostgresPool(), creds?.requestId, creds?.verifier, creds?.authorizationCode);
        if (!id) return null;
        const user = await PgDb.findUserById(id);
        if (!user || user.active === false) return null;
        return { id: String(user.id), email: user.username, name: [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username };
      },
    }),
    Credentials({
      id: "mfa", name: "One-time verification", credentials: {},
      async authorize(creds) {
        try {
          const { user, provider } = await consumeProof(creds?.proof, "web");
          return { id: user.id, email: user.username, name: [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username, primaryProvider: provider };
        } catch { return null; }
      },
    }),
    Google({
      clientId: process.env.GOOGLE_ID,
      clientSecret: process.env.GOOGLE_SECRET,
    }),
    GitHub({
      clientId: process.env.GITHUB_ID,
      clientSecret: process.env.GITHUB_SECRET,
    }),
    Facebook({
      clientId: process.env.FACEBOOK_ID,
      clientSecret: process.env.FACEBOOK_SECRET,
    }),
    Credentials({
      name: "Credentials",
      credentials: {
        username: { label: "Email", type: "text" },
        password: { label: "Password", type: "password" },
      },
      async authorize(creds) {
        const username = normalizeAuthEmail(creds?.username);
        const password = (creds?.password || "").toString();
        logAuthEvent("info", "signin_attempt", { method: "nextauth_credentials", email: username, source: "nextauth" });
        if (!username || !password) {
          await logAuthEvent("warn", "signin_failed", { method: "nextauth_credentials", email: username, source: "nextauth", reason: "missing_required_fields" });
          return null;
        }
        const user = await authenticateLocal(username,password);
        if (user && user.active !== false) {
          // Check if account is verified
          if (!user.verified && user.auth_strategy === "local") {
            await logAuthEvent("warn", "signin_failed", { method: "nextauth_credentials", source: "nextauth", reason: "account_not_verified", ...authUserPayload(user, username) });
            throw new Error(
              "Please verify your email address before signing in"
            );
          }

          // Provisioning runs in jwt only after the signIn callback completes MFA.
          return {
            id: String(user.id),
            email: user.username,
            name:
              [
                user.first_name || user.firstName,
                user.last_name || user.lastName,
              ]
                .filter(Boolean)
                .join(" ") || user.username,
          };
        }
        await logAuthEvent("warn", "signin_failed", { method: "nextauth_credentials", email: username, source: "nextauth", reason: "invalid_credentials" });
        return null;
      },
    }),
  ],
  callbacks: {
    async redirect({ url, baseUrl }) {
      try {
        // If url is provided and it's a relative path, use the current origin
        if (url && url.startsWith("/")) {
          // NEXTAUTH_URL is the deployment's own public URL and must match it,
          // so it is the right base behind a tunnel or proxy too. The previous
          // version special-cased one demo hostname with a substring test,
          // which both hard-coded an environment into product code and
          // accepted any host merely containing that name.
          const redirectBase = process.env.NEXTAUTH_URL || baseUrl;
          return `${redirectBase}${url}`;
        }

        // If url is absolute, validate it's from the same origin
        if (url) {
          const u = new URL(url);
          const currentOrigin = process.env.NEXTAUTH_URL || baseUrl;
          const currentUrl = new URL(currentOrigin);

          // If it's the same origin, allow it
          if (u.origin === currentUrl.origin) {
            return url;
          }
        }

        // Default to home page
        const defaultUrl = process.env.NEXTAUTH_URL || baseUrl;
        return `${defaultUrl}/`;
      } catch (_) {}
      return `${baseUrl}/`;
    },
    async signIn({ user, account, profile }) {
      try {
        // All web providers must reject disabled app accounts before profile
        // updates, provisioning, account linking or JWT/session creation.
        const signInEmail = normalizeAuthEmail(user?.email || profile?.email);
        let signInUser = signInEmail
          ? await PgDb.findUserByUsername(signInEmail)
          : account?.provider === "credentials" && user?.id
            ? await PgDb.findUserById(user.id)
            : null;
        if (signInUser?.active === false || signInUser?.account_stage && signInUser.account_stage!=="ready") return false;
        if (["github","facebook"].includes(account?.provider)) {
          if (!signInUser?.verified || signInUser.account_stage && !signInUser.email_verified_at) return false;
        } else if(!["google","desktop","mfa","credentials"].includes(account?.provider))return false;
        // Track login activity (deferred to session callback where we have user ID)
        // We'll track it in the session callback instead

        if (account?.provider === "google") {
          logAuthEvent("info", "signin_attempt", { method: "google", source: "nextauth" });
          const email = String(
            user?.email || profile?.email || ""
          ).toLowerCase();
          if (email) {
            await googleAccess(email,profile);
            let existing = await PgDb.findUserByUsername(email);
            if(!existing){
              logAuthEvent("info","signup_attempt",{method:"google"});
              const result=await googleRegistration(email,profile).catch(()=>null);
              if(!result){logAuthEvent("warn","signup_failed",{method:"google"});return false}
              if(result.state==="approval")return "/signin?approval=pending";
              existing=await PgDb.findUserByUsername(email);
              logAuthEvent("info","signup_success",{method:"google"});
            }
            if(!existing?.verified||existing.active===false||existing.account_stage&& !existing.email_verified_at)return false;
            signInUser = existing;
          }
        }

        // Desktop grants are redeemed only after a full browser sign-in.
        if (account?.provider !== "desktop" && account?.provider !== "mfa") {
          if (!signInUser) return false;
          const step = await requireMfa(signInUser, "web:" + account.provider);
          if (step) {
            (await cookies()).set("cc-mfa", step.challenge, {
              httpOnly: true, sameSite: "lax", path: "/api/auth/mfa", maxAge: 600,
              secure: process.env.NODE_ENV === "production",
            });
            return new URL("/signin?mfa=1", process.env.NEXTAUTH_URL || "http://localhost:3000").href;
          }
        }
        logAuthEvent("info", "signin_success", { method: account.provider, source: "nextauth", userId: signInUser?.id });
      } catch (error) {
        logAuthEvent("warn", "signin_failed", { method: account?.provider, source: "nextauth", reason: "user_lookup_failed", ...authErrorPayload(error) });
        return false;
      }
      return true;
    },
    async jwt({ token, user, account, profile, trigger }) {
      if (account && user) {
        token.authIssued=Date.now();
        token.authProvider = account.provider === "mfa" ? user.primaryProvider : account.provider;
        token.authenticatedAt = Date.now();
      }
      // For OAuth providers (especially Google), always use the app's users table ID
      // not the NextAuth auth_users table ID
      if (account?.provider === "google" && profile?.email) {
        try {
          const email = String(profile.email).toLowerCase();
          const existing = await PgDb.findUserByUsername(email);
          if (existing?.active === false) return null;
          if (existing) {
            // Always use the app's users table ID for Google OAuth
            token.id = String(existing.id);
            token.email = existing.username || token.email;
            token.setupCompleted = existing.setup_completed ?? false;
            if (profile.picture) token.picture = profile.picture;
            logAuthEvent("info", "signin_success", { method: "google", source: "nextauth_jwt", ...authUserPayload(existing, profile.email) });
          }
        } catch (err) {
          logAuthEvent("warn", "signin_failed", { method: "google", source: "nextauth_jwt", reason: "user_lookup_failed", ...authErrorPayload(err) });
        }
      } else if (user) {
        // For credentials auth, use the user.id from the authorize function
        // which already returns the correct app users table ID
        if (user.id) {
          token.id = user.id;
        }
        token.email = user.email || token.email;
        token.picture = user.image || token.picture;
      }

      // Always fetch latest user data from database to ensure we have the correct ID
      if (token?.email) {
        try {
          const dbUser = await PgDb.findUserByUsername(token.email, { timeoutMillis: 5000 });
          if (!dbUser||dbUser.active === false||dbUser.account_stage&&dbUser.account_stage!=="ready") return null;
          if(dbUser?.credentials_changed_at&&Date.parse(dbUser.credentials_changed_at)>(token.authIssued||0))return null;

          if (dbUser) {
            // Ensure we're using the correct ID from the app's users table
            token.id = String(dbUser.id);
            token.setupCompleted = dbUser.setup_completed ?? false;

            // Screen grants snapshot for the proxy (RBAC Phase 3). Refreshed on
            // every session read and on `update()` after an `authz_changed` push;
            // server page authorization still resolves persisted permissions.
            try {
              token.authz = await authzSnapshotFor(dbUser);
            } catch (authzErr) {
              logAuthEvent("warn", "nextauth_jwt_authz_snapshot_failed", { email: token.email, source: "nextauth_jwt", ...authErrorPayload(authzErr) });
            }

            // Check if user has telephony credentials, create if missing
            if (
              !dbUser.telephony_credentials_id &&
              !dbUser.telephonyCredentialsId && await voiceProvisioningEnabled(dbUser.id)
            ) {
              try {
                const credential = await createUserTelephonyCredentials({
                  email: dbUser.username || token.email,
                  firstName: dbUser.first_name || dbUser.firstName || "",
                  lastName: dbUser.last_name || dbUser.lastName || "",
                });

                if (credential) {
                  // Update user with telephony credentials
                  await PgDb.updateUserById(dbUser.id, {
                    telephonyCredentialsId: credential.id,
                    telephonyUserName:
                      credential.username || credential.sip_username,
                  });
                  logAuthEvent("info", "auth_telephony_credentials_created", { ...authUserPayload(dbUser, token.email), credentialId: credential.id, source: "nextauth_jwt" });
                }
              } catch (credErr) {
                logAuthEvent("warn", "auth_telephony_credentials_failed", { ...authUserPayload(dbUser, token.email), source: "nextauth_jwt", ...authErrorPayload(credErr) });
                // Continue even if credential creation fails
              }
            }
          }
        } catch (err) {
          logAuthEvent("warn", "nextauth_jwt_user_lookup_failed", { email: token.email, source: "nextauth_jwt", ...authErrorPayload(err) });
          return null;
        }
      }

      // `user`/`account` are present only on the initial JWT creation. Track
      // the login here, once, and persist the opaque correlation id inside the
      // encrypted NextAuth JWT so signOut can close this exact session.
      if ((user || account) && token?.id && !token.authTrackingSessionId) {
        try {
          const trackedSession = await openTrackedAuthSession({
            userId: String(token.id),
            email: token.email,
            source: "nextauth_jwt",
          });
          if (trackedSession?.sessionToken) {
            token.authTrackingSessionId = trackedSession.sessionToken;
          }
        } catch (activityError) {
          logAuthEvent("warn", "signin_activity_log_failed", {
            userId: String(token.id),
            email: token.email,
            source: "nextauth_jwt",
            ...authErrorPayload(activityError),
          });
        }
      }

      return token;
    },
    async session({ session, token, trigger }) {
      session.authTrackingSessionId = token?.authTrackingSessionId || null;
      if (token?.id) {
        session.user.id = token.id;
      }
      if (token?.email) {
        session.user.email = token.email;
      }
      if (token?.picture && !session.user.image) {
        session.user.image = token.picture;
      }

      // Fetch user role from database with timeout protection
      // Always look up by email first to ensure we get the correct user ID from app's users table
      if (token?.email) {
        try {
          // Share one deadline between the primary lookup and its fallback.
          const lookupDeadline = Date.now() + 5000;
          let user = await PgDb.findUserByUsername(token.email, { timeoutMillis: 5000 });
          if (!user && token?.id) {
            const remaining = lookupDeadline - Date.now();
            if (remaining <= 0) throw new Error("Database query timeout");
            user = await PgDb.findUserById(token.id, { timeoutMillis: remaining });
          }
          if (user?.active === false) return null;

          if (user) {
            // Always use the ID from the app's users table, not from NextAuth's auth_users table
            session.user.id = String(user.id);
            session.user.roles = user.roles || ["agent"];
            session.user.username = user.username;
            session.user.firstName = user.first_name;
            session.user.lastName = user.last_name;
            session.user.setupCompleted = user.setup_completed || false;

            // Update token.id to ensure it's correct for future requests
            token.id = String(user.id);

            // Check if user has telephony credentials, create if missing
            if (
              !user.telephony_credentials_id &&
              !user.telephonyCredentialsId && await voiceProvisioningEnabled(user.id)
            ) {
              try {
                const credential = await createUserTelephonyCredentials({
                  email: user.username || token.email,
                  firstName: user.first_name || user.firstName || "",
                  lastName: user.last_name || user.lastName || "",
                });

                if (credential) {
                  // Update user with telephony credentials
                  await PgDb.updateUserById(user.id, {
                    telephonyCredentialsId: credential.id,
                    telephonyUserName:
                      credential.username || credential.sip_username,
                  });
                  logAuthEvent("info", "auth_telephony_credentials_created", { ...authUserPayload(user, token.email), credentialId: credential.id, source: "nextauth_session" });
                }
              } catch (credErr) {
                logAuthEvent("warn", "auth_telephony_credentials_failed", { ...authUserPayload(user, token.email), source: "nextauth_session", ...authErrorPayload(credErr) });
                // Continue even if credential creation fails
              }
            }
          }
        } catch (error) {
          logAuthEvent("warn", "nextauth_session_failed", { email: token.email, source: "nextauth_session", ...authErrorPayload(error) });
          // Return session with existing token data on error
          // This prevents the entire session from failing
        }
      } else if (token?.id) {
        // Fallback: if no email, try to find by ID
        try {
          const user = await PgDb.findUserById(token.id, { timeoutMillis: 5000 });
          if (user?.active === false) return null;

          if (user) {
            session.user.id = String(user.id);
            session.user.roles = user.roles || ["agent"];
            session.user.username = user.username;
            session.user.firstName = user.first_name;
            session.user.lastName = user.last_name;
            session.user.setupCompleted = user.setup_completed || false;
          }
        } catch (error) {
          logAuthEvent("warn", "nextauth_session_failed", { userId: token?.id ? String(token.id) : undefined, source: "nextauth_session", ...authErrorPayload(error) });
        }
      }

      return session;
    },
  },
  events: {
    async signOut({ token }) {
      try {
        const result = await completeTrackedLogout({
          userId: token?.id ? String(token.id) : null,
          email: token?.email || null,
          sessionToken: token?.authTrackingSessionId || null,
          source: "nextauth_signout",
        });
        if (token?.id && token?.authTrackingSessionId) {
          const { releaseAuthStations } = await import("@/lib/telephony/stations.mjs");
          await releaseAuthStations(getPostgresPool(), { id:String(token.id), authSessionId:token.authTrackingSessionId });
        }
        await logAuthEvent("info", "logout_success", {
          userId: result?.user?.id ? String(result.user.id) : undefined,
          source: "nextauth_signout",
          trackedSessionClosed: Boolean(result?.closed),
        });
      } catch (activityError) {
        await logAuthEvent("warn", "logout_activity_failed", {
          userId: token?.id ? String(token.id) : undefined,
          source: "nextauth_signout",
          ...authErrorPayload(activityError),
        });
      }
    },
  },
  secret: process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET,
};

const handler = NextAuth(authOptions);

export { handler as GET, handler as POST };
