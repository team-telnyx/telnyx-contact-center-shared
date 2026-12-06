"use client";
import { intentSignal } from "@/lib/agent-assist/linked-intent.mjs";
import { contextForFinal } from "@/lib/agent-assist/turn-context.mjs";
import { UNRECOGNIZED_INTENT } from "@/lib/agent-assist/turn-analysis-config.mjs";
import VisualPhotoGallery from "./VisualPhotoGallery";
import { transcriptSpeaker, transcriptSpeakerLabel } from "@/lib/agent-assist/transcription-speaker.mjs";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { createPortal } from "react-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Progress } from "@/components/ui/progress";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import useWorkflowStore, { useSlotsFilled } from "@/lib/stores/workflow-store";
import useActiveCallStore from "@/lib/stores/active-call-store";
import InsightMarkdown from "./InsightMarkdown";
import {
  ClipboardList,
  MessageSquare,
  Sparkles,
  CheckCircle,
  Loader2,
  Copy,
  CheckCheck,
  User,
  Headphones,
  Bot,
  ChevronRight,
  Smile,
  Meh,
  Frown,
  Pencil,
  Check,
  X,
  ChevronDown,
  ChevronUp,
  Brain,
  Heart,
  AlertCircle,
  Activity,
  Target,
  Volume2,
  Languages,
  DatabaseZap,
  ArrowDown,
} from "lucide-react";
import { notify } from "@/components/ToastNotify";
import { normalizeLanguageCode as normalizeBaseLanguageCode } from "@/lib/language-code-utils";
import { TranscriptTranslation, displayedTranslation } from "./TranscriptTranslation";
import { configuredCallerLanguage, transcriptTranslationLanguages } from "@/lib/agent-assist/translation-languages.mjs";
import { resolveSuggestedResponseTarget, isItemStillRelevantInStage } from "@/lib/agent-assist/suggestion-target-resolver.mjs";
import { hasSlotValue, pickSlotValue, formatSlotDisplay } from "@/lib/agent-assist/slot-display.mjs";
import { upsertSuggestionByTarget } from "@/lib/agent-assist/suggestion-dedup.mjs";
import { findTranscriptIdForUtterance } from "@/lib/agent-assist/slot-utterance-match.mjs";
import { isReadBackItem } from "@/lib/agent-assist/readback.mjs";
import { resolveFastSuggestionTemplate } from "@/lib/agent-assist/suggestion-templates.mjs";

/**
 * AgentAssistWorkflow Component
 * 
 * Redesigned 3-column layout with:
 * 1. Workflow Stages & Items (left) - Accordions with checkboxes
 * 2. Live Transcription (center) - Chat bubbles with intent/sentiment
 * 3. Suggested Responses (right) - AI suggestions to copy
 * 4. Progress Bar (bottom) - Overall completion
 */
export function AgentAssistWorkflow({ interactionId, workflowId, interaction }) {
  const tUi = useUiText();
  const {
    session,
    stages,
    itemStatuses,
    isLoading,
    isAnalyzing,
    error,
    completionPercentage,
    completedItems,
    totalItems,
    aiHandoff,
    fetchSession,
    startWorkflow,
    analyzeTranscriptBatch,
    completeItem,
    skipItem,
    setAiAssisted,
    setAiDataLoading,
    applyAiHandoffData,
    clearSession,
  } = useWorkflowStore();

  // Get transcriptions and call state from active call store
  const transcriptions = useActiveCallStore((state) => state.transcriptions);
  const callState = useActiveCallStore((state) => state.call?.state);
  const activeCall = useActiveCallStore((state) => state.call);
  const contactCenter = useActiveCallStore((state) => state.contactCenter);
  const hydrateTranscriptions = useActiveCallStore(
    (state) => state.hydrateTranscriptions,
  );

  // AI Handoff polling timeout ref
  const aiPollTimeoutRef = useRef(null);
  const aiPollCountRef = useRef(0);
  // Map transcript id -> last analyzed text. Coalesced Flux fragments reuse the
  // same bubble id with longer text; comparing text lets us re-queue analyze.
  const analyzedTranscriptionIdsRef = useRef(new Map());
  const intentSignalRef = useRef(null);
  // Per-bubble debounce state plus a bounded latest-value queue. A single
  // global trailing timer could be reset forever by unrelated STT partials;
  // a promise-per-event FIFO could then preserve obsolete versions of a
  // coalesced bubble behind one slow model call. These maps keep at most one
  // pending version per transcript id while retaining ordered HTTP requests.
  const pendingAnalysisTimersRef = useRef(new Map());
  const analysisQueueRef = useRef(new Map());
  const analysisDrainRunningRef = useRef(false);
  const analysisDrainTimerRef = useRef(null);
  // Guards the "Initialize workflow session" effect below against React Strict
  // Mode's double-invoke-on-mount: InteractionDetail fully unmounts this
  // component whenever `interaction` is momentarily falsy between calls, so
  // every new call is a fresh mount, and Strict Mode runs the effect twice.
  // Without this, both copies call fetchSession then (finding nothing yet)
  // both call startWorkflow for the same interaction — the loser gets a 409.
  const initializedSessionKeyRef = useRef(null);
  const [dataActionStatuses, setDataActionStatuses] = useState({});
  const [disabledButtonIds, setDisabledButtonIds] = useState(new Set());
  const [headerActionsTarget, setHeaderActionsTarget] = useState(null);
  const AI_POLL_MAX_ATTEMPTS = 10; // 10 attempts * 3 seconds = 30 seconds
  const AI_POLL_INTERVAL_MS = 3000;

  // Check if interaction has ai_call_control_id (AI assisted call)
  const aiCallControlId = useMemo(() => {
    return interaction?.metadata?.ai_call_control_id || 
           interaction?.ai_call_control_id || 
           activeCall?.aiCallControlId ||
           contactCenter?.aiCallControlId ||
           null;
  }, [interaction, activeCall, contactCenter]);

  const assistConfig = interaction?.metadata?.agent_assist_config || {};
  const showSttConfidence = assistConfig.enable_stt_confidence !== false;
  const showLlmConfidence = assistConfig.enable_llm_confidence !== false;
  const translationEnabled =
    assistConfig.assist_type === "workflows" &&
    assistConfig.enable_translation === true;
  const interactionMetadata = {
    ...(interaction?.metadata || {}),
    ...(activeCall?.metadata || {}),
    ...(contactCenter?.metadata || {}),
  };
  const callerLanguage = configuredCallerLanguage(interactionMetadata)
    || normalizeBaseLanguageCode(interactionMetadata.caller_language, { fallback: null, preserveAuto: false });
  const agentLanguage = normalizeBaseLanguageCode(interactionMetadata.agent_language, { fallback: null, preserveAuto: false });

  const translationLanguages = useMemo(() => {
    return transcriptTranslationLanguages(transcriptions || []);
  }, [transcriptions]);

  const workflowDataActionButtons = useMemo(
    () => (Array.isArray(session?.data_action_buttons) ? session.data_action_buttons : []),
    [session?.data_action_buttons],
  );

  useEffect(() => {
    setHeaderActionsTarget(document.getElementById("interaction-detail-header-actions"));
  }, []);

  async function runWorkflowDataAction(button) {
    if (!session?.id || !button?.id || disabledButtonIds.has(button.id)) return;
    setDataActionStatuses((current) => ({
      ...current,
      [button.id]: { status: "running", message: "Running data action..." },
    }));
    try {
      const res = await fetch("/api/agent-assist/workflow/data-action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          sessionId: session.id,
          interactionId,
          buttonId: button.id,
          button,
          slotsFilled,
          context: { interaction },
        }),
      });
      const data = await res.json();
      const actionStatus = data.dataAction || data;
      const normalizedStatus = String(actionStatus.status || (data.ok ? "success" : "error")).toLowerCase();
      const nextStatus = {
        status: normalizedStatus,
        success: data.ok !== false && actionStatus.success !== false,
        message: actionStatus.message || (data.ok ? "Data action completed." : data.error || "Data action failed."),
      };
      setDataActionStatuses((current) => ({ ...current, [button.id]: nextStatus }));
      notify({
        title: tUi("Form Submit Status: {value0}", {value0: nextStatus.status}),
        description: nextStatus.message,
        variant: nextStatus.success ? "success" : "error",
      });
      if (nextStatus.success && button.one_click === true) {
        setDisabledButtonIds((current) => new Set([...current, button.id]));
      }
    } catch (err) {
      const message = err?.message || "Data action failed.";
      setDataActionStatuses((current) => ({ ...current, [button.id]: { status: "error", success: false, message } }));
      notify({ title: "Data action failed", description: message, variant: "error" });
    }
  }

  // Set AI assisted flag when ai_call_control_id is detected
  useEffect(() => {
    if (aiCallControlId && !aiHandoff.isAiAssisted) {
      console.log("[AgentAssistWorkflow] AI-assisted call detected:", aiCallControlId);
      setAiAssisted(true);
    }
  }, [aiCallControlId, aiHandoff.isAiAssisted, setAiAssisted]);

  // Listen for ai_handoff_data events forwarded by ContactCenterStreamProvider
  useEffect(() => {
    if (!interactionId) return;

    const handleAiHandoff = (event) => {
      const data = event.detail;
      if (data?.interactionId !== interactionId) return;

      applyAiHandoffData(data.data);

      const slotCount = Object.keys(data.data?.slots_filled || {}).length;
      notify({
        title: "🤖 AI data received",
        description: slotCount > 0
          ? tUi("Pre-filled slots: {value0}", {value0: slotCount})
          : "Call summary and sentiment available",
        variant: "success",
      });

      if (aiPollTimeoutRef.current) {
        clearTimeout(aiPollTimeoutRef.current);
        aiPollTimeoutRef.current = null;
      }
    };

    window.addEventListener("contact-center:ai-handoff-data", handleAiHandoff);
    return () => window.removeEventListener("contact-center:ai-handoff-data", handleAiHandoff);
  }, [interactionId, applyAiHandoffData]);

  // Polling fallback for AI data when SSE hasn't delivered
  useEffect(() => {
    if (!aiHandoff.isAiAssisted || aiHandoff.aiDataReceived || !interactionId) {
      return;
    }

    const pollAiContext = async () => {
      if (aiPollCountRef.current >= AI_POLL_MAX_ATTEMPTS) {
        console.log("[AgentAssistWorkflow] AI data poll timeout reached, giving up");
        setAiDataLoading(false);
        return;
      }

      try {
        const res = await fetch(
          `/api/agent-assist/workflow/ai-context?interactionId=${encodeURIComponent(interactionId)}`
        );
        const result = await res.json();

        if (result.status === "available" && result.data) {
          console.log("[AgentAssistWorkflow] AI data received via polling:", result.data);
          applyAiHandoffData(result.data);
          
          const slotCount = Object.keys(result.data?.slots_filled || {}).length;
          notify({
            title: "🤖 AI data received",
            description: slotCount > 0 
              ? tUi("Pre-filled slots: {value0}", {value0: slotCount})
              : "Call summary and sentiment available",
            variant: "success",
          });
          return;
        }

        // Still pending, schedule next poll
        aiPollCountRef.current++;
        aiPollTimeoutRef.current = setTimeout(pollAiContext, AI_POLL_INTERVAL_MS);
      } catch (err) {
        console.error("[AgentAssistWorkflow] AI context poll error:", err);
        aiPollCountRef.current++;
        aiPollTimeoutRef.current = setTimeout(pollAiContext, AI_POLL_INTERVAL_MS);
      }
    };

    // Start polling after a short delay (give SSE a chance first)
    aiPollTimeoutRef.current = setTimeout(pollAiContext, 2000);

    return () => {
      if (aiPollTimeoutRef.current) {
        clearTimeout(aiPollTimeoutRef.current);
      }
    };
  }, [aiHandoff.isAiAssisted, aiHandoff.aiDataReceived, interactionId, applyAiHandoffData, setAiDataLoading]);

  // Track suggestions for saving to history (use refs directly for unmount access)
  const suggestionsRef = useRef([]);
  const transcriptionsRef = useRef([]);
  const sessionIdRef = useRef(null);
  const hasSavedRef = useRef(false);

  // Keep refs updated synchronously
  transcriptionsRef.current = transcriptions;
  if (session?.id) {
    sessionIdRef.current = session.id;
  }

  // Function to save workflow history
  const saveWorkflowHistory = useCallback(() => {
    const currentSessionId = sessionIdRef.current;
    if (!currentSessionId) {
      console.log("[AgentAssistWorkflow] Cannot save - no session ID");
      return;
    }
    
    if (hasSavedRef.current) {
      console.log("[AgentAssistWorkflow] Already saved, skipping");
      return;
    }
    
    const currentTranscriptions = transcriptionsRef.current;
    const currentSuggestions = suggestionsRef.current;
    
    console.log("[AgentAssistWorkflow] Saving history:", {
      sessionId: currentSessionId,
      transcriptionsCount: currentTranscriptions.length,
      suggestionsCount: currentSuggestions.length,
    });

    if (currentTranscriptions.length === 0 && currentSuggestions.length === 0) {
      console.log("[AgentAssistWorkflow] No data to save");
      return;
    }

    hasSavedRef.current = true;

    // Fire and forget - save history data
    fetch("/api/agent-assist/workflow/save-history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: currentSessionId,
        transcriptions: currentTranscriptions.filter(t => t.isFinal).map(t => ({
          id: t.id,
          transcriptionKey: t.transcriptionKey,
          translationExpected: t.translationExpected,
          translation: t.translation || undefined,
          transcript: t.transcript,
          track: t.track,
          timestamp: t.timestamp,
          isFinal: t.isFinal,
          sentiment: t.sentiment,
          sentimentScore: t.sentimentScore,
          intent: t.intent,
          tags: t.tags,
          confidence: t.confidence,
          source: t.source,
          provider: t.provider,
          model: t.model,
        })),
        suggestions: currentSuggestions.map(s => ({
          id: s.id,
          text: s.text,
          stageName: s.stageName,
          itemId: s.itemId,
          itemLabel: s.itemLabel,
          itemType: s.itemType,
          slotOptions: s.slotOptions,
          timestamp: s.timestamp,
        })),
      }),
    }).then(res => {
      if (res.ok) {
        console.log("[AgentAssistWorkflow] History saved successfully");
      } else {
        console.error("[AgentAssistWorkflow] Failed to save history:", res.status);
        hasSavedRef.current = false; // Allow retry
      }
    }).catch(err => {
      console.error("[AgentAssistWorkflow] Failed to save history:", err);
      hasSavedRef.current = false; // Allow retry
    });
  }, []);

  // Save when call ends (detected by call state change or call becoming null)
  useEffect(() => {
    // If call state changes to hangup/completed, or call becomes null
    if (!activeCall || callState === "hangup" || callState === "completed") {
      if (sessionIdRef.current && !hasSavedRef.current) {
        console.log("[AgentAssistWorkflow] Call ended, saving history. callState:", callState);
        saveWorkflowHistory();
      }
    }
  }, [activeCall, callState, saveWorkflowHistory]);

  // Also save on unmount as backup
  useEffect(() => {
    return () => {
      if (!hasSavedRef.current) {
        console.log("[AgentAssistWorkflow] Unmounting, saving history");
        saveWorkflowHistory();
      }
    };
  }, [saveWorkflowHistory]);

  // Callback for when suggestions change - update ref directly for unmount access
  const handleSuggestionsChange = useCallback((suggestions) => {
    suggestionsRef.current = suggestions;
  }, []);

  // Initialize workflow session
  useEffect(() => {
    if (!interactionId) return;
    if (interaction?.metadata?.preview_only === true) return;

    // Skip if this exact interaction+workflow was already (or is already being)
    // initialized — see initializedSessionKeyRef declaration above for why.
    const sessionKey = `${interactionId}:${workflowId}`;
    if (initializedSessionKeyRef.current === sessionKey) return;
    initializedSessionKeyRef.current = sessionKey;

    // Eagerly clear stale state from any previous call so the suggestion resolver
    // never reads old slotsFilled / itemStatuses while fetchSession is in flight.
    // Passing interactionId sets activeInteractionId immediately, so a
    // late-arriving fetchSession/analyzeTranscript response from the PREVIOUS
    // call can recognize it's stale once it resolves and skip applying itself.
    clearSession(interactionId);
    analyzedTranscriptionIdsRef.current = new Map();
    for (const pending of pendingAnalysisTimersRef.current.values()) {
      clearTimeout(pending.timer);
    }
    pendingAnalysisTimersRef.current.clear();
    analysisQueueRef.current.clear();
    if (analysisDrainTimerRef.current) {
      clearTimeout(analysisDrainTimerRef.current);
      analysisDrainTimerRef.current = null;
    }

    fetchSession(interactionId).then((existingSession) => {
      const previousTranscriptions =
        existingSession?.agent_assist_history?.transcriptions;
      if (Array.isArray(previousTranscriptions)) {
        hydrateTranscriptions(previousTranscriptions);
      }
      if (!existingSession && workflowId) {
        startWorkflow(interactionId, workflowId).catch((err) => {
          console.error("[AgentAssistWorkflow] Failed to start workflow:", err);
        });
      }
    }).catch((err) => {
      console.error("[AgentAssistWorkflow] Failed to fetch session:", err);
    });
  }, [interactionId, workflowId, interaction?.metadata?.preview_only, fetchSession, startWorkflow, clearSession, hydrateTranscriptions]);

  const drainAnalysisQueue = useCallback(async () => {
    if (analysisDrainRunningRef.current) return;
    analysisDrainRunningRef.current = true;
    try {
      while (analysisQueueRef.current.size > 0) {
        const queued = Array.from(analysisQueueRef.current.values());
        analysisQueueRef.current.clear();
        const activeInteractionId = useWorkflowStore.getState().activeInteractionId;
        const active = queued.filter((item) => item.interactionId === activeInteractionId);
        if (active.length === 0) continue;
        try {
          const currentBatch = active.filter(item => !item.intentOnly);
          if (currentBatch.length) await analyzeTranscriptBatch(currentBatch.map(({ transcriptionId, transcript, speaker, speech, intervening, recentContext }) => ({
            transcriptionId, transcript, speaker, speech, intervening, recentContext,
          })));
          for (const signal of active.filter(item => item.intentOnly)) {
            const state = useWorkflowStore.getState();
            if (state.activeInteractionId !== signal.interactionId || signal.sessionId !== state.session?.id) continue;
            const latest = transcriptionsRef.current;
            const turn = latest.find(t => t.id === signal.transcriptionId);
            const fresh = intentSignal(state.session, turn, latest);
            const status = state.itemStatuses?.[signal.intentItemId];
            if (fresh && fresh.intent === signal.intent && fresh.transcript === signal.transcript &&
                !status?.is_manual_edit && status?.status !== "suggested" && status?.extracted_value !== signal.intent) {
              await analyzeTranscriptBatch([fresh]);
            }
          }
        } catch (err) {
          console.error("[AgentAssistWorkflow] Analysis error:", err);
        }
      }
    } finally {
      analysisDrainRunningRef.current = false;
      if (analysisQueueRef.current.size > 0 && !analysisDrainTimerRef.current) {
        analysisDrainTimerRef.current = setTimeout(() => {
          analysisDrainTimerRef.current = null;
          void drainAnalysisQueue();
        }, 0);
      }
    }
  }, [analyzeTranscriptBatch]);

  const enqueueAnalysis = useCallback((utterance) => {
    // Map.set replaces a stale queued version of the same growing STT bubble.
    if (utterance.intentOnly) analysisQueueRef.current.set("intent:" + utterance.transcriptionId, utterance);
    else analysisQueueRef.current.set(utterance.transcriptionId, utterance);
    if (!analysisDrainRunningRef.current && !analysisDrainTimerRef.current) {
      // A tiny collection window preserves batching for finals that become due
      // together without materially increasing user-visible latency.
      analysisDrainTimerRef.current = setTimeout(() => {
        analysisDrainTimerRef.current = null;
        void drainAnalysisQueue();
      }, 25);
    }
  }, [drainAnalysisQueue]);

  // Analyze new transcriptions as they come in
  useEffect(() => {
    if (!session || transcriptions.length === 0) return;
    if (assistConfig.auto_detect_completion === false) return;

    const needsAnalyze = (transcription) => {
      if (!transcription?.isFinal || !transcription?.id) return false;
      // These utterances were already analyzed by the previous agent segment;
      // the durable workflow session loaded above contains their effects.
      if (transcription.historyHydrated === true || (session.adaptive_assist && transcription.supersededInterim)) return false;
      const prevText = analyzedTranscriptionIdsRef.current.get(transcription.id);
      if (prevText === undefined) return true;
      // Coalesce grew the bubble — re-analyze the merged utterance.
      return String(prevText) !== String(transcription.transcript || "");
    };

    const liveIds = new Set(transcriptions.map((item) => item?.id).filter(Boolean));
    for (const [id, pending] of pendingAnalysisTimersRef.current.entries()) {
      if (!liveIds.has(id)) {
        clearTimeout(pending.timer);
        pendingAnalysisTimersRef.current.delete(id);
      }
    }

    const now = Date.now();
    for (const transcription of transcriptions.filter(needsAnalyze)) {
      const text = String(transcription.transcript || "");
      const existing = pendingAnalysisTimersRef.current.get(transcription.id);
      // An unrelated partial/final changed the array, but this bubble did not:
      // keep its original timer instead of globally restarting the debounce.
      if (existing?.text === text && (!session.adaptive_assist || existing.speechFinal === transcription.speechFinal)) continue;
      if (existing) clearTimeout(existing.timer);
      const firstSeenAt = existing?.firstSeenAt || now;
      const elapsed = now - firstSeenAt;
      const delay = session.adaptive_assist && transcription.speechFinal !== false && (!existing || transcription.speechFinal === true)
        ? 0
        : Math.max(0, Math.min(500, 1500 - elapsed));
      const timer = setTimeout(() => {
        pendingAnalysisTimersRef.current.delete(transcription.id);
        const latest = transcriptionsRef.current;
        const current = latest.find((item) => item?.id === transcription.id);
        if (!current || !needsAnalyze(current)) return;
        const currentText = String(current.transcript || "");
        analyzedTranscriptionIdsRef.current.set(current.id, currentText);
        const at = latest.findIndex((item) => item?.id === current.id);
        const timed = session.adaptive_assist ? contextForFinal(latest, current) : null;
        const recentContext = timed?.recentContext ?? (at > 0 ? latest.slice(0, at) : [])
          .filter((item) => item?.isFinal && item?.transcript)
          .slice(-4).map((item) => ({ speaker: item.track, text: item.transcript }));
        enqueueAnalysis({
          transcriptionId: current.id,
          interactionId,
          transcript: currentText,
          speaker: current.track,
          recentContext,
          speech: !!(current.provider || current.model || current.speechFinal != null || current.callControlId),
          intervening: timed?.intervening,
        });
      }, delay);
      pendingAnalysisTimersRef.current.set(transcription.id, { timer, text, firstSeenAt, speechFinal: transcription.speechFinal });
    }
    if (session.adaptive_assist && session.intent_item_id) {
      const last = transcriptions.findLast(t => !t.historyHydrated && ["customer","inbound"].includes(t.track));
      const signal = intentSignal(session,last,transcriptions);
      const key = signal && JSON.stringify([session.id,signal.transcriptionId,signal.intent,signal.transcript]);
      if (signal && key !== intentSignalRef.current) {
        intentSignalRef.current = key;
        enqueueAnalysis({...signal,interactionId,sessionId:session.id});
      }
    }
  }, [session, transcriptions, assistConfig.auto_detect_completion, interactionId, enqueueAnalysis]);

  useEffect(() => () => {
    for (const pending of pendingAnalysisTimersRef.current.values()) {
      clearTimeout(pending.timer);
    }
    pendingAnalysisTimersRef.current.clear();
    analysisQueueRef.current.clear();
    if (analysisDrainTimerRef.current) clearTimeout(analysisDrainTimerRef.current);
  }, []);

  // Find the current slot that needs filling (for suggested response)
  // MUST be before any conditional returns to maintain hook order
  const slotsFilled = useSlotsFilled();

  const currentSuggestionTarget = useMemo(() => {
    return resolveSuggestedResponseTarget({
      stages,
      itemStatuses,
      slotsFilled,
      transcriptions,
      adaptive: session?.adaptive_assist === true,
    });
  }, [stages, itemStatuses, slotsFilled, transcriptions, session?.adaptive_assist]);

  // Click slot -> jump transcript to exact utterance
  const [jumpTarget, setJumpTarget] = useState({ transcriptId: null, nonce: 0 });
  const requestJumpToUtterance = useCallback((sourceUtterance) => {
    const id = findTranscriptIdForUtterance(transcriptions, sourceUtterance);
    if (!id) return;
    setJumpTarget((prev) => ({ transcriptId: id, nonce: prev.nonce + 1 }));
  }, [transcriptions]);

  // Loading state
  if (isLoading && !session) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center text-muted-foreground">
          <Loader2 className="h-8 w-8 animate-spin mx-auto mb-2 text-muted-foreground" />
          <p className="text-sm">{tUi("Loading workflow...")}</p>
        </div>
      </div>
    );
  }

  // Error state
  if (error && !session) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center text-muted-foreground">
          <p className="text-sm text-red-500">{error}</p>
        </div>
      </div>
    );
  }

  // No session state
  if (!session) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center text-muted-foreground">
          <ClipboardList className="h-10 w-10 mx-auto mb-2 opacity-30" />
          <p className="text-sm">{tUi("No workflow active")}</p>
          <p className="text-xs mt-1">{tUi("Start a call to begin workflow")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {headerActionsTarget && workflowDataActionButtons.length > 0
        ? createPortal(
            <WorkflowDataActionsDropdown
              buttons={workflowDataActionButtons}
              statuses={dataActionStatuses}
              disabledButtonIds={disabledButtonIds}
              onRun={runWorkflowDataAction}
            />,
            headerActionsTarget,
          )
        : null}
      {/* AI Assisted Badge */}
      {aiHandoff.isAiAssisted && (
        <div className="shrink-0 mb-3">
          <AiHandoffIndicator 
            isLoading={aiHandoff.aiDataLoading}
            isReceived={aiHandoff.aiDataReceived}
            receivedAt={aiHandoff.receivedAt}
          />
        </div>
      )}

      {translationEnabled && (
        <div className="shrink-0 mb-3">
          <TranslationIndicator
            sourceLanguage={callerLanguage || translationLanguages?.callerLanguage}
            targetLanguage={agentLanguage || translationLanguages?.agentLanguage}
          />
        </div>
      )}

      {/* AI Summary & Sentiment Panel (when available) */}
      {(aiHandoff.aiSummary || aiHandoff.aiSentiment) && (
        <div className="shrink-0 mb-3">
          <AiSummaryPanel 
            summary={aiHandoff.aiSummary}
            sentiment={aiHandoff.aiSentiment}
          />
        </div>
      )}

      {/* 3 karty - równa szerokość, scrollable */}
      <div className="flex gap-4 flex-1 min-h-0 min-w-0 overflow-hidden">
        {/* Left: Workflow Stages & Items */}
        <WorkflowStagesCard
          aiCallControlId={aiCallControlId}
          stages={stages}
          itemStatuses={itemStatuses}
          isAnalyzing={isAnalyzing}
          onCompleteItem={completeItem}
          onSkipItem={skipItem}
          aiSlotsDetails={aiHandoff.slotsDetails}
          slotsFilled={slotsFilled}
          showLlmConfidence={showLlmConfidence}
          showExpandedStages={assistConfig.show_expanded_stages === true}
          onJumpToUtterance={requestJumpToUtterance}
          transcriptions={transcriptions}
        />

        {/* Center: Live Transcription */}
        <LiveTranscriptionCard
          transcriptions={transcriptions}
          translationConfig={interaction?.metadata?.agent_assist_config || {}}
          interactionId={interactionId}
          showSttConfidence={showSttConfidence}
          jumpTarget={jumpTarget}
        />

        {/* Right: Suggested Response (single) */}
        <SuggestedResponseCard 
          key={session.id}
          currentSlot={currentSuggestionTarget} 
          onSuggestionsChange={handleSuggestionsChange}
          isAiAssisted={aiHandoff.isAiAssisted}
          aiDataReceived={aiHandoff.aiDataReceived}
          aiDataLoading={aiHandoff.aiDataLoading}
        />
      </div>

      {/* Progress bar - fixed na dole */}
      <div className="shrink-0 mt-4">
        <WorkflowProgressBar
          stages={stages}
          itemStatuses={itemStatuses}
          completionPercentage={session?.completion_percentage ?? completionPercentage}
          completedItems={completedItems}
          totalItems={totalItems}
          isComplete={session?.status === "completed"}
          slotsFilled={slotsFilled}
        />
      </div>
    </div>
  );
}

function normalizeLanguageCode(language) {
  if (!language) return null;
  return String(language).toLowerCase();
}

function getLanguageFlag(language) {
  const normalized = normalizeLanguageCode(language);
  if (!normalized) return "🌐";

  const full = normalized.replace("_", "-");
  const base = full.split("-")[0];

  switch (full) {
    case "en-gb":
      return "🇬🇧";
    case "pt-br":
      return "🇧🇷";
    case "pt-pt":
      return "🇵🇹";
    case "zh-cn":
    case "zh-hans":
      return "🇨🇳";
    case "zh-tw":
    case "zh-hant":
      return "🇹🇼";
    default:
      break;
  }

  switch (base) {
    case "en":
      return "🇺🇸";
    case "pl":
      return "🇵🇱";
    case "es":
      return "🇪🇸";
    case "fr":
      return "🇫🇷";
    case "de":
      return "🇩🇪";
    case "it":
      return "🇮🇹";
    case "pt":
      return "🇵🇹";
    case "uk":
      return "🇺🇦";
    case "ru":
      return "🇷🇺";
    case "ja":
      return "🇯🇵";
    case "zh":
      return "🇨🇳";
    case "ko":
      return "🇰🇷";
    case "ar":
      return "🇸🇦";
    case "hi":
      return "🇮🇳";
    default:
      return "🌐";
  }
}

function formatLanguageLabel(language) {
  if (!language) return "Detecting";
  const normalized = normalizeLanguageCode(language);
  if (normalized === "auto") return "Auto-detect";
  const baseLanguage = normalized?.replace("_", "-").split("-")[0];
  if (!baseLanguage) return "Detecting";

  const languageNames = {
    en: "English",
    pl: "Polish",
    es: "Spanish",
    fr: "French",
    de: "German",
    it: "Italian",
    pt: "Portuguese",
    uk: "Ukrainian",
    ru: "Russian",
    ja: "Japanese",
    zh: "Chinese",
    ko: "Korean",
    ar: "Arabic",
    hi: "Hindi",
  };

  return languageNames[baseLanguage] || baseLanguage.toUpperCase();
}

function WorkflowDataActionsDropdown({ buttons = [], statuses = {}, disabledButtonIds = new Set(), onRun }) {
  const tUi = useUiText();
  if (buttons.length === 0) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5">
          <DatabaseZap className="h-3.5 w-3.5" />{tUi("Data Actions")}<ChevronDown className="h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel className="flex items-center justify-between gap-2 text-xs">
          <span>{tUi("Data Actions")}</span>
          <Badge variant="outline" className="text-[10px]">{tUi("Form Submit Status")}</Badge>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {buttons.map((button) => {
          const status = statuses[button.id];
          const running = status?.status === "running";
          const disabled = running || disabledButtonIds.has(button.id);
          const success = status?.success === true;
          const failed = status?.success === false;
          return (
            <DropdownMenuItem
              key={button.id}
              disabled={disabled}
              onSelect={(event) => {
                event.preventDefault();
                if (!disabled) onRun?.(button);
              }}
              className="flex cursor-pointer flex-col items-start gap-0.5"
            >
              <span className="flex w-full items-center gap-2">
                {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <DatabaseZap className="h-3.5 w-3.5" />}
                <span className="min-w-0 flex-1 truncate">{button.label || tUi("Data action")}</span>
                {button.one_click ? <Badge variant="outline" className="text-[10px]">{tUi("one-click")}</Badge> : null}
              </span>
              {status ? (
                <span className={`max-w-full truncate pl-5 text-[10px] ${success ? "text-emerald-600 dark:text-emerald-400" : failed ? "text-red-600 dark:text-red-400" : "text-muted-foreground"}`}>
                  {status.status}: {status.message}
                </span>
              ) : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function TranslationIndicator({ sourceLanguage, targetLanguage }) {
  const tUi = useUiText();
  return (
    <div className="flex items-center gap-3 p-3 rounded-lg border border-sky-500/30 bg-sky-500/5">
      <div className="p-2 rounded-lg bg-sky-500/10">
        <Languages className="h-5 w-5 text-sky-500" />
      </div>
      <div className="flex-1">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{tUi("Live Translation")}</span>
          <Badge variant="outline" className="text-xs text-muted-foreground">{tUi("Transcription + TTS")}</Badge>
        </div>
        <div className="text-xs text-muted-foreground mt-0.5 flex items-center gap-2 min-w-0">
          <span className="flex items-center gap-1 min-w-0">
            {getLanguageFlag(sourceLanguage)}
            <span className="truncate">{tUi(formatLanguageLabel(sourceLanguage))}</span>
          </span>
          <span className="shrink-0">→</span>
          <span className="flex items-center gap-1 min-w-0">
            {getLanguageFlag(targetLanguage)}
            <span className="truncate">{tUi(formatLanguageLabel(targetLanguage))}</span>
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * AI Handoff Indicator Component
 * Shows when call was AI-assisted and data loading/received status
 */
function AiHandoffIndicator({ isLoading, isReceived, receivedAt }) {
  const tUi = useUiText();
  return (
    <div className="flex items-center gap-3 p-3 rounded-lg border border-violet-500/30 bg-violet-500/5">
      <div className="p-2 rounded-lg bg-violet-500/10">
        <Bot className="h-5 w-5 text-violet-500" />
      </div>
      <div className="flex-1">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{tUi("AI Assisted Call")}</span>
          {isReceived ? (
            <Badge variant="outline" className="text-xs text-emerald-600 dark:text-emerald-400 border-emerald-500/40">
              <CheckCircle className="h-3 w-3 mr-1" />{tUi("Data Received")}</Badge>
          ) : isLoading ? (
            <Badge variant="outline" className="text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 mr-1 animate-spin" />{tUi("Loading AI data...")}</Badge>
          ) : null}
        </div>
        {isReceived && receivedAt && (
          <p className="text-xs text-muted-foreground mt-0.5">{tUi("Received at ")}{new Date(receivedAt).toLocaleTimeString(tUi.locale)}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * AI Summary & Sentiment Panel
 * Collapsible panel showing AI-generated summary and sentiment analysis
 */
function AiSummaryPanel({ summary, sentiment }) {
  const tUi = useUiText();
  const [isOpen, setIsOpen] = useState(true);

  // Extract sentiment emoji from text if available
  const getSentimentEmoji = () => {
    if (!sentiment) return "😐";
    const lower = sentiment.toLowerCase();
    if (lower.includes("positive") || lower.includes("satisfied") || lower.includes("happy")) return "😊";
    if (lower.includes("negative") || lower.includes("frustrated") || lower.includes("angry")) return "😠";
    if (lower.includes("neutral")) return "😐";
    return "🤔";
  };

  return (
    <Collapsible open={isOpen} onOpenChange={setIsOpen}>
      <Card className="border border-border bg-card">
        <CollapsibleTrigger className="w-full">
          <CardHeader className="py-3 px-4 cursor-pointer hover:bg-violet-500/10 transition-colors">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-violet-500/10">
                <Brain className="h-3.5 w-3.5 text-violet-500" />
              </span>{tUi("AI Call Analysis")}<div className="flex items-center gap-2 ml-auto">
                {sentiment && (
                  <Badge variant="outline" className="text-xs text-muted-foreground">
                    {getSentimentEmoji()}{tUi(" Sentiment")}</Badge>
                )}
                {summary && (
                  <Badge variant="outline" className="text-xs text-muted-foreground">{tUi("Summary")}</Badge>
                )}
                {isOpen ? (
                  <ChevronUp className="h-4 w-4 text-muted-foreground" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-muted-foreground" />
                )}
              </div>
            </CardTitle>
          </CardHeader>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <CardContent className="pt-0 pb-4 px-4">
            <div className="grid grid-cols-2 gap-4">
              {/* Summary Column */}
              {summary && (
                <div className="min-w-0 space-y-2">
                  <div className="flex items-center gap-2">
                    <MessageSquare className="h-4 w-4 text-sky-500" />
                    <span className="text-sm font-medium">{tUi("Call Summary")}</span>
                  </div>
                  <div className="prose prose-xs dark:prose-invert max-w-none bg-muted/50 rounded-lg p-3 max-h-40 overflow-y-auto">
                    <InsightMarkdown compact>{summary}</InsightMarkdown>
                  </div>
                </div>
              )}

              {/* Sentiment Column */}
              {sentiment && (
                <div className="min-w-0 space-y-2">
                  <div className="flex items-center gap-2">
                    <Heart className="h-4 w-4 text-rose-500" />
                    <span className="text-sm font-medium">{tUi("Sentiment Analysis")}</span>
                  </div>
                  <div className="prose prose-xs dark:prose-invert max-w-none bg-muted/50 rounded-lg p-3 max-h-40 overflow-y-auto">
                    <InsightMarkdown compact>{sentiment}</InsightMarkdown>
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}

function getItemStatusSnapshot(item, itemStatuses, slotsFilled) {
  const status = itemStatuses[item.id] || { status: "pending" };
  const slotValue = pickSlotValue(status.value, status.extracted_value, item.slot_name ? slotsFilled[item.slot_name] : null);
  const confidenceScore = status.confidence_score;
  const confidenceThreshold = status.confidence_threshold ?? 0.95;
  const isSuggested = status.status === "suggested";
  // An explicit "suggested" status wins over the slots_filled fallback: a
  // correction candidate keeps its OLD value in slots_filled until confirmed
  // (see analyze/route.js), and treating that as "completed" crossed the row
  // out and disabled every confirm affordance — the an earlier fix "can't update a
  // captured slot" report. The fallback still marks prefilled slots whose
  // status row never updated (AI handoff) as done.
  const isCompleted =
    status.status === "completed" ||
    (!isSuggested && isSlotFilledFromWorkflowState(item, slotsFilled));
  // Needs review when the analyzer says so, not only when a locally-computed
  // confidence comparison happens to agree. A correction is flagged
  // low_confidence/is_correction by the route REGARDLESS of the model's
  // confidence — a 0.97-confidence correction is still unconfirmed until the
  // agent accepts it (an earlier fix).
  const needsConfirmation =
    isSuggested &&
    hasSlotValue(slotValue) &&
    (status.low_confidence === true ||
      status.is_correction === true ||
      (confidenceScore !== null &&
        confidenceScore !== undefined &&
        confidenceScore < confidenceThreshold));

  return { status, slotValue, isSuggested, isCompleted, needsConfirmation };
}

function getStageVerificationAlert(stage, itemStatuses, completedBlinkStageIds = new Set(), slotsFilled = {}) {
  const hasItemNeedingConfirmation = stage.items?.some((item) => (
    getItemStatusSnapshot(item, itemStatuses, slotsFilled).needsConfirmation
  ));

  if (hasItemNeedingConfirmation) {
    return {
      type: "needs-confirmation",
      label: "Needs review",
      className: "border-amber-500/60 bg-amber-500/5",
    };
  }

  if (completedBlinkStageIds.has(stage.id)) {
    return {
      type: "completed-recently",
      label: "Updated",
      className: "border-emerald-500/40 bg-emerald-500/5",
    };
  }

  return null;
}

/**
 * Workflow Stages Card with Accordions
 */
function WorkflowStagesCard({ aiCallControlId, stages, itemStatuses, isAnalyzing, onCompleteItem, onSkipItem, aiSlotsDetails = {}, slotsFilled = {}, showLlmConfidence = true, showExpandedStages = false, onJumpToUtterance, transcriptions = [] }) {
  const tUi = useUiText();
  // Track which stage is expanded (user can manually toggle)
  const [expandedStage, setExpandedStage] = useState(null);
  const [expandedStages, setExpandedStages] = useState([]);
  const [completedBlinkStageIds, setCompletedBlinkStageIds] = useState(new Set());
  const previousItemSnapshotsRef = useRef(new Map());
  const itemRefs = useRef({});

  // Find currently active stage (first stage with incomplete items)
  const activeStageId = useMemo(() => {
    for (const stage of stages) {
      const hasIncomplete = stage.items?.some((item) => {
        const status = itemStatuses[item.id]?.status;
        if (status === "completed" || status === "skipped") return false;
        return !isSlotFilledFromWorkflowState(item, slotsFilled);
      });
      if (hasIncomplete) return stage.id;
    }
    return stages[stages.length - 1]?.id; // All complete - show last
  }, [stages, itemStatuses, slotsFilled]);

  // Auto-expand next section when current section completes, or all stages when configured
  useEffect(() => {
    if (showExpandedStages) {
      setExpandedStages(stages.map((stage) => stage.id));
      return;
    }

    if (!expandedStage || expandedStage === activeStageId) {
      setExpandedStage(activeStageId);
    }
  }, [activeStageId, expandedStage, showExpandedStages, stages]);

  // Track editing state for slot values
  const [editingItemId, setEditingItemId] = useState(null);
  const [editValue, setEditValue] = useState("");

  // Find recently completed item (for highlighting)
  const [highlightedItemId, setHighlightedItemId] = useState(null);

  useEffect(() => {
    // Clear highlight after 2 seconds
    if (highlightedItemId) {
      const timer = setTimeout(() => setHighlightedItemId(null), 2000);
      return () => clearTimeout(timer);
    }
  }, [highlightedItemId]);

  useEffect(() => {
    const previousSnapshots = previousItemSnapshotsRef.current;
    const nextSnapshots = new Map();
    let changedItemId = null;
    let changedStageId = null;
    let changedItemCompleted = false;

    for (const stage of stages) {
      for (const item of stage.items || []) {
        const snapshot = getItemStatusSnapshot(item, itemStatuses, slotsFilled);
        const compactSnapshot = {
          status: snapshot.status.status || "pending",
          value: hasSlotValue(snapshot.slotValue) ? snapshot.slotValue : "",
          needsConfirmation: snapshot.needsConfirmation,
          isCompleted: snapshot.isCompleted,
        };
        const previousSnapshot = previousSnapshots.get(item.id);

        if (previousSnapshot) {
          const valueChanged = compactSnapshot.value && compactSnapshot.value !== previousSnapshot.value;
          const statusChanged = compactSnapshot.status !== previousSnapshot.status;
          const becameConfirmation = compactSnapshot.needsConfirmation && !previousSnapshot.needsConfirmation;
          const becameCompleted = compactSnapshot.isCompleted && !previousSnapshot.isCompleted;

          if (valueChanged || statusChanged || becameConfirmation || becameCompleted) {
            changedItemId = item.id;
            changedStageId = stage.id;
            changedItemCompleted = becameCompleted;
          }
        }

        nextSnapshots.set(item.id, compactSnapshot);
      }
    }

    previousItemSnapshotsRef.current = nextSnapshots;

    if (!changedItemId) return;

    setHighlightedItemId(changedItemId);

    if (showExpandedStages || changedStageId === expandedStage) {
      window.requestAnimationFrame(() => {
        itemRefs.current[changedItemId]?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    }

    if (changedItemCompleted && changedStageId) {
      setCompletedBlinkStageIds((current) => new Set([...current, changedStageId]));
      const timer = setTimeout(() => {
        setCompletedBlinkStageIds((current) => {
          const next = new Set(current);
          next.delete(changedStageId);
          return next;
        });
      }, 1400);
      return () => clearTimeout(timer);
    }
  }, [itemStatuses, slotsFilled, stages, showExpandedStages, expandedStage]);

  // Seeds the input with the raw captured value, never the display mask
  // (an earlier fix): whatever sits in this input is what handleSaveEdit persists.
  const handleStartEdit = (item, currentValue) => {
    setEditingItemId(item.id);
    setEditValue(currentValue || "");
  };

  const handleSaveEdit = (itemId) => {
    // Here you would call an API to update the slot value
    // For now, we just complete the item with the value
    if (editValue.trim()) {
      onCompleteItem(itemId, editValue.trim());
    }
    setEditingItemId(null);
    setEditValue("");
  };

  const handleCancelEdit = () => {
    setEditingItemId(null);
    setEditValue("");
  };

  const handleConfirmSuggestedSlot = (itemId, value) => {
    // Use presence, not truthiness: a captured boolean false ("No" to an
    // air-safety question) is a real value the agent must be able to confirm.
    if (!hasSlotValue(value)) return;
    onCompleteItem(itemId, value);
    setHighlightedItemId(itemId);
  };

  return (
    <Card className="flex-1 basis-0 min-w-0 flex flex-col overflow-hidden border border-border">
      <CardHeader className="py-3 px-4 border-b shrink-0">
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-indigo-500/10">
            <ClipboardList className="h-3.5 w-3.5 text-indigo-500" />
          </span>{tUi("Workflow Checklist")}{isAnalyzing && (
            <Badge variant="outline" className="ml-auto text-xs text-indigo-600 dark:text-indigo-400 border-indigo-500/40">
              <Loader2 className="h-3 w-3 mr-1 animate-spin" />{tUi("Analyzing")}</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex-1 min-h-0 p-0 overflow-hidden">
        <ScrollArea className="h-full">
          <div className="p-4">
            <Accordion
              type={showExpandedStages ? "multiple" : "single"}
              collapsible
              value={showExpandedStages ? expandedStages : expandedStage}
              onValueChange={showExpandedStages ? setExpandedStages : setExpandedStage}
              className="w-full"
            >
              {stages.map((stage, stageIndex) => {
                const stageCompletion = getStageCompletion(stage, itemStatuses, slotsFilled);
                const isActive = stage.id === activeStageId;
                const stageAlert = getStageVerificationAlert(stage, itemStatuses, completedBlinkStageIds);

                return (
                  <AccordionItem
                    key={stage.id}
                    value={stage.id}
                    className={`border-b-0 mb-2 rounded-lg border ${
                      stageAlert?.className
                        ? stageAlert.className
                        : isActive
                        ? "border-primary/40 bg-muted/30"
                        : stageCompletion.isComplete
                        ? "border-border bg-muted/20"
                        : "border-border"
                    }`}
                  >
                    <AccordionTrigger className="px-3 py-2 hover:no-underline">
                      <div className="flex items-center gap-2 flex-1">
                        <span className={`flex items-center justify-center w-5 h-5 rounded-full text-xs font-medium ${
                          stageCompletion.isComplete
                            ? "bg-emerald-600 text-white"
                            : isActive
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted text-muted-foreground"
                        }`}>
                          {stageCompletion.isComplete ? (
                            <CheckCircle className="h-3 w-3" />
                          ) : (
                            stageIndex + 1
                          )}
                        </span>
                        <span className="font-medium text-sm">{stage.name}</span>
                        {stageAlert && (
                          <Badge
                            variant="outline"
                            className={`text-xs ${
                              stageAlert.type === "needs-confirmation"
                                ? "text-amber-600 dark:text-amber-400 border-amber-500/50"
                                : stageAlert.type === "completed-recently"
                                ? "text-emerald-600 dark:text-emerald-400 border-emerald-500/40"
                                : "bg-muted"
                            }`}
                          >
                            {tUi(stageAlert.label)}
                          </Badge>
                        )}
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
                          const isSuggested = status.status === "suggested";
                          // "suggested" wins over the slots_filled fallback — a pending
                          // correction keeps the OLD value in slots_filled, and crossing
                          // the row out here disabled every confirm path (an earlier fix).
                          const isCompleted = status.status === "completed" || (!isSuggested && isSlotFilledFromWorkflowState(item, slotsFilled));
                          const isSkipped = status.status === "skipped";
                          const isHighlighted = item.id === highlightedItemId;
                          const isEditing = editingItemId === item.id;
                          const slotValue = pickSlotValue(status.value, status.extracted_value, item.slot_name ? slotsFilled[item.slot_name] : null);
                          const completedBy = status.completed_by; // 'ai' | 'agent' | 'inferred' | null
                          const confidenceScore = status.confidence_score;
                          const confidenceThreshold = status.confidence_threshold ?? 0.95;
                          // Review state comes from the analyzer's own flags first
                          // (low_confidence / is_correction are set for every pending
                          // correction regardless of model confidence — an earlier fix); the
                          // local threshold comparison remains for plain low-confidence
                          // first captures.
                          const isLowConfidence = isSuggested && hasSlotValue(slotValue) && (
                            status.low_confidence === true ||
                            status.is_correction === true ||
                            (confidenceScore !== null && confidenceScore !== undefined && confidenceScore < confidenceThreshold)
                          );
                          // Alternatives are shown whenever a suggestion carries them,
                          // independent of LLM confidence. An MCP lookup that matched
                          // several facilities deliberately fills no value and carries
                          // no confidence score, so gating on isLowConfidence would hide
                          // exactly the choices the agent has to make.
                          const hasAlternatives =
                            isSuggested && Array.isArray(status.alternatives) && status.alternatives.length > 0;
                          // Check AI slots details for additional context
                          const aiSlotInfo = item.slot_name ? aiSlotsDetails[item.slot_name] : null;
                          const isAiFilled = completedBy === "ai" || (aiSlotInfo?.value && !completedBy);
                          // 'mcp_selected' is the agent choosing from machine-offered
                          // candidates. It reads as agent-filled here, but the server
                          // treats it as replaceable by a later lookup - unlike a
                          // hand-typed 'agent' override.
                          const isAgentFilled = completedBy === "agent" || completedBy === "mcp_selected";
                          // an earlier fix: resolved by rule, not by a model or a click —
                          // e.g. bed set to N/A because the room has no number.
                          const isInferred = completedBy === "inferred";
                          // Source utterance used to jump to the matching transcript bubble
                          const sourceUtteranceForJump = status?.source_transcript || aiSlotInfo?.source_utterance || null;
                          const canJumpToUtterance = Boolean(onJumpToUtterance && findTranscriptIdForUtterance(transcriptions, sourceUtteranceForJump));
                          // Preview of the question this item would ask, shown on hover over
                          // the label. Static lookup (same resolver the suggested-response
                          // panel uses for its fast path) — no LLM call, no dependency on
                          // which item is the current live target, so it can't interfere
                          // with the panel's "advances on completion" behavior.
                          const hoverQuestion = resolveFastSuggestionTemplate({
                            itemType: item.type,
                            itemLabel: item.label,
                            slotName: item.slot_name,
                            suggestionTemplate: item.suggestion_template || item.suggestionTemplate,
                            itemPromptHint: item.prompt_hint,
                            itemHints: item.hints,
                          });

                          return (
                            <div
                              key={item.id}
                              ref={(node) => {
                                if (node) {
                                  itemRefs.current[item.id] = node;
                                } else {
                                  delete itemRefs.current[item.id];
                                }
                              }}
                              data-workflow-item-id={item.id}
                              className={`flex items-start gap-2 p-2 rounded-md transition-all ${
                                isLowConfidence
                                  ? "bg-amber-500/10 border-l-2 border-amber-500"
                                  : isCompleted
                                  ? "bg-muted/40"
                                  : isSkipped
                                  ? "bg-muted/50 opacity-60"
                                  : isHighlighted
                                  ? "bg-muted/60 ring-1 ring-primary/40"
                                  : "hover:bg-muted/50"
                              }`}
                            >
                              <Checkbox
                                checked={isCompleted}
                                disabled={isCompleted || isSkipped || isLowConfidence || hasAlternatives}
                                onCheckedChange={(checked) => {
                                  if (checked) {
                                    if (isSuggested && hasSlotValue(slotValue)) {
                                      handleConfirmSuggestedSlot(item.id, slotValue);
                                      return;
                                    }
                                    onCompleteItem(item.id);
                                    setHighlightedItemId(item.id);
                                  }
                                }}
                                className={`mt-0.5 ${
                                  isCompleted ? "border-emerald-600 bg-emerald-600" : ""
                                }`}
                              />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2">
                                  {hoverQuestion ? (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <p
                                          className={`text-sm leading-tight w-fit cursor-help ${
                                            isCompleted || isSkipped
                                              ? "line-through text-muted-foreground"
                                              : ""
                                          }`}
                                        >
                                          {item.label}
                                        </p>
                                      </TooltipTrigger>
                                      <TooltipContent side="top">{hoverQuestion}</TooltipContent>
                                    </Tooltip>
                                  ) : (
                                    <p
                                      className={`text-sm leading-tight ${
                                        isCompleted || isSkipped
                                          ? "line-through text-muted-foreground"
                                          : ""
                                      }`}
                                    >
                                      {item.label}
                                    </p>
                                  )}
                                  <ItemTypeBadge type={item.type} />
                                </div>
                                
                                {/* Slot value display/edit */}
                                {item.type === "slot" && (
                                  <div className="mt-1.5">
                                    {isEditing ? (
                                      <div className="flex items-center gap-1">
                                        <Input
                                          value={editValue}
                                          onChange={(e) => setEditValue(e.target.value)}
                                          className="h-7 text-sm"
                                          placeholder={tUi("Enter {value0}", { value0: item.label.toLowerCase() })}
                                          autoFocus
                                          onKeyDown={(e) => {
                                            if (e.key === "Enter") handleSaveEdit(item.id);
                                            if (e.key === "Escape") handleCancelEdit();
                                          }}
                                        />
                                        <Button
                                          size="icon"
                                          variant="ghost"
                                          className="h-7 w-7 text-green-500 hover:text-green-600"
                                          onClick={() => handleSaveEdit(item.id)}
                                        >
                                          <Check className="h-3.5 w-3.5" />
                                        </Button>
                                        <Button
                                          size="icon"
                                          variant="ghost"
                                          className="h-7 w-7 text-muted-foreground hover:text-foreground"
                                          onClick={handleCancelEdit}
                                        >
                                          <X className="h-3.5 w-3.5" />
                                        </Button>
                                      </div>
                                    ) : item.slot_name === "photo_documentation" && aiCallControlId ? (
                                      <VisualPhotoGallery callControlId={aiCallControlId}/>
                                    ) : (hasSlotValue(slotValue) || hasAlternatives) ? (
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span className="text-sm font-medium text-foreground break-words min-w-0">
                                          {formatSlotDisplay(slotValue, item.slot_type, tUi)}
                                        </span>
                                        {canJumpToUtterance && (
                                            <button
                                              type="button"
                                              title={tUi("Jump to transcript")}
                                              aria-label={tUi("Jump to transcript")}
                                              className="shrink-0 rounded p-1 text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                onJumpToUtterance?.(sourceUtteranceForJump);
                                              }}
                                            >
                                              <MessageSquare className="h-3 w-3" aria-hidden="true" />
                                            </button>
                                        )}
                                        {/* Pending correction: the analyzer heard a replacement
                                            for an already-captured value. The old value stays
                                            authoritative until the agent confirms (an earlier fix). */}
                                        {isSuggested && status.is_correction === true && (
                                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-amber-700 dark:text-amber-300 border-amber-500/60 bg-amber-500/10" title={tUi("Heard as a correction — confirm to replace the captured value")}>{tUi("Correction")}</Badge>
                                        )}
                                        {/* Source indicator: Inferred, AI or Agent */}
                                        {isInferred ? (
                                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-slate-600 dark:text-slate-300 border-slate-500/40 bg-slate-500/10" title={tUi("Inferred from an earlier answer — edit to override")}>
                                            <Sparkles className="h-3 w-3 mr-0.5" />{tUi("Inferred")}</Badge>
                                        ) : isAiFilled ? (
                                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-violet-600 dark:text-violet-400 border-violet-500/40 bg-violet-500/10" title={tUi("Filled by AI Assistant")}>
                                            <Bot className="h-3 w-3 mr-0.5" />{tUi("AI")}</Badge>
                                        ) : isAgentFilled ? (
                                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-sky-600 dark:text-sky-400 border-sky-500/40 bg-sky-500/10" title={tUi("Filled by Agent")}>
                                            <User className="h-3 w-3 mr-0.5" />{tUi("Agent")}</Badge>
                                        ) : null}
                                        {/* Confidence indicator for AI-filled slots */}
                                        {showLlmConfidence && isAiFilled && confidenceScore !== null && confidenceScore !== undefined && (
                                          <Badge
                                            variant="outline"
                                            className={`text-[10px] px-1.5 py-0 ${
                                              confidenceScore >= 0.7
                                                ? "text-emerald-600 dark:text-emerald-400 border-emerald-500/40"
                                                : confidenceScore >= 0.5
                                                ? "text-amber-600 dark:text-amber-400 border-amber-500/40"
                                                : "text-amber-700 dark:text-amber-300 border-amber-500/60"
                                            }`}
                                            title={tUi("LLM confidence: {value0}% (threshold {value1}%)", { value0: Math.round(confidenceScore * 100), value1: Math.round(confidenceThreshold * 100) })}
                                          >{tUi("LLM ")}{Math.round(confidenceScore * 100)}%
                                          </Badge>
                                        )}
                                        {hasAlternatives && (
                                          <div className="flex flex-col gap-1 w-full mt-1">
                                            {status.alternatives.map((alt, altIdx) => (
                                              <Button
                                                key={altIdx}
                                                type="button"
                                                size="sm"
                                                variant="outline"
                                                className="h-5 px-2 text-[10px] justify-start border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15"
                                                onClick={(e) => {
                                                  // Confirms the raw alt.value — the label below is masked for
                                                  // display only and must not be what gets stored (an earlier fix).
                                                  e.stopPropagation();
                                                  handleConfirmSuggestedSlot(item.id, alt.value);
                                                }}
                                                title={tUi("Use this alternative ({value0}% confidence)", { value0: Math.round((alt.confidence ?? 0) * 100) })}
                                              >
                                                {alt.label ?? formatSlotDisplay(alt.value, item.slot_type, tUi)}
                                                {alt.confidence != null && (
                                                  <span className="ml-1 text-amber-500/80">{Math.round(alt.confidence * 100)}%</span>
                                                )}
                                              </Button>
                                            ))}
                                          </div>
                                        )}
                                        {isLowConfidence && (
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-5 px-2 text-[10px] border-amber-500/60 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              handleConfirmSuggestedSlot(item.id, slotValue);
                                            }}
                                            title={tUi("Confirm this low-confidence LLM value")}
                                          >
                                            <Check className="h-3 w-3 mr-1" />{tUi("Confirm")}</Button>
                                        )}
                                        <Button
                                          size="icon"
                                          variant="ghost"
                                          className="h-5 w-5 text-muted-foreground hover:text-foreground"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleStartEdit(item, slotValue);
                                          }}
                                          title={tUi("Edit value")}
                                        >
                                          <Pencil className="h-3 w-3" />
                                        </Button>
                                      </div>
                                    ) : (
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleStartEdit(item, "");
                                        }}
                                      >
                                        <Pencil className="h-3 w-3 mr-1" />{tUi("Enter value")}</Button>
                                    )}
                                  </div>
                                )}
                                
                                {/* Source and confidence for non-slot completed items */}
                                {item.type !== "slot" && isCompleted && (
                                  <div className="flex items-center gap-1.5 mt-1">
                                    {isAiFilled ? (
                                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-violet-600 dark:text-violet-400 border-violet-500/40 bg-violet-500/10" title={tUi("Completed by AI Assistant")}>
                                        <Bot className="h-3 w-3 mr-0.5" />{tUi("AI")}</Badge>
                                    ) : isAgentFilled ? (
                                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-sky-600 dark:text-sky-400 border-sky-500/40 bg-sky-500/10" title={tUi("Completed by Agent")}>
                                        <User className="h-3 w-3 mr-0.5" />{tUi("Agent")}</Badge>
                                    ) : null}
                                    {showLlmConfidence && isAiFilled && confidenceScore !== null && confidenceScore !== undefined && (
                                      <Badge
                                        variant="outline"
                                        className={`text-xs ${
                                          confidenceScore >= 0.7
                                            ? "text-emerald-600 dark:text-emerald-400 border-emerald-500/40"
                                            : confidenceScore >= 0.5
                                            ? "text-amber-600 dark:text-amber-400 border-amber-500/40"
                                            : "text-amber-700 dark:text-amber-300 border-amber-500/60"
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

// The transcript bubble's closest Radix ScrollArea viewport — the actual
// scrollable element, since neither the bubble nor the endRef sentinel is it.
function findScrollViewport(el) {
  return el?.closest("[data-radix-scroll-area-viewport]") ?? null;
}

// Shared between the scroll listener and scrollToBottom's own re-check below
// once its programmatic-scroll guard clears — both need the exact same
// "how close counts as bottom" threshold.
const NEAR_BOTTOM_PX = 48;

/**
 * Live Transcription Card with chat bubbles
 */
function LiveTranscriptionCard({ transcriptions, translationConfig, interactionId, showSttConfidence = true, jumpTarget }) {
  const tUi = useUiText();
  const endRef = useRef(null);
  const bubbleRefs = useRef({});
  const [highlightedId, setHighlightedId] = useState(null);
  const highlightTimeoutRef = useRef(null);
  const rafIdRef = useRef(null);

  // Whether the panel should auto-scroll to the newest message. Suspended
  // when the agent jumps to a specific slot's source utterance (or manually
  // scrolls away from the bottom), so a new live utterance doesn't yank the
  // view back down and away from what they navigated to look at. Resumed
  // when they scroll back down themselves or click the "back to live" pill.
  const [isPinnedToBottom, setIsPinnedToBottom] = useState(true);
  const isPinnedRef = useRef(true);
  const [unseenCount, setUnseenCount] = useState(0);
  const prevCountRef = useRef(transcriptions.length);
  // Reported live: auto-scroll sometimes stopped with the "back to live"
  // pill showing even though the agent never clicked a slot or touched the
  // scrollbar. Root cause: our OWN scrollIntoView({behavior:"smooth"})
  // animates the viewport over several frames, firing native "scroll" events
  // throughout — and right at the start (scrollHeight has already grown for
  // the new message, but scrollTop hasn't animated to catch up yet),
  // distanceFromBottom transiently looks larger than NEAR_BOTTOM_PX below,
  // which the scroll listener misread as the user manually scrolling away.
  // This flag lets the scroll listener ignore scroll events we triggered
  // ourselves, so only a genuine user gesture can unpin.
  const isProgrammaticScrollRef = useRef(false);
  const programmaticScrollTimeoutRef = useRef(null);

  const setPinned = useCallback((pinned) => {
    isPinnedRef.current = pinned;
    setIsPinnedToBottom(pinned);
    if (pinned) setUnseenCount(0);
  }, []);

  const scrollToBottom = useCallback((behavior = "smooth") => {
    isProgrammaticScrollRef.current = true;
    if (programmaticScrollTimeoutRef.current) clearTimeout(programmaticScrollTimeoutRef.current);
    // scrollIntoView has no completion callback; a fixed timeout comfortably
    // outlasts the smooth-scroll animation (typically well under 500ms) and
    // also covers the instant "auto" behavior case.
    programmaticScrollTimeoutRef.current = setTimeout(() => {
      isProgrammaticScrollRef.current = false;
      programmaticScrollTimeoutRef.current = null;
      // Codex review: while this guard was active, the scroll listener
      // below ignored EVERY scroll event — including a genuine user wheel/
      // trackpad scroll that happened to land in this same window (e.g.
      // scrolling away right as a new message triggered auto-scroll). If
      // that happened, isPinnedRef never caught up and would incorrectly
      // stay "pinned", yanking the view back down on the next message
      // instead of showing the unseen-message pill. Re-check the actual
      // resting scroll position now that our own animation has settled, so
      // the pinned state reflects reality rather than whatever it was
      // before this window started.
      const viewport = findScrollViewport(endRef.current);
      if (!viewport) return;
      const distanceFromBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
      const nearBottom = distanceFromBottom <= NEAR_BOTTOM_PX;
      if (nearBottom !== isPinnedRef.current) setPinned(nearBottom);
    }, 500);
    endRef.current?.scrollIntoView({ behavior });
  }, [setPinned]);

  // Auto-scroll on new messages only while pinned; otherwise tally them as
  // "unseen" so the floating pill can show a count instead of moving the view.
  const unseenRafIdRef = useRef(null);
  useEffect(() => {
    const grew = transcriptions.length > prevCountRef.current;
    prevCountRef.current = transcriptions.length;
    if (!grew) return;
    if (isPinnedRef.current) {
      scrollToBottom();
      return;
    }
    // Defer out of the synchronous effect body (react-hooks/set-state-in-effect).
    if (unseenRafIdRef.current) cancelAnimationFrame(unseenRafIdRef.current);
    unseenRafIdRef.current = requestAnimationFrame(() => {
      unseenRafIdRef.current = null;
      setUnseenCount((n) => n + 1);
    });
    return () => {
      if (unseenRafIdRef.current) {
        cancelAnimationFrame(unseenRafIdRef.current);
        unseenRafIdRef.current = null;
      }
    };
  }, [transcriptions, scrollToBottom]);

  // Re-pin when the agent scrolls back down near the bottom themselves;
  // unpin when they scroll away from it (matches standard chat-UI behavior).
  useEffect(() => {
    const viewport = findScrollViewport(endRef.current);
    if (!viewport) return;
    const handleScroll = () => {
      // Ignore a scroll event we triggered ourselves (see
      // isProgrammaticScrollRef above) — only a genuine user gesture should
      // change the pinned state here.
      if (isProgrammaticScrollRef.current) return;
      const distanceFromBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
      const nearBottom = distanceFromBottom <= NEAR_BOTTOM_PX;
      if (nearBottom !== isPinnedRef.current) setPinned(nearBottom);
    };
    viewport.addEventListener("scroll", handleScroll, { passive: true });
    return () => viewport.removeEventListener("scroll", handleScroll);
  }, [setPinned]);

  // Jump to (and highlight) the transcript bubble matching a slot's source utterance
  useEffect(() => {
    if (!jumpTarget || !jumpTarget.transcriptId) return;
    const id = jumpTarget.transcriptId;
    const el = bubbleRefs.current[id];
    if (el) {
      // Same programmatic-scroll guard as scrollToBottom above — this jump
      // is going to explicitly setPinned(false) itself below regardless, but
      // without this a handleScroll firing mid-animation could momentarily
      // read "near bottom" (e.g. jumping to a recent bubble) and re-pin
      // before that explicit call runs.
      isProgrammaticScrollRef.current = true;
      if (programmaticScrollTimeoutRef.current) clearTimeout(programmaticScrollTimeoutRef.current);
      programmaticScrollTimeoutRef.current = setTimeout(() => {
        isProgrammaticScrollRef.current = false;
        programmaticScrollTimeoutRef.current = null;
      }, 500);
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      // Radix ScrollArea viewport fallback: ensure the scroll container aligns too
      const viewport = findScrollViewport(el);
      if (viewport && typeof viewport.scrollTo === "function") {
        const elRect = el.getBoundingClientRect();
        const vpRect = viewport.getBoundingClientRect();
        const offset = elRect.top - vpRect.top - (vpRect.height - elRect.height) / 2;
        viewport.scrollTo({ top: viewport.scrollTop + offset, behavior: "smooth" });
      }
    }
    // Defer state updates out of the synchronous effect body (react-hooks/set-state-in-effect).
    if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      setHighlightedId(id);
      // Manual navigation away from live — suspend auto-scroll so the next
      // incoming utterance doesn't scroll the view back to the bottom.
      if (el) setPinned(false);
      if (highlightTimeoutRef.current) {
        clearTimeout(highlightTimeoutRef.current);
      }
      highlightTimeoutRef.current = setTimeout(() => {
        setHighlightedId(null);
        highlightTimeoutRef.current = null;
      }, 2200);
    });
    return () => {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (highlightTimeoutRef.current) {
        clearTimeout(highlightTimeoutRef.current);
        highlightTimeoutRef.current = null;
      }
    };
  }, [jumpTarget, setPinned]);

  const handleResumeLive = useCallback(() => {
    setPinned(true);
    scrollToBottom();
  }, [setPinned, scrollToBottom]);

  return (
    <Card className="flex-1 basis-0 min-w-0 flex flex-col overflow-hidden border border-border">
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
      <CardContent className="relative flex-1 min-h-0 p-0 overflow-hidden">
        <ScrollArea className="h-full">
          <div className="p-4 space-y-3">
            {transcriptions.length === 0 ? (
              <div className="text-center text-muted-foreground py-8">
                <MessageSquare className="h-8 w-8 mx-auto mb-2 opacity-30" />
                <p className="text-sm">{tUi("Waiting for conversation...")}</p>
              </div>
            ) : (
              transcriptions.filter(t => !t.deleted).map((t) => (
                <div
                  key={t.id}
                  data-transcript-id={t.id}
                  ref={(node) => {
                    if (node) {
                      bubbleRefs.current[t.id] = node;
                    } else {
                      delete bubbleRefs.current[t.id];
                    }
                  }}
                >
                  <TranscriptionBubble
                    transcription={t}
                    translationConfig={translationConfig}
                    interactionId={interactionId}
                    showSttConfidence={showSttConfidence}
                    isHighlighted={highlightedId === t.id}
                  />
                </div>
              ))
            )}
            <div ref={endRef} />
          </div>
        </ScrollArea>
        {!isPinnedToBottom && (
          <button
            type="button"
            onClick={handleResumeLive}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1.5 rounded-full bg-sky-600 px-3 py-1.5 text-xs font-medium text-white shadow-lg transition-colors hover:bg-sky-500"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            {unseenCount > 0 ? `${unseenCount} new message${unseenCount === 1 ? "" : "s"}` : tUi("Back to live")}
          </button>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Single transcription bubble
 */
function TranscriptionBubble({ transcription, translationConfig, interactionId, showSttConfidence = true, isHighlighted = false }) {
  const tUi = useUiText();
  const isCustomer = transcriptSpeaker(transcription.track) === "customer";
  const isAssistant = transcriptSpeaker(transcription.track) === "assistant";
  const sentiment = transcription.sentiment;
  const sentimentScore = transcription.sentimentScore;
  const intent = transcription.intent;
  const sttConfidencePercent = formatSttConfidencePercent(transcription.confidence);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const speechRetry = useRef(null);
  const [audioRetryQueued, setAudioRetryQueued] = useState(false);
  const isInterim = !transcription.isFinal;

  const SentimentIcon = sentiment === "positive" ? Smile :
    sentiment === "negative" ? Frown : Meh;

  const sentimentBadgeClass = sentiment === "positive"
    ? "text-emerald-600 dark:text-emerald-400 border-emerald-500/40 bg-emerald-500/10"
    : sentiment === "negative"
    ? "text-red-600 dark:text-red-400 border-red-500/40 bg-red-500/10"
    : "text-amber-600 dark:text-amber-400 border-amber-500/40 bg-amber-500/10";

  const translation = transcription.translation;
  const translationText = displayedTranslation(transcription);
  const showTranslation = Boolean(translationText);
  const autoSendEnabled = translationConfig?.auto_send_response === true;
  const manualAllowed = !isAssistant && showTranslation && (!autoSendEnabled || (translation.audioStatus === "failed" && !audioRetryQueued));

  const handleSpeakTranslation = async () => {
    if (!manualAllowed || !interactionId || !transcription.callControlId || !translationText) return;

    try {
      setIsSpeaking(true);
      speechRetry.current ||= translation.audioRetry || { playbackId: crypto.randomUUID(), nextChunk: 0 };
      const resp = await fetch("/api/agent-assist/workflow/speak-translation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          interactionId,
          sourceCallControlId: transcription.callControlId,
          text: translationText,
          targetLanguage: translation.targetLanguage || null,
          targetLeg: isCustomer ? "agent" : "caller",
          retry: speechRetry.current,
        }),
      });

      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        if (data.retry) speechRetry.current = data.retry;
        throw new Error(data?.error || "Failed to speak translation");
      }
      speechRetry.current = null;
      setAudioRetryQueued(true);
    } catch (err) {
      notify({
        title: "TTS failed",
        description: err.message || "Failed to send TTS",
        variant: "error",
      });
    } finally {
      setIsSpeaking(false);
    }
  };

  return (
    <div data-speaker={transcriptSpeaker(transcription.track)} className={`flex flex-col ${isAssistant ? "items-center" : isCustomer ? "items-start" : "items-end"}`}>
      {/* Speaker label */}
      <div className={`flex items-center gap-1 mb-1 text-xs ${
        isAssistant ? "text-violet-600 dark:text-violet-400" : isCustomer ? "text-sky-600 dark:text-sky-400" : "text-emerald-600 dark:text-emerald-400 flex-row-reverse"
      }`}>
        {isAssistant ? <Bot className="h-3 w-3" /> : isCustomer ? (
          <User className="h-3 w-3" />
        ) : (
          <Headphones className="h-3 w-3" />
        )}
        <span className="font-medium">{tUi(transcriptSpeakerLabel(transcription.track))}</span>
      </div>

      {/* Message bubble */}
      <div
        className={`${isAssistant ? "w-full" : "max-w-[90%]"} rounded-xl px-3 py-2 border ${
          isAssistant ? "bg-violet-500/10 border-violet-500/30" : isCustomer
            ? "bg-sky-500/10 border-sky-500/20 rounded-tl-sm"
            : "bg-emerald-500/10 border-emerald-500/20 text-foreground rounded-tr-sm"
        } ${isInterim ? "opacity-70" : ""} ${isHighlighted ? "ring-2 ring-violet-500/60 bg-violet-500/5 transition-all" : ""}`}
      >
        <p className="text-sm leading-relaxed">{transcription.transcript}</p>
      </div>

      {/* Translation bubble */}
      <TranscriptTranslation turn={transcription} isCustomer={isCustomer}>
            {manualAllowed && (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-6 w-6"
                onClick={handleSpeakTranslation}
                disabled={isSpeaking}
                title={tUi("Play translation")}
              >
                <Volume2 className="h-3.5 w-3.5" />
              </Button>
            )}
      </TranscriptTranslation>

      {/* Intent, sentiment, and STT confidence badges */}
      {(intent || sentiment || (showSttConfidence && sttConfidencePercent !== null)) && (
        <div className={`flex items-center gap-1.5 mt-1 ${
          isCustomer || isAssistant ? "" : "flex-row-reverse"
        }`}>
          {showSttConfidence && sttConfidencePercent !== null && (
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

function formatSttConfidencePercent(confidence) {
  if (confidence === null || confidence === undefined || confidence === "") return null;
  const numeric = typeof confidence === "number" ? confidence : Number(confidence);
  if (!Number.isFinite(numeric)) return null;
  return Math.round(Math.min(1, Math.max(0, numeric)) * 100);
}

/**
 * Generate a dynamic suggestion using LLM
 */
async function generateSuggestion(stage, item, session, transcriptions, { isAiAssisted = false, slotsFilled = {}, isFirstItem = false, targetMode = null, conversationContext = null, blockedItem = null, itemStatus = null } = {}) {
  try {
    // Opening/handoff, read-back, prerequisite and confirmation scripts keep
    // the server's specialized wording. Standard collection has no network wait.
    if (session?.adaptive_assist && !isFirstItem && item.type === "slot" && targetMode === "collect_missing_slot") {
      const text = resolveFastSuggestionTemplate({
        itemType: item.type, itemLabel: item.label, slotName: item.slot_name,
        suggestionTemplate: item.suggestion_template, itemPromptHint: item.prompt_hint, itemHints: item.hints,
        targetMode, agentName: session.agent_name, brandName: session.brand_name, prefilledSlots: slotsFilled,
        slotTemplates: Object.create(null), allowGenericSlot: false,
      });
      const prompt = text || (item.label?.trim().endsWith("?") ? item.label.trim() :
        item.label?.trim() ? "Could you provide the " + item.label.trim().toLowerCase() + "?" : null);
      if (prompt && !prompt.includes("{{")) return {
        id: item.id + "-" + Date.now(), text: prompt, stageName: stage.name, itemId: item.id,
        itemLabel: item.label, itemType: item.type, slotOptions: Array.isArray(item.slot_options) ? item.slot_options : null,
        timestamp: new Date(), model: "local-template", targetMode, reason: conversationContext?.reason,
      };
    }
    // Prepare conversation context (last 5 messages)
    const previousConversation = transcriptions
      .filter(t => t.isFinal)
      .slice(-5)
      .map(t => ({
        speaker: transcriptSpeakerLabel(t.track),
        text: t.transcript,
      }));

    // Call API to generate suggestion
    const res = await fetch("/api/agent-assist/workflow/generate-suggestion", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        itemId: item.id,
        itemLabel: item.label,
        itemDescription: item.description,
        itemPromptHint: item.prompt_hint,
        itemHints: Array.isArray(item.hints) ? item.hints : [],
        itemType: item.type,
        slotName: item.slot_name || null,
        slotOptions: Array.isArray(item.slot_options) ? item.slot_options : null,
        suggestionTemplate: item.suggestion_template || item.suggestionTemplate || null,
        workflowId: session?.workflow_id,
        adaptive: session?.adaptive_assist === true,
        agentName: session?.agent_name || "the agent",
        brandName: session?.brand_name,
        previousConversation,
        isAiAssisted,
        isFirstItem,
        prefilledSlots: slotsFilled,
        targetMode,
        conversationContext,
        itemStatus: itemStatus ? {
          status: itemStatus.status,
          extracted_value: itemStatus.extracted_value ?? itemStatus.value ?? null,
          value: itemStatus.value ?? itemStatus.extracted_value ?? null,
          confidence_score: itemStatus.confidence_score ?? null,
          confidence_threshold: itemStatus.confidence_threshold ?? null,
        } : null,
        blockedItem: blockedItem ? {
          id: blockedItem.id,
          label: blockedItem.label,
          type: blockedItem.type,
          slotName: blockedItem.slot_name || null,
        } : null,
      }),
    });

    if (!res.ok) {
      console.error("[generateSuggestion] API error:", res.status);
      // Fallback to static template
      // Carry targetMode so the dedup key (which normalizes mode to collect/
      // confirm) keeps a confirm fallback distinct from an existing collect entry.
      return { ...generateStaticSuggestion(stage, item, session?.agent_name), targetMode };
    }

    const data = await res.json();
    if (!data.suggestion) {
      // Carry targetMode so the dedup key (which normalizes mode to collect/
      // confirm) keeps a confirm fallback distinct from an existing collect entry.
      return { ...generateStaticSuggestion(stage, item, session?.agent_name), targetMode };
    }

    const slotOptions = Array.isArray(item.slot_options) ? item.slot_options : [];

    return {
      id: `${item.id}-${Date.now()}`,
      text: data.suggestion,
      stageName: stage.name,
      itemId: item.id,
      itemLabel: item.label,
      itemType: item.type,
      slotOptions: slotOptions.length > 0 ? slotOptions : null,
      timestamp: new Date(),
      model: data.model,
      targetMode,
      reason: conversationContext?.reason || null,
      blockedItemLabel: blockedItem?.label || null,
    };
  } catch (error) {
    console.error("[generateSuggestion] Error:", error);
    return { ...generateStaticSuggestion(stage, item, session?.agent_name), targetMode };
  }
}

/**
 * Fallback: Generate a static suggestion (when API fails)
 */
function generateStaticSuggestion(stage, item, agentName = null) {
  const introMatch = String(item.label || "").match(/introduce (?:yourself|your self)(?: as)?\s+(.+?)$/i);
  if (introMatch) {
    const identity = getHumanAgentIntroIdentity({
      labelIdentity: introMatch[1],
      promptHint: item.prompt_hint,
      agentName,
    });
    return {
      id: `${item.id}-${Date.now()}`,
      text: `Hello, I'm ${identity}. I'll be helping you today.`,
      stageName: stage.name,
      itemId: item.id,
      itemLabel: item.label,
      itemType: item.type,
      slotOptions: null,
      timestamp: new Date(),
    };
  }

  const questionTemplates = {
    slot: {
      name: "Could you please tell me your full name?",
      "customer name": "Could you please tell me your full name?",
      email: "What email address should I use for your account?",
      phone: "What's the best phone number to reach you?",
      address: "Could you provide your current address?",
      account: "Could you please provide your account number?",
      "account number": "Could you please provide your account number?",
      order: "What is your order number?",
      "order number": "What is your order number?",
      product: "Which product are you inquiring about?",
      issue: "Could you describe the issue you're experiencing?",
      // A question-label ("Other aircraft currently responding?") is asked
      // verbatim; otherwise a natural noun phrase ("the caller's last name").
      default: item.label.trim().endsWith("?")
        ? item.label.trim().charAt(0).toUpperCase() + item.label.trim().slice(1)
        : `Could you provide the ${item.label
            .toLowerCase()
            .replace(/^patient\b(?!')/, "patient's")
            .replace(/\biv\b/g, "IV")
            .replace(/\bicu\b/g, "ICU")
            .replace(/\bdob\b/g, "DOB")}?`,
    },
    question: {
      default: `${item.label}`,
    },
    action: {
      default: `I'll now ${item.label.toLowerCase()}.`,
    },
    topic: {
      default: `Let me help you with ${item.label.toLowerCase()}.`,
    },
  };

  const templates = questionTemplates[item.type] || questionTemplates.slot;
  const labelLower = item.label.toLowerCase();
  
  let text = templates.default;
  for (const [key, value] of Object.entries(templates)) {
    if (key !== "default" && labelLower.includes(key)) {
      text = value;
      break;
    }
  }

  const slotOptions = Array.isArray(item.slot_options) ? item.slot_options : [];
  if (item.type === "slot" && item.slot_type === "select" && slotOptions.length > 0) {
    text = `${text}\n\nPlease select: ${slotOptions.join(", ")}`;
  }

  return {
    id: `${item.id}-${Date.now()}`,
    text,
    stageName: stage.name,
    itemId: item.id,
    itemLabel: item.label,
    itemType: item.type,
    slotOptions: slotOptions.length > 0 ? slotOptions : null,
    timestamp: new Date(),
  };
}

function getHumanAgentIntroIdentity({ labelIdentity, promptHint, agentName }) {
  const finalAgentName = agentName && agentName !== "the agent" ? agentName : null;
  const rawIdentity = String(labelIdentity || "").trim().replace(/[.!?]+$/, "");
  const brandFromIdentity = rawIdentity.match(/\bfrom\s+(.+)$/i)?.[1]?.trim();
  const brandFromHint = String(promptHint || "").match(/\bat\s+([A-Z][\p{L}\p{N}& '-]+)/u)?.[1]?.trim();
  const brand = brandFromIdentity || brandFromHint;
  if (brand && finalAgentName) {
    return `${finalAgentName} from ${brand}`;
  }
  if (rawIdentity.includes("{{agent_name}}") && finalAgentName) {
    return rawIdentity.replace(/\{\{agent_name\}\}/gi, finalAgentName);
  }
  return rawIdentity || finalAgentName || "your support agent";
}


// Merge in every pending correction's proposed value on top of the confirmed
// slots_filled map, keyed by slot_name. Used ONLY for the read-back summary:
// a correction candidate is deliberately NOT written to slots_filled until
// confirmed (see analyze/route.js), but the read-back message should show
// what the record WOULD be if every pending correction is accepted, not the
// stale value(s) being corrected — the whole point of showing it again is to
// have the caller review the updated summary as a whole.
function mergeReadBackSlots(stages, itemStatuses, slotsFilled) {
  const merged = { ...slotsFilled };
  for (const stage of stages || []) {
    for (const item of stage?.items || []) {
      if (item?.type !== "slot" || !item.slot_name) continue;
      const status = itemStatuses?.[item.id];
      if (!status?.is_correction) continue;
      const value = status.extracted_value ?? status.value;
      if (value !== null && value !== undefined && value !== "") {
        merged[item.slot_name] = value;
      }
    }
  }
  return merged;
}

// Locate the full stage/item objects for a given item id — needed to
// regenerate a suggestion (generateSuggestion needs prompt_hint/hints/etc,
// not just the flattened fields already stored on a suggestion object).
function findStageAndItemById(stages, itemId) {
  for (const stage of stages || []) {
    const item = stage?.items?.find((i) => i.id === itemId);
    if (item) return { stage, item };
  }
  return null;
}

/**
 * Suggested Response Card - Accumulating list of suggestions
 */
function SuggestedResponseCard({ currentSlot, onSuggestionsChange, isAiAssisted, aiDataReceived, aiDataLoading }) {
  const tUi = useUiText();
  const [suggestions, setSuggestions] = useState([]);
  const [copiedId, setCopiedId] = useState(null);
  const [generatingSuggestion, setGeneratingSuggestion] = useState(false);
  // Counts in-flight generate-suggestion requests. The boolean state is derived
  // from this so that Item A's finally() doesn't clear the spinner while Item B's
  // request is already in flight (rapid-answer overlap).
  const generatingSuggestionCountRef = useRef(0);
  const scrollRef = useRef(null);
  const endRef = useRef(null);
  // Deduplicate only within the active revision. Returning to a previously
  // removed target must always restore a visible guide.
  const generatedTargetKeysRef = useRef(new Set());
  const activeRequestRef = useRef(null);
  const prevAiDataReceivedRef = useRef(false);
  // Track whether the handoff greeting has already been sent (or is in-flight)
  // to avoid race condition where suggestions.length===0 still sees 0 mid-flight
  const handoffGreetingSentRef = useRef(false);
  
  // Get session and transcriptions from stores
  const session = useWorkflowStore((state) => state.session);
  const slotsFilled = useWorkflowStore((state) => state.slotsFilled);
  const itemStatuses = useWorkflowStore((state) => state.itemStatuses);
  const stages = useWorkflowStore((state) => state.stages);
  const transcriptions = useActiveCallStore((state) => state.transcriptions);

  // Fix 2: When AI handoff data arrives mid-session (race condition), reset suggestions
  // so agent only sees suggestions relevant to the first UNFILLED slot,
  // not suggestions generated before AI data arrived for already-filled slots.
  useEffect(() => {
    if (isAiAssisted && aiDataReceived && !prevAiDataReceivedRef.current) {
      prevAiDataReceivedRef.current = true;
      setSuggestions([]);
      generatedTargetKeysRef.current.clear(); // force regeneration for the new currentSlot
      handoffGreetingSentRef.current = false; // reset handoff greeting flag on AI data arrival
      if (onSuggestionsChange) onSuggestionsChange([]);
    }
  }, [isAiAssisted, aiDataReceived, onSuggestionsChange]);

  // Add new suggestion when currentSlot changes to a new item.
  // Fix 3: On AI-assisted calls, defer suggestion generation until AI data is received
  // to avoid generating suggestions for slots AI may have already filled.
  useEffect(() => {
    if (!currentSlot || (isAiAssisted && aiDataLoading)) {
      activeRequestRef.current = null;
      generatedTargetKeysRef.current.clear();
      return;
    }

    
    const { stage, item, targetMode, conversationContext, blockedItem, itemStatus } = currentSlot;
    // matchedItemId and conversationContext.reason are intentionally excluded:
    // both change on every new transcription even when the resolved item hasn't
    // changed (reason can flip between conversation_stage_match / lead_slot /
    // explicit_match across utterances). Including either would bypass the dedup
    // Set and generate a second suggestion for the same item on every new
    // transcription.
    //
    // The read-back item is a special case: its suggestion text is a SUMMARY
    // built from every OTHER collected slot (see buildReadBackSuggestion),
    // not from this item's own itemStatus — which stays "none" the whole
    // call. Without factoring slotsFilled into ITS key, the dedup Set (keyed
    // on item.id + mode + itemStatus, all unchanged) would permanently block
    // regenerating it, so a later correction to any slot (e.g. destination
    // facility) never refreshes the read-back panel, which keeps showing the
    // value being corrected.
    //
    // Uses the MERGED (slotsFilled + pending corrections) map, not raw
    // slotsFilled: a correction candidate's proposed value lives only in
    // itemStatuses (is_correction) until confirmed — it never touches
    // slots_filled — so keying on raw slotsFilled would miss the moment a
    // NEW correction is first suggested (only itemStatuses changed).
    const isReadBackTarget = isReadBackItem({
      itemType: item.type,
      itemLabel: item.label,
      itemPromptHint: item.prompt_hint,
      itemHints: item.hints,
    });
    const readBackSlots = isReadBackTarget
      ? mergeReadBackSlots(stages, itemStatuses, slotsFilled)
      : slotsFilled;
    const targetKey = [
      item.id,
      targetMode || "default",
      blockedItem?.id || "none",
      itemStatus?.extracted_value ?? itemStatus?.value ?? "none",
      isReadBackTarget ? JSON.stringify(readBackSlots) : "",
    ].join(":");

    if (activeRequestRef.current?.key !== targetKey) {
      activeRequestRef.current = { key: targetKey };
      generatedTargetKeysRef.current.clear();
    }
    const revision = activeRequestRef.current;
    if (isReadBackTarget || !generatedTargetKeysRef.current.has(targetKey)) {
      if (!isReadBackTarget) generatedTargetKeysRef.current.add(targetKey);

      // Generate suggestion asynchronously
      // Mark handoff greeting as sent immediately (before async) to prevent
      // race condition where concurrent calls see isFirstItem=true multiple times
      const isFirstItem = isAiAssisted && !handoffGreetingSentRef.current;
      if (isFirstItem) handoffGreetingSentRef.current = true;
      generatingSuggestionCountRef.current += 1;
      setGeneratingSuggestion(true);
      generateSuggestion(stage, item, session, transcriptions, {
        isAiAssisted,
        slotsFilled: readBackSlots,
        isFirstItem,
        targetMode,
        conversationContext,
        blockedItem,
        itemStatus,
      })
        .then((newSuggestion) => {
          if (!newSuggestion || activeRequestRef.current !== revision) return;
          // Fix 5: If the slot was completed while the request was in-flight,
          // discard the suggestion. Read store state directly (not a ref or
          // closure) so this check is never stale at promise resolution time.
          if (useWorkflowStore.getState().itemStatuses[item.id]?.status === "completed") return;
          // Fix 6 (read-back specific): Fix 5 only catches THIS item's own
          // status flipping to completed — but the read-back item's status
          // barely changes even as its CONTENT changes across corrections (a
          // confirmed correction updates slots_filled, not this item's
          // status). Two overlapping requests for the read-back item can
          // therefore both be in flight against DIFFERENT snapshots (e.g. one
          // requested before a correction confirmed, one after); if the OLDER
          // one resolves LAST, it would otherwise win the race and display
          // outdated values even though the underlying data is already
          // correct (reported live: a confirmed DOB correction, and
          // separately a confirmed IV-drips correction, both reverting to
          // their old/blank value in the read-back text after being
          // confirmed). Discard if the merged slots have moved on since this
          // request was made.
          if (isReadBackTarget) {
            const latestState = useWorkflowStore.getState();
            const latestReadBackSlots = mergeReadBackSlots(latestState.stages, latestState.itemStatuses, latestState.slotsFilled);
            if (JSON.stringify(latestReadBackSlots) !== JSON.stringify(readBackSlots)) return;
          }
          setSuggestions((prev) => {
            // Upsert by target (slot + mode): a low-confidence slot whose value is
            // refined on re-analysis UPDATES its guide in place instead of
            // appending a second, near-duplicate copy (the "re-appears" bug).
            // Returns the same reference when nothing changed.
            const updated = upsertSuggestionByTarget(prev, newSuggestion);
            // Notify parent only when the list actually changed.
            if (updated !== prev && onSuggestionsChange) {
              onSuggestionsChange(updated);
            }
            return updated;
          });
        })
        .catch((err) => {
          if (activeRequestRef.current === revision) generatedTargetKeysRef.current.delete(targetKey);
          console.error("[SuggestedResponseCard] Failed to generate suggestion:", err);
        })
        .finally(() => {
          generatingSuggestionCountRef.current = Math.max(0, generatingSuggestionCountRef.current - 1);
          if (generatingSuggestionCountRef.current === 0) setGeneratingSuggestion(false);
        });
    }
  }, [currentSlot, session, transcriptions, onSuggestionsChange, isAiAssisted, aiDataLoading, slotsFilled, itemStatuses, stages]);

  // Fix 5b: "resolves before" cleanup — when a suggestion was appended BEFORE
  // analyze marked the item completed, getState() in .then couldn't catch it.
  // Re-filter whenever itemStatuses changes to drop any suggestion whose item
  // is now completed. Fix 5a (.then guard) prevents re-appending, so it is
  // safe to clear all targetModes — including continue_stage read-backs.
  //
  // Also drops a stale NON-SLOT suggestion (greeting / "how can I help" /
  // topic confirmations) once a LATER item in the same stage already shows
  // progress, even though its own status never flipped to literal
  // "completed" — non-slot completion detection can be unreliable (see
  // isEffectivelyOpen in suggestion-target-resolver.mjs), and unlike a slot
  // there is no explicit "Confirm" action to ever clear it otherwise.
  // Reported live: "How can I help you today?" stayed in the panel after the
  // caller had already stated their intent, because "Ask how to assist
  // today" was still only "suggested" (not "completed"), which the OLD
  // filter here never dropped. Slot suggestions are untouched by this check
  // — isItemStillRelevantInStage is a no-op for type "slot", so a
  // low-confidence slot capture still accumulates until explicitly confirmed.
  useEffect(() => {
    setSuggestions((prev) => {
      const filtered = prev.filter((s) => {
        if (!s.itemId) return true;
        const status = useWorkflowStore.getState().itemStatuses[s.itemId];
        if (status?.status === "completed") return false;
        const candidate = findStageAndItemById(stages, s.itemId);
        if (candidate && !isItemStillRelevantInStage(candidate.item, candidate.stage, itemStatuses, slotsFilled)) {
          return false;
        }
        return true;
      });
      if (filtered.length === prev.length) return prev; // bail out — no change
      if (onSuggestionsChange) onSuggestionsChange(filtered);
      return filtered;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemStatuses, onSuggestionsChange, stages, slotsFilled]);

  // Fix 7: an already-displayed read-back suggestion can go stale even
  // though the underlying data is already correct. Reported live: a
  // correction is confirmed (slotsFilled/itemStatuses update), but the
  // read-back text keeps showing the pre-correction value until the caller
  // updates ANOTHER, unrelated slot. Root cause: the main effect above only
  // regenerates the read-back text when currentSlot IS RESOLVED to the
  // read-back item — but findCorrectionTargetSlot (suggestion-target-
  // resolver.mjs) keeps the resolved target locked onto that specific slot's
  // OWN collect_correction prompt for as long as the correction-trigger
  // phrase is still inside the rolling conversation window, often several
  // turns. The read-back card's own list entry just sits frozen for that
  // whole stretch, since currentSlot never points back at it in the
  // meantime. Refresh an EXISTING read-back entry directly whenever the
  // merged (slotsFilled + pending corrections) slots actually change,
  // independent of what the current resolved target happens to be.
  const suggestionsRef = useRef([]);
  useEffect(() => {
    suggestionsRef.current = suggestions;
  }, [suggestions]);
  const lastReadBackRefreshKeyRef = useRef(null);
  useEffect(() => {
    const merged = mergeReadBackSlots(stages, itemStatuses, slotsFilled);
    const mergedKey = JSON.stringify(merged);
    if (lastReadBackRefreshKeyRef.current === mergedKey) return;
    lastReadBackRefreshKeyRef.current = mergedKey;

    // Resolve against the AUTHORITATIVE item definition (stages), not the
    // flattened suggestion object — a suggestion only stores itemType/
    // itemLabel, so a read-back item identified solely by its
    // prompt_hint/hints (isReadBackItem also matches on those) would never
    // be found by checking the suggestion's own fields alone.
    let existing = null;
    let found = null;
    for (const s of suggestionsRef.current) {
      const candidate = findStageAndItemById(stages, s.itemId);
      if (!candidate) continue;
      if (isReadBackItem({
        itemType: candidate.item.type,
        itemLabel: candidate.item.label,
        itemPromptHint: candidate.item.prompt_hint,
        itemHints: candidate.item.hints,
      })) {
        existing = s;
        found = candidate;
        break;
      }
    }
    if (!existing || !found) return;

    generateSuggestion(found.stage, found.item, session, transcriptions, {
      isAiAssisted,
      slotsFilled: merged,
      targetMode: existing.targetMode,
      conversationContext: null,
      blockedItem: null,
      itemStatus: itemStatuses[existing.itemId],
    })
      .then((newSuggestion) => {
        if (!newSuggestion) return;
        // Same staleness discard as the main effect's Fix 6: drop this
        // response if the merged slots have moved on again since it was
        // requested (another correction landed while this was in flight).
        const latestState = useWorkflowStore.getState();
        const latestMerged = mergeReadBackSlots(latestState.stages, latestState.itemStatuses, latestState.slotsFilled);
        if (JSON.stringify(latestMerged) !== mergedKey) return;
        setSuggestions((prev) => {
          const updated = upsertSuggestionByTarget(prev, newSuggestion);
          if (updated !== prev && onSuggestionsChange) onSuggestionsChange(updated);
          return updated;
        });
      })
      .catch((err) => {
        console.error("[SuggestedResponseCard] Failed to refresh read-back suggestion:", err);
      });
  }, [itemStatuses, slotsFilled, stages, session, transcriptions, isAiAssisted, onSuggestionsChange]);

  const current = suggestions.find(s => currentSlot && s.itemId === currentSlot.item.id &&
    s.targetMode === currentSlot.targetMode && !(isAiAssisted && aiDataLoading));
  const orderedSuggestions = current ? [...suggestions.filter(s => s !== current), current] : suggestions;

  // Scroll on target switches even if the history length did not change.
  useEffect(() => {
    if (suggestions.length > 0) {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [suggestions.length, current?.id]);

  const handleCopy = (suggestion) => {
    navigator.clipboard.writeText(suggestion.text);
    setCopiedId(suggestion.id);
    notify({
      title: "Copied to clipboard",
      description: "Paste in your response",
      variant: "success",
    });
    setTimeout(() => setCopiedId(null), 2000);
  };

  // Workflow is done when there's no pending slot AND at least one item was
  // actually completed (not just skipped). Independent of suggestions so Fix 5b
  // clearing cards doesn't suppress the completion banner. Skipped-only flows
  // do not show "All items completed!" because skip route doesn't mark the
  // session done.
  const isComplete = !currentSlot && Object.values(itemStatuses).some((s) => s.status === "completed");

  return (
    <Card className="flex-1 basis-0 min-w-0 flex flex-col overflow-hidden border border-border">
      <CardHeader className="py-3 px-4 border-b shrink-0">
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-violet-500/10">
            <Sparkles className="h-3.5 w-3.5 text-violet-500" />
          </span>{tUi("Suggested Responses")}{generatingSuggestion && (
            <Badge variant="outline" className="ml-auto text-xs text-violet-600 dark:text-violet-400 border-violet-500/40">
              <Loader2 className="h-3 w-3 mr-1 animate-spin" />{tUi("Generating...")}</Badge>
          )}
          {!generatingSuggestion && suggestions.length > 0 && (
            <Badge variant="outline" className="ml-auto text-xs text-violet-600 dark:text-violet-400 border-violet-500/40">
              {suggestions.length}{tUi(" suggestions")}</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex-1 min-h-0 p-0 overflow-hidden">
        <ScrollArea className="h-full overflow-x-hidden" ref={scrollRef}>
          <div className="px-3 py-3 space-y-3 max-w-full min-w-0 overflow-x-hidden">
            {/* Fix 3: Show waiting state while AI data loads on AI-assisted calls */}
            {suggestions.length === 0 && isAiAssisted && aiDataLoading ? (
              <div className="text-center text-muted-foreground py-8">
                <Loader2 className="h-8 w-8 mx-auto mb-2 opacity-40 animate-spin" />
                <p className="text-sm font-medium">{tUi("Waiting for AI context...")}</p>
                <p className="text-xs mt-1">{tUi("Suggestions will appear after AI data is received")}</p>
              </div>
            ) : suggestions.length === 0 && !isComplete && currentSlot && generatingSuggestion ? (
              <div className="text-center text-muted-foreground py-8">
                <Loader2 className="h-8 w-8 mx-auto mb-2 opacity-40 animate-spin" />
                <p className="text-sm font-medium">{tUi("Generating suggestion...")}</p>
                <p className="text-xs mt-1">{tUi("One moment")}</p>
              </div>
            ) : suggestions.length === 0 && !isComplete ? (
              <div className="text-center text-muted-foreground py-8">
                <Sparkles className="h-8 w-8 mx-auto mb-2 opacity-30" />
                <p className="text-sm">{tUi("Waiting for workflow...")}</p>
                <p className="text-xs mt-1">{tUi("Suggestions will appear here")}</p>
              </div>
            ) : (
              <>
                {orderedSuggestions.map((suggestion) => {
                  const isCopied = copiedId === suggestion.id;
                  const isLatest = suggestion === current;
                  
                  return (
                    <div
                      key={suggestion.id}
                      className={`group w-full max-w-full min-w-0 box-border overflow-hidden p-3 rounded-lg border transition-all cursor-pointer ${
                        isLatest
                          ? "border-violet-500/40 bg-violet-500/5 hover:border-violet-500/60 hover:bg-violet-500/10"
                          : "border-border/50 bg-muted/20 hover:border-border hover:bg-muted/40"
                      }`}
                      onClick={() => handleCopy(suggestion)}
                    >
                      {/* Context badge */}
                      <div className="flex flex-wrap items-center gap-1.5 mb-2 min-w-0 max-w-full overflow-hidden">
                        <Badge 
                          variant="outline" 
                          className={`text-[10px] max-w-full min-w-0 overflow-hidden truncate ${
                            isLatest 
                              ? "text-foreground border-border"
                              : "text-muted-foreground"
                          }`}
                        >
                          <span className="truncate">{suggestion.stageName}</span>
                        </Badge>
                        <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                        <Badge 
                          variant="outline" 
                          className={`text-[10px] max-w-full min-w-0 overflow-hidden truncate ${
                            isLatest
                              ? "text-foreground border-border"
                              : "text-muted-foreground"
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
                            {/* Quoted-speech styling suits a single spoken
                                line, but a multi-line suggestion (e.g. the
                                read-back's fixed "Title: value" list) needs
                                clean left/right alignment on every line — a
                                literal quote mark on the first and last line
                                only would throw that off. */}
                            {suggestion.text?.includes("\n") ? suggestion.text : tUi("\"{value0}\"", { value0: suggestion.text })}
                          </p>
                          
                          {/* Slot options badges */}
                          {suggestion.slotOptions && (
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
                })}

                {/* Completion message */}
                {isComplete && (
                  <div className="text-center text-muted-foreground py-4 border-t">
                    <CheckCircle className="h-6 w-6 mx-auto mb-2 text-emerald-600 dark:text-emerald-400" />
                    <p className="text-sm font-medium text-emerald-700 dark:text-emerald-400">{tUi("All items completed!")}</p>
                    <p className="text-xs mt-1">{tUi("Great job finishing the workflow")}</p>
                  </div>
                )}

                <div ref={endRef} />
              </>
            )}
          </div>
        </ScrollArea>
      </CardContent>
    </Card>
  );
}

/**
 * Progress Bar with stage indicators
 */
function WorkflowProgressBar({
  stages,
  itemStatuses,
  completionPercentage,
  completedItems,
  totalItems,
  isComplete,
  slotsFilled = {},
}) {
  const tUi = useUiText();
  // Calculate percentage from items if not provided
  const displayPercentage = completionPercentage ?? 
    (totalItems > 0 ? Math.round((completedItems / totalItems) * 100) : 0);

  return (
    <div className="bg-card border border-border rounded-lg p-3">
      <div className="flex items-center gap-4">
        {/* Stage indicators */}
        <div className="flex items-center gap-1 shrink-0">
          {stages.map((stage, index) => {
            const completion = getStageCompletion(stage, itemStatuses, slotsFilled);
            return (
              <div
                key={stage.id}
                className={`flex items-center ${index < stages.length - 1 ? "gap-1" : ""}`}
                title={tUi("{value0}: {value1}/{value2}", { value0: stage.name, value1: completion.completed, value2: completion.total })}
              >
                <div
                  className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium transition-all ${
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
          <Progress
            value={displayPercentage}
            className="h-2"
            indicatorClassName="bg-emerald-600"
          />
        </div>

        {/* Percentage and count */}
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-sm text-muted-foreground">
            {completedItems}/{totalItems}
          </span>
          <Badge
            variant="outline"
            className={`text-sm font-bold ${
              isComplete
                ? "text-emerald-600 dark:text-emerald-400 border-emerald-500/40"
                : "text-foreground"
            }`}
          >
            {displayPercentage}%
          </Badge>
        </div>
      </div>
    </div>
  );
}

/**
 * Helper: Calculate stage completion
 */
function isSlotFilledFromWorkflowState(item, slotsFilled = {}) {
  if (item?.type !== "slot" || !item.slot_name) return false;
  const value = slotsFilled[item.slot_name];
  return value !== undefined && value !== null && value !== "";
}

function getStageCompletion(stage, itemStatuses, slotsFilled = {}) {
  if (!stage?.items) return { completed: 0, total: 0, isComplete: false };

  const total = stage.items.length;
  const completed = stage.items.filter((item) => {
    const status = itemStatuses[item.id];
    return status?.status === "completed" || isSlotFilledFromWorkflowState(item, slotsFilled);
  }).length;

  return {
    completed,
    total,
    isComplete: completed === total && total > 0,
  };
}

export default AgentAssistWorkflow;
