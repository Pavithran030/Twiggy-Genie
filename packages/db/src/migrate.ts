import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pg from "pg";
import { createPoolConfig, isPooledDatabaseUrl } from "./client.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

export async function runMigrations(databaseUrl: string): Promise<string[]> {
  if (isPooledDatabaseUrl(databaseUrl)) {
    console.warn(
      "[migrate] Warning: migration URL uses a pooled (-pooler) endpoint. Set DATABASE_URL_UNPOOLED to your direct Neon connection string."
    );
  }

  const distMigrationsDir = path.resolve(__dirname, "migrations");
  const srcMigrationsDir = path.resolve(__dirname, "../src/migrations");
  const migrationsDir = fs.existsSync(distMigrationsDir) ? distMigrationsDir : srcMigrationsDir;
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const pool = new pg.Pool(createPoolConfig(databaseUrl, { max: 1 }));
  pool.on("error", (err) => {
    console.warn("[migrate] Pool client error:", err.message);
  });
  const applied: string[] = [];
  try {
    const client = await pool.connect();
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          filename text PRIMARY KEY,
          applied_at timestamptz NOT NULL DEFAULT now()
        );
      `);
      for (const file of files) {
        const exists = await client.query("SELECT 1 FROM schema_migrations WHERE filename = $1", [
          file
        ]);
        if (exists.rowCount && exists.rowCount > 0) continue;

        const sqlText = fs.readFileSync(path.join(migrationsDir, file), "utf8");
        await client.query("BEGIN");
        try {
          await client.query(sqlText);
          await client.query("INSERT INTO schema_migrations (filename) VALUES ($1)", [file]);
          await client.query("COMMIT");
          applied.push(file);
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        }
      }
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
  return applied;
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
      ? "Running migrations using DATABASE_URL_UNPOOLED (direct connection)."
      : "Running migrations using DATABASE_URL."
  );
  runMigrations(dbUrl)
    .then((applied) => {
      console.log(
        applied.length ? `Applied migrations: ${applied.join(", ")}` : "Schema up to date."
      );
    })
    .catch((err) => {
      console.error("Migration failed:", err);
      process.exit(1);
    });
}
