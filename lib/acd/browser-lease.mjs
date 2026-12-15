// A hidden browser may wake just once per minute. Allow one such interval
// plus scheduling and network jitter, including during WebRTC takeover.
export const BROWSER_LEASE_SECONDS = 90;
