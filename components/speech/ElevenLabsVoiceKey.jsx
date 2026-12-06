"use client";

import { useEffect, useMemo, useState } from "react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { SpeechSecretSelect } from "./SpeechSecretSelect";

export function useElevenLabsAccess(active, ref) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const request = useMemo(() => active && ref ? {ref, attempt} : null, [active, ref, attempt]);
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    async function verify() {
      try {
        const response = await fetch("/api/tts/elevenlabs", {method:"POST", signal:controller.signal,
          headers:{"Content-Type":"application/json"}, body:JSON.stringify({ref:request.ref})});
        const data = await response.json();
        if (controller.signal.aborted) return;
        setResult({request, providers:data.providers, status:response.ok ? "valid" : response.status === 422 ? "invalid" : "error"});
      } catch {
        if (!controller.signal.aborted) setResult({request, status:"error"});
      }
    }
    verify();
    return () => controller.abort();
  }, [request]);
  const current = request && result?.request === request ? result : null;
  return {providers:current?.providers, status:current?.status || (ref ? "checking" : "missing"), retry:() => setAttempt(n => n + 1)};
}

export function ElevenLabsVoiceKey({value, onChange, access, defaultRef, disabled}) {
  const tUi = useUiText();
  return <fieldset disabled={disabled} className="col-span-full min-w-0 space-y-1.5">
    <legend className="mb-1 text-sm font-medium">{tUi("ElevenLabs API Key Reference")}</legend>
    <SpeechSecretSelect value={value} onChange={onChange} defaultRef={defaultRef} bearerOnly
      placeholder={tUi("Select API key reference…")} emptyLabel={tUi("No API keys found")} />
    {access.status === "checking" && <p role="status" className="text-xs text-muted-foreground">{tUi("Checking API key…")}</p>}
    {access.status === "invalid" && <p role="alert" className="text-sm text-destructive">{tUi("Wrong API key")}</p>}
    {access.status === "error" && <p role="alert" className="text-sm text-destructive">{tUi("Could not verify API key")} <button type="button" className="underline" onClick={access.retry}>{tUi("Retry")}</button></p>}
  </fieldset>;
}
