import { describe, expect, it } from "vitest";
import { loadConfig } from "@twiggy/api";

describe("API runtime configuration", () => {
  const baseEnv = {
    DATABASE_URL: "postgresql://twiggy:local_dev_only@127.0.0.1:5432/twiggy_test"
  };

  it("defaults TRUST_PROXY to 0 for direct local runs", () => {
    const cfg = loadConfig({ ...baseEnv, TRUST_PROXY: undefined });
    expect(cfg.trustProxy).toBe(0);
  });

  it("parses valid TRUST_PROXY hop counts for reverse-proxy deployments", () => {
    const cfg = loadConfig({ ...baseEnv, TRUST_PROXY: "1" });
    expect(cfg.trustProxy).toBe(1);
  });

  it("rejects negative or excessive TRUST_PROXY values", () => {
    expect(() => loadConfig({ ...baseEnv, TRUST_PROXY: "-1" })).toThrow();
    expect(() => loadConfig({ ...baseEnv, TRUST_PROXY: "6" })).toThrow();
  });
});
