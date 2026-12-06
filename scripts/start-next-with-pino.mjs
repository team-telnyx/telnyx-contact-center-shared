#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import nextEnv from "@next/env";
import { createDiagnosticLogger } from "../lib/diagnostic-logger.mjs";
import { renderStructuredLogLineForConsole } from "../lib/logger/index.mjs";
import {
  getRuntimeLoggingConfig,
  tryLoadRuntimeLoggingConfigEarly,
} from "../lib/logger/runtime-config.mjs";
import { flushApplicationLogSinks } from "../lib/logger/app-log-sinks.mjs";
import { validateJwtSecrets } from "../lib/jwt-secrets.mjs";
import { startVideoAiService } from "../lib/runtime/video-ai-service.mjs";
import {
  allowsStreamingRole,
  allowsWebRole,
  allowsWorkerRole,
  getProcessRole,
} from "../lib/runtime/process-role.mjs";

const { loadEnvConfig } = nextEnv;
const originalEnv = { ...process.env };
const development = process.argv[2] === "dev";
const nodeEnv = development ? "development" : originalEnv.NODE_ENV || "production";
process.env.NODE_ENV = nodeEnv;
loadEnvConfig(process.cwd(), nodeEnv !== "production");

const processRole = getProcessRole();
let runtimeLoggingConfig = await tryLoadRuntimeLoggingConfigEarly();
let runtimeLoggingConfigRefreshAt = Date.now();
let runtimeLoggingConfigRefreshInFlight = false;
const RUNTIME_LOGGING_CONFIG_REFRESH_MS = 5000;

async function flushLoggingSinksBeforeExit() {
  await flushApplicationLogSinks().catch(() => null);
}

function refreshRuntimeLoggingConfigIfStale() {
  const now = Date.now();
  if (runtimeLoggingConfigRefreshInFlight) return;
  if (now - runtimeLoggingConfigRefreshAt < RUNTIME_LOGGING_CONFIG_REFRESH_MS) return;
  runtimeLoggingConfigRefreshInFlight = true;
  runtimeLoggingConfigRefreshAt = now;
  getRuntimeLoggingConfig({ forceRefresh: true })
    .then((config) => {
      runtimeLoggingConfig = config;
    })
    .catch(() => {})
    .finally(() => {
      runtimeLoggingConfigRefreshInFlight = false;
    });
}

const logger = createDiagnosticLogger("platform.app", {
  config: {
    fileEnabled: process.env.LOG_FILE_ENABLED !== "0",
    logDir: process.env.LOG_DIR || process.env.LOG_FILE_DIR || (nodeEnv === "production" ? "/app/logs" : "logs"),
  },
  getConfig: () => runtimeLoggingConfig,
});

try {
  validateJwtSecrets();
} catch (error) {
  logger.error("authentication_secret_validation_failed", {
    error: error?.message || String(error),
  });
  throw error;
}

logger.info("process_role_runtime_starting", {
  processRole,
  allowsWeb: allowsWebRole(processRole),
  allowsWorker: allowsWorkerRole(processRole),
  allowsStreaming: allowsStreamingRole(processRole),
  pid: process.pid,
});

const videoAi = startVideoAiService({
  onError: error => logger.warn("video_ai_runtime_error", { error: error.message }),
  onState: state => logger.info("video_ai_runtime_state", { ...state, pid: process.pid }),
});

// Opt-in only on the LAN host that owns these phones. It must stay outside
// Next compilation/HMR so active SIP dialogs survive page recompilation.
let phoneSipController;
if (process.env.HARDPHONE_SIP_CONTROLLER_HOST && process.env.HARDPHONE_SIP_CONTROLLER_EXTERNAL !== "true" && allowsWebRole(processRole)) {
  const { startSipController } = await import("../lib/hardphones/sip-controller/server.mjs");
  const { getPostgresPool } = await import("../lib/postgres.mjs");
  phoneSipController = await startSipController({ pool: getPostgresPool(), host: process.env.HARDPHONE_SIP_CONTROLLER_HOST,
    port: Number(process.env.HARDPHONE_SIP_CONTROLLER_PORT) || 5070,
    onEvent: event => logger.info("phone_sip_controller",event) });
  process.env.HARDPHONE_SIP_CONTROLLER_SOCKET = phoneSipController.socketPath;
}

async function stopApplicationRuntime() {
  await phoneSipController?.stop();
  await videoAi.stop();
  await flushLoggingSinksBeforeExit();
}

async function waitUntilShutdown() {
  return new Promise((resolve) => {
    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.once(signal, () => {
        logger.info("process_role_runtime_shutdown_signal", { signal, processRole });
        stopApplicationRuntime().finally(() => resolve(signal));
      });
    }
  });
}

async function startStreamingOnlyRuntime() {
  const mainPort = parseInt(process.env.PORT || "3000", 10);
  const wsPort = parseInt(process.env.STREAMING_WS_PORT || String(mainPort + 1), 10);
  logger.info("web_server_skipped_for_process_role", { processRole });
  logger.info("streaming_only_runtime_starting", {
    processRole,
    port: wsPort,
    message: `Streaming-only runtime starting on port ${wsPort}`,
  });
  const { initStreamingWSServer } = await import("../lib/streaming-ws-handler.mjs");
  initStreamingWSServer();
  await waitUntilShutdown();
}

async function startWorkerOnlyRuntime() {
  logger.info("web_server_skipped_for_process_role", { processRole });
  logger.info("worker_only_runtime_starting", { processRole });
  const { getPostgresPool } = await import("../lib/postgres.mjs");
  const { createTelnyxProvider } = await import("../lib/acd/provider.mjs");
  const { startAcdWorker } = await import("../lib/acd/worker.mjs");
  const { startReconciler } = await import("../lib/acd/reconciler.mjs");
  const { startGeneratorWorker } = await import("../lib/call-generator/runtime.mjs");
  const { startWfmWorker } = await import("../lib/wfm/worker.mjs");
  const { ensureWfmRouteCapture, ensureWfmSchema } = await import("../lib/wfm/schema.mjs");
  const { readPostgresSslConfig } = await import("../lib/postgres-ssl.mjs");
  const pool = getPostgresPool();
  await ensureWfmSchema(pool);
  await ensureWfmRouteCapture(pool);
  const workforce = startWfmWorker();
  const { ensureAiReportingSchema } = await import("../lib/ai-reporting/schema.mjs");
  const { startReportingWorker } = await import("../lib/ai-reporting/worker.mjs");
  await ensureAiReportingSchema(pool);
  const reporting = startReportingWorker(pool, { onError: error => logger.warn("reporting_worker_error", { code: error.code || "internal" }) });
  const provider = createTelnyxProvider();
  const node = process.env.NODE_ID || process.env.HOSTNAME || `worker-${process.pid}`;
  const worker = startAcdWorker(pool, {
    provider,
    node,
    connectionConfig: {
      host: process.env.POSTGRES_HOST,
      port: Number(process.env.POSTGRES_PORT || 5432),
      user: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
      database: process.env.POSTGRES_DB,
      ssl: readPostgresSslConfig(),
      application_name: `${process.env.POSTGRES_APPLICATION_NAME || "telnyx-contact-center"}:acd-listener`,
    },
    onDrain: (results) => {
      const failures = (results || []).filter((result) => result?.error);
      if (failures.length > 0) logger.warn("acd_worker_drain_failed", { failures });
    },
  });
  const reconciler = startReconciler(pool, {
    provider,
    node,
    onTick: (result) => {
      if (result?.error) logger.warn("acd_reconciler_tick_failed", result);
    },
  });
  const generator = process.env.CALL_GENERATOR_EXTERNAL_WORKER === "true"
    ? null
    : startGeneratorWorker(pool, {
        node: `${node}:generator`,
        onError: (error) =>
          logger.warn("call_generator_worker_error", {
            error: error?.message || String(error),
          }),
      });
  logger.info("worker_only_core_runtime_started", { processRole, node });
  await waitUntilShutdown();
  workforce?.stop?.();
  await reporting.stop();
  generator?.stop?.();
  await worker.stop();
  await reconciler.stop();
}

function startWebRuntime() {
  // Docker injects HOSTNAME as the container id. Binding Next.js to that name
  // makes it listen only on the container's eth0 address, so an in-container
  // healthcheck against localhost fails even though published host ports work.
  // Use a dedicated override and otherwise listen on every container interface.
  const hostname = process.env.APP_HOSTNAME || "0.0.0.0";
  const port = process.env.PORT || "3000";
  const mode = development ? "dev" : "start";
  const args = [createRequire(import.meta.url).resolve("next/dist/bin/next"), mode, "--hostname", hostname, "--port", port,
    ...(development ? process.argv.slice(3) : [])];

  logger.info("web_server_starting", {
    command: `next ${mode}`,
    hostname,
    port,
    nodeEnv: process.env.NODE_ENV || "production",
    processRole,
    pid: process.pid,
    message: `Web server starting on port ${port}`,
  });

  const child = spawn(process.execPath, args, {
    env: { ...process.env, NODE_ENV: nodeEnv },
    stdio: ["inherit", "pipe", "pipe"],
  });

  let readyLogged = false;
  let startingSuppressed = false;
  let bannerBlankSuppressed = false;

  function forwardLine(line, stream) {
    refreshRuntimeLoggingConfigIfStale();
    const trimmed = line.trim();
    if (/^▲\s+Next\.js\b/.test(trimmed)) {
      logger.info("web_server_next_runtime", { version: trimmed.replace(/^▲\s+/, "") });
      bannerBlankSuppressed = true;
      return;
    }
    const localMatch = /^-\s+Local:\s+(.+)$/.exec(trimmed);
    if (localMatch) {
      logger.info("web_server_endpoint", { type: "local", url: localMatch[1] });
      bannerBlankSuppressed = true;
      return;
    }
    const networkMatch = /^-\s+Network:\s+(.+)$/.exec(trimmed);
    if (networkMatch) {
      logger.info("web_server_endpoint", { type: "network", url: networkMatch[1] });
      bannerBlankSuppressed = true;
      return;
    }
    if (bannerBlankSuppressed && trimmed === "") {
      bannerBlankSuppressed = false;
      return;
    }
    if (/^✓\s+Starting\.\.\.$/.test(trimmed)) {
      startingSuppressed = true;
      return;
    }
    const readyMatch = /^✓\s+Ready in\s+(.+)$/.exec(trimmed);
    if (readyMatch) {
      readyLogged = true;
      logger.info("web_server_ready", {
        hostname,
        port,
        readyIn: readyMatch[1],
        nextCliStartingLineSuppressed: startingSuppressed,
        message: `Web server ready on port ${port}`,
      });
      return;
    }
    const rendered = renderStructuredLogLineForConsole(line, runtimeLoggingConfig || {});
    if (rendered === null) return;
    if (rendered !== undefined) {
      stream.write(`${rendered}\n`);
      return;
    }
    stream.write(`${line}\n`);
  }

  createInterface({ input: child.stdout }).on("line", (line) => forwardLine(line, process.stdout));
  createInterface({ input: child.stderr }).on("line", (line) => forwardLine(line, process.stderr));

  child.on("error", (error) => {
    logger.error("web_server_start_failed", { error: error?.message || String(error), processRole });
    void stopApplicationRuntime().finally(() => process.exit(1));
  });

  child.on("exit", (code, signal) => {
    const payload = { code, signal, readyLogged, processRole };
    if (code === 0) {
      logger.info("web_server_exited", payload);
    } else {
      logger.error("web_server_exited", payload);
    }
    void stopApplicationRuntime().finally(() => process.exit(code ?? (signal === "SIGINT" || signal === "SIGTERM" ? 0 : 1)));
  });

  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      if (stopping) return;
      stopping = true;
      logger.info("web_server_shutdown_signal", { signal, processRole });
      void stopApplicationRuntime().finally(() => child.kill(signal));
    });
  }
}

if (allowsWebRole(processRole)) {
  startWebRuntime();
} else if (allowsStreamingRole(processRole)) {
  await startStreamingOnlyRuntime();
} else if (allowsWorkerRole(processRole)) {
  await startWorkerOnlyRuntime();
} else {
  logger.warn("process_role_runtime_noop", { processRole });
  await waitUntilShutdown();
}
