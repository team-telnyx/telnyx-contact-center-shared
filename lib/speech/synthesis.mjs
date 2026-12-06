import { buildTelnyxV2Url } from "../telnyx.js";

export async function synthesizeVoice(voice, text, signal, ref) {
  const payload = {voice: voice.id, text, language: voice.language};
  if (voice.provider === "ElevenLabs") payload.voice_settings = {api_key_ref: ref || process.env.ELEVENLABS_API_KEY_REF};
  if (voice.provider === "XAI" || voice.provider === "Soniox") payload.voice_settings = {language: voice.language};
  const response = await fetch(buildTelnyxV2Url("/text-to-speech/speech"), {
    method: "POST", signal, cache: "no-store",
    headers: {Authorization: `Bearer ${process.env.TELNYX_API_KEY}`, "Content-Type": "application/json"},
    body: JSON.stringify(payload),
  });
  const type = response.headers.get("content-type") || "";
  if (!response.ok || !type.startsWith("audio/")) throw Error(`Voice synthesis failed (HTTP ${response.status})`);
  if (voice.provider?.toLowerCase() !== "humain" || !type.startsWith("audio/pcm")) return response;

  // Humain returns mono 24 kHz signed PCM16. Browsers and playback_start accept a WAV container.
  return new Response(pcm16ToWav(Buffer.from(await response.arrayBuffer())), {headers: {"Content-Type": "audio/wav"}});
}

export function pcm16ToWav(pcm) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24000, 24);
  header.writeUInt32LE(48000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
