import { describe, expect, it } from "vitest";
import {
  createPoolConfig,
  isLocalDatabaseHost,
  isNeonDatabaseUrl,
  isPooledDatabaseUrl,
  normalizeDatabaseUrl
} from "@twiggy/db";

describe("Neon Postgres connection helpers", () => {
  const pooled =
    "postgresql://neondb_owner:secret@ep-frosty-forest-123456-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require";
  const direct =
    "postgresql://neondb_owner:secret@ep-frosty-forest-123456.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require";
  const local = "postgresql://twiggy:local_dev_only@127.0.0.1:5433/twiggy";

  it("detects Neon hosts and pooled vs direct endpoints accurately", () => {
    expect(isNeonDatabaseUrl(pooled)).toBe(true);
    expect(isNeonDatabaseUrl(direct)).toBe(true);
    expect(isNeonDatabaseUrl(local)).toBe(false);

    expect(isPooledDatabaseUrl(pooled)).toBe(true);
    expect(isPooledDatabaseUrl(direct)).toBe(false);
    expect(isPooledDatabaseUrl(local)).toBe(false);

    expect(isLocalDatabaseHost(local)).toBe(true);
    expect(isLocalDatabaseHost(pooled)).toBe(false);
  });

  it("normalizes sslmode=require to verify-full on Neon hosts without changing local URLs", () => {
    expect(normalizeDatabaseUrl(pooled)).toContain("sslmode=verify-full");
    expect(normalizeDatabaseUrl(pooled)).toContain("channel_binding=require");
    expect(normalizeDatabaseUrl(local)).toBe(local);
  });

  it("configures cold-start-safe pool defaults and TLS for remote hosts without sslmode", () => {
    const neonCfg = createPoolConfig(pooled, { max: 10 });
    expect(neonCfg.max).toBe(10);
    expect(neonCfg.connectionTimeoutMillis).toBe(15_000);
    expect(neonCfg.keepAlive).toBe(true);
    expect(String(neonCfg.connectionString)).toContain("sslmode=verify-full");

    const remoteNoSsl = createPoolConfig("postgresql://u:p@db.example.com/twiggy");
    expect(remoteNoSsl.ssl).toEqual({ rejectUnauthorized: true });

    const localCfg = createPoolConfig(local);
    expect(localCfg.ssl).toBeUndefined();
  });
});
