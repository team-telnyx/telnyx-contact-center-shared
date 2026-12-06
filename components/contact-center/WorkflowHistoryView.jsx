"use client";
import { UNRECOGNIZED_INTENT } from "@/lib/agent-assist/turn-analysis-config.mjs";
import VisualPhotoGallery from "./VisualPhotoGallery";
import { TranscriptTranslation } from "./TranscriptTranslation";
import { transcriptSpeaker, transcriptSpeakerLabel } from "@/lib/agent-assist/transcription-speaker.mjs";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useEffect, useState, useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import {
  ClipboardList,
  MessageSquare,
  Sparkles,
  CheckCircle,
  User,
  Headphones,
  Bot,
  ChevronRight,
  Smile,
  Meh,
  Frown,
  SkipForward,
  Activity,
  Target,
  Copy,
  CheckCheck,
  Pencil,
} from "lucide-react";
import { formatSlotDisplay } from "@/lib/agent-assist/slot-display.mjs";
import {
  resolveWorkflowHistorySuggestions,
  resolveWorkflowHistoryTranscriptions,
} from "@/lib/agent-assist/history-transcriptions.mjs";

/**
 * WorkflowHistoryView Component
 * 
 * Read-only view of a completed workflow session.
 * Used in Call History to display workflow data for past calls.
 * Same 3-card layout as AgentAssistWorkflow but without edit capabilities.
 */
export default function WorkflowHistoryView({ interactionId }) {
  const tUi = useUiText();
  const [aiCallControlId, setAiCallControlId] = useState(null);
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Fetch workflow session data and interaction metadata
  useEffect(() => {
    if (!interactionId) return;

    const abort = new AbortController();
    const fetchData = async () => {
      setLoading(true);
      setAiCallControlId(null);
      setError(null);
      try {
        // Fetch workflow session
        const sessionUrl = new URL("/api/agent-assist/workflow/session", window.location.origin);
        sessionUrl.searchParams.set("interactionId", interactionId);
        
        const sessionResponse = await fetch(sessionUrl.toString(), { signal: abort.signal });
        const sessionData = await sessionResponse.json();

        if (!sessionResponse.ok) {
          throw new Error(sessionData.error || "Failed to fetch workflow session");
        }

        // Metadata enriches history; its failure must not discard a valid
        // workflow session, transcript or suggestions already returned above.
        let interactionData = null;
        try {
          const interactionResponse = await fetch(
            `/api/contact-center/interactions/${interactionId}`, { signal: abort.signal }
          );
          if (interactionResponse.ok) interactionData = await interactionResponse.json();
        } catch {
          // Missing metadata simply disables the photo archive for this view.
        }
        if (abort.signal.aborted) return;
        setAiCallControlId(interactionData?.interaction?.metadata?.ai_call_control_id || interactionData?.interaction?.ai_call_control_id || null);

        // Extract agent_assist data from interaction metadata
        const agentAssist = interactionData?.interaction?.metadata?.agent_assist || {};
        
        // Merge the session with compatibility history. The workflow session
        // itself is authoritative; Core transcript artifacts are the durable
        // fallback for older sessions.
        if (sessionData.session) {
          sessionData.session.transcriptions = resolveWorkflowHistoryTranscriptions({
            sessionTranscriptions: sessionData.session.transcriptions,
            metadataTranscriptions: agentAssist.transcriptions,
            artifactSegments:
              interactionData?.interaction?.metadata?.transcription_segments,
            artifactSpeakerTurns:
              interactionData?.interaction?.metadata?.transcription_speaker_turns,
            artifactText:
              interactionData?.interaction?.metadata?.transcription_text,
          });
          sessionData.session.suggestions = resolveWorkflowHistorySuggestions({
            sessionSuggestions: sessionData.session.suggestions,
            metadataSuggestions: agentAssist.suggestions,
          });
        }

        setSession(sessionData.session || null);
      } catch (err) {
        if (abort.signal.aborted) return;
        console.error("[WorkflowHistoryView] Error:", err);
        setError(err.message);
      } finally {
        if (!abort.signal.aborted) setLoading(false);
      }
    };

    fetchData();
    return () => abort.abort();
  }, [interactionId]);

  // Extract data from session
  const stages = useMemo(() => session?.stages || [], [session?.stages]);
  const itemStatuses = useMemo(() => {
    const statuses = {};
    stages.forEach((stage) => {
      stage.items?.forEach((item) => {
        if (item.status) {
          statuses[item.id] = item.status;
        }
      });
    });
    return statuses;
  }, [stages]);

  const totalItems = session?.totalItems || 0;
  const completedItems = session?.completedItems || 0;
  const completionPercentage = session?.completionPercentage || 0;

  // Get transcriptions and suggestions from session/metadata
  const transcriptions = session?.transcriptions || [];
  const suggestions = session?.suggestions || [];

  if (loading) {
    return (
      <div className="grid grid-cols-3 gap-4 h-[600px]" aria-label={tUi("Loading workflow...")} aria-busy="true">
        {[0, 1, 2].map(column => (
          <Card key={column} className="p-4 space-y-4">
            <Skeleton className="h-6 w-2/3" />
            {[0, 1, 2].map(row => <Skeleton key={row} className="h-24 w-full" />)}
          </Card>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-center text-muted-foreground">
          <p className="text-sm text-red-500">{error}</p>
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-center text-muted-foreground">
          <ClipboardList className="h-10 w-10 mx-auto mb-2 opacity-30" />
          <p className="text-sm">{tUi("No workflow data available")}</p>
          <p className="text-xs mt-1">{tUi("This interaction did not use workflow mode")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* 3 cards layout */}
      <div className="grid grid-cols-3 gap-4 h-[600px]">
        {/* Left: Workflow Stages & Items (Read-only) */}
        <WorkflowStagesCardReadOnly
          aiCallControlId={aiCallControlId}
          stages={stages}
          itemStatuses={itemStatuses}
          workflowName={session.workflow_name}
        />

        {/* Center: Transcription History */}
        <TranscriptionCardReadOnly transcriptions={transcriptions} />

        {/* Right: Suggested Responses History */}
        <SuggestionsHistoryCard suggestions={suggestions} />
      </div>

      {/* Progress bar */}
      <WorkflowProgressBarReadOnly
        stages={stages}
        itemStatuses={itemStatuses}
        completionPercentage={completionPercentage}
        completedItems={completedItems}
        totalItems={totalItems}
        isComplete={session.status === "completed"}
      />
    </div>
  );
}

/**
 * Read-only Workflow Stages Card
 */
function WorkflowStagesCardReadOnly({ aiCallControlId, stages, itemStatuses, workflowName }) {
  const tUi = useUiText();
  const [expandedStage, setExpandedStage] = useState(stages[0]?.id || null);

  return (
    <Card className="flex flex-col overflow-hidden border border-border">
      <CardHeader className="py-3 px-4 border-b shrink-0">
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-indigo-500/10">
            <ClipboardList className="h-3.5 w-3.5 text-indigo-500" />
          </span>{tUi("Workflow Checklist")}{workflowName && (
            <Badge variant="outline" className="ml-auto text-xs text-indigo-600 dark:text-indigo-400 border-indigo-500/40">
              {workflowName}
            </Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex-1 min-h-0 p-0 overflow-hidden">
        <ScrollArea className="h-full">
          <div className="p-4">
            <Accordion
              type="single"
              collapsible
              value={expandedStage}
              onValueChange={setExpandedStage}
              className="w-full"
            >
              {stages.map((stage, stageIndex) => {
                const stageCompletion = getStageCompletion(stage, itemStatuses);

                return (
                  <AccordionItem
                    key={stage.id}
                    value={stage.id}
                    className={`border-b-0 mb-2 rounded-lg border ${
                      stageCompletion.isComplete
                        ? "border-border bg-muted/20"
                        : "border-border"
                    }`}
                  >
                    <AccordionTrigger className="px-3 py-2 hover:no-underline">
                      <div className="flex items-center gap-2 flex-1">
                        <span className={`flex items-center justify-center w-5 h-5 rounded-full text-xs font-medium ${
                          stageCompletion.isComplete
                            ? "bg-emerald-600 text-white"
                            : "bg-muted text-muted-foreground"
                        }`}>
                          {stageCompletion.isComplete ? (
                            <CheckCircle className="h-3 w-3" />
                          ) : (
                            stageIndex + 1
                          )}
                        </span>
                        <span className="font-medium text-sm">{stage.name}</span>
                        <Badge
                          variant="outline"
                          className={`ml-auto text-xs ${
                            stageCompletion.isComplete
                              ? "text-emerald-600 dark:text-emerald-400 border-emerald-500/40"
                              : "text-muted-foreground"
                          }`}
                        >
                          {stageCompletion.completed}/{stageCompletion.total}
                        </Badge>
                      </div>
                    </AccordionTrigger>
                    <AccordionContent className="px-3 pb-3">
                      <div className="space-y-1.5 pt-1">
                        {stage.items?.map((item) => {
                          const status = itemStatuses[item.id] || { status: "pending" };
                          const isCompleted = status.status === "completed";
                          const isSkipped = status.status === "skipped";
                          const slotValue = status.value || status.extracted_value;
                          const completedBy = status.completed_by; // 'ai' | 'agent' | null
                          const confidenceScore = status.confidence_score;
                          const isAiFilled = completedBy === "ai" || (status.auto_filled && !completedBy) || (confidenceScore != null && !completedBy);
                          const isAgentFilled = completedBy === "agent";
                          // an earlier fix: resolved by rule (e.g. bed = N/A because the
                          // room has no number), not by a model or a click.
                          const isInferred = completedBy === "inferred";

                          return (
                            <div
                              key={item.id}
                              className={`flex items-start gap-2 p-2 rounded-md ${
                                isCompleted
                                  ? "bg-muted/40"
                                  : isSkipped
                                  ? "bg-muted/50 opacity-60"
                                  : "bg-muted/30"
                              }`}
                            >
                              <div className={`mt-0.5 w-4 h-4 rounded border-2 flex items-center justify-center ${
                                isCompleted
                                  ? "border-emerald-600 bg-emerald-600"
                                  : isSkipped
                                  ? "border-amber-500 bg-amber-500"
                                  : "border-muted-foreground"
                              }`}>
                                {isCompleted && <CheckCircle className="h-3 w-3 text-white" />}
                                {isSkipped && <SkipForward className="h-3 w-3 text-white" />}
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2">
                                  <p className={`text-sm leading-tight ${
                                    isCompleted || isSkipped
                                      ? "line-through text-muted-foreground"
                                      : ""
                                  }`}>
                                    {item.label}
                                  </p>
                                  <ItemTypeBadge type={item.type} />
                                </div>

                                {/* Slot value display (read-only) */}
                                {item.type === "slot" && (
                                  <div className="mt-1.5">
                                    {item.slot_name === "photo_documentation" && aiCallControlId ? <VisualPhotoGallery callControlId={aiCallControlId}/> : slotValue ? (
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="text-sm font-medium text-foreground">
                                          {formatSlotDisplay(slotValue, item.slot_type, tUi)}
                                        </span>
                                        {isInferred ? (
                                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-slate-600 dark:text-slate-300 border-slate-500/40 bg-slate-500/10" title={tUi("Inferred from an earlier answer")}>
                                            <Sparkles className="h-3 w-3 mr-0.5" />{tUi("Inferred")}</Badge>
                                        ) : isAiFilled ? (
                                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-violet-600 dark:text-violet-400 border-violet-500/40 bg-violet-500/10" title={tUi("Filled by AI Assistant")}>
                                            <Bot className="h-3 w-3 mr-0.5" />{tUi("AI")}</Badge>
                                        ) : isAgentFilled ? (
                                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-sky-600 dark:text-sky-400 border-sky-500/40 bg-sky-500/10" title={tUi("Filled by Agent")}>
                                            <User className="h-3 w-3 mr-0.5" />{tUi("Agent")}</Badge>
                                        ) : null}
                                        {isAiFilled && confidenceScore != null && (
                                          <Badge
                                            variant="outline"
                                            className={`text-[10px] px-1.5 py-0 ${
                                              confidenceScore >= 0.7
                                                ? "text-emerald-600 dark:text-emerald-400 border-emerald-500/40"
                                                : "text-amber-600 dark:text-amber-400 border-amber-500/40"
                                            }`}
                                            title={tUi("LLM confidence: {value0}%", { value0: Math.round(confidenceScore * 100) })}
                                          >{tUi("LLM ")}{Math.round(confidenceScore * 100)}%
                                          </Badge>
                                        )}
                                      </div>
                                    ) : (
                                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                                        <Pencil className="h-3 w-3" />{tUi("No value captured")}</span>
                                    )}
                                  </div>
                                )}

                                {/* Source and confidence for non-slot completed items */}
                                {item.type !== "slot" && isCompleted && (isAiFilled || isAgentFilled || confidenceScore != null) && (
                                  <div className="flex items-center gap-1.5 mt-1">
                                    {isAiFilled ? (
                                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-violet-600 dark:text-violet-400 border-violet-500/40 bg-violet-500/10" title={tUi("Completed by AI Assistant")}>
                                        <Bot className="h-3 w-3 mr-0.5" />{tUi("AI")}</Badge>
                                    ) : isAgentFilled ? (
                                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-sky-600 dark:text-sky-400 border-sky-500/40 bg-sky-500/10" title={tUi("Completed by Agent")}>
                                        <User className="h-3 w-3 mr-0.5" />{tUi("Agent")}</Badge>
                                    ) : null}
                                    {isAiFilled && confidenceScore != null && (
                                      <Badge
                                        variant="outline"
                                        className={`text-xs ${
                                          confidenceScore >= 0.7
                                            ? "text-emerald-600 dark:text-emerald-400 border-emerald-500/40"
                                            : "text-amber-600 dark:text-amber-400 border-amber-500/40"
                                        }`}
                                      >
                                        {Math.round(confidenceScore * 100)}%
                                      </Badge>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </AccordionContent>
                  </AccordionItem>
                );
              })}
            </Accordion>
          </div>
        </ScrollArea>
      </CardContent>
    </Card>
  );
}

/**
 * Item type badge
 */
function ItemTypeBadge({ type }) {
  const tUi = useUiText();
  const config = {
    action: { color: "text-muted-foreground border-border", label: "Action" },
    question: { color: "text-muted-foreground border-border", label: "Question" },
    topic: { color: "text-muted-foreground border-border", label: "Topic" },
    slot: { color: "text-sky-700 dark:text-sky-300 border-sky-500/40", label: "Data" },
  };
  const { color, label } = config[type] || { color: "bg-muted", label: type };

  return (
    <Badge variant="outline" className={`text-[10px] px-1.5 py-0 ${color}`}>
      {tUi(label)}
    </Badge>
  );
}

/**
 * Read-only Transcription Card
 */
function TranscriptionCardReadOnly({ transcriptions }) {
  const tUi = useUiText();
  return (
    <Card className="flex flex-col overflow-hidden border border-border">
      <CardHeader className="py-3 px-4 border-b shrink-0">
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-sky-500/10">
            <MessageSquare className="h-3.5 w-3.5 text-sky-500" />
          </span>{tUi("Live Transcription")}{transcriptions.length > 0 && (
            <Badge variant="outline" className="ml-auto text-xs text-sky-600 dark:text-sky-400 border-sky-500/40">
              {transcriptions.length}{tUi(" messages")}</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex-1 min-h-0 p-0 overflow-hidden">
        <ScrollArea className="h-full">
          <div className="p-4 space-y-3">
            {transcriptions.length === 0 ? (
              <div className="text-center text-muted-foreground py-8">
                <MessageSquare className="h-8 w-8 mx-auto mb-2 opacity-30" />
                <p className="text-sm">{tUi("No transcription data")}</p>
              </div>
            ) : (
              transcriptions.map((t, idx) => (
                <TranscriptionBubbleReadOnly key={t.id || idx} transcription={t} />
              ))
            )}
          </div>
        </ScrollArea>
      </CardContent>
    </Card>
  );
}

/**
 * Single transcription bubble (read-only)
 */
function formatSttConfidencePercent(confidence) {
  if (confidence === null || confidence === undefined || confidence === "") return null;
  const numeric = typeof confidence === "number" ? confidence : Number(confidence);
  if (!Number.isFinite(numeric)) return null;
  return Math.round(Math.min(1, Math.max(0, numeric)) * 100);
}

function TranscriptionBubbleReadOnly({ transcription }) {
  const tUi = useUiText();
  const isCustomer = transcriptSpeaker(transcription.track) === "customer";
  const isAssistant = transcriptSpeaker(transcription.track) === "assistant";
  const sentiment = transcription.sentiment;
  const sentimentScore = transcription.sentimentScore;
  const intent = transcription.intent;
  const sttConfidencePercent = formatSttConfidencePercent(transcription.confidence);

  const SentimentIcon = sentiment === "positive" ? Smile :
    sentiment === "negative" ? Frown : Meh;

  const sentimentBadgeClass = sentiment === "positive"
    ? "text-emerald-600 dark:text-emerald-400 border-emerald-500/40 bg-emerald-500/10"
    : sentiment === "negative"
    ? "text-red-600 dark:text-red-400 border-red-500/40 bg-red-500/10"
    : "text-amber-600 dark:text-amber-400 border-amber-500/40 bg-amber-500/10";

  return (
    <div data-speaker={transcriptSpeaker(transcription.track)} className={`flex flex-col ${isAssistant ? "items-center" : isCustomer ? "items-start" : "items-end"}`}>
      {/* Speaker label */}
      <div className={`flex items-center gap-1 mb-1 text-xs ${
        isAssistant ? "text-violet-600 dark:text-violet-400" : isCustomer ? "text-sky-600 dark:text-sky-400" : "text-emerald-600 dark:text-emerald-400 flex-row-reverse"
      }`}>
        {isAssistant ? <Bot className="h-3 w-3" /> : isCustomer ? <User className="h-3 w-3" /> : <Headphones className="h-3 w-3" />}
        <span className="font-medium">{tUi(transcriptSpeakerLabel(transcription.track))}</span>
      </div>

      {/* Message bubble */}
      <div className={`${isAssistant ? "w-full" : "max-w-[90%]"} rounded-xl px-3 py-2 border ${
        isAssistant ? "bg-violet-500/10 border-violet-500/30" : isCustomer
          ? "bg-sky-500/10 border-sky-500/20 rounded-tl-sm"
          : "bg-emerald-500/10 border-emerald-500/20 text-foreground rounded-tr-sm"
      }`}>
        <p className="text-sm leading-relaxed">{transcription.transcript}</p>
      </div>

      <TranscriptTranslation turn={transcription} isCustomer={isCustomer} />

      {/* Intent, sentiment, and STT confidence badges */}
      {(intent || sentiment || sttConfidencePercent !== null) && (
        <div className={`flex items-center gap-1.5 mt-1 ${
          isCustomer || isAssistant ? "" : "flex-row-reverse"
        }`}>
          {sttConfidencePercent !== null && (
            <Badge
              variant="outline"
              className="text-[10px] text-muted-foreground"
              title={tUi("Speech-to-text recognition confidence from Telnyx Standalone STT")}
            >
              <Activity className="h-3 w-3 mr-1" />{tUi("STT ")}{sttConfidencePercent}%
            </Badge>
          )}
          {intent && (
            <Badge variant="outline" className="text-[10px] text-violet-600 dark:text-violet-400 border-violet-500/40">
              <Target className="h-3 w-3 mr-1" />
              {intent === UNRECOGNIZED_INTENT ? tUi("Unrecognized") : intent}
            </Badge>
          )}
          {sentiment && (
            <Badge variant="outline" className={`text-[10px] capitalize ${sentimentBadgeClass}`}>
              <SentimentIcon className="h-3 w-3 mr-1" />
              {sentiment}
              {typeof sentimentScore === "number" && (
                <span className="ml-1">{sentimentScore}</span>
              )}
            </Badge>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Suggestions History Card
 */
function SuggestionsHistoryCard({ suggestions }) {
  const tUi = useUiText();
  const [copiedId, setCopiedId] = useState(null);

  const handleCopy = (suggestion, idx) => {
    const key = suggestion.id || idx;
    try {
      navigator.clipboard?.writeText(suggestion.text);
      setCopiedId(key);
      setTimeout(() => setCopiedId((cur) => (cur === key ? null : cur)), 2000);
    } catch {}
  };

  return (
    <Card className="flex flex-col overflow-hidden border border-border">
      <CardHeader className="py-3 px-4 border-b shrink-0">
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-violet-500/10">
            <Sparkles className="h-3.5 w-3.5 text-violet-500" />
          </span>{tUi("Suggested Responses")}{suggestions.length > 0 && (
            <Badge variant="outline" className="ml-auto text-xs text-violet-600 dark:text-violet-400 border-violet-500/40">
              {suggestions.length}{tUi(" suggestions")}</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex-1 min-h-0 p-0 overflow-hidden">
        <ScrollArea className="h-full overflow-x-hidden">
          <div className="px-3 py-3 space-y-3 max-w-full min-w-0 overflow-x-hidden">
            {suggestions.length === 0 ? (
              <div className="text-center text-muted-foreground py-8">
                <Sparkles className="h-8 w-8 mx-auto mb-2 opacity-30" />
                <p className="text-sm">{tUi("No suggestions recorded")}</p>
                <p className="text-xs mt-1">{tUi("Suggestions will appear when workflow data is saved")}</p>
              </div>
            ) : (
              suggestions.map((suggestion, idx) => {
                const key = suggestion.id || idx;
                const isCopied = copiedId === key;
                const isLatest = idx === suggestions.length - 1;

                return (
                  <div
                    key={key}
                    className={`group w-full max-w-full min-w-0 box-border overflow-hidden p-3 rounded-lg border transition-all cursor-pointer ${
                      isLatest
                        ? "border-violet-500/40 bg-violet-500/5 hover:border-violet-500/60 hover:bg-violet-500/10"
                        : "border-border/50 bg-muted/20 hover:border-border hover:bg-muted/40"
                    }`}
                    onClick={() => handleCopy(suggestion, idx)}
                  >
                    {/* Context badge */}
                    <div className="flex flex-wrap items-center gap-1.5 mb-2 min-w-0 max-w-full overflow-hidden">
                      <Badge
                        variant="outline"
                        className={`text-[10px] max-w-full min-w-0 overflow-hidden truncate ${
                          isLatest ? "text-foreground border-border" : "text-muted-foreground"
                        }`}
                      >
                        <span className="truncate">{suggestion.stageName}</span>
                      </Badge>
                      <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                      <Badge
                        variant="outline"
                        className={`text-[10px] max-w-full min-w-0 overflow-hidden truncate ${
                          isLatest ? "text-foreground border-border" : "text-muted-foreground"
                        }`}
                      >
                        <span className="truncate">{suggestion.itemLabel}</span>
                      </Badge>
                      {isLatest && (
                        <Badge variant="outline" className="text-[10px] text-violet-600 dark:text-violet-400 border-violet-500/50 bg-violet-500/10 shrink-0">{tUi("Current")}</Badge>
                      )}
                    </div>

                    {/* Suggestion text */}
                    <div className="flex items-start gap-2">
                      <Bot className={`h-4 w-4 mt-0.5 shrink-0 ${
                        isLatest ? "text-violet-500" : "text-muted-foreground"
                      }`} />
                      <div className="flex-1 min-w-0">
                        <p className={`text-sm leading-relaxed whitespace-pre-wrap break-words ${
                          isLatest ? "font-medium" : "text-muted-foreground"
                        }`}>
                          &ldquo;{suggestion.text}&rdquo;
                        </p>

                        {/* Slot options badges */}
                        {suggestion.slotOptions && suggestion.slotOptions.length > 0 && (
                          <div className="flex flex-wrap gap-1 mt-2">
                            {suggestion.slotOptions.map((opt) => (
                              <Badge
                                key={opt}
                                variant="outline"
                                className="text-[10px] text-muted-foreground"
                              >
                                {opt}
                              </Badge>
                            ))}
                          </div>
                        )}

                        <div className="flex items-center gap-2 mt-2">
                          <span className={`text-xs flex items-center gap-1 ${
                            isCopied
                              ? "text-emerald-600 dark:text-emerald-400"
                              : isLatest
                                ? "text-muted-foreground group-hover:text-foreground"
                                : "text-muted-foreground"
                          }`}>
                            {isCopied ? (
                              <>
                                <CheckCheck className="h-3 w-3" />{tUi("Copied!")}</>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />{tUi("Click to copy")}</>
                            )}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </ScrollArea>
      </CardContent>
    </Card>
  );
}

/**
 * Read-only Progress Bar
 */
function WorkflowProgressBarReadOnly({
  stages,
  itemStatuses,
  completionPercentage,
  completedItems,
  totalItems,
  isComplete,
}) {
  const tUi = useUiText();
  const skippedItems = Object.values(itemStatuses).filter(s => s.status === "skipped").length;

  return (
    <div className="bg-card border border-border rounded-lg p-3">
      <div className="flex items-center gap-4">
        {/* Stage indicators */}
        <div className="flex items-center gap-1 shrink-0">
          {stages.map((stage, index) => {
            const completion = getStageCompletion(stage, itemStatuses);
            return (
              <div
                key={stage.id}
                className={`flex items-center ${index < stages.length - 1 ? "gap-1" : ""}`}
                title={tUi("{value0}: {value1}/{value2}", { value0: stage.name, value1: completion.completed, value2: completion.total })}
              >
                <div
                  className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium ${
                    completion.isComplete
                      ? "bg-emerald-600 text-white"
                      : completion.completed > 0
                      ? "bg-primary/60 text-primary-foreground"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {completion.isComplete ? (
                    <CheckCircle className="h-3.5 w-3.5" />
                  ) : (
                    index + 1
                  )}
                </div>
                {index < stages.length - 1 && (
                  <ChevronRight className="h-3 w-3 text-muted-foreground" />
                )}
              </div>
            );
          })}
        </div>

        {/* Progress bar */}
        <div className="flex-1">
          <Progress value={completionPercentage} className="h-2" indicatorClassName="bg-emerald-600" />
        </div>

        {/* Stats */}
        <div className="flex items-center gap-3 shrink-0 text-sm">
          <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
            <CheckCircle className="h-3.5 w-3.5" />
            {completedItems}
          </span>
          {skippedItems > 0 && (
            <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400">
              <SkipForward className="h-3.5 w-3.5" />
              {skippedItems}
            </span>
          )}
          <span className="text-muted-foreground">/ {totalItems}</span>
          <Badge
            variant="outline"
            className={`text-sm font-bold ${
              isComplete
                ? "text-emerald-600 dark:text-emerald-400 border-emerald-500/40"
                : "text-foreground border-border"
            }`}
          >
            {completionPercentage}%
          </Badge>
        </div>
      </div>
    </div>
  );
}

/**
 * Helper: Calculate stage completion
 */
function getStageCompletion(stage, itemStatuses) {
  if (!stage?.items) return { completed: 0, total: 0, isComplete: false };

  const total = stage.items.length;
  const completed = stage.items.filter((item) => {
    const status = itemStatuses[item.id];
    return status?.status === "completed";
  }).length;

  return {
    completed,
    total,
    isComplete: completed === total && total > 0,
  };
}
