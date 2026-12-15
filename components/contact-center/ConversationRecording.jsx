"use client";

import { useInputsChanged } from "../../hooks/use-inputs-changed";
import { scheduleLoad } from "../../lib/schedule-load.mjs";
import {useEffect, useRef, useState} from "react";
import WaveSurfer from "wavesurfer.js";
import {Play, Pause} from "lucide-react";
import {Button} from "@/components/ui/button";
import {Skeleton} from "@/components/ui/skeleton";
import {useUiText} from "@/components/i18n/use-ui-text";

export function useConversationRecordings(open, conversationId, demo, supplied) {
  const url = open && conversationId ? `/api/ai/conversations/${encodeURIComponent(conversationId)}/recordings?useDemoApiKey=${!!demo}` : null;
  const [result, setResult] = useState(null);
  const [selected, setSelected] = useState(null);
  useEffect(() => scheduleLoad(() => {
    if (!url || supplied) { setResult(null); return; }
    const controller = new AbortController();
    fetch(url, {signal: controller.signal, cache: "no-store"}).then(async response => {
      if (!response.ok) throw Error();
      const {recordings} = await response.json();
      if (!controller.signal.aborted) setResult({url, records: recordings.map(r => ({...r, src: `${url}&recording=${encodeURIComponent(r.id)}`}))});
    }).catch(() => { if (!controller.signal.aborted) setResult({url, error:true}); });
    return () => controller.abort();
  }), [url, supplied]);
  const records = supplied ? [supplied] : result?.url === url ? result?.records || [] : [];
  return {recording: records.find(r => r.id === selected) || records[0], records, setSelected,
    loading: !!url && !supplied && result?.url !== url, error: !supplied && !!url && result?.url === url && result.error};
}

const clock = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2,"0")}`;
const ignorePlaybackEvent = () => {};
export function ConversationRecording({media, player: externalPlayerRef, onTime = ignorePlaybackEvent, onPlaying = ignorePlaybackEvent}) {
  const player = useRef(null);
  const tUi = useUiText();
  const host = useRef(null);
  const [duration,setDuration] = useState(0);
  const [time,setTime] = useState(0);
  const [playing,setPlaying] = useState(false);
  const [failed,setFailed] = useState(false);
  const {recording} = media;
  const id = recording?.recording_id || recording?.id;
  const src = recording?.src || (id ? `/api/voice/recordings/${encodeURIComponent(id)}/stream` : recording?.recording_url ? `/api/voice/recordings/proxy?url=${encodeURIComponent(recording.recording_url)}` : null);
  if (useInputsChanged([src])) {
    setDuration(0); setTime(0); setPlaying(false); setFailed(false);
  }
  useEffect(() => {
    onTime(0); onPlaying(false);
    if (!src || !host.current) return;
    const ws = WaveSurfer.create({container:host.current, height:48, barWidth:2, barRadius:3, normalize:true,
      waveColor:"#6b7280", progressColor:"#22c55e", cursorColor:"#16a34a"});
    player.current = ws;
    if (externalPlayerRef) externalPlayerRef.current = ws;
    ws.on("ready", value => setDuration(value));
    ws.on("timeupdate", value => {setTime(value); onTime(value);});
    for (const event of ["play","pause","finish"]) ws.on(event, () => {setPlaying(event === "play"); onPlaying(event === "play");});
    ws.load(src).catch(() => {if (player.current === ws) setFailed(true);});
    return () => {player.current = null; if (externalPlayerRef?.current === ws) externalPlayerRef.current = null; ws.destroy();};
  }, [src, player, externalPlayerRef, onTime, onPlaying]);
  if (media.loading) return <Skeleton className="my-2 h-20 w-full shrink-0" />;
  if (media.error) return <p role="status" className="text-sm text-muted-foreground">{tUi("Failed to load recording")}</p>;
  if (!recording) return null;
  return <div className="mb-2 shrink-0 rounded-lg border bg-card p-3">
    <div className="mb-1 flex justify-between text-xs text-muted-foreground">
      {media.records.length > 1 ? <select aria-label={tUi("Recording", undefined, "saved media")} value={id} onChange={e => media.setSelected(e.target.value)}>
        {media.records.map((r,i) => <option key={r.id} value={r.id}>{tUi("Recording", undefined, "saved media")} {i+1} ({clock((r.duration_millis || 0)/1000)})</option>)}</select> : tUi("Recording", undefined, "saved media")}
      <span>{clock(time)} / {clock(duration)}</span>
    </div>
    <div className="flex items-center gap-3"><div ref={host} className="min-w-0 flex-1 rounded border border-telnyx-green" />
      <Button type="button" size="icon" variant="outline" disabled={!duration || failed} aria-label={playing ? tUi("Pause") : tUi("Play recording")} onClick={() => player.current?.playPause()?.catch(() => setFailed(true))}>{playing ? <Pause/> : <Play/>}</Button>
    </div>
    {failed && <p role="status" className="text-xs text-destructive">{tUi("Failed to load recording")}</p>}
  </div>;
}
