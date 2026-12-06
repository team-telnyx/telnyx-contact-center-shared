import { withPermission } from "@/lib/authz/guard";
import { elevenLabsVoices, permittedVoiceKey } from "@/lib/speech/elevenlabs-catalog.mjs";
import { groupCatalogVoices } from "@/lib/speech/voice-catalog.mjs";

export const POST = withPermission("authenticated", async (request, context, authz) => {
  const {ref} = await request.json().catch(() => ({}));
  if (!permittedVoiceKey(ref, authz.user, authz.can("secrets:read"))) return Response.json({error:"Forbidden"}, {status:403});
  try {
    const voices = await elevenLabsVoices(ref, AbortSignal.any([request.signal, AbortSignal.timeout(20000)]));
    return Response.json({providers:groupCatalogVoices(voices)}, {headers:{"Cache-Control":"no-store"}});
  } catch (error) {
    return Response.json({error:error.status ? error.message : "Could not verify API key"}, {status:error.status || 502});
  }
}, {route:"/api/tts/elevenlabs"});
