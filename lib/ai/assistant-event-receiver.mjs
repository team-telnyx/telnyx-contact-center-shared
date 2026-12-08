import { randomUUID } from "node:crypto";
import { WebSocketServer } from "ws";
import { getPostgresPool } from "../postgres.mjs";
import { assistantEventConfig, authorizeAssistantEvents } from "./assistant-event-config.mjs";
import { bindAssistantConversation, acceptAssistantEvents, disconnectAssistantEvents } from "../acd/assistant-event-store.mjs";
import { widgetAiRequest } from "../widgets/ai-provider.js";
import { bindMonitorSession, acceptMonitorEvents } from "./assistant-monitor-store.mjs";
import { contactCenterRuntimeLogger as logger } from "../runtime-logging.mjs";

export async function bindEventSession(pool, session, connectionId, options) {
  if (typeof session?.conversation_id !== "string" || !/^[a-zA-Z0-9_-]{1,160}$/.test(session.conversation_id) ||
      typeof session.assistant_id !== "string" || !/^assistant-[a-zA-Z0-9_-]{1,150}$/.test(session.assistant_id)) throw new Error("Missing conversation identity");
  const connectedAt = new Date().toISOString();
  const response = await options.request(`/ai/conversations/${encodeURIComponent(session.conversation_id)}`);
  const conversation = response.data || response;
  const targets = [conversation.metadata?.to, conversation.metadata?.telnyx_agent_target, session.to];
  // The UUID SIP namespace belongs exclusively to ACD. Never recover a
  // failed, expired or malformed invitation as an independent customer call.
  if (targets.some(target => typeof target === "string" && /^(?:sip:)?[a-f0-9-]{36}@/i.test(target))) {
    return bindAssistantConversation(pool, session, connectionId, async () => response, connectedAt);
  }
  return bindMonitorSession(pool, session, connectionId, conversation, connectedAt, options);
}

export function createAssistantEventReceiver({ getPool = getPostgresPool, config = () => assistantEventConfig(), request = widgetAiRequest, bind = bindEventSession, accept = acceptAssistantEvents, disconnect = disconnectAssistantEvents } = {}) {
  const server = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, perMessageDeflate: false });
  let closing = false;
  server.on("connection", (socket, receiver) => {
    const connectionId = randomUUID();
    let bindingId, pool, queued = [], queuedBytes = 0, chain = Promise.resolve(), flushTimer;
    const settings = { request: (path, options) => request(path, { timeoutMs: 6500, ...options }), config: receiver };
    const context = () => ({ connectionId, sessionId: bindingId?.monitorId || bindingId });
    let alive = true, binding = false, pendingBatches = 0, failed = false;
    const deadline = setTimeout(() => socket.close(1008, "Session required"), 15000);
    const fail = () => { failed = true; logger.warn("assistant_event_receiver_failed", context()); socket.close(1011, "Event receiver unavailable"); };
    const flush = () => {
      clearTimeout(flushTimer); flushTimer = null;
      const events = queued; queued = []; queuedBytes = 0;
      if (!events.length) return;
      if (++pendingBatches > 32) { socket.close(1013, "Receiver busy"); return; }
      chain = chain.then(async () => {
        if (failed) return;
        if (!bindingId) throw new Error("No session");
        if (bindingId.monitorId) await acceptMonitorEvents(pool, bindingId, connectionId, events, settings);
        else await accept(pool, bindingId, connectionId, events);
      }).catch(fail).finally(() => { pendingBatches--; });
    };
    socket.on("pong", () => { alive = true; });
    const heartbeat = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false; socket.ping();
      if (bindingId) { queued.push({ type: "heartbeat" }); flush(); }
    }, 20000);
    heartbeat.unref?.(); deadline.unref?.();
    socket.on("message", (bytes, binary) => {
      if (failed || socket.readyState !== socket.OPEN) return;
      let event;
      try { if (binary) throw new Error(); event = JSON.parse(bytes.toString()); if (!event || typeof event.type !== "string") throw new Error(); }
      catch { socket.close(1008, "Invalid event"); return; }
      if (!binding) {
        if (event.type !== "session.created") return socket.close(1008, "Session required");
        binding = true;
        chain = chain.then(async () => {
          pool = getPool(); if (!pool) throw new Error("Database unavailable");
          bindingId = await bind(pool, event.session, connectionId, settings);
          clearTimeout(deadline);
          logger.info("assistant_event_connected", context());
        }).catch(fail);
        return;
      }
      if (event.type === "session.created") return socket.close(1008, "Session already bound");
      if (event.type === "heartbeat") return;
      event.receivedAt = new Date().toISOString();
      queued.push(event); queuedBytes += bytes.length;
      if (queued.length > 256 || queuedBytes > 1024 * 1024) return socket.close(1009, "Event buffer full");
      if (!flushTimer) flushTimer = setTimeout(flush, 100);
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      clearTimeout(deadline); clearInterval(heartbeat); flush();
      chain.then(() => {
        if (bindingId?.monitorId) return acceptMonitorEvents(pool, bindingId, connectionId, [], { ...settings, disconnect: true });
        if (bindingId) return disconnect(pool, bindingId, connectionId);
      }).catch(() => logger.warn("assistant_event_disconnect_failed", context()));
    });
  });
  return {
    upgrade(request, socket, head) {
      let authorized = false, receiver;
      try { receiver = config(); authorized = !closing && authorizeAssistantEvents(request.headers.authorization, receiver); } catch { /* Fail closed when not configured. */ }
      if (!authorized) { socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); return; }
      server.handleUpgrade(request, socket, head, client => server.emit("connection", client, receiver));
    },
    close() {
      closing = true;
      for (const client of server.clients) {
        client.close(1001, "Server shutting down");
        const timeout = setTimeout(() => client.terminate(), 500); timeout.unref?.();
        client.once("close", () => clearTimeout(timeout));
      }
      server.close();
    },
  };
}
