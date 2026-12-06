// Telnyx WebRTC Region values (2.28.2). No documented region-catalog API.
// The SDK parity check must pass when upgrading @telnyx/webrtc.
export const WEBRTC_REGION_VALUES = Object.freeze([
  "auto", "eu", "us-central", "us-east", "us-west", "ca-central", "apac",
  "asia", "in", "me", "au", "sy", "south-asia",
]);

// Keep the deprecated south-asia hostname intact. During the provider rollout
// it can resolve even when asia does not; never silently migrate saved selections.
export const WEBRTC_ACCEPTED_REGIONS = WEBRTC_REGION_VALUES;
export const WEBRTC_REGIONS = Object.freeze(
  WEBRTC_REGION_VALUES.map(value => Object.freeze({ value, label: value.toUpperCase() }))
);

export function normalizeWebrtcRegion(value) {
  const normalized = String(value || "auto").trim().toLowerCase();
  return WEBRTC_REGION_VALUES.includes(normalized) ? normalized : "auto";
}

export function webrtcRegionOptions(value) {
  const region = normalizeWebrtcRegion(value);
  return region === "auto" ? {} : { region };
}
