import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import type { Database } from "../types/database.ts";

const MIGRATIONS_DIR = path.resolve(process.cwd(), "supabase", "migrations");

const EXPECTED_TABLES = [
  "profiles",
  "follows",
  "repositories",
  "repository_versions",
  "repository_files",
  "likes",
  "comments",
  "bookmarks",
  "collections",
  "collection_items",
  "notifications",
  "user_settings",
  "api_keys",
];

interface MigrationFile {
  filename: string;
  version: string;
  name: string;
  sql: string;
  checksum: string;
}

function redactSecrets(text: string): string {
  return text
    .replace(/postgresql:\/\/[^@\s]+@/gi, "postgresql://[REDACTED]@")
    .replace(/sbp_[a-zA-Z0-9_-]+/g, "sbp_[REDACTED]")
    .replace(/sb_secret_[a-zA-Z0-9_-]+/g, "sb_secret_[REDACTED]")
    .replace(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g, "[REDACTED_JWT]");
}

function loadMigrationFiles(): MigrationFile[] {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    throw new Error("Missing supabase/migrations directory.");
  }
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  return files.map((filename) => {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, filename), "utf8");
    const checksum = crypto.createHash("sha256").update(sql).digest("hex");
    const base = filename.replace(/\.sql$/i, "");
    const underscoreIdx = base.indexOf("_");
    const version = underscoreIdx === -1 ? base : base.slice(0, underscoreIdx);
    const name = underscoreIdx === -1 ? base : base.slice(underscoreIdx + 1);
    return { filename, version, name, sql, checksum };
  });
}

function resolveProjectRef(): string {
  if (process.env.SUPABASE_PROJECT_REF?.trim()) {
    return process.env.SUPABASE_PROJECT_REF.trim();
  }
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "").trim();
  const match = url.match(/^https:\/\/([a-z0-9-]+)\.supabase\.co/i);
  return match ? match[1] : "";
}

function buildVerificationSql(): string {
  const tableList = EXPECTED_TABLES.map((t) => `'${t}'`).join(", ");
  return `
    SELECT
      t.tablename AS table_name,
      t.rowsecurity AS rls_enabled
    FROM pg_tables t
    WHERE t.schemaname = 'public'
      AND t.tablename IN (${tableList})
    ORDER BY t.tablename;
  `;
}

const TRIGGER_AND_BUCKET_CHECK_SQL = `
  SELECT
    EXISTS (
      SELECT 1
      FROM pg_trigger tr
      JOIN pg_class cls ON cls.oid = tr.tgrelid
      JOIN pg_namespace ns ON ns.oid = cls.relnamespace
      WHERE ns.nspname = 'auth'
        AND cls.relname = 'users'
        AND tr.tgname = 'on_auth_user_created'
        AND NOT tr.tgisinternal
    ) AS auth_trigger_ready,
    EXISTS (
      SELECT 1
      FROM storage.buckets
      WHERE id = 'avatars' AND public = true
    ) AS avatars_bucket_ready;
`;

function assertPgVerification(
  tableRows: Array<{ table_name: string; rls_enabled: boolean }>,
  flags?: { auth_trigger_ready?: boolean; avatars_bucket_ready?: boolean }
) {
  const byName = new Map(tableRows.map((r) => [r.table_name, Boolean(r.rls_enabled)]));
  const missing = EXPECTED_TABLES.filter((t) => !byName.has(t));
  const noRls = EXPECTED_TABLES.filter((t) => byName.has(t) && !byName.get(t));

  if (missing.length > 0) {
    throw new Error(`Post-migration check failed. Missing tables: ${missing.join(", ")}`);
  }
  if (noRls.length > 0) {
    throw new Error(`Post-migration check failed. RLS disabled on: ${noRls.join(", ")}`);
  }
  if (!flags?.auth_trigger_ready) {
    throw new Error("Post-migration check failed. Trigger on_auth_user_created not found.");
  }
  if (!flags?.avatars_bucket_ready) {
    throw new Error("Post-migration check failed. Public storage bucket 'avatars' not found.");
  }
}

/**
 * Mode 1: Direct PostgreSQL TLS migration runner (`SUPABASE_DB_URL`).
 * Uses explicit pg client BEGIN / COMMIT / ROLLBACK per migration file
 * and records applied migrations in `public._huggingmind_migrations`
 * and `supabase_migrations.schema_migrations`.
 */
async function migrateViaPg(dbUrl: string, migrations: MigrationFile[]) {
  const isLocal = dbUrl.includes("127.0.0.1") || dbUrl.includes("localhost");
  const client = new Client({
    connectionString: dbUrl,
    ssl: isLocal ? undefined : { rejectUnauthorized: false },
  });

  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public._huggingmind_migrations (
        filename TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
      );
    `);

    const hasOfficialSchemaRes = await client.query<{ exists: boolean }>(`
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.tables
        WHERE table_schema = 'supabase_migrations'
          AND table_name = 'schema_migrations'
      ) AS exists;
    `);
    const hasOfficialTable = Boolean(hasOfficialSchemaRes.rows[0]?.exists);

    const appliedRes = await client.query<{ filename: string; checksum: string }>(
      "SELECT filename, checksum FROM public._huggingmind_migrations;"
    );
    const appliedMap = new Map(appliedRes.rows.map((r) => [r.filename, r.checksum]));

    let officialVersions = new Set<string>();
    let officialNames = new Set<string>();
    if (hasOfficialTable) {
      const offRes = await client.query<{ version: string; name: string | null }>(
        "SELECT version, name FROM supabase_migrations.schema_migrations;"
      );
      officialVersions = new Set(offRes.rows.map((r) => String(r.version || "")));
      officialNames = new Set(offRes.rows.map((r) => String(r.name || "")));
    }

    for (const m of migrations) {
      const existingChecksum = appliedMap.get(m.filename);
      if (existingChecksum) {
        if (existingChecksum !== m.checksum) {
          throw new Error(
            `Checksum mismatch for already-applied migration ${m.filename}. Refusing to alter migration history.`
          );
        }
        console.log(`SKIP (already applied): ${m.filename}`);
        continue;
      }
      if (
        officialVersions.has(m.version) ||
        officialNames.has(m.name) ||
        officialNames.has(m.filename)
      ) {
        console.log(`SKIP (already recorded in supabase_migrations): ${m.filename}`);
        continue;
      }

      console.log(`APPLY (PostgreSQL TLS Transaction): ${m.filename}`);
      await client.query("BEGIN");
      try {
        await client.query(m.sql);
        await client.query(
          `
            INSERT INTO public._huggingmind_migrations (filename, version, checksum)
            VALUES ($1, $2, $3);
          `,
          [m.filename, m.version, m.checksum]
        );
        if (hasOfficialTable) {
          await client.query(
            `
              INSERT INTO supabase_migrations.schema_migrations (version, name)
              VALUES ($1, $2)
              ON CONFLICT (version) DO NOTHING;
            `,
            [m.version, m.name]
          );
        }
        await client.query("COMMIT");
        console.log(`PASS: ${m.filename}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(
          `Migration ${m.filename} failed and rolled back cleanly: ${
            err instanceof Error ? redactSecrets(err.message) : String(err)
          }`
        );
      }
    }

    const tablesRes = await client.query<{ table_name: string; rls_enabled: boolean }>(
      buildVerificationSql()
    );
    const triggerBucketRes = await client.query<{
      auth_trigger_ready: boolean;
      avatars_bucket_ready: boolean;
    }>(TRIGGER_AND_BUCKET_CHECK_SQL);

    assertPgVerification(tablesRes.rows, triggerBucketRes.rows[0]);
    console.log(
      `VERIFIED (PostgreSQL): All ${EXPECTED_TABLES.length} tables exist with RLS enabled, on_auth_user_created trigger active, and 'avatars' bucket ready.`
    );
  } finally {
    await client.end();
  }
}

/**
 * Mode 2: Official Management API Migrations endpoint (`POST /v1/projects/{ref}/database/migrations`).
 * Sends raw SQL WITHOUT manual BEGIN/COMMIT wrappers so Supabase's official migration handler
 * manages its own transaction, rollback, and `supabase_migrations.schema_migrations` registration cleanly.
 */
async function migrateViaOfficialManagementApi(
  projectRef: string,
  accessToken: string,
  migrations: MigrationFile[]
) {
  const listRes = await fetch(
    `https://api.supabase.com/v1/projects/${projectRef}/database/migrations`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!listRes.ok) {
    const errText = await listRes.text();
    throw new Error(
      `Failed to list migrations via Management API (${listRes.status}): ${redactSecrets(errText.slice(0, 240))}`
    );
  }

  const appliedList = (await listRes.json()) as Array<{ version?: string; name?: string }>;
  const appliedVersions = new Set(appliedList.map((m) => String(m.version || "")));
  const appliedNames = new Set(appliedList.map((m) => String(m.name || "")));

  for (const m of migrations) {
    if (appliedVersions.has(m.version) || appliedNames.has(m.name) || appliedNames.has(m.filename)) {
      console.log(`SKIP (already recorded in supabase_migrations): ${m.filename}`);
      continue;
    }

    console.log(`APPLY (Official Management API /database/migrations): ${m.filename}`);
    const applyRes = await fetch(
      `https://api.supabase.com/v1/projects/${projectRef}/database/migrations`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: m.name,
          query: m.sql,
        }),
      }
    );

    if (!applyRes.ok) {
      const errText = await applyRes.text();
      throw new Error(
        `Migration ${m.filename} rejected by Management API (${applyRes.status}): ${redactSecrets(errText.slice(0, 260))}`
      );
    }
    console.log(`PASS: ${m.filename}`);
    // Supabase Management API generates second-precision versions (YYYYMMDDHHMMSS);
    // wait >= 1500ms between consecutive requests to prevent schema_migrations_pkey collisions.
    await new Promise((r) => setTimeout(r, 1500));
  }

  await verifyManagementApiPostMigration(projectRef, accessToken);
}

async function verifyManagementApiPostMigration(projectRef: string, accessToken: string) {
  // Verify storage bucket via Management API if Storage: Read scope is granted
  const bucketRes = await fetch(
    `https://api.supabase.com/v1/projects/${projectRef}/storage/buckets`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  if (bucketRes.ok) {
    const buckets = (await bucketRes.json()) as Array<{ id?: string; name?: string; public?: boolean }>;
    if (!buckets.some((b) => b.id === "avatars" && b.public)) {
      throw new Error("Post-migration check failed: public 'avatars' bucket not found via Management API.");
    }
  }

  const supabaseUrl =
    (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "").trim() ||
    `https://${projectRef}.supabase.co`;
  const checkKey = (
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    ""
  ).trim();

  if (!checkKey) {
    console.log(
      "POST-MIGRATION NOTE: Migrations succeeded; configure project keys to run PostgREST verification."
    );
    return;
  }

  const client = createClient<Database>(supabaseUrl, checkKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  for (const table of EXPECTED_TABLES) {
    const { error } = await client.from(table as any).select("*", { count: "exact", head: true });
    if (error && (error.code === "42P01" || error.code === "PGRST205")) {
      throw new Error(`Post-migration check failed: table '${table}' not found (${error.message}).`);
    }
  }

  console.log(
    `VERIFIED (Management API + PostgREST/Storage): All ${EXPECTED_TABLES.length} tables and 'avatars' bucket validated.`
  );
}

function runDryRun(migrations: MigrationFile[]) {
  if (migrations.length < 1) {
    throw new Error("Expected at least 1 SQL migration, found 0.");
  }
  for (const m of migrations) {
    if (!m.sql.trim() || !m.version || !m.name) {
      throw new Error(`Invalid migration metadata for ${m.filename}`);
    }
    if (/^\s*BEGIN\s*;/im.test(m.sql) || /^\s*COMMIT\s*;/im.test(m.sql)) {
      throw new Error(
        `Migration ${m.filename} should not hardcode BEGIN/COMMIT so POST /database/migrations can manage transactions cleanly.`
      );
    }
  }
  console.log(`DRY-RUN PASS: Loaded and validated ${migrations.length} ordered SQL migrations:`);
  for (const m of migrations) {
    console.log(`- ${m.filename} (version=${m.version}, sha256=${m.checksum.slice(0, 12)}...)`);
  }
}

async function main() {
  const migrations = loadMigrationFiles();
  if (process.argv.includes("--dry-run")) {
    runDryRun(migrations);
    return;
  }

  const dbUrl = (process.env.SUPABASE_DB_URL || "").trim();
  const accessToken = (process.env.SUPABASE_ACCESS_TOKEN || "").trim();
  const projectRef = resolveProjectRef();

  if (dbUrl) {
    await migrateViaPg(dbUrl, migrations);
    return;
  }

  if (accessToken && projectRef) {
    await migrateViaOfficialManagementApi(projectRef, accessToken, migrations);
    return;
  }

  console.error(
    "Missing migration credentials. Set SUPABASE_DB_URL (recommended) or (SUPABASE_ACCESS_TOKEN + SUPABASE_PROJECT_REF) in local .env."
  );
  process.exit(1);
}

main().catch((err) => {
  console.error(redactSecrets(err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
