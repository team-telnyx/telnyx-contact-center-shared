"use client";

import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { sendWidgetVoiceMessage } from "@/lib/widgets/voice-message.mjs";
import WidgetIcon from "./WidgetIcon";

async function imageData(file) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 5 * 1048576) throw new Error("Choose a PNG, JPEG or WebP image up to 5 MiB.");
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height > 24000000) throw new Error("Choose an image smaller than 24 megapixels.");
    const scale = Math.min(1, 1536 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/jpeg", 0.82);
    if (url.length > 900000) throw new Error("Choose a smaller image.");
    return { url, name: file.name };
  } finally { bitmap.close(); }
}

export default function VoiceMessageComposer({ client, active, config, ui, connectionType, textInput = true, imagesAvailable = true }) {
  const upload = useRef(null), pending = useRef(null), generation = useRef(0), busyRef = useRef(false), messageInput = useRef(null);
  const [input, setInput] = useState("");
  const [attachment, setAttachment] = useState(null), [sent, setSent] = useState([]), [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(false), [sending, setSending] = useState(false), [error, setError] = useState("");
  const footer = config.components.footer;
  const imagesEnabled = config.channels.messaging.aiImages && imagesAvailable;
  useEffect(() => {
    const currentGeneration = generation.current;
    return () => {
      generation.current = currentGeneration + 1;
      pending.current?.abort(new Error("Conversation closed"));
    };
  }, [client, active, connectionType, imagesEnabled]);
  async function select(event) {
    const file = event.target.files?.[0]; event.target.value = "";
    if (!file || !imagesEnabled || !active || busyRef.current) return;
    const attempt = generation.current;
    busyRef.current = true; setLoading(true); setError("");
    try { const image = await imageData(file); if (attempt === generation.current) setAttachment(image); }
    catch (failure) { if (attempt === generation.current) setError(failure.message); }
    finally { busyRef.current = false; setLoading(false); }
  }
  async function send(event) {
    event.preventDefault();
    const image = imagesEnabled ? attachment : null;
    if (!active || !client || busyRef.current || (!input.trim() && !image)) return;
    const attempt = generation.current;
    const controller = new AbortController(); pending.current = controller;
    busyRef.current = true; setSending(true); setError("");
    try {
      await sendWidgetVoiceMessage({ client, connectionType, text: textInput ? input : "", imageUrl: image?.url, signal: controller.signal });
      if (attempt !== generation.current) return;
      if (image) setSent(current => [...current.slice(-5), image]);
      setAttachment(null); setInput("");
      window.requestAnimationFrame(() => { if (attempt === generation.current) messageInput.current?.focus({ preventScroll: true }); });
    } catch (failure) { if (attempt === generation.current) setError(failure.message || config.content.sendFailedMessage); }
    finally { pending.current = null; busyRef.current = false; setSending(false); }
  }
  const busy = sending || loading;
  const buttonStyle = { width: footer.buttonSize, height: footer.buttonSize, borderRadius: config.theme.shape.buttonRadius };
  const thumbnails = imagesEnabled ? (attachment ? [...sent, attachment] : sent) : [];
  return <>
    {loading && <Skeleton className="mb-2 h-14 w-16" aria-label="Preparing image" />}
    {thumbnails.length > 0 && <div className="mb-2 flex gap-2 overflow-x-auto" aria-label={attachment ? "Images to send" : "Sent images"}>
      {thumbnails.map((image, index) => <div key={index} className="relative shrink-0">
        <button type="button" onClick={() => setPreview(image)} aria-label={`Preview ${image.name}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={image.url} alt={image.name} className="h-14 w-16 rounded border object-cover" />
        </button>
        {image === attachment && <button type="button" disabled={busy} className="absolute right-0 top-0 rounded-full bg-slate-900 p-1 text-white" aria-label={`Remove ${image.name}`} onClick={() => setAttachment(null)}><WidgetIcon name="x" size={12} /></button>}
      </div>)}
    </div>}
    {error && <p role="alert" className="mb-2 text-xs text-red-600">{error}</p>}
    {!textInput && <p role="status" className="mb-2 text-xs">{imagesEnabled ? "Attach an image, then ask your question aloud." : "Speak to this assistant. Text input is unavailable during this call."}</p>}
    <form className="flex items-center gap-2" onSubmit={send}>
      {imagesEnabled && <>
        <input ref={upload} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={select} disabled={!active || busy} />
        <button type="button" disabled={!active || busy} onClick={() => upload.current?.click()} aria-label="Attach image" className="grid shrink-0 place-items-center disabled:opacity-50" style={buttonStyle}><WidgetIcon name="image-plus" fallback="image" size={footer.iconSize} /></button>
      </>}
      <input ref={messageInput} disabled={!active || busy || !textInput} value={input} onChange={event => setInput(event.target.value)} maxLength={8000} className="min-w-0 flex-1 border px-3 disabled:opacity-60" placeholder={config.content.inputPlaceholder} aria-label={config.content.inputPlaceholder} style={{ height: footer.buttonSize, backgroundColor: config.theme.colors.inputBackground, color: config.theme.colors.inputText, borderColor: config.theme.colors.border, borderRadius: config.theme.shape.inputRadius, fontSize: config.theme.typography.messageSize }} />
      <button disabled={!active || busy || (!(textInput && input.trim()) && !(imagesEnabled && attachment))} type="submit" aria-label={ui.aria.send} className="grid shrink-0 place-items-center disabled:opacity-50" style={{ ...buttonStyle, backgroundColor: footer.buttonBackgroundColor, color: footer.buttonTextColor }}><WidgetIcon name={footer.sendIcon} fallback="send" size={footer.iconSize} /></button>
    </form>
    <Dialog open={Boolean(preview)} onOpenChange={open => { if (!open) setPreview(null); }}>
      <DialogContent className="max-w-[95vw] p-3"><DialogTitle className="sr-only">Image preview</DialogTitle><DialogDescription className="sr-only">{preview?.name}</DialogDescription>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {preview && <img src={preview.url} alt={preview.name} className="max-h-[85dvh] w-full object-contain" />}
      </DialogContent>
    </Dialog>
  </>;
}
