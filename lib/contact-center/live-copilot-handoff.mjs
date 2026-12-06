import { workflowAssistantApiKey } from "../ai/workflow-assistant-account.mjs";
import { normalizeConversationContent } from "../ai/conversation-content.mjs";
import { buildTelnyxV2Url } from "../telnyx.js";
import { redactExcerpt } from "./journey-summary.mjs";

// Never forward the raw insight payload, webhook or assistant tool arguments.
export function collectedFields(result) {
  let data = result;
  if (typeof result === "string") {
    try {
      data = JSON.parse(result);
    } catch {
      return [];
    }
  }
  return Object.entries(data?.slots || {})
    .filter(
      ([key, slot]) =>
        !/password|secret|token|credential|api.key|card|cvv|pin|passcode/i.test(key) &&
        ["string", "boolean", "number"].includes(typeof slot?.value) &&
        String(slot.value).trim(),
    )
    .slice(0, 16)
    .map(([key, slot]) => [
      redactExcerpt(key).replaceAll("_", " ").slice(0, 80),
      redactExcerpt(slot.value).slice(0, 160),
    ]);
}

export function latencyStats(messages) {
  const turns = messages
    .filter((m) => m.role === "assistant")
    .map((m) => ({ at: m.sent_at || m.created_at, ms: m.metadata?.end_user_perceived_latency_ms }))
    .filter((t) => Number.isFinite(t.ms) && t.ms >= 0);
  if (!turns.length) return null;
  const sorted = turns.map((t) => t.ms).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return {
    turns,
    median: (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    fastest: sorted[0],
  };
}

// Never resolve by phone number, approximate timestamp or latest assistant conversation.
export async function readLiveHandoff(db, link, insightsAllowed, request = fetch, closed = false) {
  const { ai_call_control_id: call, ai_assistant_id: assistant } = link;
  if (!call || !assistant) return null;
  const signal = AbortSignal.timeout(8000);
  const apiKey = await workflowAssistantApiKey(assistant, {
    db,
    request: (url, opts) => request(url, { ...opts, signal }),
  });
  if (!apiKey) throw Error("Provider not configured");
  async function get(path) {
    const response = await request(buildTelnyxV2Url(path), {
      headers: { Authorization: "Bearer " + apiKey },
      cache: "no-store",
      signal,
    });
    if (!response.ok) throw Error("Provider unavailable");
    return response.json();
  }
  const query = new URLSearchParams({
    "metadata->call_control_id": "eq." + call,
    "metadata->assistant_id": "eq." + assistant,
    "page[size]": "2",
  });
  const result = await get("/ai/conversations?" + query);
  const c = result.data?.[0];
  if (
    result.data?.length !== 1 ||
    Number(result.meta?.total_results) > 1 ||
    c?.metadata?.assistant_id !== assistant ||
    c.metadata.call_control_id !== call ||
    !c.id
  )
    return null;
  const url = "/ai/conversations/" + encodeURIComponent(c.id);
  const [history, insights] = await Promise.allSettled([
    get(url + "/messages?page[size]=100&page[number]=1"),
    insightsAllowed && link.insight_group_id ? get(url + "/conversations-insights") : null,
  ]);
  const messages = [...(Array.isArray(history.value?.data) ? history.value.data : [])];
  const pages = Number(history.value?.meta?.total_pages);
  let partial =
    history.status === "rejected" || (!pages && messages.length === 100) || pages > (closed ? 5 : 1);
  // Live refreshes read one page. For archives follow the provider page count within the same timeout.
  if (closed && pages > 1) {
    const seen = new Set(messages.map((m) => m.id).filter(Boolean));
    for (let page = 2; page <= Math.min(pages, 5); page++) {
      const next = await get(url + "/messages?page[size]=100&page[number]=" + page).catch(() => null);
      if (!Array.isArray(next?.data) || !next.data.length) {
        partial = true;
        break;
      }
      for (const m of next.data) {
        if (m.id && seen.has(m.id)) continue;
        if (m.id) seen.add(m.id);
        messages.push(m);
      }
    }
  }
  messages.sort((a, b) => Date.parse(a.sent_at || a.created_at) - Date.parse(b.sent_at || b.created_at));
  const turns = messages
    .filter((m) => ["user", "assistant"].includes(m.role))
    .map((m) => ({
      role: m.role === "user" ? "customer" : "assistant",
      at: m.sent_at || m.created_at,
      text: redactExcerpt(normalizeConversationContent(m).text).slice(0, 1200),
      source: "Telnyx AI",
    }))
    .filter((t) => t.text && t.at)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const group = insights.value?.data?.find(
    (g) => g.insight_group_id === link.insight_group_id && g.status === "completed",
  );
  const insight = (id) => id && group?.conversation_insights?.find((i) => i.insight_id === id)?.result;
  const summary = insight(link.insight_summary_id);
  return {
    turns,
    latency: latencyStats(messages),
    fields: collectedFields(insight(link.insight_slots_id)),
    partial,
    status: history.status === "rejected" ? "Unavailable" : "Linked",
    insightsStatus: !insightsAllowed
      ? "Restricted"
      : !link.insight_group_id
        ? "Not configured"
        : insights.status === "rejected"
          ? "Unavailable"
          : group
            ? "Completed"
            : "Pending",
    summary: typeof summary === "string" ? redactExcerpt(summary).slice(0, 1200) : null,
  };
}
