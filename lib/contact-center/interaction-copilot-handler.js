import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/authz/guard";
import { getPostgresPool } from "@/lib/postgres.mjs";
import { analyzeLive } from "@/lib/contact-center/live-copilot-analysis.mjs";

const reply = (body, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const inFlight = new Map();

export function interactionCopilotHandler({ permission, options, sections, snapshotFor, closed = false }) {
  const inputSchema = z.strictObject({
    id: closed ? z.string().uuid() : z.string().trim().min(1).max(180),
    section: z.enum(sections),
    ...(closed && { days: z.union([z.literal(7), z.literal(30)]).optional() }),
    mode: z.enum(["snapshot", "brief", "question"]),
    locale: z
      .string()
      .regex(/^[a-zA-Z-]{2,20}$/)
      .default("en"),
    question: z.string().trim().min(1).max(1500).optional(),
    history: z.array(z.string().max(1500)).max(6).optional(),
  });
  return async function handler(request, _context, authz) {
    if (!request.headers.get("content-type")?.startsWith("application/json"))
      return reply({ error: "JSON required" }, 415);
    const parsed = inputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success || Boolean(parsed.data.question) !== (parsed.data.mode === "question"))
      return reply({ error: "Invalid request" }, 400);
    const input = { ...parsed.data, signal: request.signal };
    const pool = getPostgresPool();
    try {
      const snapshot = await snapshotFor(pool, authz, input);
      if (input.mode === "snapshot") {
        const { journeyEvidence, ...visible } = snapshot;
        return reply(visible);
      }
      const key = authz.user.id;
      if ((inFlight.get(key) || 0) >= 3)
        return reply({ error: "Please wait for the current analysis." }, 429);
      inFlight.set(key, (inFlight.get(key) || 0) + 1);
      let result;
      try {
        result = await analyzeLive(pool, snapshot, input, request.signal);
      } catch {
        return reply({ error: "AI analysis unavailable" }, 502);
      } finally {
        const count = inFlight.get(key) - 1;
        if (count) inFlight.set(key, count);
        else inFlight.delete(key);
      }
      // A transfer or permission update during inference must not expose the old conversation.
      const fresh = await requirePermission(permission, { ...options, request });
      if (fresh.user.id !== key) return reply({ error: "Access changed" }, 403);
      const current = await snapshotFor(pool, fresh, input);
      if (snapshot.context !== current.context || (closed && snapshot.revision !== current.revision))
        return reply({ error: "Interaction changed" }, 409);
      return reply({
        result,
        context: snapshot.context,
        customerRevision: snapshot.customerRevision,
        revision: snapshot.revision,
        asOf: snapshot.asOf,
      });
    } catch (error) {
      const status = [401, 403, 404, 409].includes(error.status) ? error.status : 503;
      return reply(
        { error: status === 404 ? "Interaction no longer available" : "Interaction analysis unavailable" },
        status,
      );
    }
  };
}
