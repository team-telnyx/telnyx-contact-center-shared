import { withPermission } from "@/lib/authz/guard";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { listMonitorAssistants, monitorEnrolled } from "@/lib/ai/assistant-monitor-config.mjs";
import { listMonitorCalls, readMonitorCall } from "@/lib/ai/assistant-monitor-store.mjs";
import { monitorAccess, publicAssistant } from "@/lib/contact-center/assistant-monitor.mjs";
import { assistantStream } from "@/lib/contact-center/assistant-monitor-stream.mjs";

const reply = (body, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

async function handler(request, _ctx, authz) {
  const allowed = monitorAccess(authz);
  const params = new URL(request.url).searchParams;
  const assistantId = params.get("assistantId"),
    callId = params.get("callId");
  const pool = getPostgresPool();
  if (!pool) return reply({ error: "Database unavailable" }, 503);
  if (assistantId === null && callId === null) {
    try {
      const assistants = await listMonitorAssistants(pool);
      return reply({ assistants: assistants.filter((a) => allowed(a.id)).map(publicAssistant) });
    } catch {
      return reply({ error: "Assistant directory unavailable" }, 503);
    }
  }
  if (
    !/^assistant-[a-z0-9_-]{1,150}$/i.test(assistantId || "") ||
    (callId !== null && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(callId))
  )
    return reply({ error: "Invalid selection" }, 400);
  if (!allowed(assistantId)) return reply({ error: "Forbidden" }, 403);
  return assistantStream({
    pool,
    assistantId,
    callId,
    signal: request.signal,
    enrolled: monitorEnrolled,
    list: listMonitorCalls,
    read: readMonitorCall,
  });
}
export const GET = withPermission("monitor:read", handler, {
  webSessionOnly: true,
  route: "/api/contact-center/monitor/assistants",
});
