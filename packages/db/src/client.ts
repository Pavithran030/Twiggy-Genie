import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg, { type PoolConfig } from "pg";
import * as schema from "./schema.js";

export type TwiggyDb = NodePgDatabase<typeof schema>;

export interface DbConnection {
  pool: pg.Pool;
  db: TwiggyDb;
  close: () => Promise<void>;
}

export interface CreateDbOptions {
  max?: number;
  connectionTimeoutMillis?: number;
  idleTimeoutMillis?: number;
  onError?: (err: Error) => void;
}

export function getDatabaseHost(databaseUrl: string): string | null {
  try {
    return new URL(databaseUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isLocalDatabaseHost(databaseUrl: string): boolean {
  const host = getDatabaseHost(databaseUrl);
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "postgres";
}

export function isNeonDatabaseUrl(databaseUrl: string): boolean {
  const host = getDatabaseHost(databaseUrl);
  return Boolean(host && host.endsWith(".neon.tech"));
}

export function isPooledDatabaseUrl(databaseUrl: string): boolean {
  const host = getDatabaseHost(databaseUrl);
  return Boolean(host && host.includes("-pooler."));
}

/**
 * Normalize Postgres connection strings for cloud/Neon compatibility:
 * - Upgrades bare `sslmode=require` to `sslmode=verify-full` on Neon hosts to match
 *   upcoming pg v9 semantics without disabling certificate verification.
 * - Drops `channel_binding=require` only if explicitly needed by older clients? No:
 *   pg 8.23+ handles Neon URLs natively, so keep URL parameters intact except sslmode normalization.
 */
export function normalizeDatabaseUrl(databaseUrl: string): string {
  try {
    const parsed = new URL(databaseUrl);
    if (
      parsed.hostname.toLowerCase().endsWith(".neon.tech") &&
      parsed.searchParams.get("sslmode") === "require"
    ) {
      parsed.searchParams.set("sslmode", "verify-full");
      return parsed.toString();
    }
    return databaseUrl;
  } catch {
    return databaseUrl;
  }
}

export function createPoolConfig(databaseUrl: string, options: CreateDbOptions = {}): PoolConfig {
  const normalizedUrl = normalizeDatabaseUrl(databaseUrl);
  const local = isLocalDatabaseHost(normalizedUrl);
  const hasExplicitSslMode = (() => {
    try {
      return new URL(normalizedUrl).searchParams.has("sslmode");
    } catch {
      return false;
    }
  })();

  return {
    connectionString: normalizedUrl,
    max: options.max ?? 10,
    idleTimeoutMillis: options.idleTimeoutMillis ?? 30_000,
    // 15s tolerates Neon scale-to-zero cold starts cleanly
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 15_000,
    keepAlive: true,
    ...(!local && !hasExplicitSslMode ? { ssl: { rejectUnauthorized: true } } : {})
  };
}

export function createDbConnection(
  databaseUrl: string,
  options: CreateDbOptions = {}
): DbConnection {
  const pool = new pg.Pool(createPoolConfig(databaseUrl, options));
  // Prevent Neon scale-to-zero idle backend disconnects from crashing the Node process
  pool.on("error", (err) => {
    if (options.onError) {
      options.onError(err);
    } else {
      console.warn("[db] Idle PostgreSQL client error (reconnecting on next query):", err.message);
    }
  });
  const db = drizzle(pool, { schema });
  return {
    pool,
    db,
    close: async () => {
      await pool.end();
    }
  };
}
