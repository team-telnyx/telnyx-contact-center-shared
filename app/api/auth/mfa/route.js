import { respond } from "@/lib/mfa/service.mjs";
import { failure, readBody, reply } from "@/lib/mfa/http.mjs";

export async function POST(request) {
  try {
    const body = await readBody(request);
    if (body.action === "resume") body.challenge = request.cookies.get("cc-mfa")?.value;
    const ip = request.headers.get("x-real-ip") || request.headers.get("x-forwarded-for")?.split(",")[0] || "unknown";
    return reply(await respond(body, ip));
  } catch (error) { return failure(error); }
}
