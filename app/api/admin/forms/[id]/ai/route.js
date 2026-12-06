import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/route";
import { z } from "zod";
import { withPermission } from "@/lib/authz/guard";
import { generateFormEdits } from "@/lib/forms/form-ai";
import { isQualityInferenceModel } from "@/lib/quality/models.mjs";
import { buildTelnyxV2Url } from "@/lib/telnyx";

const input = z.object({
  prompt: z.string().trim().min(1).max(12000),
  currentForm: z.record(z.string(), z.unknown()),
  activePageId: z.string().optional(),
  selectedFieldId: z.string().optional(),
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(2000) })).max(6).optional(),
  model: z.string().trim().min(1).max(200).optional(),
});

function failure(error, status) {
  return NextResponse.json({ ok: false, error, operations: [], validation: { ok: false, errors: [{ message: error }] } }, { status });
}

async function POST_handler(request, _context, authz) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return failure("Unauthorized", 401);
  const body = await request.json().catch(() => null);
  const parsed = input.safeParse({ ...body, currentForm: body?.currentForm ?? body?.form });
  if (!parsed.success) return failure("Invalid form edit request.", 400);
  const { model, ...context } = parsed.data;
  const apiKey = process.env.TELNYX_CHAT_API_KEY || process.env.TELNYX_API_KEY;
  if (!apiKey) return failure("Telnyx Chat Completions is not configured.", 503);
  try {
    if (model) {
      if (!authz.can("ai_models:read")) return failure("Forbidden", 403);
      const catalog = await fetch(buildTelnyxV2Url("/ai/openai/models"), {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
        cache: "no-store",
      });
      if (!catalog.ok) return failure("Model catalog unavailable.", 502);
      const { data } = await catalog.json();
      if (!data?.some(item => item.id === model && isQualityInferenceModel(item))) {
        return failure("Choose an available inference model.", 400);
      }
    }
    const result = await generateFormEdits({ ...context, apiKey, preferredModel: model, signal: request.signal });
    const { operations, form, validation, reason, attempts } = result;
    const outOfScope = !operations.length && reason === "out_of_scope";
    return NextResponse.json({ ok: true, operations, form, validation, ai: { used: true, reason, outOfScope, model: result.model, attempts } });
  } catch (error) {
    if (error.name === "TimeoutError") return failure("The AI request timed out.", 504);
    if (error.name === "AiModelNotConfiguredError") return failure(error.message, 503);
    const message = /^(Telnyx Chat Completions failed|The generated changes failed)/.test(error.message)
      ? error.message : "The AI request failed. Please try again.";
    return failure(message, 502);
  }
}

export const POST = withPermission("forms:ai", POST_handler, { route: "/api/admin/forms/[id]/ai" });
