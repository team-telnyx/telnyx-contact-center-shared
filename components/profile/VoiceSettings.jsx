'use client';
import { useEffect, useState } from 'react';
import { useUiText } from '@/components/i18n/use-ui-text';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { notify } from '@/components/ToastNotify';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Label } from '@/components/ui/label';
import { SpeechLanguageSelect } from '@/components/speech/SpeechLanguageSelect';
import { SpeechCatalogSelect } from '@/components/speech/SpeechCatalogSelect';
import { TranscriptionCatalogFields } from '@/components/speech/TranscriptionModelSelect';
import { voiceOptions } from '@/lib/speech/voice-catalog.mjs';
import { Dictation } from './speech/Dictation';
import { useSpeechPlayer } from './speech/client';

const endpoint = '/api/user/voice-settings';
const options = (rows) => rows.map((row) => ({ value: row.id, label: row.name || row.id }));
const languages = (codes) => codes.map((code) => ({ value: code, label: code }));

function SpeechSettingsCard({ title, titleId, fieldCount, disabled, children }) {
  const columns = fieldCount === 3 ? '@lg:grid-cols-3' : '@sm:grid-cols-2 @2xl:grid-cols-4';
  return (
    <Card>
      <CardHeader className="pb-4">
        <CardTitle>
          <h2 id={titleId} className="text-lg">{title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="@container">
        <fieldset aria-labelledby={titleId} disabled={disabled} className={`grid min-w-0 items-end gap-4 ${columns}`}>
          {children || Array.from({ length: fieldCount }, (_, index) => (
            <div key={index} className="grid gap-1.5">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-9 w-full" />
            </div>
          ))}
        </fieldset>
      </CardContent>
    </Card>
  );
}

export default function VoiceSettings() {
  const tUi = useUiText(),
    player = useSpeechPlayer();
  const [settings, setSettings] = useState(null),
    [catalog, setCatalog] = useState(null),
    [retry, setRetry] = useState(0);
  const [loadError, setLoadError] = useState(false),
    [saving, setSaving] = useState(false);
  const [text, setText] = useState(''),
    [recording, setRecording] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint + '?catalog=1', { signal: controller.signal, cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const { data, catalog } = await r.json();
        if (controller.signal.aborted) return;
        setCatalog({
          ...catalog,
          models: catalog.models.map((model) => ({
            ...model,
            label: model.id.toLowerCase().startsWith(model.provider.toLowerCase() + '/')
              ? model.id.slice(model.provider.length + 1)
              : model.id,
          })),
        });
        setSettings(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError(true);
      });
    return () => controller.abort();
  }, [retry]);
  if (loadError)
    return (
      <p role="alert">
        {tUi('Could not load voice settings.')}{' '}
        <Button onClick={() => {
          setLoadError(false);
          setRetry((n) => n + 1);
        }}>
          {tUi('Retry')}
        </Button>
      </p>
    );
  const loading = !settings || !catalog;
  const stt = catalog?.models.find((m) => m.id === settings?.stt_model);
  const provider = catalog?.providers.find((p) => p.id === settings?.tts_voice.split('.')[0]);
  const model = provider?.models.find((m) => m.voices.some((v) => v.id === settings.tts_voice));
  const voice = model?.voices.find((v) => v.id === settings.tts_voice);
  const disabled = saving || recording;
  function change(patch) {
    player.stop();
    setSettings((s) => ({ ...s, ...patch }));
  }
  function choose(v) {
    if (v)
      change({
        tts_voice: v.id,
        tts_language: v.languages.includes(settings.tts_language)
          ? settings.tts_language
          : v.language || v.languages[0] || 'auto',
      });
  }
  async function save() {
    setSaving(true);
    try {
      const { stt_model, stt_language, tts_voice, tts_language } = settings;
      const r = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stt_model, stt_language, tts_voice, tts_language }),
      });
      if (!r.ok) throw Error();
      notify({ title: 'Voice settings saved.', variant: 'success' });
    } catch {
      notify({ title: 'Could not save voice settings.', variant: 'error' });
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="space-y-6" aria-label={tUi('Voice settings')} aria-busy={loading}>
      <SpeechSettingsCard title={tUi('Speech to text')} titleId="profile-stt-title" fieldCount={3} disabled={disabled}>
        {!loading && (
          <>
            <TranscriptionCatalogFields
              className="contents"
              id="profile-stt"
              entries={catalog.models}
              value={settings.stt_model}
              onChange={(id) => {
                const langs = catalog.models.find((m) => m.id === id).languages;
                change({
                  stt_model: id,
                  stt_language: langs.includes(settings.stt_language) ? settings.stt_language : langs[0],
                });
              }}
            />
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="stt-language">{tUi('Language')}</Label>
              <SpeechLanguageSelect
                id="stt-language"
                triggerClassName="h-9"
                label={tUi('Transcription language')}
                value={settings.stt_language}
                options={languages(stt?.languages || [])}
                onChange={(stt_language) => change({ stt_language })}
              />
            </div>
          </>
        )}
      </SpeechSettingsCard>
      <SpeechSettingsCard title={tUi('Text to speech')} titleId="profile-tts-title" fieldCount={4} disabled={disabled}>
        {!loading && (
          <>
            <SpeechCatalogSelect
              id="tts-provider"
              label={tUi('Provider')}
              value={provider?.id}
              options={options(catalog.providers)}
              onChange={(id) => choose(catalog.providers.find((p) => p.id === id).models[0].voices[0])}
            />
            <SpeechCatalogSelect
              id="tts-model"
              label={tUi('Model')}
              value={model?.id}
              options={options(provider?.models || [])}
              onChange={(id) => choose(provider.models.find((m) => m.id === id).voices[0])}
            />
            <SpeechCatalogSelect
              id="tts-voice"
              label={tUi('Voice')}
              value={settings.tts_voice}
              options={voiceOptions(model?.voices || [])}
              onChange={(id) => choose(model.voices.find((v) => v.id === id))}
            />
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="tts-language">{tUi('Language')}</Label>
              <SpeechLanguageSelect
                id="tts-language"
                triggerClassName="h-9"
                label={tUi('Voice language')}
                value={settings.tts_language}
                options={languages(voice?.languages.length ? voice.languages : ['auto'])}
                onChange={(tts_language) => change({ tts_language })}
              />
            </div>
          </>
        )}
      </SpeechSettingsCard>
      {loading ? (
        <div className="space-y-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-9 w-32" />
        </div>
      ) : (
        <>
          <div className="space-y-2">
            <Label htmlFor="profile-speech-preview">{tUi('Preview text')}</Label>
            <textarea
              id="profile-speech-preview"
              maxLength={2000}
              readOnly={recording}
              className="w-full rounded-md border bg-background p-2 text-sm"
              value={text}
              placeholder={tUi('Enter text to hear this voice.')}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                type="button"
                disabled={!voice || !text.trim() || recording}
                onClick={() => (player.playing ? player.stop() : player.play(text, 'sample', settings))}
              >
                {player.playing ? tUi('Stop playback') : tUi('Play preview')}
              </Button>
              <Dictation
                label={tUi('Start echo')}
                preview={settings}
                disabled={saving}
                onStart={() => {
                  player.stop();
                  player.unlock();
                  setText('');
                }}
                onActive={setRecording}
                onTranscript={setText}
                onEnd={(s) => player.play(s, 'echo', settings)}
              />
            </div>
            {player.failed && (
              <p role="alert">{tUi('Speech playback failed. Check your voice settings and try again.')}</p>
            )}
          </div>
          <Button type="button" disabled={disabled || !stt || !voice} onClick={save}>
            {tUi('Save settings')}
          </Button>
        </>
      )}
    </section>
  );
}
