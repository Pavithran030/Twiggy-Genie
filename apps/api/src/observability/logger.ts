import pino from "pino";

export function createLogger(level: string = "info") {
  return pino({
    level,
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "res.headers['set-cookie']",
        "*.authorization",
        "*.password",
        "*.passwordHash",
        "*.password_hash",
        "*.token",
        "*.rawToken",
        "*.apiKey",
        "*.LLM_API_KEY",
        "*.confirmation_id",
        "*.confirmationId"
      ],
      censor: "[REDACTED]"
    }
  });
}

export type AppLogger = ReturnType<typeof createLogger>;
