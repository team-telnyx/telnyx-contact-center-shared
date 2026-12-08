import { getVoiceApplication } from "../telnyx-voice-apps.js";

// The local flow ID identifies the webhook and signed generator metadata.
// Only the application attached to that flow owns its public SIP address.
export async function flowSipUri(flow, user, readApplication = getVoiceApplication) {
  const id = flow?.telnyx_voice_app_id;
  if (!id || !/^[a-zA-Z0-9_-]+$/.test(id) || !["gen", "username"].includes(user)) return null;
  const app = await readApplication(id);
  const label = app?.sip_subdomain;
  if (app?.id !== id || app.active === false || typeof label !== "string" ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) return null;
  return `sip:${user}@${label}.sip.telnyx.com`;
}

export function missingSipRoute(application) {
  if (application.sip_subdomain || !application.id) return {};
  return {
    sip_subdomain: `cc-${application.id}`,
    sip_subdomain_receive_settings: application.sip_subdomain_receive_settings || "from_anyone",
  };
}
