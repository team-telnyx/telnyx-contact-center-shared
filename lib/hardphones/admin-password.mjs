// Managed provisioning and server-side CTI must use the same password after
// rotation. Keep this at managed boundaries: onboarding still needs the actual
// current/factory password, and Electron owns its credentials locally.
export function withRuntimeAdminPassword(phone) {
  const password = String(process.env.TELNYX_PHONE_ADMIN_PASSWORD || "").trim();
  return password ? { ...phone, admin_password: password } : phone;
}

export function bridgeRegistryAdminPassword(phone) {
  return phone.cti_mode === "desktop_bridge"
    ? undefined
    : withRuntimeAdminPassword(phone).admin_password || undefined;
}
