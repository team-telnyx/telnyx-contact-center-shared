"use client";

import { useUiText } from "@/components/i18n/use-ui-text";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { widgetVoiceConnectionType, withWidgetVoiceConnectionType } from "@/lib/widgets/voice-connection.mjs";

export function TelnyxAvatarNotice({ voice }) {
  const tUi = useUiText();
  if (widgetVoiceConnectionType(voice) !== "telnyx-avatar") return null;
  return <p role="note" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs leading-relaxed">
    {tUi("Telnyx avatar conversations do not support telephone transfers, SIP handoff, DTMF or Keep assistant on call. The Web Calls media region does not apply. For SIP transfer, select Standard WebRTC in Voice.")}
  </p>;
}

export default function VoiceConnectionSettings({ voice, onChange }) {
  const tUi = useUiText();
  const type = widgetVoiceConnectionType(voice);
  return <section className="space-y-3" aria-label={tUi("Voice connection")}>
    <h3 className="text-sm font-semibold">{tUi("Voice connection")}</h3>
    <div className="grid gap-1.5">
      <Label htmlFor="widget-voice-connection-type">{tUi("Connection type")}</Label>
      <Select value={type} onValueChange={value => onChange(withWidgetVoiceConnectionType(voice, value))}>
        <SelectTrigger id="widget-voice-connection-type" className="h-9 w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="webrtc">{tUi("Standard WebRTC · SIP transfer")}</SelectItem>
          <SelectItem value="telnyx-avatar">{tUi("Telnyx avatar conversation")}</SelectItem>
        </SelectContent>
      </Select>
    </div>
    {type === "webrtc" ? <p className="text-xs leading-relaxed text-muted-foreground">
      {tUi("Starts a telephone WebRTC call to the selected AI assistant. Enable unauthenticated web calls in the assistant's Widget settings. To transfer to a Contact Center SIP URI, configure the assistant's Transfer tool; choosing this mode does not create a transfer destination.")}
    </p> : <>
      <p className="text-xs leading-relaxed text-muted-foreground">{tUi("Uses the Telnyx avatar conversation connection. Choose the avatar and background in Avatars. Requires a Telnyx voice and the assistant's main version; unauthenticated web calls are not required.")}</p>
      <TelnyxAvatarNotice voice={voice} />
    </>}
  </section>;
}
