import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  getSupabaseAccessTokenDiagnostics,
  redactPreflightSecrets,
  supabaseReadOnlyGet,
  type SupabaseAccessTokenDiagnostics,
} from "./supabaseConfig.ts";

export const EXPECTED_SUPABASE_PROJECT_REF = "kkjsacxhdliizgxqovks";
export const EXPECTED_SUPABASE_PROJECT_URL = "https://kkjsacxhdliizgxqovks.supabase.co";
export const LOCAL_EXPRESS_INSPECT_TOKEN_PATH = "/tmp/.huggingmind-express-inspect-token";

const FORBIDDEN_WRITE_SQL_PATTERN =
  /\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE|GRANT|REVOKE|MERGE|CALL|DO)\b/i;

export interface ProjectSummary {
  id: string;
  name: string;
  status: string;
  region?: string;
  organization_id?: string;
}

export interface ReadOnlyInspectionReport {
  exitCode: number;
  connectionStatus: "NOT_CONFIGURED" | "VERIFIED_READ_ONLY" | "ERROR";
  executionContext: "main-express-process" | "standalone-cli";
  projectRef: string;
  tokenDiagnostics: SupabaseAccessTokenDiagnostics;
  lines: string[];
}

export function assertReadOnlySql(sql: string): string {
  const trimmed = sql.trim();
  if (!trimmed) {
    throw new Error("Refusing to execute empty SQL query.");
  }
  if (!/^(WITH|SELECT)\b/i.test(trimmed)) {
    throw new Error("Refusing non-SELECT SQL query in read-only inspection.");
  }
  if (FORBIDDEN_WRITE_SQL_PATTERN.test(trimmed)) {
    throw new Error("Refusing SQL query containing write/DDL keywords.");
  }
  return trimmed;
}

export function verifyProjectIdentity(project: ProjectSummary | undefined | null): ProjectSummary {
  if (!project || typeof project.id !== "string") {
    throw new Error("Supabase project identity verification failed: empty project payload.");
  }
  if (project.id.trim() !== EXPECTED_SUPABASE_PROJECT_REF) {
    throw new Error(
      `Supabase project identity mismatch: expected '${EXPECTED_SUPABASE_PROJECT_REF}', got '${project.id}'. Aborting immediately.`
    );
  }
  return project;
}

export function provisionLocalExpressInspectToken(): string {
  const token = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(LOCAL_EXPRESS_INSPECT_TOKEN_PATH, token, { encoding: "utf8", mode: 0o600 });
  return token;
}

export function readLocalExpressInspectToken(): string | null {
  try {
    if (!fs.existsSync(LOCAL_EXPRESS_INSPECT_TOKEN_PATH)) return null;
    const token = fs.readFileSync(LOCAL_EXPRESS_INSPECT_TOKEN_PATH, "utf8").trim();
    return token || null;
  } catch {
    return null;
  }
}

function loadUnifiedCatalogReadOnlyQuery(): string {
  const filePath = path.resolve(process.cwd(), "supabase", "production_readiness_check.sql");
  const raw = fs.readFileSync(filePath, "utf8");
  const startIdx = raw.indexOf("WITH expected_tables");
  if (startIdx === -1) {
    throw new Error("Could not locate unified read-only query in supabase/production_readiness_check.sql.");
  }
  const endMarker = "ORDER BY sort_group, item;";
  const endIdx = raw.indexOf(endMarker, startIdx);
  if (endIdx === -1) {
    throw new Error("Could not locate end of unified read-only query.");
  }
  const query = raw.slice(startIdx, endIdx + endMarker.length);
  return assertReadOnlySql(query);
}

export async function collectReadOnlySupabaseInspection(
  executionContext: "main-express-process" | "standalone-cli"
): Promise<ReadOnlyInspectionReport> {
  const lines: string[] = [];
  const tokenDiagnostics = getSupabaseAccessTokenDiagnostics();

  lines.push(
    `EXECUTION_CONTEXT: ${
      executionContext === "main-express-process" ? "MAIN_EXPRESS_PROCESS" : "STANDALONE_CLI"
    }`
  );
  lines.push(
    `TOKEN_DIAGNOSTICS: present=${tokenDiagnostics.present} nonEmpty=${tokenDiagnostics.nonEmpty} source=${tokenDiagnostics.source}`
  );

  const configuredRef = (process.env.SUPABASE_PROJECT_REF || "").trim();
  if (configuredRef && configuredRef !== EXPECTED_SUPABASE_PROJECT_REF) {
    lines.push(
      `ABORTED: SUPABASE_PROJECT_REF ('${configuredRef}') does not match expected project '${EXPECTED_SUPABASE_PROJECT_REF}'.`
    );
    return {
      exitCode: 1,
      connectionStatus: "ERROR",
      executionContext,
      projectRef: EXPECTED_SUPABASE_PROJECT_REF,
      tokenDiagnostics,
      lines,
    };
  }

  const accessToken = (process.env.SUPABASE_ACCESS_TOKEN || "").trim();
  if (!tokenDiagnostics.nonEmpty || !accessToken) {
    lines.push("CONNECTION_STATUS: NOT_CONFIGURED");
    lines.push(
      `SUPABASE_ACCESS_TOKEN is not set in ${executionContext} process.env. Add SUPABASE_ACCESS_TOKEN in Settings -> Secrets and click Apply changes to inspect project ${EXPECTED_SUPABASE_PROJECT_REF} (${EXPECTED_SUPABASE_PROJECT_URL}) in read-only mode.`
    );
    return {
      exitCode: 2,
      connectionStatus: "NOT_CONFIGURED",
      executionContext,
      projectRef: EXPECTED_SUPABASE_PROJECT_REF,
      tokenDiagnostics,
      lines,
    };
  }

  // 1. Verify exact project identity BEFORE running any other request
  const projectRes = await supabaseReadOnlyGet<ProjectSummary>(
    accessToken,
    `/projects/${EXPECTED_SUPABASE_PROJECT_REF}`
  );

  if (!projectRes.ok || !projectRes.data) {
    lines.push(
      `IDENTITY_CHECK_FAILED (HTTP ${projectRes.status}): ${redactPreflightSecrets(
        projectRes.message || "Unable to read project metadata."
      )}`
    );
    if (projectRes.missingPermissions?.length) {
      lines.push(`Missing token permissions: ${projectRes.missingPermissions.join(", ")}`);
    }
    return {
      exitCode: 1,
      connectionStatus: "ERROR",
      executionContext,
      projectRef: EXPECTED_SUPABASE_PROJECT_REF,
      tokenDiagnostics,
      lines,
    };
  }

  const verifiedProject = verifyProjectIdentity(projectRes.data);
  lines.push("CONNECTION_STATUS: VERIFIED_READ_ONLY");
  lines.push(
    `Project Identity Confirmed -> ref=${verifiedProject.id}, name=${verifiedProject.name}, status=${verifiedProject.status}, region=${verifiedProject.region || "unknown"}, url=${EXPECTED_SUPABASE_PROJECT_URL}`
  );

  // 2. Read official migrations list (GET only)
  const migrationsRes = await supabaseReadOnlyGet<Array<{ version?: string; name?: string }>>(
    accessToken,
    `/projects/${EXPECTED_SUPABASE_PROJECT_REF}/database/migrations`
  );
  if (migrationsRes.ok && Array.isArray(migrationsRes.data)) {
    lines.push(`\n[Migrations History] count=${migrationsRes.data.length}`);
    for (const m of migrationsRes.data) {
      lines.push(`- ${m.version || "?"} | ${m.name || "?"}`);
    }
  } else {
    lines.push(
      `\n[Migrations History] UNAVAILABLE (HTTP ${migrationsRes.status}): ${redactPreflightSecrets(
        migrationsRes.message || "Permission not granted"
      )}`
    );
  }

  // 3. Read Storage buckets (GET only)
  const bucketsRes = await supabaseReadOnlyGet<
    Array<{ id: string; name: string; public: boolean; file_size_limit?: number | null }>
  >(accessToken, `/projects/${EXPECTED_SUPABASE_PROJECT_REF}/storage/buckets`);
  if (bucketsRes.ok && Array.isArray(bucketsRes.data)) {
    lines.push(`\n[Storage Buckets] count=${bucketsRes.data.length}`);
    for (const b of bucketsRes.data) {
      lines.push(
        `- ${b.id} (public=${Boolean(b.public)}, file_size_limit=${b.file_size_limit ?? "default"})`
      );
    }
  } else {
    lines.push(
      `\n[Storage Buckets] UNAVAILABLE (HTTP ${bucketsRes.status}): ${redactPreflightSecrets(
        bucketsRes.message || "Permission not granted"
      )}`
    );
  }

  // 4. Read Auth URL config (non-secret fields only)
  const authRes = await supabaseReadOnlyGet<Record<string, unknown>>(
    accessToken,
    `/projects/${EXPECTED_SUPABASE_PROJECT_REF}/config/auth`
  );
  if (authRes.ok && authRes.data) {
    lines.push("\n[Auth Config Summary]");
    lines.push(`- site_url: ${String(authRes.data.site_url || "(unset)")}`);
    lines.push(`- uri_allow_list: ${String(authRes.data.uri_allow_list || "(unset)")}`);
    lines.push(`- disable_signup: ${Boolean(authRes.data.disable_signup)}`);
  } else {
    lines.push(
      `\n[Auth Config Summary] UNAVAILABLE (HTTP ${authRes.status}): ${redactPreflightSecrets(
        authRes.message || "Permission not granted"
      )}`
    );
  }

  // 5. Strict catalog SELECT inspection (pg_catalog / information_schema only)
  try {
    const readOnlySql = loadUnifiedCatalogReadOnlyQuery();
    const queryRes = await fetch(
      `https://api.supabase.com/v1/projects/${EXPECTED_SUPABASE_PROJECT_REF}/database/query`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query: readOnlySql, read_only: true }),
        signal: AbortSignal.timeout(15_000),
      }
    );

    if (queryRes.ok) {
      const rows = (await queryRes.json()) as Array<{
        section: string;
        item: string;
        status: string;
        detail: string;
      }>;
      lines.push(`\n[Database Catalog Inspection] rows=${rows.length}`);
      for (const r of rows) {
        lines.push(`- [${r.status}] (${r.section}) ${r.item} -> ${r.detail}`);
      }
    } else {
      const errBody = await queryRes.text();
      lines.push(
        `\n[Database Catalog Inspection] UNAVAILABLE (HTTP ${queryRes.status}): ${redactPreflightSecrets(
          errBody.slice(0, 220)
        )}`
      );
    }
  } catch (err) {
    lines.push(
      `\n[Database Catalog Inspection] SKIPPED: ${redactPreflightSecrets(
        err instanceof Error ? err.message : String(err)
      )}`
    );
  }

  return {
    exitCode: 0,
    connectionStatus: "VERIFIED_READ_ONLY",
    executionContext,
    projectRef: EXPECTED_SUPABASE_PROJECT_REF,
    tokenDiagnostics,
    lines,
  };
}
