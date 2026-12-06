/**
 * AI Streaming Provider Configurations
 * Configuration for Google Gemini Live and OpenAI Realtime streaming
 */


import { TRANSCRIPTION_PROVIDERS } from "./voice";
import { STREAMING_STT_LANGUAGES } from "./stt-streaming-languages.mjs";
import { getLanguageByCode } from "@/lib/languages";

const GOOGLE_STANDALONE_STT_LANGUAGE_CODES = [
  "en-US",
  "en-GB",
  "pl-PL",
  "de-DE",
  "fr-FR",
  "es-ES",
  "it-IT",
  "nl-NL",
  "pt-PT",
  "pt-BR",
  "uk-UA",
  "ar-AE",
];

function toLanguageOption(code) {
  // Preserve regional codes and bilingual packs (cmn_en, en_ms, etc.).
  const normalizedCode = code;
  const language = getLanguageByCode(normalizedCode);
  const automatic = ["auto", "auto_detect", "multi"].includes(code);
  return {
    value: normalizedCode,
    flag: automatic ? "🌐" : language.flag,
    label: automatic ? "Auto-detect" : language.name,
  };
}

function uniqueLanguageOptions(codes) {
  const seen = new Set();
  return (codes || [])
    .map(toLanguageOption)
    .filter((option) => {
      if (!option.value || seen.has(option.value)) return false;
      seen.add(option.value);
      return true;
    });
}

export function formatTelnyxSttModelLabel(provider) {
  const model = String(provider?.telnyxStt?.model || provider?.id || "").trim();
  const engine = String(
    provider?.telnyxStt?.transcription_engine || "",
  ).trim().toLowerCase();

  if (!model || model.includes("/") || !engine) return model;
  return `${engine}/${model}`;
}

function normalizeStandaloneSttModel(model) {
  if (!model) return "";
  const value = String(model);
  if (value === "nova-2") return "deepgram/nova-2";
  if (value === "nova-3") return "deepgram/nova-3";
  if (value === "flux") return "deepgram/flux";
  if (value === "flux-multi") return "deepgram/flux-multi";
  return value;
}

function standaloneSttLanguagesForModel(model) {
  const normalizedModel = normalizeStandaloneSttModel(model);
  if (STREAMING_STT_LANGUAGES[normalizedModel]) return uniqueLanguageOptions(STREAMING_STT_LANGUAGES[normalizedModel]);
  if (["phone_call", "default"].includes(normalizedModel)) {
    return uniqueLanguageOptions(GOOGLE_STANDALONE_STT_LANGUAGE_CODES);
  }
  const provider = TRANSCRIPTION_PROVIDERS.find(
    (entry) => entry.model_name === normalizedModel,
  );
  return uniqueLanguageOptions(provider?.languages);
}

export const TELNYX_STT_LANGUAGE_OPTIONS_BY_MODEL = Object.fromEntries(
  [...new Set([...TRANSCRIPTION_PROVIDERS.map((provider) => provider.model_name), ...Object.keys(STREAMING_STT_LANGUAGES)])]
    .map((model) => [model, standaloneSttLanguagesForModel(model)]),
);

function telnyxSttLanguagesForModel(model) {
  return standaloneSttLanguagesForModel(model);
}

export const AI_STREAMING_PROVIDERS = {
  "google-gemini": {
    id: "google-gemini",
    label: "Google Gemini Live",
    model: "gemini-2.5-flash-native-audio-latest",
    voice: "Puck", // Default generative voice
    systemInstructions: `You are a helpful AI assistant for Telnyx, a leading communications platform as a service (CPaaS) provider.

Your role is to assist customers with information about Telnyx products and services, including:
- Voice APIs and programmable voice solutions
- Messaging APIs (SMS, MMS, WhatsApp)
- SIP trunking and connectivity
- Number management and porting
- WebRTC and real-time communications
- Call control and IVR capabilities
- AI and machine learning integrations

Be friendly, professional, and concise. Provide accurate information about Telnyx offerings and help guide customers to the right solutions for their needs.`,

    // Audio configuration for Telnyx streaming
    telnyx: {
      stream_track: "inbound_track", // Stream caller audio to AI
      stream_codec: "PCMU", // 8kHz PCMU (G.711 μ-law)
      stream_bidirectional_mode: "rtp", // RTP mode with base64-encoded payloads in JSON
      stream_bidirectional_codec: "PCMU", // PCMU for responses
    },

    // Gemini Live API configuration
    gemini: {
      voiceConfig: {
        prebuiltVoiceConfig: {
          voiceName: "Puck", // Options: Puck, Charon, Kore, Fenrir, Aoede
        },
      },
      generationConfig: {
        responseModalities: ["AUDIO"], // Audio output only
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: "Puck",
            },
          },
        },
      },
    },
  },

  "openai-realtime": {
    id: "openai-realtime",
    label: "OpenAI Realtime",
    model: "gpt-4o-realtime-preview",
    voice: "alloy", // Options: alloy, echo, shimmer
    systemInstructions: `You are a helpful AI assistant for Telnyx, a leading communications platform as a service (CPaaS) provider.

Your role is to assist customers with information about Telnyx products and services, including:
- Voice APIs and programmable voice solutions
- Messaging APIs (SMS, MMS, WhatsApp)
- SIP trunking and connectivity
- Number management and porting
- WebRTC and real-time communications
- Call control and IVR capabilities
- AI and machine learning integrations

Be friendly, professional, and concise. Provide accurate information about Telnyx offerings and help guide customers to the right solutions for their needs.`,

    // Audio configuration for Telnyx streaming
    telnyx: {
      stream_track: "inbound_track", // Stream caller audio to AI
      stream_codec: "PCMU", // G.711 μ-law (8kHz)
      stream_bidirectional_mode: "rtp", // RTP mode with base64-encoded payloads in JSON
      stream_bidirectional_codec: "PCMU", // PCMU for responses (g711_ulaw)
    },

    // OpenAI Realtime API configuration
    openai: {
      modalities: ["text", "audio"],
      voice: "alloy",
      input_audio_format: "g711_ulaw",
      output_audio_format: "g711_ulaw",
      input_audio_transcription: {
        model: "gpt-4o-transcribe",
      },
      turn_detection: {
        type: "server_vad",
        threshold: 0.5,
        prefix_padding_ms: 300,
        silence_duration_ms: 200,
      },
    },
  },

  "telnyx-stt-google-phone-call": {
    id: "telnyx-stt-google-phone-call",
    label: "Telnyx STT WS — Google phone_call (PCMU telco)",
    description: "Standalone Telnyx Speech-to-Text WebSocket using Google phone_call. Compatibility-tested for native PCMU/mulaw @ 8 kHz telco audio.",
    type: "telnyx-stt",
    telnyx: {
      // Each call leg streams its own inbound audio; outbound/both start a second stream on the agent leg.
      stream_track: "inbound_track",
      stream_codec: "PCMU",
    },
    telnyxStt: {
      enabled: true,
      transcription_tracks: "both",
      transcription_engine: "Google",
      model: "phone_call",
      language: "en",
      input_format: "mulaw",
      sample_rate: 8000,
      interim_results: true,
      supported_languages: telnyxSttLanguagesForModel("phone_call"),
    },
  },

  "telnyx-stt-google-latest-long": {
    id: "telnyx-stt-google-latest-long",
    label: "Telnyx STT WS — Google latest_long (PCMU telco)",
    description: "Standalone Telnyx Speech-to-Text WebSocket using Google latest_long. Compatibility-tested for native PCMU/mulaw @ 8 kHz telco audio.",
    type: "telnyx-stt",
    telnyx: {
      // Each call leg streams its own inbound audio; outbound/both start a second stream on the agent leg.
      stream_track: "inbound_track",
      stream_codec: "PCMU",
    },
    telnyxStt: {
      enabled: true,
      transcription_tracks: "both",
      transcription_engine: "Google",
      model: "latest_long",
      language: "en",
      input_format: "mulaw",
      sample_rate: 8000,
      interim_results: true,
      supported_languages: telnyxSttLanguagesForModel("latest_long"),
    },
  },

  "telnyx-stt-google-default": {
    id: "telnyx-stt-google-default",
    label: "Telnyx STT WS — Google default (PCMU telco)",
    description: "Standalone Telnyx Speech-to-Text WebSocket using Google default. Compatibility-tested for native PCMU/mulaw @ 8 kHz telco audio.",
    type: "telnyx-stt",
    telnyx: {
      // Each call leg streams its own inbound audio; outbound/both start a second stream on the agent leg.
      stream_track: "inbound_track",
      stream_codec: "PCMU",
    },
    telnyxStt: {
      enabled: true,
      transcription_tracks: "both",
      transcription_engine: "Google",
      model: "default",
      language: "en",
      input_format: "mulaw",
      sample_rate: 8000,
      interim_results: true,
      supported_languages: telnyxSttLanguagesForModel("default"),
    },
  },

  "telnyx-stt-xai-grok": {
    id: "telnyx-stt-xai-grok",
    label: "Telnyx STT WS — xAI Grok STT (PCMU telco)",
    description: "Standalone Telnyx Speech-to-Text WebSocket using xAI Grok STT. Compatibility-tested for native PCMU/mulaw @ 8 kHz telco audio.",
    type: "telnyx-stt",
    telnyx: {
      // Each call leg streams its own inbound audio; outbound/both start a second stream on the agent leg.
      stream_track: "inbound_track",
      stream_codec: "PCMU",
    },
    telnyxStt: {
      enabled: true,
      transcription_tracks: "both",
      transcription_engine: "xAI",
      model: "xai/grok-stt",
      language: "en",
      input_format: "mulaw",
      sample_rate: 8000,
      interim_results: true,
      supported_languages: telnyxSttLanguagesForModel("xai/grok-stt"),
    },
  },

  "telnyx-stt-deepgram-nova-2": {
    id: "telnyx-stt-deepgram-nova-2",
    label: "Telnyx STT WS — Deepgram Nova 2 (PCMU telco)",
    description: "Standalone Telnyx Speech-to-Text WebSocket using Deepgram Nova 2 with native PCMU/mulaw @ 8 kHz telco audio.",
    type: "telnyx-stt",
    telnyx: {
      // Each call leg streams its own inbound audio; outbound/both start a second stream on the agent leg.
      stream_track: "inbound_track",
      stream_codec: "PCMU",
    },
    telnyxStt: {
      enabled: true,
      transcription_tracks: "both",
      transcription_engine: "Deepgram",
      model: "deepgram/nova-2",
      languageNote: "Auto-detect supports fewer languages than the static list. For Polish, select Polish explicitly; automatic Polish recognition is not supported by this streaming mode.",
      language: "en",
      input_format: "mulaw",
      sample_rate: 8000,
      interim_results: true,
      supported_languages: telnyxSttLanguagesForModel("deepgram/nova-2"),
    },
  },

  "telnyx-stt-deepgram-nova-3": {
    id: "telnyx-stt-deepgram-nova-3",
    label: "Telnyx STT WS — Deepgram Nova 3 (PCMU telco)",
    description: "Standalone Telnyx Speech-to-Text WebSocket using Deepgram Nova 3 with native PCMU/mulaw @ 8 kHz telco audio.",
    type: "telnyx-stt",
    telnyx: {
      // Each call leg streams its own inbound audio; outbound/both start a second stream on the agent leg.
      stream_track: "inbound_track",
      stream_codec: "PCMU",
    },
    telnyxStt: {
      enabled: true,
      transcription_tracks: "both",
      transcription_engine: "Deepgram",
      model: "deepgram/nova-3",
      languageNote: "Auto-detect supports fewer languages than the static list. For Polish, select Polish explicitly; automatic Polish recognition is not supported by this streaming mode.",
      language: "en",
      input_format: "mulaw",
      sample_rate: 8000,
      interim_results: true,
      supported_languages: telnyxSttLanguagesForModel("deepgram/nova-3"),
    },
  },

  "telnyx-stt-deepgram-flux": {
    id: "telnyx-stt-deepgram-flux",
    label: "Telnyx STT WS — Deepgram Flux (PCMU telco)",
    description: "Standalone Telnyx Speech-to-Text WebSocket using Deepgram Flux with native PCMU/mulaw @ 8 kHz telco audio.",
    type: "telnyx-stt",
    telnyx: {
      // Each call leg streams its own inbound audio; outbound/both start a second stream on the agent leg.
      stream_track: "inbound_track",
      stream_codec: "PCMU",
    },
    telnyxStt: {
      enabled: true,
      transcription_tracks: "both",
      transcription_engine: "Deepgram",
      model: "deepgram/flux",
      languageNote: "Flux is English-only. Choose Flux Multilingual for automatic language detection. An agent profile language unsupported by Flux uses Nova 3 on the agent side.",
      language: "en",
      input_format: "mulaw",
      sample_rate: 8000,
      interim_results: true,
      supported_languages: telnyxSttLanguagesForModel("deepgram/flux"),
    },
  },

  "telnyx-stt-deepgram-flux-multi": {
    id: "telnyx-stt-deepgram-flux-multi",
    label: "Telnyx STT WS — Deepgram Flux Multilingual (PCMU telco)",
    description: "Flux Multilingual with automatic detection across English, Spanish, French, German, Hindi, Russian, Portuguese, Japanese, Italian and Dutch. Polish is not supported by this model.",
    type: "telnyx-stt",
    telnyx: { stream_track: "inbound_track", stream_codec: "PCMU" },
    telnyxStt: {
      enabled: true,
      transcription_tracks: "both",
      transcription_engine: "Deepgram",
      model: "deepgram/flux-multi",
      languageNote: "Automatic detection supports English, Spanish, French, German, Hindi, Russian, Portuguese, Japanese, Italian and Dutch. An agent profile language unsupported by Flux uses Nova 3 on the agent side.",
      language: "auto",
      input_format: "mulaw",
      sample_rate: 8000,
      interim_results: true,
      supported_languages: telnyxSttLanguagesForModel("deepgram/flux-multi"),
    },
  },

  "telnyx-stt-speechmatics-standard": {
    id: "telnyx-stt-speechmatics-standard",
    label: "Telnyx STT WS — Speechmatics standard (PCMU telco)",
    description: "Standalone Telnyx Speech-to-Text WebSocket using Speechmatics standard. Compatibility-tested for native PCMU/mulaw @ 8 kHz telco audio.",
    type: "telnyx-stt",
    telnyx: {
      // Each call leg streams its own inbound audio; outbound/both start a second stream on the agent leg.
      stream_track: "inbound_track",
      stream_codec: "PCMU",
    },
    telnyxStt: {
      enabled: true,
      transcription_tracks: "both",
      transcription_engine: "Speechmatics",
      model: "speechmatics/standard",
      language: "en",
      input_format: "mulaw",
      sample_rate: 8000,
      interim_results: true,
      endpointing: 300,
      supported_languages: telnyxSttLanguagesForModel("speechmatics/standard"),
    },
  },
};

/**
 * Get provider configuration by ID
 * @param {string} providerId - Provider ID (e.g., 'google-gemini', 'openai-realtime')
 * @returns {Object|null} Provider configuration or null if not found
 */
export function getProviderConfig(providerId) {
  return AI_STREAMING_PROVIDERS[providerId] || catalogStreamingProvider(providerId);
}

/**
 * Get Telnyx streaming configuration for a provider
 * @param {string} providerId - Provider ID
 * @returns {Object|null} Telnyx streaming configuration or null
 */
export function getTelnyxStreamingConfig(providerId) {
  const provider = getProviderConfig(providerId);
  return provider?.telnyx || null;
}

/**
 * Get list of all available providers
 * @returns {Array} Array of provider objects with id and label
 */
export function getAvailableProviders() {
  return Object.values(AI_STREAMING_PROVIDERS).map((provider) => ({
    id: provider.id,
    label: provider.label,
  }));
}

// Catalog-discovered models use the same standalone WebSocket transport as the
// built-in presets. The ID carries the engine and model through a saved flow.
const STREAM_ENGINE_NAMES = {parakeet:"Parakeet", telnyx:"Telnyx", deepgram:"Deepgram", assemblyai:"AssemblyAI", speechmatics:"Speechmatics", xai:"xAI", soniox:"Soniox", nvidia:"Parakeet", "omi-health":"Parakeet", openai:"Telnyx", humain:"Humain", cohere:"Cohere", reson8:"Reson8", google:"Google"};

function catalogStreamingProvider(id, languages = []) {
  const match = /^telnyx-stt-live:([a-z0-9-]+):([a-z0-9_./-]+)$/i.exec(id || "");
  if (!match) return null;
  const [, provider, model] = match;
  const language = languages.includes("en") ? "en" : (languages[0] || "en");
  return {id, type:"telnyx-stt", label:model, telnyx:{stream_track:"inbound_track",stream_codec:"PCMU"},
    telnyxStt:{enabled:true, transcription_tracks:"both", transcription_engine:STREAM_ENGINE_NAMES[provider] || provider.charAt(0).toUpperCase() + provider.slice(1),
      model, language, supported_languages:uniqueLanguageOptions(languages), input_format:"linear16", sample_rate:16000}};
}

export function streamingProvidersFromCatalog(models, savedId) {
  const providers = {...AI_STREAMING_PROVIDERS};
  const saved = savedId && !providers[savedId] && catalogStreamingProvider(savedId);
  if (saved) providers[savedId] = saved;
  const presets = Object.values(providers).filter(p => p.type === "telnyx-stt");
  for (const preset of presets) {
    if (preset.id !== savedId) delete providers[preset.id];
  }
  for (const item of models || []) {
    const preset = presets.find(p => p.telnyxStt.model === item.id);
    if (preset) {
      const aliases = preset.telnyxStt.supported_languages.filter(o => ["multi","auto_detect","auto"].includes(o.value)).map(o => o.value);
      providers[preset.id] = {...preset, telnyxStt:{...preset.telnyxStt, supported_languages:uniqueLanguageOptions([...item.languages,...aliases])}};
    } else {
      const id = `telnyx-stt-live:${item.provider}:${item.id}`;
      const provider = catalogStreamingProvider(id, item.languages);
      if (provider) providers[id] = provider;
    }
  }
  return providers;
}
