// These are Telnyx Verify endpoint names, never arbitrary client-supplied paths.
export const phoneChannels = ["whatsapp", "sms", "call"];
export const enabledChannels = (policy) => phoneChannels.filter((method) => policy[method] === true);

export function validCode(method, value) {
  return (
    typeof value === "string" &&
    (method === "recovery" ? /^[a-f0-9]{24}$/i.test(value) : /^\d{6}$/.test(value))
  );
}
