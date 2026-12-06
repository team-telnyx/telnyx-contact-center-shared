import { prepareAiOperation } from "../ai-operations/runtime.mjs";
import { buildFormAiRequest } from "./form-ai-instructions.js";
import { applyFormAiResponse } from "./form-ai-validation.js";

export async function generateFormEdits({ apiKey, preferredModel, signal, ...context }, { fetchImpl = fetch, settings } = {}) {
  const endpoint = process.env.TELNYX_CHAT_COMPLETIONS_URL || "https://api.telnyx.com/v2/ai/chat/completions";
  const body = await prepareAiOperation("form-builder", buildFormAiRequest(context), { preferredModel, settings });
  const timeout = AbortSignal.timeout(90000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

  for (let attempt = 1; attempt <= 2; attempt++) {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: requestSignal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = [
        data?.errors?.[0]?.detail, data?.errors?.[0]?.title,
        data?.error?.message, data?.error, data?.message,
      ].filter(value => typeof value === "string").join(" ");
      if (attempt === 1 && [400, 422].includes(response.status) && /response_format|enable_thinking/i.test(detail)) {
        if (/response_format/i.test(detail)) delete body.response_format;
        if (/enable_thinking/i.test(detail)) delete body.enable_thinking;
        continue;
      }
      if (attempt === 1 && [502, 503, 504].includes(response.status)) continue;
      throw new Error(`Telnyx Chat Completions failed (HTTP ${response.status}).`);
    }
    const choice = data?.choices?.[0] || data?.data?.choices?.[0];
    const content = choice?.message?.content ?? data?.message?.content ?? data?.content;
    try {
      if (choice?.finish_reason === "length") throw new Error("Output was truncated. Omit optional values.");
      const parsed = typeof content === "string" ? JSON.parse(content.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "")) : content;
      const result = applyFormAiResponse(context.currentForm, parsed, context.activePageId);
      return { ...result, model: body.model, attempts: attempt };
    } catch (error) {
      if (attempt === 2) throw new Error("The generated changes failed form validation. Try a smaller edit.");
      const issue = error instanceof SyntaxError ? "Invalid JSON" : error.message.slice(0, 200);
      body.messages.push({ role: "user", content: `The previous answer failed validation: ${issue}. Regenerate the entire requested edit from the original form. Return only valid JSON.` });
    }
  }
}
