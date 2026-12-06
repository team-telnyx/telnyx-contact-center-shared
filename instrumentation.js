import {
  allowsMaintenanceRole,
  allowsStreamingRole,
  allowsWorkerRole,
  getProcessRole,
} from "./lib/runtime/process-role.mjs";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { createDiagnosticLogger } = await import("./lib/diagnostic-logger.mjs");
    const {
      getRuntimeLoggingConfig,
      tryLoadRuntimeLoggingConfigEarly,
    } = await import("./lib/logger/runtime-config.mjs");
    const { checkPostgresStatus } = await import("./lib/postgres.mjs");
    const loadRuntimeLoggingConfigEarly = () => tryLoadRuntimeLoggingConfigEarly();

    const bootstrapFileEnabled = !["0", "false", "no", "off"].includes(
      String(process.env.LOG_FILE_ENABLED || "").toLowerCase(),
    );
    const bootstrapLoggingConfig = {
      fileEnabled: bootstrapFileEnabled,
      logDir:
        process.env.LOG_DIR ||
        process.env.LOG_FILE_DIR ||
        (process.env.NODE_ENV === "production" ? "/app/logs" : `${process.cwd()}/logs`),
      logFilePath: process.env.LOG_FILE_PATH || "",
      rotationMode: process.env.LOG_ROTATION_MODE || "daily",
    };

    let runtimeLoggingConfig = await loadRuntimeLoggingConfigEarly();
    const appLogger = createDiagnosticLogger("platform.app", { config: bootstrapLoggingConfig, getConfig: () => runtimeLoggingConfig });
    const dbLogger = createDiagnosticLogger("platform.db", { config: bootstrapLoggingConfig, getConfig: () => runtimeLoggingConfig });
    const streamingLogger = createDiagnosticLogger("platform.app", { config: bootstrapLoggingConfig, getConfig: () => runtimeLoggingConfig });

    const processRole = getProcessRole();
    const appPort = process.env.PORT || "3000";
    appLogger.info("application_starting", {
      nodeEnv: process.env.NODE_ENV || "development",
      nextRuntime: process.env.NEXT_RUNTIME,
      processRole,
      pid: process.pid,
      port: appPort,
      message: `Application starting on port ${appPort}`,
    });

    // Only run on server-side
    if (allowsMaintenanceRole(processRole)) try {
      const { ensurePostgresSchema } = await import(
        "./lib/postgres-schema.mjs"
      );

      // Ensure schema is created/updated on startup
      // This runs once when the server starts
      appLogger.info("postgres_schema_ensure_start", {});
      const success = await ensurePostgresSchema();

      if (success) {
        appLogger.info("postgres_schema_ensure_ok", {});
      } else {
        appLogger.warn("postgres_schema_ensure_failed", {});
      }

      try {
        runtimeLoggingConfig = await getRuntimeLoggingConfig({ forceRefresh: true });
        const runtimeLogger = createDiagnosticLogger("platform.app", { config: runtimeLoggingConfig });
        runtimeLogger.info("runtime_logging_config_loaded", {
          consoleEnabled: runtimeLoggingConfig.consoleEnabled,
          consolePretty: runtimeLoggingConfig.consolePretty,
          fileEnabled: runtimeLoggingConfig.fileEnabled,
          logDir: runtimeLoggingConfig.logDir,
          rotationMode: runtimeLoggingConfig.rotationMode,
          retentionDays: runtimeLoggingConfig.retentionDays,
        });
      } catch (loggingConfigError) {
        appLogger.warn("runtime_logging_config_load_failed", {
          error: loggingConfigError?.message || String(loggingConfigError),
        });
      }

      try {
        const status = await checkPostgresStatus();
        const runtimeDbLogger = createDiagnosticLogger("platform.db", runtimeLoggingConfig ? { config: runtimeLoggingConfig } : {});
        runtimeDbLogger[status.ready ? "info" : "error"]("postgres_startup_status", status);
      } catch (statusError) {
        dbLogger.error("postgres_startup_status_failed", {
          error: statusError?.message || String(statusError),
        });
      }

    } catch (error) {
      // Don't fail startup if schema initialization fails
      // It might fail if PostgreSQL is not available yet
      appLogger.warn("postgres_schema_startup_error", {
        error: error?.message || String(error),
      });
    } else {
      appLogger.info("maintenance_startup_skipped_for_process_role", { processRole });
    }

    if (allowsWorkerRole(processRole)) {
      try {
        const { getPostgresPool } = await import("./lib/postgres.mjs");
        const { startAdminOperationWorker } = await import("./lib/admin-chat/operations.mjs");
        const pool = getPostgresPool();
        if (pool && !globalThis.__adminMcpWorker)
          globalThis.__adminMcpWorker = startAdminOperationWorker(pool, error => appLogger.warn("admin_mcp_worker_error", { code: error.code || "internal" }));
        if (pool && !globalThis.__handoffReconciliationWorker) {
          const { startHandoffReconciliationWorker } = await import("./lib/admin-chat/handoff-reconciliation.mjs");
          globalThis.__handoffReconciliationWorker = startHandoffReconciliationWorker(pool,error=>appLogger.warn("handoff_reconciliation_error",{code:error.code || "internal"}));
        }
      } catch (error) { appLogger.warn("admin_mcp_worker_start_failed", { code: error.code || "internal" }); }
      try {
        const { getPostgresPool } = await import("./lib/postgres.mjs");
        const { startInteractionCostWorker } = await import("./lib/interaction-costs/worker.mjs");
        const pool = getPostgresPool();
        if (pool && !globalThis.__interactionCostWorker)
          globalThis.__interactionCostWorker = startInteractionCostWorker(pool, error =>
            appLogger.warn("interaction_cost_worker_error", { code: error.code || "internal" }));
      } catch (error) { appLogger.warn("interaction_cost_worker_start_failed", { code: error.code || "internal" }); }
      try {
        const { getPostgresPool } = await import("./lib/postgres.mjs");
        const { startReportingWorker } = await import("./lib/ai-reporting/worker.mjs");
        const pool = getPostgresPool();
        if (pool && !globalThis.__aiReportingWorker) globalThis.__aiReportingWorker = startReportingWorker(pool, {
          onError: error => appLogger.warn("reporting_worker_error", { code: error.code || "internal" }),
        });
      } catch (error) { appLogger.warn("reporting_worker_start_failed", { code: error.code || "internal" }); }
      try {
        const { startWfmWorker } = await import("./lib/wfm/worker.mjs");
        startWfmWorker();
      } catch (error) { appLogger.warn("wfm_worker_start_failed", { error: error.message }); }
      if (process.env.CALL_GENERATOR_EXTERNAL_WORKER !== "true") {
        try {
          const { getPostgresPool } = await import("./lib/postgres.mjs");
          const { startGeneratorWorker } = await import("./lib/call-generator/runtime.mjs");
          const pool = getPostgresPool();
          if (pool && !globalThis.__cgWorker) globalThis.__cgWorker = startGeneratorWorker(pool, {
            onError: error => appLogger.warn("call_generator_worker_error", { error: error.message }),
          });
        } catch (error) { appLogger.warn("call_generator_worker_start_failed", { error: error.message }); }
      }
      // ACD Core reconciler — ALWAYS ON, leader-elected, no enabling flag
      // (the internal documentation §5.5). No-ops on empty acd_ tables until the
      // core owns traffic; every correction it ever makes emits acd_events.
      try {
        const { getPostgresPool } = await import("./lib/postgres.mjs");
        const { startReconciler } = await import("./lib/acd/reconciler.mjs");
        const { createTelnyxProvider } = await import("./lib/acd/provider.mjs");
        const pool = getPostgresPool();
        if (pool) {
          startReconciler(pool, {
            provider: createTelnyxProvider(),
            node: process.env.NODE_ID || process.env.HOSTNAME || "node",
            onTick: (results) => {
              const corrections =
                (results?.sagaDeadlines || 0) +
                (results?.orphanedClaims || 0) +
                (results?.wrapupsClosed || 0) +
                (results?.invariantAlarms || 0);
              if (corrections > 0 || results?.error) {
                appLogger.warn("acd_reconciler_tick", results);
              }
            },
          });
          appLogger.info("acd_reconciler_started", { processRole });
        }
      } catch (reconcilerError) {
        appLogger.warn("acd_reconciler_start_failed", {
          error: reconcilerError?.message || String(reconcilerError),
        });
      }

      // ACD Core router worker: NOTIFY-driven + tick fallback.
      try {
        const { getPostgresPool } = await import("./lib/postgres.mjs");
        const { startAcdWorker } = await import("./lib/acd/worker.mjs");
        const { createTelnyxProvider } = await import("./lib/acd/provider.mjs");
        const { readPostgresSslConfig } = await import("./lib/postgres-ssl.mjs");
        const pool = getPostgresPool();
        if (pool) {
          startAcdWorker(pool, {
            provider: createTelnyxProvider(),
            node: process.env.NODE_ID || process.env.HOSTNAME || "node",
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
              if (failures.length > 0) {
                appLogger.warn("acd_worker_drain_failed", { failures });
              }
            },
            onListener: (state) => {
              appLogger[state?.status === "error" ? "warn" : "info"](
                `acd_worker_listener_${state?.status || "unknown"}`,
                state,
              );
            },
          });
          appLogger.info("acd_worker_started", { processRole });
        }
      } catch (workerError) {
        appLogger.warn("acd_worker_start_failed", {
          error: workerError?.message || String(workerError),
        });
      }
    }

    // Start Streaming WebSocket server on separate port (default: main + 1 = 3001)
    // Used for Google Gemini Live, OpenAI Realtime, and Telnyx STT
    if (allowsStreamingRole(processRole)) try {
      const mainPort = parseInt(process.env.PORT || "3000", 10);
      const wsPort = parseInt(process.env.STREAMING_WS_PORT || String(mainPort + 1), 10);
      streamingLogger.info("streaming_ws_starting", {
        processRole,
        port: wsPort,
        mainPort,
        message: `Streaming WS starting on port ${wsPort}`,
      });
      const { initStreamingWSServer } = await import("./lib/streaming-ws-handler.mjs");
      const startStreamingServer = initStreamingWSServer;
      startStreamingServer();
      streamingLogger.info("streaming_ws_start_requested", {
        port: wsPort,
        message: `Streaming WS start requested on port ${wsPort}`,
      });
    } catch (err) {
      streamingLogger.warn("streaming_ws_start_failed", {
        processRole,
        error: err?.message || String(err),
      });
    } else {
      streamingLogger.info("streaming_ws_skipped_for_process_role", { processRole });
    }

    appLogger.info("application_startup_completed", { pid: process.pid, processRole });
  }
}
