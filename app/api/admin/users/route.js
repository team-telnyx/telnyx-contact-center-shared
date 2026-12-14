import {provisionAccount,usernameOK} from "@/lib/accounts/onboarding.mjs";
import {userTask} from "@/lib/accounts/tasks.mjs";
import {check,digest,needsMfa} from "@/lib/accounts/policy.mjs";
import {requireMfa,policyFor} from "@/lib/mfa/service.mjs";
import {notify} from "@/lib/email-notifications.js";
import { insertPanelUser } from "@/lib/users/admin-write.mjs";
import { publicUser } from "@/lib/users/public-user.mjs";
import { saveAdminSettings } from "@/lib/acd/utilization.mjs";
import { NextResponse } from "next/server";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { PgDb } from "@/lib/pgdb";
import { randomUUID, randomBytes } from "crypto";
import {
  effectiveAgentStatusSql,
  setManualAgentStatus,
} from "@/lib/acd/agent-state.mjs";
import { effectiveAccess, publishAuthzChanged } from "@/lib/authz/effective.mjs";
import { validateRoleAssignment, recordRoleAssignment } from "@/lib/authz/roles-store.mjs";
import { withPermission } from "@/lib/authz/guard";
import { submitStoredInvitation } from "@/lib/email-notifications.js";
import { agentInScope, agentScopeSql, queueInScope, resolveScopeForKeys } from "@/lib/authz/scope.mjs";

const sameRoleSet = (a = [], b = []) => a.length === b.length && a.every((key) => b.includes(key));


async function GET_handler(request, _context, authz) {
  const user = authz.user;
  const pool = getPostgresPool();
  if (!pool) return NextResponse.json({ rows: [], count: 0 });

  const { searchParams } = new URL(request.url);
  const page = Math.max(1, Number(searchParams.get("page") || 1));
  const pageSize = Math.min(
    100,
    Math.max(1, Number(searchParams.get("pageSize") || 20))
  );
  const offset = (page - 1) * pageSize;

  const where = [];
  const vals = [];
  let i = 1;
  const q = searchParams.get("q");
  const username = searchParams.get("username");
  const role = searchParams.get("role");
  const verified = searchParams.get("verified");
  const status = searchParams.get("status");

  if (q) {
    where.push(
      `(u.username ILIKE $${i} OR concat_ws(' ', u.first_name, u.last_name) ILIKE $${i} OR u.nick ILIKE $${i} OR u.mobile ILIKE $${i})`
    );
    vals.push(`%${q}%`);
    i += 1;
  }
  if (username) {
    where.push(`u.username ILIKE $${i}`);
    vals.push(`%${username}%`);
    i += 1;
  }
  if (role && role !== "all") {
    // Check roles array only
    where.push(`$${i} = ANY(u.roles)`);
    vals.push(role);
    i += 1;
  }
  const effectiveStatusSql = effectiveAgentStatusSql("s");
  if (status) {
    where.push(`${effectiveStatusSql}=$${i}`);
    vals.push(status);
    i += 1;
  }
  const filter = searchParams.get("accountFilter") || searchParams.get("accountTab") || "all";
  const attention = "EXISTS(SELECT 1 FROM cc_notifications WHERE entity_type='user' AND entity_id=u.id AND requires_action AND completed_at IS NULL)";
  const expired = "COALESCE((SELECT expires FROM cc_activation_grants WHERE actor=u.id),u.invite_token_expires) < now()";
  const accountFilters = {
    approval: "FALSE",
    action: attention,
    pending: "(u.account_stage IS DISTINCT FROM 'suspended' AND (u.account_stage IN ('activation','password','inactive') OR u.invite_status='pending' OR NOT u.verified))",
    expired: `(NOT u.verified AND u.account_stage IS DISTINCT FROM 'suspended' AND ${expired})`,
    locked: "u.locked_until > now()",
    suspended: "u.account_stage='suspended'",
    email: "u.email_verified_at IS NOT NULL",
    mobile: "u.mobile_verified_at IS NOT NULL",
    mfa: "EXISTS(SELECT 1 FROM cc_mfa_factors WHERE actor=u.id AND (phone IS NOT NULL OR secret IS NOT NULL OR email IS NOT NULL))",
    active: "u.active AND u.verified",
    disabled: "NOT u.active",
    temporary: "u.account_stage='password'",
    invitation: "u.invite_status='pending'",
  };
  if (Object.hasOwn(accountFilters, filter)) where.push(accountFilters[filter]);
  if (verified === "true" || verified === "false") {
    where.push(`u.verified=$${i}`);
    vals.push(verified === "true");
    i += 1;
  }
  // Team/queue scope of the granting roles (Phase 3a).
  where.push(...agentScopeSql(authz.scope, "u.id", vals));

  // Requests have no roles or team membership. Only the Users screen opts into
  // these rows, and only unrestricted registration reviewers can see them.
  let registrations = [];
  let requestCount = 0;
  if (searchParams.get("includeRegistrations") === "1" &&
      (!role || role === "all") && !status && !verified && !username &&
      ["all", "action", "approval", "email", "mobile"].includes(filter) &&
      authz.can("users:registration.review")) {
    const scope = await resolveScopeForKeys(pool, user, authz.access, ["users:registration.review"]);
    if (!scope.restricted) {
      const result = await pool.query(
        `WITH pending AS (
          SELECT id, username, first_name, last_name, mobile, email_checked, mobile_checked, kind, created_at, expires
          FROM cc_registration_requests
          WHERE state='approval' AND expires>now()
            AND ($1::text IS NULL OR concat_ws(' ', first_name, last_name, username, mobile) ILIKE $1)
            AND ($2 <> 'email' OR email_checked) AND ($2 <> 'mobile' OR mobile_checked)
        )
        SELECT (SELECT count(*) FROM pending) AS total,
          (SELECT json_agg(r) FROM (SELECT * FROM pending ORDER BY created_at, id LIMIT $3 OFFSET $4) r) AS items`,
        [q ? `%${q}%` : null, filter, pageSize, offset],
      );
      requestCount = Number(result.rows[0].total);
      registrations = (result.rows[0].items || []).map((r) => ({ ...r, registration: true }));
    }
  }
  const userLimit = pageSize - registrations.length;
  const userOffset = Math.max(0, offset - requestCount);
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const fromSql = `FROM users u LEFT JOIN acd_agent_state s ON s.agent_id = u.id`;
  const rowsSql = `SELECT u.id, u.username, u.first_name, u.last_name, u.nick, u.mobile, u.roles, u.verified, u.active,u.account_stage,u.invite_status,u.invite_token_expires,u.locked_until,u.email_verified_at,u.mobile_verified_at,
 (SELECT method FROM cc_activation_grants WHERE actor=u.id) as activation_method,
 (SELECT expires FROM cc_activation_grants WHERE actor=u.id) as activation_expires,
 EXISTS(SELECT 1 FROM cc_mfa_factors WHERE actor=u.id AND (phone IS NOT NULL OR secret IS NOT NULL OR email IS NOT NULL)) as enrolled,
 ${attention} as attention, u.profile_picture_uri, u.experimental_features, u.headset_controls_enabled, ${effectiveStatusSql} AS status, u.skills, u.created_at, u.updated_at ${fromSql} ${whereSql} ORDER BY u.created_at DESC, u.id LIMIT ${userLimit} OFFSET ${userOffset}`;
  const [rowsRes, countRes] = await Promise.all([
    pool.query(rowsSql, vals),
    pool.query(`SELECT COUNT(*) AS c ${fromSql} ${whereSql}`, vals),
  ]);
  const policy=await policyFor(pool);
  return NextResponse.json({
    rows: [...registrations, ...rowsRes.rows.map((u) => ({
      ...u,
      mfa_required: needsMfa(policy, u),
      locked: Date.parse(u.locked_until) > Date.now(),
      activation_expired: Date.parse(u.activation_expires || u.invite_token_expires) < Date.now(),
    }))],
    ...(searchParams.get("includeRegistrations") === "1" && { requestCount }),
    count: requestCount + Number(countRes.rows?.[0]?.c || 0),
  });
}

async function POST_handler(request, _context, authz) {
  const adminUser = authz.user;
  const body = await request.json();

  // If creating a new user (has firstName/lastName) vs legacy upsert
  const isCreateUser = body.firstName !== undefined || body.lastName !== undefined;

  if (isCreateUser) {
    if (body.extensionAssignment !== undefined) {
      if (!authz.can("extensions:assign")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      if (typeof body.extensionAssignment !== "object" || !body.extensionAssignment || !("number" in body.extensionAssignment)) return NextResponse.json({ error: "Invalid extension assignment" }, { status: 400 });
    }
    // New user creation flow
    const username = String(body.username || "").trim().toLowerCase();
    const firstName = String(body.firstName || "").trim();
    const lastName = String(body.lastName || "").trim();
    const role = body.role || "agent";
    let roles = body.roles || [role];
    const nick = body.nick || null;
    const mobile = body.mobile || null;
    const method = body.requestId ? "approve" : body.activationMethod || (body.sendInvite === false ? "inactive" : "invite");
    const sendInvite = method === "invite";
    check(usernameOK(username)&&(!sendInvite||username.includes("@")),"Enter a valid username or email address.");
    if (method === "approve") {
      // Approval uses the reviewer's session. provisionAccount atomically checks
      // and consumes the matching pending registration inside the create transaction.
      check(typeof body.requestId === "string" && body.requestId.trim());
      const permission = "users:registration.approve";
      const scope = await resolveScopeForKeys(getPostgresPool(), adminUser, authz.access, [permission]);
      check(authz.can(permission) && !scope.restricted, "Forbidden", 403);
    } else if (method !== "inactive") {
      check(authz.can(sendInvite ? "users:invite" : "users:activation.manage"), "Forbidden", 403);
      const step = await requireMfa(adminUser, "create:" + digest(JSON.stringify({ ...body, proof: undefined })), body.proof);
      if (step) return NextResponse.json(step, { status: 403 });
    }
    let grant,approved;
    body.active=false;body.verified=false;
    const experimentalFeatures = body.experimentalFeatures === true;

    if (!username) {
      return NextResponse.json({ error: "Email (username) is required" }, { status: 400 });
    }
    if (!firstName) {
      return NextResponse.json({ error: "First name is required" }, { status: 400 });
    }
    if (!lastName) {
      return NextResponse.json({ error: "Last name is required" }, { status: 400 });
    }

    const pool = getPostgresPool();
    if (!pool) {
      return NextResponse.json({ error: "Server not ready" }, { status: 500 });
    }

    // Role keys must exist, only an owner grants owner, and the creator must
    // hold everything the roles grant (delegation rule).
    try {
      const actorAccess = await effectiveAccess(adminUser);
      roles = await validateRoleAssignment(pool, { actor: adminUser, actorAccess, targetUserId: null, currentRoles: [], nextRoles: roles });
    } catch (roleErr) {
      return NextResponse.json({ error: roleErr.message, details: roleErr.details }, { status: roleErr.status || 400 });
    }
    // Anything beyond the base role is a role assignment (users:roles.assign);
    // queue membership is routing (queues:agents.assign) and stays within that grant's scope.
    if (roles.some((key) => key !== "agent") && !authz.can("users:roles.assign")) {
      return NextResponse.json({ error: "Forbidden", permission: "users:roles.assign" }, { status: 403 });
    }
    const requestedQueueIds = [...new Set(Array.isArray(body.queueIds) ? body.queueIds.map(String) : [])];
    if (requestedQueueIds.length) {
      if (!authz.can("queues:agents.assign")) {
        return NextResponse.json({ error: "Forbidden", permission: "queues:agents.assign" }, { status: 403 });
      }
      const queueScope = await resolveScopeForKeys(pool, adminUser, authz.access, ["queues:agents.assign"]);
      const outside = requestedQueueIds.filter((queueId) => !queueInScope(queueScope, queueId));
      if (outside.length) return NextResponse.json({ error: "Queue outside your data scope", queueIds: outside }, { status: 403 });
    }

    // Validate email domain against allowed domains
    const emailDomain = username.split("@")[1]?.toLowerCase();
    if (username.includes("@")&&!emailDomain) {
      return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
    }
    const allowedDomains = await pool.query(
      "SELECT domain FROM domains WHERE active=true ORDER BY domain"
    );
    if (emailDomain&&allowedDomains.rows.length > 0) {
      const domainList = allowedDomains.rows.map((r) => r.domain.toLowerCase());
      if (!domainList.includes(emailDomain)) {
        return NextResponse.json(
          { error: `Email domain "@${emailDomain}" is not allowed. Allowed domains: ${domainList.map((d) => "@" + d).join(", ")}` },
          { status: 422 }
        );
      }
    }

    // Check if username already exists
    const existing = await pool.query(
      "SELECT id FROM users WHERE username=$1 LIMIT 1",
      [username]
    );
    if (existing.rows?.length > 0) {
      return NextResponse.json(
        { error: "A user with this email already exists" },
        { status: 409 }
      );
    }

    const id = randomUUID();
    let inviteToken = null;
    let inviteExpires = null;
    let inviteSentAt = null;
    let inviteStatus = "none";

    if (sendInvite) {
      inviteToken = randomBytes(32).toString("hex");
      inviteExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      inviteSentAt = new Date();
      inviteStatus = "pending";
    }

    try {
      await saveAdminSettings(pool, { scope: "agent", id, create: true, utilization: body.utilization, actor: String(adminUser.id) }, async (pool) => {
        await insertPanelUser(pool, {id,username,firstName,lastName,nick,mobile,roles,adminUser,body,
          inviteToken,inviteExpires,inviteSentAt,inviteStatus,experimentalFeatures});
        ({grant,approved}=await provisionAccount(pool,body,{id,username,mobile,roles},method,adminUser.id));
      return { id };
      });
    } catch (error) {
      return NextResponse.json({ error: error.message }, { status: error.status || 400 });
    }

    const inviteSubmitted = inviteToken
      ? await submitStoredInvitation(pool, { id, first_name: firstName, last_name: lastName, username }, inviteToken)
      : null;

    if(approved)await notify("approved",username,firstName,{});
    if(inviteSubmitted===false)await userTask(pool,{id,username},"delivery","Invitation delivery failed");
    const newUser = await pool.query("SELECT * FROM users WHERE id=$1", [id]);
    return NextResponse.json({ ok: true, grant, inviteSubmitted, user: publicUser(newUser.rows?.[0]) }, { status: 201 });
  }

  // Legacy upsert flow (backwards compatible)
  const username = String(body.username || "").trim();
  if (!username)
    return NextResponse.json({ error: "username required" }, { status: 400 });

  const pool = getPostgresPool();
  if (!pool) return NextResponse.json({ error: "Server not ready" }, { status: 500 });
  // The upsert may rewrite an existing account: that needs users:update, and the
  // roles follow the same assignment rules, audit and push as the user sheet.
  const existingRes = await pool.query(`SELECT id, roles, verified FROM users WHERE LOWER(username) = LOWER($1)`, [username]);
  const existing = existingRes.rows?.[0] || null;
  if (existing && (!authz.can("users:update") || !agentInScope(await resolveScopeForKeys(pool, adminUser, authz.access, ["users:update"]), existing.id))) {
    return NextResponse.json({ error: "Forbidden", permission: "users:update" }, { status: 403 });
  }
  const currentRoles = existing ? (Array.isArray(existing.roles) && existing.roles.length ? existing.roles : ["agent"]) : [];
  let roles = Array.isArray(body.roles) && body.roles.length ? body.roles : (existing ? currentRoles : ["agent"]);
  try {
    const actorAccess = await effectiveAccess(adminUser);
    roles = await validateRoleAssignment(pool, { actor: adminUser, actorAccess, targetUserId: existing ? String(existing.id) : null, currentRoles, nextRoles: roles });
  } catch (roleErr) {
    return NextResponse.json({ error: roleErr.message, details: roleErr.details }, { status: roleErr.status || 400 });
  }
  const rolesChange = existing ? !sameRoleSet(currentRoles, roles) : roles.some((key) => key !== "agent");
  if (rolesChange && (!authz.can("users:roles.assign") || (existing && !agentInScope(await resolveScopeForKeys(pool, adminUser, authz.access, ["users:roles.assign"]), existing.id)))) {
    return NextResponse.json({ error: "Forbidden", permission: "users:roles.assign" }, { status: 403 });
  }

  const fields = {
    firstName: body.firstName || null,
    lastName: body.lastName || null,
    nick: body.nick || null,
    language: body.language || "en-US",
    status: body.status || "Available",
    theme: body.theme || "system",
    mobile: body.mobile || null,
    smsNumber: body.smsNumber || "Telnyx",
    voiceNumber: body.voiceNumber || null,
    roles, // validated above
    verified: !!existing?.verified,
    authStrategy: body.authStrategy || "local",
    telephonyCredentialsId: body.telephonyCredentialsId || null,
    telephonyUserName: body.telephonyUserName || null,
    profilePictureUri: body.profilePictureUri || null,
  };

  try {
    const id = await PgDb.upsertUserByUsername(username, fields, {preserveCredentials:true});
    if (existing && rolesChange) {
      await recordRoleAssignment(pool, { actor: adminUser, targetUserId: String(id), before: currentRoles, after: roles });
      await publishAuthzChanged({ userIds: [String(id)], reason: "user.roles.update" });
    }
    if (body.status && body.status !== "Available") {
      await setManualAgentStatus(pool, {
        agentId: String(id),
        status: String(body.status),
        actor: `admin:${adminUser.id}`,
      });
    }
    return NextResponse.json({ ok: true, id });
  } catch (err) {
    const msg = err?.message || String(err);
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

// Phase 2 migration: every export goes through the permission guard (the internal documentation).
export const GET = withPermission("users:read", GET_handler, { route: "/api/admin/users" });
export const POST = withPermission("users:create", POST_handler, { route: "/api/admin/users" });
