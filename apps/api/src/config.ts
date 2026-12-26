import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import * as z from "zod/v4";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

const booleanString = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === "boolean" ? v : v.toLowerCase() === "true" || v === "1"));

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  APP_ORIGIN: z.string().default("http://localhost:5173"),
  PUBLIC_BASE_URL: z.string().default("http://localhost:3001"),
  MCP_URL: z.string().default("http://localhost:3001/mcp"),
  ALLOWED_HOSTS: z.string().default("localhost,127.0.0.1"),
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  DATABASE_URL_UNPOOLED: z.string().default(""),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  ENABLE_EVAL_TOKEN: booleanString.default(true),
  EVAL_TOKEN_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  MCP_TOKEN_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  CONFIRMATION_TTL_SECONDS: z.coerce.number().int().min(10).max(3600).default(300),
  HIGH_SPEND_THRESHOLD_PAISE: z.coerce.number().int().positive().default(200_000),
  DEFAULT_BUDGET_PAISE: z.coerce.number().int().positive().default(50_000),
  MAX_ITEM_QUANTITY: z.coerce.number().int().min(1).max(100).default(50),
  SIMULATOR_SPEED_KPH: z.coerce.number().positive().default(20),
  SIMULATOR_USE_DATASET_OPEN: booleanString.default(true),
  SIMULATOR_TICK_MS: z.coerce.number().int().min(200).max(60_000).default(2000),
  SIMULATOR_ENABLE_WORKER: booleanString.default(true),
  LLM_PROVIDER: z
    .enum(["gemini", "groq", "openrouter", "openai-compatible", "none"])
    .default("gemini"),
  LLM_MODEL: z.string().default("gemini-2.5-flash"),
  LLM_API_KEY: z.string().default(""),
  LLM_BASE_URL: z.string().default(""),
  APP_SECRET: z.string().default(""),
  COOKIE_SECURE: booleanString.default(false),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info")
});

export interface AppConfig {
  nodeEnv: "development" | "test" | "production";
  port: number;
  appOrigin: string;
  publicBaseUrl: string;
  mcpUrl: string;
  allowedHosts: string[];
  trustProxy: number;
  databaseUrl: string;
  databaseUrlUnpooled: string;
  dbPoolMax: number;
  enableEvalToken: boolean;
  evalTokenTtlHours: number;
  sessionTtlHours: number;
  mcpTokenTtlHours: number;
  confirmationTtlSeconds: number;
  highSpendThresholdPaise: number;
  defaultBudgetPaise: number;
  maxItemQuantity: number;
  simulatorSpeedKph: number;
  simulatorUseDatasetOpen: boolean;
  simulatorTickMs: number;
  simulatorEnableWorker: boolean;
  llmProvider: "gemini" | "groq" | "openrouter" | "openai-compatible" | "none";
  llmModel: string;
  llmApiKey: string;
  llmBaseUrl: string;
  encryptionKey: Buffer;
  cookieSecure: boolean;
  logLevel: string;
}

let cachedConfig: AppConfig | null = null;

export function loadConfig(overrides?: Record<string, string | undefined>): AppConfig {
  if (!overrides && cachedConfig) return cachedConfig;

  const parsed = envSchema.parse({ ...process.env, ...overrides });

  let encryptionKey: Buffer;
  if (parsed.APP_SECRET && parsed.APP_SECRET.length >= 16) {
    encryptionKey = crypto.createHash("sha256").update(parsed.APP_SECRET).digest();
  } else {
    if (parsed.NODE_ENV === "production") {
      console.warn(
        "[config] APP_SECRET not configured in production; using ephemeral CSPRNG key (pending Genie confirmations will reset on restart)."
      );
    }
    encryptionKey = crypto.randomBytes(32);
  }

  const allowedHosts = parsed.ALLOWED_HOSTS.split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const cfg: AppConfig = {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    appOrigin: parsed.APP_ORIGIN,
    publicBaseUrl: parsed.PUBLIC_BASE_URL,
    mcpUrl: parsed.MCP_URL,
    allowedHosts,
    trustProxy: parsed.TRUST_PROXY,
    databaseUrl: parsed.DATABASE_URL,
    databaseUrlUnpooled: parsed.DATABASE_URL_UNPOOLED,
    dbPoolMax: parsed.DB_POOL_MAX,
    enableEvalToken: parsed.ENABLE_EVAL_TOKEN,
    evalTokenTtlHours: parsed.EVAL_TOKEN_TTL_HOURS,
    sessionTtlHours: parsed.SESSION_TTL_HOURS,
    mcpTokenTtlHours: parsed.MCP_TOKEN_TTL_HOURS,
    confirmationTtlSeconds: parsed.CONFIRMATION_TTL_SECONDS,
    highSpendThresholdPaise: parsed.HIGH_SPEND_THRESHOLD_PAISE,
    defaultBudgetPaise: parsed.DEFAULT_BUDGET_PAISE,
    maxItemQuantity: parsed.MAX_ITEM_QUANTITY,
    simulatorSpeedKph: parsed.SIMULATOR_SPEED_KPH,
    simulatorUseDatasetOpen: parsed.SIMULATOR_USE_DATASET_OPEN,
    simulatorTickMs: parsed.SIMULATOR_TICK_MS,
    simulatorEnableWorker: parsed.SIMULATOR_ENABLE_WORKER,
    llmProvider: parsed.LLM_PROVIDER,
    llmModel: parsed.LLM_MODEL,
    llmApiKey: parsed.LLM_API_KEY,
    llmBaseUrl: parsed.LLM_BASE_URL,
    encryptionKey,
    cookieSecure: parsed.COOKIE_SECURE,
    logLevel: parsed.LOG_LEVEL
  };

  if (!overrides) cachedConfig = cfg;
  return cfg;
}
