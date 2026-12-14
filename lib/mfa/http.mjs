import { MfaError } from "./verify.mjs";

export function reply(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

export function failure(error) {
  if (error?.constraint === "cc_mobile_owner") return reply({ error: error.message }, 409);
  if (error instanceof MfaError) return reply({ error: error.message }, error.status);
  return reply({ error: "Verification unavailable. Try again later." }, 503);
}

export async function readBody(request) {
  if (request.headers.get("sec-fetch-site") === "cross-site" ||
      !request.headers.get("content-type")?.startsWith("application/json")) throw new MfaError("Invalid request.", 403);
  return request.json();
}
