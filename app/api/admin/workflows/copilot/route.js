import { z } from "zod";
import { permittedObject } from "@/lib/processes/http";
import { withPermission } from "@/lib/authz/guard";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { buildTelnyxV2Url } from "@/lib/telnyx";
import { isQualityInferenceModel } from "@/lib/quality/models.mjs";
import { generateWorkflow } from "@/lib/agent-assist/workflow-copilot.mjs";
import { workflowDraft } from "@/lib/agent-assist/workflow-draft.mjs";
import { saveWorkflowDraft } from "@/lib/agent-assist/save-workflow-draft.mjs";

const workflowId = z.string().uuid().nullish();
const requestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    workflowId,
    revision: z.string().max(100000).nullable(),
    draft: workflowDraft,
  }),
  z.object({
    action: z.literal("generate"),
    workflowId,
    prompt: z.string().trim().min(1).max(12000),
    workflow: workflowDraft.extend({
      name: z.string().max(255).optional(),
      category: z.string().max(100).nullish(),
      stages: z.array(workflowDraft.shape.stages.element).max(40),
    }),
    templateId: z.string().max(40).optional(),
    selected: z.string().max(80).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    history: z
      .array(
        z.object({
          role: z.enum(["user", "assistant"]),
          text: z.string().max(2000),
        }),
      )
      .max(6)
      .optional(),
  }),
]);
const error = (status, message) =>
  Response.json({ ok: false, error: message }, { status });

async function handler(request, context, authz) {
  if (!authz.user?.id) return error(401, "Unauthorized");
  const raw = await request.text();
  if (raw.length > 800000) return error(413, "Workflow too large");
  let parsed;
  try {
    parsed = requestSchema.safeParse(JSON.parse(raw));
  } catch {
    return error(400, "Invalid JSON");
  }
  if (!parsed.success) return error(400, "Invalid workflow request.");
  const { workflowId, model, action, ...payload } = parsed.data;
  if (
    !(workflowId
      ? ["workflows:ai", "workflows:update", "workflows:read"].every((p) =>
          permittedObject(authz, p, "workflows", workflowId),
        )
      : authz.can("workflows:create")) ||
    (model && !authz.can("ai_models:read"))
  )
    return error(403, "Forbidden");
  if (action === "save") {
    try {
      const id = await saveWorkflowDraft(
        getPostgresPool(),
        { workflowId, ...payload },
        authz,
      );
      return Response.json({ ok: true, id });
    } catch (e) {
      return [400, 403, 409].includes(e.status)
        ? error(e.status, e.message)
        : error(500, "Could not save the workflow draft.");
    }
  }
  const apiKey = process.env.TELNYX_CHAT_API_KEY || process.env.TELNYX_API_KEY;
  if (!apiKey) return error(503, "Telnyx Chat Completions is not configured.");
  try {
    if (model) {
      const response = await fetch(buildTelnyxV2Url("/ai/openai/models"), {
        headers: { Authorization: "Bearer " + apiKey },
        cache: "no-store",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      });
      if (!response.ok) return error(502, "Model catalog unavailable.");
      const { data } = await response.json();
      if (!data?.some((m) => m.id === model && isQualityInferenceModel(m)))
        return error(400, "Choose an available inference model.");
    }
    const generated = await generateWorkflow(payload, {
      apiKey,
      preferredModel: model,
      signal: request.signal,
    });
    return Response.json({ ok: true, ...generated });
  } catch (e) {
    if (e.name === "AiModelNotConfiguredError") return error(503, e.message);
    return error(
      502,
      "Unable to generate a valid workflow. Try a smaller change or another model.",
    );
  }
}
export const POST = withPermission("workflows:ai", handler, {
  route: "/api/admin/workflows/copilot",
});
