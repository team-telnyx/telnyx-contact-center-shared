"use client";

import { useEffect, useState } from "react";
import styles from "./TranslationVoiceSelector.module.css";
import { SpeechVoicePreview } from "@/components/speech/SpeechVoicePreview";
import { ElevenLabsVoiceKey, useElevenLabsAccess } from "@/components/speech/ElevenLabsVoiceKey";
import { useUiText } from "@/components/i18n/use-ui-text";
import { SpeechCatalogSelect } from "@/components/speech/SpeechCatalogSelect";
import { groupCatalogVoices, voiceMatchesLanguage } from "@/lib/speech/voice-catalog.mjs";

const endpoint = "/api/agent-assist/translation-voices";
const automaticId = "__automatic__";

export function TranslationVoiceSelector({id, label, language, value, onChange, voiceApiKeyRef, onVoiceApiKeyRefChange, horizontal = false}) {
  const tUi = useUiText();
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!language) return;
    const controller = new AbortController();
    fetch(`${endpoint}?language=${encodeURIComponent(language)}`, {signal:controller.signal})
      .then(async response => { if (!response.ok) throw Error(); return response.json(); })
      .then(({voices, defaultRef}) => { if (!controller.signal.aborted) setResult({language, voices, defaultRef}); })
      .catch(() => { if (!controller.signal.aborted) setResult({language, error:true}); });
    return () => controller.abort();
  }, [language]);
  const loading = result?.language !== language;
  const voices = !loading && result?.voices || [];
  const [setup, setSetup] = useState(false);
  const ref = voiceApiKeyRef || result?.defaultRef || "";
  const needsKey = /^elevenlabs\./i.test(value);
  const access = useElevenLabsAccess(needsKey || setup || Boolean(voiceApiKeyRef), ref);
  const scoped = access.providers?.flatMap(p => p.models.flatMap(m => m.voices)).filter(v => voiceMatchesLanguage(v, language)).map(v => ({...v, language}));
  const available = scoped ? [...voices.filter(v => v.provider !== "ElevenLabs"), ...scoped] : voices;
  const providers = groupCatalogVoices(available);
  const automatic = voices.find(voice => /^Telnyx\.Ultra\./i.test(voice.id));
  const preferred = available.find(voice => voice.id === value);
  const selected = preferred || (value ? undefined : automatic);
  const provider = providers.find(item => item.id === selected?.provider);
  const model = provider?.models.find(item => item.id === selected?.model);
  const voiceOptions = (model?.voices || []).map(v => ({value:v.id, label:`${v.name} (${v.language})`}));
  if (model?.id === automatic?.model && provider?.id === automatic?.provider && automatic) {
    voiceOptions.unshift({value:automaticId, label:tUi("Automatic (Telnyx Ultra)") + " — " + automatic.name});
  }
  return <fieldset className="grid w-full min-w-0 gap-2">
    <legend className="mb-2 text-sm font-medium">{label}</legend>
    {!language ? <p className="text-xs text-muted-foreground">{tUi("The voice follows the caller language detected during the call.")}</p>
      : result?.language === language && result.error ? <p role="alert">{tUi("Unable to load voices")}</p>
      : <><div className={horizontal ? styles.horizontal : "grid min-w-0 gap-2"}>
        <SpeechCatalogSelect id={id+"-provider"} label={tUi("Provider")} loading={loading} value={provider?.id}
          options={providers.map(p => ({value:p.id, label:p.name}))}
          onChange={next => onChange(providers.find(p => p.id === next).models[0].voices[0].id)} />
        <SpeechCatalogSelect id={id+"-model"} label={tUi("Model")} loading={loading} value={model?.id}
          options={(provider?.models || []).map(m => ({value:m.id, label:m.name}))}
          onChange={next => onChange(provider.models.find(m => m.id === next).voices[0].id)} />
        <div className="flex min-w-0 items-end gap-2"><div className="min-w-0 flex-1"><SpeechCatalogSelect id={id} label={tUi("Voice")} loading={loading} value={preferred?.id || (automatic && automaticId)}
          options={voiceOptions} onChange={next => onChange(next === automaticId ? "" : next)} />
        </div><SpeechVoicePreview key={[language,selected?.id,ref].join(":")} voice={selected?.id} language={language} voiceApiKeyRef={needsKey ? ref : undefined} disabled={needsKey && access.status !== "valid"} /></div>
      </div>
      {(needsKey || setup) && <ElevenLabsVoiceKey value={ref} defaultRef={result?.defaultRef} onChange={onVoiceApiKeyRefChange} access={access} />}
      {!loading && !needsKey && !setup && !providers.some(p => p.id === "ElevenLabs") && <button type="button" className="justify-self-start text-xs underline" onClick={() => setSetup(true)}>{tUi("Configure ElevenLabs API key")}</button>}
      {!loading && !selected && <p className="text-xs text-muted-foreground">{tUi("No automatic voice for this language. Text translation is still available.")}</p>}</>}
  </fieldset>;
}
