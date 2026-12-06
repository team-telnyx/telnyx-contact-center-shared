"use client";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { InsightResult } from "./InsightMarkdown";
import { parseInsightResult } from "@/lib/ai/insight-markdown.mjs";
import { IconBulb } from "@tabler/icons-react";

function formatTimestamp(value) {
  if (!value) return "";
  try {
    const d = new Date(value);
    if (isNaN(d.getTime())) return String(value);
    const pad2 = (n) => String(n).padStart(2, "0");
    const pad3 = (n) => String(n).padStart(3, "0");
    const yyyy = d.getFullYear();
    const MM = pad2(d.getMonth() + 1);
    const DD = pad2(d.getDate());
    const HH = pad2(d.getHours());
    const mm = pad2(d.getMinutes());
    const ss = pad2(d.getSeconds());
    const SSS = pad3(d.getMilliseconds());
    return `${yyyy}-${MM}-${DD} ${HH}:${mm}:${ss}.${SSS}`;
  } catch {
    return String(value);
  }
}

export default function AiConversationInsightsTab({ 
  conversation, 
  enabled,
  useDemoApiKey = false,
  hasAiCallControlId = false,
}) {
  const tUi = useUiText();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState({ key: null, insights: [], error: false });
  const [insightNames, setInsightNames] = useState({});
  const loadKey = `${conversation?.id}:${useDemoApiKey}:${hasAiCallControlId}:${attempt}`;
  const insightsLoading = enabled && Boolean(conversation?.id) && result.key !== loadKey;
  const insights = result.key === loadKey ? result.insights : [];
  const loadError = result.key === loadKey && result.error;

  useEffect(() => {
    if (!enabled || !conversation?.id) return;
    const abort = new AbortController();
    async function readInsights(demo) {
      const url = `/api/ai/conversations/${encodeURIComponent(conversation.id)}/conversations-insights${demo ? "?useDemoApiKey=true" : ""}`;
      const res = await fetch(url, { cache: "no-store", signal: abort.signal });
      const data = await res.json();
      if (!res.ok || !data?.ok) throw new Error("Insights unavailable");
      return Array.isArray(data.insights) ? data.insights : Array.isArray(data.data) ? data.data : [];
    }
    async function loadInsights() {
      try {
        let next;
        try { next = await readInsights(useDemoApiKey); }
        catch (error) {
          if (abort.signal.aborted || !hasAiCallControlId || useDemoApiKey) throw error;
          next = await readInsights(true);
        }
        if (abort.signal.aborted) return;
        setResult({ key: loadKey, insights: next, error: false });
      } catch {
        if (!abort.signal.aborted) setResult({ key: loadKey, insights: [], error: true });
        return;
      }
      // Insight names are optional enrichment; their failure must not hide results.
      try {
        const res = await fetch("/api/ai/conversations/insight-groups", { cache: "no-store", signal: abort.signal });
        const data = await res.json();
        if (!abort.signal.aborted && res.ok && data?.ok) setInsightNames(data.insightNameById || {});
      } catch { /* Keep the already loaded insight results. */ }
    }
    loadInsights();
    return () => abort.abort();
  }, [conversation?.id, enabled, useDemoApiKey, hasAiCallControlId, loadKey]);

  return (
    <div className="flex-1 min-h-0 overflow-auto py-2 space-y-2">
      {insightsLoading && (
        <div className="space-y-2" aria-label={tUi("Loading...")} aria-busy="true">
          {[...Array(4)].map((_, i) => (
            <Skeleton key={i} className="h-24 w-full" />
          ))}
        </div>
      )}
      {loadError && (
        <div role="alert" className="flex items-center gap-2 text-sm text-muted-foreground">
          {tUi("Error")}
          <Button variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>{tUi("Retry")}</Button>
        </div>
      )}
      {!insightsLoading && !loadError && (!insights || insights.length === 0) && (
        <div className="text-sm text-muted-foreground">{tUi("No insights")}</div>
      )}
      {!insightsLoading &&
        Array.isArray(insights) &&
        insights.flatMap((entry) => {
          const created = entry?.created_at;
          const list = Array.isArray(entry?.conversation_insights)
            ? entry.conversation_insights
            : [];
          return list.map((ins, idx) => {
            const parsed = parseInsightResult(ins?.result);
            const title =
              (typeof parsed?.title === "string" && parsed.title) ||
              (ins?.insight_id && insightNames[ins.insight_id]) ||
              ins?.insight_id ||
              tUi("Insight");
            return (
              <Card key={`${entry?.id || "e"}-${idx}`}>
                <CardHeader className="flex-row items-center justify-between gap-2">
                  <CardTitle className="truncate inline-flex items-center gap-2">
                    <IconBulb className="size-4 text-amber-500" />
                    <span className="truncate">{title}</span>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <InsightResult value={parsed} />
                  {created && (
                    <div className="text-[10px] text-muted-foreground mt-2">
                      {formatTimestamp(created)}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          });
        })}
    </div>
  );
}

