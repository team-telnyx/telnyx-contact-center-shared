"use client";
import { useInputsChanged } from "../../hooks/use-inputs-changed";
import { fetchConversationByCallControlId } from "@/lib/ai/conversation-lookup.mjs";
import { ConversationRecording, useConversationRecordings } from "@/components/contact-center/ConversationRecording";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useEffect, useMemo, useRef, useState } from "react";
import {
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import {
  IconRobot,
  IconCopy,
  IconCheck,
  IconMessageCircle,
} from "@tabler/icons-react";
import { Skeleton } from "@/components/ui/skeleton";
import AiConversationMessagesTab from "./AiConversationMessagesTab";
import AiConversationInsightsTab from "./AiConversationInsightsTab";
import AiConversationMetadataTab from "./AiConversationMetadataTab";
import AiConversationDynamicVariablesTab from "./AiConversationDynamicVariablesTab";
import AiConversationCostsTab from "./AiConversationCostsTab";

const AI_HEADER_NAME = "x-ai-call-id";

function normalizeHeaderName(value) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function getAiCallIdFromEvents(events) {
  if (!Array.isArray(events)) return null;
  for (const event of events) {
    const type = String(
      event?.event_type || event?.eventType || event?.type || "",
    ).toLowerCase();
    if (!type.includes("call.initiated")) continue;
    const payload = event?.payload?.payload || event?.payload || {};
    const customHeaders =
      payload?.custom_headers || payload?.customHeaders || [];
    if (!Array.isArray(customHeaders)) continue;
    const match = customHeaders.find(
      (header) => normalizeHeaderName(header?.name) === AI_HEADER_NAME,
    );
    if (match?.value) return match.value;
  }
  return null;
}

function CopyInline({ value }) {
  const tUi = useUiText();
  const [copied, setCopied] = useState(false);
  async function doCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (_) {}
  }
  return (
    <Button
      size="icon"
      variant="ghost"
      className={copied ? "h-7 w-7 text-telnyx-green" : "h-7 w-7"}
      onClick={doCopy}
      title={copied ? tUi("Copied") : tUi("Copy")}
    >
      {copied ? (
        <IconCheck className="size-4 text-telnyx-green" />
      ) : (
        <IconCopy className="size-4" />
      )}
    </Button>
  );
}

export default function AiConversationSheet({
  interaction,
  recording: suppliedRecording = null,
  triggerClassName,
  iconClassName,
  stopPropagation = false,
  open: openProp,
  onOpenChange,
  hideTrigger = false,
}) {
  const tUi = useUiText();
  const [internalOpen, setInternalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState("conversation");
  const isOpen = openProp ?? internalOpen;
  const handleOpenChange = (nextOpen) => {
    if (onOpenChange) {
      onOpenChange(nextOpen);
    } else {
      setInternalOpen(nextOpen);
    }
  };

  // Initialize aiCallControlId immediately from interaction prop
  // Use ONLY ai_call_control_id (from X-AI-Call-ID header), not agent_call_control_id
  const initialAiCallControlId = useMemo(() => {
    return (
      interaction?.metadata?.ai_call_control_id ||
      interaction?.metadata?.ai_call_id ||
      interaction?.ai_call_control_id ||
      interaction?.aiCallControlId ||
      null
    );
  }, [
    interaction?.metadata?.ai_call_control_id,
    interaction?.metadata?.ai_call_id,
    interaction?.ai_call_control_id,
    interaction?.aiCallControlId,
  ]);

  // Check if we have a conversation_id directly (for scheduled events)
  const conversationId = useMemo(() => {
    return (
      interaction?.conversation_id ||
      interaction?.metadata?.conversation_id ||
      null
    );
  }, [interaction?.conversation_id, interaction?.metadata?.conversation_id]);

  const [discoveredAiCall, setDiscoveredAiCall] = useState(null);
  const aiCallControlId = initialAiCallControlId ||
    (discoveredAiCall?.sessionId === interaction?.call_session_id ? discoveredAiCall?.id : null);
  const [conversation, setConversation] = useState(null);
  const [loadingConversation, setLoadingConversation] = useState(true);
  const [conversationError, setConversationError] = useState(false);
  const [usedDemoApiKey, setUsedDemoApiKey] = useState(false);
  const [messages, setMessages] = useState([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const wavesurferRef = useRef(null);
  const media = useConversationRecordings(isOpen, conversation?.id, usedDemoApiKey, suppliedRecording);

  const isInbound = useMemo(() => {
    const direction = String(interaction?.direction || "").toLowerCase();
    return direction === "incoming" || direction === "inbound";
  }, [interaction?.direction]);

  // Check if this call came from X-AI-Call-ID header (has ai_call_control_id)
  const hasAiCallControlId = useMemo(() => {
    return !!(
      interaction?.metadata?.ai_call_control_id ||
      interaction?.ai_call_control_id ||
      aiCallControlId
    );
  }, [
    interaction?.metadata?.ai_call_control_id,
    interaction?.ai_call_control_id,
    aiCallControlId,
  ]);

  useEffect(() => {
    // If we already have it from metadata, don't fetch
    if (initialAiCallControlId) {
      return;
    }
    if (!interaction?.call_session_id || !isInbound) {
      return;
    }
    let cancelled = false;
    async function loadCallHeader() {
      try {
        const params = new URLSearchParams();
        params.set("page[number]", "1");
        params.set("page[size]", "100");
        params.set(
          "filter[application_session_id]",
          interaction.call_session_id,
        );

        const res = await fetch(
          `/api/voice/call-history/events?${params.toString()}`,
          { cache: "no-store" },
        );
        const data = await res.json();
        if (!cancelled && data?.ok) {
          const events = Array.isArray(data?.data) ? data.data : [];
          const aiId = getAiCallIdFromEvents(events);
          setDiscoveredAiCall({ sessionId: interaction.call_session_id, id: aiId || null });
        } else if (!cancelled) {
          setDiscoveredAiCall(null);
        }
      } catch {
        if (!cancelled) setDiscoveredAiCall(null);
      }
    }
    loadCallHeader();
    return () => {
      cancelled = true;
    };
  }, [interaction?.call_session_id, initialAiCallControlId, isInbound]);

  useEffect(() => {
    if (!isOpen) return;

    // The original AI leg is authoritative; the human agent leg is unrelated.
    const agentCallControlId =
      aiCallControlId || interaction?.metadata?.agent_call_control_id;

    let cancelled = false;
    async function loadConversation() {
      setConversation(null);
      setConversationError(false);
      setMessages([]);
      setUsedDemoApiKey(false);
      if (!agentCallControlId && !conversationId) { setLoadingConversation(false); return; }
      setLoadingConversation(true);
      try {
        let res;
        let conversationFound = false;

        // If we have conversation_id, load directly by ID
        if (conversationId && !aiCallControlId) {
          res = await fetch(
            `/api/ai/conversations/${encodeURIComponent(conversationId)}`,
            {
              cache: "no-store",
            },
          );
          if (!cancelled && res.ok) {
            const data = await res.json();
            // Handle API response format: { ok: true, data: {...} }
            const conversation = data?.data || data;
            if (conversation?.id === conversationId && (!aiCallControlId || conversation.metadata?.call_control_id === aiCallControlId)) {
              setConversation(conversation);
              conversationFound = true;
            }
          }

          // If not found and this is an AI call, try with demo API key
          if (!conversationFound && hasAiCallControlId) {
            const demoRes = await fetch(
              `/api/ai/conversations/${encodeURIComponent(conversationId)}?useDemoApiKey=true`,
              {
                cache: "no-store",
              },
            );
            if (!cancelled && demoRes.ok) {
              const demoData = await demoRes.json();
              const demoConversation = demoData?.data || demoData;
              if (demoConversation?.id === conversationId && (!aiCallControlId || demoConversation.metadata?.call_control_id === aiCallControlId)) {
                setConversation(demoConversation);
                setUsedDemoApiKey(true);
                conversationFound = true;
              }
            }
          }

          if (!cancelled && !conversationFound) {
            setConversation(null);
            setConversationError(!res.ok && res.status !== 404);
          }
        } else if (agentCallControlId) {
          // Load by filtering with call_control_id from metadata
          // Resolve only the original AI leg before trying the secondary account.
          let result = await fetchConversationByCallControlId(agentCallControlId, false);
          let shouldTryDemo = !result.ok || result.status === 403 || result.status === 404;

          if (!cancelled && result.ok && result.conversation) {
            setConversation(result.conversation);
            conversationFound = true;
          } else {
            // Fallback: try with ai_call_control_id if different from agent_call_control_id
            const aiCallId = interaction?.metadata?.ai_call_control_id;
            if (aiCallId && aiCallId !== agentCallControlId) {
              result = await fetchConversationByCallControlId(aiCallId, false);
              if (!cancelled && result.ok && result.conversation) {
                setConversation(result.conversation);
                conversationFound = true;
              } else if (!result.ok || result.status === 403 || result.status === 404) {
                shouldTryDemo = true;
              }
            }

            // If still not found and this is an AI call, try with demo API key
            if (!conversationFound && hasAiCallControlId && shouldTryDemo) {
              // Try with agent_call_control_id on demo account
              result = await fetchConversationByCallControlId(agentCallControlId, true);
              if (!cancelled && result.ok && result.conversation) {
                setConversation(result.conversation);
                setUsedDemoApiKey(true);
                conversationFound = true;
              } else if (aiCallId && aiCallId !== agentCallControlId) {
                // Try with ai_call_control_id on demo account
                result = await fetchConversationByCallControlId(aiCallId, true);
                if (!cancelled && result.ok && result.conversation) {
                  setConversation(result.conversation);
                  setUsedDemoApiKey(true);
                  conversationFound = true;
                }
              }
            }

            if (!cancelled && !conversationFound) {
              setConversation(null);
              setConversationError(result.status === 0 || (result.status >= 400 && result.status !== 404));
            }
          }
        }
      } catch {
        if (!cancelled) { setConversation(null); setConversationError(true); }
      } finally {
        if (!cancelled) setLoadingConversation(false);
      }
    }
    loadConversation();
    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    aiCallControlId,
    hasAiCallControlId,
    conversationId,
    interaction?.metadata?.agent_call_control_id,
    interaction?.metadata?.ai_call_control_id,
  ]);

  if (useInputsChanged([isOpen])) {
    if (!isOpen) {
      setActiveTab("conversation");
      setMessages([]);
      setIsPlaying(false);
      setCurrentTime(0);
      setUsedDemoApiKey(false);
    }
  }

  const latencyMetrics = useMemo(() => {
    const assistantMessages = messages.filter(
      (m) => m?.role === "assistant" && m?.metadata,
    );

    if (assistantMessages.length === 0) {
      return { avgSTT: 0, avgLLM: 0, avgTTS: 0, avgTurn: 0 };
    }

    let totalSTT = 0;
    let totalLLM = 0;
    let totalTTS = 0;
    let totalTurn = 0;
    let countSTT = 0;
    let countLLM = 0;
    let countTTS = 0;
    let countTurn = 0;

    assistantMessages.forEach((msg) => {
      if (msg.metadata.transcription_duration_ms) {
        totalSTT += msg.metadata.transcription_duration_ms;
        countSTT++;
      }
      if (msg.metadata.llm_first_token_duration_ms) {
        totalLLM += msg.metadata.llm_first_token_duration_ms;
        countLLM++;
      }
      if (msg.metadata.audio_first_token_duration_ms) {
        totalTTS += msg.metadata.audio_first_token_duration_ms;
        countTTS++;
      }
      if (msg.metadata.end_user_perceived_latency_ms) {
        totalTurn += msg.metadata.end_user_perceived_latency_ms;
        countTurn++;
      }
    });

    return {
      avgSTT: countSTT > 0 ? Math.round(totalSTT / countSTT) : 0,
      avgLLM: countLLM > 0 ? Math.round(totalLLM / countLLM) : 0,
      avgTTS: countTTS > 0 ? Math.round(totalTTS / countTTS) : 0,
      avgTurn: countTurn > 0 ? Math.round(totalTurn / countTurn) : 0,
    };
  }, [messages]);

  const latencyPercentages = useMemo(() => {
    const total =
      latencyMetrics.avgSTT + latencyMetrics.avgLLM + latencyMetrics.avgTTS;
    if (total === 0) return { stt: 0, llm: 0, tts: 0 };

    return {
      stt: (latencyMetrics.avgSTT / total) * 100,
      llm: (latencyMetrics.avgLLM / total) * 100,
      tts: (latencyMetrics.avgTTS / total) * 100,
    };
  }, [latencyMetrics]);

  if (!aiCallControlId && !conversationId) return null;

  return (
    <Sheet open={isOpen} onOpenChange={handleOpenChange}>
      {!hideTrigger && (
        <SheetTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className={["h-8 w-8", triggerClassName].filter(Boolean).join(" ")}
            title={tUi("AI conversation history")}
            onClick={(event) => {
              if (stopPropagation) event.stopPropagation();
            }}
          >
            <IconMessageCircle
              className={["h-4 w-4 text-violet-500", iconClassName]
                .filter(Boolean)
                .join(" ")}
            />
          </Button>
        </SheetTrigger>
      )}
      <SheetContent side="end">
        <SheetHeader className="gap-1">
          <SheetTitle className="flex items-center gap-2">
            <IconRobot className="h-5 w-5 text-violet-500 shrink-0" />
            <span className="truncate">
              {conversation?.name || tUi("Voice Assistant Conversation")}
            </span>
          </SheetTitle>
          <SheetDescription asChild>
            <div className="space-y-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="truncate" title={conversation?.id}>
                  {conversation?.id || aiCallControlId}
                </span>
                {(conversation?.id || aiCallControlId) && (
                  <CopyInline value={conversation?.id || aiCallControlId} />
                )}
              </div>

              {latencyMetrics.avgTurn > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground font-medium">{tUi("Average Latency")}</span>
                    <span className="font-mono font-semibold text-blue-600">
                      {latencyMetrics.avgTurn}{tUi("ms")}</span>
                  </div>
                  <div className="flex h-2 rounded-full overflow-hidden bg-muted">
                    {latencyPercentages.stt > 0 && (
                      <div
                        className="bg-red-500"
                        style={{ width: `${latencyPercentages.stt}%` }}
                        title={tUi("STT: {value0}ms", { value0: latencyMetrics.avgSTT })}
                      />
                    )}
                    {latencyPercentages.llm > 0 && (
                      <div
                        className="bg-green-500"
                        style={{ width: `${latencyPercentages.llm}%` }}
                        title={tUi("LLM: {value0}ms", { value0: latencyMetrics.avgLLM })}
                      />
                    )}
                    {latencyPercentages.tts > 0 && (
                      <div
                        className="bg-orange-500"
                        style={{ width: `${latencyPercentages.tts}%` }}
                        title={tUi("TTS: {value0}ms", { value0: latencyMetrics.avgTTS })}
                      />
                    )}
                  </div>
                  <div className="flex items-center justify-between text-[9px] font-mono">
                    {latencyMetrics.avgSTT > 0 && (
                      <span className="text-red-600">{tUi("STT:")}{latencyMetrics.avgSTT}{tUi("ms")}</span>
                    )}
                    {latencyMetrics.avgLLM > 0 && (
                      <span className="text-green-600">{tUi("LLM:")}{latencyMetrics.avgLLM}{tUi("ms")}</span>
                    )}
                    {latencyMetrics.avgTTS > 0 && (
                      <span className="text-orange-600">{tUi("TTS:")}{latencyMetrics.avgTTS}{tUi("ms")}</span>
                    )}
                  </div>
                </div>
              )}
            </div>
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 min-h-0 flex flex-col px-4 pb-4">
          <ConversationRecording media={media} player={wavesurferRef} onTime={setCurrentTime} onPlaying={setIsPlaying} />
          <Tabs
            value={activeTab}
            onValueChange={setActiveTab}
            className="flex-1 min-h-0 flex flex-col"
          >
            <TabsList className="mt-2">
              <TabsTrigger value="conversation">{tUi("Conversation")}</TabsTrigger>
              <TabsTrigger value="insights">{tUi("Insights")}</TabsTrigger>
              <TabsTrigger value="metadata">{tUi("Metadata")}</TabsTrigger>
              <TabsTrigger value="dynamic">{tUi("Dynamic Variables")}</TabsTrigger>
              <TabsTrigger value="costs">{tUi("Costs")}</TabsTrigger>
            </TabsList>

            <TabsContent
              value="conversation"
              className="flex-1 min-h-0 flex flex-col overflow-hidden"
            >
              {!loadingConversation && !conversation && (
                <div className="text-sm text-muted-foreground p-2">{tUi(conversationError ? "Unable to load conversation" : "No AI conversation found for this call.")}</div>
              )}
              {loadingConversation && <Skeleton className="mt-4 h-40 w-full" />}
              {!loadingConversation && conversation && <AiConversationMessagesTab
                key={conversation.id}
                conversation={conversation}
                enabled={isOpen && activeTab === "conversation"}
                recording={media.recording}
                currentTime={currentTime}
                isPlaying={isPlaying}
                useDemoApiKey={usedDemoApiKey}
                hasAiCallControlId={hasAiCallControlId}
                onMessagesLoaded={setMessages}
                aiCallControlId={aiCallControlId}
                onSeek={(timeInSeconds) => {
                  const playbackDuration = wavesurferRef.current?.getDuration() || 0;
                  if (wavesurferRef.current && playbackDuration > 0) {
                    const seekPosition = Math.min(timeInSeconds / playbackDuration, 1);
                    wavesurferRef.current.seekTo(seekPosition);
                    if (!isPlaying) {
                      wavesurferRef.current.play();
                    }
                  }
                }}
              />}
            </TabsContent>

            <TabsContent
              value="insights"
              className="flex-1 min-h-0 overflow-auto py-2 space-y-2"
            >
              {!loadingConversation && !conversation && (
                <div className="text-sm text-muted-foreground p-2">{tUi(conversationError ? "Unable to load conversation" : "No AI conversation found for this call.")}</div>
              )}
              {loadingConversation && <Skeleton className="h-40 w-full" />}
              {!loadingConversation && conversation && <AiConversationInsightsTab
                key={conversation.id}
                conversation={conversation}
                enabled={isOpen && activeTab === "insights"}
                useDemoApiKey={usedDemoApiKey}
                hasAiCallControlId={hasAiCallControlId}
              />}
            </TabsContent>

            <TabsContent
              value="metadata"
              className="flex-1 min-h-0 overflow-auto py-2"
            >
              <AiConversationMetadataTab
                conversation={conversation}
                loading={loadingConversation}
              />
            </TabsContent>

            <TabsContent
              value="dynamic"
              className="flex-1 min-h-0 overflow-auto py-2"
            >
              <AiConversationDynamicVariablesTab
                conversation={conversation}
                enabled={isOpen && activeTab === "dynamic"}
                useDemoApiKey={usedDemoApiKey}
                hasAiCallControlId={hasAiCallControlId}
              />
            </TabsContent>

            <TabsContent
              value="costs"
              className="flex-1 min-h-0 overflow-auto py-2"
            >
              <AiConversationCostsTab conversation={conversation || interaction} useDemoApiKey={usedDemoApiKey} />
            </TabsContent>
          </Tabs>
        </div>
      </SheetContent>
    </Sheet>
  );
}
