"use client";

import { useEffect, useRef, useState } from "react";
import { Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUiText } from "@/components/i18n/use-ui-text";

export function SpeechVoicePreview({voice, language, voiceApiKeyRef, disabled, issue, realtimeProvider, realtimeModel}) {
  const tUi = useUiText();
  const player = useRef(null);
  const [state, setState] = useState("idle");
  function stop() {
    const current = player.current;
    if (!current) return;
    player.current = null;
    current.controller.abort();
    current.audio?.pause();
    if (current.url) URL.revokeObjectURL(current.url);
  }
  useEffect(() => stop, []);
  async function play() {
    if (player.current) { stop(); setState("idle"); return; }
    const current = {controller: new AbortController()};
    player.current = current;
    setState("loading");
    try {
      const endpoint = realtimeProvider ? "/api/tts/realtime-preview" : "/api/agent-assist/translation-voices";
      const sample = realtimeProvider ? {provider:realtimeProvider, voice, language, model:realtimeModel} : {voice, language, voice_api_key_ref:voiceApiKeyRef};
      const response = await fetch(endpoint, {method:"POST", signal:current.controller.signal,
        headers:{"Content-Type":"application/json"}, body:JSON.stringify(sample)});
      if (!response.ok) throw Error();
      const blob = await response.blob();
      if (player.current !== current) return;
      current.url = URL.createObjectURL(blob);
      current.audio = new Audio(current.url);
      current.audio.onended = () => { if (player.current === current) { stop(); setState("idle"); } };
      current.audio.onerror = () => { if (player.current === current) { stop(); setState("error"); } };
      await current.audio.play();
      if (player.current === current) setState("playing");
    } catch {
      if (player.current === current) { stop(); setState("error"); }
    }
  }
  const active = state === "loading" || state === "playing";
  const label = active ? tUi("Stop") : tUi("Test Voice");
  return <><Button type="button" size="icon" className="size-9 shrink-0" aria-label={label} title={issue || label} variant="outline" disabled={disabled || !voice || Boolean(issue)} onClick={play} aria-busy={state === "loading"}>
    {active ? <Square/> : <Play/>}
  </Button>{state === "error" && <p role="alert" className="col-span-full text-sm text-destructive">{tUi("Preview failed")}</p>}</>;
}
