import { groupCatalogVoices, normalizeCatalogVoice, voiceAvailableForUsage } from './voice-catalog.mjs';
import { buildTelnyxV2Url } from '../telnyx.js';

const engines = [
  'Deepgram',
  'Speechmatics',
  'Soniox',
  'Google',
  'Azure',
  'Telnyx',
  'xAI',
  'AssemblyAI',
  'Parakeet',
  'Reson8',
  'Humain',
  'Cohere',
];
const synthesisProviders = new Set(
  'aws azure elevenlabs fishaudio inworld minimax murfai resemble rime soniox telnyx xai qwen'.split(' '),
);
let cache;
let expires = 0;

export async function speechCatalog() {
  if (cache && expires > Date.now()) return cache;
  expires = Date.now() + 600000;
  async function get(path) {
    const response = await fetch(buildTelnyxV2Url(path), {
      headers: { Authorization: 'Bearer ' + process.env.TELNYX_API_KEY },
      signal: AbortSignal.timeout(20000),
      cache: 'no-store',
    });
    if (!response.ok) throw Object.assign(Error('Speech catalog unavailable'), { status: 502 });
    return response.json();
  }
  cache = Promise.all([get('/speech-to-text/providers'), get('/text-to-speech/voices')])
    .then(([stt, tts]) => {
      const models = stt.data.flatMap(({ model, provider, service_types }) => {
        const service = service_types?.find((s) => s.type === 'streaming');
        const engine = engines.find((e) => e.toLowerCase() === provider?.toLowerCase());
        if (!service || !engine) return [];
        const listed = service.languages || [];
        // These engines determine the language themselves on the standalone socket.
        const languages =
          ['Soniox', 'AssemblyAI', 'Parakeet'].includes(engine) && listed.length !== 1 ? ['auto'] : listed;
        return [{ id: model, provider: engine, languages }];
      });
      const voices = tts.voices.filter(
        (v) =>
          voiceAvailableForUsage(v, 'standalone') &&
          synthesisProviders.has(v.id.split('.')[0].toLowerCase()) &&
          !/^Telnyx\.Ultra\.|^ElevenLabs\.eleven_v[34]/i.test(v.id) &&
          (!/^ElevenLabs\./i.test(v.id) || process.env.ELEVENLABS_API_KEY_REF),
      );
      return { models, providers: groupCatalogVoices(voices.map(normalizeCatalogVoice)) };
    })
    .catch((error) => {
      cache = null;
      throw error;
    });
  return cache;
}

export function profileSpeechSettings(saved, locale) {
  const language = String(locale || 'en')
    .split(/[-_]/)[0]
    .toLowerCase();
  return {
    stt_model: 'deepgram/nova-3',
    stt_language: language === 'pl' ? 'pl' : 'en',
    tts_voice: language === 'pl' ? 'Azure.pl-PL-ZofiaNeural' : 'Azure.en-US-AvaMultilingualNeural',
    tts_language: language === 'pl' ? 'pl-PL' : 'en-US',
    autoplay: false,
    ...saved,
  };
}

export function validateSpeechSettings(settings, catalog, mode) {
  const model = catalog.models.find((row) => row.id === settings.stt_model);
  const provider = catalog.providers.find((row) => row.id === settings.tts_voice?.split('.')[0]);
  const voice = provider?.models.flatMap((m) => m.voices).find((row) => row.id === settings.tts_voice);
  const validStt = model?.languages.includes(settings.stt_language);
  const validTts =
    voice &&
    (voice.languages.length ? voice.languages.includes(settings.tts_language) : settings.tts_language === 'auto');
  if ((mode !== 'tts' && !validStt) || (mode !== 'stt' && !validTts) || typeof settings.autoplay !== 'boolean') {
    throw Object.assign(Error('Unsupported speech settings'), { status: 400 });
  }
  return { ...settings, engine: model?.provider };
}
