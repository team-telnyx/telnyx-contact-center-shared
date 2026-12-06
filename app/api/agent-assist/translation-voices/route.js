import { permittedVoiceKey } from "@/lib/speech/elevenlabs-catalog.mjs";
import { previewTranslationVoice } from "@/lib/agent-assist/translation-voice-preview.mjs";
import { withPermission } from "@/lib/authz/guard";
import { translationVoiceCatalog, voicesForLanguage } from "@/lib/agent-assist/translation-voices.mjs";

async function GET_handler(request) {
  const language = new URL(request.url).searchParams.get("language");
  if (!language) return Response.json({error: "Language required"}, {status:400});
  try {
    return Response.json({defaultRef:process.env.ELEVENLABS_API_KEY_REF || null, voices: voicesForLanguage(await translationVoiceCatalog(), language)});
  } catch {
    return Response.json({error: "Unable to load voices"}, {status:502});
  }
}
export const GET = withPermission("authenticated", GET_handler, {route: "/api/agent-assist/translation-voices"});

async function POST_handler(request, context, authz) {
  const {voice, language, voice_api_key_ref: ref} = await request.json().catch(() => ({}));
  if (!permittedVoiceKey(ref, authz.user, authz.can("secrets:read"))) return Response.json({error:"Forbidden"}, {status:403});
  try {
    const catalog = await translationVoiceCatalog(/^elevenlabs\./i.test(voice) ? ref : undefined);
    const exact = catalog.find(v => v.id === voice);
    const selected = voicesForLanguage(exact ? [exact] : [], language)[0] ||
      (exact && !exact.languages?.length ? {...exact, language} : null);
    if (!selected) return Response.json({error:"Voice unavailable for this language"}, {status:400});
    const audio = await previewTranslationVoice(selected, request.signal, ref);
    const type = audio.headers.get("content-type") || "";
    if (!audio.ok || !type.startsWith("audio/")) return Response.json({error:"Voice preview unavailable"}, {status:502});
    const sample = await audio.arrayBuffer();
    if (!sample.byteLength) return Response.json({error:"Voice preview unavailable"}, {status:502});
    return new Response(sample, {headers: {"Content-Type": type, "Cache-Control":"private, no-store"}});
  } catch {
    return Response.json({error:"Voice preview unavailable"}, {status:502});
  }
}
export const POST = withPermission("authenticated", POST_handler, {route: "/api/agent-assist/translation-voices"});
