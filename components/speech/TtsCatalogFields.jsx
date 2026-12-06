"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { SpeechVoicePreview } from "./SpeechVoicePreview";
import { ElevenLabsVoiceKey, useElevenLabsAccess } from "./ElevenLabsVoiceKey";
import { SpeechCatalogSelect } from "./SpeechCatalogSelect";
import { SpeechLanguageSelect } from "./SpeechLanguageSelect";
import { catalogLanguageOptions, filterVoiceCatalog, parseVoiceString, standaloneVoiceIssue, voiceOptions } from "@/lib/speech/voice-catalog.mjs";

const EMPTY = [];

export function useTtsCatalog(usage = "standalone", enabled = true) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/tts/voices?usage=" + encodeURIComponent(usage), {signal: controller.signal});
        const data = await response.json();
        if (!response.ok || !data.ok || !Array.isArray(data.providers)) throw Error();
        if (!controller.signal.aborted) setResult({usage, ...data});
      } catch {
        if (!controller.signal.aborted) setResult({usage, error: true});
      }
    }
    load();
    return () => controller.abort();
  }, [usage, enabled, attempt]);
  const current = result?.usage === usage ? result : null;
  return {usage, providers: current?.providers || EMPTY, loading: enabled && !current, error: current?.error,
    elevenLabsApiKeyRef: current?.elevenLabsApiKeyRef, transcriptionModels:current?.transcriptionModels || EMPTY,
    retry: () => { setResult(null); setAttempt(n => n + 1); }};
}

function options(items) {
  return items.map(item => ({value: item.id, label: item.name || item.id}));
}

export function TtsCatalogFields({catalog, value, onChange, disabled, className, idPrefix, voiceApiKeyRef, onVoiceApiKeyRefChange, onValidityChange, trailing, initialLanguage = "", showGender, onLanguageChange}) {
  const tUi = useUiText();
  const unique = useId();
  const id = idPrefix || unique;
  const [language, setLanguage] = useState(initialLanguage);
  const [gender, setGender] = useState("");
  const {loading, error, retry} = catalog;
  const [setup, setSetup] = useState(false);
  const needsKey = /^elevenlabs\./i.test(value);
  const ref = voiceApiKeyRef || catalog.elevenLabsApiKeyRef || "";
  const supportsElevenLabs = ["standalone", "ai_assistant"].includes(catalog.usage);
  const access = useElevenLabsAccess(supportsElevenLabs && (needsKey || setup || Boolean(voiceApiKeyRef)), ref);
  const providers = useMemo(() => access.providers
    ? [...catalog.providers.filter(p => p.id !== "ElevenLabs"), ...access.providers] : catalog.providers, [access.providers, catalog.providers]);
  const languages = useMemo(() => catalogLanguageOptions(providers, tUi.locale), [providers, tUi.locale]);
  const languageCatalog = useMemo(() => filterVoiceCatalog(providers, language), [providers, language]);
  const genders = useMemo(() => [...new Set(languageCatalog.flatMap(p => p.models.flatMap(m => m.voices.map(v => v.gender?.toLowerCase()))).filter(Boolean))], [languageCatalog]);
  const filtered = useMemo(() => gender ? filterVoiceCatalog(languageCatalog, "", gender) : languageCatalog, [languageCatalog, gender]);
  const saved = parseVoiceString(value, filtered);
  const provider = filtered.find(p => p.id === saved.provider);
  const model = provider?.models.find(m => m.id === saved.model);

  const selected = model?.voices.find(v => v.id === saved.voiceName);
  const valid = Boolean(selected) && (!needsKey || access.status === "valid");
  useEffect(() => { onValidityChange?.(valid); }, [valid, onValidityChange]);

  function choose(voice, nextLanguage = language) {
    if (voice) onChange(voice, nextLanguage, voice.provider === "ElevenLabs" ? ref : "");
  }
  function selectMatch(choices, nextLanguage) {
    const nextProvider = choices.find(p => p.id === saved.provider) || choices[0];
    const nextModel = nextProvider?.models.find(m => m.id === saved.model) || nextProvider?.models[0];
    choose(nextModel?.voices.find(v => v.id === value) || nextModel?.voices[0], nextLanguage);
  }

  if (error) return <div role="alert" className="space-y-2 text-sm text-destructive">
    {tUi("Could not load voices.")} {retry && <Button type="button" variant="outline" size="sm" onClick={retry}>{tUi("Retry")}</Button>}
  </div>;
  return <div className={className || "grid min-w-0 gap-3"}>
    <div className="col-span-full min-w-0 space-y-1.5">
      <Label htmlFor={id + "-language"}>{tUi("Language Filter")}</Label>
      {loading ? <Skeleton className="h-9 w-full" /> : <SpeechLanguageSelect id={id + "-language"} label={tUi("Language Filter")}
        value={language} options={languages} disabled={disabled}
        modes={[{value:"", label:tUi("Any"), triggerLabel:tUi("All languages")}]} onChange={next => {
          setLanguage(next);
          setGender("");
          selectMatch(filterVoiceCatalog(providers, next), next);
          onLanguageChange?.(next);
        }} />}
    </div>
    <SpeechCatalogSelect id={id+"-provider"} label={tUi("Provider")} loading={loading} disabled={disabled}
      value={provider?.id} options={options(filtered)} onChange={p => choose(filtered.find(item => item.id === p)?.models[0]?.voices[0])} />
    <SpeechCatalogSelect id={id+"-model"} label={tUi("Model")} loading={loading} disabled={disabled}
      value={model?.id} options={options(provider?.models || [])} onChange={m => choose(provider.models.find(item => item.id === m)?.voices[0])} />
    <div className="col-span-full flex min-w-0 items-end gap-2"><div className="min-w-0 flex-1">
      <SpeechCatalogSelect id={id+"-voice"} label={tUi("Voice")} loading={loading} disabled={disabled} value={selected?.id}
        options={voiceOptions(model?.voices || [])} onChange={v => choose(model.voices.find(item => item.id === v))} />
    </div><SpeechVoicePreview key={[value, language, ref].join(":")} voice={selected?.id} language={language || selected?.language || selected?.languages?.[0] || "en"}
      voiceApiKeyRef={needsKey ? ref : undefined} disabled={disabled || !valid} issue={standaloneVoiceIssue(value)} /></div>
    {trailing}
    {supportsElevenLabs && (needsKey || setup) && <ElevenLabsVoiceKey value={ref} defaultRef={catalog.elevenLabsApiKeyRef}
      disabled={disabled} onChange={onVoiceApiKeyRefChange} access={access} />}
    {supportsElevenLabs && !loading && !needsKey && !setup && !providers.some(p => p.id === "ElevenLabs") &&
      <button type="button" disabled={disabled} className="justify-self-start text-xs underline" onClick={() => setSetup(true)}>{tUi("Configure ElevenLabs API key")}</button>}
    {showGender && <SpeechCatalogSelect id={id+"-gender"} label={tUi("Gender")} loading={loading} disabled={disabled}
      value={gender || "__any__"} options={[{value:"__any__", label:tUi("Any")}, ...genders.map(value => ({value, label:value[0].toUpperCase()+value.slice(1)}))]}
      onChange={value => {
        const next = value === "__any__" ? "" : value;
        setGender(next);
        selectMatch(filterVoiceCatalog(languageCatalog, "", next), language);
      }} />}
    {!loading && value && !selected && <p role="status" className="break-all text-xs text-muted-foreground">{value}</p>}
    {!loading && !filtered.length && <p role="status" className="text-xs text-muted-foreground">{tUi("No voices available")}</p>}
  </div>;
}
