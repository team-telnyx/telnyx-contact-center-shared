import { withPermission } from "@/lib/authz/guard";
import { voiceSampleText } from "@/lib/agent-assist/translation-voice-preview.mjs";
import { realtimePreviewOptions, realtimeVoiceSample } from "@/lib/speech/realtime-preview.mjs";

export const runtime = "nodejs";

async function preview(request) {
  const body = await request.json().catch(() => null);
  const options = body && realtimePreviewOptions(body);
  if (!options) return Response.json({error:"Invalid realtime voice or language"}, {status:400});
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(35_000)]);
  try {
    const text = await voiceSampleText(options.language);
    const audio = await realtimeVoiceSample(options, text, signal);
    return new Response(audio, {headers:{"Content-Type":"audio/wav", "Cache-Control":"private, no-store"}});
  } catch (error) {
    return Response.json({error: "Realtime voice preview unavailable"}, {status:signal.aborted ? 504 : error.status || 502});
  }
}

export const POST = withPermission("telephony_tools:use", preview, {route:"/api/tts/realtime-preview"});
