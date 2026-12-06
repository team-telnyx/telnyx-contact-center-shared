// Hard Phones CTI — driver registry (Phase 2)
//
// Resolves the right CTI driver for a phone:
//   polycom    → REST API driver (requires reachable phone IP)
//   yealink    → Action URI driver (requires reachable phone IP)
//   audiocodes → Telnyx fallback driver (no native phone CTI)
// Any phone can force the fallback with settings.cti_mode = "telnyx".
// Any phone can use the outbound LAN bridge with settings.cti_mode = "local_bridge".
import { audioCodesDriver } from "./drivers/audiocodes.mjs";
import { polycomDriver } from "./drivers/polycom.mjs";
import { yealinkDriver } from "./drivers/yealink.mjs";
import { createTelnyxFallbackDriver } from "./drivers/telnyx-fallback.mjs";
import { createLocalBridgeDriver } from "./drivers/local-bridge.mjs";
import { synchronizePolycomLineLabel } from "./polycom-provisioning.mjs";
import { withRuntimeAdminPassword } from "./admin-password.mjs";

export const CTI_ACTIONS = ["dial", "answer", "hangup", "hold", "resume", "mute", "unmute", "send_dtmf", "status", "reprovision", "reboot"];

export function resolveCtiDriver(phone, { pool = null, baseUrl = "" } = {}) {
  const mode = String(phone?.settings?.cti_mode || "").toLowerCase();
  const vendor = String(phone?.vendor || "").toLowerCase();
  if (vendor === "audiocodes" && mode === "sip_controller") return audioCodesDriver;
  if (["audiocodes","polycom","yealink"].includes(vendor) && mode === "desktop_bridge") return createLocalBridgeDriver({ pool, baseUrl });
  if (mode === "telnyx") return createTelnyxFallbackDriver({ pool, baseUrl });
  // AudioCodes 4xxHD does not expose a compatible local HTTP CTI API here.
  // Even if a local bridge is assigned for discovery/reachability, call control
  // must use the Telnyx SIP fallback driver instead of sending unsupported
  // bridge commands to the phone web UI.
  if (vendor === "audiocodes") return createTelnyxFallbackDriver({ pool, baseUrl });
  if (mode === "local_bridge") return createLocalBridgeDriver({ pool, baseUrl });
  if (vendor === "polycom") return polycomDriver;
  if (vendor === "yealink") return yealinkDriver;
  // AudioCodes and anything unknown → server-side control via Telnyx
  return createTelnyxFallbackDriver({ pool, baseUrl });
}

export function resolveCtiDriverForAction(phone, action, context = {}) {
  const mode = String(phone?.settings?.cti_mode || "").toLowerCase();
  const vendor = String(phone?.vendor || "").toLowerCase();
  const normalizedAction = String(action || "").toLowerCase();
  if (vendor === "audiocodes" && mode === "local_bridge" && normalizedAction === "status") {
    return createLocalBridgeDriver(context);
  }
  return resolveCtiDriver(phone, context);
}

function isAudioCodesLocalBridgeStatus(phone, action) {
  const mode = String(phone?.settings?.cti_mode || "").toLowerCase();
  const vendor = String(phone?.vendor || "").toLowerCase();
  return vendor === "audiocodes" && mode === "local_bridge" && String(action || "").toLowerCase() === "status";
}

function mergeAudioCodesHybridStatus(localStatus, telnyxStatus) {
  return {
    ...(localStatus || {}),
    ok: Boolean(localStatus?.ok || telnyxStatus?.ok),
    reachable: localStatus?.reachable ?? null,
    call: telnyxStatus?.call || null,
    line: localStatus?.line || null,
    telnyx: telnyxStatus || null,
  };
}

// Execute a named CTI action against a phone through its driver. Returns a
// normalized { ok, reason?, ... } result.
export async function executeCtiAction(phone, action, params = {}, context = {}) {
  phone = withRuntimeAdminPassword(phone);
  if (isAudioCodesLocalBridgeStatus(phone, action)) {
    const localDriver = createLocalBridgeDriver(context);
    const telnyxDriver = createTelnyxFallbackDriver(context);
    const localStatus = await localDriver.status(phone);
    const telnyxStatus = await telnyxDriver.status(phone);
    return mergeAudioCodesHybridStatus(localStatus, telnyxStatus);
  }
  const driver = resolveCtiDriverForAction(phone, action, context);
  switch (String(action || "")) {
    case "dial":
      return driver.dial(phone, params.number, params);
    case "answer":
      return driver.answer(phone, params);
    case "hangup":
      return driver.hangup(phone, params);
    case "hold":
      return driver.hold(phone, params);
    case "resume":
      return driver.resume(phone, params);
    case "mute":
      return driver.mute(phone, true, params);
    case "unmute":
      return driver.mute(phone, false, params);
    case "send_dtmf":
      return driver.sendDtmf(phone, params.digits, params);
    case "status":
      return driver.status(phone);
    case "reprovision":
      if (driver === polycomDriver && context.pool) {
        const synchronized = await synchronizePolycomLineLabel(context.pool,phone);
        if (!synchronized.ok) return synchronized;
      }
      return driver.reprovision(phone);
    case "reboot":
      return typeof driver.reboot === "function" ? driver.reboot(phone) : { ok: false, reason: "reboot_not_supported" };
    default:
      return { ok: false, reason: "unknown_action" };
  }
}
