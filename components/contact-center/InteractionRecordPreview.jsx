"use client";
import { operationalStatusLabel } from "@/lib/i18n/interaction-labels.mjs";
import { useUiText } from "@/components/i18n/use-ui-text";

import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { ConversationRecording } from "./ConversationRecording";
import JourneyFactTiles from "./JourneyFactTiles";
import { InteractionChannel } from "./InteractionChannel";
import { channelDefinition } from "@/lib/acd/channel-registry.mjs";

function InteractionRecording({ record, channel }) {
  const [selected, setSelected] = useState(null);
  const saved = record.history?.artifacts?.recordings || [];
  const source = saved.length ? saved : [record.metadata?.recording || {}];
  const records = source.flatMap((r, index) => {
    const providerId = r.provider_recording_id || r.recording_id;
    const url =
      r.recording_url ||
      r.recording_urls?.wav ||
      r.recording_urls?.mp3 ||
      (source.length === 1 ? record.recording_url : null);
    if (!providerId && !url) return [];
    const src = providerId
      ? `/api/voice/recordings/${encodeURIComponent(providerId)}/stream`
      : `/api/voice/recordings/proxy?url=${encodeURIComponent(url)}`;
    const started = r.startedAt || r.recording_started_at,
      ended = r.endedAt || r.recording_ended_at;
    return [
      {
        id: providerId || r.id || String(index),
        src,
        url,
        format: r.format,
        duration_millis: started && ended ? Math.max(0, Date.parse(ended) - Date.parse(started)) : 0,
      },
    ];
  });
  const recording = records.find((r) => r.id === selected) || records[0];
  if (!recording) return null;
  if (channel === "video" || recording.format === "mp4") {
    return (
      <video
        controls
        preload="metadata"
        playsInline
        src={recording.url || recording.src}
        className="aspect-video w-full rounded-lg bg-black"
      />
    );
  }
  return <ConversationRecording media={{ records, recording, setSelected }} />;
}

export default function InteractionRecordPreview({ interaction, onOpenChange, embedded = false, recordUrl }) {
  const tUi = useUiText();
  const id = interaction?.work_item_id || interaction?.id;
  const [record, setRecord] = useState(null),
    [error, setError] = useState(null);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        setRecord(null);
        setError(null);
      }
    });
    fetch(recordUrl || `/api/contact-center/interactions/${encodeURIComponent(id)}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || "Record unavailable");
        return payload.interaction;
      })
      .then((value) => {
        if (!controller.signal.aborted) setRecord(value);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, [id, recordUrl]);
  const channel = record?.channel || record?.interaction_type || interaction?.channel;
  const recording = record && channelDefinition(channel).capabilities.recordings
    ? <InteractionRecording record={record} channel={channel} />
    : null;
  const recordingFirst = embedded && channel === "voice";
  const facts = record
    ? [
        ["From", record.from_number],
        ["To", record.to_number],
        ["Queue", record.queue_name],
        ...(embedded ? [["Agent", interaction?.agent]] : []),
        ["Started", record.created_at && new Date(record.created_at).toLocaleString(tUi.locale)],
        ["Closed", record.terminal_at && new Date(record.terminal_at).toLocaleString(tUi.locale)],
        ["Disposition", record.wrapup_code_names?.join(", ")],
      ]
    : [];
  const body = error ? (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  ) : !record ? (
    <div className="space-y-4">
      <Skeleton className="h-16" />
      <Skeleton className="h-48" />
    </div>
  ) : (
    <div className="space-y-5">
      {recordingFirst && recording}
      <div className="flex flex-wrap gap-2">
        <Badge variant="secondary">{operationalStatusLabel(tUi, record.state)}</Badge>
        <Badge variant="outline">{operationalStatusLabel(tUi, record.direction)}</Badge>
      </div>
      {embedded ? (
        <JourneyFactTiles facts={facts} />
      ) : (
        <dl className="grid grid-cols-2 gap-4 text-xs">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt className="text-muted-foreground">{tUi(label)}</dt>
              <dd className="mt-1 break-words">{value || "—"}</dd>
            </div>
          ))}
        </dl>
      )}
      {!recordingFirst && recording}
      {!embedded && <div className="space-y-3">
        <h3 className="text-sm font-semibold">{tUi("Interaction journey")}</h3>
        {(record.acd_segments || []).map((segment) => (
          <div key={segment.id} className="border-l-2 pl-3 text-xs">
            <p className="font-medium">
              {segment.agent_name ||
                segment.agent_username ||
                segment.agent_id ||
                segment.queue_name ||
                segment.kind}
            </p>
            <p className="mt-1 text-muted-foreground">
              {segment.outcome || segment.kind} · {new Date(segment.started_at).toLocaleString(tUi.locale)}
            </p>
          </div>
        ))}
      </div>}
    </div>
  );
  if (embedded) return <div className="space-y-4 overflow-y-auto p-5">{body}</div>;
  return (
    <Dialog open={Boolean(id)} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle className="flex items-center gap-3">
          <InteractionChannel channel={channel} />
          {tUi("Interaction record")}
        </DialogTitle>
        <DialogDescription>{tUi("Historical evidence from your interaction. Read only.")}</DialogDescription>
        {body}
      </DialogContent>
    </Dialog>
  );
}
