"use client";
import { SpeechLanguageSelect } from "@/components/speech/SpeechLanguageSelect";
import { TranscriptionCatalogFields, useTranscriptionCatalog } from "@/components/speech/TranscriptionModelSelect";
import { SpeechCatalogSelect, SpeechSelectContent } from "@/components/speech/SpeechCatalogSelect";
import { SpeechVoicePreview } from "@/components/speech/SpeechVoicePreview";
import { catalogLanguageOptions, filterVoiceCatalog } from "@/lib/speech/voice-catalog.mjs";
import { useTtsCatalog } from "@/components/speech/TtsCatalogFields";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useState, useEffect } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { VariableInput } from "./VariableInput";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  IconLock,
  IconInfoCircle,
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconBrain,
  IconSettings,
  IconMicrophone,
} from "@tabler/icons-react";
import {
  formatTelnyxSttModelLabel,
  streamingProvidersFromCatalog,
} from "@/config/ai-streaming-providers";

// Validate WebSocket URL format (ws:// or wss://)
function validateWebSocketUrl(url) {
  if (!url || url.trim() === "") {
    return { valid: false, error: "Stream URL is required" };
  }
  if (url.includes("{{")) {
    return { valid: true, error: null };
  }
  const wsUrlPattern =
    /^(ws|wss):\/\/(([a-zA-Z0-9]([a-zA-Z0-9\-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}|\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(:\d+)?(\/.*)?$/i;
  if (!wsUrlPattern.test(url)) {
    return {
      valid: false,
      error:
        "Stream URL must be in format ws://domain.com/path or wss://domain.com/path",
    };
  }
  return { valid: true, error: null };
}

const TELNYX_STT_PROVIDER_OPTION = { value: "telnyx-stt", label: "Telnyx Standalone STT" };

const modelOptionsFor = providers => Object.values(providers)
  .filter((provider) => provider.type === "telnyx-stt")
  .map((provider) => {
    const modelLabel = formatTelnyxSttModelLabel(provider);
    return { value: provider.id, label: modelLabel, provider };
  });



const STREAM_TRACK_OPTIONS = [
  { value: "inbound_track", label: "Inbound Track" },
  { value: "outbound_track", label: "Outbound Track" },
  { value: "both_tracks", label: "Both Tracks" },
];

const TELNYX_STT_TRACK_OPTIONS = [
  { value: "inbound", label: "Inbound — customer audio" },
  { value: "outbound", label: "Outbound — agent audio" },
  { value: "both", label: "Both — customer + agent audio" },
];

function getTelnyxSttLanguageOptions(provider) {
  if (provider?.telnyxStt?.supported_languages?.length) {
    return provider.telnyxStt.supported_languages;
  }
  const fallbackLanguage = provider?.telnyxStt?.language;
  return fallbackLanguage
    ? [{ value: fallbackLanguage, label: fallbackLanguage }]
    : [];
}

function getDefaultTelnyxSttLanguage(provider) {
  return provider?.telnyxStt?.language || getTelnyxSttLanguageOptions(provider)[0]?.value || "en";
}

function getSupportedTelnyxSttLanguage(language, provider) {
  const options = getTelnyxSttLanguageOptions(provider);
  const supportedCodes = options.map((option) => option.value);
  const defaultLanguage = getDefaultTelnyxSttLanguage(provider);
  if (!language) return defaultLanguage;
  if (supportedCodes.includes(language)) return language;
  const baseLanguage = String(language).split("-")[0];
  if (supportedCodes.includes(baseLanguage)) return baseLanguage;
  return supportedCodes.find((code) => String(code).split("-")[0] === baseLanguage) || defaultLanguage;
}

function getTelnyxSttLanguageForConfig(config, provider) {
  if (config.telnyx_stt_language_source === "variable") {
    return config.telnyx_stt_language || "";
  }
  return getSupportedTelnyxSttLanguage(config.telnyx_stt_language, provider);
}

const CODEC_OPTIONS = [
  { value: "PCMU", label: "PCMU (G.711 μ-law)" },
  { value: "PCMA", label: "PCMA (G.711 A-law)" },
  { value: "G722", label: "G722" },
  { value: "OPUS", label: "OPUS" },
  { value: "AMR-WB", label: "AMR-WB" },
  { value: "L16", label: "L16 (Linear PCM)" },
  { value: "default", label: "Default (from call)" },
];

const BIDIRECTIONAL_MODE_OPTIONS = [
  { value: "mp3", label: "MP3" },
  { value: "rtp", label: "RTP" },
];

const SAMPLING_RATE_OPTIONS = [
  { value: 8000, label: "8000 Hz" },
  { value: 16000, label: "16000 Hz" },
  { value: 22050, label: "22050 Hz" },
  { value: 24000, label: "24000 Hz" },
  { value: 48000, label: "48000 Hz" },
];

const TARGET_LEGS_OPTIONS = [
  { value: "both", label: "Both" },
  { value: "self", label: "Self" },
  { value: "opposite", label: "Opposite" },
];

const OPENAI_TURN_DETECTION_OPTIONS = [
  { value: "server_vad", label: "Server VAD" },
  { value: "semantic_vad", label: "Semantic VAD" },
  { value: "none", label: "None" },
];

export default function StreamingStartNodeEditor({
  config = {},
  onChange,
  availableVariables = [],
  hasCallerLanguageParameterBefore = false,
}) {
  const tUi = useUiText();
  const {models: liveModels, loading: loadingModels, error: catalogError} = useTranscriptionCatalog("streaming");
  const savedProvider = config.telnyx_stt_model || config.ai_streaming_provider;
  const streamProviders = streamingProvidersFromCatalog(liveModels, savedProvider);
  const TELNYX_STT_MODEL_OPTIONS = modelOptionsFor(streamProviders);
  const DEFAULT_TELNYX_STT_MODEL = TELNYX_STT_MODEL_OPTIONS.find(option => option.value === "telnyx-stt-deepgram-nova-3")?.value || TELNYX_STT_MODEL_OPTIONS[0]?.value;
  const initialProvider =
    config.ai_streaming_provider === "telnyx-stt" ||
    streamProviders[config.ai_streaming_provider]?.type === "telnyx-stt"
      ? "telnyx-stt"
      : config.ai_streaming_provider || "custom";
  const initialTelnyxSttModel =
    config.telnyx_stt_model ||
    (streamProviders[config.ai_streaming_provider]?.type === "telnyx-stt"
      ? config.ai_streaming_provider
      : DEFAULT_TELNYX_STT_MODEL);
  const [provider, setProvider] = useState(initialProvider);
  const [chosenSttModel, setTelnyxSttModel] = useState(initialTelnyxSttModel);
  const telnyxSttModel = chosenSttModel || DEFAULT_TELNYX_STT_MODEL;
  const [streamUrlError, setStreamUrlError] = useState(null);
  const [wsBaseUrl, setWsBaseUrl] = useState(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const isCustom = provider === "custom";
  const isOpenAI = provider === "openai-realtime";
  const isGemini = provider === "google-gemini";
  const providerConfig =
    provider === "telnyx-stt"
      ? streamProviders[telnyxSttModel]
      : streamProviders[provider];
  const isTelnyxStt = provider === "telnyx-stt";
  const telnyxSttLanguageOptions = getTelnyxSttLanguageOptions(providerConfig);
  const telnyxSttLanguage = getSupportedTelnyxSttLanguage(config.telnyx_stt_language, providerConfig);
  const useCallerLanguage = hasCallerLanguageParameterBefore && config.telnyx_stt_use_caller_language === true;
  const isAI = isOpenAI || isGemini; // AI providers with session config
  const isLocked = !isCustom;
  // These are WebSocket handlers implemented by the bridge. Speech engines
  // and their selectable models come from their service catalogs below.
  const transportOptions = [
    {value: "custom", label: "Custom"},
    ...Object.values(streamProviders).filter(p => p.openai || p.gemini).map(p => ({value: p.id, label: p.label})),
    TELNYX_STT_PROVIDER_OPTION,
  ];
  const realtimeCatalog = useTtsCatalog(isGemini ? "gemini-live" : "openai-realtime", isAI);
  const [voiceLanguages, setVoiceLanguages] = useState({});
  const voiceLanguage = voiceLanguages[provider] || "";
  const realtimeVoices = filterVoiceCatalog(realtimeCatalog.providers, voiceLanguage)
    .flatMap(p => p.models.flatMap(m => m.voices));

  // Fetch WS base URL from streaming capabilities endpoint
  useEffect(() => {
    fetch("/api/voice/streaming/capabilities")
      .then((r) => r.json())
      .then((data) => {
        if (data.wsUrl) {
          setWsBaseUrl(data.wsUrl.replace(/\/$/, ""));
        } else if (data.wsPort) {
          const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
          setWsBaseUrl(`${protocol}//${window.location.hostname}:${data.wsPort}`);
        }
      })
      .catch(() => {
        // Fallback: build from NEXT_PUBLIC_STREAMING_PORT or port+1
        if (typeof window !== "undefined") {
          const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
          const mainPort = parseInt(
            window.location.port || (window.location.protocol === "https:" ? "443" : "80"),
            10
          );
          const wsPort = process.env.NEXT_PUBLIC_STREAMING_PORT || String(mainPort + 1);
          setWsBaseUrl(`${protocol}//${window.location.hostname}:${wsPort}`);
        }
      });
  }, []);

  const getWebSocketUrl = (providerPath) => {
    if (wsBaseUrl) return `${wsBaseUrl}/streaming/${providerPath}`;
    if (typeof window === "undefined") {
      const port = process.env.NEXT_PUBLIC_STREAMING_PORT || "3001";
      return `wss://yourdomain.com:${port}/streaming/${providerPath}`;
    }
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const mainPort = parseInt(
      window.location.port || (window.location.protocol === "https:" ? "443" : "80"),
      10
    );
    const wsPort = process.env.NEXT_PUBLIC_STREAMING_PORT || String(mainPort + 1);
    return `${protocol}//${window.location.hostname}:${wsPort}/streaming/${providerPath}`;
  };

  // Update configuration when provider changes
  useEffect(() => {
    if (isCustom) {
      if (config.stream_url) {
        const validation = validateWebSocketUrl(config.stream_url);
        setStreamUrlError(validation.valid ? null : validation.error);
      }
      return;
    }

    const selectedProviderConfig =
      provider === "telnyx-stt"
        ? streamProviders[telnyxSttModel]
        : streamProviders[provider];
    if (!selectedProviderConfig) return;

    if (isTelnyxStt) {
      const streamUrl = getWebSocketUrl("telnyx-stt");
      const validation = validateWebSocketUrl(streamUrl);
      const newConfig = {
        ...config,
        ai_streaming_provider: "telnyx-stt",
        telnyx_stt_model: telnyxSttModel,
        telnyx_stt_interim_results: config.telnyx_stt_interim_results !== false,
        telnyx_stt_language: getTelnyxSttLanguageForConfig(config, selectedProviderConfig),
        telnyx_stt_language_source: config.telnyx_stt_language_source || "static",
        telnyx_stt_use_caller_language: hasCallerLanguageParameterBefore && config.telnyx_stt_use_caller_language === true,
        stream_url: streamUrl,
        ...selectedProviderConfig.telnyx,
      };
      setStreamUrlError(validation.valid ? null : validation.error);
      onChange?.(newConfig);
    } else {
      const wsProvider = isGemini ? "google" : "openai";
      const streamUrl = getWebSocketUrl(wsProvider);
      const validation = validateWebSocketUrl(streamUrl);
      setStreamUrlError(validation.valid ? null : validation.error);
      const newConfig = {
        ...config,
        ai_streaming_provider: provider,
        stream_url: streamUrl,
        ...selectedProviderConfig.telnyx,
      };
      onChange?.(newConfig);
    }
  }, [provider, telnyxSttModel, wsBaseUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  // Validate stream URL
  useEffect(() => {
    if (config.stream_url && isCustom) {
      const validation = validateWebSocketUrl(config.stream_url);
      setStreamUrlError(validation.valid ? null : validation.error);
    } else {
      setStreamUrlError(null);
    }
  }, [config.stream_url, isCustom]);

  // Sync provider from config
  useEffect(() => {
    if (!config.ai_streaming_provider) return;
    const nextProvider =
      config.ai_streaming_provider === "telnyx-stt" ||
      streamProviders[config.ai_streaming_provider]?.type === "telnyx-stt"
        ? "telnyx-stt"
        : config.ai_streaming_provider;
    if (nextProvider !== provider) setProvider(nextProvider);
    const nextModel =
      config.telnyx_stt_model ||
      (streamProviders[config.ai_streaming_provider]?.type === "telnyx-stt"
        ? config.ai_streaming_provider
        : telnyxSttModel);
    if (nextProvider === "telnyx-stt" && nextModel !== telnyxSttModel) {
      setTelnyxSttModel(nextModel);
    }
  }, [config.ai_streaming_provider, config.telnyx_stt_model]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleProviderChange = (newProvider) => {
    setProvider(newProvider);
    if (newProvider === "custom") {
      onChange?.({ ...config, ai_streaming_provider: "custom" });
    } else if (newProvider === "telnyx-stt") {
      const selectedProviderConfig = streamProviders[telnyxSttModel];
      onChange?.({
        ...config,
        ai_streaming_provider: "telnyx-stt",
        telnyx_stt_model: telnyxSttModel,
        telnyx_stt_interim_results: config.telnyx_stt_interim_results !== false,
        telnyx_stt_language: getTelnyxSttLanguageForConfig(config, selectedProviderConfig),
        telnyx_stt_language_source: config.telnyx_stt_language_source || "static",
        telnyx_stt_use_caller_language: hasCallerLanguageParameterBefore && config.telnyx_stt_use_caller_language === true,
        stream_url: getWebSocketUrl("telnyx-stt"),
        ...(selectedProviderConfig?.telnyx || {}),
      });
    }
  };


  const handleTelnyxSttModelChange = (newModel) => {
    const selectedProviderConfig = streamProviders[newModel];
    setTelnyxSttModel(newModel);
    onChange?.({
      ...config,
      ai_streaming_provider: "telnyx-stt",
      telnyx_stt_model: newModel,
      telnyx_stt_interim_results: config.telnyx_stt_interim_results !== false,
      telnyx_stt_language: getTelnyxSttLanguageForConfig(config, selectedProviderConfig),
      stream_url: getWebSocketUrl("telnyx-stt"),
      ...(selectedProviderConfig?.telnyx || {}),
    });
  };

  const handleFieldChange = (field, value) => {
    const newConfig = { ...config, [field]: value };
    if (field === "stream_url" && isCustom) {
      const validation = validateWebSocketUrl(value);
      setStreamUrlError(validation.valid ? null : validation.error);
    }
    onChange?.(newConfig);
  };

  function renderVoice(field, description) {
    const current = config[field] || providerConfig?.voice;
    const choices = new Map(realtimeVoices.map(v => [v.id.split(".").at(-1), v]));
    const selected = choices.get(current);
    const options = Array.from(choices, ([value, v]) => ({value, label:v.name || value}));
    if (current && !selected && !voiceLanguage) options.push({value:current, label:current});
    return <div className="space-y-2">
      {realtimeCatalog.loading ? <Skeleton className="h-9 w-full" /> :
        <SpeechLanguageSelect label={tUi("Language Filter")} value={voiceLanguage}
          options={catalogLanguageOptions(realtimeCatalog.providers, tUi.locale)} modes={[{value:"", label:tUi("All languages")}]}
          onChange={language => {
            setVoiceLanguages(prev => ({...prev, [provider]:language}));
            const voices = filterVoiceCatalog(realtimeCatalog.providers, language).flatMap(p => p.models.flatMap(m => m.voices));
            if (voices.length && !voices.some(v => v.id.split(".").at(-1) === current)) handleFieldChange(field, voices[0].id.split(".").at(-1));
          }} />}
      <div className="flex min-w-0 items-end gap-2"><div className="min-w-0 flex-1">
        <SpeechCatalogSelect id={field} label={tUi("Voice")} options={options} loading={realtimeCatalog.loading}
          disabled={realtimeCatalog.error} value={current} onChange={value => handleFieldChange(field, value)} />
      </div><SpeechVoicePreview key={[field,current,voiceLanguage,config.ai_language_code,config.ai_gemini_model].join(":")} voice={selected?.id}
        language={voiceLanguage || (isGemini && config.ai_language_code) || selected?.language || "en"}
        realtimeProvider={realtimeCatalog.usage} realtimeModel={isGemini ? config.ai_gemini_model || providerConfig?.model : undefined} /></div>
      {realtimeCatalog.error ? <p role="alert" className="text-sm text-destructive">{tUi("Could not load voices.")}</p>
        : <p className="mt-1 text-xs text-muted-foreground">{tUi(description)}</p>}
    </div>;
  }

  // The direct Gemini bridge accepts the Google model ID, independently of the Telnyx STT catalog.
  function renderDirectModel(field, label, defaultModel, description) {
    return <div className="space-y-1.5">
      <Label htmlFor={field}>{tUi(label)}</Label>
      <Input id={field} value={config[field] ?? ""} placeholder={defaultModel}
        onChange={event => handleFieldChange(field, event.target.value)} />
      <p className="text-xs text-muted-foreground">{tUi(description)}</p>
    </div>;
  }

  // Helper for select fields
  const renderSelect = (field, label, options, defaultValue, opts = {}) => (
    <div>
      <Label className="flex items-center gap-2">
        {label}
        {opts.locked && <IconLock className="w-3 h-3 text-muted-foreground" />}
      </Label>
      <Select
        value={String(config[field] ?? defaultValue)}
        onValueChange={(value) => handleFieldChange(field, value)}
        disabled={opts.disabled}
      >
        <SelectTrigger className="w-full mt-1">
          <SelectValue placeholder={tUi("Select {value0}", { value0: label.toLowerCase() })} />
        </SelectTrigger>
        <SelectContent>
          {options.map((opt) => (
            <SelectItem key={opt.value} value={String(opt.value)}>
              {opt.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {opts.description && (
        <p className="text-xs text-muted-foreground mt-1">{opts.description}</p>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Provider Selection */}
      <div>
        <Label>{tUi("Provider ")}<span className="text-red-500">*</span>
        </Label>
        <Select value={provider} onValueChange={handleProviderChange}>
          <SelectTrigger className="w-full mt-1">
            <SelectValue placeholder={tUi("Select provider")} />
          </SelectTrigger>
          <SpeechSelectContent>
            {transportOptions.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {tUi(opt.label)}
              </SelectItem>
            ))}
          </SpeechSelectContent>
        </Select>
        <p className="text-xs text-muted-foreground mt-1">{tUi("Select a provider or choose Custom for manual configuration")}</p>
      </div>

      {/* Auto-configuration notice for AI providers */}
      {isLocked && !isTelnyxStt && (
        <div className="flex items-start gap-2 p-3 bg-blue-50 dark:bg-blue-950 rounded-md border border-blue-200 dark:border-blue-800">
          <IconInfoCircle className="w-4 h-4 text-blue-600 dark:text-blue-400 mt-0.5 flex-shrink-0" />
          <div className="text-xs text-blue-700 dark:text-blue-300">
            <strong>{tUi("Auto-configured for")}{" "}
              {tUi(transportOptions.find((p) => p.value === provider)?.label)}
            </strong>
            <p className="mt-1">{tUi("Stream settings are automatically configured. AI session parameters can be customized below.")}</p>
          </div>
        </div>
      )}

      {/* ====== AI Session Configuration (Google / OpenAI) ====== */}
      {isAI && (
        <div className="space-y-4">
          <div className="flex items-center gap-2 pt-2 border-t">
            <IconBrain className="w-4 h-4 text-purple-500" />
            <span className="text-sm font-medium">{tUi("AI Session Configuration")}</span>
          </div>

          {/* Common: Instructions */}
          <div>
            <Label>{tUi("AI Instructions")}</Label>
            <Textarea
              value={config.ai_instructions || ""}
              onChange={(e) => handleFieldChange("ai_instructions", e.target.value)}
              placeholder={tUi("System instructions for the AI assistant...")}
              rows={4}
              className="mt-1"
            />
            <p className="text-xs text-muted-foreground mt-1">{tUi("System instructions for the AI assistant. Leave empty for default.")}</p>
          </div>

          {/* Common: Greeting Prompt */}
          <div>
            <Label>{tUi("Greeting Prompt")}</Label>
            <Textarea
              value={config.ai_greeting_prompt || ""}
              onChange={(e) => handleFieldChange("ai_greeting_prompt", e.target.value)}
              placeholder={tUi("Please greet the caller and ask how you can help...")}
              rows={2}
              className="mt-1"
            />
            <p className="text-xs text-muted-foreground mt-1">{tUi("What the AI should say when greeting the caller")}</p>
          </div>

          {/* Common: Temperature */}
          <div>
            <Label>{tUi("Temperature")}</Label>
            <Input
              type="number"
              value={config.ai_temperature ?? 0.8}
              onChange={(e) =>
                handleFieldChange("ai_temperature", parseFloat(e.target.value) || 0)
              }
              min={0}
              max={2}
              step={0.1}
              className="mt-1"
            />
            <p className="text-xs text-muted-foreground mt-1">{tUi("Controls randomness (0.0–2.0)")}</p>
          </div>

          {/* === OpenAI-specific === */}
          {isOpenAI && (
            <div className="space-y-4">
              {renderVoice("ai_voice_openai", "OpenAI voice for audio output")}
              <SpeechCatalogSelect id="ai_transcription_model" label={tUi("Transcription Model")}
                value={config.ai_transcription_model || providerConfig?.openai.input_audio_transcription.model}
                loading={realtimeCatalog.loading} disabled={realtimeCatalog.error}
                options={[...new Set([...realtimeCatalog.transcriptionModels, config.ai_transcription_model].filter(Boolean))].map(id => ({value:id, label:id}))}
                onChange={value => handleFieldChange("ai_transcription_model", value)} />

              {renderSelect(
                "ai_turn_detection_type",
                "Turn Detection",
                OPENAI_TURN_DETECTION_OPTIONS,
                "server_vad",
                { description: "Voice activity detection mode" }
              )}

              <div>
                <Label>{tUi("Language Code")}</Label>
                <Input
                  type="text"
                  value={config.ai_language_code || ""}
                  onChange={(e) => handleFieldChange("ai_language_code", e.target.value)}
                  placeholder={tUi("e.g. en-US, pl-PL")}
                  className="mt-1"
                />
                <p className="text-xs text-muted-foreground mt-1">{tUi("BCP-47 language code — forces response language and transcription (leave empty for auto-detect)")}</p>
              </div>

              {/* Advanced OpenAI Settings */}
              <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
                <CollapsibleTrigger className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors cursor-pointer">
                  {advancedOpen ? (
                    <IconChevronDown className="w-4 h-4" />
                  ) : (
                    <IconChevronRight className="w-4 h-4" />
                  )}
                  <IconSettings className="w-4 h-4" />{tUi("Advanced Settings")}</CollapsibleTrigger>
                <CollapsibleContent className="space-y-4 mt-3">
                  <div>
                    <Label>{tUi("VAD Threshold")}</Label>
                    <Input
                      type="number"
                      value={config.ai_vad_threshold ?? 0.5}
                      onChange={(e) =>
                        handleFieldChange("ai_vad_threshold", parseFloat(e.target.value) || 0)
                      }
                      min={0}
                      max={1}
                      step={0.05}
                      className="mt-1"
                    />
                    <p className="text-xs text-muted-foreground mt-1">{tUi("Voice activity detection threshold (0.0–1.0)")}</p>
                  </div>

                  <div>
                    <Label>{tUi("Silence Duration (ms)")}</Label>
                    <Input
                      type="number"
                      value={config.ai_vad_silence_ms ?? 500}
                      onChange={(e) =>
                        handleFieldChange("ai_vad_silence_ms", parseInt(e.target.value) || 0)
                      }
                      min={0}
                      step={50}
                      className="mt-1"
                    />
                    <p className="text-xs text-muted-foreground mt-1">{tUi("Silence duration before end of speech")}</p>
                  </div>

                  <div>
                    <Label>{tUi("Prefix Padding (ms)")}</Label>
                    <Input
                      type="number"
                      value={config.ai_vad_prefix_padding_ms ?? 300}
                      onChange={(e) =>
                        handleFieldChange(
                          "ai_vad_prefix_padding_ms",
                          parseInt(e.target.value) || 0
                        )
                      }
                      min={0}
                      step={50}
                      className="mt-1"
                    />
                    <p className="text-xs text-muted-foreground mt-1">{tUi("Audio padding before speech start")}</p>
                  </div>

                  <div>
                    <Label>{tUi("Max Output Tokens")}</Label>
                    <Input
                      type="text"
                      value={config.ai_max_output_tokens ?? "inf"}
                      onChange={(e) =>
                        handleFieldChange("ai_max_output_tokens", e.target.value)
                      }
                      placeholder={tUi("inf")}
                      className="mt-1"
                    />
                    <p className="text-xs text-muted-foreground mt-1">{tUi("Maximum output tokens (or \"inf\" for unlimited)")}</p>
                  </div>
                </CollapsibleContent>
              </Collapsible>
            </div>
          )}

          {/* === Gemini-specific === */}
          {isGemini && (
            <div className="space-y-4">
              {renderDirectModel("ai_gemini_model", "Model", providerConfig?.model, "Gemini model to use")}
              {renderVoice("ai_voice_gemini", "Gemini voice for audio output")}

              <div>
                <Label>{tUi("Language Code")}</Label>
                <Input
                  type="text"
                  value={config.ai_language_code || ""}
                  onChange={(e) => handleFieldChange("ai_language_code", e.target.value)}
                  placeholder={tUi("e.g. en-US, pl-PL")}
                  className="mt-1"
                />
                <p className="text-xs text-muted-foreground mt-1">{tUi("BCP-47 language code (leave empty for auto-detect)")}</p>
              </div>
            </div>
          )}
        </div>
      )}


      {isTelnyxStt && (
        <div className="space-y-4 pt-2 border-t">
          <div className="flex items-center gap-2">
            <IconMicrophone className="w-4 h-4 text-teal-500" />
            <span className="text-sm font-medium">{tUi("Telnyx STT Configuration")}</span>
          </div>
          <div>
            <TranscriptionCatalogFields
                id="stream-stt-model" value={telnyxSttModel}
                loading={loadingModels} error={catalogError}
                entries={TELNYX_STT_MODEL_OPTIONS.map(option => ({
                  id: option.value, label: option.label, provider: option.provider.telnyxStt.transcription_engine,
                }))}
                onChange={handleTelnyxSttModelChange}
              />
            {providerConfig?.telnyxStt?.languageNote && (
              <p className="text-xs text-muted-foreground mt-1">{tUi(providerConfig.telnyxStt.languageNote)}</p>
            )}
          </div>

          {hasCallerLanguageParameterBefore && (
            <div className="flex items-center justify-between rounded-md border p-3">
              <div className="space-y-0.5">
                <Label>{tUi("Use Caller Language")}</Label>
                <p className="text-xs text-muted-foreground">{tUi("Use client_state.caller_language set by an upstream Update Client State node.")}</p>
              </div>
              <Switch
                checked={useCallerLanguage}
                onCheckedChange={(checked) => handleFieldChange("telnyx_stt_use_caller_language", checked)}
              />
            </div>
          )}

          {!useCallerLanguage && (
            <div className="space-y-3 rounded-md border p-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <Label>{tUi("Language")}</Label>
                  <p className="text-xs text-muted-foreground">{tUi("Choose a supported language for the selected STT model or provide it dynamically.")}</p>
                </div>
                <Select
                  value={config.telnyx_stt_language_source || "static"}
                  onValueChange={(value) => handleFieldChange("telnyx_stt_language_source", value)}
                >
                  <SelectTrigger className="w-[120px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SpeechSelectContent>
                    <SelectItem value="static">{tUi("Static")}</SelectItem>
                    <SelectItem value="variable">{tUi("Variable")}</SelectItem>
                  </SpeechSelectContent>
                </Select>
              </div>
              {(config.telnyx_stt_language_source || "static") === "variable" ? (
                <VariableInput
                  value={config.telnyx_stt_language || ""}
                  onChange={(value) => handleFieldChange("telnyx_stt_language", value)}
                  availableVariables={availableVariables}
                  placeholder={tUi("{{caller_language}}")}
                />
              ) : (
                <SpeechLanguageSelect label={tUi("Language")} value={telnyxSttLanguage} options={telnyxSttLanguageOptions}
                  onChange={value => handleFieldChange("telnyx_stt_language", value)} />
              )}
            </div>
          )}

          <div className="flex items-center justify-between rounded-md border p-3">
            <div className="space-y-0.5">
              <Label>{tUi("Interim Results")}</Label>
              <p className="text-xs text-muted-foreground">{tUi("Emit partial transcripts while speech is still in progress.")}</p>
            </div>
            <Switch
              checked={config.telnyx_stt_interim_results !== false}
              onCheckedChange={(checked) => handleFieldChange("telnyx_stt_interim_results", checked)}
            />
          </div>
        </div>
      )}

      {/* ====== Custom: Telnyx Streaming Parameters ====== */}
      {isCustom && (
        <div className="space-y-4 pt-2 border-t">
          <div className="flex items-center gap-2">
            <IconSettings className="w-4 h-4 text-muted-foreground" />
            <span className="text-sm font-medium">{tUi("Telnyx Streaming Parameters")}</span>
          </div>

          <div>
            <Label className="flex items-center gap-2">{tUi("Stream URL ")}<span className="text-red-500">*</span>
              {streamUrlError && (
                <IconAlertTriangle className="h-4 w-4 text-destructive" />
              )}
            </Label>
            <Input
              type="text"
              value={config.stream_url || ""}
              onChange={(e) => handleFieldChange("stream_url", e.target.value)}
              placeholder={tUi("wss://www.example.com/websocket")}
              className={`mt-1 ${streamUrlError ? "border-destructive" : ""}`}
            />
            {streamUrlError && (
              <p className="text-xs text-destructive mt-1">{streamUrlError}</p>
            )}
            <p className="text-xs text-muted-foreground mt-1">{tUi("The destination WebSocket address.")}</p>
          </div>

          {renderSelect("stream_track", "Stream Track", STREAM_TRACK_OPTIONS, "inbound_track", {
            description: "Specifies which track should be streamed.",
          })}

          {renderSelect("stream_codec", "Stream Codec", CODEC_OPTIONS, "default", {
            description: "Codec to be used for the streamed audio.",
          })}

          {renderSelect(
            "stream_bidirectional_mode",
            "Bidirectional Stream Mode",
            BIDIRECTIONAL_MODE_OPTIONS,
            "mp3",
            { description: "Method of bidirectional streaming." }
          )}

          {renderSelect(
            "stream_bidirectional_codec",
            "Bidirectional Stream Codec",
            CODEC_OPTIONS.filter((opt) => opt.value !== "default"),
            "PCMU",
            { description: "Codec for bidirectional RTP streaming." }
          )}

          {renderSelect(
            "stream_bidirectional_target_legs",
            "Bidirectional Stream Target Legs",
            TARGET_LEGS_OPTIONS,
            "opposite",
            { description: "Call legs to receive the bidirectional stream audio." }
          )}

          {renderSelect(
            "stream_bidirectional_sampling_rate",
            "Bidirectional Stream Sampling Rate",
            SAMPLING_RATE_OPTIONS.map((opt) => ({ ...opt, value: String(opt.value) })),
            "8000",
            { description: "Audio sampling rate in Hz." }
          )}
        </div>
      )}

      {/* Show stream URL (read-only) for AI + Telnyx STT providers */}
      {(isAI || isTelnyxStt) && (
        <div className="space-y-4 pt-2 border-t">
          <div>
            <Label className="flex items-center gap-2">{tUi("Stream URL")}<IconLock className="w-3 h-3 text-muted-foreground" />
            </Label>
            <Input
              type="text"
              value={config.stream_url || ""}
              className="mt-1"
              readOnly
            />
            <p className="text-xs text-muted-foreground mt-1">{tUi("Auto-configured WebSocket URL for")}{" "}
              {isOpenAI ? tUi("OpenAI") : isGemini ? tUi("Gemini") : tUi("Telnyx STT")}{tUi(" streaming")}</p>
          </div>
        </div>
      )}
    </div>
  );
}
