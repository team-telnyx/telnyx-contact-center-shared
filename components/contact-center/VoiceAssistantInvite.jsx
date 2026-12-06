"use client";
import { useEffect, useRef, useState } from "react";
import { Bot, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { useUiText } from "@/components/i18n/use-ui-text";
import { voiceFetch, subscribeVoiceEndpoints, voiceEndpointRegistration, refreshVoiceEndpoints } from "@/lib/telephony/endpoint-client";

export function VoiceAssistantInvite({ interactionId }) {
  return <VoiceAssistantInviteSession key={interactionId} interactionId={interactionId} />;
}

function VoiceAssistantInviteSession({ interactionId }) {
  const tUi = useUiText();
  const [state, setState] = useState(null), [error, setError] = useState(null), [readError, setReadError] = useState(null);
  const [busy, setBusy] = useState(false), [selected, setSelected] = useState(""), [controlReady, setControlReady] = useState(false);
  const requestRef = useRef(null), refreshRef = useRef(null), inFlight = useRef(false), controlVerified = useRef(false);
  const endpoint = `/api/contact-center/interactions/${encodeURIComponent(interactionId)}/assistant`;
  useEffect(() => {
    let abort, disposed = false, revision = 0, deviceSignature;
    const invalidate = () => { controlVerified.current = false; setControlReady(false); };
    const cancelRead = () => { revision++; abort?.abort(); abort = null; };
    async function refresh(force = false) {
      if (disposed || inFlight.current || (abort && !force)) return;
      cancelRead();
      const version = revision, controller = new AbortController(); abort = controller;
      try {
        const response = await voiceFetch(endpoint, { signal: controller.signal, cache: "no-store" });
        const data = await response.json(); if (!response.ok) throw new Error(data.error);
        if (disposed || version !== revision) return;
        setState(data); setReadError(null);
        if (data.invite?.id === requestRef.current?.requestId && ["ended", "failed"].includes(data.invite?.state)) requestRef.current = null;
        controlVerified.current = true; setControlReady(true);
        if (!data.deviceControl?.canControl) setError(null);
        if (data.deviceControl?.reason === "stale_generation") await refreshVoiceEndpoints();
      } catch (error) {
        if (!disposed && version === revision) { invalidate(); setReadError(error.message); }
      } finally { if (version === revision) abort = null; }
    }
    refreshRef.current = { refresh, invalidate, cancelRead };
    const unsubscribe = subscribeVoiceEndpoints(value => {
      const signature = JSON.stringify([value?.endpointId, value?.generation, voiceEndpointRegistration()?.token]);
      if (signature === deviceSignature) return;
      deviceSignature = signature; invalidate(); cancelRead(); void refresh(true);
    });
    const onChanged = () => { void refresh(true); };
    window.addEventListener("contact-center:acd-state", onChanged);
    const timer = setInterval(refresh, 2500);
    return () => {
      disposed = true; cancelRead(); clearInterval(timer); unsubscribe();
      window.removeEventListener("contact-center:acd-state", onChanged);
      refreshRef.current = null; controlVerified.current = false;
    };
  }, [endpoint]);
  const invite = state?.invite;
  const live = invite && !["ended", "failed"].includes(invite.state);
  const canControl = controlReady && state?.deviceControl?.canControl === true;
  const validSelection = state?.assistants?.some(item => item.id === selected && !item.unavailable);
  async function act(action) {
    if (inFlight.current || !controlVerified.current || !canControl
      || (action === "invite" ? !state.enabled || live || !validSelection : !live || invite.stopping)) return;
    const scope = refreshRef.current;
    inFlight.current = true; scope.cancelRead();
    setBusy(true); setError(null);
    try {
      if (action === "invite" && (!requestRef.current || requestRef.current.assistantId !== selected)) requestRef.current = { assistantId: selected, requestId: crypto.randomUUID() };
      const response = await voiceFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action === "invite" ? { action, ...requestRef.current } : { action, inviteId: state.invite.id }) });
      const data = await response.json();
      if (refreshRef.current !== scope) return;
      if (!response.ok) {
        if (data.details?.code === "VOICE_CONTROL_UNAVAILABLE") {
          scope.invalidate(); setState(previous => ({ ...previous, deviceControl: data.details.deviceControl }));
          await refreshVoiceEndpoints();
          return;
        }
        throw new Error(data.error);
      }
      setState(previous => ({ ...previous, invite: data.invite })); requestRef.current = null;
    } catch (error) { if (refreshRef.current === scope) setError(error.message); }
    finally {
      if (refreshRef.current === scope) {
        inFlight.current = false; setBusy(false); scope.invalidate(); void scope.refresh(true);
      }
    }
  }
  if (!state && !readError) return <Skeleton data-testid="voice-assistant-loading" className="h-9 w-64" />;
  if (state && !state.enabled && !state.invite) return null;
  const device = state?.deviceControl;
  const controlMessage = !controlReady || device?.reason === "stale_generation" ? tUi("Updating call controls…")
    : device?.label ? tUi("This call is controlled on {value0}. Invite or remove the assistant on that device.", { value0: device.label })
    : tUi("Choose a call device to manage the assistant.");
  return <div className="space-y-1" data-help-id="agent.assistant-invite" data-testid="voice-assistant-invite" data-assistant-state={invite?.state || "idle"}>
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <Bot className="h-4 w-4" /><span>{tUi("AI assistant")}</span>
      {live ? <>
        <span className="max-w-48 truncate">{invite.name}</span>
        <span className="text-xs text-muted-foreground">{invite.stopping ? tUi("Disconnecting…") : invite.state === "active" ? tUi("Active") : tUi("Connecting…")}</span>
        <Button data-testid="voice-assistant-remove" size="sm" variant="outline" disabled={!canControl || busy || invite.stopping} onClick={() => act("remove")}><X className="h-4 w-4" />{tUi("Remove assistant")}</Button>
      </> : state?.enabled && <>
        <Select value={selected} onValueChange={value => { setSelected(value); requestRef.current = null; }} disabled={!canControl || busy}>
          <SelectTrigger data-testid="voice-assistant-select" className="h-8 w-56"><SelectValue placeholder={tUi("Choose an assistant")} /></SelectTrigger>
          <SelectContent>{state.assistants.map(item => <SelectItem data-assistant-id={item.id} key={item.id} value={item.id} disabled={item.unavailable}>{item.name}</SelectItem>)}</SelectContent>
        </Select>
        <Button data-testid="voice-assistant-join" size="sm" variant="outline" disabled={!canControl || busy || !validSelection} onClick={() => act("invite")}><UserPlus className="h-4 w-4" />{tUi("Invite assistant")}</Button>
      </>}
    </div>
    {state && !canControl && !readError && <p role="status" data-testid="voice-assistant-device" className="text-xs text-muted-foreground">{controlMessage}</p>}
    {(readError || error || invite?.error) && <p role="alert" className="text-xs text-destructive">{readError || error || invite.error}</p>}
  </div>;
}
