import { resolveWebhookBaseUrl } from "../webhook-base-url.mjs";
import { connection, assertShape, schemaSetting } from "./policy.mjs";
import { processError, mapFields, valueAt } from "./catalog.mjs";

export async function infer(c, input, request = fetch, onUsage) {
  const started = Date.now();
  const key = process.env.TELNYX_CHAT_API_KEY || process.env.TELNYX_API_KEY;
  if (!key) throw processError("Inference credentials unavailable", 503);
  const schema = schemaSetting(c.outputSchema);
  const endpoint = process.env.TELNYX_CHAT_COMPLETIONS_URL ||
    "https://api.telnyx.com/v2/ai/chat/completions";
  const body = {
    model: c.model,
    messages: [
      { role: "system", content: c.instructions + "\nReturn only JSON matching this schema: " + JSON.stringify(schema) },
      { role: "user", content: JSON.stringify(input) },
    ],
    response_format: { type: "json_object" },
    max_tokens: Math.min(4096, Number(c.maxTokens) || 1200),
    stream: false,
  };
  const signal = AbortSignal.timeout(30000);
  const complete = (payload) => request(endpoint, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + key,
    },
    body: JSON.stringify(payload),
    signal,
  });
  let response = await complete({ ...body, guided_json: schema });
  if ([400, 422].includes(response.status) && /guided_json/i.test(await response.text()))
    response = await complete(body);
  if (!response.ok)
    throw processError("Inference returned HTTP " + response.status, 502);
  const payload = await response.json();
  const metrics = payload.usage || {};
  onUsage?.({
    model: payload.model || c.model,
    latencyMs: Date.now() - started,
    promptTokens: Number(metrics.prompt_tokens) || 0,
    completionTokens: Number(metrics.completion_tokens) || 0,
  });
  let result;
  try {
    result = JSON.parse(payload.choices?.[0]?.message?.content);
  } catch {
    throw processError("Inference returned invalid JSON", 422);
  }
  assertShape(schema, result);
  return result;
}
export async function executeExternal(ctx, request = fetch) {
  const c = ctx.node.data.config,
    type = ctx.node.data.nodeType;
  if (type === "ai_decision") {
    const { runRoutingDecision } = await import("../ai/decision-node.mjs");
    const summary = (c.context || "")
      .replace(/{{\s*([\w.]+)\s*}}/g, (_, path) => {
        const value = valueAt(ctx.instance.data, path);
        if (value == null) return "";
        return typeof value === "object"
          ? JSON.stringify(value)
          : String(value);
      })
      .trim();
    return runRoutingDecision(
      ctx.pool,
      c,
      { summary },
      { request, contextSource: "process_case" },
    );
  }
  const input = mapFields(ctx.instance.data, c.inputMap);
  if (ctx.poll) {
    const target = connection(c.pollConnection),
      url = new URL(target.url);
    url.searchParams.set("waitId", ctx.step.id);
    const headers = { Accept: "application/json" };
    if (target.tokenEnv) {
      if (!process.env[target.tokenEnv])
        throw processError("Polling credential unavailable", 503);
      headers.Authorization = "Bearer " + process.env[target.tokenEnv];
    }
    const response = await request(url, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok)
      throw processError("Polling returned HTTP " + response.status, 502);
    const data = await response.json();
    if (String(valueAt(data, c.pollField)) !== String(c.pollEquals))
      return { matched: false };
    const result = c.pollResultPath ? valueAt(data, c.pollResultPath) : data;
    assertShape(c.outputSchema, result);
    return { matched: true, data: result };
  }
  if (type === "process_inference")
    return infer(c, input, request, ctx.onUsage);
  if (["process_child", "process_mcp"].includes(type)) {
    const base =
      process.env.PROCESS_WORKER_WEB_ORIGIN || resolveWebhookBaseUrl();
    const endpoint = new URL("/api/processes/execute-stage", base);
    if (
      endpoint.protocol !== "https:" &&
      !(
        endpoint.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)
      )
    )
      throw processError("Use a secure worker web origin", 503);
    const response = await request(endpoint, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + ctx.lease,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ stepId: ctx.step.id }),
      redirect: "error",
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok)
      throw processError(
        "Bound stage executor returned HTTP " + response.status,
        502,
      );
    const result = await response.json();
    assertShape(c.outputSchema, result);
    return result;
  }
  const target = connection(c.connection);
  const headers = {
    "Content-Type": "application/json",
    "Idempotency-Key": ctx.step.id,
  };
  if (target.tokenEnv) {
    const token = process.env[target.tokenEnv];
    if (!token) throw processError("Connection credential unavailable", 503);
    headers.Authorization = "Bearer " + token;
  }
  const data =
    type === "process_wait"
      ? {
          waitId: ctx.step.id,
          eventType: c.eventType,
          callbackUrl: resolveWebhookBaseUrl() + "/api/process-events",
          data: input,
        }
      : input;
  const response = await request(target.url, {
    method: "POST",
    headers,
    body: JSON.stringify(data),
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok)
    throw processError("Integration returned HTTP " + response.status, 502);
  if (type === "process_wait") return {};
  const result = await response.json();
  assertShape(c.outputSchema, result);
  return result;
}
