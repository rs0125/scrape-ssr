import { Pool } from "pg";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 5,
});

let migrationPromise: Promise<void> | null = null;

async function runMigrations(): Promise<void> {
  await pool.query(
    "ALTER TABLE googlemapscrapejobs ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ"
  );
}

export function ensureMigrations(): Promise<void> {
  if (!migrationPromise) {
    migrationPromise = runMigrations().catch((err) => {
      migrationPromise = null;
      throw err;
    });
  }
  return migrationPromise;
}

export default pool;
