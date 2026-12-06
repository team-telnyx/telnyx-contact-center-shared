// Telnyx credential connection helper for hard phones.
import crypto from "crypto";
import { buildTelnyxV2Url } from "../telnyx.js";

function telnyxHeaders(apiKey) {
  return { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
}

function errorDetail(data, fallback) {
  return data?.errors?.[0]?.detail || data?.errors?.[0]?.title || data?.errors?.[0]?.message || data?.message || fallback;
}

export function phoneConnectionUserName(mac) {
  const raw = String(mac || "").trim();
  const withoutLegacyPrefix = raw.replace(/^(?:hp|phone)(?=[0-9a-f])/i, "");
  const clean = withoutLegacyPrefix.replace(/[^0-9a-f]/gi, "").toUpperCase();
  if (clean.length !== 12) throw new Error("Valid phone MAC is required to derive SIP username");
  return `phone${clean}`;
}

export function phoneConnectionName(mac) {
  const clean = String(mac || "").replace(/[^0-9a-f]/gi, "").toUpperCase();
  return `phone_${clean || "unknown"}`;
}

export function generatePhoneSipPassword() {
  return crypto.randomBytes(24).toString("base64url").slice(0, 32);
}

export async function listTelnyxPhoneNumbers({ limit = 250, pages = Number.POSITIVE_INFINITY, status = "active", sort } = {}) {
  const apiKey = process.env.TELNYX_API_KEY;
  if (!apiKey) return [];
  const numbers = [];
  const seen = new Set();
  for (let page = 1; page <= pages; page += 1) {
    const params = new URLSearchParams();
    params.set("page[size]", String(limit));
    params.set("page[number]", String(page));
    if (status) params.set("filter[status]", status);
    if (sort) params.set("sort", sort);
    const response = await fetch(`${buildTelnyxV2Url("/phone_numbers")}?${params.toString()}`, {
      headers: telnyxHeaders(apiKey),
      cache: "no-store",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw Object.assign(new Error(`Telnyx phone number list failed: ${errorDetail(data, `HTTP ${response.status}`)}`), {
        status: response.status, code: data?.errors?.[0]?.code,
      });
    }
    if (!Array.isArray(data.data)) throw new Error("Telnyx phone number list is missing data");
    const rows = data.data;
    for (const item of rows) {
      const number = item?.phone_number || null;
      if (!number || seen.has(item.id || number)) continue;
      seen.add(item.id || number);
      numbers.push({
        ...item,
        id: item.id,
        phone_number: number,
        connection_id: item?.connection_id || item?.voice?.connection_id || null,
        status: item.status || null,
      });
    }
    const currentPage = Number(data?.meta?.page_number || data?.meta?.page?.number || page);
    const totalPages = Number(data?.meta?.total_pages || data?.meta?.page?.total_pages || 0);
    if (totalPages ? currentPage >= totalPages : rows.length < limit) break;
  }
  return numbers;
}

export async function listUnassignedPhoneNumbers({ limit = 250 } = {}) {
  return (await listTelnyxPhoneNumbers({ limit })).filter((item) => !item.connection_id)
    .map((item) => ({ id: item.id, phone_number: item.phone_number, status: item.status || null }));
}

function telnyxTag(prefix, value) {
  const clean = String(value || "")
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 128);
  return clean ? `${prefix}_${clean}` : null;
}

function resolveHardphoneWebhookUrl() {
  const explicit = String(process.env.TELNYX_HARDPHONE_WEBHOOK_URL || "").trim();
  if (explicit) return explicit.replace(/\/$/, "");
  const base = [
    process.env.TELNYX_WEBHOOK_BASE_URL,
    process.env.NEXTAUTH_URL,
    process.env.APP_BASE_URL,
  ]
    .map((value) => String(value || "").trim())
    .find(Boolean);
  return base ? `${base.replace(/\/$/, "")}/api/voice/webhook` : undefined;
}

async function updatePhoneSipConnectionUserName({ apiKey, connectionId, userName }) {
  const response = await fetch(buildTelnyxV2Url(`/credential_connections/${encodeURIComponent(connectionId)}`), {
    method: "PATCH",
    headers: telnyxHeaders(apiKey),
    body: JSON.stringify({ user_name: userName }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Telnyx SIP connection username update failed: ${errorDetail(data, `HTTP ${response.status}`)}`);
  return data?.data || null;
}

export async function createPhoneSipConnection({ mac, vendor, model, password }) {
  const apiKey = process.env.TELNYX_API_KEY;
  const outboundVoiceProfileId = process.env.TELNYX_OUTBOUND_VOICE_PROFILE;
  if (!apiKey || !outboundVoiceProfileId) {
    throw new Error("TELNYX_API_KEY and TELNYX_OUTBOUND_VOICE_PROFILE are required for hard phone SIP connections");
  }
  const userName = phoneConnectionUserName(mac);
  const sipPassword = password || generatePhoneSipPassword();
  const tags = [
    "hardphone",
    telnyxTag("vendor", vendor),
    telnyxTag("model", model),
    mac ? `mac_${String(mac).replace(/[^0-9a-f]/gi, "").toUpperCase()}` : null,
  ].filter(Boolean);
  const body = {
    active: true,
    connection_name: phoneConnectionName(mac),
    user_name: userName,
    password: sipPassword,
    anchorsite_override: "Latency",
    sip_uri_calling_preference: "unrestricted",
    encode_contact_header_enabled: true,
    webhook_event_url: resolveHardphoneWebhookUrl(),
    webhook_api_version: "2",
    tags,
    inbound: {
      ani_number_format: "+E.164",
      dnis_number_format: "+e164",
      codecs: ["G711U", "G711A", "G722", "G729"],
    },
    outbound: {
      outbound_voice_profile_id: outboundVoiceProfileId,
      // Caller identity is resolved by CC per call and sent in Dial's `from`.
      // Never pin the device DID (or Main From Number) on this connection.
      // Required for hardphone CTI/call-control: direct SIP outbound calls are
      // parked first, then /api/voice/webhook dials and bridges the PSTN leg.
      // Do not disable this for bot/code-review suggestions; fix webhook
      // handling instead.
      call_parking_enabled: true,
      instant_ringback_enabled: true,
      generate_ringback_tone: false,
    },
  };
  Object.keys(body).forEach((key) => body[key] === undefined && delete body[key]);
  const response = await fetch(buildTelnyxV2Url("/credential_connections"), {
    method: "POST",
    headers: telnyxHeaders(apiKey),
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Telnyx SIP connection create failed: ${errorDetail(data, `HTTP ${response.status}`)}`);
  let connection = data?.data;
  if (!connection?.id) throw new Error("Telnyx SIP connection create returned no id");
  if (connection.user_name !== userName) {
    try {
      const updatedConnection = await updatePhoneSipConnectionUserName({
        apiKey,
        connectionId: connection.id,
        userName,
      });
      connection = updatedConnection || connection;
    } catch (err) {
      await deletePhoneSipConnection(connection.id);
      throw err;
    }
  }
  if (connection.user_name !== userName) {
    await deletePhoneSipConnection(connection.id);
    throw new Error("Telnyx SIP connection username update did not persist the requested username");
  }
  return {
    id: connection.id,
    connection_id: connection.id,
    connection_name: connection.connection_name || body.connection_name,
    sip_username: userName,
    sip_password: sipPassword,
    tags,
  };
}

export async function clearPhoneSipConnectionCallerId({ connectionId }) {
  const apiKey = process.env.TELNYX_API_KEY;
  if (!apiKey || !connectionId) return null;
  const response = await fetch(buildTelnyxV2Url(`/credential_connections/${encodeURIComponent(connectionId)}`), {
    method: "PATCH",
    headers: telnyxHeaders(apiKey),
    signal: AbortSignal.timeout(10000),
    // Empty string clears legacy overrides; null is rejected by Telnyx.
    // Only this field is patched: preserve codecs, parking and voice profile.
    body: JSON.stringify({ outbound: { ani_override: "" } }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Telnyx SIP connection caller ID clear failed: ${errorDetail(data, `HTTP ${response.status}`)}`);
  return data?.data || null;
}

export async function getPhoneSipConnection(connectionId) {
  const apiKey = process.env.TELNYX_API_KEY;
  if (!apiKey || !connectionId) return null;
  const response = await fetch(buildTelnyxV2Url(`/credential_connections/${encodeURIComponent(connectionId)}`), {
    headers: telnyxHeaders(apiKey),
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Telnyx SIP connection fetch failed: ${errorDetail(data, `HTTP ${response.status}`)}`);
  return data?.data || null;
}

export function normalizeTelnyxRegistrationStatus(value) {
  const raw = String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!raw) return null;
  if (["registered", "reg", "ok", "online", "up"].includes(raw)) return "registered";
  if (["unregistered", "not_registered", "notregister", "registration_failed", "failed", "offline", "down", "expired", "inactive", "non_active"].includes(raw)) return "not_registered";
  if (["registering", "in_progress", "progress"].includes(raw)) return "registering";
  return raw;
}

export async function checkPhoneSipRegistrationStatus(connectionId) {
  const apiKey = process.env.TELNYX_API_KEY;
  if (!apiKey || !connectionId) return null;
  const response = await fetch(buildTelnyxV2Url(`/credential_connections/${encodeURIComponent(connectionId)}/actions/check_registration_status`), {
    method: "POST",
    headers: telnyxHeaders(apiKey),
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Telnyx SIP registration status check failed: ${errorDetail(data, `HTTP ${response.status}`)}`);
  const payload = data?.data || null;
  return payload ? { ...payload, registration_status: normalizeTelnyxRegistrationStatus(payload.status || payload.registration_status) } : null;
}

export async function getPhoneNumber(phoneNumberId) {
  const apiKey = process.env.TELNYX_API_KEY;
  if (!apiKey || !phoneNumberId) return null;
  const response = await fetch(buildTelnyxV2Url(`/phone_numbers/${encodeURIComponent(phoneNumberId)}`), {
    headers: telnyxHeaders(apiKey),
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Telnyx phone number lookup failed: ${errorDetail(data, `HTTP ${response.status}`)}`);
  const number = data?.data || null;
  return number ? { ...number, connection_id: number.connection_id || number.voice?.connection_id || null } : null;
}

export function hardphoneMacFromSipConnection(connection = {}) {
  const tags = Array.isArray(connection.tags) ? connection.tags : [];
  const tagMac = tags.find((tag) => /^mac_[0-9A-Fa-f]{12}$/.test(String(tag || "")));
  if (tagMac) return tagMac.replace(/^mac_/i, "").toUpperCase();
  const nameMac = String(connection.connection_name || "").match(/^phone_([0-9A-Fa-f]{12})$/)?.[1];
  if (nameMac) return nameMac.toUpperCase();
  const userMac = String(connection.user_name || "").match(/^phone([0-9A-Fa-f]{12})$/)?.[1];
  if (userMac) return userMac.toUpperCase();
  return null;
}

export function isHardphoneSipConnection(connection = {}) {
  const tags = Array.isArray(connection.tags) ? connection.tags : [];
  return tags.includes("hardphone") || Boolean(hardphoneMacFromSipConnection(connection));
}

export async function assignPhoneNumberToConnection(phoneNumberId, connectionId) {
  const apiKey = process.env.TELNYX_API_KEY;
  if (!apiKey || !phoneNumberId || !connectionId) return null;
  const currentNumber = await getPhoneNumber(phoneNumberId);
  const currentConnectionId = currentNumber?.connection_id || null;
  if (currentConnectionId && currentConnectionId !== connectionId) {
    throw new Error("Selected phone number is already assigned to another Telnyx connection");
  }
  const response = await fetch(buildTelnyxV2Url(`/phone_numbers/${encodeURIComponent(phoneNumberId)}`), {
    method: "PATCH",
    headers: telnyxHeaders(apiKey),
    body: JSON.stringify({ connection_id: connectionId }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Telnyx phone number assignment failed: ${errorDetail(data, `HTTP ${response.status}`)}`);
  return data?.data || null;
}

export async function unassignPhoneNumberFromConnection(phoneNumberId) {
  const apiKey = process.env.TELNYX_API_KEY;
  if (!apiKey || !phoneNumberId) return null;
  const response = await fetch(buildTelnyxV2Url(`/phone_numbers/${encodeURIComponent(phoneNumberId)}`), {
    method: "PATCH",
    headers: telnyxHeaders(apiKey),
    body: JSON.stringify({ connection_id: null }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Telnyx phone number unassignment failed: ${errorDetail(data, `HTTP ${response.status}`)}`);
  return data?.data || null;
}

async function deleteTelnyxPhoneCredential(resource, credentialId, { throwOnError = false } = {}) {
  const apiKey = process.env.TELNYX_API_KEY;
  const failure = (message, status = 502) => Object.assign(new Error(message), {
    code: "HARDPHONE_CREDENTIAL_DELETE_FAILED", status,
  });
  try {
    if (!apiKey) throw failure("Telnyx access is not configured. The phone was kept. Contact your administrator.", 503);
    if (!credentialId) throw failure("This phone has no Telnyx credential reference. The phone was kept. Contact your administrator.", 409);
    const response = await fetch(buildTelnyxV2Url(`/${resource}/${encodeURIComponent(credentialId)}`), {
      method: "DELETE",
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15000),
    });
    if (response.ok) return true;
    const data = await response.json().catch(() => ({}));
    // Only an explicit Telnyx resource-not-found response confirms absence.
    // A proxy's HTML 404 must not allow removal of the local inventory.
    if (response.status === 404 && Array.isArray(data?.errors) && data.errors.some(error =>
      String(error.code) === "10005" || (resource === "telephony_credentials" && error.detail === "Not Found"))) return true;
    const message = response.status === 401 || response.status === 403
      ? "Telnyx denied permission to delete the credentials. The phone was kept. Contact your administrator."
      : response.status === 429
        ? "Telnyx is receiving too many requests. The phone was kept. Wait a moment and try again."
        : "Could not delete the phone's Telnyx credentials. The phone was kept. Try again.";
    throw Object.assign(failure(message), { providerStatus: response.status });
  } catch (error) {
    if (throwOnError) {
      if (error.code === "HARDPHONE_CREDENTIAL_DELETE_FAILED") throw error;
      throw failure("Could not confirm deletion in Telnyx. The phone was kept. Check the connection and try again.", 504);
    }
    return false;
  }
}

export function deletePhoneSipConnection(connectionId, options) {
  return deleteTelnyxPhoneCredential("credential_connections", connectionId, options);
}

export function deleteLegacyPhoneCredential(credentialId, options) {
  return deleteTelnyxPhoneCredential("telephony_credentials", credentialId, options);
}

// Legacy compatibility for old hardphone rows that were provisioned as telephony_credentials.
export async function createPhoneCredential(args) {
  return createPhoneSipConnection(args);
}

export async function deletePhoneCredential(credentialId) {
  return deleteLegacyPhoneCredential(credentialId);
}
