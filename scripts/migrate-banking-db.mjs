import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";

function loadLocalEnv() {
  for (const filename of [".env.local", ".env"]) {
    const envPath = resolve(process.cwd(), filename);
    if (!existsSync(envPath)) continue;
    const raw = readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

async function main() {
  loadLocalEnv();

  // Per Neon Postgres best practices, always prefer the direct (non-pooled) connection
  // for DDL migrations to avoid PgBouncer transaction-mode issues.
  const connectionString =
    process.env.DATABASE_URL_UNPOOLED?.trim() || process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    console.error(
      "ERROR: Neither DATABASE_URL_UNPOOLED nor DATABASE_URL is set. Run `neon deploy` or add your Neon URI to .env.local first."
    );
    process.exit(1);
  }

  const mode = process.env.DATABASE_URL_UNPOOLED?.trim()
    ? "direct (DATABASE_URL_UNPOOLED)"
    : "standard (DATABASE_URL)";
  console.log(`Connecting to Neon Postgres using ${mode}...`);

  const sqlPath = resolve(process.cwd(), "prisma/migrations/0001_init_banking_core.sql");
  const sql = readFileSync(sqlPath, "utf8");

  const pool = new Pool({
    connectionString,
    ...(connectionString.includes("localhost") || connectionString.includes("sslmode=")
      ? {}
      : { ssl: { rejectUnauthorized: false } }),
  });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(sql);
    await client.query("COMMIT");
    console.log("AtlasLearn Stage 3 banking schema migrated successfully.");
  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Migration failed:", err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
