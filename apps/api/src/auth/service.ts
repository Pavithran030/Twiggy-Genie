import crypto from "node:crypto";
import { hash as argon2Hash, verify as argon2Verify } from "@node-rs/argon2";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { CITY_COORDINATES, type City, type Diet } from "@twiggy/contracts";
import {
  accessTokens,
  addresses,
  carts,
  checkoutPreviews,
  profiles,
  users,
  type TwiggyDb
} from "@twiggy/db";
import { normalizeAllergens, positiveRupeesToPaise } from "@twiggy/domain";
import type { AppConfig } from "../config.js";
import { generateOpaqueToken, sha256Hex } from "../safety/crypto.js";
import { TwiggyError } from "../safety/errors.js";

export type TokenScope = "api" | "mcp" | "eval";

export interface AuthenticatedUser {
  userId: string;
  email: string;
  isEvalUser: boolean;
  tokenHash: string;
  tokenKind: "session" | "mcp" | "eval";
  scopes: string[];
  tokenExpiresAt: Date;
}

export interface UserProfileView {
  user_id: string;
  email: string;
  is_eval_user: boolean;
  diet: Diet;
  allergens: string[];
  default_budget_paise: number;
  default_budget: number;
  memory_opt_in: boolean;
  version: number;
  address: {
    id: string;
    label: string;
    city: City;
    address_line: string;
    lat: number;
    lng: number;
    version: number;
  };
  addresses: Array<{
    id: string;
    label: string;
    city: City;
    address_line: string;
    lat: number;
    lng: number;
    is_default: boolean;
    version: number;
  }>;
}

const ARGON2_OPTS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1
};

export async function hashPassword(password: string): Promise<string> {
  return argon2Hash(password, ARGON2_OPTS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2Verify(hash, password, ARGON2_OPTS);
  } catch {
    return false;
  }
}

function resolveAllergensOrThrow(raw: readonly string[]): string[] {
  const norm = normalizeAllergens(raw);
  if (!norm.ok) {
    throw new TwiggyError({
      code: "UNSUPPORTED_ALLERGEN",
      message: `Unsupported allergen value(s): ${norm.unsupported.join(", ")}`,
      details: { unsupported: norm.unsupported },
      suggestedAction: "Use supported labels: dairy, egg, gluten, peanut, shellfish, soy, tree_nut."
    });
  }
  return norm.allergens;
}

export async function issueToken(
  db: TwiggyDb,
  userId: string,
  kind: "session" | "mcp" | "eval",
  scopes: string[],
  ttlHours: number,
  label?: string
): Promise<{ rawToken: string; tokenHash: string; expiresAt: Date }> {
  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000);
  await db.insert(accessTokens).values({
    tokenHash,
    userId,
    kind,
    label: label ?? null,
    scopes,
    expiresAt
  });
  return { rawToken, tokenHash, expiresAt };
}

export async function authenticateRawToken(
  db: TwiggyDb,
  rawToken: string | undefined | null,
  requiredScope?: TokenScope
): Promise<AuthenticatedUser> {
  if (!rawToken || rawToken.length < 16 || rawToken.length > 512) {
    throw new TwiggyError({
      code: "AUTH_REQUIRED",
      message: "Authentication token is missing or malformed."
    });
  }
  const tokenHash = sha256Hex(rawToken);
  const now = new Date();
  const rows = await db
    .select({
      tokenHash: accessTokens.tokenHash,
      userId: accessTokens.userId,
      kind: accessTokens.kind,
      scopes: accessTokens.scopes,
      expiresAt: accessTokens.expiresAt,
      revokedAt: accessTokens.revokedAt,
      email: users.email,
      isEvalUser: users.isEvalUser
    })
    .from(accessTokens)
    .innerJoin(users, eq(users.id, accessTokens.userId))
    .where(
      and(
        eq(accessTokens.tokenHash, tokenHash),
        isNull(accessTokens.revokedAt),
        gt(accessTokens.expiresAt, now)
      )
    )
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new TwiggyError({
      code: "AUTH_REQUIRED",
      message: "Invalid, expired, or revoked authentication token."
    });
  }

  if (requiredScope && !row.scopes.includes(requiredScope) && !row.scopes.includes("api")) {
    throw new TwiggyError({
      code: "FORBIDDEN",
      message: `Token lacks required scope '${requiredScope}'.`
    });
  }

  // Opportunistic last-used update without blocking critical path
  void db
    .update(accessTokens)
    .set({ lastUsedAt: now })
    .where(eq(accessTokens.tokenHash, tokenHash))
    .catch(() => undefined);

  return {
    userId: row.userId,
    email: row.email,
    isEvalUser: row.isEvalUser,
    tokenHash: row.tokenHash,
    tokenKind: row.kind as "session" | "mcp" | "eval",
    scopes: row.scopes,
    tokenExpiresAt: row.expiresAt
  };
}

export async function revokeTokenByHash(
  db: TwiggyDb,
  tokenHash: string,
  userId?: string
): Promise<boolean> {
  const condition = userId
    ? and(eq(accessTokens.tokenHash, tokenHash), eq(accessTokens.userId, userId))
    : eq(accessTokens.tokenHash, tokenHash);
  const res = await db
    .update(accessTokens)
    .set({ revokedAt: new Date() })
    .where(condition)
    .returning({ tokenHash: accessTokens.tokenHash });
  return res.length > 0;
}

export async function signupUser(
  db: TwiggyDb,
  config: AppConfig,
  input: {
    email: string;
    password: string;
    diet: Diet;
    allergens: string[];
    city: City;
    address_label: string;
    address_line?: string;
    lat?: number;
    lng?: number;
    budget: number;
  }
): Promise<{ user: UserProfileView; sessionToken: string; expiresAt: Date }> {
  const email = input.email.trim().toLowerCase();
  const allergens = resolveAllergensOrThrow(input.allergens);
  const budgetPaise = positiveRupeesToPaise(input.budget);
  const cityDefault = CITY_COORDINATES[input.city];
  const lat = input.lat ?? cityDefault.lat;
  const lng = input.lng ?? cityDefault.lng;
  const addressLine = input.address_line ?? cityDefault.label;
  const passwordHash = await hashPassword(input.password);

  let userId: string;
  try {
    userId = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(users)
        .values({ email, passwordHash, isEvalUser: false })
        .returning({ id: users.id });
      if (!created) throw new Error("Failed to create user");

      await tx.insert(profiles).values({
        userId: created.id,
        diet: input.diet,
        allergens,
        defaultBudgetPaise: budgetPaise,
        memoryOptIn: true,
        version: 1
      });

      const [addr] = await tx
        .insert(addresses)
        .values({
          userId: created.id,
          label: input.address_label,
          city: input.city,
          addressLine,
          lat,
          lng,
          isDefault: true,
          version: 1
        })
        .returning({ id: addresses.id });

      await tx.insert(carts).values({
        userId: created.id,
        addressId: addr?.id ?? null,
        version: 0,
        status: "ACTIVE",
        constraintSnapshot: {}
      });

      return created.id;
    });
  } catch (err: unknown) {
    const pgErr = err as { code?: string; cause?: { code?: string } };
    if (pgErr.code === "23505" || pgErr.cause?.code === "23505") {
      throw new TwiggyError({
        code: "INVALID_ARGUMENT",
        message: "An account with this email already exists.",
        httpStatus: 409
      });
    }
    throw err;
  }

  const token = await issueToken(
    db,
    userId,
    "session",
    ["api", "mcp"],
    config.sessionTtlHours,
    "Web session"
  );
  const profile = await getProfileWithAddresses(db, userId);
  return { user: profile, sessionToken: token.rawToken, expiresAt: token.expiresAt };
}

export async function loginUser(
  db: TwiggyDb,
  config: AppConfig,
  input: { email: string; password: string }
): Promise<{ user: UserProfileView; sessionToken: string; expiresAt: Date }> {
  const email = input.email.trim().toLowerCase();
  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      passwordHash: users.passwordHash
    })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  if (!user || !user.passwordHash) {
    throw new TwiggyError({
      code: "AUTH_REQUIRED",
      message: "Invalid email or password."
    });
  }

  const valid = await verifyPassword(user.passwordHash, input.password);
  if (!valid) {
    throw new TwiggyError({
      code: "AUTH_REQUIRED",
      message: "Invalid email or password."
    });
  }

  const token = await issueToken(
    db,
    user.id,
    "session",
    ["api", "mcp"],
    config.sessionTtlHours,
    "Web session"
  );
  const profile = await getProfileWithAddresses(db, user.id);
  return { user: profile, sessionToken: token.rawToken, expiresAt: token.expiresAt };
}

/**
 * Exact evaluator contract: POST /api/eval/token
 * Creates a brand-new isolated user, profile, demo city address, empty active cart, and fresh opaque bearer token.
 */
export async function createEvalUserAndToken(
  db: TwiggyDb,
  config: AppConfig,
  input: { diet: Diet; allergens: string[]; city: City; budget: number }
): Promise<{ token: string; userId: string; expiresAt: Date }> {
  const allergens = resolveAllergensOrThrow(input.allergens);
  const budgetPaise = positiveRupeesToPaise(input.budget);
  const cityDefault = CITY_COORDINATES[input.city];
  const uniqueEmail = `eval+${crypto.randomUUID()}@eval.twiggy.local`;

  const userId = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(users)
      .values({ email: uniqueEmail, passwordHash: null, isEvalUser: true })
      .returning({ id: users.id });
    if (!created) throw new Error("Failed to create eval user");

    await tx.insert(profiles).values({
      userId: created.id,
      diet: input.diet,
      allergens,
      defaultBudgetPaise: budgetPaise,
      memoryOptIn: false,
      version: 1
    });

    const [addr] = await tx
      .insert(addresses)
      .values({
        userId: created.id,
        label: "Demo City Center",
        city: input.city,
        addressLine: cityDefault.label,
        lat: cityDefault.lat,
        lng: cityDefault.lng,
        isDefault: true,
        version: 1
      })
      .returning({ id: addresses.id });

    await tx.insert(carts).values({
      userId: created.id,
      addressId: addr?.id ?? null,
      version: 0,
      status: "ACTIVE",
      constraintSnapshot: {}
    });

    return created.id;
  });

  const issued = await issueToken(
    db,
    userId,
    "eval",
    ["api", "mcp", "eval"],
    config.evalTokenTtlHours,
    "Evaluator isolated token"
  );
  return { token: issued.rawToken, userId, expiresAt: issued.expiresAt };
}

export async function getProfileWithAddresses(
  db: TwiggyDb,
  userId: string
): Promise<UserProfileView> {
  const [row] = await db
    .select({
      userId: users.id,
      email: users.email,
      isEvalUser: users.isEvalUser,
      diet: profiles.diet,
      allergens: profiles.allergens,
      defaultBudgetPaise: profiles.defaultBudgetPaise,
      memoryOptIn: profiles.memoryOptIn,
      version: profiles.version
    })
    .from(users)
    .innerJoin(profiles, eq(profiles.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);

  if (!row) {
    throw new TwiggyError({ code: "NOT_FOUND", message: "User profile not found." });
  }

  const addrRows = await db
    .select()
    .from(addresses)
    .where(eq(addresses.userId, userId))
    .orderBy(desc(addresses.isDefault), desc(addresses.updatedAt));

  const primary = addrRows.find((a) => a.isDefault) ?? addrRows[0];
  if (!primary) {
    throw new TwiggyError({ code: "NOT_FOUND", message: "User address not found." });
  }

  return {
    user_id: row.userId,
    email: row.email,
    is_eval_user: row.isEvalUser,
    diet: row.diet as Diet,
    allergens: row.allergens,
    default_budget_paise: row.defaultBudgetPaise,
    default_budget: Number((row.defaultBudgetPaise / 100).toFixed(2)),
    memory_opt_in: row.memoryOptIn,
    version: row.version,
    address: {
      id: primary.id,
      label: primary.label,
      city: primary.city as City,
      address_line: primary.addressLine,
      lat: primary.lat,
      lng: primary.lng,
      version: primary.version
    },
    addresses: addrRows.map((a) => ({
      id: a.id,
      label: a.label,
      city: a.city as City,
      address_line: a.addressLine,
      lat: a.lat,
      lng: a.lng,
      is_default: a.isDefault,
      version: a.version
    }))
  };
}

export async function updateProfile(
  db: TwiggyDb,
  userId: string,
  input: {
    diet?: Diet;
    allergens?: string[];
    default_budget?: number;
    memory_opt_in?: boolean;
  }
): Promise<UserProfileView> {
  const normalizedAllergens =
    input.allergens !== undefined ? resolveAllergensOrThrow(input.allergens) : undefined;
  const budgetPaise =
    input.default_budget !== undefined ? positiveRupeesToPaise(input.default_budget) : undefined;

  await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .for("update");
    if (!current) {
      throw new TwiggyError({ code: "NOT_FOUND", message: "Profile not found." });
    }

    await tx
      .update(profiles)
      .set({
        diet: input.diet ?? current.diet,
        allergens: normalizedAllergens ?? current.allergens,
        defaultBudgetPaise: budgetPaise ?? current.defaultBudgetPaise,
        memoryOptIn: input.memory_opt_in ?? current.memoryOptIn,
        version: current.version + 1,
        updatedAt: new Date()
      })
      .where(eq(profiles.userId, userId));

    // Invalidate all pending quotes when profile restrictions/budget change
    await tx
      .update(checkoutPreviews)
      .set({ invalidatedAt: new Date() })
      .where(
        and(
          eq(checkoutPreviews.userId, userId),
          isNull(checkoutPreviews.usedAt),
          isNull(checkoutPreviews.invalidatedAt)
        )
      );
  });

  return getProfileWithAddresses(db, userId);
}

export async function createAddress(
  db: TwiggyDb,
  userId: string,
  input: {
    label: string;
    city: City;
    address_line: string;
    lat?: number;
    lng?: number;
    make_default: boolean;
  }
): Promise<UserProfileView> {
  const cityDefault = CITY_COORDINATES[input.city];
  await db.transaction(async (tx) => {
    if (input.make_default) {
      await tx
        .update(addresses)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(and(eq(addresses.userId, userId), eq(addresses.isDefault, true)));
    }
    const [created] = await tx
      .insert(addresses)
      .values({
        userId,
        label: input.label,
        city: input.city,
        addressLine: input.address_line,
        lat: input.lat ?? cityDefault.lat,
        lng: input.lng ?? cityDefault.lng,
        isDefault: input.make_default,
        version: 1
      })
      .returning({ id: addresses.id });

    if (input.make_default && created) {
      await tx
        .update(carts)
        .set({ addressId: created.id, updatedAt: new Date() })
        .where(and(eq(carts.userId, userId), eq(carts.status, "ACTIVE")));
      await tx
        .update(checkoutPreviews)
        .set({ invalidatedAt: new Date() })
        .where(
          and(
            eq(checkoutPreviews.userId, userId),
            isNull(checkoutPreviews.usedAt),
            isNull(checkoutPreviews.invalidatedAt)
          )
        );
    }
  });
  return getProfileWithAddresses(db, userId);
}

export async function updateAddress(
  db: TwiggyDb,
  userId: string,
  addressId: string,
  input: {
    label?: string;
    city?: City;
    address_line?: string;
    lat?: number;
    lng?: number;
    make_default?: boolean;
  }
): Promise<UserProfileView> {
  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(addresses)
      .where(and(eq(addresses.id, addressId), eq(addresses.userId, userId)))
      .for("update");
    if (!existing) {
      throw new TwiggyError({ code: "NOT_FOUND", message: "Address not found." });
    }

    const nextCity = (input.city ?? existing.city) as City;
    const cityDefault = CITY_COORDINATES[nextCity];
    const cityChanged = input.city !== undefined && input.city !== existing.city;

    if (input.make_default) {
      await tx
        .update(addresses)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(and(eq(addresses.userId, userId), eq(addresses.isDefault, true)));
    }

    await tx
      .update(addresses)
      .set({
        label: input.label ?? existing.label,
        city: nextCity,
        addressLine: input.address_line ?? existing.addressLine,
        lat: input.lat ?? (cityChanged ? cityDefault.lat : existing.lat),
        lng: input.lng ?? (cityChanged ? cityDefault.lng : existing.lng),
        isDefault: input.make_default ?? existing.isDefault,
        version: existing.version + 1,
        updatedAt: new Date()
      })
      .where(eq(addresses.id, addressId));

    if (input.make_default || existing.isDefault) {
      await tx
        .update(checkoutPreviews)
        .set({ invalidatedAt: new Date() })
        .where(
          and(
            eq(checkoutPreviews.userId, userId),
            isNull(checkoutPreviews.usedAt),
            isNull(checkoutPreviews.invalidatedAt)
          )
        );
    }
  });
  return getProfileWithAddresses(db, userId);
}

export async function listUserMcpTokens(db: TwiggyDb, userId: string) {
  const rows = await db
    .select({
      tokenPrefix: accessTokens.tokenHash,
      kind: accessTokens.kind,
      label: accessTokens.label,
      scopes: accessTokens.scopes,
      expiresAt: accessTokens.expiresAt,
      revokedAt: accessTokens.revokedAt,
      lastUsedAt: accessTokens.lastUsedAt,
      createdAt: accessTokens.createdAt
    })
    .from(accessTokens)
    .where(and(eq(accessTokens.userId, userId), eq(accessTokens.kind, "mcp")))
    .orderBy(desc(accessTokens.createdAt));

  return rows.map((r) => ({
    id: r.tokenPrefix.slice(0, 12),
    hash_id: r.tokenPrefix,
    label: r.label ?? "MCP Token",
    scopes: r.scopes,
    expires_at: r.expiresAt.toISOString(),
    revoked_at: r.revokedAt?.toISOString() ?? null,
    last_used_at: r.lastUsedAt?.toISOString() ?? null,
    created_at: r.createdAt.toISOString()
  }));
}
