import { randomInt } from "node:crypto";
import { isSupportedCountry, parsePhoneNumberFromString } from "libphonenumber-js";
import { phoneChannels } from "./channels.mjs";

// Verify has its own profiles. OTPs must never enter the agent messaging pipeline.
export class MfaError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

async function request(path, body) {
  const key = process.env.TELNYX_API_KEY;
  if (!key) throw new MfaError("Configure TELNYX_API_KEY before enabling Telnyx Verify.", 503);
  let response;
  try {
    response = await fetch("https://api.telnyx.com/v2" + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new MfaError("Cannot reach Telnyx Verify. Try again later.", 503);
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.data) {
    if (path.endsWith("/actions/verify") && [400, 404, 422].includes(response.status)) return null;
    if (response.status === 429) throw new MfaError("Too many attempts. Wait and try again.", 429);
    if (path.startsWith("/verifications/")) {
      throw new MfaError("Verification unavailable. Try again later.", 502);
    }
    throw new MfaError("Telnyx Verify profile settings could not be confirmed.", 502);
  }
  return result;
}

function id(value) {
  if (!/^[\da-f-]{36}$/i.test(value)) throw new MfaError("Invalid Telnyx Verify resource.", 502);
  return value;
}

export function destinations(input) {
  const codes = [
    ...new Set(
      String(input || "")
        .toUpperCase()
        .split(/[,\s]+/)
        .filter(Boolean),
    ),
  ].sort();
  if (!codes.length || codes.length > 200 || codes.some((code) => !isSupportedCountry(code))) {
    throw new MfaError("Enter two-letter country codes, for example PL, DE.");
  }
  return codes;
}

export function allowedPhone(phone, countries) {
  const number = phone && parsePhoneNumberFromString(phone, { extract: false });
  return Boolean(
    number?.country && number.number === phone && number.isPossible() && countries?.includes(number.country),
  );
}

function settings(method, countries) {
  const base = { default_verification_timeout_secs: 300, whitelisted_destinations: countries };
  if (method === "whatsapp") return base; // Telnyx-managed sender and authentication template.
  const app = { ...base, app_name: "Telnyx Contact Center" };
  return method === "sms" ? { ...app, code_length: 6, alpha_sender: "Telnyx" } : { ...app, code_length: 6 };
}

function matches(profile, method, countries) {
  const actual = profile[method];
  if (!actual || Number(actual.default_verification_timeout_secs) !== 300) return false;
  if (actual.whitelisted_destinations?.slice().sort().join() !== countries.join()) return false;
  if (method === "whatsapp") return !actual.waba_id && !actual.sender_phone_number && !actual.template_id;
  if (actual.app_name !== "Telnyx Contact Center") return false;
  return Number(actual.code_length) === 6 && (method !== "sms" || actual.alpha_sender === "Telnyx");
}

export async function provisionProfile(name, countries, channels, api = request) {
  if (!channels.length || channels.some((method) => !phoneChannels.includes(method)))
    throw new MfaError("Unsupported channel.");
  // A deterministic, installation-specific name makes a lost POST response recoverable.
  let found;
  for (let page = 1; !found; page++) {
    const { data, meta } = await api("/verify_profiles?page[number]=" + page + "&page[size]=25");
    found = data.find((item) => item.name === name);
    if (page >= (meta?.total_pages || 1)) break;
  }
  const config = Object.fromEntries(channels.map((method) => [method, settings(method, countries)]));
  const profile = found || (await api("/verify_profiles", { name, ...config })).data;
  const { data } = await api("/verify_profiles/" + id(profile.id));
  if (
    data.id !== profile.id ||
    data.name !== name ||
    !channels.every((method) => matches(data, method, countries))
  ) {
    throw new MfaError("Telnyx Verify profile settings could not be confirmed.", 502);
  }
  return data.id;
}

export async function sendCode(method, profile, phone, countries, api = request) {
  if (!phoneChannels.includes(method) || !allowedPhone(phone, countries)) {
    throw new MfaError("This verification method is unavailable for your number.", 403);
  }
  const { data: current } = await api("/verify_profiles/" + id(profile));
  if (current.id !== profile || !matches(current, method, countries)) {
    throw new MfaError("Check the Telnyx Verify channel and profile settings.", 503);
  }
  // WhatsApp has no writable profile code_length. Telnyx checks the custom
  // code by verification ID. Never persist it or return the provider payload.
  const { data } = await api("/verifications/" + method, {
    phone_number: phone,
    verify_profile_id: profile,
    timeout_secs: 300,
    ...(method === "whatsapp" ? { custom_code: String(randomInt(100000, 1000000)) } : {}),
  });
  if (
    data.type !== method ||
    data.status !== "pending" ||
    data.verify_profile_id !== profile ||
    data.phone_number !== phone
  ) {
    throw new MfaError("Telnyx did not confirm the verification request.", 502);
  }
  return id(data.id);
}

export async function checkCode(verification, code, api = request) {
  const result = await api("/verifications/" + id(verification) + "/actions/verify", { code });
  return result?.data?.response_code === "accepted";
}
