import { updatePanelUser } from "@/lib/users/admin-write.mjs";
import { after } from "next/server";
import { deleteTelephonyCredential } from "@/lib/telnyx-credentials";
import { deleteUser, releaseDeletedUserCredentials } from "@/lib/users/delete-user.mjs";
import { publicUser } from "@/lib/users/public-user.mjs";
import { saveAdminSettings } from "@/lib/acd/utilization.mjs";
import { NextResponse } from "next/server";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { PgDb } from "@/lib/pgdb";
import { adminRuntimeLogger, contactCenterRuntimeLogger, platformApiLogger, platformDbLogger, runtimePayload, voiceRuntimeLogger } from "@/lib/runtime-logging.mjs";
import { effectiveAccess, publishAuthzChanged } from "@/lib/authz/effective.mjs";
import { validateRoleAssignment } from "@/lib/authz/roles-store.mjs";
import { withPermission } from "@/lib/authz/guard";
import { agentInScope, resolveScopeForKeys } from "@/lib/authz/scope.mjs";

const sameRoleSet = (a = [], b = []) => a.length === b.length && a.every((key) => b.includes(key));


async function GET_handler(request, { params }, authz) {
  const user = authz.user;
  const pool = getPostgresPool();
  if (!pool)
    return NextResponse.json({ error: "Server not ready" }, { status: 500 });
  const resolvedParams = await params;
  const id = resolvedParams?.id;
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
  if (!agentInScope(authz.scope, id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const r = await pool.query(`SELECT * FROM users WHERE id=$1`, [id]);
  if (!r.rows?.[0])
    return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Get queue assignments for this user
  const queueAssignmentsRes = await pool.query(
    `SELECT * FROM cc_queue_user_assignments WHERE user_id = $1`,
    [id]
  );

  const userData = publicUser(r.rows[0]);
  userData.queue_assignments = queueAssignmentsRes.rows || [];

  return NextResponse.json(userData);
}

async function PUT_handler(request, { params }, authz) {
  const user = authz.user;
  const resolvedParams = await params;
  const id = resolvedParams?.id;
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
  if (!agentInScope(authz.scope, id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await request.json();
  if (body.extensionAssignment !== undefined) {
    if (!authz.can("extensions:assign")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (typeof body.extensionAssignment !== "object" || !body.extensionAssignment || !("number" in body.extensionAssignment)) return NextResponse.json({ error: "Invalid extension assignment" }, { status: 400 });
  }

  const set = {};
  const maybeSet = (key, val) => {
    if (val !== undefined) set[key] = val;
  };

  maybeSet(
    "username",
    body.username != null ? String(body.username).trim() : undefined
  );
  maybeSet(
    "firstName",
    body.firstName != null ? String(body.firstName) : undefined
  );
  maybeSet(
    "lastName",
    body.lastName != null ? String(body.lastName) : undefined
  );
  maybeSet("nick", body.nick != null ? String(body.nick) : undefined);
  maybeSet(
    "language",
    body.language != null ? String(body.language) : undefined
  );
  maybeSet("status", body.status != null ? String(body.status) : undefined);
  maybeSet("theme", body.theme != null ? String(body.theme) : undefined);
  maybeSet("mobile", body.mobile != null ? String(body.mobile) : undefined);
  maybeSet(
    "smsNumber",
    body.smsNumber != null ? String(body.smsNumber) : undefined
  );
  maybeSet(
    "voiceNumber",
    body.voiceNumber != null ? String(body.voiceNumber) : undefined
  );
  // Role changes are validated against the roles table and the model's rules
  // (owner protections, delegation) and audited; see lib/authz/roles-store.mjs.
  let rolesBefore = null;
  let rolesChanged = false;
  if (body.roles !== undefined) {
    const rolePool = getPostgresPool();
    if (!rolePool) return NextResponse.json({ error: "Server not ready" }, { status: 500 });
    const currentRes = await rolePool.query(`SELECT roles FROM users WHERE id=$1`, [id]);
    if (!currentRes.rows?.[0]) return NextResponse.json({ error: "Not found" }, { status: 404 });
    rolesBefore = Array.isArray(currentRes.rows[0].roles) && currentRes.rows[0].roles.length ? currentRes.rows[0].roles : ["agent"];
    try {
      const actorAccess = await effectiveAccess(user);
      set.roles = await validateRoleAssignment(rolePool, { actor: user, actorAccess, targetUserId: id, currentRoles: rolesBefore, nextRoles: body.roles });
    } catch (roleErr) {
      return NextResponse.json({ error: roleErr.message, details: roleErr.details }, { status: roleErr.status || 400 });
    }
    // Changing the role list is a role assignment, a separate grant from editing the profile.
    if (!sameRoleSet(rolesBefore, set.roles) && (!authz.can("users:roles.assign") || !agentInScope(await resolveScopeForKeys(rolePool, user, authz.access, ["users:roles.assign"]), id))) {
      return NextResponse.json({ error: "Forbidden", permission: "users:roles.assign" }, { status: 403 });
    }
  }
  let queueScope = null;
  if (body.queueIds !== undefined) {
    // Queue membership is routing: it needs queues:agents.assign and stays within that grant's scope.
    if (!authz.can("queues:agents.assign")) {
      return NextResponse.json({ error: "Forbidden", permission: "queues:agents.assign" }, { status: 403 });
    }
    const scopePool = getPostgresPool();
    queueScope = scopePool ? await resolveScopeForKeys(scopePool, user, authz.access, ["queues:agents.assign"]) : null;
  }
  maybeSet(
    "verified",
    body.verified != null ? Boolean(body.verified) : undefined
  );
  maybeSet("headsetControlsEnabled", typeof body.headsetControlsEnabled === "boolean" ? body.headsetControlsEnabled : undefined);
  maybeSet("active", body.active != null ? Boolean(body.active) : undefined);
  maybeSet(
    "experimentalFeatures",
    body.experimentalFeatures != null
      ? Boolean(body.experimentalFeatures)
      : undefined,
  );
  maybeSet(
    "authStrategy",
    body.authStrategy != null ? String(body.authStrategy) : undefined
  );
  maybeSet(
    "telephonyCredentialsId",
    body.telephonyCredentialsId != null
      ? String(body.telephonyCredentialsId)
      : undefined
  );
  maybeSet(
    "telephonyUserName",
    body.telephonyUserName != null ? String(body.telephonyUserName) : undefined
  );
  maybeSet(
    "profilePictureUri",
    body.profilePictureUri != null ? String(body.profilePictureUri) : undefined
  );
  if (body.skills !== undefined) {
    // Skills is stored as JSONB object { skillId: proficiency }
    // Pass as object, PgDb will handle JSONB conversion
    set.skills = body.skills;
  }

  try {
    await saveAdminSettings(getPostgresPool(), { scope: "agent", id, utilization: body.utilization, actor: String(user.id) }, async (pool) => {
    rolesChanged = await updatePanelUser(pool, {id,body,set,user,rolesBefore,queueScope}, PgDb.updateUserById);
    return { id };
    });
    if (rolesChanged || body.active !== undefined) {
      // Drops role caches and pushes `authz_changed` so the user's menus and
      // API access follow within seconds (decision D-16).
      await publishAuthzChanged({ userIds: [String(id)], reason: "user.roles.update" });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err?.message || String(err);
    return NextResponse.json({ error: msg }, { status: err.status || 400 });
  }
}

async function DELETE_handler(request, { params }, authz) {
  const pool = getPostgresPool();
  if (!pool)
    return NextResponse.json({ error: "Server not ready" }, { status: 500 });
  const resolvedParams = await params;
  const id = resolvedParams?.id;
  if (!id) return NextResponse.json({ error: "Missing id" }, { status: 400 });
  if (!agentInScope(authz.scope, id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  try {
    const queued = await deleteUser(pool, id);
    if (queued.length) after(() => releaseDeletedUserCredentials(
      pool, credentialId => deleteTelephonyCredential(process.env.TELNYX_API_KEY, credentialId), queued,
    ));
    await publishAuthzChanged({ userIds: [id], reason: "user.delete" });
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error.status) return NextResponse.json({ error: error.message }, { status: error.status });
    adminRuntimeLogger.error("admin_user_delete_failed", runtimePayload({ error, resourceId: id }));
    return NextResponse.json({ error: "Could not delete user" }, { status: 500 });
  }
}

// Phase 2 migration: every export goes through the permission guard (the internal documentation).
export const GET = withPermission("users:read", GET_handler, { route: "/api/admin/users/[id]" });
export const PUT = withPermission("users:update", PUT_handler, { route: "/api/admin/users/[id]" });
export const DELETE = withPermission("users:delete", DELETE_handler, { route: "/api/admin/users/[id]" });
