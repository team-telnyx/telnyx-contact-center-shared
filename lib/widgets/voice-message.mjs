// Native avatars acknowledge the image before the text turn. WebRTC sends text
// and images together through the SDK's conversation message.
export async function sendWidgetVoiceMessage({ client, connectionType, text, imageUrl, signal, timeoutMs = 15000 }) {
  signal?.throwIfAborted();
  const spokenOnly = connectionType === "telnyx-avatar" && client.capabilities?.textInput === false;
  if (spokenOnly && text.trim()) throw new Error("Speak to this assistant. You can attach an image, then ask your question aloud.");
  const message = text.trim() || (imageUrl ? "Please describe this image." : "");
  if (!message) return;
  if (connectionType !== "telnyx-avatar") {
    await client.sendConversationMessage(message, imageUrl ? [imageUrl] : []);
    return;
  }
  if (imageUrl) await new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer);
      client.off("assistant.event", onEvent);
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error); else resolve();
    };
    const onEvent = frame => {
      if (frame.type === "widget.image.accepted") finish();
      if (frame.type === "widget.image.rejected") finish(new Error(frame.message || "Image upload failed. Try again."));
    };
    const onAbort = () => finish(signal.reason || new Error("Conversation closed"));
    const timer = setTimeout(() => finish(new Error("Image upload timed out. Try again.")), timeoutMs);
    client.on("assistant.event", onEvent);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      signal?.throwIfAborted();
      client.send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_image", image_url: imageUrl }] } });
    } catch (error) { finish(error); }
  });
  signal?.throwIfAborted();
  if (!spokenOnly) await client.sendConversationMessage(message);
}
