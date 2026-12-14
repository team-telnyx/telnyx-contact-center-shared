import { check } from "./policy.mjs";
import { resolveScopeForKeys, agentInScope } from "../authz/scope.mjs";
export async function audit(db, actor, subject, action) {
  await db.query("INSERT INTO cc_account_events(actor,subject,action) VALUES($1,$2,$3)", [
    actor,
    subject,
    action,
  ]);
}
export async function publishTask(
  db,
  {
    category = "Users",
    kind,
    entity = "user",
    id,
    title,
    detail,
    priority = "high",
    permission = "users:activation.manage",
    recipient = null,
    assigned = null,
    due = null,
    action = true,
  },
) {
  await db.query(
    `INSERT INTO cc_notifications(category,kind,entity_type,entity_id,title,detail,priority,permission,recipient,assigned_to,due_at,requires_action)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
    [category, kind, entity, id, title, detail, priority, permission, recipient, assigned, due, action],
  );
}
export async function resolveTasks(db, entity, id, by, resolution, kinds = null) {
  await db.query(
    `UPDATE cc_notifications SET status='completed',completed_at=now(),completed_by=$3,resolution=$4 WHERE entity_type=$1 AND entity_id=$2 AND completed_at IS NULL AND requires_action AND ($5::text[] IS NULL OR kind=ANY($5))`,
    [entity, id, by, resolution, kinds],
  );
}
export const userTask = (db, user, kind, title, security = false) =>
  publishTask(db, {
    kind,
    id: user.id,
    title,
    detail: user.username,
    category: security ? "Security" : "Users",
    permission: security ? "users:recovery.manage" : "users:activation.manage",
  });
export async function expireRegistrations(db, username = null) {
  await db.query(
    `WITH expired AS (
       DELETE FROM cc_registration_requests WHERE expires <= now()
         AND ($1::text IS NULL OR (state='approval' AND lower(username)=lower($1)))
       RETURNING id
     )
     UPDATE cc_notifications SET status='expired',completed_at=now(),resolution='Expired'
     WHERE entity_type='registration' AND entity_id IN (SELECT id::text FROM expired) AND completed_at IS NULL`,
    [username],
  );
}
export async function expireRequests(db) {
  await expireRegistrations(db);
  await db.query(`INSERT INTO cc_notifications(category,kind,entity_type,entity_id,title,detail,priority,permission,requires_action)
 SELECT 'Users','expired','user',u.id,'Activation expired',u.username,'medium','users:activation.manage',true FROM users u LEFT JOIN cc_activation_grants g ON u.id=g.actor
 WHERE g.expires<now() OR (u.invite_status='pending' AND u.invite_token_expires<now()) ON CONFLICT DO NOTHING`);
}
const targets = {
  registration: (row) => ["/admin/users?request=" + encodeURIComponent(row.entity_id), "Review request"],
  user: (row) => [
    "/admin/users?account=" + encodeURIComponent(row.entity_id),
    row.kind === "configure" ? "Configure user" : "Review user",
  ],
  settings: () => ["/admin/system/settings?section=mfa", "Review settings"],
};
export async function feed(db, auth, mark, badgeOnly = false) {
  const { user, access, can } = auth;
  const scopeCache = new Map();
  if (can("users:registration.review") || can("users:activation.manage")) await expireRequests(db);
  const { rows } = await db.query(
    `SELECT n.*,r.read_at,u.username as completed_name FROM cc_notifications n
 LEFT JOIN cc_notification_reads r ON n.id=r.notification AND r.actor=$1 LEFT JOIN users u ON n.completed_by=u.id
 WHERE (n.recipient IS NULL OR n.recipient=$1) AND (n.assigned_to IS NULL OR n.assigned_to=$1)
 AND ($2::boolean OR n.recipient=$1)
 AND (NOT $3::boolean OR (n.requires_action AND n.completed_at IS NULL) OR (NOT n.requires_action AND r.read_at IS NULL))
 ORDER BY n.created_at DESC`,
    [user.id, can("notifications:read"), badgeOnly],
  );
  const items = [];
  for (const n of rows) {
    if (!Object.hasOwn(targets, n.entity_type) || !can(n.permission)) continue;
    if (!scopeCache.has(n.permission))
      scopeCache.set(n.permission, await resolveScopeForKeys(db, user, access, [n.permission]));
    const scope = scopeCache.get(n.permission);
    if (
      (n.entity_type === "user" && !agentInScope(scope, n.entity_id)) ||
      (n.entity_type === "registration" && scope.restricted)
    )
      continue;
    const [href, label] = targets[n.entity_type](n);
    items.push({
      ...n,
      href: n.entity_type === "registration" && n.completed_at ? "/admin/users" : href,
      label,
    });
  }
  if (mark) {
    const ids = items.filter((n) => mark === "all" || n.id === mark).map((n) => n.id);
    check(ids.length || mark === "all", "Notification unavailable.", 404);
    await db.query(
      "INSERT INTO cc_notification_reads(notification,actor) SELECT unnest($1::uuid[]),$2 ON CONFLICT DO NOTHING",
      [ids, user.id],
    );
    return { ok: true };
  }
  return {
    items: badgeOnly ? undefined : items,
    count: items.filter((n) => (n.requires_action ? !n.completed_at : !n.read_at)).length,
  };
}
