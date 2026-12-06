import { decodeMuLaw } from "../watch-audio/outbound-codec.mjs";

function decodeALaw(byte) {
  const value = byte ^ 0x55;
  const exponent = (value >> 4) & 7;
  const mantissa = ((value & 15) << 4) + 8;
  const magnitude = exponent === 0 ? mantissa : (mantissa + 256) << (exponent - 1);
  return value & 0x80 ? magnitude : -magnitude;
}

// Telnyx call media is G.711. Some standalone STT engines accept only linear PCM.
export function decodeCallMedia(bytes, codec, mediaRate = 8000, outputRate = mediaRate) {
  const decode = codec === "PCMA" ? decodeALaw : decodeMuLaw;
  const samples = Math.round(bytes.length * outputRate / mediaRate);
  const pcm = Buffer.allocUnsafe(samples * 2);
  for (let i = 0; i < samples; i++) {
    const position = i * mediaRate / outputRate;
    const left = Math.floor(position);
    const a = decode(bytes[left]);
    const b = decode(bytes[Math.min(left + 1, bytes.length - 1)]);
    pcm.writeInt16LE(Math.round(a + (b - a) * (position - left)), i * 2);
  }
  return pcm;
}
