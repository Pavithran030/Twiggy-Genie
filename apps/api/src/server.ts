import { createDbConnection } from "@twiggy/db";
import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { startSimulatorWorker } from "./commerce/simulator.js";
import { createLogger } from "./observability/logger.js";

const config = loadConfig();
const logger = createLogger(config.logLevel);
const { db, close } = createDbConnection(config.databaseUrl, {
  max: config.dbPoolMax,
  onError: (err) => {
    logger.warn({ err: err.message }, "idle postgres pool client error");
  }
});

const app = createApp({ db, config, logger });

const server = app.listen(config.port, "0.0.0.0", () => {
  logger.info(
    {
      port: config.port,
      mcpUrl: config.mcpUrl,
      nodeEnv: config.nodeEnv,
      evalTokenEnabled: config.enableEvalToken
    },
    "Twiggy Genie API & MCP server listening"
  );
});

const worker = config.simulatorEnableWorker
  ? startSimulatorWorker(db, config.simulatorTickMs, logger)
  : null;

async function shutdown(signal: string) {
  logger.info({ signal }, "Shutting down gracefully");
  worker?.stop();
  server.close(async () => {
    await close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
