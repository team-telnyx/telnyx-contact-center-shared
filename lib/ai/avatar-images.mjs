import sharp from "sharp";

// Decode pixels on the server. Never fetch user-supplied URLs or forward a
// visitor's tool result/session override to the assistant.
export async function avatarImageFrame(frame) {
  const item = frame?.item, content = item?.content;
  if (frame?.type !== "conversation.item.create" || item?.type !== "message" || item.role !== "user" || !Array.isArray(content) || content.length !== 1 || content[0]?.type !== "input_image") throw new Error("Invalid image message");
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(content[0].image_url || "");
  if (!match || match[2].length > 900000) throw new Error("Attach a supported image under 650 KB after resizing.");
  const decoded = sharp(Buffer.from(match[2], "base64"), { limitInputPixels: 24000000, animated: false, failOn: "error" });
  if (!["jpeg", "png", "webp"].includes((await decoded.metadata()).format)) throw new Error("Unsupported image");
  const bytes = await decoded.rotate().resize({ width: 1536, height: 1536, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
  if (bytes.length > 650000) throw new Error("Image is too large. Choose a smaller image.");
  return { type: "conversation.item.create", item: { type: "message", role: "user", buffer: true, captured_at: new Date().toISOString(), content: [{ type: "input_image", image_url: `data:image/jpeg;base64,${bytes.toString("base64")}` }] } };
}
