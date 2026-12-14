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

  // 4. Read Auth & SMTP config (strictly non-secret fields only)
  const authRes = await supabaseReadOnlyGet<Record<string, unknown>>(
    accessToken,
    `/projects/${EXPECTED_SUPABASE_PROJECT_REF}/config/auth`
  );
  if (authRes.ok && authRes.data) {
    const d = authRes.data;
    lines.push("\n[Auth Config Summary]");
    lines.push(`- site_url: ${String(d.site_url || "(unset)")}`);
    lines.push(`- uri_allow_list: ${String(d.uri_allow_list || "(unset)")}`);
    lines.push(`- disable_signup: ${Boolean(d.disable_signup)}`);
    lines.push(`- external_email_enabled: ${Boolean(d.external_email_enabled)}`);
    lines.push(`- mailer_autoconfirm: ${Boolean(d.mailer_autoconfirm)}`);
    lines.push(
      `- mailer_allow_unverified_email_sign_ins: ${Boolean(d.mailer_allow_unverified_email_sign_ins)}`
    );
    lines.push(
      `- mailer_secure_email_change_enabled: ${Boolean(d.mailer_secure_email_change_enabled)}`
    );
    lines.push(`- mailer_urlpaths_confirmation: ${String(d.mailer_urlpaths_confirmation || "(default)")}`);
    lines.push(`- mailer_subjects_confirmation: ${String(d.mailer_subjects_confirmation || "(default)")}`);
    lines.push(`- smtp_host: ${String(d.smtp_host || "(unset)")}`);
    lines.push(`- smtp_port: ${String(d.smtp_port || "(unset)")}`);
    lines.push(`- smtp_user: ${String(d.smtp_user || "(unset)")}`);
    lines.push(`- smtp_admin_email: ${String(d.smtp_admin_email || "(unset)")}`);
    lines.push(`- smtp_sender_name: ${String(d.smtp_sender_name || "(unset)")}`);
    lines.push(`- smtp_max_frequency: ${String(d.smtp_max_frequency ?? "(unset)")}`);
    lines.push(
      `- hook_send_email_enabled: ${Boolean(d.hook_send_email_enabled)} (uri_set=${Boolean(d.hook_send_email_uri)})`
    );
    lines.push(`- has_smtp_pass: ${Boolean(typeof d.smtp_pass === "string" && d.smtp_pass.trim().length > 0)}`);
    lines.push(`- rate_limit_email_sent: ${String(d.rate_limit_email_sent ?? "(unset)")}`);
    const interestingAuthKeys = Object.keys(d).filter((k) =>
      /smtp|mail|confirm|rate_limit|site_url|uri_allow|email/i.test(k)
    );
    lines.push(`- matching_auth_keys: ${interestingAuthKeys.join(", ")}`);
  } else {
    lines.push(
      `\n[Auth Config Summary] UNAVAILABLE (HTTP ${authRes.status}): ${redactPreflightSecrets(
        authRes.message || "Permission not granted"
      )}`
    );
  }

  // 4b. Inspect recent Supabase Auth logs (read-only Management API /analytics/endpoints/logs)
  const logsNow = new Date();
  const logsStart = new Date(logsNow.getTime() - 24 * 60 * 60 * 1000);
  const authLogSql = encodeURIComponent(
    "select timestamp, event_message from auth_logs order by timestamp desc limit 30"
  );
  const logsRes = await supabaseReadOnlyGet<{ result?: Array<Record<string, unknown>> }>(
    accessToken,
    `/projects/${EXPECTED_SUPABASE_PROJECT_REF}/analytics/endpoints/logs?iso_timestamp_start=${encodeURIComponent(
      logsStart.toISOString()
    )}&iso_timestamp_end=${encodeURIComponent(logsNow.toISOString())}&sql=${authLogSql}`
  );
  if (logsRes.ok && logsRes.data && Array.isArray(logsRes.data.result)) {
    lines.push(`\n[Supabase Auth Logs (last 24h)] count=${logsRes.data.result.length}`);
    for (const entry of logsRes.data.result.slice(0, 20)) {
      const ts = entry.timestamp ? String(entry.timestamp) : "?";
      const msg = redactPreflightSecrets(String(entry.event_message || ""))
        .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "[REDACTED_EMAIL]")
        .slice(0, 280);
      lines.push(`- [${ts}] ${msg}`);
    }
  } else {
    lines.push(
      `\n[Supabase Auth Logs] UNAVAILABLE (HTTP ${logsRes.status}): ${redactPreflightSecrets(
        logsRes.message || "Permission not granted"
      )}`
    );
  }

  // 4c. Non-PII Auth users confirmation stats (read-only aggregate SELECT)
  try {
    const authStatsRes = await fetch(
      `https://api.supabase.com/v1/projects/${EXPECTED_SUPABASE_PROJECT_REF}/database/query`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query:
            "SELECT COUNT(*)::int AS total_users, COUNT(*) FILTER (WHERE email_confirmed_at IS NOT NULL)::int AS confirmed_users, COUNT(*) FILTER (WHERE email_confirmed_at IS NULL)::int AS unconfirmed_users, COUNT(*) FILTER (WHERE confirmation_sent_at IS NOT NULL)::int AS confirmation_sent_users, MAX(created_at)::text AS latest_user_at, MAX(confirmation_sent_at)::text AS latest_confirmation_sent_at FROM auth.users;",
          read_only: true,
        }),
        signal: AbortSignal.timeout(10_000),
      }
    );
    if (authStatsRes.ok) {
      const statsRows = (await authStatsRes.json()) as Array<Record<string, unknown>>;
      lines.push(`\n[Auth Users Summary] ${JSON.stringify(statsRows[0] || {})}`);
    }
  } catch {
    // Non-fatal
  }

  // 4c. Check process.env non-secret keys related to SMTP/Resend/Site
  const envMailKeys = Object.keys(process.env)
    .filter((k) => /resend|smtp|mail|site_url|app_url|vercel|supabase/i.test(k))
    .map((k) => `${k}=${Boolean((process.env[k] || "").trim())}`);
  lines.push(`\n[Process Env Readiness] ${envMailKeys.join(", ")}`);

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
