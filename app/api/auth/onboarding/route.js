import { begin, advance, publicConfig } from "@/lib/accounts/onboarding.mjs";
import { reply, readBody, failure } from "@/lib/mfa/http.mjs";
export async function GET() {
  try {
    return reply(await publicConfig());
  } catch (e) {
    return failure(e);
  }
}
export async function POST(request) {
  try {
    const input = await readBody(request);
    const ip =
      request.headers.get("x-real-ip") || request.headers.get("x-forwarded-for")?.split(",")[0] || "unknown";
    const result = await (input.action === "begin" ? begin : advance)(input, ip);
    return reply(result, result.mfaRequired ? 403 : 200);
  } catch (e) {
    return failure(e);
  }
}
