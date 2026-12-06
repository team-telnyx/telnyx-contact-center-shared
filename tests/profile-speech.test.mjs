import test from 'node:test';
import assert from 'node:assert/strict';
import { profileSpeechSettings, validateSpeechSettings } from '../lib/speech/profile.mjs';
import { upstreamSpeechUrl } from '../lib/speech/profile-relay.mjs';
import { speechPhrases } from '../components/profile/speech/client.js';
import { promptGroups } from '../lib/admin-chat/catalog.mjs';

const voice = 'Azure.pl-PL-ZofiaNeural';
const catalog = {
  models: [{ provider: 'Deepgram', id: 'deepgram/nova-3', languages: ['en', 'pl'] }],
  providers: [{ id: 'Azure', models: [{ voices: [{ id: voice, languages: ['pl-PL'] }] }] }],
};
const profile = profileSpeechSettings({}, 'pl-PL');

test('existing Polish accounts receive a selectable voice and STT language', () => {
  const saved = validateSpeechSettings(profile, catalog);
  assert.equal(saved.engine, 'Deepgram');
  const stt = new URL(upstreamSpeechUrl('stt', saved));
  assert.equal(stt.searchParams.get('model'), 'nova-3');
  assert.equal(stt.searchParams.get('language'), 'pl');
  assert.equal(stt.searchParams.get('sample_rate'), '16000');
  const tts = new URL(upstreamSpeechUrl('tts', saved));
  assert.equal(tts.searchParams.get('voice'), voice);
  assert.equal(tts.searchParams.get('audio_format'), 'mp3');
});
test('retired settings only disable the affected stream', () => {
  const obsolete = { ...profile, stt_model: 'retired' };
  assert.throws(() => validateSpeechSettings(obsolete, catalog, 'stt'));
  assert.doesNotThrow(() => validateSpeechSettings(obsolete, catalog, 'tts'));
  assert.throws(() => validateSpeechSettings({ ...profile, tts_language: 'de-DE' }, catalog, 'tts'));
  assert.throws(() => validateSpeechSettings({ ...profile, stt_language: 'de' }, catalog));
});
test('autoplay consumes complete sentences once and bounds unbroken text', () => {
  const first = speechPhrases('One. Tw', false);
  assert.deepEqual(first, { phrases: ['One.'], consumed: 5 });
  assert.deepEqual(speechPhrases('One. Two. Tail'.slice(first.consumed), true).phrases, ['Two.', 'Tail']);
  const long = 'a'.repeat(2001);
  assert.equal(speechPhrases(long, true).phrases.join(''), long);
  assert.ok(speechPhrases(long, true).phrases.every((p) => p.length <= 900));
});
test('every administrator prompt group offers one to ten unique editable requests', () => {
  assert.equal(new Set(promptGroups.map((g) => g.id)).size, promptGroups.length);
  for (const { id, prompts } of promptGroups) {
    assert.ok(prompts.length > 0 && prompts.length <= 10, id);
    assert.equal(new Set(prompts).size, prompts.length, id);
  }
});
