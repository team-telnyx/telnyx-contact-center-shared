"use client";
import { useEffect, useMemo, useState } from "react";
import { SpeechCatalogSelect } from "./SpeechCatalogSelect";
import { useUiText } from "@/components/i18n/use-ui-text";

let catalog;
let expires = 0;
function fetchCatalog() {
  if (!catalog || expires < Date.now()) {
    expires = Date.now() + 600000;
    catalog = fetch("/api/stt/providers").then(async response => {
      if (!response.ok) throw Error();
      const {models} = await response.json();
      if (!Array.isArray(models)) throw Error();
      return models;
    }).catch(error => { catalog = null; throw error; });
  }
  return catalog;
}

export function useTranscriptionCatalog(service) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    let mounted = true;
    fetchCatalog().then(models => {if (mounted) setResult({models});})
      .catch(() => {if (mounted) setResult({error:true});});
    return () => {mounted = false;};
  }, []);
  return useMemo(() => {
    const models = result?.models?.flatMap(item => {
      const match = item.service_types?.find(entry => entry.type === service);
      if (!match) return [];
      // Assistant schemas use the full model ID for this API shorthand.
      const id = service === "ai_assistant" && item.model === "distil-whisper" ? "distil-whisper/distil-large-v2" : item.model;
      return [{id, provider:item.provider, languages:match.languages || []}];
    });
    return {models, loading: !result, error: !!result?.error};
  }, [result, service]);
}

export function TranscriptionModelSelect({id, value, onChange, allowed, service = "ai_assistant"}) {
  const {models, loading, error} = useTranscriptionCatalog(service);
  const entries = (models || []).filter(item => !allowed || allowed.includes(item.id));
  if (value && !entries.some(item => item.id === value)) entries.push({id:value, provider:value.split("/")[0]});
  return <TranscriptionCatalogFields {...{id, value, onChange, entries, loading, error}} />;
}

export function TranscriptionCatalogFields({id, value, onChange, entries, loading, error, className = "grid gap-2 sm:grid-cols-2"}) {
  const tUi = useUiText();
  const provider = entries.find(item => item.id === value)?.provider;
  const providers = [...new Set(entries.map(item => item.provider))];
  return <div className={className}>
    <SpeechCatalogSelect id={id+"-provider"} label={tUi("Provider")} value={provider} loading={loading} disabled={error}
      options={providers.map(p => ({value:p, label:p}))} onChange={p => onChange(entries.find(item => item.provider === p).id)} />
    <SpeechCatalogSelect id={id} label={tUi("Model")} value={value} loading={loading} disabled={error}
      options={entries.filter(item => !provider || item.provider === provider).map(item => ({value:item.id, label:item.label || item.id}))} onChange={onChange}/>
    {error && <p role="alert" className="text-sm text-destructive">{tUi("Something went wrong. Please try again or contact your administrator.")}</p>}
  </div>;
}
