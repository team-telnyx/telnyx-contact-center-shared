"use client";
import { ConversationRecording, useConversationRecordings } from "@/components/contact-center/ConversationRecording";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useEffect, useMemo, useState, useRef } from "react";
import {
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { IconCopy, IconCheck } from "@tabler/icons-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import AiConversationMessagesTab from "@/components/contact-center/AiConversationMessagesTab";
import AiConversationInsightsTab from "@/components/contact-center/AiConversationInsightsTab";
import AiConversationMetadataTab from "@/components/contact-center/AiConversationMetadataTab";
import AiConversationDynamicVariablesTab from "@/components/contact-center/AiConversationDynamicVariablesTab";
import AiConversationCostsTab from "@/components/contact-center/AiConversationCostsTab";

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

function formatMessageTimestamps(msg) {
  // Use sent_at for timestamp display
  const sent = msg?.sent_at || msg?.metadata?.sent_at;
  return sent ? formatTimestamp(sent) : "";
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

export default function ConversationMessagesSheet({ conversation, children, useDemoApiKey = false, embedded = false }) {
  const tUi = useUiText();
  const [sheetOpen, setOpen] = useState(false);
  const open = embedded || sheetOpen;
  const [activeTab, setActiveTab] = useState("conversation");
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [messages, setMessages] = useState([]);
  const [fullConversation, setFullConversation] = useState(conversation);
  const [loadingConversation, setLoadingConversation] = useState(false);
  const wavesurferRef = useRef(null);
  const media = useConversationRecordings(open, conversation?.id, useDemoApiKey);

  // Calculate average latency metrics
  const latencyMetrics = useMemo(() => {
    const assistantMessages = messages.filter(
      (m) => m?.role === "assistant" && m?.metadata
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

  // Calculate percentages for progress bar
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

  // Fetch full conversation details when sheet opens
  useEffect(() => {
    if (!open || !conversation?.id) return;

    let cancelled = false;
    const fetchFullConversation = async () => {
      setLoadingConversation(true);
      try {
        // Read details from the same account that supplied the history row.
        const convRes = await fetch(
          `/api/ai/conversations/${encodeURIComponent(conversation.id)}${useDemoApiKey ? "?useDemoApiKey=true" : ""}`,
          { cache: "no-store" }
        );
        const convData = await convRes.json();

        if (cancelled) return;
        if (convData.ok && convData.data) {
          setFullConversation(convData.data);
        } else {
          // Fallback to passed conversation if fetch fails
          setFullConversation(conversation);
        }
      } catch (err) {
        if (cancelled) return;
        console.error("[ConversationMessagesSheet] Error fetching conversation:", err);
        // Fallback to passed conversation
        setFullConversation(conversation);
      } finally {
        if (!cancelled) setLoadingConversation(false);
      }
    };

    fetchFullConversation();
    return () => { cancelled = true; };
  }, [open, conversation, useDemoApiKey]);

  const handleOpenChange = (newOpen) => {
    setFullConversation(conversation);
    if (!newOpen) {
      setIsPlaying(false);
      setCurrentTime(0);
      setMessages([]);
    }
    // Stop playback when closing the sheet
    if (!newOpen && wavesurferRef.current) {
      try {
        if (wavesurferRef.current.isPlaying()) {
          wavesurferRef.current.pause();
        }
      } catch (e) {
        // ignore
      }
    }
    setOpen(newOpen);
  };

  const body = (
        <div className="flex-1 min-h-0 flex flex-col px-4">
          <ConversationRecording media={media} player={wavesurferRef} onTime={setCurrentTime} onPlaying={setIsPlaying} />
          <Tabs
            value={activeTab}
            onValueChange={setActiveTab}
            className="flex-1 min-h-0 flex flex-col"
          >
            <TabsList className={embedded ? "mt-2 flex-wrap gap-x-4 gap-y-0" : "mt-2"}>
              <TabsTrigger value="conversation">{tUi("Conversation")}</TabsTrigger>
              <TabsTrigger value="insights">{tUi("Insights")}</TabsTrigger>
              <TabsTrigger value="metadata">{tUi("Metadata")}</TabsTrigger>
              <TabsTrigger value="dynamic">{tUi("Dynamic Variables")}</TabsTrigger>
              <TabsTrigger value="costs">{tUi("Costs")}</TabsTrigger>
            </TabsList>

            <TabsContent
              value="conversation"
              className="flex-1 min-h-0 flex flex-col"
            >
              <AiConversationMessagesTab
                useDemoApiKey={useDemoApiKey}
                conversation={fullConversation || conversation}
                enabled={open && activeTab === "conversation"}
                recording={media.recording}
                currentTime={currentTime}
                isPlaying={isPlaying}
                onMessagesLoaded={setMessages}
                onSeek={(timeInSeconds) => {
                  const duration = wavesurferRef.current?.getDuration();
                  if (wavesurferRef.current && duration > 0) {
                    const seekPosition = Math.min(timeInSeconds / duration, 1);
                    wavesurferRef.current.seekTo(seekPosition);
                    if (!isPlaying) {
                      wavesurferRef.current.play();
                    }
                  }
                }}
              />
            </TabsContent>

            <TabsContent
              value="insights"
              className="flex-1 min-h-0 overflow-auto py-2 space-y-2"
            >
              <AiConversationInsightsTab
                useDemoApiKey={useDemoApiKey}
                conversation={fullConversation || conversation}
                enabled={open && activeTab === "insights"}
              />
            </TabsContent>

            <TabsContent
              value="metadata"
              className="flex-1 min-h-0 overflow-auto py-2"
            >
              <AiConversationMetadataTab
                conversation={fullConversation || conversation}
                loading={loadingConversation}
              />
            </TabsContent>

            <TabsContent
              value="dynamic"
              className="flex-1 min-h-0 overflow-auto py-2"
            >
              <AiConversationDynamicVariablesTab
                useDemoApiKey={useDemoApiKey}
                conversation={fullConversation || conversation}
                enabled={open && activeTab === "dynamic"}
              />
            </TabsContent>

            <TabsContent
              value="costs"
              className="flex-1 min-h-0 overflow-auto py-2"
            >
              <AiConversationCostsTab useDemoApiKey={useDemoApiKey} conversation={fullConversation || conversation} />
            </TabsContent>
          </Tabs>
        </div>
  );
  if (embedded) return body;

  return (
    <Sheet open={open} onOpenChange={handleOpenChange}>
      <SheetTrigger asChild>{children}</SheetTrigger>
      <SheetContent side="end">
        <SheetHeader className="gap-1">
          <SheetTitle className="truncate">
            {fullConversation?.name || fullConversation?.id || conversation?.name || conversation?.id}
          </SheetTitle>
          <SheetDescription asChild>
            <div className="space-y-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="truncate" title={fullConversation?.id || conversation?.id}>
                  {fullConversation?.id || conversation?.id}
                </span>
                {(fullConversation?.id || conversation?.id) && (
                  <CopyInline value={fullConversation?.id || conversation?.id} />
                )}
              </div>

              {/* Average Latency Metrics */}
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
        {body}
      </SheetContent>
    </Sheet>
  );
}
