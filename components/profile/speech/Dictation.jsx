'use client';
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from 'react-dom';
import { Mic, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useUiText } from '@/components/i18n/use-ui-text';
import { languageOptionPresentation } from '@/lib/speech/language-presentation.mjs';
import { StreamingPcm16MonoResampler } from '@/lib/ai/avatar-audio-pipeline.mjs';
import { speechSocket } from './client';

export function Dictation({ preview, onFinal, onTranscript, onEnd, onStart, onActive, label, disabled }) {
  const tUi = useUiText();
  const [phase, setPhase] = useState('idle'),
    [language, setLanguage] = useState(''),
    [caption, setCaption] = useState(''),
    [failed, setFailed] = useState(false);
  const [bars, setBars] = useState(Array(12).fill(0));
  const active = useRef(null),
    callbacks = useRef({});
  useLayoutEffect(() => { callbacks.current = { onFinal, onTranscript, onEnd, onActive }; });
  useEffect(
    () => () => {
      const job = active.current;
      active.current = null;
      job?.controller.abort();
      job?.release();
    },
    []
  );
  function stop() {
    const job = active.current;
    if (!job) return;
    job.release();
    if (job.socket?.readyState === WebSocket.OPEN) {
      job.socket.send(JSON.stringify({ type: 'stop' }));
      job.socket = null;
      setPhase('draining');
    } else job.controller.abort();
  }
  async function start() {
    if (active.current) return;
    onStart?.();
    setPhase('connecting');
    setFailed(false);
    setCaption('');
    setLanguage(preview?.stt_language || '');
    const controller = new AbortController();
    const job = {
      controller,
      release() {
        job.stream?.getTracks().forEach((track) => track.stop());
        job.input?.disconnect();
        job.worklet?.disconnect();
        if (job.context?.state !== 'closed') void job.context?.close().catch(() => {});
        job.stream = job.context = job.worklet = job.input = null;
      },
    };
    active.current = job;
    callbacks.current.onActive?.(true);
    const final = [],
      seen = new Set();
    try {
      const context = (job.context = new AudioContext());
      await context.resume();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (controller.signal.aborted) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      job.stream = stream;
      await context.audioWorklet.addModule('/audio/telnyx-avatar-input.js');
      controller.signal.throwIfAborted();
      job.input = context.createMediaStreamSource(stream);
      job.worklet = new AudioWorkletNode(context, 'telnyx-avatar-input');
      const resampler = new StreamingPcm16MonoResampler({ sampleRate: context.sampleRate, channels: 1 }, 16000);
      let frame = 0;
      job.worklet.port.onmessage = ({ data }) => {
        if (job.socket?.readyState !== WebSocket.OPEN) return;
        const bytes = new Uint8Array(data.length * 2),
          view = new DataView(bytes.buffer);
        let energy = 0;
        for (let i = 0; i < data.length; i++) {
          energy += data[i] * data[i];
          view.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(data[i] * 32768))), true);
        }
        const pcm = resampler.push(bytes);
        if (pcm.length && job.socket.bufferedAmount < 128000) job.socket.send(pcm);
        if (++frame % 3 === 0)
          setBars((previous) => [...previous.slice(1), Math.min(1, 5 * Math.sqrt(energy / data.length))]);
      };
      await speechSocket('stt', preview, controller.signal, (event, socket, lang) => {
        if (event.type === 'ready') {
          job.socket = socket;
          setLanguage(lang);
          setPhase('recording');
          job.input.connect(job.worklet).connect(context.destination);
        }
        if (event.type === 'transcript' && event.text.trim()) {
          if (event.id && seen.has(event.id)) return;
          setCaption(event.text);
          callbacks.current.onTranscript?.([...final, event.text].join(' '));
          if (event.final) {
            if (event.id) seen.add(event.id);
            final.push(event.text);
            callbacks.current.onFinal?.(event.text);
          }
        }
      });
      if (final.length && !controller.signal.aborted) callbacks.current.onEnd?.(final.join(' '));
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      job.release();
      if (active.current === job) {
        callbacks.current.onTranscript?.(final.join(' '));
        active.current = null;
        setPhase('idle');
        callbacks.current.onActive?.(false);
      }
    }
  }
  const action = phase === 'idle' ? start : stop;
  const title = phase === 'idle' ? label || tUi('Start transcription') : tUi('Stop transcription');
  const flag = languageOptionPresentation({ value: language, label: language }, tUi.locale).flag || '🌐';
  return (
    <>
      <Button
        type="button"
        size={label ? 'sm' : 'icon'}
        variant="ghost"
        aria-label={title}
        title={title}
        disabled={disabled || phase === 'draining'}
        onClick={action}
      >
        {phase === 'idle' ? <Mic /> : <Square />}
        {label && title}
      </Button>
      {failed && (
        <span role="alert" className="text-xs text-destructive">
          {tUi('Dictation failed. Check microphone access and your voice settings.')}
        </span>
      )}
      {phase !== 'idle' &&
        createPortal(
          <div
            role="status"
            className="fixed bottom-4 left-1/2 z-[100] flex max-w-[94vw] -translate-x-1/2 items-center gap-3 rounded-full border border-emerald-500 bg-card px-3 py-2 text-sm text-card-foreground shadow-lg"
          >
            <span
              title={language}
              aria-label={language}
              className="grid size-8 shrink-0 place-items-center rounded-full bg-muted"
            >
              {flag}
            </span>
            <span aria-hidden="true" className="flex h-8 items-center gap-px">
              {[...bars, ...bars.slice().reverse()].map((v, i) => (
                <i key={i} className="w-0.5 rounded-full bg-emerald-500" style={{ height: 3 + v * 28 }} />
              ))}
            </span>
            <span className="line-clamp-2 max-w-80">
              {caption ||
                (phase === 'connecting'
                  ? tUi('Connecting…')
                  : phase === 'draining'
                    ? tUi('Finishing transcription…')
                    : tUi('Listening…'))}
            </span>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              disabled={phase === 'draining'}
              aria-label={tUi('Stop transcription')}
              onClick={stop}
            >
              <Square className="size-4" />
            </Button>
          </div>,
          document.body
        )}
    </>
  );
}
