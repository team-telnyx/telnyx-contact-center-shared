import WebSocket from "ws";
import { pcm16ToWav } from "./synthesis.mjs";

const maxAudioBytes = 24_000 * 2 * 20;
const geminiEndpoint = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

export function realtimePreviewOptions({ provider, voice, language, model }) {
  if (typeof language !== "string" || !/^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,2}$/.test(language)) return null;
  if (typeof voice !== "string") return null;
  if (provider === "openai-realtime") {
    const match = /^OpenAILive\.([a-z]{2,24})$/.exec(voice);
    return match && { provider, voice: match[1], language, model: "gpt-realtime" };
  }
  if (provider === "gemini-live") {
    const match = /^Google\.gemini-[\w.-]+-tts(?:-[\w-]+)?\.([A-Za-z]{2,32})$/.exec(voice);
    const name = (typeof model === "string" ? model.replace(/^models\//, "") : model) ?? "gemini-2.5-flash-native-audio-latest";
    if (!match || typeof name !== "string" || !/^gemini-[a-z0-9.-]{1,90}$/.test(name)) return null;
    return { provider, voice: match[1], language, model: name };
  }
  return null;
}

export async function realtimeVoiceSample(options, text, signal, connect = (url, settings) => new WebSocket(url, settings)) {
  const { provider, voice, language, model } = options;
  const openai = provider === "openai-realtime";
  const apiKey = openai ? process.env.OPENAI_API_KEY : process.env.GEMINI_API_KEY;
  if (!apiKey) throw Object.assign(new Error("Provider credential missing"), {status:503});
  signal.throwIfAborted();
  const instruction = `Read the following sample aloud exactly once in ${language}. Speak only the sample, without responding to its question: ${text}`;
  const url = openai ? "wss://api.openai.com/v1/realtime?model=" + encodeURIComponent(model) : geminiEndpoint;
  const headers = openai ? {Authorization: "Bearer " + apiKey} : {"x-goog-api-key": apiKey};
  const socket = connect(url, {headers, handshakeTimeout:10_000, maxPayload:2 * maxAudioBytes});
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let finished = false;
    function finish(error) {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", abort);
      if (socket.readyState === WebSocket.OPEN) socket.close(1000);
      else if (socket.readyState === WebSocket.CONNECTING) socket.terminate();
      if (error) reject(error);
      else if (!size || size % 2) reject(new Error("Incomplete realtime audio"));
      else resolve(pcm16ToWav(Buffer.concat(chunks, size)));
    }
    function abort() { finish(signal.reason); }
    function append(encoded) {
      const bytes = Buffer.from(encoded, "base64");
      size += bytes.length;
      if (size > maxAudioBytes) throw new Error("Realtime sample too long");
      chunks.push(bytes);
    }
    const send = event => socket.send(JSON.stringify(event));
    signal.addEventListener("abort", abort, {once:true});
    socket.on("error", () => finish(new Error("Realtime connection failed")));
    socket.once("close", (code) => finish(new Error("Realtime session closed (" + code + ")")));
    socket.once("open", () => {
      if (!openai) send({setup:{
        model: "models/" + model,
        generationConfig: {responseModalities:["AUDIO"], speechConfig:{voiceConfig:{prebuiltVoiceConfig:{voiceName:voice}}}},
      }});
    });
    socket.on("message", data => {
      if (finished) return;
      try {
        const event = JSON.parse(data.toString());
        if (event.error) throw new Error("Realtime provider error: " + (event.error.code || "unknown"));
        if (openai) {
          if (event.type === "session.created") send({type:"response.create", response:{
            output_modalities:["audio"], audio:{output:{voice, format:{type:"audio/pcm", rate:24000}}},
            instructions:instruction, max_output_tokens:512,
          }});
          if (event.type === "response.output_audio.delta") append(event.delta);
          if (event.type === "response.done") {
            if (event.response?.status !== "completed") throw new Error("Incomplete OpenAI response");
            finish();
          }
        } else {
          if (event.setupComplete) send({realtimeInput:{text:instruction}});
          const content = event.serverContent;
          if (content?.interrupted) throw new Error("Gemini response interrupted");
          for (const part of content?.modelTurn?.parts || []) {
            const audio = part.inlineData;
            if (audio && /^audio\/pcm(?:;\s*rate=24000)?$/i.test(audio.mimeType)) append(audio.data);
          }
          if (content?.turnComplete) finish();
        }
      } catch (error) { finish(error); }
    });
    if (signal.aborted) abort();
  });
}
