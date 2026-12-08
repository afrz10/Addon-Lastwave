import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from '@neondatabase/serverless';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDirectory = join(here, '..', 'db', 'migrations');
const connectionString = process.env.DATABASE_URL?.trim();

if (!connectionString) {
  console.error('DATABASE_URL is required. No migration was run.');
  process.exit(1);
}

const files = (await readdir(migrationsDirectory))
  .filter((file) => /^\d{3}_[a-z0-9_]+\.sql$/.test(file))
  .sort();

if (files.length === 0) {
  console.error('No valid migration files were found.');
  process.exit(1);
}

const pool = new Pool({ connectionString, max: 1 });
let client;
try {
  client = await pool.connect();
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const existing = await client.query('SELECT version FROM schema_migrations');
  const applied = new Set(existing.rows.map((row) => String(row.version)));

  for (const file of files) {
    const version = file.replace(/\.sql$/, '');
    if (applied.has(version)) {
      console.log(`Already applied: ${version}`);
      continue;
    }

    const sqlText = await readFile(join(migrationsDirectory, file), 'utf8');
    console.log(`Applying: ${version}`);
    await client.query('BEGIN');
    try {
      // Migration files are trusted, versioned source files; no request data is interpolated here.
      await client.query(sqlText);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
  console.log('Migrations complete.');
} catch {
  console.error('Migration failed. Check the database connection and migration SQL.');
  process.exitCode = 1;
} finally {
  if (client) client.release();
  await pool.end();
}
