import { sampleLanguages } from "@/lib/agent-assist/translation-voice-preview.mjs";
import { openAiRealtimeCatalog } from "@/lib/speech/openai-realtime-catalog.mjs";
import { normalizeCatalogVoice, groupCatalogVoices, voiceAvailableForUsage } from "@/lib/speech/voice-catalog.mjs";
import { NextResponse } from "next/server";
import { buildTelnyxV2Url } from "@/lib/telnyx";
import { adminRuntimeLogger, contactCenterRuntimeLogger, platformApiLogger, platformDbLogger, runtimePayload, voiceRuntimeLogger } from "@/lib/runtime-logging.mjs";

import { withPermission } from "@/lib/authz/guard";
export const dynamic = "force-dynamic";

async function GET_handler(request) {
  try {
    const apiKey = process.env.TELNYX_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { ok: false, error: "Missing TELNYX_API_KEY" },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    const url = new URL(request.url);
    const provider = url.searchParams.get("provider");
    const elevenLabsRef =
      url.searchParams.get("elevenlabs_api_key_ref") ||
      process.env.ELEVENLABS_API_KEY_REF ||
      null;

    const sp = new URLSearchParams();
    if (provider) sp.set("provider", provider);
    if (elevenLabsRef) sp.set("elevenlabs_api_key_ref", elevenLabsRef);

    const loadVoices = () => fetch(buildTelnyxV2Url(`/text-to-speech/voices?${sp}`), {
      headers: {Authorization: `Bearer ${apiKey}`}, cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(20000)]),
    });
    let res = await loadVoices();
    // Keep other providers available if the configured default ElevenLabs key expires.
    if (!res.ok && !provider && elevenLabsRef && [400, 401, 403, 422].includes(res.status)) {
      sp.delete("elevenlabs_api_key_ref");
      res = await loadVoices();
    }
    if (!res.ok) return NextResponse.json({ok:false, error:"Could not load voices."}, {status:502});

    const data = await res.json();
    const voices = Array.isArray(data?.voices) ? data.voices : [];

    const usage = url.searchParams.get("usage");
    const realtime = usage === "openai-realtime" ? await openAiRealtimeCatalog() : null;
    const available = voices.filter(voice => voiceAvailableForUsage(voice, usage, realtime?.voices));
    const providers = groupCatalogVoices(available.map(voice => {
      const normalized = normalizeCatalogVoice(voice);
      // Telnyx lists the native locale only. A direct Realtime session can speak
      // each localized sample with the same voice.
      if (realtime) normalized.languages = [...new Set([...normalized.languages, ...sampleLanguages])];
      return normalized;
    }));

    // Include ElevenLabs API key ref if configured
    const elevenLabsApiKeyRef = process.env.ELEVENLABS_API_KEY_REF || null;

    return NextResponse.json(
      { ok: true, providers, total: available.length, elevenLabsApiKeyRef, ...(realtime && {transcriptionModels:realtime.transcriptionModels}) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    platformApiLogger.error("runtime_error", { ...runtimePayload({ error: typeof error !== "undefined" ? error : typeof err !== "undefined" ? err : undefined, status: typeof status !== "undefined" ? status : undefined }) });
    return NextResponse.json(
      { ok: false, error: err?.message || String(err) },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

// Phase 0 hardening: every export goes through the permission guard (the internal documentation).
export const GET = withPermission("telephony_tools:use", GET_handler, { route: "/api/tts/voices" });
