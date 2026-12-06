"use client";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useEffect, useState } from "react";
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from "recharts";
import { IconCurrencyDollar, IconAlertCircle } from "@tabler/icons-react";
import { buildSessionAnalysisRequestUrl } from "@/lib/contact-center/session-analysis-url";
import { Skeleton } from "@/components/ui/skeleton";
import styles from "./InteractionCostBreakdown.module.css";

// Telnyx-style color palette for cost breakdown (matches portal screenshot)
const PRODUCT_COLORS = [
  "#f59e0b", // amber  – WebRTC / first product
  "#22c55e", // green  – SIP Trunking
  "#3b82f6", // blue   – Call Control
  "#ec4899", // pink   – Recording
  "#a855f7", // purple – AI/LLM
  "#06b6d4", // cyan   – STT
  "#f97316", // orange – TTS
  "#84cc16", // lime   – extra
  "#6366f1", // indigo – extra
];

export function formatInteractionCost(value, currency = "USD") {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return "—";
  const magnitude = Math.abs(Number(value));
  const digits = magnitude === 0 ? 4 : magnitude < 0.001 ? 6 : magnitude < 0.01 ? 5 : magnitude < 1 ? 4 : 2;
  return new Intl.NumberFormat(undefined, { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: magnitude > 0 && magnitude < 1 ? 6 : digits }).format(Number(value));
}
const formatUsd = (value) => formatInteractionCost(value);

function formatDuration(seconds) {
  if (!seconds && seconds !== 0) return null;
  const s = Number(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
}

/** Flatten an EventNode tree into a list of leaf products with costs */
function flattenEventTree(node, result = [], depth = 0) {
  if (!node) return result;

  const cost = parseFloat(node.cost?.event_cost ?? "0");
  if (cost > 0 || depth === 0) {
    result.push({
      id: node.id,
      product: node.product || node.event_name || "Unknown",
      eventName: node.event_name,
      cost,
      cumulativeCost: parseFloat(node.cost?.cumulative_cost ?? "0"),
      currency: node.cost?.currency ?? "USD",
      record: node.record ?? {},
      children: node.children ?? [],
      depth,
    });
  }

  for (const child of node.children ?? []) {
    flattenEventTree(child, result, depth + 1);
  }

  return result;
}

/** Aggregate flat events by product name (for pie chart) */
// Products that should always appear first in the cost breakdown
const PRIORITY_PRODUCTS = ["AI Voice Assistant", "LLM Inference"];

function aggregateByProduct(events) {
  const map = {};
  for (const ev of events) {
    // Remove cost > 0 filter so that zero-cost components (e.g. LLM Inference) 
    // still appear in the breakdown list and details cards.
    const key = humanizeProduct(ev.product);
    if (!map[key]) {
      map[key] = { name: key, value: 0, events: [] };
    }
    map[key].value += ev.cost;
    map[key].events.push(ev);
  }
  return Object.values(map).sort((a, b) => {
    const aPriority = PRIORITY_PRODUCTS.indexOf(a.name);
    const bPriority = PRIORITY_PRODUCTS.indexOf(b.name);
    // Both are priority — sort by index (AI Voice first, then LLM)
    if (aPriority !== -1 && bPriority !== -1) return aPriority - bPriority;
    // Only a is priority
    if (aPriority !== -1) return -1;
    // Only b is priority
    if (bPriority !== -1) return 1;
    // Neither is priority — sort by cost descending
    return b.value - a.value;
  });
}

/** Convert Telnyx product slugs to human-readable names */
function humanizeProduct(product) {
  const MAP = {
    "callcontrol-cdrs": "Call Control",
    "ai-voice-assistant": "AI Voice Assistant",
    "sip-trunking": "SIP Trunking",
    "siptrunking-cdrs": "SIP Trunking",
    "webrtc": "WebRTC",
    "webrtc-cdrs": "WebRTC",
    "recording": "Recording",
    "recording-cdrs": "Recording",
    "transcription": "Transcription",
    "inference": "LLM Inference",
    "tts": "Text-to-Speech",
    "stt": "Speech-to-Text",
    "storage": "Storage",
    "number-lookup": "Number Lookup",
  };
  
  if (MAP[product]) return MAP[product];
  
  // Fallback cleanup (e.g. remove -cdrs if it's there but not mapped)
  let name = product || "Unknown";
  name = name.replace(/-cdrs$/i, "");
  return name
    .split(/[-_]/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/** Extract metadata details from an event record (duration, units, etc.) */
function extractRecordDetails(event, currency) {
  const details = [];
  const r = event.record ?? {};

  // For LLM Inference specifically, we want to show prompt / cached / completion tokens
  if (event.product === "inference" || event.product === "LLM Inference" || event.event_name === "inference-event") {
    if (r.model) details.push({ label: "Model", value: r.model });
    if (r.user_prompt_tokens != null) {
      details.push({ label: "User Prompt Tokens", value: Number(r.user_prompt_tokens).toLocaleString() });
    }
    if (r.cached_user_prompt_tokens != null) {
      details.push({ label: "Cached Tokens", value: Number(r.cached_user_prompt_tokens).toLocaleString() });
    }
    if (r.completion_tokens != null) {
      details.push({ label: "Completion Tokens", value: Number(r.completion_tokens).toLocaleString() });
    }
    return details;
  }

  // Billed duration (preferred) then actual duration
  if (r.billed_sec != null) {
    details.push({ label: "Duration", value: formatDuration(r.billed_sec) });
  } else if (r.duration_sec != null) {
    details.push({ label: "Duration", value: formatDuration(r.duration_sec) });
  } else {
    for (const f of ["duration_secs", "duration", "billable_duration_secs", "billable_secs"]) {
      if (r[f] != null) { details.push({ label: "Duration", value: formatDuration(r[f]) }); break; }
    }
  }

  // Character / token / unit counts
  if (r.characters != null) details.push({ label: "Characters", value: Number(r.characters).toLocaleString() });
  if (r.tokens != null && event.product !== "inference") details.push({ label: "Tokens", value: Number(r.tokens).toLocaleString() });
  if (r.parts != null) details.push({ label: "Parts", value: Number(r.parts).toLocaleString() });
  if (r.units != null) details.push({ label: "Units", value: Number(r.units).toLocaleString() });

  // Rates
  if (r.rate != null && Number.isFinite(Number(r.rate)) && event.product !== "inference") details.push({ label: "Rate", value: `${new Intl.NumberFormat(undefined, { style: "currency", currency: event.currency || "USD", minimumFractionDigits: 6 }).format(Number(r.rate))}/${r.rate_measured_in || r.billing_unit || "unit"}` });

  // Model info for generic events
  if (r.model && !details.some(d => d.label === "Model")) details.push({ label: "Model", value: r.model });
  if (r.llm_model) details.push({ label: "LLM", value: r.llm_model });
  if (r.stt_model) details.push({ label: "STT", value: r.stt_model });
  if (r.tts_model_id) {
    const ttsLabel = [r.tts_provider, r.tts_model_id].filter(Boolean).join("/");
    details.push({ label: "TTS", value: ttsLabel });
  }

  return details;
}

/** Custom Tooltip for the pie chart */
function CustomTooltip({ active, payload, currency = "USD" }) {
  if (!active || !payload?.length) return null;
  const { name, value } = payload[0];
  return (
    <div className="bg-card border border-border rounded-lg px-3 py-2 shadow-lg">
      <p className="text-xs font-semibold">{name}</p>
      <p className="text-xs font-mono text-muted-foreground">{formatInteractionCost(value, currency)}</p>
    </div>
  );
}

export default function AiConversationCostsTab({ conversation, useDemoApiKey = false }) {
  const tUi = useUiText();
  const [snapshot, setSnapshot] = useState(null);
  const sessionAnalysisUrl = buildSessionAnalysisRequestUrl({ conversation, useDemoApiKey });

  useEffect(() => {
    if (!sessionAnalysisUrl) return;
    const controller = new AbortController();
    async function read() {
      try {
        const response = await fetch(sessionAnalysisUrl, { cache: "no-store", signal: controller.signal });
        const result = await response.json();
        if (!controller.signal.aborted) {
          setSnapshot({
            url: sessionAnalysisUrl,
            data: result.ok ? result.data : null,
            error: result.ok ? null : result.error || "Session analysis not available",
          });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setSnapshot({ url: sessionAnalysisUrl, error: error?.message || "Failed to fetch session analysis" });
        }
      }
    }
    void read();
    return () => controller.abort();
  }, [sessionAnalysisUrl]);

  if (sessionAnalysisUrl && snapshot?.url !== sessionAnalysisUrl) return <InteractionCostSkeleton />;
  const { data: sessionData, error } = sessionAnalysisUrl ? snapshot : {};
  // ── Error / fallback to legacy ─────────────────────────────────────────────
  if (error || !sessionData) {
    return <LegacyCostsView conversation={conversation} apiError={error} />;
  }

  // ── Parse session analysis response ───────────────────────────────────────
  const totalCost = parseFloat(sessionData.cost?.total ?? "0");
  const currency = sessionData.cost?.currency ?? "USD";
  const allEvents = flattenEventTree(sessionData.root);
  const messaging = ["sms_chat", "web_chat", "whatsapp", "whatsapp_chat", "email", "sms", "chat"].includes(conversation?.metadata?.telnyx_conversation_channel);
  return <InteractionCostBreakdown events={allEvents} totalCost={totalCost} currency={currency}
    label={messaging ? tUi("Total Cost") : tUi("Total Call Cost")} />;
}

export function InteractionCostSkeleton() {
  return (
      <div className="space-y-4 py-2">
        <Skeleton className="h-20 w-full rounded-xl" />
        <div className="flex gap-4">
          <Skeleton className="h-44 w-44 rounded-full shrink-0" />
          <div className="flex-1 space-y-3 pt-2">
            <Skeleton className="h-4 w-32" />
            {[...Array(4)].map((_, i) => (
              <Skeleton key={i} className="h-5 w-full" />
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {[...Array(4)].map((_, i) => (
            <Skeleton key={i} className="h-24 w-full rounded-xl" />
          ))}
        </div>
      </div>
  );
}

export function InteractionCostBreakdown({ events, totalCost, currency, label }) {
  const tUi = useUiText();
  const productGroups = aggregateByProduct(events).map((group,index) => ({ ...group, color: PRODUCT_COLORS[index % PRODUCT_COLORS.length] }));
  const chartGroups = productGroups.filter(group => group.value > 0);
  const positiveTotal = chartGroups.reduce((sum, group) => sum + group.value, 0);
  const hasCredits = productGroups.some(group => group.value < 0);
  const money = value => formatInteractionCost(value, currency);

  if (productGroups.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 gap-3 text-muted-foreground">
        <IconCurrencyDollar className="size-10 opacity-40" />
        <p className="text-sm">{tUi("No cost data available for this conversation")}</p>
      </div>
    );
  }

  return (
    <div className={styles.breakdown + " space-y-6 py-2"}>
      {/* ── Total Cost Banner ────────────────────────────────────────────── */}
      <div className="rounded-xl bg-card border border-border px-6 py-4 text-center shadow-sm">
        <p className="text-xs text-muted-foreground mb-1">{label}</p>
        <p title={String(totalCost) + " " + currency} className="text-2xl font-bold font-mono tracking-tight">
          {money(totalCost)}
        </p>
        {currency && currency !== "USD" && (
          <p className="text-xs text-muted-foreground mt-0.5">{currency}</p>
        )}
      </div>

      {/* ── Donut Chart + Cost Breakdown ─────────────────────────────────── */}
      {chartGroups.length > 0 && <div className={styles.chart}>
        {/* Donut */}
        <div className="shrink-0" style={{ width: 180, height: 180 }}>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={chartGroups}
                dataKey="value"
                nameKey="name"
                cx="50%"
                cy="50%"
                innerRadius={55}
                outerRadius={82}
                paddingAngle={2}
                startAngle={90}
                endAngle={-270}
              >
                {chartGroups.map((entry, index) => (
                  <Cell
                    key={`cell-${index}`}
                    fill={entry.color}
                    stroke="transparent"
                  />
                ))}
              </Pie>
              <Tooltip content={<CustomTooltip currency={currency} />} />
            </PieChart>
          </ResponsiveContainer>
        </div>

        {/* Legend + Breakdown */}
        <div className="w-full flex-1 space-y-2 min-w-0">
          <p className="text-sm font-semibold mb-3">{hasCredits ? tUi("Positive charges") : tUi("Cost Breakdown")}</p>
          {chartGroups.map((group) => {
            const pct = (group.value / positiveTotal) * 100;
            const color = group.color;
            return (
              <div key={group.name} className="flex items-center gap-2 text-sm">
                <span
                  className="inline-block size-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: color }}
                />
                <span className="flex-1 truncate text-sm">{group.name}</span>
                <span className="font-mono font-semibold text-xs shrink-0">
                  {money(group.value)}
                </span>
                <span className="text-muted-foreground text-xs w-10 text-right shrink-0">
                  {pct.toFixed(1)}%
                </span>
              </div>
            );
          })}
        </div>
      </div>}
      {chartGroups.length === 0 && totalCost === 0 && !hasCredits && (
        <div className="flex flex-col items-center justify-center gap-3">
          <div aria-hidden="true" className="grid size-36 place-items-center rounded-full border-[22px] border-muted text-sm font-mono text-muted-foreground">
            {money(0)}
          </div>
          <p className="text-sm font-semibold">{tUi("Cost Breakdown")}</p>
        </div>
      )}

      {/* ── Component Details Cards ───────────────────────────────────────── */}
      <div>
        <p className="text-sm font-semibold mb-3">{tUi("Component Details")}</p>
        <div className={styles.tiles}>
          {productGroups.map((group) => {
            const color = group.color;
            // Only present a rate or duration as shared when the component's billing records agree.
            const observations = group.events.map(event => extractRecordDetails(event, currency));
            const details = (observations[0] || []).filter(detail =>
              observations.every(rows => rows.some(row => row.label === detail.label && row.value === detail.value))
            );

            return (
              <div
                key={group.name}
                className="rounded-xl bg-card border border-border p-3 space-y-2 relative overflow-hidden shadow-sm"
              >
                {/* Colored left indicator matching Telnyx portal style */}
                <div 
                  className="absolute left-0 top-0 bottom-0 w-[3px]" 
                  style={{ backgroundColor: color }} 
                />
                
                <div className="flex items-center justify-between pl-1">
                  <span className="text-sm font-semibold">{group.name}</span>
                  <span title={String(group.value) + " " + currency} className="text-sm font-mono font-bold">
                    {money(group.value)}
                  </span>
                </div>
                {group.events.length > 1 && <p className="pl-1 text-xs text-muted-foreground">{tUi("Events: {value0}", {value0: group.events.length})}</p>}
                {details.length > 0 ? (
                  <div className="space-y-1 pt-1 pl-1">
                    {details.map((d) => (
                      <div
                        key={d.label}
                        className="flex items-center justify-between text-xs text-muted-foreground"
                      >
                        <span>{d.label}</span>
                        <span className="font-mono">{d.value}</span>
                      </div>
                    ))}
                  </div>
                ) : group.events.length === 1 ? (
                  <div className="text-xs text-muted-foreground pl-1">
                    {tUi("Events: {value0}", {value0: group.events.length})}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── Fallback: legacy cost view (for conversations without session analysis) ──
function LegacyCostsView({ conversation, apiError }) {
  const tUi = useUiText();
  const cost =
    conversation?.cost ||
    conversation?.data?.cost ||
    conversation?.billing ||
    conversation?.data?.billing ||
    null;

  if (!cost) {
    return (
      <div className="flex flex-col items-center justify-center py-12 gap-3 text-muted-foreground">
        <IconCurrencyDollar className="size-10 opacity-40" />
        {apiError && (
          <div className="flex items-center gap-1.5 text-xs text-amber-600 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-2 max-w-xs text-center">
            <IconAlertCircle className="size-3.5 shrink-0" />
            <span>{tUi("Detailed cost analysis is currently unavailable.")}</span>
          </div>
        )}
        <p className="text-sm">{tUi("Cost data not available for this conversation")}</p>
      </div>
    );
  }

  const rows = [];
  const LEGACY_COLORS = { STT: "#3b82f6", LLM: "#22c55e", TTS: "#a855f7" };

  const stt = cost?.stt || cost?.transcription || null;
  const llm = cost?.llm || cost?.language_model || null;
  const tts = cost?.tts || cost?.text_to_speech || null;

  if (stt) rows.push({ type: "STT", label: "Speech-to-Text", total: parseFloat(stt.total ?? stt.amount ?? 0), color: LEGACY_COLORS.STT });
  if (llm) rows.push({ type: "LLM", label: "Language Model", total: parseFloat(llm.total ?? llm.amount ?? 0), color: LEGACY_COLORS.LLM });
  if (tts) rows.push({ type: "TTS", label: "Text-to-Speech", total: parseFloat(tts.total ?? tts.amount ?? 0), color: LEGACY_COLORS.TTS });

  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 gap-3 text-muted-foreground">
        <IconCurrencyDollar className="size-10 opacity-40" />
        <p className="text-sm">{tUi("Cost data not available for this conversation")}</p>
      </div>
    );
  }

  const grandTotal = rows.reduce((s, r) => s + r.total, 0);
  const pieData = rows.filter((r) => r.total > 0);

  return (
    <div className="space-y-6 py-2">
      <div className="rounded-xl bg-muted/50 border border-border px-6 py-4 text-center">
        <p className="text-xs text-muted-foreground mb-1">{tUi("Total Cost")}</p>
        <p className="text-2xl font-bold font-mono">{formatUsd(grandTotal)}</p>
      </div>

      {apiError && (
        <div className="flex items-center gap-1.5 text-xs text-amber-600 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg px-3 py-2">
          <IconAlertCircle className="size-3.5 shrink-0" />
          <span>{tUi("Detailed cost analysis is currently unavailable. The available cost summary is shown below.")}</span>
        </div>
      )}

      {pieData.length > 0 && (
        <div className="flex gap-6 items-center">
          <div className="shrink-0" style={{ width: 160, height: 160 }}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={pieData} dataKey="total" nameKey="label" cx="50%" cy="50%" innerRadius={48} outerRadius={72} paddingAngle={2}>
                  {pieData.map((e, i) => (
                    <Cell key={i} fill={e.color} stroke="transparent" />
                  ))}
                </Pie>
                <Tooltip content={<CustomTooltip />} />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <div className="flex-1 space-y-2">
            <p className="text-sm font-semibold mb-3">{tUi("Cost Breakdown")}</p>
            {rows.map((r) => {
              const pct = grandTotal > 0 ? (r.total / grandTotal) * 100 : 0;
              return (
                <div key={r.type} className="flex items-center gap-2 text-sm">
                  <span className="inline-block size-2.5 rounded-full shrink-0" style={{ backgroundColor: r.color }} />
                  <span className="flex-1 text-sm">{r.label}</span>
                  <span className="font-mono font-semibold text-xs">{formatUsd(r.total)}</span>
                  <span className="text-muted-foreground text-xs w-10 text-right">{pct.toFixed(1)}%</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
