"use client";

import { useUiText } from "@/components/i18n/use-ui-text";
import { useElevenLabsAccess } from "@/components/speech/ElevenLabsVoiceKey";
import { Skeleton } from "@/components/ui/skeleton";
import { parseVoiceString } from "@/lib/speech/voice-catalog.mjs";

function resolveVoice(voice, providers) {
  const { provider, model, voiceName } = parseVoiceString(voice, providers);
  const selectedProvider = providers.find(entry => entry.id === provider);
  const selectedModel = selectedProvider?.models.find(entry => entry.id === model);
  const selectedVoice = selectedModel?.voices.find(entry => entry.id === voiceName);
  return {
    name: selectedVoice?.name,
    provider: selectedProvider?.name || (voice?.includes(".") ? provider : ""),
    model: selectedModel?.name || model,
  };
}

export default function AssistantVoiceSummary({ voice, voiceApiKeyRef, catalog }) {
  const tUi = useUiText();
  const publicVoice = resolveVoice(voice, catalog.providers);
  const needsPrivateCatalog = !catalog.loading && !publicVoice.name &&
    /^ElevenLabs\./i.test(voice) && Boolean(voiceApiKeyRef);
  const privateCatalog = useElevenLabsAccess(needsPrivateCatalog, voiceApiKeyRef);
  if (!voice) return tUi("Not configured");
  if (catalog.loading || (needsPrivateCatalog && privateCatalog.status === "checking")) {
    return <Skeleton className="h-5 w-28" aria-label={tUi("Loading voices")} />;
  }

  const selected = privateCatalog.providers ? resolveVoice(voice, privateCatalog.providers) : publicVoice;
  const details = [selected.provider, selected.model].filter(Boolean).join(" · ");
  const name = selected.name || (/^\{\{.*\}\}$/.test(voice) ? voice : tUi("Voice name unavailable"));
  return (
    <span className="block min-w-0" title={voice}>
      <span className="block break-words">{name}</span>
      {details && <span className="block text-xs font-normal text-muted-foreground">{details}</span>}
    </span>
  );
}
