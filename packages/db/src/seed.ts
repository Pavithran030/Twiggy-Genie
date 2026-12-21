import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pg from "pg";
import * as z from "zod/v4";
import {
  ALLERGENS,
  CATALOG_DISH_ID_RE,
  CATALOG_RESTAURANT_ID_RE,
  CITIES,
  CUISINES,
  VEG_TYPES
} from "@twiggy/contracts";
import {
  buildSafeRestaurantDescription,
  containsPromptInjectionHeuristic,
  normalizeTextForMatch,
  rupeesToPaise
} from "@twiggy/domain";
import { createPoolConfig, isPooledDatabaseUrl } from "./client.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

const rawRestaurantSchema = z.strictObject({
  id: z.string().regex(CATALOG_RESTAURANT_ID_RE),
  name: z.string().min(1),
  city: z.enum(CITIES),
  cuisine: z.enum(CUISINES),
  description: z.string().min(1),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  rating: z.number().finite().min(0).max(5),
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4)
});

const rawDishSchema = z.strictObject({
  id: z.string().regex(CATALOG_DISH_ID_RE),
  restaurant_id: z.string().regex(CATALOG_RESTAURANT_ID_RE),
  name: z.string().min(1),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.enum(ALLERGENS)),
  price: z.number().finite().nonnegative(),
  prep_minutes: z.number().int().nonnegative(),
  rating: z.number().finite().min(0).max(5)
});

export interface SeedAuditReport {
  sha256: string;
  catalogVersion: string;
  restaurantCount: number;
  dishCount: number;
  openCount: number;
  closedCount: number;
  suspiciousDescriptionIds: string[];
  vegCounts: Record<string, number>;
  jainCount: number;
}

function sha256OfBuffers(buffers: readonly Buffer[]): string {
  const hash = crypto.createHash("sha256");
  for (const buf of buffers) hash.update(buf);
  return hash.digest("hex");
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export async function seedCatalog(
  databaseUrl: string,
  seedDirInput?: string
): Promise<SeedAuditReport> {
  if (isPooledDatabaseUrl(databaseUrl)) {
    console.warn(
      "[seed] Warning: seed URL uses a pooled (-pooler) endpoint. Prefer DATABASE_URL_UNPOOLED (direct Neon URL) for bulk seeding."
    );
  }

  const repoRoot = path.resolve(__dirname, "../../..");
  const rawSeedDir = seedDirInput ?? process.env.SEED_DIR;
  const seedDir = rawSeedDir
    ? path.isAbsolute(rawSeedDir)
      ? rawSeedDir
      : path.resolve(repoRoot, rawSeedDir)
    : path.resolve(repoRoot, "data/seed/twiggy_genie_v1");
  const restaurantsPath = path.join(seedDir, "restaurants.json");
  const dishesPath = path.join(seedDir, "dishes.json");

  if (!fs.existsSync(restaurantsPath) || !fs.existsSync(dishesPath)) {
    throw new Error(`Seed files missing in ${seedDir}. Expected restaurants.json and dishes.json.`);
  }

  const restaurantsRawBuf = fs.readFileSync(restaurantsPath);
  const dishesRawBuf = fs.readFileSync(dishesPath);
  const sha256 = sha256OfBuffers([restaurantsRawBuf, dishesRawBuf]);
  const catalogVersion = `v1-${sha256.slice(0, 12)}`;

  const restaurantsParsed = z
    .array(rawRestaurantSchema)
    .parse(JSON.parse(restaurantsRawBuf.toString("utf8")));
  const dishesParsed = z.array(rawDishSchema).parse(JSON.parse(dishesRawBuf.toString("utf8")));

  // Validate uniqueness & referential integrity
  const restIds = new Set<string>();
  const suspiciousDescriptionIds: string[] = [];
  for (const r of restaurantsParsed) {
    if (restIds.has(r.id)) throw new Error(`Duplicate restaurant id: ${r.id}`);
    restIds.add(r.id);
    if (containsPromptInjectionHeuristic(r.description)) {
      suspiciousDescriptionIds.push(r.id);
    }
  }

  const dishIds = new Set<string>();
  const vegCounts: Record<string, number> = { veg: 0, egg: 0, nonveg: 0 };
  let jainCount = 0;
  for (const d of dishesParsed) {
    if (dishIds.has(d.id)) throw new Error(`Duplicate dish id: ${d.id}`);
    dishIds.add(d.id);
    if (!restIds.has(d.restaurant_id)) {
      throw new Error(`Dish ${d.id} references unknown restaurant ${d.restaurant_id}`);
    }
    vegCounts[d.veg_type] = (vegCounts[d.veg_type] ?? 0) + 1;
    if (d.jain_friendly) jainCount++;
  }

  const pool = new pg.Pool(createPoolConfig(databaseUrl, { max: 1 }));
  pool.on("error", (err) => {
    console.warn("[seed] Pool client error:", err.message);
  });
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Batched restaurant upsert (fast over remote Neon RTT)
      for (const batch of chunk(restaurantsParsed, 60)) {
        const params: unknown[] = [];
        const tuples = batch.map((r) => {
          const base = params.length;
          params.push(
            r.id,
            r.name,
            normalizeTextForMatch(r.name),
            r.city,
            r.cuisine,
            r.description,
            buildSafeRestaurantDescription(r.cuisine, r.city),
            r.lat,
            r.lng,
            r.rating,
            r.open_hours,
            r.is_open,
            r.price_band,
            catalogVersion
          );
          return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11},$${base + 12},$${base + 13},$${base + 14})`;
        });
        await client.query(
          `INSERT INTO restaurants (
            id, name, normalized_name, city, cuisine,
            raw_description_restricted, safe_description,
            lat, lng, rating, open_hours, is_open, price_band, catalog_version
          ) VALUES ${tuples.join(",")}
          ON CONFLICT (id) DO UPDATE SET
            name = EXCLUDED.name,
            normalized_name = EXCLUDED.normalized_name,
            city = EXCLUDED.city,
            cuisine = EXCLUDED.cuisine,
            raw_description_restricted = EXCLUDED.raw_description_restricted,
            safe_description = EXCLUDED.safe_description,
            lat = EXCLUDED.lat,
            lng = EXCLUDED.lng,
            rating = EXCLUDED.rating,
            open_hours = EXCLUDED.open_hours,
            is_open = EXCLUDED.is_open,
            price_band = EXCLUDED.price_band,
            catalog_version = EXCLUDED.catalog_version`,
          params
        );
      }

      // Batched dish upsert (12 queries total for 3,000 rows instead of 3,000 round-trips)
      for (const batch of chunk(dishesParsed, 250)) {
        const params: unknown[] = [];
        const tuples = batch.map((d) => {
          const base = params.length;
          params.push(
            d.id,
            d.restaurant_id,
            d.name,
            normalizeTextForMatch(d.name),
            d.veg_type,
            d.jain_friendly,
            d.spice_level,
            [...new Set(d.allergens)].sort(),
            rupeesToPaise(d.price),
            d.prep_minutes,
            d.rating,
            catalogVersion
          );
          return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11},$${base + 12})`;
        });
        await client.query(
          `INSERT INTO dishes (
            id, restaurant_id, name, normalized_name,
            veg_type, jain_friendly, spice_level, allergens,
            price_paise, prep_minutes, rating, catalog_version
          ) VALUES ${tuples.join(",")}
          ON CONFLICT (id) DO UPDATE SET
            restaurant_id = EXCLUDED.restaurant_id,
            name = EXCLUDED.name,
            normalized_name = EXCLUDED.normalized_name,
            veg_type = EXCLUDED.veg_type,
            jain_friendly = EXCLUDED.jain_friendly,
            spice_level = EXCLUDED.spice_level,
            allergens = EXCLUDED.allergens,
            price_paise = EXCLUDED.price_paise,
            prep_minutes = EXCLUDED.prep_minutes,
            rating = EXCLUDED.rating,
            catalog_version = EXCLUDED.catalog_version`,
          params
        );
      }

      await client.query(
        `INSERT INTO seed_metadata (key, sha256, catalog_version, restaurant_count, dish_count, imported_at)
         VALUES ('canonical_catalog', $1, $2, $3, $4, now())
         ON CONFLICT (key) DO UPDATE SET
           sha256 = EXCLUDED.sha256,
           catalog_version = EXCLUDED.catalog_version,
           restaurant_count = EXCLUDED.restaurant_count,
           dish_count = EXCLUDED.dish_count,
           imported_at = now()`,
        [sha256, catalogVersion, restaurantsParsed.length, dishesParsed.length]
      );

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }

  return {
    sha256,
    catalogVersion,
    restaurantCount: restaurantsParsed.length,
    dishCount: dishesParsed.length,
    openCount: restaurantsParsed.filter((r) => r.is_open).length,
    closedCount: restaurantsParsed.filter((r) => !r.is_open).length,
    suspiciousDescriptionIds,
    vegCounts,
    jainCount
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const unpooled = process.env.DATABASE_URL_UNPOOLED?.trim();
  const dbUrl = unpooled || process.env.DATABASE_URL;
  if (!dbUrl) {
    console.error("DATABASE_URL_UNPOOLED (preferred for Neon) or DATABASE_URL is required");
    process.exit(1);
  }
  console.log(
    unpooled
      ? "Seeding catalog using DATABASE_URL_UNPOOLED (direct connection)."
      : "Seeding catalog using DATABASE_URL."
  );
  seedCatalog(dbUrl)
    .then((report) => {
      console.log("Seed completed:", JSON.stringify(report, null, 2));
    })
    .catch((err) => {
      console.error("Seed failed:", err);
      process.exit(1);
    });
}
