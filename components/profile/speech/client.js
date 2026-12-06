'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

// The first frame carries a single-use ticket. Never include it in a URL or log.
export async function speechSocket(mode, preview, signal, handle) {
  const response = await fetch('/api/user/voice-settings/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode, preview }),
    signal,
  });
  if (!response.ok) throw Error('Speech session unavailable');
  const { url, token, language } = await response.json();
  signal.throwIfAborted();
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  await new Promise((resolve, reject) => {
    let ended = false;
    const timeout = setTimeout(() => end(Error('Speech connection timed out')), 15000);
    function end(error) {
      if (ended) return;
      ended = true;
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      socket.close();
      if (error) reject(error);
      else resolve();
    }
    const abort = () => end(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    socket.onopen = () => socket.send(JSON.stringify({ token }));
    socket.onerror = () => end(Error('Speech connection failed'));
    socket.onclose = () => end(Error('Speech connection ended early'));
    socket.onmessage = ({ data }) => {
      try {
        const event = typeof data === 'string' ? JSON.parse(data) : { type: 'audio', data };
        if (event.type === 'error') throw Error('Speech provider unavailable');
        if (event.type === 'done') return end();
        if (event.type === 'ready') clearTimeout(timeout);
        handle(event, socket, language);
      } catch (error) {
        end(error);
      }
    };
  });
}

// Keep an unfinished sentence until the next stream update. Bound chunks even
// for code, tables, long URLs and languages without whitespace.
export function speechPhrases(text, final) {
  const phrases = [];
  let consumed = 0;
  while (consumed < text.length) {
    const rest = text.slice(consumed);
    const boundary = rest.match(/[.!?。！？](?:\s+|$)|\n+/u);
    let count = boundary && boundary.index + boundary[0].length;
    if (!count && !final && rest.length < 900) break;
    count ||= rest.length;
    if (count > 900) count = rest.lastIndexOf(' ', 900) > 0 ? rest.lastIndexOf(' ', 900) + 1 : 900;
    const phrase = rest
      .slice(0, count)
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*#`]+/g, '')
      .trim();
    if (phrase) phrases.push(phrase);
    consumed += count;
  }
  return { phrases, consumed };
}

export function useSpeechPlayer() {
  const ctx = useRef(null),
    run = useRef(null);
  const [playing, setPlaying] = useState(''),
    [failed, setFailed] = useState(false);
  const unlock = useCallback(() => {
    ctx.current ||= new AudioContext();
    if (ctx.current.state === 'suspended') void ctx.current.resume().catch(() => setFailed(true));
  }, []);
  const stop = useCallback(() => {
    run.current?.controller.abort();
    run.current = null;
    setPlaying('');
  }, []);
  useEffect(
    () => () => {
      run.current?.controller.abort();
      run.current = null;
      void ctx.current?.close();
      ctx.current = null;
    },
    []
  );
  const enqueue = useCallback(
    (phrases, id, preview) => {
      if (!phrases.length) return;
      if (run.current?.id !== id) {
        stop();
        run.current = { id, controller: new AbortController(), tail: Promise.resolve(), pending: 0 };
      }
      const job = run.current,
        signal = job.controller.signal;
      setFailed(false);
      setPlaying(id);
      for (const phrase of phrases) {
        job.pending++;
        job.tail = job.tail
          .then(async () => {
            signal.throwIfAborted();
            const audio = [];
            await speechSocket('tts', preview, signal, (event, socket) => {
              if (event.type === 'ready') socket.send(JSON.stringify({ text: phrase }));
              if (event.type === 'audio') audio.push(event.data);
            });
            if (!audio.length || ctx.current?.state !== 'running') throw Error('Playback unavailable');
            const context = ctx.current;
            const buffer = await context.decodeAudioData(await new Blob(audio).arrayBuffer());
            signal.throwIfAborted();
            await new Promise((resolve) => {
              const source = context.createBufferSource();
              source.buffer = buffer;
              source.connect(context.destination);
              const cancel = () => source.stop();
              signal.addEventListener('abort', cancel, { once: true });
              source.onended = () => {
                signal.removeEventListener('abort', cancel);
                source.disconnect();
                resolve();
              };
              source.start();
            });
          })
          .catch(() => {
            if (!signal.aborted) {
              setFailed(true);
              job.controller.abort();
            }
          })
          .finally(() => {
            if (--job.pending === 0 && run.current === job) {
              run.current = null;
              setPlaying('');
            }
          });
      }
    },
    [stop]
  );
  function play(text, id, preview) {
    stop();
    unlock();
    enqueue(speechPhrases(text, true).phrases, id, preview);
  }
  return { playing, failed, stop, unlock, enqueue, play };
}
