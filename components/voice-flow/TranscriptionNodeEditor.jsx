"use client";
import { SpeechLanguageSelect } from "@/components/speech/SpeechLanguageSelect";
import { useTranscriptionCatalog } from "@/components/speech/TranscriptionModelSelect";
import { Skeleton } from "@/components/ui/skeleton";
import { AZURE_TRANSCRIPTION_REGIONS } from "@/lib/ai/assistant-transcription.mjs";
import { SpeechCatalogSelect, SpeechSelectContent } from "@/components/speech/SpeechCatalogSelect";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useState, useEffect, useMemo, useRef } from "react";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  TRANSCRIPTION_PROVIDERS as VOICE_TRANSCRIPTION_PROVIDERS,
  getDefaultTranscriptionLanguage,
} from "@/config/voice";

// Language code to language name mapping for common labels. Unknown codes fall back to the raw code.
const LANGUAGE_NAMES = {
  auto: "Auto (experimental)",
  auto_detect: "Auto Detect",
  multi: "Multilingual (No audio hint)",
  en: "English",
  "en-US": "English (United States)",
  "en-GB": "English (United Kingdom)",
  "en-AU": "English (Australia)",
  "en-IN": "English (India)",
  "en-NZ": "English (New Zealand)",
  es: "Spanish",
  "es-419": "Spanish (Latin America)",
  fr: "French",
  "fr-CA": "French (Canada)",
  de: "German",
  "de-CH": "German (Switzerland)",
  it: "Italian",
  pt: "Portuguese",
  "pt-BR": "Portuguese (Brazil)",
  "pt-PT": "Portuguese (Portugal)",
  zh: "Chinese",
  "zh-CN": "Chinese (Simplified)",
  "zh-TW": "Chinese (Traditional)",
  "zh-Hans": "Chinese (Simplified Han)",
  "zh-Hant": "Chinese (Traditional Han)",
  "zh-HK": "Chinese (Hong Kong)",
  ja: "Japanese",
  ko: "Korean",
  "ko-KR": "Korean (South Korea)",
  ru: "Russian",
  ar: "Arabic",
  hi: "Hindi",
  nl: "Dutch",
  "nl-BE": "Dutch (Belgium)",
  sv: "Swedish",
  "sv-SE": "Swedish (Sweden)",
  pl: "Polish",
  tr: "Turkish",
  th: "Thai",
  "th-TH": "Thai (Thailand)",
  vi: "Vietnamese",
  id: "Indonesian",
  ms: "Malay",
  cs: "Czech",
  da: "Danish",
  "da-DK": "Danish (Denmark)",
  fi: "Finnish",
  no: "Norwegian",
  hu: "Hungarian",
  ro: "Romanian",
  sk: "Slovak",
  bg: "Bulgarian",
  hr: "Croatian",
  lt: "Lithuanian",
  lv: "Latvian",
  et: "Estonian",
  sl: "Slovenian",
  sr: "Serbian",
  uk: "Ukrainian",
  ca: "Catalan",
  yue: "Cantonese",
  cmn: "Mandarin",
  "ar_en": "Arabic & English",
  "cmn_en": "Mandarin & English",
  "cmn_en_ms_ta": "Mandarin, English, Malay & Tamil",
  "en_ms": "English & Malay",
  "en_ta": "English & Tamil",
  af: "Afrikaans",
  sq: "Albanian",
  az: "Azerbaijani",
  ba: "Bashkir",
  be: "Belarusian",
  bn: "Bengali",
  bs: "Bosnian",
  eo: "Esperanto",
  gl: "Galician",
  gu: "Gujarati",
  ia: "Interlingua",
  ga: "Irish",
  kk: "Kazakh",
  kn: "Kannada",
  mk: "Macedonian",
  ml: "Malayalam",
  mn: "Mongolian",
  mr: "Marathi",
  mt: "Maltese",
  pa: "Punjabi",
  sw: "Swahili",
  ta: "Tamil",
  te: "Telugu",
  tl: "Tagalog",
  ug: "Uyghur",
  cy: "Welsh",
  fil: "Filipino",
  fa: "Persian",
  he: "Hebrew",
};

function getLanguageLabel(code) {
  if (!code) return "";
  if (LANGUAGE_NAMES[code]) return LANGUAGE_NAMES[code];

  try {
    const locale = new Intl.Locale(code.replace(/_/g, "-"));
    const languageNames = new Intl.DisplayNames(undefined, { type: "language" });
    const regionNames = new Intl.DisplayNames(undefined, { type: "region" });
    const languageLabel = languageNames.of(locale.language);
    const regionLabel = locale.region ? regionNames.of(locale.region) : "";

    if (languageLabel && regionLabel) return `${languageLabel} (${regionLabel})`;
    if (languageLabel) return languageLabel;
  } catch {
    // Fall through to the raw code for provider-specific composite values.
  }

  return code;
}

const TRANSCRIPTION_PROVIDERS = [
  { value: "Telnyx", label: "Telnyx / OpenAI / Distil-Whisper" },
  { value: "Deepgram", label: "Deepgram" },
  { value: "AssemblyAI", label: "AssemblyAI" },
  { value: "Speechmatics", label: "Speechmatics" },
  { value: "Soniox", label: "Soniox" },
  { value: "xAI", label: "xAI" },
  { value: "Google", label: "Google (legacy)" },
];

const GOOGLE_MODELS = [
  { value: "phone_call", label: "Phone Call" },
  { value: "latest_long", label: "Latest Long" },
  { value: "latest_short", label: "Latest Short" },
  { value: "command_and_search", label: "Command and Search" },
  { value: "video", label: "Video" },
  { value: "default", label: "Default" },
  { value: "medical_conversation", label: "Medical Conversation" },
  { value: "medical_dictation", label: "Medical Dictation" },
];

const GOOGLE_LANGUAGES = [
  "af",
  "sq",
  "am",
  "ar",
  "hy",
  "az",
  "eu",
  "bn",
  "bs",
  "bg",
  "my",
  "ca",
  "yue",
  "zh",
  "hr",
  "cs",
  "da",
  "nl",
  "en",
  "et",
  "fil",
  "fi",
  "fr",
  "gl",
  "ka",
  "de",
  "el",
  "gu",
  "iw",
  "hi",
  "hu",
  "is",
  "id",
  "it",
  "ja",
  "jv",
  "kn",
  "kk",
  "km",
  "ko",
  "lo",
  "lv",
  "lt",
  "mk",
  "ms",
  "ml",
  "mr",
  "mn",
  "ne",
  "no",
  "fa",
  "pl",
  "pt",
  "pa",
  "ro",
  "ru",
  "rw",
  "sr",
  "si",
  "sk",
  "sl",
  "ss",
  "st",
  "es",
  "su",
  "sw",
  "sv",
  "ta",
  "te",
  "th",
  "tn",
  "tr",
  "ts",
  "uk",
  "ur",
  "uz",
  "ve",
  "vi",
  "xh",
  "zu",
];

const INTERIM_RESULTS_MODELS = new Set([
  "deepgram/nova-2",
  "deepgram/nova-3",
  "assemblyai/universal-streaming",
  "speechmatics/standard",
  "soniox/stt-rt-v4",
  "xai/grok-stt",
]);

function engineName(provider) {
  return {telnyx:"Telnyx",parakeet:"Parakeet",azure:"Azure",openai:"Telnyx",deepgram:"Deepgram",assemblyai:"AssemblyAI",speechmatics:"Speechmatics",soniox:"Soniox",xai:"xAI",humain:"Humain",reson8:"Reson8",nvidia:"Parakeet","omi-health":"Parakeet",cohere:"Cohere"}[provider];
}

function getEngineForModel(modelName) {
  const provider = VOICE_TRANSCRIPTION_PROVIDERS.find((p) => p.model_name === modelName);
  if (engineName(modelName?.split("/")[0])) return engineName(modelName.split("/")[0]);
  switch (provider?.provider) {
    case "deepgram":
      return "Deepgram";
    case "assemblyai":
      return "AssemblyAI";
    case "speechmatics":
      return "Speechmatics";
    case "soniox":
      return "Soniox";
    case "xai":
      return "xAI";
    case "openai":
    case "distil-whisper":
    case "telnyx":
      return "Telnyx";
    default:
      return "Telnyx";
  }
}

function supportsInterimResults(provider, model) {
  return provider === "Google" || INTERIM_RESULTS_MODELS.has(model);
}

function getDefaultInterimResults(provider) {
  return provider === "Google";
}

function coerceCurrentModelIntoOptions(provider, model, models) {
  if (!model || models.some((m) => m.value === model)) return models;
  return [{ value: model, label: `${model} (saved value)` }, ...models];
}

export default function TranscriptionNodeEditor({ config = {}, onChange }) {
  const {models: liveModels, loading: loadingModels, error: catalogError} = useTranscriptionCatalog("in_call");
  const providerOptions = liveModels ? [...new Set(["Google", ...liveModels.map(row => engineName(row.provider)).filter(Boolean), config.transcription_engine].filter(Boolean))]
    .map(value => ({value, label: value === "Google" ? "Google (legacy)" : value})) : TRANSCRIPTION_PROVIDERS;
  function getModelsForProvider(provider) {
    if (provider === "Google") return GOOGLE_MODELS;
    if (liveModels) return liveModels.filter(row => engineName(row.provider) === provider).map(row => ({value:row.id, label:row.id}));
    return VOICE_TRANSCRIPTION_PROVIDERS
      .filter(
        (p) =>
          p.voiceApiSupported !== false &&
          getEngineForModel(p.model_name) === provider
      )
      .map((p) => ({ value: p.model_name, label: p.label || p.model_name }));
  }

  function getLanguagesForProviderModel(provider, model) {
    if (provider === "Google") return GOOGLE_LANGUAGES;
    const live = liveModels?.find(row => row.id === model);
    const found = VOICE_TRANSCRIPTION_PROVIDERS.find((p) => p.model_name === model);
    return ["AssemblyAI", "Parakeet"].includes(provider) ? [] : (live?.languages || found?.languages || []);
  }

  function getDefaultVoiceApiLanguage(provider, model) {
    const languages = getLanguagesForProviderModel(provider, model);
    if (languages.includes("en")) return "en";
    if (languages.includes("auto_detect")) return "auto_detect";
    if (languages.includes("auto")) return "auto";
    return getDefaultTranscriptionLanguage(model, "en");
  }
  const tUi = useUiText();
  // Read from transcription_engine_config first (new structure), then fall back to flat structure (backward compatibility)
  const engineConfig = config.transcription_engine_config || {};
  const savedModel = engineConfig.transcription_model || config.transcription_model || "";
  const initialProvider = config.transcription_engine || (savedModel ? getEngineForModel(savedModel) : "Deepgram");

  // Determine initial model based on provider
  let initialModel = "";
  if (initialProvider === "Google") {
    initialModel = engineConfig.model || config.model || "phone_call";
  } else if (initialProvider === "Azure") {
    initialModel = "azure/fast";
  } else if (initialProvider === "Deepgram") {
    initialModel = savedModel || "deepgram/nova-3";
  } else {
    initialModel = savedModel || getModelsForProvider(initialProvider)[0]?.value || "";
  }

  // Determine initial language
  const initialLanguage =
    engineConfig.language ||
    config.language ||
    getDefaultVoiceApiLanguage(
      initialProvider,
      initialModel || (initialProvider === "Deepgram" ? "deepgram/nova-3" : ""),
    );

  const [provider, setProvider] = useState(initialProvider);
  const [model, setModel] = useState(initialModel);
  const [language, setLanguage] = useState(initialLanguage);
  const [transcriptionTracks, setTranscriptionTracks] = useState(
    config.transcription_tracks || "inbound"
  );

  // Google-specific parameters
  const [interimResults, setInterimResults] = useState(
    engineConfig.interim_results ??
      config.interim_results ??
      getDefaultInterimResults(initialProvider)
  );
  const [hasInterimResultsConfig, setHasInterimResultsConfig] = useState(
    engineConfig.interim_results !== undefined ||
      config.interim_results !== undefined
  );
  const [enableSpeakerDiarization, setEnableSpeakerDiarization] = useState(
    engineConfig.enable_speaker_diarization ??
      config.enable_speaker_diarization ??
      false
  );
  const [minSpeakerCount, setMinSpeakerCount] = useState(
    engineConfig.min_speaker_count ?? config.min_speaker_count ?? 2
  );
  const [maxSpeakerCount, setMaxSpeakerCount] = useState(
    engineConfig.max_speaker_count ?? config.max_speaker_count ?? 6
  );
  const [profanityFilter, setProfanityFilter] = useState(
    engineConfig.profanity_filter ?? config.profanity_filter ?? false
  );
  const [useEnhanced, setUseEnhanced] = useState(
    engineConfig.use_enhanced ?? config.use_enhanced ?? false
  );

  // Ref to track the last config we processed to avoid unnecessary updates
  const lastConfigRef = useRef(JSON.stringify(config));

  // Get available models for current provider
  const availableModels = useMemo(() => {
    return coerceCurrentModelIntoOptions(
      provider,
      model,
      getModelsForProvider(provider)
    );
  }, [provider, model, liveModels]);

  // Get available languages for current provider/model
  const availableLanguages = useMemo(() => {
    const langs = getLanguagesForProviderModel(provider, model);
    return langs.map((code) => ({
      value: code,
      label: getLanguageLabel(code),
    }));
  }, [provider, model, liveModels]);

  const interimResultsSupported = supportsInterimResults(provider, model);

  // Sync state from config on mount or when config changes externally
  useEffect(() => {
    // Only sync if config actually changed (not from our own updates)
    const currentConfigStr = JSON.stringify(config);
    if (currentConfigStr === lastConfigRef.current) {
      return;
    }
    lastConfigRef.current = currentConfigStr;

    // Check if config has transcription_engine_config (new structure) or flat structure (old)
    const engineConfig = config.transcription_engine_config || {};
    const currentProvider = config.transcription_engine;
    const isGoogle = currentProvider === "Google";

    if (currentProvider && currentProvider !== provider) {
      setProvider(currentProvider);
    }

    // Read model from transcription_engine_config (all providers) or flat structure (backward compatibility)
    if (isGoogle) {
      const newModel = engineConfig.model || config.model || "";
      setModel(newModel);
    } else {
      const newModel =
        engineConfig.transcription_model || config.transcription_model || (currentProvider === "Azure" ? "azure/fast" : "");
      setModel(newModel);
    }

    // Read language from transcription_engine_config (all providers) or flat structure (backward compatibility)
    const newLanguage = engineConfig.language || config.language || "en";
    setLanguage(newLanguage);

    if (config.transcription_tracks) {
      setTranscriptionTracks(config.transcription_tracks);
    }

    const hasNestedInterimResults = engineConfig.interim_results !== undefined;
    const hasFlatInterimResults = config.interim_results !== undefined;
    setHasInterimResultsConfig(hasNestedInterimResults || hasFlatInterimResults);
    if (hasNestedInterimResults) {
      setInterimResults(engineConfig.interim_results);
    } else if (hasFlatInterimResults) {
      setInterimResults(config.interim_results);
    } else {
      setInterimResults(getDefaultInterimResults(currentProvider));
    }

    // Google-specific parameters - read from transcription_engine_config first, then flat structure
    if (isGoogle) {
      if (engineConfig.enable_speaker_diarization !== undefined) {
        setEnableSpeakerDiarization(engineConfig.enable_speaker_diarization);
      } else if (config.enable_speaker_diarization !== undefined) {
        setEnableSpeakerDiarization(config.enable_speaker_diarization);
      }

      if (engineConfig.min_speaker_count !== undefined) {
        setMinSpeakerCount(engineConfig.min_speaker_count);
      } else if (config.min_speaker_count !== undefined) {
        setMinSpeakerCount(config.min_speaker_count);
      }

      if (engineConfig.max_speaker_count !== undefined) {
        setMaxSpeakerCount(engineConfig.max_speaker_count);
      } else if (config.max_speaker_count !== undefined) {
        setMaxSpeakerCount(config.max_speaker_count);
      }

      if (engineConfig.profanity_filter !== undefined) {
        setProfanityFilter(engineConfig.profanity_filter);
      } else if (config.profanity_filter !== undefined) {
        setProfanityFilter(config.profanity_filter);
      }

      if (engineConfig.use_enhanced !== undefined) {
        setUseEnhanced(engineConfig.use_enhanced);
      } else if (config.use_enhanced !== undefined) {
        setUseEnhanced(config.use_enhanced);
      }
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config]);

  // Build the final config structure for the API
  // Accepts optional overrides to use instead of current state
  const buildConfig = (overrides = {}) => {
    const newConfig = { ...config };

    // Use override values or fall back to current state
    const currentProvider = overrides.provider ?? provider;
    const currentModel = overrides.model ?? model;
    const currentLanguage = overrides.language ?? language;
    const currentTracks = overrides.transcription_tracks ?? transcriptionTracks;
    const currentInterimResults = overrides.interim_results ?? interimResults;
    const currentEnableSpeakerDiarization =
      overrides.enable_speaker_diarization ?? enableSpeakerDiarization;
    const currentMinSpeakerCount =
      overrides.min_speaker_count ?? minSpeakerCount;
    const currentMaxSpeakerCount =
      overrides.max_speaker_count ?? maxSpeakerCount;
    const currentProfanityFilter =
      overrides.profanity_filter ?? profanityFilter;
    const currentUseEnhanced = overrides.use_enhanced ?? useEnhanced;
    const configuredEngineConfig = config.transcription_engine_config || {};
    const configProvider =
      config.transcription_engine || configuredEngineConfig.transcription_engine;
    const configHasInterimResults =
      configProvider === currentProvider &&
      (configuredEngineConfig.interim_results !== undefined ||
        config.interim_results !== undefined);
    const shouldIncludeInterimResults =
      supportsInterimResults(currentProvider, currentModel) &&
      (overrides.interim_results !== undefined ||
        hasInterimResultsConfig ||
        configHasInterimResults);
    const currentLanguages = getLanguagesForProviderModel(
      currentProvider,
      currentModel
    );
    const shouldIncludeLanguage =
      currentLanguage && currentLanguages.includes(currentLanguage);

    // Always include transcription_engine and transcription_tracks at top level
    newConfig.transcription_engine = currentProvider;
    newConfig.transcription_tracks = currentTracks;

    // Build transcription_engine_config based on provider according to OpenAPI spec
    if (currentProvider === "Google") {
      newConfig.transcription_engine_config = {
        transcription_engine: "Google",
        ...(shouldIncludeLanguage && { language: currentLanguage }),
        ...(currentModel && { model: currentModel }),
        ...(shouldIncludeInterimResults && {
          interim_results: currentInterimResults,
        }),
        enable_speaker_diarization: currentEnableSpeakerDiarization,
        min_speaker_count: currentMinSpeakerCount,
        max_speaker_count: currentMaxSpeakerCount,
        profanity_filter: currentProfanityFilter,
        use_enhanced: currentUseEnhanced,
      };
      // Remove flat Google params from top level
      delete newConfig.model;
      delete newConfig.language;
      delete newConfig.interim_results;
      delete newConfig.enable_speaker_diarization;
      delete newConfig.min_speaker_count;
      delete newConfig.max_speaker_count;
      delete newConfig.profanity_filter;
      delete newConfig.use_enhanced;
    } else if (currentProvider === "Azure") {
      newConfig.transcription_engine_config = {
        ...(configProvider === "Azure" ? configuredEngineConfig : {}),
        transcription_engine: "Azure",
        region: overrides.region || (configProvider === "Azure" && configuredEngineConfig.region) || "eastus",
        ...(shouldIncludeLanguage && {language: currentLanguage}),
      };
      delete newConfig.transcription_model;
      delete newConfig.language;
    } else {
      // Telnyx, Deepgram, AssemblyAI, Speechmatics, Soniox and xAI share the transcription_model shape.
      newConfig.transcription_engine_config = {
        transcription_engine: currentProvider,
        ...(currentModel && { transcription_model: currentModel }),
        ...(shouldIncludeLanguage && { language: currentLanguage }),
        ...(shouldIncludeInterimResults && {
          interim_results: currentInterimResults,
        }),
      };
      // Remove flat params from top level
      delete newConfig.transcription_model;
      delete newConfig.language;
    }

    // Update the ref to prevent useEffect from overriding our changes
    lastConfigRef.current = JSON.stringify(newConfig);

    return newConfig;
  };

  // Update config when provider changes
  const handleProviderChangeInternal = (newProvider) => {
    // Set default model for the provider (if provider has models)
    const models = getModelsForProvider(newProvider);
    const newModel = models.length > 0 ? models[0].value : "";


    // Reset language to default if not available in new provider
    const langs = getLanguagesForProviderModel(newProvider, newModel);
    const newLanguage = langs.includes(language)
      ? language
      : getDefaultVoiceApiLanguage(newProvider, newModel);
    const shouldSetProviderInterimDefault =
      !hasInterimResultsConfig && getDefaultInterimResults(newProvider);
    const newInterimResults = shouldSetProviderInterimDefault
      ? getDefaultInterimResults(newProvider)
      : interimResults;

    // Update state
    setProvider(newProvider);
    setModel(newModel);
    setLanguage(newLanguage);
    if (shouldSetProviderInterimDefault) {
      // Keep provider defaults scoped to the provider switch. Do not mark the
      // value as user-configured, otherwise Google's default can leak when
      // exploring other providers that also support interim results.
      setInterimResults(newInterimResults);
    }

    // Build config with new values directly
    onChange?.(
      buildConfig({
        provider: newProvider,
        model: newModel,
        language: newLanguage,
        ...(shouldSetProviderInterimDefault && {
          interim_results: newInterimResults,
        }),
      })
    );
  };

  // Update config when model changes
  const handleModelChangeInternal = (newModel) => {
    // Reset language if not available in new model
    const langs = getLanguagesForProviderModel(provider, newModel);
    const newLanguage = langs.includes(language)
      ? language
      : getDefaultVoiceApiLanguage(provider, newModel);

    // Update state
    setModel(newModel);
    setLanguage(newLanguage);

    // Build config with new values directly
    onChange?.(
      buildConfig({
        model: newModel,
        language: newLanguage,
      })
    );
  };

  // Update config when language changes
  const handleLanguageChangeInternal = (newLanguage) => {
    setLanguage(newLanguage);
    onChange?.(buildConfig({ language: newLanguage }));
  };

  // Update config when transcription_tracks changes
  const handleTranscriptionTracksChange = (newTracks) => {
    setTranscriptionTracks(newTracks);
    onChange?.(buildConfig({ transcription_tracks: newTracks }));
  };

  // Update config when advanced transcription parameters change
  const handleAdvancedParamChange = (paramName, value) => {
    const nextValue = value === "indeterminate" ? false : value;
    const updates = {};
    switch (paramName) {
      case "interim_results":
        setHasInterimResultsConfig(true);
        setInterimResults(nextValue);
        updates.interim_results = nextValue;
        break;
      case "enable_speaker_diarization":
        setEnableSpeakerDiarization(nextValue);
        updates.enable_speaker_diarization = nextValue;
        break;
      case "min_speaker_count":
        setMinSpeakerCount(nextValue);
        updates.min_speaker_count = nextValue;
        break;
      case "max_speaker_count":
        setMaxSpeakerCount(nextValue);
        updates.max_speaker_count = nextValue;
        break;
      case "profanity_filter":
        setProfanityFilter(nextValue);
        updates.profanity_filter = nextValue;
        break;
      case "use_enhanced":
        setUseEnhanced(nextValue);
        updates.use_enhanced = nextValue;
        break;
    }
    onChange?.(buildConfig(updates));
  };

  if (loadingModels) return <div className="space-y-3"><Skeleton className="h-10 w-full"/><Skeleton className="h-10 w-full"/></div>;
  return (
    <div className="space-y-4">
      {catalogError && <p role="alert">{tUi("Something went wrong. Please try again or contact your administrator.")}</p>}
      {/* Provider Selection */}
      <div>
        <Label>{tUi("Provider ")}<span className="text-red-500">*</span>
        </Label>
        <Select disabled={loadingModels || catalogError} value={provider} onValueChange={handleProviderChangeInternal}>
          <SelectTrigger className="w-full mt-1">
            <SelectValue placeholder={tUi("Select provider")} />
          </SelectTrigger>
          <SpeechSelectContent>
            {providerOptions.map((p) => (
              <SelectItem key={p.value} value={p.value}>
                {tUi(p.label)}
              </SelectItem>
            ))}
          </SpeechSelectContent>
        </Select>
        <p className="text-xs text-muted-foreground mt-1">{tUi("The transcription service provider")}</p>
      </div>

      {/* Model Selection (if provider has models) */}
      {availableModels.length > 0 && (
        <div>
          <Label>{tUi("Model")}{" "}
            {provider !== "Google" && <span className="text-red-500">*</span>}
          </Label>
          <Select disabled={loadingModels || catalogError} value={model} onValueChange={handleModelChangeInternal}>
            <SelectTrigger className="w-full mt-1">
              <SelectValue placeholder={tUi("Select model")} />
            </SelectTrigger>
            <SpeechSelectContent>
              {availableModels.map((m) => (
                <SelectItem key={m.value} value={m.value}>
                  {m.label}
                </SelectItem>
              ))}
            </SpeechSelectContent>
          </Select>
          <p className="text-xs text-muted-foreground mt-1">{tUi("The model to use for transcription")}</p>
        </div>
      )}

      {provider === "Azure" && <SpeechCatalogSelect id="in-call-stt-region" label={tUi("Region")}
        value={engineConfig.region || "eastus"}
        options={AZURE_TRANSCRIPTION_REGIONS.filter(region => region !== "latency").map(value => ({value, label: value}))}
        onChange={region => onChange?.(buildConfig({region}))} />}

      {/* Language Selection with Filter */}
      {availableLanguages.length > 0 && (
        <div>
          <Label>{tUi("Language")}</Label>
          <div className="mt-1">
            <SpeechLanguageSelect label={tUi("Language")} value={language} options={availableLanguages}
              onChange={handleLanguageChangeInternal} />
          </div>
          <p className="text-xs text-muted-foreground mt-1">{tUi("Language for speech recognition (")}{availableLanguages.length}{" "}{tUi("available)")}</p>
        </div>
      )}

      {/* Transcription Tracks (for all providers) */}
      <div>
        <Label>{tUi("Transcription Tracks")}</Label>
        <Select
          value={transcriptionTracks}
          onValueChange={handleTranscriptionTracksChange}
        >
          <SelectTrigger className="w-full mt-1">
            <SelectValue placeholder={tUi("Select tracks")} />
          </SelectTrigger>
          <SpeechSelectContent>
            <SelectItem value="inbound">{tUi("Inbound")}</SelectItem>
            <SelectItem value="outbound">{tUi("Outbound")}</SelectItem>
            <SelectItem value="both">{tUi("Both")}</SelectItem>
          </SpeechSelectContent>
        </Select>
        <p className="text-xs text-muted-foreground mt-1">{tUi("Indicates which leg of the call will be transcribed")}</p>
      </div>

      {/* Advanced settings supported by multiple providers */}
      {interimResultsSupported && (
        <div className="space-y-4 pt-2 border-t">
          <div className="flex items-center space-x-2">
            <Checkbox
              id="interim_results"
              checked={interimResults}
              onCheckedChange={(checked) =>
                handleAdvancedParamChange("interim_results", checked)
              }
            />
            <Label
              htmlFor="interim_results"
              className="text-sm font-normal cursor-pointer"
            >{tUi("Interim Results")}</Label>
          </div>
          <p className="text-xs text-muted-foreground -mt-2 ml-6">{tUi("Send interim transcription updates before the final result.")}</p>
        </div>
      )}

      {/* Google-specific parameters */}
      {provider === "Google" && (
        <>
          <div className="space-y-4 pt-2 border-t">
            <h4 className="text-sm font-medium">{tUi("Google Advanced Settings")}</h4>

            {/* Enable Speaker Diarization */}
            <div className="flex items-center space-x-2">
              <Checkbox
                id="enable_speaker_diarization"
                checked={enableSpeakerDiarization}
                onCheckedChange={(checked) =>
                  handleAdvancedParamChange("enable_speaker_diarization", checked)
                }
              />
              <Label
                htmlFor="enable_speaker_diarization"
                className="text-sm font-normal cursor-pointer"
              >{tUi("Enable Speaker Diarization")}</Label>
            </div>
            <p className="text-xs text-muted-foreground -mt-2 ml-6">{tUi("Enables speaker diarization.")}</p>

            {/* Min Speaker Count */}
            {enableSpeakerDiarization && (
              <div>
                <Label htmlFor="min_speaker_count">{tUi("Min Speaker Count")}</Label>
                <Input
                  id="min_speaker_count"
                  type="number"
                  min="1"
                  value={minSpeakerCount}
                  onChange={(e) =>
                    handleAdvancedParamChange(
                      "min_speaker_count",
                      parseInt(e.target.value, 10) || 2
                    )
                  }
                  className="mt-1"
                />
                <p className="text-xs text-muted-foreground mt-1">{tUi("Defines minimum number of speakers in the conversation.")}</p>
              </div>
            )}

            {/* Max Speaker Count */}
            {enableSpeakerDiarization && (
              <div>
                <Label htmlFor="max_speaker_count">{tUi("Max Speaker Count")}</Label>
                <Input
                  id="max_speaker_count"
                  type="number"
                  min="1"
                  value={maxSpeakerCount}
                  onChange={(e) =>
                    handleAdvancedParamChange(
                      "max_speaker_count",
                      parseInt(e.target.value, 10) || 6
                    )
                  }
                  className="mt-1"
                />
                <p className="text-xs text-muted-foreground mt-1">{tUi("Defines maximum number of speakers in the conversation.")}</p>
              </div>
            )}

            {/* Profanity Filter */}
            <div className="flex items-center space-x-2">
              <Checkbox
                id="profanity_filter"
                checked={profanityFilter}
                onCheckedChange={(checked) =>
                  handleAdvancedParamChange("profanity_filter", checked)
                }
              />
              <Label
                htmlFor="profanity_filter"
                className="text-sm font-normal cursor-pointer"
              >{tUi("Profanity Filter")}</Label>
            </div>
            <p className="text-xs text-muted-foreground -mt-2 ml-6">{tUi("Enables profanity filter.")}</p>

            {/* Use Enhanced */}
            <div className="flex items-center space-x-2">
              <Checkbox
                id="use_enhanced"
                checked={useEnhanced}
                onCheckedChange={(checked) =>
                  handleAdvancedParamChange("use_enhanced", checked)
                }
              />
              <Label
                htmlFor="use_enhanced"
                className="text-sm font-normal cursor-pointer"
              >{tUi("Use Enhanced")}</Label>
            </div>
            <p className="text-xs text-muted-foreground -mt-2 ml-6">{tUi("Enables enhanced transcription, this works for models phone_call and video.")}</p>
          </div>
        </>
      )}
  </div>
  );
}
