"use client";
import { TtsCatalogFields, useTtsCatalog } from "@/components/speech/TtsCatalogFields";

function normalizeLanguage(value) {
  const match = String(value || "").replace(/_/g, "-").match(/^([a-zA-Z]{2,3})-([a-zA-Z]{2}|\d{3})$/);
  return match ? `${match[1].toLowerCase()}-${match[2].toUpperCase()}` : "";
}

export function CompactTtsVoiceSelector({
  value,
  language = "",
  onVoiceApiKeyRefChange,
  voiceApiKeyRef = "",
  providerModelFullWidth = false,
  onChange = () => {},
}) {
  const catalog = useTtsCatalog();
  return <TtsCatalogFields catalog={catalog} value={value} initialLanguage={language}
    voiceApiKeyRef={voiceApiKeyRef} onVoiceApiKeyRefChange={onVoiceApiKeyRefChange}
    className={providerModelFullWidth ? "grid gap-2" : "grid gap-2 sm:grid-cols-2"}
    onChange={(voice, filter, ref) => onChange({voice:voice.id, voiceApiKeyRef:ref, language:normalizeLanguage(filter) || normalizeLanguage(voice.language) || filter || language})} />;
}
