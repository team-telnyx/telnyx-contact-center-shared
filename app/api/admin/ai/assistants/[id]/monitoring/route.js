import { withPermission } from "@/lib/authz/guard";
import { getAssistantConfigurationPool, getPostgresPool } from "@/lib/postgres.mjs";
import { readMonitorSettings, updateMonitorSettings } from "@/lib/ai/assistant-monitor-config.mjs";
import { monitorAdminAccess, monitorAdminError, monitorResponse } from "@/lib/ai/assistant-monitor-admin.mjs";
import { monitorReceiverStatus } from "@/lib/ai/assistant-monitor-store.mjs";

const options = { route: "/api/admin/ai/assistants/[id]/monitoring", webSessionOnly: true };

async function settings(request, { params }, authz) {
  try {
    const { id } = await params;
    const pool = getPostgresPool();
    const write = request.method === "PUT";
    const { canRead, canUpdate } = await monitorAdminAccess(pool, authz, id);
    if (!canRead || (write && !canUpdate)) return monitorResponse({ ok: false, error: "Forbidden" }, 403);
    const actor = String(authz.user.id);
    const result = write
      ? await updateMonitorSettings(
          getAssistantConfigurationPool(),
          id,
          actor,
          await request.json().catch(() => null),
        )
      : await readMonitorSettings(pool, id, actor);
    // A status lookup must never turn a committed configuration into a failed save.
    const receiver =
      result.enrolled && result.state === "local" ? await monitorReceiverStatus(pool, id).catch(() => null) : null;
    return monitorResponse({ ok: true, monitoring: { ...result, canUpdate, receiver } });
  } catch (error) {
    return monitorAdminError(error);
  }
}

export const GET = withPermission("ai_assistants:read", settings, options);
export const PUT = withPermission("ai_assistants:update", settings, options);
