import { createHash } from 'node:crypto';
import WebSocket, { WebSocketServer } from 'ws';
import { getPostgresPool } from '../postgres.mjs';

export function upstreamSpeechUrl(mode, settings) {
  const root = 'wss://api.telnyx.com/v2/';
  if (mode === 'tts')
    return root + 'text-to-speech/speech?' + new URLSearchParams({ voice: settings.tts_voice, audio_format: 'mp3' });
  const engine = settings.engine;
  const query = new URLSearchParams({
    transcription_engine: engine,
    model: engine === 'Deepgram' ? settings.stt_model.replace(/^deepgram\//, '') : settings.stt_model,
    input_format: 'linear16',
    sample_rate: '16000',
    interim_results: String(['Deepgram', 'Speechmatics', 'Soniox', 'Reson8'].includes(engine)),
  });
  if (!['Soniox', 'AssemblyAI', 'Parakeet'].includes(engine))
    query.set(
      'language',
      engine === 'Telnyx' && settings.stt_language === 'auto' ? 'auto_detect' : settings.stt_language
    );
  return root + 'speech-to-text/transcription?' + query;
}

async function redeem(token, origin) {
  if (!/^[\w-]{43}$/.test(token) || !origin) return;
  const { rows } = await getPostgresPool().query(
    `DELETE FROM cc_speech_tickets t USING users u
    WHERE t.digest=$1 AND t.origin=$2 AND t.user_id=u.id AND u.active IS TRUE AND t.expires_at>now()
    AND (t.session_id IS NULL OR EXISTS (SELECT 1 FROM cc_user_sessions s WHERE s.user_id=u.id AND s.session_token=t.session_id AND s.logout_at IS NULL))
    RETURNING t.mode,t.settings,t.user_id,t.session_id`,
    [createHash('sha256').update(token).digest('hex'), origin]
  );
  return rows[0];
}

export function createProfileSpeechRelay() {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32768 });
  wss.on('connection', (client, req) => {
    let upstream,
      ticket,
      started = false,
      draining = false,
      spoken = false,
      closed = false,
      receivedAudio = 0;
    let drainTimer, authTimer, monitor, lifetime;
    const began = Date.now();
    const send = (event) => {
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(event));
    };
    function finish(failed) {
      if (closed) return;
      closed = true;
      clearTimeout(authTimer);
      clearTimeout(lifetime);
      clearTimeout(drainTimer);
      clearInterval(monitor);
      send({ type: failed ? 'error' : 'done' });
      if (client.readyState === WebSocket.OPEN) client.close(failed ? 1011 : 1000);
      if (upstream?.readyState === WebSocket.CONNECTING) upstream.terminate();
      else upstream?.close();
    }
    authTimer = setTimeout(() => finish(true), 5000);
    lifetime = setTimeout(() => finish(true), 5 * 60_000);
    client.on('close', () => finish(false));
    client.on('error', () => finish(true));
    client.on('message', async (raw, binary) => {
      if (closed) return;
      try {
        if (!started) {
          started = true;
          if (binary) throw Error();
          ticket = await redeem(JSON.parse(raw.toString()).token, req.headers.origin);
          if (closed) return;
          if (!ticket || !process.env.TELNYX_API_KEY) throw Error();
          clearTimeout(authTimer);
          const { mode, settings } = ticket;
          upstream = new WebSocket(upstreamSpeechUrl(mode, settings), {
            headers: { Authorization: 'Bearer ' + process.env.TELNYX_API_KEY },
            handshakeTimeout: 10000,
            maxPayload: 8 * 1024 * 1024,
          });
          monitor = setInterval(async () => {
            try {
              const { rows } = await getPostgresPool().query(
                `SELECT 1 FROM users u WHERE u.id=$1 AND u.active IS TRUE AND
                ($2::text IS NULL OR EXISTS (SELECT 1 FROM cc_user_sessions s WHERE s.user_id=u.id AND s.session_token=$2 AND s.logout_at IS NULL))`,
                [ticket.user_id, ticket.session_id]
              );
              if (!rows.length) finish(true);
            } catch {
              finish(true);
            }
          }, 15000);
          upstream.on('error', () => finish(true));
          upstream.on('close', (code) => finish(!(draining && mode === 'stt' && code === 1000)));
          upstream.on('open', () => {
            if (mode === 'tts') {
              const provider = settings.tts_voice.split('.')[0].toLowerCase();
              const voiceSettings =
                provider === 'elevenlabs'
                  ? { api_key_ref: process.env.ELEVENLABS_API_KEY_REF }
                  : ['soniox', 'xai'].includes(provider)
                    ? { language: settings.tts_language }
                    : undefined;
              upstream.send(JSON.stringify({ text: ' ', voice_settings: voiceSettings }));
            }
            send({ type: 'ready' });
          });
          upstream.on('message', (data) => {
            if (closed) return;
            try {
              const event = JSON.parse(data.toString());
              if (event.error || event.errors || event.type === 'Error' || client.bufferedAmount > 4_000_000)
                throw Error();
              if (mode === 'tts') {
                if (event.audio) {
                  const bytes = Buffer.from(event.audio, 'base64');
                  receivedAudio += bytes.length;
                  if (receivedAudio > 8_000_000) throw Error();
                  client.send(bytes);
                }
                if (event.isFinal === true && spoken) finish(!receivedAudio);
              } else if (
                typeof event.transcript === 'string' &&
                typeof event.is_final === 'boolean' &&
                event.type !== 'TurnInfo'
              ) {
                send({
                  type: 'transcript',
                  text: event.transcript.slice(0, 16000),
                  final: event.is_final,
                  id: event.segment_id,
                });
              }
            } catch {
              finish(true);
            }
          });
          return;
        }
        if (upstream?.readyState !== WebSocket.OPEN || draining) throw Error();
        if (ticket.mode === 'stt' && binary) {
          receivedAudio += raw.length;
          if (raw.length % 2 || receivedAudio > 64000 + (Date.now() - began) * 40 || upstream.bufferedAmount > 256000)
            throw Error();
          upstream.send(raw);
          return;
        }
        if (binary) throw Error();
        const event = JSON.parse(raw.toString());
        if (
          ticket.mode === 'tts' &&
          !spoken &&
          typeof event.text === 'string' &&
          event.text.trim() &&
          event.text.length <= 1200
        ) {
          spoken = true;
          upstream.send(JSON.stringify({ text: event.text.trim() + ' ' }));
          upstream.send(JSON.stringify({ text: '' }));
          drainTimer = setTimeout(() => finish(true), 45000);
        } else if (ticket.mode === 'stt' && event.type === 'stop') {
          draining = true;
          if (['Deepgram', 'Speechmatics', 'Soniox'].includes(ticket.settings.engine))
            upstream.send('{"type":"CloseStream"}');
          else upstream.send(Buffer.alloc(32000)); // One second of silence ends the last utterance.
          drainTimer = setTimeout(() => finish(false), 3500);
        } else throw Error();
      } catch {
        finish(true);
      }
    });
  });
  return {
    upgrade(req, socket, head) {
      if (wss.clients.size >= 150) {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (client) => wss.emit('connection', client, req));
    },
    close() {
      for (const client of wss.clients) client.terminate();
      wss.close();
    },
  };
}
