import { withPermission } from "@/lib/authz/guard";
import { buildTelnyxV2Url } from "@/lib/telnyx";

async function GET_handler(request) {
  try {
    const upstream = await fetch(buildTelnyxV2Url("/speech-to-text/providers"), {
      headers: {Authorization: `Bearer ${process.env.TELNYX_API_KEY}`},
      next: {revalidate: 600}, signal: request.signal,
    });
    if (!upstream.ok) throw Error();
    const {data} = await upstream.json();
    if (!Array.isArray(data)) throw Error();
    return Response.json({models: data.map(({model, provider, service_types}) => ({model, provider, service_types}))});
  } catch {
    return Response.json({error:"Unable to load transcription providers"}, {status:502});
  }
}
export const GET = withPermission("authenticated", GET_handler, {route:"/api/stt/providers"});
