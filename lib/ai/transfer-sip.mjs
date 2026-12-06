// Telnyx AI Assistants #1096 and Customer Portal #5066. The published
// assistant OpenAPI snapshot predates these optional transfer settings.
export const TRANSFER_SIP_REGIONS = ["US", "Europe", "Canada", "Australia", "Middle East"];
export const TRANSFER_SIP_TRANSPORTS = ["UDP", "TCP", "TLS"];
export const TRANSFER_MEDIA_ENCRYPTIONS = ["disabled", "SRTP", "DTLS"];

export function isTransferSipDestination(to) {
  return typeof to === "string" && (to.includes("@") || to.includes("{{"));
}

export function transferSettingsForSave(settings) {
  const transfer = { ...settings };
  if (!transfer.sip_region) delete transfer.sip_region;
  if (Array.isArray(transfer.targets)) {
    transfer.targets = transfer.targets.map(target => {
      const next = { ...target };
      const sip = isTransferSipDestination(next.to);
      if (!sip || !next.sip_transport_protocol) delete next.sip_transport_protocol;
      if (!sip || !next.media_encryption) delete next.media_encryption;
      return next;
    });
  }
  return transfer;
}
