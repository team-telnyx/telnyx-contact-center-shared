import { resolveWebhookBaseUrl } from "@/lib/webhook-base-url.mjs";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { withPermission } from "@/lib/authz/guard";
import { permittedDefinition, permittedObject } from "@/lib/processes/http";
import { VoiceFlowDb } from "@/lib/pgdb-voice-flows";
import { generateFlow } from "@/lib/flows/copilot.mjs";
import { flowQueues } from "@/lib/flows/queues.mjs";
import { isQualityInferenceModel } from "@/lib/quality/models.mjs";
import { buildTelnyxV2Url } from "@/lib/telnyx";

const id = z.string().min(1).max(256);
const input = z.object({
  prompt: z.string().trim().min(1).max(12000),
  nodes: z
    .array(
      z
        .object({
          id,
          data: z
            .object({
              nodeType: id,
              config: z.record(z.string(), z.unknown()).optional(),
            })
            .passthrough(),
          position: z.object({ x: z.number(), y: z.number() }),
        })
        .passthrough(),
    )
    .max(250),
  edges: z
    .array(z.object({ id, source: id, target: id }).passthrough())
    .max(750),
  kind: z.enum(["call", "app", "process"]),
  selectedId: id.optional(),
  templateId: z
    .string()
    .regex(/^[a-z]+[0-4]$/)
    .max(24)
    .optional(),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        text: z.string().max(2000),
      }),
    )
    .max(6)
    .optional(),
  model: id.optional(),
});
const failure = (error, status) =>
  NextResponse.json({ ok: false, error }, { status });

async function handler(request, { params }, authz) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.email) return failure("Unauthorized", 401);
  const { id: flowId } = await params;
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return failure("Invalid flow request.", 400);
  const { model, kind, ...draft } = parsed.data;
  const permitted =
    kind === "process"
      ? permittedDefinition(authz, "process_definitions:update", flowId) &&
        permittedDefinition(authz, "process_definitions:read", flowId)
      : permittedObject(authz, "call_flows:update", "call_flows", flowId) &&
        permittedObject(authz, "call_flows:read", "call_flows", flowId);
  if (!permitted || (model && !authz.can("ai_models:read")))
    return failure("Forbidden", 403);
  const flow = await VoiceFlowDb.getFlowById(flowId, null);
  if (!flow) return failure("Flow not found", 404);
  const actual =
    flow.metadata?.flowKind ||
    ((flow.nodes || []).some((n) =>
      ["form_submit", "http_request"].includes(n.data?.nodeType),
    )
      ? "app"
      : "call");
  if (actual !== kind) return failure("Flow type mismatch.", 409);
  const apiKey = process.env.TELNYX_CHAT_API_KEY || process.env.TELNYX_API_KEY;
  if (!apiKey)
    return failure("Telnyx Chat Completions is not configured.", 503);
  try {
    if (model) {
      const response = await fetch(buildTelnyxV2Url("/ai/openai/models"), {
        headers: { Authorization: "Bearer " + apiKey },
        cache: "no-store",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      });
      if (!response.ok) return failure("Model catalog unavailable.", 502);
      const { data } = await response.json();
      if (!data?.some((m) => m.id === model && isQualityInferenceModel(m)))
        return failure("Choose an available inference model.", 400);
    }
    const queues = kind === "call" ? await flowQueues(authz) : [];
    const generated = await generateFlow(
      {
        ...draft,
        kind,
        flowId,
        queues,
        voiceAppId: flow.telnyx_voice_app_id,
        origin: resolveWebhookBaseUrl({ requestUrl: request.url }),
      },
      { apiKey, preferredModel: model, signal: request.signal },
    );
    return NextResponse.json(
      { ok: true, ...generated },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error.name === "TimeoutError")
      return failure("The AI request timed out.", 504);
    if (error.name === "AiModelNotConfiguredError")
      return failure(error.message, 503);
    return failure(
      /^(Telnyx Chat Completions failed|Invalid flow proposal)/.test(
        error.message,
      )
        ? error.message
        : "The AI request failed. Please try again.",
      502,
    );
  }
}

export const POST = withPermission(
  ["call_flows:update", "process_definitions:update"],
  handler,
  { route: "/api/voice/flows/[id]/ai" },
);
