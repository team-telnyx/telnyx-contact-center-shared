import { pbkdf2, randomBytes, timingSafeEqual, createHash } from "crypto";
import { promisify } from "node:util";
import { passwordCredentials } from "./accounts/policy.mjs";
const derive = promisify(pbkdf2);
import { getPostgresPool } from "./postgres.mjs";
import { takeLimit, policyFor } from "./mfa/service.mjs";
import { userTask } from "./accounts/tasks.mjs";
import { PgDb } from "@/lib/pgdb";
import { authLogger, securityUserPayload } from "@/lib/security-logging.mjs";

export async function findUserByEmail(email) {
  if (!email) return null;
  // In our schema, username stores the email
  const user = await PgDb.findUserByUsername(String(email).toLowerCase());
  return user;
}

async function derivePassportHash(password, salt, iterations = 25000, keylen = 64, digest = "sha256") {
  return (await derive(password, salt, iterations, keylen, digest)).toString("hex");
}

export async function verifyUserPassword(user, plainPassword) {
  const storedHash = typeof user?.hash === "string" ? user.hash : null;
  const salt = typeof user?.salt === "string" ? user.salt : null;
  if (!storedHash || !salt) return false;
  const keylen = Buffer.from(storedHash, "hex").length || 64; // infer key length
  const iterations = typeof user?.iterations === "number" ? user.iterations : 25000;

  const digests = iterations >= 600000 ? ["sha256"] : ["sha256", "sha1"]; // try sha256 first, then sha1 for older data
  for (const digest of digests) {
    try {
      const derivedHex = await derivePassportHash(plainPassword, salt, iterations, keylen, digest);
      const a = Buffer.from(derivedHex, "hex");
      const b = Buffer.from(storedHash, "hex");
      if (a.length === b.length && timingSafeEqual(a, b)) return true;
    } catch (_) {
      // continue
    }
  }
  return false;
}

export async function createUser({ username, password, name }) {
  const { hash, salt, iterations } = await passwordCredentials(password, await policyFor(), {
    username,
    roles: ["agent"],
  });
  const id = await PgDb.upsertUserByUsername(username, {
    firstName: name || username,
    hash,
    salt,
    iterations,
  });
  return { _id: id, username, name };
}

export async function authenticateUser(username, password) {
  const loginId = (username || "").trim().toLowerCase();
  authLogger.info("local_auth_attempt_started", { email: loginId });
  if (!loginId || !password) return null;
  const user = await PgDb.findUserByUsername(loginId);
  if (!user) {
    authLogger.warn("local_auth_user_not_found", { email: loginId });
    return null;
  }
  authLogger.info("local_auth_user_found", { ...securityUserPayload(user, loginId) });
  const hashed = (typeof user.hash === "string" && user.hash) || null;
  if (!hashed) return null;
  if (
    user.active === false ||
    (user.account_stage && user.account_stage !== "ready") ||
    Date.parse(user.locked_until) > Date.now()
  )
    return null;
  const valid = await verifyUserPassword(user, password);
  const db = getPostgresPool();
  if (!valid && !(await takeLimit(db, "login:" + user.id, 9, 900))) {
    await db.query("UPDATE users SET locked_until=now()+interval '15 minutes' WHERE id=$1", [user.id]);
    await userTask(db, user, "locked", "Account locked", true);
  }
  if (valid)
    await db.query("DELETE FROM cc_mfa_limits WHERE bucket=$1", [
      createHash("sha256")
        .update("login:" + user.id)
        .digest("hex"),
    ]);
  if (valid && (user.iterations || 25000) < 600000) {
    const salt = randomBytes(32).toString("hex");
    const hash = await derivePassportHash(password, salt, 600000);
    if (
      !(
        await db.query("UPDATE users SET hash=$1,salt=$2,iterations=600000 WHERE id=$3 AND hash=$4", [
          hash,
          salt,
          user.id,
          user.hash,
        ])
      ).rowCount
    )
      return null;
    Object.assign(user, { hash, salt, iterations: 600000 });
  }
  authLogger.info("local_auth_password_checked", { ...securityUserPayload(user, loginId), valid });
  if (!valid) {
    authLogger.warn("local_auth_failed", { ...securityUserPayload(user, loginId) });
    return null;
  }
  authLogger.info("local_auth_succeeded", { ...securityUserPayload(user, loginId), valid });
  return user;
}
