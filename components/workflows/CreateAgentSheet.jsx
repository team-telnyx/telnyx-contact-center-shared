"use client";
import { loadTransferUri, workflowAgentTools, verifyWorkflowTools } from "@/lib/ai/workflow-agent-tools.mjs";
import { TtsCatalogFields, useTtsCatalog } from "@/components/speech/TtsCatalogFields";

import { SpeechLanguageSelect } from "@/components/speech/SpeechLanguageSelect";
import { assistantVoiceUsage } from "@/lib/speech/voice-catalog.mjs";
import { assistantCatalogModels } from "@/lib/ai/model-providers.mjs";
import { TranscriptionModelSelect, useTranscriptionCatalog } from "@/components/speech/TranscriptionModelSelect";
import AIModels from "@/components/assistants/AIModels";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useState, useEffect, useMemo } from "react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetFooter,
  SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { IconRobot, IconLoader2, IconVolume, IconMicrophone, IconBrain, IconCheck, IconHeadphones, IconCircleDashed, IconCircleX, IconPhoneCall } from "@tabler/icons-react";
import {
  NOISE_SUPPRESSION_PROVIDERS,
  getDefaultTranscriptionLanguage,
  getNoiseSuppressionConfigDefaults,
} from "@/config/voice";

// Helper functions for language filtering
function normalizeLocaleCode(code) {
  try {
    const s = String(code || "").replace(/_/g, "-");
    // Handle simple 2-letter codes
    if (/^[a-zA-Z]{2}$/.test(s)) {
      return s.toLowerCase();
    }
    const m = s.match(/^([a-zA-Z]{2,3})(?:-([a-zA-Z]{2,4}|\d{3}))?$/);
    if (!m) return s.toLowerCase();
    const lang = m[1].toLowerCase();
    const region = m[2] ? m[2].toUpperCase() : null;
    return region ? `${lang}-${region}` : lang;
  } catch (_) {
    return null;
  }
}

function regionToFlag(region) {
  try {
    const r = String(region || "").toUpperCase();
    if (!/^[A-Z]{2}$/.test(r)) return "";
    const codePoints = [...r].map((c) => 0x1f1e6 + (c.charCodeAt(0) - 65));
    return String.fromCodePoint(...codePoints);
  } catch (_) {
    return "";
  }
}


// Default region for language codes (for flags)
const DEFAULT_REGION_MAP = {
  en: "US", es: "ES", fr: "FR", de: "DE", it: "IT", pt: "PT", nl: "NL",
  pl: "PL", ru: "RU", ja: "JP", ko: "KR", zh: "CN", ar: "SA", hi: "IN",
  tr: "TR", vi: "VN", th: "TH", id: "ID", ms: "MY", sv: "SE", da: "DK",
  fi: "FI", no: "NO", cs: "CZ", sk: "SK", hu: "HU", ro: "RO", bg: "BG",
  uk: "UA", el: "GR", he: "IL", fa: "IR", ur: "PK", bn: "BD", ta: "IN",
  te: "IN", mr: "IN", gu: "IN", kn: "IN", ml: "IN", pa: "IN", or: "IN",
  as: "IN", ne: "NP", si: "LK", my: "MM", km: "KH", lo: "LA", ka: "GE",
  hy: "AM", az: "AZ", kk: "KZ", uz: "UZ", tg: "TJ", ky: "KG", tk: "TM",
  mn: "MN", et: "EE", lv: "LV", lt: "LT", sq: "AL", mk: "MK", bs: "BA",
  hr: "HR", sr: "RS", sl: "SI", mt: "MT", is: "IS", ga: "IE", cy: "GB",
  eu: "ES", ca: "ES", gl: "ES", af: "ZA", sw: "KE", ha: "NG", yo: "NG",
  ig: "NG", zu: "ZA", xh: "ZA", am: "ET", so: "SO", mg: "MG", ht: "HT",
  mi: "NZ", yue: "HK", auto: null, multi: null,
};

function getLanguageDisplayInfo(langCode) {
  const normalized = normalizeLocaleCode(langCode);
  if (!normalized) return { value: langCode, label: langCode, flag: "🌐" };
  
  // Handle special Flux/Telnyx language modes
  if (normalized === "auto") {
    return { value: langCode, label: "Auto (experimental)", flag: "🌐" };
  }
  if (normalized === "multi") {
    return { value: langCode, label: "Multilingual (No audio hint)", flag: "🌐" };
  }
  if (normalized === "auto_detect") {
    return { value: langCode, label: "Auto Detect", flag: "🌐" };
  }
  
  const parts = normalized.split("-");
  const lang = parts[0];
  const region = parts[1] || DEFAULT_REGION_MAP[lang];
  
  let label = normalized.toUpperCase();
  let flag = "🌐";
  
  try {
    const langNames = new Intl.DisplayNames(undefined, { type: "language" });
    const regionNames = new Intl.DisplayNames(undefined, { type: "region" });
    
    const langName = langNames.of(lang) || lang.toUpperCase();
    if (region) {
      const regionName = regionNames.of(region) || region;
      label = `${langName} (${regionName})`;
      flag = regionToFlag(region);
    } else {
      label = langName;
      flag = DEFAULT_REGION_MAP[lang] ? regionToFlag(DEFAULT_REGION_MAP[lang]) : "🌐";
    }
  } catch (_) {}
  
  return { value: langCode, label, flag };
}

/**
 * CreateAgentSheet - Creates a Telnyx AI Agent from workflow instructions
 */
export default function CreateAgentSheet({
  open,
  onOpenChange,
  workflow,
  stages = [],
  onAgentCreated,
}) {
  const tUi = useUiText();
  const workflowId = workflow?.id;
  const [creating, setCreating] = useState(false);
  
  // Progress tracking for creation steps
  const [creationSteps, setCreationSteps] = useState([
    { id: "assistant", label: "Create AI Assistant", status: "pending" },
    { id: "telephony", label: "Enable Voice Channel", status: "pending" },
    { id: "insights", label: "Configure Insights", status: "pending" },
    { id: "workflow", label: "Link to Workflow", status: "pending" },
  ]);
  
  const creationFailure = creationSteps.find(step => step.status === "error");

  // AI Model settings
  const [llmModels, setLlmModels] = useState([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [selectedModel, setSelectedModel] = useState("");
  // The platform default is loaded separately; Create waits for it and never
  // sends an empty model (no model is chosen in code).
  const [loadingDefaultModel, setLoadingDefaultModel] = useState(false);
  
  // TTS settings (default: Telnyx NaturalHD Astra)
  const DEFAULT_TTS_VOICE = "Telnyx.NaturalHD.astra";
  const ttsCatalog = useTtsCatalog(assistantVoiceUsage(selectedModel), open);
  const [chosenVoice, setTtsVoice] = useState(DEFAULT_TTS_VOICE);
  const ttsVoice = useMemo(() => {
    const candidates = ttsCatalog.providers.flatMap(p => p.models.flatMap(m => m.voices));
    return candidates.find(v => v.id === chosenVoice)?.id || candidates[0]?.id || "";
  }, [ttsCatalog.providers, chosenVoice]);
  const [selectedRef, setSelectedRef] = useState("");
  const [voiceReady, setVoiceReady] = useState(false);
  const elevenLabsApiKeyRef = selectedRef || ttsCatalog.elevenLabsApiKeyRef || "";

  const [sttModel, setSttModel] = useState("deepgram/flux");
  const [sttLanguage, setSttLanguage] = useState("auto");
  
  // Noise suppression
  const [noiseSuppressionEnabled, setNoiseSuppressionEnabled] = useState(true);
  const [noiseSuppressionEngine, setNoiseSuppressionEngine] = useState("krisp");
  
  // Agent name (defaults to workflow name)
  const [agentName, setAgentName] = useState("");
  
  // Custom instructions (optional override)
  const [customInstructions, setCustomInstructions] = useState("");
  
  // Created agent
  const [createdAgent, setCreatedAgent] = useState(null);
  
  // Call flows for transfer tool
  const [callFlows, setCallFlows] = useState([]);
  const [loadingCallFlows, setLoadingCallFlows] = useState(true);
  const [flowListFailed, setFlowListFailed] = useState(false);
  const [route, setRoute] = useState(null);
  const [retry, setRetry] = useState(0);
  const [selectedCallFlowId, setSelectedCallFlowId] = useState("");
  
  const currentRoute = route?.flowId === selectedCallFlowId ? route : null;
  const transferBlocked = loadingCallFlows || flowListFailed || Boolean(selectedCallFlowId && !currentRoute?.uri);

  // Check if ElevenLabs is selected
  const isElevenLabs = ttsVoice?.toLowerCase().startsWith("elevenlabs.");
  
  const assistantNoiseSuppressionProviders = NOISE_SUPPRESSION_PROVIDERS.filter((engine) =>
    ["krisp", "deepfilternet"].includes(engine.value)
  );

  // Reset state when sheet opens
  useEffect(() => {
    // Cancelled when the sheet closes: a default-model request from an earlier
    // opening can neither insert its model nor end this opening's loading state.
    const controller = new AbortController();
    if (open) {
      setAgentName(workflow?.name ? `${workflow.name} Agent` : "Test Agent");
      setCustomInstructions("");
      setCreatedAgent(null);
      setSelectedModel(workflow?.llm_model || "");
      // No model of its own: start from the platform default model (Admin → AI Copilot).
      const needsDefaultModel = Boolean(!workflow?.llm_model && workflowId);
      setLoadingDefaultModel(needsDefaultModel);
      if (needsDefaultModel) {
        fetch(`/api/admin/workflows/${workflowId}/model-catalog`, { cache: "no-store", signal: controller.signal })
          .then((response) => (response.ok ? response.json() : null))
          .then((data) => {
            if (controller.signal.aborted) return;
            const platformModel = data?.platformDefault?.model;
            if (platformModel) setSelectedModel((current) => current || platformModel);
          })
          .catch(() => {})
          .finally(() => {
            if (!controller.signal.aborted) setLoadingDefaultModel(false);
          });
      }
      setTtsVoice(DEFAULT_TTS_VOICE);
      setSttModel("deepgram/flux");
      setSttLanguage(getDefaultTranscriptionLanguage("deepgram/flux"));
      setNoiseSuppressionEngine("krisp");
      setSelectedCallFlowId("");
      setRoute(null);
      setCreationSteps([
        { id: "assistant", label: "Create AI Assistant", status: "pending" },
        { id: "telephony", label: "Enable Voice Channel", status: "pending" },
        { id: "insights", label: "Configure Insights", status: "pending" },
        { id: "workflow", label: "Link to Workflow", status: "pending" },
      ]);
    }
    return () => controller.abort();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load LLM models
  useEffect(() => {
    async function fetchModels() {
      if (!open) return;
      setLoadingModels(true);
      try {
        const res = await fetch("/api/ai/models");
        const data = await res.json();
        if (data.ok && data.models) {
          setLlmModels(assistantCatalogModels(data.models));
        }
      } catch (err) {
        console.error("Failed to load models:", err);
      } finally {
        setLoadingModels(false);
      }
    }
    fetchModels();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoadingCallFlows(true);
    setFlowListFailed(false);
    async function loadFlows() {
      const flows = [];
      for (let page = 1; ; page++) {
        const res = await fetch(`/api/voice/flows?kind=call&pageSize=100&page=${page}`, { cache: "no-store", signal });
        const data = await res.json();
        if (!res.ok || !data.ok || !Array.isArray(data.items)) throw new Error();
        flows.push(...data.items);
        if (!data.items.length || flows.length >= (data.total ?? flows.length)) break;
      }
      if (signal.aborted) return;
      setCallFlows(flows);
      setSelectedCallFlowId(current => flows.some(flow => flow.id === current) ? current : flows[0]?.id || "");
    }
    loadFlows().catch(() => {
      if (!signal.aborted) setFlowListFailed(true);
    }).finally(() => {
      if (!signal.aborted) setLoadingCallFlows(false);
    });
    return () => controller.abort();
  }, [open, retry]);

  useEffect(() => {
    if (!open || !selectedCallFlowId || loadingCallFlows || flowListFailed) return;
    const controller = new AbortController();
    const { signal } = controller;
    setRoute(null);
    loadTransferUri(selectedCallFlowId, signal).then(uri => {
      if (!signal.aborted) setRoute({ flowId: selectedCallFlowId, uri });
    }).catch(() => {
      if (!signal.aborted) setRoute({ flowId: selectedCallFlowId, uri: null });
    });
    return () => controller.abort();
  }, [open, selectedCallFlowId, loadingCallFlows, flowListFailed]);

  const {models: speechModels} = useTranscriptionCatalog("ai_assistant");
  const sttLanguageOptions = useMemo(() => {
    const provider = speechModels?.find(p => p.id === sttModel);
    if (!provider?.languages?.length) return [];
    
    return provider.languages.map(lang => getLanguageDisplayInfo(lang));
  }, [sttModel, speechModels]);



  // Helper to update a creation step status
  const updateStepStatus = (stepId, status, error = null) => {
    setCreationSteps((prev) =>
      prev.map((step) =>
        step.id === stepId ? { ...step, status, error } : step
      )
    );
  };

  // Generate instructions from workflow stages
  const generateInstructions = () => {
    if (customInstructions.trim()) {
      return customInstructions;
    }
    
    let instructions = `# ${workflow?.name || 'AI Assistant'}\n\n`;
    instructions += workflow?.description || "You are a helpful AI assistant.";
    instructions += "\n\n";
    
    if (stages && stages.length > 0) {
      instructions += "## Conversation Flow:\n\n";
      
      stages.forEach((stage, stageIdx) => {
        instructions += `### Stage ${stageIdx + 1}: ${stage.name}\n`;
        if (stage.description) {
          instructions += `${stage.description}\n`;
        }
        instructions += "\n";
        
        if (stage.items && stage.items.length > 0) {
          stage.items.forEach((item) => {
            const itemType = item.item_type || item.type;
            const label = item.label || item.name;
            const description = item.description || "";
            
            if (itemType === "question") {
              instructions += `- **Ask**: ${label}`;
              if (description) instructions += ` (${description})`;
              instructions += "\n";
            } else if (itemType === "action") {
              instructions += `- **Action**: ${label}`;
              if (description) instructions += ` - ${description}`;
              instructions += "\n";
            } else if (itemType === "topic") {
              instructions += `- **Cover topic**: ${label}`;
              if (description) instructions += ` - ${description}`;
              instructions += "\n";
            } else if (itemType === "slot") {
              instructions += `- **Collect**: ${label}`;
              if (item.slot_type) instructions += ` (${item.slot_type})`;
              if (description) instructions += ` - ${description}`;
              instructions += "\n";
            } else {
              instructions += `- ${label}`;
              if (description) instructions += `: ${description}`;
              instructions += "\n";
            }
          });
        }
        instructions += "\n";
      });
    }
    
    instructions += "\n## Guidelines:\n";
    instructions += "- Be professional, friendly, and helpful\n";
    instructions += "- Follow the conversation flow above\n";
    instructions += "- **IMPORTANT: Ask for ONE piece of information at a time.** Never ask for multiple data points in a single question.\n";
    instructions += "  - ✅ Good: \"Could you provide me your first and last name?\"\n";
    instructions += "  - ✅ Good: \"What is your date of birth?\"\n";
    instructions += "  - ❌ Bad: \"Could you provide your name, date of birth, email, and phone number?\"\n";
    instructions += "- Wait for the caller to respond before asking for the next piece of information\n";
    instructions += "- Confirm important information before proceeding\n";
    instructions += "- If the caller wants to speak to a human, offer to transfer them\n";
    
    instructions += "\n## Call Context\n\n";
    instructions += "The call is taking place via the {{telnyx_conversation_channel}} channel on {{telnyx_current_time}}. ";
    instructions += "The agent is at {{telnyx_agent_target}}, and the client is at {{telnyx_end_user_target}}.\n";

    instructions += "\n## Available Tools:\n\n";
    instructions += "### Transfer Tool\n";
    instructions += "Use the **transfer** tool when:\n";
    instructions += "- The caller explicitly requests to speak with a human agent\n";
    instructions += "- The caller's issue is too complex for you to handle\n";
    instructions += "- You have collected all required information and need to transfer to the contact center\n";
    instructions += "- The caller is frustrated and insists on speaking with a person\n\n";
    
    instructions += "### Hangup Tool\n";
    instructions += "Use the **hangup** tool when:\n";
    instructions += "- The conversation has naturally concluded and the caller is satisfied\n";
    instructions += "- The caller says goodbye or indicates they want to end the call\n";
    instructions += "- The caller explicitly asks to hang up\n";
    instructions += "- There is no further assistance needed\n\n";
    
    instructions += "**Important:** Always confirm with the caller before using either tool. ";
    instructions += "For transfers, let them know they will be connected to a human agent. ";
    instructions += "For hangups, thank them for calling and confirm they don't need anything else.\n";
    
    return instructions;
  };

  // Create the AI agent
  async function handleCreate() {
    if (!selectedModel || loadingDefaultModel || !ttsVoice || (isElevenLabs && !voiceReady)) return; // never send an empty model to Telnyx
    if (transferBlocked) return;
    setCreating(true);
    let assistantId = null;

    try {
      // Step 1: Create AI Assistant
      updateStepStatus("assistant", "running");
      const instructions = generateInstructions();
      
      const transferSipUri = selectedCallFlowId ? await loadTransferUri(selectedCallFlowId) : null;
      if (transferSipUri !== (currentRoute?.uri || null)) {
        setRoute({ flowId: selectedCallFlowId, uri: transferSipUri });
        throw new Error("The transfer address changed. Review it before creating the agent.");
      }
      const attachments = await workflowAgentTools(transferSipUri);

      // Detect ElevenLabs from voice string (more reliable than state)
      const voiceIsElevenLabs = ttsVoice && String(ttsVoice).toLowerCase().startsWith("elevenlabs");
      
      // Build voice settings
      const voiceSettings = {
        voice: ttsVoice,
        voice_speed: 1.0,
      };
      
      // Add ElevenLabs-specific settings (required for ElevenLabs voices)
      if (voiceIsElevenLabs || isElevenLabs) {
        // api_key_ref is REQUIRED for ElevenLabs - use state value or fallback
        voiceSettings.api_key_ref = elevenLabsApiKeyRef;
        // ElevenLabs-specific parameters - all must have values (not null)
        voiceSettings.temperature = 0.5;
        voiceSettings.similarity_boost = 0.5;
        voiceSettings.style = 0;
        voiceSettings.use_speaker_boost = true;
      }

      // Build transcription config
      const transcriptionConfig = {
        model: sttModel,
        language: sttLanguage,
      };


      const noiseSuppressionConfig = noiseSuppressionEnabled
        ? getNoiseSuppressionConfigDefaults(noiseSuppressionEngine)
        : undefined;

      // Generate a professional greeting based on workflow name
      const workflowTitle = workflow?.name || "AI Assistant";
      const greeting = `Hello! I'm your AI assistant for ${workflowTitle}. How may I help you today?`;

      const payload = {
        name: agentName.trim() || "Test Agent",
        model: selectedModel,
        instructions: instructions,
        greeting: greeting,
        voice_settings: voiceSettings,
        transcription: transcriptionConfig,
        enabled_features: ["telephony"],
        telephony_settings: {
          supports_unauthenticated_web_calls: true,
          recording_settings: { channels: "dual", format: "mp3" },
          noise_suppression: noiseSuppressionEnabled ? noiseSuppressionEngine : "disabled",
          ...(noiseSuppressionConfig && {
            noise_suppression_config: noiseSuppressionConfig,
          }),
        },
        silence_timeout_ms: 500,
        max_silence_count: 2,
        tool_ids: attachments.map(tool => tool.id),
      };

      const res = await fetch("/api/ai/assistants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Failed to create AI agent");
      }

      assistantId = data.assistant?.id;
      setCreatedAgent(data.assistant);
      if (!assistantId || data.verification?.status === "unavailable") throw new Error("Unable to verify the created assistant.");
      verifyWorkflowTools(data.assistant, attachments);
      updateStepStatus("assistant", "success");
      
      // Step 2: Enable telephony
      updateStepStatus("telephony", "running");
      if (assistantId) {
        try {
          const updateRes = await fetch(`/api/ai/assistants/${assistantId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              enabled_features: ["telephony"],
              telephony_settings: {
                supports_unauthenticated_web_calls: true,
                recording_settings: { channels: "dual", format: "mp3" },
              },
            }),
          });
          const updateData = await updateRes.json().catch(() => ({}));
          if (!updateRes.ok) {
            throw new Error(updateData?.error || `Failed to enable voice: ${updateRes.status}`);
          }
          if (updateData.verification?.status === "unavailable") throw new Error("Unable to verify the shared workflow tools.");
          verifyWorkflowTools(updateData.assistant, attachments);
          updateStepStatus("telephony", "success");
        } catch (err) {
          console.error("Failed to enable voice channel:", err);
          updateStepStatus("telephony", "error", err.message);
          return;
        }
      } else {
        updateStepStatus("telephony", "skipped");
      }
      
      // Step 3: Sync Insights
      updateStepStatus("insights", "running");
      if (workflowId) {
        try {
          const link = await fetch(`/api/admin/workflows/${workflowId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ai_assistant_id: assistantId }),
          });
          
          if (!link.ok) {
            updateStepStatus("workflow", "error", "Failed to link the assistant to this workflow.");
            updateStepStatus("insights", "skipped");
            return;
          }
          const insightRes = await fetch(`/api/admin/workflows/${workflowId}/sync-insights`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          });
          const insightData = await insightRes.json().catch(() => ({}));
          
          if (!insightRes.ok) {
            if (insightRes.status === 400 && insightData.error?.includes("no slot")) {
              updateStepStatus("insights", "skipped");
            } else {
              throw new Error(insightData.error || "Failed to sync insights");
            }
          } else {
            updateStepStatus("insights", "success");
          }
        } catch (err) {
          console.error("Failed to sync insights:", err);
          updateStepStatus("insights", "error", err.message);
        }
      } else {
        updateStepStatus("insights", "skipped");
      }
      
      // Step 4: Link to Workflow
      updateStepStatus("workflow", "running");
      if (workflowId && assistantId) {
        try {
          updateStepStatus("workflow", "success");
        } catch (err) {
          console.error("Failed to save assistant ID to workflow:", err);
          updateStepStatus("workflow", "error", err.message);
        }
      } else {
        updateStepStatus("workflow", "skipped");
      }
      
      if (onAgentCreated) {
        onAgentCreated(assistantId);
      }
    } catch (err) {
      setCreationSteps((prev) =>
        prev.map((step) =>
          step.status === "running" ? { ...step, status: "error", error: err.message } : step
        )
      );
    } finally {
      setCreating(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="end"
        className="w-full sm:max-w-xl overflow-hidden flex flex-col p-0"
      >
        <SheetHeader className="px-6 py-4 border-b">
          <SheetTitle className="text-xl font-bold text-telnyx-green flex items-center gap-2">
            <IconRobot className="size-5" />{tUi("Create AI Agent")}</SheetTitle>
          <SheetDescription>{tUi("Create a Telnyx AI Agent from this workflow for testing")}</SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto">
          <Card className="mx-5 my-4">
            <CardContent className="p-6 space-y-6">
              {creating || createdAgent ? (
                // Progress/Success state
                <div className="py-4 space-y-6">
                  <div className="space-y-3">
                    {creationSteps.map((step) => (
                      <div
                        key={step.id}
                        className="flex items-start gap-3 p-3 rounded-lg border bg-card"
                      >
                        <div className="mt-0.5">
                          {step.status === "pending" && (
                            <IconCircleDashed className="size-5 text-muted-foreground" />
                          )}
                          {step.status === "running" && (
                            <IconLoader2 className="size-5 text-blue-500 animate-spin" />
                          )}
                          {step.status === "success" && (
                            <IconCheck className="size-5 text-green-500" />
                          )}
                          {step.status === "error" && (
                            <IconCircleX className="size-5 text-red-500" />
                          )}
                          {step.status === "skipped" && (
                            <IconCircleDashed className="size-5 text-muted-foreground/50" />
                          )}
                        </div>
                        
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className={`text-sm font-medium ${
                              step.status === "skipped" ? "text-muted-foreground" : ""
                            }`}>
                              {step.label}
                            </span>
                            {step.status === "skipped" && (
                              <Badge variant="secondary" className="text-xs">{tUi("Skipped")}</Badge>
                            )}
                          </div>
                          {step.error && (
                            <p className="text-xs text-red-500 mt-1">{step.error}</p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                  
                  {createdAgent && !creating && (
                    <div className="space-y-4">
                      <Separator />
                      {!creationFailure && <div className="text-center space-y-2">
                        <div className="mx-auto w-12 h-12 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center">
                          <IconCheck className="size-6 text-green-600 dark:text-green-400" />
                        </div>
                        <div>
                          <h3 className="text-lg font-semibold">{tUi("Agent Created!")}</h3>
                          <p className="text-sm text-muted-foreground">{tUi("Your AI agent is ready for testing")}</p>
                        </div>
                      </div>}
                      <div className="bg-muted rounded-lg p-4">
                        <div className="text-xs text-muted-foreground">{tUi("Agent ID")}</div>
                        <code className="text-sm font-mono break-all">{createdAgent.id}</code>
                      </div>
                      <Button
                        className="w-full"
                        onClick={() => onOpenChange(false)}
                      >{tUi("Close")}</Button>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {creationFailure && <p role="alert" className="text-sm text-destructive">{creationFailure.error}</p>}
                  {/* Agent Name */}
                  <div className="space-y-2">
                    <Label>{tUi("Agent Name")}</Label>
                    <Input
                      value={agentName}
                      onChange={(e) => setAgentName(e.target.value)}
                      placeholder={tUi("Enter agent name")}
                    />
                  </div>

                  <Separator />

                  {/* AI Model Section */}
                  <div className="space-y-4">
                    <div className="flex items-center gap-2">
                      <IconBrain className="size-4 text-purple-500" />
                      <h3 className="font-semibold">{tUi("AI Model")}</h3>
                    </div>
                    
                    <div className="space-y-2">
                      <Label htmlFor="create-agent-model">{tUi("Model")}</Label>
                      {loadingModels || loadingDefaultModel ? (
                        <Skeleton className="h-10 w-full" />
                      ) : (
                        <AIModels
                          id="create-agent-model"
                          value={selectedModel}
                          onValueChange={setSelectedModel}
                          models={llmModels}
                          placeholder="Select model"
                        />
                      )}
                      {!loadingModels && !loadingDefaultModel && !selectedModel && (
                        <p role="alert" className="text-xs text-amber-600 dark:text-amber-400">{tUi("No model configured")}</p>
                      )}
                    </div>
                  </div>

                  <Separator />

                  {/* TTS Settings Section */}
                  <div className="space-y-4">
                    <div className="flex items-center gap-2">
                      <IconVolume className="size-4 text-blue-500" />
                      <h3 className="font-semibold">{tUi("Text-to-Speech (TTS)")}</h3>
                    </div>
                    
                    <TtsCatalogFields idPrefix="create-agent-tts" catalog={ttsCatalog} value={ttsVoice} voiceApiKeyRef={selectedRef} onVoiceApiKeyRefChange={setSelectedRef} onValidityChange={setVoiceReady}
                      className="grid gap-3 sm:grid-cols-2" onChange={voice => setTtsVoice(voice.id)} />
                  </div>

                  <Separator />

                  {/* STT Settings Section */}
                  <div className="space-y-4">
                    <div className="flex items-center gap-2">
                      <IconMicrophone className="size-4 text-green-500" />
                      <h3 className="font-semibold">{tUi("Speech-to-Text (STT)")}</h3>
                    </div>
                    
                    <div className="space-y-3">
                      <div className="grid gap-3 grid-cols-1">
                        <div className="space-y-2">
                          <Label htmlFor="create-agent-model">{tUi("Model")}</Label>
                          <TranscriptionModelSelect id="create-agent-stt-model" value={sttModel} onChange={(v) => {
                              setSttModel(v);
                              setSttLanguage(getDefaultTranscriptionLanguage(v, ""));
                            }} />
                        </div>
                      </div>
                      
                      {/* Row 2: Language (with searchable popover like TTS) */}
                      {sttLanguageOptions.length > 0 && (
                        <div className="space-y-2">
                          <Label>{tUi("Language")}</Label>
                          <SpeechLanguageSelect label={tUi("Language")} value={sttLanguage} options={sttLanguageOptions}
                            onChange={setSttLanguage} />
                          <p className="text-xs text-muted-foreground">
                            {tUi("Languages available for this model: {value0}", {value0: sttLanguageOptions.length})}</p>
                        </div>
                      )}
                    </div>
                  </div>

                  <Separator />

                  {/* Noise Suppression Section */}
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <IconHeadphones className="size-4 text-orange-500" />
                        <h3 className="font-semibold">{tUi("Noise Suppression")}</h3>
                      </div>
                      <Switch
                        checked={noiseSuppressionEnabled}
                        onCheckedChange={setNoiseSuppressionEnabled}
                      />
                    </div>
                    
                    {noiseSuppressionEnabled && (
                      <div className="space-y-2">
                        <Label>{tUi("Engine")}</Label>
                        <Select value={noiseSuppressionEngine} onValueChange={setNoiseSuppressionEngine}>
                          <SelectTrigger>
                            <SelectValue placeholder={tUi("Select engine")} />
                          </SelectTrigger>
                          <SelectContent>
                            {assistantNoiseSuppressionProviders.map((engine) => (
                              <SelectItem key={engine.value} value={engine.value}>
                                {tUi(engine.label)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>

                  <Separator />

                  {/* Transfer Call Flow Section */}
                  <div className="space-y-4">
                    <div className="flex items-center gap-2">
                      <IconPhoneCall className="size-4 text-telnyx-green" />
                      <h3 className="font-semibold">{tUi("Transfer Destination")}</h3>
                    </div>
                    
                    <div className="space-y-2">
                      <Label>{tUi("Call Flow for Agent Transfer")}</Label>
                      {loadingCallFlows ? (
                        <Skeleton className="h-10 w-full" />
                      ) : flowListFailed ? (
                        <div role="alert">{tUi("Failed to load flows")} <Button variant="link" onClick={() => setRetry(n => n + 1)}>{tUi("Try again")}</Button></div>
                      ) : callFlows.length === 0 ? (
                        <div className="text-sm text-muted-foreground p-3 border rounded-lg bg-muted/50">{tUi("No call flows available. Create a call flow first to enable agent transfers.")}</div>
                      ) : (
                        <Select disabled={creating} value={selectedCallFlowId} onValueChange={setSelectedCallFlowId}>
                          <SelectTrigger>
                            <SelectValue placeholder={tUi("Select call flow")} />
                          </SelectTrigger>
                          <SelectContent>
                            {callFlows.map((flow) => (
                              <SelectItem key={flow.id} value={flow.id}>
                                {flow.name || flow.id}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                      {!loadingCallFlows && !flowListFailed && selectedCallFlowId && (
                        !currentRoute ? <Skeleton className="h-5 w-64" /> : currentRoute.uri ? (
                          <p className="text-xs text-muted-foreground">
                            {tUi("When the AI transfers a call, it will be routed to this call flow.")}
                            <span className="block mt-1 break-all font-mono">{currentRoute.uri}</span>
                          </p>
                        ) : (
                          <div role="alert" className="text-sm text-destructive">
                            {tUi("SIP URI")} · {tUi("Unavailable")}
                            <Button variant="link" onClick={() => setRetry(n => n + 1)}>{tUi("Try again")}</Button>
                          </div>
                        )
                      )}
                    </div>
                  </div>

                  <Separator />

                  {/* Custom Instructions (Optional) */}
                  <div className="space-y-2">
                    <Label>{tUi("Custom Instructions (Optional)")}</Label>
                    <Textarea
                      value={customInstructions}
                      onChange={(e) => setCustomInstructions(e.target.value)}
                      placeholder={tUi("Leave empty to use workflow description, or enter custom instructions...")}
                      className="min-h-[100px]"
                    />
                    <p className="text-xs text-muted-foreground">{tUi("If empty, instructions will be generated from the workflow description")}</p>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        {!createdAgent && (
          <SheetFooter className="px-6 py-4 border-t flex flex-row justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={creating}
            >{tUi("Cancel")}</Button>
            <Button
              onClick={handleCreate}
              disabled={creating || transferBlocked || !agentName.trim() || !selectedModel || loadingDefaultModel || !ttsVoice || (isElevenLabs && !voiceReady)}
            >
              {creating ? (
                <>
                  <IconLoader2 className="size-4 mr-2 animate-spin" />{tUi("Creating...")}</>
              ) : (
                <>
                  <IconRobot className="size-4 mr-2" />{tUi("Create Agent")}</>
              )}
            </Button>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}
