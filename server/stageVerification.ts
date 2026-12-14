import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import {
  isSecretLikeSupabaseKey,
  redactPreflightSecrets,
  supabaseReadOnlyGet,
} from "./supabaseConfig.ts";
import {
  createRepository,
  createRepositoryFileDownloadUrl,
  createRepositoryVersion,
  deleteRepository,
  deleteRepositoryFile,
  getLatestRepositoryVersion,
  getPublicRepositories,
  getRepositoryBySlug,
  getRepositoryFiles,
  getRepositoryVersions,
  getUserRepositories,
  switchRepositoryVersion,
  updateRepository,
  uploadRepositoryFile,
} from "../services/repositoryService.ts";
import {
  bookmarkHubResource,
  bookmarkRepository,
  createComment,
  deleteComment,
  getCommentReplies,
  getRepositoryBookmarkStatus,
  getRepositoryComments,
  getRepositoryLikeCount,
  getRepositoryLikeStatus,
  getUserBookmarks,
  getUserComments,
  getUserLikedRepositories,
  isRepositoryBookmarkedByUser,
  isRepositoryLikedByUser,
  likeRepository,
  unbookmarkHubResource,
  unbookmarkRepository,
  unlikeRepository,
  updateBookmarkNotes,
  updateComment,
} from "../services/interactionService.ts";

export const INTERNAL_PREFLIGHT_TOKEN = crypto.randomBytes(32).toString("hex");

const PREFLIGHT_REPORT_PATH = "/tmp/huggingmind-preflight-status.json";
const STAGE1_STATUS_PATH = "/tmp/huggingmind-stage1-status.json";
const STAGE2_STATUS_PATH = "/tmp/huggingmind-stage2-status.json";
const STAGE3_STATUS_PATH = "/tmp/huggingmind-stage3-status.json";

interface PreflightScopeCheck {
  scope: string;
  endpoint: string;
  status: "available" | "missing" | "unverified_no_project" | "experimental_unavailable";
  httpStatus?: number;
  detail: string;
}

interface PreflightReport {
  checkedAt: string;
  tokenReadable: boolean;
  appUrl: string | null;
  organizationCount: number;
  organizations: Array<{ slug: string; name: string }>;
  targetProjectName: string;
  existingProject: { id: string; name: string; status: string; region: string } | null;
  checks: PreflightScopeCheck[];
  availablePermissions: string[];
  missingPermissions: string[];
  unverifiedUntilProjectExists: string[];
}

export async function runSupabasePreflightReadOnly(): Promise<PreflightReport> {
  // Read strictly at invocation time, never at module load
  const accessToken = (process.env.SUPABASE_ACCESS_TOKEN || "").trim();
  const appUrl = (process.env.APP_BASE_URL || process.env.APP_URL || "").trim().replace(/\/+$/, "") || null;
  const targetProjectName = (process.env.SUPABASE_PROJECT_NAME || "HuggingMind").trim();

  const checks: PreflightScopeCheck[] = [];
  const availablePermissions = new Set<string>();
  const missingPermissions = new Set<string>();
  const unverifiedUntilProjectExists = new Set<string>();

  if (!accessToken) {
    const emptyReport: PreflightReport = {
      checkedAt: new Date().toISOString(),
      tokenReadable: false,
      appUrl,
      organizationCount: 0,
      organizations: [],
      targetProjectName,
      existingProject: null,
      checks: [
        {
          scope: "SUPABASE_ACCESS_TOKEN",
          endpoint: "process.env",
          status: "missing",
          detail: "SUPABASE_ACCESS_TOKEN is not present in server process.env at execution time.",
        },
      ],
      availablePermissions: [],
      missingPermissions: ["SUPABASE_ACCESS_TOKEN"],
      unverifiedUntilProjectExists: [],
    };
    fs.writeFileSync(PREFLIGHT_REPORT_PATH, `${JSON.stringify(emptyReport, null, 2)}\n`, {
      mode: 0o600,
    });
    return emptyReport;
  }

  let organizations: Array<{ slug: string; name: string }> = [];
  let existingProject: { id: string; name: string; status: string; region: string } | null = null;

  // 1. Organizations: Read
  const orgsRes = await supabaseReadOnlyGet<Array<{ id: string; slug?: string; name: string }>>(
    accessToken,
    "/organizations"
  );
  if (orgsRes.ok && orgsRes.data) {
    availablePermissions.add("Organizations: Read");
    organizations = orgsRes.data.map((o) => ({
      slug: (o.slug || o.id).trim(),
      name: o.name,
    }));
    checks.push({
      scope: "Organizations: Read",
      endpoint: "GET /v1/organizations",
      status: "available",
      httpStatus: orgsRes.status,
      detail: `Accessible organizations count: ${organizations.length}`,
    });
  } else {
    missingPermissions.add("Organizations: Read");
    (orgsRes.missingPermissions || []).forEach((p) => missingPermissions.add(p));
    checks.push({
      scope: "Organizations: Read",
      endpoint: "GET /v1/organizations",
      status: "missing",
      httpStatus: orgsRes.status,
      detail: orgsRes.message || "Failed to read organizations.",
    });
  }

  // 2. Organization Projects: Read
  const projectsRes = await supabaseReadOnlyGet<
    Array<{ id: string; name: string; status: string; region: string }>
  >(accessToken, "/projects");
  if (projectsRes.ok && projectsRes.data) {
    availablePermissions.add("Organization Projects: Read");
    const matched = projectsRes.data.find(
      (p) => p.name.trim().toLowerCase() === targetProjectName.toLowerCase()
    );
    if (matched) {
      existingProject = {
        id: matched.id,
        name: matched.name,
        status: matched.status,
        region: matched.region,
      };
    }
    checks.push({
      scope: "Organization Projects: Read",
      endpoint: "GET /v1/projects",
      status: "available",
      httpStatus: projectsRes.status,
      detail: matched
        ? `Found existing project '${matched.name}' (${matched.id}, status: ${matched.status})`
        : `No existing '${targetProjectName}' project found across ${projectsRes.data.length} project(s).`,
    });
  } else {
    missingPermissions.add("Organization Projects: Read");
    (projectsRes.missingPermissions || []).forEach((p) => missingPermissions.add(p));
    checks.push({
      scope: "Organization Projects: Read",
      endpoint: "GET /v1/projects",
      status: "missing",
      httpStatus: projectsRes.status,
      detail: projectsRes.message || "Failed to list projects.",
    });
  }

  // 3. Experimental Available Regions (Read-only check)
  if (organizations.length > 0) {
    const regionsRes = await supabaseReadOnlyGet<{
      all?: { specific?: Array<{ code: string }> };
    }>(
      accessToken,
      `/projects/available-regions?organization_slug=${encodeURIComponent(organizations[0].slug)}`
    );
    if (regionsRes.ok && regionsRes.data) {
      const codes = (regionsRes.data.all?.specific || []).map((r) => r.code);
      checks.push({
        scope: "Available Regions (Experimental)",
        endpoint: "GET /v1/projects/available-regions",
        status: "available",
        httpStatus: regionsRes.status,
        detail: `eu-west-2 supported: ${codes.includes("eu-west-2")} (total regions: ${codes.length})`,
      });
    } else {
      checks.push({
        scope: "Available Regions (Experimental)",
        endpoint: "GET /v1/projects/available-regions",
        status: "experimental_unavailable",
        httpStatus: regionsRes.status,
        detail: `Experimental endpoint returned ${regionsRes.status}; fallback region list will be used.`,
      });
    }
  }

  // 4. Project-scoped read checks if target project exists, otherwise report clearly without creating anything
  if (existingProject && existingProject.status === "ACTIVE_HEALTHY") {
    const ref = existingProject.id;

    const keysRes = await supabaseReadOnlyGet<Array<{ type?: string; name?: string; api_key?: string }>>(
      accessToken,
      `/projects/${ref}/api-keys?reveal=true`
    );
    if (keysRes.ok && keysRes.data) {
      availablePermissions.add("API Keys: Read");
      const hasUnmaskedPublishable = keysRes.data.some(
        (k) =>
          (k.type === "publishable" || k.name === "publishable" || k.name === "anon") &&
          Boolean(k.api_key && !k.api_key.includes("***") && !k.api_key.includes("..."))
      );
      const hasUnmaskedSecret = keysRes.data.some(
        (k) =>
          (k.type === "secret" || k.name === "secret" || k.name === "service_role") &&
          Boolean(k.api_key && !k.api_key.includes("***") && !k.api_key.includes("..."))
      );
      if (hasUnmaskedSecret) {
        availablePermissions.add("API Key Secrets: Read");
      } else {
        missingPermissions.add("API Key Secrets: Read");
      }
      checks.push({
        scope: "API Keys: Read & API Key Secrets: Read",
        endpoint: `GET /v1/projects/${ref}/api-keys?reveal=true`,
        status: hasUnmaskedPublishable && hasUnmaskedSecret ? "available" : "missing",
        httpStatus: keysRes.status,
        detail: `Publishable unmasked: ${hasUnmaskedPublishable}, Secret unmasked: ${hasUnmaskedSecret}`,
      });
    } else {
      missingPermissions.add("API Keys: Read");
      missingPermissions.add("API Key Secrets: Read");
      (keysRes.missingPermissions || []).forEach((p) => missingPermissions.add(p));
      checks.push({
        scope: "API Keys: Read & API Key Secrets: Read",
        endpoint: `GET /v1/projects/${ref}/api-keys?reveal=true`,
        status: "missing",
        httpStatus: keysRes.status,
        detail: keysRes.message || "Failed to read API keys.",
      });
    }

    const projectScopedReads = [
      { scope: "Auth Config: Read", endpoint: `/projects/${ref}/config/auth` },
      { scope: "Database Migrations: Read", endpoint: `/projects/${ref}/database/migrations` },
      { scope: "Storage: Read", endpoint: `/projects/${ref}/storage/buckets` },
    ];

    for (const item of projectScopedReads) {
      const r = await supabaseReadOnlyGet<unknown>(accessToken, item.endpoint);
      if (r.ok) {
        availablePermissions.add(item.scope);
        checks.push({
          scope: item.scope,
          endpoint: `GET /v1${item.endpoint}`,
          status: "available",
          httpStatus: r.status,
          detail: "Read access verified.",
        });
      } else {
        missingPermissions.add(item.scope);
        (r.missingPermissions || []).forEach((p) => missingPermissions.add(p));
        checks.push({
          scope: item.scope,
          endpoint: `GET /v1${item.endpoint}`,
          status: "missing",
          httpStatus: r.status,
          detail: r.message || "Permission denied.",
        });
      }
    }
  } else {
    const pendingScopes = [
      "Organization Projects: Read-write (verified on POST /v1/projects)",
      "Project Settings: Read-write (requires project ref)",
      "Auth Config: Read-write (requires project ref)",
      "API Keys: Read (requires project ref)",
      "API Key Secrets: Read (requires project ref)",
      "Database Migrations: Read-write (requires project ref)",
      "Storage: Read (requires project ref)",
    ];
    for (const scope of pendingScopes) {
      unverifiedUntilProjectExists.add(scope);
      checks.push({
        scope,
        endpoint: "deferred (read-only mode: no project created)",
        status: "unverified_no_project",
        detail: "Cannot be verified strictly read-only until target project exists.",
      });
    }
  }

  const envPresence: Record<string, boolean> = {
    VITE_SUPABASE_URL: Boolean((process.env.VITE_SUPABASE_URL || "").trim()),
    VITE_SUPABASE_PUBLISHABLE_KEY: Boolean((process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "").trim()),
    SUPABASE_URL: Boolean((process.env.SUPABASE_URL || "").trim()),
    SUPABASE_PUBLISHABLE_KEY: Boolean((process.env.SUPABASE_PUBLISHABLE_KEY || "").trim()),
    SUPABASE_SECRET_KEY: Boolean((process.env.SUPABASE_SECRET_KEY || "").trim()),
    SUPABASE_ACCESS_TOKEN: Boolean((process.env.SUPABASE_ACCESS_TOKEN || "").trim()),
    APP_URL: Boolean((process.env.APP_URL || "").trim()),
    APP_BASE_URL: Boolean((process.env.APP_BASE_URL || "").trim()),
    GOOGLE_CLIENT_ID: Boolean((process.env.GOOGLE_CLIENT_ID || "").trim()),
    GOOGLE_CLIENT_SECRET: Boolean((process.env.GOOGLE_CLIENT_SECRET || "").trim()),
    RESEND_API_KEY: Boolean((process.env.RESEND_API_KEY || "").trim()),
    SMTP_HOST: Boolean((process.env.SMTP_HOST || "").trim()),
    SMTP_PORT: Boolean((process.env.SMTP_PORT || "").trim()),
    SMTP_USER: Boolean((process.env.SMTP_USER || "").trim()),
    SMTP_PASS: Boolean((process.env.SMTP_PASS || "").trim()),
    SMTP_SENDER_EMAIL: Boolean((process.env.SMTP_SENDER_EMAIL || "").trim()),
    SMTP_SENDER_NAME: Boolean((process.env.SMTP_SENDER_NAME || "").trim()),
  };
  const matchingEnvKeyNames = Object.keys(process.env)
    .filter((k) => /supabase|app_url|shared|oauth|google|smtp|resend|mail/i.test(k))
    .sort();

  let authConfigSummary: Record<string, unknown> | null = null;
  let storageConfigSummary: Record<string, unknown> | null = null;
  let repoFoundationPrecheck: Record<string, unknown> | null = null;

  if (existingProject && existingProject.status === "ACTIVE_HEALTHY") {
    const authRes = await supabaseReadOnlyGet<Record<string, unknown>>(
      accessToken,
      `/projects/${existingProject.id}/config/auth`
    );
    if (authRes.ok && authRes.data) {
      const a = authRes.data;
      authConfigSummary = {
        site_url: typeof a.site_url === "string" ? a.site_url : null,
        uri_allow_list: typeof a.uri_allow_list === "string" ? a.uri_allow_list : null,
        disable_signup: Boolean(a.disable_signup),
        mailer_autoconfirm: Boolean(a.mailer_autoconfirm),
        external_email_enabled: a.external_email_enabled ?? null,
        external_google_enabled: Boolean(a.external_google_enabled),
        has_google_client_id: Boolean(a.external_google_client_id),
        has_google_secret: Boolean(a.external_google_secret),
      };
    }

    const storageCfgRes = await supabaseReadOnlyGet<Record<string, unknown>>(
      accessToken,
      `/projects/${existingProject.id}/config/storage`
    );
    if (storageCfgRes.ok && storageCfgRes.data) {
      storageConfigSummary = storageCfgRes.data;
    } else {
      storageConfigSummary = {
        ok: false,
        status: storageCfgRes.status,
        message: storageCfgRes.message || "Unable to read storage config",
      };
    }

    try {
      const precheckSql = `
        SELECT json_build_object(
          'repositoriesCount', (SELECT COUNT(*)::int FROM public.repositories),
          'repositoryVersionsCount', (SELECT COUNT(*)::int FROM public.repository_versions),
          'repositoryVersionsLatestTrueCount', (SELECT COUNT(*)::int FROM public.repository_versions WHERE is_latest = true),
          'repositoryFilesCount', (SELECT COUNT(*)::int FROM public.repository_files),
          'duplicateLatestRepositories', COALESCE((
            SELECT json_agg(json_build_object('repository_id', d.repository_id, 'latest_count', d.cnt))
            FROM (
              SELECT repository_id, COUNT(*)::int AS cnt
              FROM public.repository_versions
              WHERE is_latest = true
              GROUP BY repository_id
              HAVING COUNT(*) > 1
            ) d
          ), '[]'::json),
          'repositoryVersionsIndexes', COALESCE((
            SELECT json_agg(json_build_object('indexname', i.indexname, 'indexdef', i.indexdef) ORDER BY i.indexname)
            FROM pg_indexes i
            WHERE i.schemaname = 'public' AND i.tablename = 'repository_versions'
          ), '[]'::json),
          'storageBuckets', COALESCE((
            SELECT json_agg(json_build_object('id', b.id, 'public', b.public, 'file_size_limit', b.file_size_limit, 'allowed_mime_types', b.allowed_mime_types) ORDER BY b.id)
            FROM storage.buckets b
          ), '[]'::json)
        ) AS precheck;
      `;
      const qRes = await fetch(
        `https://api.supabase.com/v1/projects/${existingProject.id}/database/query`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ query: precheckSql }),
        }
      );
      if (qRes.ok) {
        const rows = (await qRes.json()) as Array<{ precheck?: Record<string, unknown> }>;
        repoFoundationPrecheck = rows[0]?.precheck || null;
      } else {
        repoFoundationPrecheck = {
          ok: false,
          status: qRes.status,
          error: redactPreflightSecrets((await qRes.text()).slice(0, 220)),
        };
      }
    } catch (err) {
      repoFoundationPrecheck = {
        ok: false,
        error: redactPreflightSecrets(err instanceof Error ? err.message : String(err)),
      };
    }
  }

  const report: PreflightReport & {
    envPresence: Record<string, boolean>;
    matchingEnvKeyNames: string[];
    authConfigSummary: Record<string, unknown> | null;
    storageConfigSummary: Record<string, unknown> | null;
    repoFoundationPrecheck: Record<string, unknown> | null;
  } = {
    checkedAt: new Date().toISOString(),
    tokenReadable: true,
    appUrl,
    organizationCount: organizations.length,
    organizations,
    targetProjectName,
    existingProject,
    checks,
    availablePermissions: Array.from(availablePermissions),
    missingPermissions: Array.from(missingPermissions),
    unverifiedUntilProjectExists: Array.from(unverifiedUntilProjectExists),
    envPresence,
    matchingEnvKeyNames,
    authConfigSummary,
    storageConfigSummary,
    repoFoundationPrecheck,
  };

  const serialized = JSON.stringify(report, null, 2);
  if (/sbp_|sb_secret_|sb_publishable_|eyJ[a-zA-Z0-9_-]+\./.test(serialized)) {
    throw new Error("Refusing to emit preflight report containing secret-like pattern.");
  }
  fs.writeFileSync(PREFLIGHT_REPORT_PATH, `${serialized}\n`, { mode: 0o600 });
  return report;
}

function generateStrongStage1DbPass(): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!_-";
  const all = upper + lower + digits + symbols;
  const bytes = crypto.randomBytes(32);
  const chars: string[] = [
    upper[bytes[0] % upper.length],
    lower[bytes[1] % lower.length],
    digits[bytes[2] % digits.length],
    symbols[bytes[3] % symbols.length],
  ];
  for (let i = 4; i < 32; i += 1) {
    chars.push(all[bytes[i] % all.length]);
  }
  return chars.join("");
}

export async function runSupabaseStage1CreateProject(): Promise<void> {
  if (fs.existsSync(STAGE1_STATUS_PATH)) {
    return;
  }

  const accessToken = (process.env.SUPABASE_ACCESS_TOKEN || "").trim();
  const targetName = "HuggingMind";
  const targetOrgSlug = "jwrsysocussyghttvspg";
  const targetRegion = "eu-west-2";

  const missingPermissions = new Set<string>();
  const writeStatus = (payload: Record<string, unknown>) => {
    const serialized = JSON.stringify(payload, null, 2);
    if (/sbp_|sb_secret_|sb_publishable_|eyJ[a-zA-Z0-9_-]+\.|postgresql:\/\//.test(serialized)) {
      throw new Error("Refusing to write Stage 1 status containing secret-like pattern.");
    }
    fs.writeFileSync(STAGE1_STATUS_PATH, `${serialized}\n`, { mode: 0o600 });
  };

  if (!accessToken) {
    writeStatus({
      ok: false,
      createdNewProject: false,
      projectName: targetName,
      projectRef: null,
      organizationSlug: targetOrgSlug,
      region: targetRegion,
      status: null,
      isActive: false,
      keysGenerated: { publishableKeyAvailable: false, secretKeyAvailable: false },
      missingPermissions: ["SUPABASE_ACCESS_TOKEN"],
      error: "SUPABASE_ACCESS_TOKEN is not available in server process.env.",
    });
    return;
  }

  // 1. Re-check existing projects first so we never create duplicates or touch existing projects
  const projectsCheck = await supabaseReadOnlyGet<
    Array<{ id: string; name: string; status: string; region: string; organization_slug?: string }>
  >(accessToken, "/projects");

  if (!projectsCheck.ok || !projectsCheck.data) {
    (projectsCheck.missingPermissions || ["Organization Projects: Read"]).forEach((p) =>
      missingPermissions.add(p)
    );
    writeStatus({
      ok: false,
      createdNewProject: false,
      projectName: targetName,
      projectRef: null,
      organizationSlug: targetOrgSlug,
      region: targetRegion,
      status: null,
      isActive: false,
      keysGenerated: { publishableKeyAvailable: false, secretKeyAvailable: false },
      missingPermissions: Array.from(missingPermissions),
      error: projectsCheck.message || "Failed to list existing projects.",
    });
    return;
  }

  let project = projectsCheck.data.find(
    (p) => p.name.trim().toLowerCase() === targetName.toLowerCase()
  );
  let createdNewProject = false;

  if (!project) {
    const dbPass = generateStrongStage1DbPass();
    const createRes = await fetch("https://api.supabase.com/v1/projects", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: targetName,
        organization_slug: targetOrgSlug,
        region: targetRegion,
        db_pass: dbPass,
      }),
    });

    if (!createRes.ok) {
      const rawErr = await createRes.text();
      let errMsg = redactPreflightSecrets(rawErr.slice(0, 260));
      try {
        const parsed = JSON.parse(rawErr) as { message?: string; missing_permissions?: string[] };
        if (parsed.message) errMsg = redactPreflightSecrets(parsed.message);
        if (Array.isArray(parsed.missing_permissions)) {
          parsed.missing_permissions.forEach((p) => missingPermissions.add(String(p)));
        }
      } catch {
        // ignore parse errors
      }
      if (createRes.status === 403 && missingPermissions.size === 0) {
        missingPermissions.add("Organization Projects: Read-write");
      }
      writeStatus({
        ok: false,
        createdNewProject: false,
        projectName: targetName,
        projectRef: null,
        organizationSlug: targetOrgSlug,
        region: targetRegion,
        status: null,
        isActive: false,
        keysGenerated: { publishableKeyAvailable: false, secretKeyAvailable: false },
        missingPermissions: Array.from(missingPermissions),
        error: `POST /v1/projects failed (${createRes.status}): ${errMsg}`,
      });
      return;
    }

    project = (await createRes.json()) as {
      id: string;
      name: string;
      status: string;
      region: string;
    };
    createdNewProject = true;
  }

  // 2. Poll GET /v1/projects/{ref} until ACTIVE_HEALTHY (no mutations, no migrations, no auth config)
  for (let attempt = 0; attempt < 45; attempt += 1) {
    if (project.status === "ACTIVE_HEALTHY") {
      break;
    }
    if (project.status === "INIT_FAILED" || project.status === "REMOVED") {
      break;
    }
    await new Promise((r) => setTimeout(r, 4000));
    const poll = await supabaseReadOnlyGet<{
      id: string;
      name: string;
      status: string;
      region: string;
    }>(accessToken, `/projects/${project.id}`);
    if (poll.ok && poll.data) {
      project = poll.data;
    } else if (poll.status === 403) {
      (poll.missingPermissions || ["Project Settings: Read"]).forEach((p) =>
        missingPermissions.add(p)
      );
      break;
    }
  }

  const isActive = project.status === "ACTIVE_HEALTHY";

  // 3. Check whether operational API keys are generated without storing or logging values
  let publishableKeyAvailable = false;
  let secretKeyAvailable = false;

  if (isActive) {
    const keysRes = await supabaseReadOnlyGet<
      Array<{ type?: string; name?: string; api_key?: string }>
    >(accessToken, `/projects/${project.id}/api-keys?reveal=true`);

    if (keysRes.ok && keysRes.data) {
      publishableKeyAvailable = keysRes.data.some(
        (k) =>
          (k.type === "publishable" || k.name === "publishable" || k.name === "anon") &&
          Boolean(k.api_key && !k.api_key.includes("***") && !k.api_key.includes("..."))
      );
      secretKeyAvailable = keysRes.data.some(
        (k) =>
          (k.type === "secret" || k.name === "secret" || k.name === "service_role") &&
          Boolean(k.api_key && !k.api_key.includes("***") && !k.api_key.includes("..."))
      );
      if (!publishableKeyAvailable) missingPermissions.add("API Keys: Read");
      if (!secretKeyAvailable) missingPermissions.add("API Key Secrets: Read");
    } else {
      (keysRes.missingPermissions || ["API Keys: Read", "API Key Secrets: Read"]).forEach((p) =>
        missingPermissions.add(p)
      );
    }
  }

  writeStatus({
    ok: isActive,
    createdNewProject,
    projectName: project.name,
    projectRef: project.id,
    organizationSlug: targetOrgSlug,
    region: project.region || targetRegion,
    status: project.status,
    isActive,
    keysGenerated: {
      publishableKeyAvailable,
      secretKeyAvailable,
    },
    missingPermissions: Array.from(missingPermissions),
    error: isActive ? null : `Project current status is ${project.status}`,
  });
}

export async function runSupabaseStage2ApplyMigrations(): Promise<void> {
  const migrationsDirPre = path.join(process.cwd(), "supabase", "migrations");
  const currentMigrationCount = fs.existsSync(migrationsDirPre)
    ? fs.readdirSync(migrationsDirPre).filter((f) => f.endsWith(".sql")).length
    : 0;

  if (fs.existsSync(STAGE2_STATUS_PATH)) {
    try {
      const existing = JSON.parse(fs.readFileSync(STAGE2_STATUS_PATH, "utf8")) as {
        ok?: boolean;
        recordedMigrationsAfter?: Array<{ name?: string }>;
        verification?: {
          storageCoversPolicies?: unknown[];
          storageRepoFilesPolicies?: unknown[];
          hasRepoVersionsSingleLatestIndex?: boolean;
          hasRepoAtomicRpcs?: boolean;
        };
      };
      if (
        existing.ok === true &&
        Array.isArray(existing.recordedMigrationsAfter) &&
        existing.recordedMigrationsAfter.length >= currentMigrationCount &&
        Array.isArray(existing.verification?.storageCoversPolicies) &&
        Array.isArray(existing.verification?.storageRepoFilesPolicies) &&
        existing.verification?.hasRepoVersionsSingleLatestIndex === true &&
        existing.verification?.hasRepoAtomicRpcs === true
      ) {
        return;
      }
    } catch {
      // Proceed if previous report was incomplete/failed
    }
  }

  const projectRef = "kkjsacxhdliizgxqovks";
  const accessToken = (process.env.SUPABASE_ACCESS_TOKEN || "").trim();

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
  ];

  const writeStage2 = (payload: Record<string, unknown>) => {
    const serialized = JSON.stringify(payload, null, 2);
    if (/sbp_|sb_secret_|sb_publishable_|eyJ[a-zA-Z0-9_-]+\.|postgresql:\/\//.test(serialized)) {
      throw new Error("Refusing to emit Stage 2 status containing secret-like pattern.");
    }
    fs.writeFileSync(STAGE2_STATUS_PATH, `${serialized}\n`, { mode: 0o600 });
  };

  if (!accessToken) {
    writeStage2({
      ok: false,
      projectRef,
      migrations: [],
      error: "SUPABASE_ACCESS_TOKEN is missing from server process.env.",
    });
    return;
  }

  const migrationsDir = path.join(process.cwd(), "supabase", "migrations");
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  // 1. Inspect existing migration history first
  const historyRes = await supabaseReadOnlyGet<Array<{ version?: string; name?: string }>>(
    accessToken,
    `/projects/${projectRef}/database/migrations`
  );
  if (!historyRes.ok || !historyRes.data) {
    writeStage2({
      ok: false,
      projectRef,
      migrations: [],
      error: `Failed to inspect existing migrations (${historyRes.status}): ${historyRes.message || "Unknown error"}`,
    });
    return;
  }

  const appliedVersions = new Set(historyRes.data.map((m) => String(m.version || "")));
  const appliedNames = new Set(historyRes.data.map((m) => String(m.name || "")));

  // Verify 0001 and 0002 are already recorded and never re-applied
  const has0001 = appliedNames.has("initial_schema");
  const has0002 = appliedNames.has("rls_and_auth_triggers");
  if (!has0001 || !has0002) {
    writeStage2({
      ok: false,
      projectRef,
      historyBefore: historyRes.data,
      migrations: [],
      error: `Expected 0001 (initial_schema=${has0001}) and 0002 (rls_and_auth_triggers=${has0002}) to be present before applying 0003. Stopping safely without modifying existing database.`,
    });
    return;
  }

  const migrationResults: Array<{
    filename: string;
    name: string;
    status: "applied" | "skipped_already_applied" | "failed";
    httpStatus?: number;
    error?: string;
  }> = [];

  // 2. Apply migrations sequentially (>= 1500ms gap between consecutive POST calls), never re-applying 0001 or 0002
  let postCount = 0;
  for (const filename of files) {
    const base = filename.replace(/\.sql$/i, "");
    const underscoreIdx = base.indexOf("_");
    const version = underscoreIdx === -1 ? base : base.slice(0, underscoreIdx);
    const name = underscoreIdx === -1 ? base : base.slice(underscoreIdx + 1);

    if (
      name === "initial_schema" ||
      name === "rls_and_auth_triggers" ||
      name === "storage_avatars" ||
      appliedVersions.has(version) ||
      appliedNames.has(name) ||
      appliedNames.has(filename)
    ) {
      migrationResults.push({ filename, name, status: "skipped_already_applied" });
      continue;
    }

    if (postCount > 0) {
      await new Promise((r) => setTimeout(r, 1500));
    }

    const sql = fs.readFileSync(path.join(migrationsDir, filename), "utf8");
    const applyRes = await fetch(
      `https://api.supabase.com/v1/projects/${projectRef}/database/migrations`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name, query: sql }),
      }
    );
    postCount += 1;

    if (!applyRes.ok) {
      const rawErr = await applyRes.text();
      let cleanErr = redactPreflightSecrets(rawErr.slice(0, 320));
      try {
        const parsed = JSON.parse(rawErr) as { message?: string; error?: string };
        cleanErr = redactPreflightSecrets(parsed.message || parsed.error || cleanErr);
      } catch {
        // Keep snippet
      }
      migrationResults.push({
        filename,
        name,
        status: "failed",
        httpStatus: applyRes.status,
        error: cleanErr,
      });
      writeStage2({
        ok: false,
        projectRef,
        historyBefore: historyRes.data,
        migrations: migrationResults,
        error: `Stopped immediately on migration failure: ${filename}`,
      });
      return;
    }

    migrationResults.push({ filename, name, status: "applied", httpStatus: applyRes.status });
    await new Promise((r) => setTimeout(r, 1500));
  }

  // 3. Read-only post-migration verification (no test users or dummy records)
  const postHistory = await supabaseReadOnlyGet<Array<{ version?: string; name?: string }>>(
    accessToken,
    `/projects/${projectRef}/database/migrations`
  );

  const bucketsRes = await supabaseReadOnlyGet<
    Array<{
      id: string;
      name: string;
      public: boolean;
      file_size_limit?: number;
      allowed_mime_types?: string[];
    }>
  >(accessToken, `/projects/${projectRef}/storage/buckets`);

  const avatarsBucket =
    bucketsRes.ok && bucketsRes.data
      ? bucketsRes.data.find((b) => b.id === "avatars") || null
      : null;
  const coversBucket =
    bucketsRes.ok && bucketsRes.data
      ? bucketsRes.data.find((b) => b.id === "covers") || null
      : null;
  const repoFilesBucket =
    bucketsRes.ok && bucketsRes.data
      ? bucketsRes.data.find((b) => b.id === "repo-files") || null
      : null;

  let catalogVerification: {
    source: "pg-catalog-readonly" | "postgrest-readonly";
    tablesWithRls: Array<{ tablename: string; rlsEnabled: boolean; policyCount?: number }>;
    publicPolicyCount: number | null;
    storageAvatarsPolicies: Array<{
      policyname: string;
      cmd: string;
      roles: string[];
      qual: string | null;
      withCheck: string | null;
    }>;
    storageCoversPolicies: Array<{
      policyname: string;
      cmd: string;
      roles: string[];
      qual: string | null;
      withCheck: string | null;
    }>;
    storageRepoFilesPolicies: Array<{
      policyname: string;
      cmd: string;
      roles: string[];
      qual: string | null;
      withCheck: string | null;
    }>;
    repoVersionsIndexes: Array<{ indexname: string; indexdef: string }>;
    repoAtomicRpcs: Array<{ proname: string; prosecdef: boolean }>;
    triggersFound: Array<{ schema: string; table: string; trigger: string }>;
    anonPrivateTablesBlocked: boolean;
  } = {
    source: "postgrest-readonly",
    tablesWithRls: [],
    publicPolicyCount: null,
    storageAvatarsPolicies: [],
    storageCoversPolicies: [],
    storageRepoFilesPolicies: [],
    repoVersionsIndexes: [],
    repoAtomicRpcs: [],
    triggersFound: [],
    anonPrivateTablesBlocked: false,
  };

  try {
    const tableListSql = EXPECTED_TABLES.map((t) => `'${t}'`).join(", ");
    const catalogSql = `
      SELECT json_build_object(
        'tables', (
          SELECT COALESCE(
            json_agg(
              json_build_object(
                'tablename', t.tablename,
                'rlsEnabled', t.rowsecurity,
                'policyCount', (
                  SELECT COUNT(*)::int
                  FROM pg_policies p
                  WHERE p.schemaname = 'public' AND p.tablename = t.tablename
                )
              )
              ORDER BY t.tablename
            ),
            '[]'::json
          )
          FROM pg_tables t
          WHERE t.schemaname = 'public' AND t.tablename IN (${tableListSql})
        ),
        'publicPolicyCount', (
          SELECT COUNT(*)::int FROM pg_policies WHERE schemaname = 'public'
        ),
        'storageAvatarsPolicies', (
          SELECT COALESCE(
            json_agg(
              json_build_object(
                'policyname', p.policyname,
                'cmd', p.cmd,
                'roles', p.roles,
                'qual', p.qual,
                'withCheck', p.with_check
              )
              ORDER BY p.policyname
            ),
            '[]'::json
          )
          FROM pg_policies p
          WHERE p.schemaname = 'storage'
            AND p.tablename = 'objects'
            AND p.policyname LIKE 'avatars_%'
        ),
        'storageCoversPolicies', (
          SELECT COALESCE(
            json_agg(
              json_build_object(
                'policyname', p.policyname,
                'cmd', p.cmd,
                'roles', p.roles,
                'qual', p.qual,
                'withCheck', p.with_check
              )
              ORDER BY p.policyname
            ),
            '[]'::json
          )
          FROM pg_policies p
          WHERE p.schemaname = 'storage'
            AND p.tablename = 'objects'
            AND p.policyname LIKE 'covers_%'
        ),
        'storageRepoFilesPolicies', (
          SELECT COALESCE(
            json_agg(
              json_build_object(
                'policyname', p.policyname,
                'cmd', p.cmd,
                'roles', p.roles,
                'qual', p.qual,
                'withCheck', p.with_check
              )
              ORDER BY p.policyname
            ),
            '[]'::json
          )
          FROM pg_policies p
          WHERE p.schemaname = 'storage'
            AND p.tablename = 'objects'
            AND p.policyname LIKE 'repo_files_%'
        ),
        'repoVersionsIndexes', (
          SELECT COALESCE(
            json_agg(
              json_build_object(
                'indexname', i.indexname,
                'indexdef', i.indexdef
              )
              ORDER BY i.indexname
            ),
            '[]'::json
          )
          FROM pg_indexes i
          WHERE i.schemaname = 'public'
            AND i.tablename = 'repository_versions'
        ),
        'repoAtomicRpcs', (
          SELECT COALESCE(
            json_agg(
              json_build_object(
                'proname', pr.proname,
                'prosecdef', pr.prosecdef
              )
              ORDER BY pr.proname
            ),
            '[]'::json
          )
          FROM pg_proc pr
          JOIN pg_namespace ns ON ns.oid = pr.pronamespace
          WHERE ns.nspname = 'public'
            AND pr.proname IN (
              'create_repository_with_initial_version',
              'switch_repository_latest_version'
            )
        ),
        'triggers', (
          SELECT COALESCE(
            json_agg(
              json_build_object(
                'schema', ns.nspname,
                'table', cls.relname,
                'trigger', tr.tgname
              )
              ORDER BY ns.nspname, cls.relname, tr.tgname
            ),
            '[]'::json
          )
          FROM pg_trigger tr
          JOIN pg_class cls ON cls.oid = tr.tgrelid
          JOIN pg_namespace ns ON ns.oid = cls.relnamespace
          WHERE NOT tr.tgisinternal
            AND (
              (ns.nspname = 'auth' AND cls.relname = 'users' AND tr.tgname = 'on_auth_user_created')
              OR (ns.nspname = 'public' AND tr.tgname IN (
                'likes_sync_repo_count',
                'profiles_set_updated_at',
                'repositories_set_updated_at',
                'comments_set_updated_at',
                'collections_set_updated_at',
                'user_settings_set_updated_at'
              ))
            )
        )
      ) AS verification;
    `;
    const catRes = await fetch(
      `https://api.supabase.com/v1/projects/${projectRef}/database/query`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query: catalogSql }),
      }
    );
    if (catRes.ok) {
      const catRows = (await catRes.json()) as Array<{
        verification?: {
          tables?: Array<{ tablename: string; rlsEnabled: boolean; policyCount?: number }>;
          publicPolicyCount?: number;
          storageAvatarsPolicies?: Array<{
            policyname: string;
            cmd: string;
            roles: string[];
            qual: string | null;
            withCheck: string | null;
          }>;
          storageCoversPolicies?: Array<{
            policyname: string;
            cmd: string;
            roles: string[];
            qual: string | null;
            withCheck: string | null;
          }>;
          storageRepoFilesPolicies?: Array<{
            policyname: string;
            cmd: string;
            roles: string[];
            qual: string | null;
            withCheck: string | null;
          }>;
          repoVersionsIndexes?: Array<{ indexname: string; indexdef: string }>;
          repoAtomicRpcs?: Array<{ proname: string; prosecdef: boolean }>;
          triggers?: Array<{ schema: string; table: string; trigger: string }>;
        };
      }>;
      const v = catRows[0]?.verification;
      if (v) {
        catalogVerification = {
          source: "pg-catalog-readonly",
          tablesWithRls: v.tables || [],
          publicPolicyCount: v.publicPolicyCount ?? null,
          storageAvatarsPolicies: v.storageAvatarsPolicies || [],
          storageCoversPolicies: v.storageCoversPolicies || [],
          storageRepoFilesPolicies: v.storageRepoFilesPolicies || [],
          repoVersionsIndexes: v.repoVersionsIndexes || [],
          repoAtomicRpcs: v.repoAtomicRpcs || [],
          triggersFound: v.triggers || [],
          anonPrivateTablesBlocked: false,
        };
      }
    }
  } catch {
    // Proceed with PostgREST read-only verification below
  }

  // Ephemeral in-memory publishable key read-only check (never logged or saved)
  const keysRes = await supabaseReadOnlyGet<Array<{ type?: string; name?: string; api_key?: string }>>(
    accessToken,
    `/projects/${projectRef}/api-keys?reveal=true`
  );
  const pubKey =
    keysRes.ok && keysRes.data
      ? keysRes.data.find(
          (k) =>
            (k.type === "publishable" || k.name === "publishable" || k.name === "anon") &&
            Boolean(k.api_key && !k.api_key.includes("***") && !k.api_key.includes("..."))
        )?.api_key
      : undefined;

  const postgrestReachableTables: string[] = [];
  if (pubKey) {
    const anonClient = createClient(`https://${projectRef}.supabase.co`, pubKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    for (const table of EXPECTED_TABLES) {
      const { error } = await anonClient.from(table).select("*", { head: true, count: "exact" });
      if (!error || (error.code !== "42P01" && error.code !== "PGRST205")) {
        postgrestReachableTables.push(table);
      }
    }
    const { data: settingsRows } = await anonClient.from("user_settings").select("user_id").limit(1);
    const { data: bookmarkRows } = await anonClient.from("bookmarks").select("id").limit(1);
    const { data: notifRows } = await anonClient.from("notifications").select("id").limit(1);
    catalogVerification.anonPrivateTablesBlocked =
      (settingsRows || []).length === 0 &&
      (bookmarkRows || []).length === 0 &&
      (notifRows || []).length === 0;
  }

  const all12PresentAndRls =
    catalogVerification.tablesWithRls.length === EXPECTED_TABLES.length &&
    catalogVerification.tablesWithRls.every((t) => t.rlsEnabled && (t.policyCount ?? 0) > 0);

  const hasAuthTrigger = catalogVerification.triggersFound.some(
    (t) => t.schema === "auth" && t.table === "users" && t.trigger === "on_auth_user_created"
  );

  const hasAll4AvatarPolicies =
    catalogVerification.storageAvatarsPolicies.length === 4 &&
    ["avatars_public_read", "avatars_owner_insert", "avatars_owner_update", "avatars_owner_delete"].every(
      (name) => catalogVerification.storageAvatarsPolicies.some((p) => p.policyname === name)
    );

  const hasAll4CoverPolicies =
    catalogVerification.storageCoversPolicies.length === 4 &&
    ["covers_public_read", "covers_owner_insert", "covers_owner_update", "covers_owner_delete"].every(
      (name) => catalogVerification.storageCoversPolicies.some((p) => p.policyname === name)
    );

  const hasAll4RepoFilesPolicies =
    catalogVerification.storageRepoFilesPolicies.length === 4 &&
    [
      "repo_files_read_public_or_owner",
      "repo_files_owner_insert",
      "repo_files_owner_update",
      "repo_files_owner_delete",
    ].every((name) =>
      catalogVerification.storageRepoFilesPolicies.some((p) => p.policyname === name)
    );

  const hasRepoVersionsSingleLatestIndex = catalogVerification.repoVersionsIndexes.some(
    (idx) => idx.indexname === "repository_versions_single_latest_uidx"
  );

  const hasRepoAtomicRpcs = [
    "create_repository_with_initial_version",
    "switch_repository_latest_version",
  ].every((fn) =>
    catalogVerification.repoAtomicRpcs.some((r) => r.proname === fn && r.prosecdef === false)
  );

  writeStage2({
    ok:
      migrationResults.every((m) => m.status !== "failed") &&
      all12PresentAndRls &&
      hasAuthTrigger &&
      Boolean(avatarsBucket && avatarsBucket.public) &&
      hasAll4AvatarPolicies &&
      Boolean(coversBucket && coversBucket.public) &&
      hasAll4CoverPolicies &&
      Boolean(repoFilesBucket && repoFilesBucket.public === false) &&
      hasAll4RepoFilesPolicies &&
      hasRepoVersionsSingleLatestIndex &&
      hasRepoAtomicRpcs,
    projectRef,
    historyBeforeCount: historyRes.data.length,
    migrations: migrationResults,
    recordedMigrationsAfter: postHistory.ok && postHistory.data ? postHistory.data : null,
    verification: {
      expectedTablesCount: EXPECTED_TABLES.length,
      postgrestReachableTablesCount: postgrestReachableTables.length,
      catalogSource: catalogVerification.source,
      tablesWithRls: catalogVerification.tablesWithRls,
      publicPoliciesCount: catalogVerification.publicPolicyCount,
      triggersFound: catalogVerification.triggersFound,
      anonPrivateTablesBlocked: catalogVerification.anonPrivateTablesBlocked,
      avatarsBucket: avatarsBucket
        ? {
            id: avatarsBucket.id,
            public: avatarsBucket.public,
            fileSizeLimit: avatarsBucket.file_size_limit ?? null,
            allowedMimeTypes: avatarsBucket.allowed_mime_types ?? null,
          }
        : null,
      coversBucket: coversBucket
        ? {
            id: coversBucket.id,
            public: coversBucket.public,
            fileSizeLimit: coversBucket.file_size_limit ?? null,
            allowedMimeTypes: coversBucket.allowed_mime_types ?? null,
          }
        : null,
      repoFilesBucket: repoFilesBucket
        ? {
            id: repoFilesBucket.id,
            public: repoFilesBucket.public,
            fileSizeLimit: repoFilesBucket.file_size_limit ?? null,
            allowedMimeTypes: repoFilesBucket.allowed_mime_types ?? null,
          }
        : null,
      storageAvatarsPolicies: catalogVerification.storageAvatarsPolicies,
      storageCoversPolicies: catalogVerification.storageCoversPolicies,
      hasAll4CoverPolicies,
      storageRepoFilesPolicies: catalogVerification.storageRepoFilesPolicies,
      hasAll4RepoFilesPolicies,
      repoVersionsIndexes: catalogVerification.repoVersionsIndexes,
      hasRepoVersionsSingleLatestIndex,
      repoAtomicRpcs: catalogVerification.repoAtomicRpcs,
      hasRepoAtomicRpcs,
    },
    error: null,
  });
}

export async function runSupabaseStage3AuthAndVerify(baseUrl?: string): Promise<void> {
  if (fs.existsSync(STAGE3_STATUS_PATH)) {
    try {
      const existing = JSON.parse(fs.readFileSync(STAGE3_STATUS_PATH, "utf8")) as {
        ok?: boolean;
        testResults?: {
          repoStorageFoundation?: { passed?: boolean };
          repoServiceAtomicOps?: { passed?: boolean };
          repoUiServiceFlows?: { passed?: boolean };
          repoFileUploadBrowserDownload?: { passed?: boolean };
          repoManagementAndVersionControl?: { passed?: boolean };
          socialInteractionFoundation?: { passed?: boolean };
          likesUiServiceIntegration?: { passed?: boolean };
        };
      };
      if (
        existing.ok === true &&
        existing.testResults?.repoStorageFoundation?.passed === true &&
        existing.testResults?.repoServiceAtomicOps?.passed === true &&
        existing.testResults?.repoUiServiceFlows?.passed === true &&
        existing.testResults?.repoFileUploadBrowserDownload?.passed === true &&
        existing.testResults?.repoManagementAndVersionControl?.passed === true &&
        existing.testResults?.socialInteractionFoundation?.passed === true &&
        existing.testResults?.likesUiServiceIntegration?.passed === true
      ) {
        return;
      }
    } catch {
      // Re-run if incomplete
    }
  }

  const projectRef = "kkjsacxhdliizgxqovks";
  const accessToken = (process.env.SUPABASE_ACCESS_TOKEN || "").trim();

  const writeStage3 = (payload: Record<string, unknown>) => {
    const serialized = JSON.stringify(payload, null, 2);
    if (/sbp_|sb_secret_|sb_publishable_|eyJ[a-zA-Z0-9_-]+\.|postgresql:\/\//.test(serialized)) {
      throw new Error("Refusing to emit Stage 3 status containing secret-like pattern.");
    }
    fs.writeFileSync(STAGE3_STATUS_PATH, `${serialized}\n`, { mode: 0o600 });
  };

  if (!accessToken) {
    writeStage3({ ok: false, error: "SUPABASE_ACCESS_TOKEN missing from server process.env." });
    return;
  }

  // 1. Resolve exact verified Preview & Shared App URLs (never guess production domains)
  const previewUrl = (process.env.APP_BASE_URL || process.env.APP_URL || "")
    .trim()
    .replace(/\/+$/, "");
  const sharedTwinMatch = previewUrl.match(/^https:\/\/ais-dev-([^/]+)$/);
  const sharedUrl = sharedTwinMatch ? `https://ais-pre-${sharedTwinMatch[1]}` : "";

  const verifiedOrigins: string[] = [];
  if (previewUrl) verifiedOrigins.push(previewUrl);
  if (sharedUrl && sharedUrl !== previewUrl) verifiedOrigins.push(sharedUrl);
  verifiedOrigins.push("http://localhost:3000");

  const siteUrl = previewUrl || "http://localhost:3000";
  const allowList = verifiedOrigins
    .flatMap((origin) => [`${origin}/auth/callback`, `${origin}/reset-password`])
    .join(",");

  // Configure ONLY site_url and uri_allow_list — leave Google OAuth untouched (disabled)
  const patchRes = await fetch(
    `https://api.supabase.com/v1/projects/${projectRef}/config/auth`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        site_url: siteUrl,
        uri_allow_list: allowList,
      }),
    }
  );

  if (!patchRes.ok) {
    const errText = redactPreflightSecrets(await patchRes.text());
    writeStage3({
      ok: false,
      error: `PATCH /config/auth failed (${patchRes.status}): ${errText.slice(0, 260)}`,
    });
    return;
  }

  const authCheck = await supabaseReadOnlyGet<Record<string, unknown>>(
    accessToken,
    `/projects/${projectRef}/config/auth`
  );

  const authConfig = authCheck.ok && authCheck.data
    ? {
        siteUrl: authCheck.data.site_url ?? null,
        uriAllowList: authCheck.data.uri_allow_list ?? null,
        mailerAutoconfirm: Boolean(authCheck.data.mailer_autoconfirm),
        externalEmailEnabled: Boolean(authCheck.data.external_email_enabled),
        externalGoogleEnabled: Boolean(authCheck.data.external_google_enabled),
        hasGoogleClientId: Boolean(authCheck.data.external_google_client_id),
      }
    : null;

  // 2. Read keys in memory solely for verification (never write secret key to env or disk)
  const keysRes = await supabaseReadOnlyGet<Array<{ type?: string; name?: string; api_key?: string }>>(
    accessToken,
    `/projects/${projectRef}/api-keys?reveal=true`
  );
  const pubKey =
    keysRes.ok && keysRes.data
      ? keysRes.data
          .find(
            (k) =>
              (k.type === "publishable" || k.name === "publishable" || k.name === "anon") &&
              Boolean(k.api_key && !k.api_key.includes("***") && !k.api_key.includes("..."))
          )
          ?.api_key?.trim() || ""
      : "";
  const secretKey =
    keysRes.ok && keysRes.data
      ? keysRes.data
          .find(
            (k) =>
              (k.type === "secret" || k.name === "secret" || k.name === "service_role") &&
              Boolean(k.api_key && !k.api_key.includes("***") && !k.api_key.includes("..."))
          )
          ?.api_key?.trim() || ""
      : "";

  const supabaseUrl = `https://${projectRef}.supabase.co`;
  const testResults: Record<string, { passed: boolean; note: string }> = {};

  // Check local /api/supabase/health and /api/supabase/config
  const localBase = (baseUrl || `http://127.0.0.1:${Number(process.env.PORT || 3000)}`).replace(/\/+$/, "");
  try {
    const healthRes = await fetch(`${localBase}/api/supabase/health`);
    const healthJson = (await healthRes.json()) as {
      configured?: boolean;
      connected?: boolean;
      adminConfigured?: boolean;
    };
    testResults.healthEndpoint = {
      passed: healthRes.status === 200 && Boolean(healthJson.configured && healthJson.connected),
      note: `HTTP ${healthRes.status}, configured=${healthJson.configured}, connected=${healthJson.connected}, adminConfigured=${healthJson.adminConfigured}`,
    };

    const cfgRes = await fetch(`${localBase}/api/supabase/config`);
    const cfgJson = (await cfgRes.json()) as { configured?: boolean; url?: string; publishableKey?: string };
    testResults.publicConfigEndpoint = {
      passed:
        cfgRes.status === 200 &&
        Boolean(cfgJson.configured) &&
        cfgJson.url === supabaseUrl &&
        !isSecretLikeSupabaseKey(cfgJson.publishableKey || ""),
      note: `HTTP ${cfgRes.status}, returns public URL & non-secret publishable key only`,
    };
  } catch (err) {
    testResults.healthEndpoint = {
      passed: false,
      note: redactPreflightSecrets(err instanceof Error ? err.message : String(err)),
    };
  }

  // Check unauthorized backend rejection
  try {
    const unauthNoHdr = await fetch(`${localBase}/api/account/me`);
    const unauthBadTok = await fetch(`${localBase}/api/account/me`, {
      headers: { Authorization: "Bearer invalid.jwt.token" },
    });
    testResults.unauthorizedApiRejection = {
      passed: unauthNoHdr.status === 401 && unauthBadTok.status === 401,
      note: `GET /api/account/me without token=${unauthNoHdr.status}, invalid token=${unauthBadTok.status}`,
    };
  } catch (err) {
    testResults.unauthorizedApiRejection = {
      passed: false,
      note: redactPreflightSecrets(err instanceof Error ? err.message : String(err)),
    };
  }

  if (!pubKey || !secretKey) {
    writeStage3({
      ok: false,
      authConfig,
      testResults,
      error: "Missing in-memory API keys for live Auth/RLS verification.",
    });
    return;
  }

  const adminClient = createClient(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const anonClient = createClient(supabaseUrl, pubKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Anonymous RLS rejections
  try {
    const { data: anonSettings } = await anonClient.from("user_settings").select("user_id").limit(1);
    const { data: anonBookmarks } = await anonClient.from("bookmarks").select("id").limit(1);
    const { error: anonInsertErr } = await anonClient.from("repositories").insert({
      owner_id: crypto.randomUUID(),
      name: "Unauth Repo",
      slug: `unauth-${Date.now()}`,
      repo_type: "model",
      visibility: "public",
    });
    testResults.anonymousRlsRejection = {
      passed:
        (anonSettings || []).length === 0 &&
        (anonBookmarks || []).length === 0 &&
        anonInsertErr !== null,
      note: `anon user_settings rows=${(anonSettings || []).length}, bookmarks rows=${(anonBookmarks || []).length}, insert rejected=${Boolean(anonInsertErr)}`,
    };
  } catch (err) {
    testResults.anonymousRlsRejection = {
      passed: false,
      note: redactPreflightSecrets(err instanceof Error ? err.message : String(err)),
    };
  }

  const runId = crypto.randomBytes(4).toString("hex");
  const emailA = `hm.verify.a.${runId}@gmail.com`;
  const emailB = `hm.verify.b.${runId}@gmail.com`;
  const emailSignupOnly = `hm.verify.signup.${runId}@gmail.com`;
  const passwordA = `HmAuth!${crypto.randomBytes(8).toString("hex")}`;
  const passwordA2 = `HmReset!${crypto.randomBytes(8).toString("hex")}`;
  const passwordB = `HmAuth!${crypto.randomBytes(8).toString("hex")}`;
  const usernameA = `verify_a_${runId}`;
  const usernameB = `verify_b_${runId}`;

  let userAId = "";
  let userBId = "";
  let signupUserId = "";
  const cleanupAvatarPaths: string[] = [];
  const cleanupRepoFilesPaths: string[] = [];

  let stage3FatalError: string | null = null;
  try {
    // Test real signUp endpoint behavior (unconfirmed user returns session: null / needs verification)
    try {
      const signUpRes = await anonClient.auth.signUp({
        email: emailSignupOnly,
        password: passwordA,
        options: {
          emailRedirectTo: `${siteUrl}/auth/callback`,
          data: { username: `verify_s_${runId}`, full_name: "Signup Test" },
        },
      });
      if (signUpRes.data?.user?.id) {
        signupUserId = signUpRes.data.user.id;
      }
      if (signUpRes.error) {
        testResults.emailSignupApi = {
          passed: false,
          note: `signUp returned error (possibly built-in SMTP rate limit): ${redactPreflightSecrets(signUpRes.error.message)}`,
        };
      } else {
        testResults.emailSignupApi = {
          passed: Boolean(signUpRes.data.user?.id) && signUpRes.data.session === null,
          note: `Created unconfirmed account, session=null (needsEmailVerification=true)`,
        };
      }
    } catch (err) {
      testResults.emailSignupApi = {
        passed: false,
        note: redactPreflightSecrets(err instanceof Error ? err.message : String(err)),
      };
    }

    // Create User A unconfirmed first, verify login blocked, then confirm via real OTP token
    const { data: unconfirmedA, error: createUnconfErr } = await adminClient.auth.admin.createUser({
      email: emailA,
      password: passwordA,
      email_confirm: false,
      user_metadata: { username: usernameA, full_name: "Verify User A" },
    });
    if (createUnconfErr || !unconfirmedA.user) {
      throw new Error(`Failed creating unconfirmed User A: ${createUnconfErr?.message || "unknown"}`);
    }
    userAId = unconfirmedA.user.id;

    // Login before email confirmation must fail
    const preConfirmLogin = await anonClient.auth.signInWithPassword({
      email: emailA,
      password: passwordA,
    });
    testResults.unconfirmedLoginBlocked = {
      passed: Boolean(preConfirmLogin.error),
      note: preConfirmLogin.error
        ? `Blocked as expected: ${preConfirmLogin.error.message}`
        : "Unexpectedly allowed login before confirmation",
    };

    // Confirm email via generated signup verification token (tests confirmation + callback token exchange)
    const { data: signupLinkData, error: signupLinkErr } = await adminClient.auth.admin.generateLink({
      type: "signup",
      email: emailA,
      password: passwordA,
      options: { redirectTo: `${siteUrl}/auth/callback` },
    });
    const signupTokenHash = signupLinkData?.properties?.hashed_token;
    let sessionA: { access_token: string; refresh_token: string } | null = null;
    if (!signupLinkErr && signupTokenHash) {
      const clientConfirm = createClient(supabaseUrl, pubKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: verifyData, error: verifyErr } = await clientConfirm.auth.verifyOtp({
        token_hash: signupTokenHash,
        type: "signup",
      });
      sessionA = verifyData.session
        ? {
            access_token: verifyData.session.access_token,
            refresh_token: verifyData.session.refresh_token,
          }
        : null;
      testResults.emailConfirmationTokenFlow = {
        passed: !verifyErr && Boolean(verifyData.session && verifyData.user?.email_confirmed_at),
        note: verifyErr
          ? `verifyOtp failed: ${verifyErr.message}`
          : `Confirmed email and established session via Supabase signup token (redirectTo=${siteUrl}/auth/callback)`,
      };
    } else {
      // Fallback confirm so remaining tests still run cleanly
      await adminClient.auth.admin.updateUserById(userAId, { email_confirm: true });
      testResults.emailConfirmationTokenFlow = {
        passed: false,
        note: `generateLink(signup) failed: ${signupLinkErr?.message || "missing hashed_token"}`,
      };
    }

    // Create User B confirmed for RLS isolation tests
    const { data: createdB, error: errB } = await adminClient.auth.admin.createUser({
      email: emailB,
      password: passwordB,
      email_confirm: true,
      user_metadata: { username: usernameB, full_name: "Verify User B" },
    });
    if (errB || !createdB.user) {
      throw new Error(`Failed creating User B: ${errB?.message || "unknown"}`);
    }
    userBId = createdB.user.id;

    // Sign Out -> Sign In -> /api/account/me -> Session Persistence (fresh client setSession + refreshSession)
    const clientA = createClient(supabaseUrl, pubKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    if (sessionA) {
      await clientA.auth.setSession(sessionA);
      await clientA.auth.signOut();
    }
    const { data: postOut } = await clientA.auth.getSession();

    const loginARes = await clientA.auth.signInWithPassword({ email: emailA, password: passwordA });
    const activeA = loginARes.data.session;
    let meStatus = 0;
    let meMatched = false;
    if (activeA) {
      const meRes = await fetch(`${localBase}/api/account/me`, {
        headers: { Authorization: `Bearer ${activeA.access_token}` },
      });
      meStatus = meRes.status;
      if (meRes.ok) {
        const meJson = (await meRes.json()) as {
          user?: { id?: string };
          profile?: { username?: string };
        };
        meMatched = meJson.user?.id === userAId && meJson.profile?.username === usernameA;
      }
    }
    testResults.signInSignOutAndBackendMe = {
      passed: postOut.session === null && !loginARes.error && meStatus === 200 && meMatched,
      note: `signOut cleared=${postOut.session === null}, signIn ok=${!loginARes.error}, GET /api/account/me=${meStatus} (matched=${meMatched})`,
    };

    // Session persistence simulation across page reload (new client instance + refreshSession)
    let sessionReloadOk = false;
    if (activeA) {
      const clientAReloaded = createClient(supabaseUrl, pubKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: restored, error: restoreErr } = await clientAReloaded.auth.setSession({
        access_token: activeA.access_token,
        refresh_token: activeA.refresh_token,
      });
      const { data: refreshed, error: refreshErr } = await clientAReloaded.auth.refreshSession({
        refresh_token: restored.session?.refresh_token || activeA.refresh_token,
      });
      sessionReloadOk = !restoreErr && !refreshErr && refreshed.user?.id === userAId;
      // Update clientA with refreshed session so token remains valid
      if (refreshed.session) {
        await clientA.auth.setSession({
          access_token: refreshed.session.access_token,
          refresh_token: refreshed.session.refresh_token,
        });
      }
    }
    testResults.sessionPersistenceAndRefresh = {
      passed: sessionReloadOk,
      note: sessionReloadOk
        ? "Verified setSession + refreshSession restores authenticated user across client reload"
        : "Failed session restore/refresh across client reload",
    };

    // Auto Profile & Settings creation check
    const { data: autoProf } = await clientA.from("profiles").select("*").eq("id", userAId).maybeSingle();
    const { data: autoSettings } = await clientA
      .from("user_settings")
      .select("*")
      .eq("user_id", userAId)
      .maybeSingle();
    testResults.autoProfileCreation = {
      passed: autoProf?.username === usernameA && autoSettings?.user_id === userAId,
      note: `profiles.username=${autoProf?.username || "missing"}, user_settings present=${Boolean(autoSettings)}`,
    };

    // Edit Name & Bio
    const { data: updatedProf, error: profUpdateErr } = await clientA
      .from("profiles")
      .update({ full_name: "Updated Phase3 Name", bio: "Verified Supabase bio text" })
      .eq("id", userAId)
      .select("full_name, bio")
      .single();
    testResults.editNameAndBio = {
      passed:
        !profUpdateErr &&
        updatedProf?.full_name === "Updated Phase3 Name" &&
        updatedProf?.bio === "Verified Supabase bio text",
      note: profUpdateErr
        ? profUpdateErr.message
        : `Updated full_name='${updatedProf?.full_name}' & bio='${updatedProf?.bio}'`,
    };

    // Avatar Upload -> Update -> Delete (both Storage & profiles.avatar_url)
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const path1 = `${userAId}/avatar-1-${runId}.png`;
    const path2 = `${userAId}/avatar-2-${runId}.png`;
    cleanupAvatarPaths.push(path1, path2);

    const up1 = await clientA.storage
      .from("avatars")
      .upload(path1, pngBytes, { contentType: "image/png", upsert: true });
    const url1 = clientA.storage.from("avatars").getPublicUrl(path1).data.publicUrl;
    const profAv1 = await clientA
      .from("profiles")
      .update({ avatar_url: url1 })
      .eq("id", userAId)
      .select("avatar_url")
      .single();

    const up2 = await clientA.storage
      .from("avatars")
      .upload(path2, pngBytes, { contentType: "image/png", upsert: true });
    const url2 = clientA.storage.from("avatars").getPublicUrl(path2).data.publicUrl;
    const profAv2 = await clientA
      .from("profiles")
      .update({ avatar_url: url2 })
      .eq("id", userAId)
      .select("avatar_url")
      .single();
    await clientA.storage.from("avatars").remove([path1]);

    const del2 = await clientA.storage.from("avatars").remove([path2]);
    const profAvDel = await clientA
      .from("profiles")
      .update({ avatar_url: null })
      .eq("id", userAId)
      .select("avatar_url")
      .single();
    const listAfterDel = await clientA.storage.from("avatars").list(userAId);

    const avatarLifecycleOk =
      !up1.error &&
      profAv1.data?.avatar_url === url1 &&
      !up2.error &&
      profAv2.data?.avatar_url === url2 &&
      !del2.error &&
      profAvDel.data?.avatar_url === null &&
      (listAfterDel.data || []).length === 0;
    testResults.avatarUploadUpdateDelete = {
      passed: avatarLifecycleOk,
      note: `upload1=${!up1.error}, update2=${!up2.error}, deleteStorageAndProfile=${!del2.error && profAvDel.data?.avatar_url === null}, remainingObjects=${(listAfterDel.data || []).length}`,
    };

    // Password recovery token verification + password change + login with new password
    const { data: recLinkData, error: recLinkErr } = await adminClient.auth.admin.generateLink({
      type: "recovery",
      email: emailA,
      options: { redirectTo: `${siteUrl}/reset-password` },
    });
    const recHash = recLinkData?.properties?.hashed_token;
    let recoveryOk = false;
    let recoveryNote = recLinkErr?.message || "missing recovery token";
    if (!recLinkErr && recHash) {
      const clientRec = createClient(supabaseUrl, pubKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const recVerify = await clientRec.auth.verifyOtp({ token_hash: recHash, type: "recovery" });
      const recUpdate = recVerify.error
        ? { error: recVerify.error }
        : await clientRec.auth.updateUser({ password: passwordA2 });
      const loginNewPass = recUpdate.error
        ? { error: recUpdate.error }
        : await anonClient.auth.signInWithPassword({ email: emailA, password: passwordA2 });
      recoveryOk = !recVerify.error && !recUpdate.error && !loginNewPass.error;
      recoveryNote = recoveryOk
        ? `Verified recovery token (redirectTo=${siteUrl}/reset-password), updated password, and signed in with new password`
        : redactPreflightSecrets(loginNewPass.error?.message || "Recovery step failed");
    }
    testResults.passwordRecoveryAndUpdate = {
      passed: recoveryOk,
      note: recoveryNote,
    };

    if (recoveryOk) {
      await clientA.auth.signInWithPassword({ email: emailA, password: passwordA2 });
    }

    // Two-User RLS Isolation (Account B cannot read/modify Account A's data or Storage)
    const clientB = createClient(supabaseUrl, pubKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await clientB.auth.signInWithPassword({ email: emailB, password: passwordB });

    const { data: crossProfileUpdate } = await clientB
      .from("profiles")
      .update({ full_name: "TAMPERED", bio: "TAMPERED_BY_B" })
      .eq("id", userAId)
      .select("*");

    const { data: verifyProfAAfterCross } = await clientA
      .from("profiles")
      .select("full_name, bio")
      .eq("id", userAId)
      .single();

    const { data: crossSettingsRead } = await clientB
      .from("user_settings")
      .select("*")
      .eq("user_id", userAId);

    const { error: crossInsertRepoErr } = await clientB.from("repositories").insert({
      owner_id: userAId,
      name: "Spoofed",
      slug: `spoof-${runId}`,
      repo_type: "model",
      visibility: "public",
    });

    const { error: crossUploadErr } = await clientB.storage
      .from("avatars")
      .upload(`${userAId}/hacked-${runId}.png`, pngBytes, { contentType: "image/png" });

    const rlsTwoUserOk =
      (crossProfileUpdate || []).length === 0 &&
      verifyProfAAfterCross?.full_name === "Updated Phase3 Name" &&
      (crossSettingsRead || []).length === 0 &&
      crossInsertRepoErr !== null &&
      crossUploadErr !== null;

    testResults.twoUserRlsIsolation = {
      passed: rlsTwoUserOk,
      note: `crossProfileUpdateRows=${(crossProfileUpdate || []).length}, crossSettingsRows=${(crossSettingsRead || []).length}, crossOwnerRepoRejected=${Boolean(crossInsertRepoErr)}, crossFolderUploadRejected=${Boolean(crossUploadErr)}`,
    };

    // Phase 3.3A: repo-files private Storage RLS + partial unique index live verification
    const { data: privRepo, error: privRepoErr } = await clientA
      .from("repositories")
      .insert({
        owner_id: userAId,
        name: "Private Repo",
        slug: `priv-repo-${runId}`,
        repo_type: "model",
        visibility: "private",
      })
      .select("id")
      .single();

    const { data: pubRepo, error: pubRepoErr } = await clientA
      .from("repositories")
      .insert({
        owner_id: userAId,
        name: "Public Repo",
        slug: `pub-repo-${runId}`,
        repo_type: "model",
        visibility: "public",
      })
      .select("id")
      .single();

    const { data: bRepo, error: bRepoErr } = await clientB
      .from("repositories")
      .insert({
        owner_id: userBId,
        name: "User B Repo",
        slug: `b-repo-${runId}`,
        repo_type: "model",
        visibility: "private",
      })
      .select("id")
      .single();

    const { data: privVer1, error: privVer1Err } = privRepo
      ? await clientA
          .from("repository_versions")
          .insert({
            repository_id: privRepo.id,
            created_by: userAId,
            version_tag: "v1.0.0",
            is_latest: true,
          })
          .select("id")
          .single()
      : { data: null, error: new Error("Missing privRepo") };

    const { error: dupLatestErr } = privRepo
      ? await clientA.from("repository_versions").insert({
          repository_id: privRepo.id,
          created_by: userAId,
          version_tag: "v1.1.0",
          is_latest: true,
        })
      : { error: new Error("Missing privRepo") };

    const { data: privVer2, error: privVer2Err } = privRepo
      ? await clientA
          .from("repository_versions")
          .insert({
            repository_id: privRepo.id,
            created_by: userAId,
            version_tag: "v0.9.0",
            is_latest: false,
          })
          .select("id")
          .single()
      : { data: null, error: new Error("Missing privRepo") };

    const { data: pubVer1, error: pubVer1Err } = pubRepo
      ? await clientA
          .from("repository_versions")
          .insert({
            repository_id: pubRepo.id,
            created_by: userAId,
            version_tag: "v1.0.0",
            is_latest: true,
          })
          .select("id")
          .single()
      : { data: null, error: new Error("Missing pubRepo") };

    const { data: bVer1 } = bRepo
      ? await clientB
          .from("repository_versions")
          .insert({
            repository_id: bRepo.id,
            created_by: userBId,
            version_tag: "v1.0.0",
            is_latest: true,
          })
          .select("id")
          .single()
      : { data: null };

    const privObjectPath =
      privRepo && privVer1 ? `${userAId}/${privRepo.id}/${privVer1.id}/secret.txt` : "";
    const pubObjectPath =
      pubRepo && pubVer1 ? `${userAId}/${pubRepo.id}/${pubVer1.id}/README.md` : "";

    if (privObjectPath) cleanupRepoFilesPaths.push(privObjectPath);
    if (pubObjectPath) cleanupRepoFilesPaths.push(pubObjectPath);

    const secretPayload = Buffer.from("CONFIDENTIAL_MODEL_WEIGHTS", "utf8");
    const readmePayload = Buffer.from("# Public Model Card", "utf8");

    const ownerUploadPriv = privObjectPath
      ? await clientA.storage
          .from("repo-files")
          .upload(privObjectPath, secretPayload, { contentType: "text/plain", upsert: true })
      : { error: new Error("No privObjectPath") };

    const ownerUploadPub = pubObjectPath
      ? await clientA.storage
          .from("repo-files")
          .upload(pubObjectPath, readmePayload, { contentType: "text/markdown", upsert: true })
      : { error: new Error("No pubObjectPath") };

    // 1. Public URL endpoint must NOT serve files from private bucket
    const privPublicUrl = clientA.storage.from("repo-files").getPublicUrl(privObjectPath).data.publicUrl;
    const pubPublicUrl = clientA.storage.from("repo-files").getPublicUrl(pubObjectPath).data.publicUrl;
    const privPublicFetch = privPublicUrl ? await fetch(privPublicUrl) : null;
    const pubPublicFetch = pubPublicUrl ? await fetch(pubPublicUrl) : null;
    const publicUrlBlocked =
      Boolean(privPublicFetch && !privPublicFetch.ok) &&
      Boolean(pubPublicFetch && !pubPublicFetch.ok);

    // 2. Truly unauthenticated anonymous client (anonClient was signed in during passwordRecoveryAndUpdate)
    const freshAnonClient = createClient(supabaseUrl, pubKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const anonPrivDl = await freshAnonClient.storage.from("repo-files").download(privObjectPath);
    const anonPrivSigned = await freshAnonClient.storage
      .from("repo-files")
      .createSignedUrl(privObjectPath, 60);
    const anonPubDl = await freshAnonClient.storage.from("repo-files").download(pubObjectPath);
    const anonPubText = anonPubDl.data ? await anonPubDl.data.text() : "";

    // 3. Non-owner B read/upload/update/delete against User A's repo-files
    const bPrivDl = await clientB.storage.from("repo-files").download(privObjectPath);
    const bPubDl = await clientB.storage.from("repo-files").download(pubObjectPath);
    const bPubText = bPubDl.data ? await bPubDl.data.text() : "";
    const bUploadIntoAPath = privRepo && privVer1
      ? `${userAId}/${privRepo.id}/${privVer1.id}/tamper.txt`
      : "";
    if (bUploadIntoAPath) cleanupRepoFilesPaths.push(bUploadIntoAPath);
    const bUploadIntoA = await clientB.storage
      .from("repo-files")
      .upload(bUploadIntoAPath, secretPayload, { contentType: "text/plain" });
    const bRemovePriv = await clientB.storage.from("repo-files").remove([privObjectPath]);

    // 4. User A uploading under own userAId folder BUT targeting User B's repository_id MUST be rejected (DB ownership check)
    const aSpoofBRepoPath =
      bRepo && bVer1 ? `${userAId}/${bRepo.id}/${bVer1.id}/spoof.txt` : "";
    if (aSpoofBRepoPath) cleanupRepoFilesPaths.push(aSpoofBRepoPath);
    const aSpoofBRepo = aSpoofBRepoPath
      ? await clientA.storage
          .from("repo-files")
          .upload(aSpoofBRepoPath, secretPayload, { contentType: "text/plain" })
      : { error: new Error("Missing bRepo") };

    // 5. Missing version_id path segment MUST be rejected
    const missingVerPath = privRepo ? `${userAId}/${privRepo.id}/bad.txt` : "";
    if (missingVerPath) cleanupRepoFilesPaths.push(missingVerPath);
    const missingVerUpload = missingVerPath
      ? await clientA.storage
          .from("repo-files")
          .upload(missingVerPath, secretPayload, { contentType: "text/plain" })
      : { error: new Error("Missing privRepo") };

    // 6. Owner A can download own private file (proving also B's remove did NOT delete it) and then delete it
    const ownerPrivDl = await clientA.storage.from("repo-files").download(privObjectPath);
    const ownerPrivText = ownerPrivDl.data ? await ownerPrivDl.data.text() : "";
    const ownerRemovePriv = await clientA.storage.from("repo-files").remove([privObjectPath]);
    const ownerRemovePub = await clientA.storage.from("repo-files").remove([pubObjectPath]);

    const dupLatestIs23505 =
      Boolean(dupLatestErr && "code" in dupLatestErr && dupLatestErr.code === "23505");

    const repoFoundationOk =
      !privRepoErr &&
      !pubRepoErr &&
      !bRepoErr &&
      !privVer1Err &&
      !privVer2Err &&
      Boolean(privVer2?.id) &&
      !pubVer1Err &&
      dupLatestIs23505 &&
      !ownerUploadPriv.error &&
      !ownerUploadPub.error &&
      publicUrlBlocked &&
      Boolean(anonPrivDl.error) &&
      Boolean(anonPrivSigned.error || !anonPrivSigned.data?.signedUrl) &&
      !anonPubDl.error &&
      anonPubText === "# Public Model Card" &&
      Boolean(bPrivDl.error) &&
      !bPubDl.error &&
      bPubText === "# Public Model Card" &&
      Boolean(bUploadIntoA.error) &&
      ((bRemovePriv.data || []).length === 0 || Boolean(bRemovePriv.error)) &&
      Boolean(aSpoofBRepo.error) &&
      Boolean(missingVerUpload.error) &&
      !ownerPrivDl.error &&
      ownerPrivText === "CONFIDENTIAL_MODEL_WEIGHTS" &&
      !ownerRemovePriv.error &&
      !ownerRemovePub.error;

    testResults.repoStorageFoundation = {
      passed: repoFoundationOk,
      note: `partialUniqueIdx23505=${dupLatestIs23505}, uploadPrivErr=${ownerUploadPriv.error?.message || "none"}, uploadPubErr=${ownerUploadPub.error?.message || "none"}, publicUrlBlocked=${publicUrlBlocked}, anonPrivBlocked=${Boolean(anonPrivDl.error)}, anonPubAllowed=${anonPubText === "# Public Model Card"} (err=${anonPubDl.error?.message || "none"}), nonOwnerPrivBlocked=${Boolean(bPrivDl.error)}, nonOwnerPubAllowed=${bPubText === "# Public Model Card"}, nonOwnerDeleteBlocked=${ownerPrivText === "CONFIDENTIAL_MODEL_WEIGHTS"}, spoofRepoIdBlocked=${Boolean(aSpoofBRepo.error)}, missingVersionSegmentBlocked=${Boolean(missingVerUpload.error)}`,
    };

    // Phase 3.3B: Live repositoryService.ts + atomic PostgreSQL RPC + safe deletion checks
    const svcSlugA = `svc-model-${runId}`;
    const createdA = await createRepository(
      {
        name: "Service Model A",
        slug: svcSlugA,
        repoType: "model",
        visibility: "private",
        description: "Initial private model",
        tags: ["LLM", "PyTorch"],
      },
      clientA
    );
    const svcRepoA = createdA.repository;
    const svcVer1 = createdA.initialVersion;

    // Duplicate slug for same owner + type MUST fail
    let dupSlugRejected = false;
    try {
      await createRepository(
        { name: "Dup Model", slug: svcSlugA, repoType: "model", visibility: "private" },
        clientA
      );
    } catch {
      dupSlugRejected = true;
    }

    // Unauthenticated user MUST be rejected from creating/updating/deleting/switching
    let unauthCreateRejected = false;
    try {
      await createRepository(
        { name: "Anon Repo", slug: `anon-${runId}`, repoType: "model" },
        freshAnonClient
      );
    } catch {
      unauthCreateRejected = true;
    }

    let unauthPrivateReadHidden = false;
    const anonPrivateLookup = await getRepositoryBySlug(
      { username: usernameA, slug: svcSlugA, repoType: "model" },
      freshAnonClient
    );
    unauthPrivateReadHidden = anonPrivateLookup === null;

    // Non-owner B MUST NOT see A's private repo, update it, delete it, or switch its versions
    const nonOwnerPrivateLookup = await getRepositoryBySlug(
      { username: usernameA, slug: svcSlugA, repoType: "model" },
      clientB
    );
    const nonOwnerListPrivate = await getUserRepositories(
      { ownerId: userAId, visibility: "private" },
      clientB
    );
    let nonOwnerUpdateRejected = false;
    try {
      await updateRepository(svcRepoA.id, { name: "Hacked" }, clientB);
    } catch {
      nonOwnerUpdateRejected = true;
    }
    let nonOwnerDeleteRejected = false;
    try {
      await deleteRepository(svcRepoA.id, clientB);
    } catch {
      nonOwnerDeleteRejected = true;
    }

    // Owner A reads own private repo, updates it, adds v2.0.0, and switches latest atomically
    const ownerLookup = await getRepositoryBySlug(
      { username: usernameA, slug: svcSlugA, repoType: "model" },
      clientA
    );
    const updatedRepoA = await updateRepository(
      svcRepoA.id,
      { description: "Updated via service", tags: ["transformers", "Arabic"] },
      clientA
    );

    const { data: svcVer2 } = await clientA
      .from("repository_versions")
      .insert({
        repository_id: svcRepoA.id,
        created_by: userAId,
        version_tag: "v2.0.0",
        commit_message: "Second release",
        is_latest: false,
      })
      .select("*")
      .single();

    const switchedV2 = svcVer2
      ? await switchRepositoryVersion(svcRepoA.id, svcVer2.id, clientA)
      : null;
    const allVersAfterSwitch = await getRepositoryVersions(svcRepoA.id, clientA);
    const latestAfterSwitch = await getLatestRepositoryVersion(svcRepoA.id, clientA);
    const latestRowsCount = allVersAfterSwitch.filter((v) => v.is_latest).length;

    // Cross-repo version switch MUST be rejected (bVer1 belongs to User B's repo, or another repo of A)
    let crossRepoSwitchRejected = false;
    if (privVer1) {
      try {
        await switchRepositoryVersion(svcRepoA.id, privVer1.id, clientA);
      } catch {
        crossRepoSwitchRejected = true;
      }
    }

    // Upload a file into svcRepoA/v2.0.0 + register repository_files, check getRepositoryFiles, then deleteRepository
    const svcFilePath = svcVer2 ? `${userAId}/${svcRepoA.id}/${svcVer2.id}/weights/model.bin` : "";
    if (svcFilePath) cleanupRepoFilesPaths.push(svcFilePath);
    const svcUpload = svcFilePath
      ? await clientA.storage
          .from("repo-files")
          .upload(svcFilePath, Buffer.from("WEIGHTS_BYTES", "utf8"), {
            contentType: "application/octet-stream",
            upsert: true,
          })
      : { error: new Error("Missing svcVer2") };

    const { error: svcFileRowErr } = svcVer2
      ? await clientA.from("repository_files").insert({
          repository_id: svcRepoA.id,
          version_id: svcVer2.id,
          uploaded_by: userAId,
          file_path: "weights/model.bin",
          storage_path: svcFilePath,
          size_bytes: 13,
          mime_type: "application/octet-stream",
        })
      : { error: new Error("Missing svcVer2") };

    const filesBeforeDelete = await getRepositoryFiles(svcRepoA.id, svcVer2?.id, clientA);
    const deleteResult = await deleteRepository(svcRepoA.id, clientA);
    const repoAfterDelete = await getRepositoryBySlug(
      { username: usernameA, slug: svcSlugA, repoType: "model" },
      clientA
    );
    const storageListAfterDelete = svcVer2
      ? await clientA.storage.from("repo-files").list(`${userAId}/${svcRepoA.id}/${svcVer2.id}`)
      : { data: [] };

    const repoServiceAtomicOk =
      svcRepoA.owner_id === userAId &&
      svcVer1.version_tag === "v1.0.0" &&
      svcVer1.is_latest === true &&
      dupSlugRejected &&
      unauthCreateRejected &&
      unauthPrivateReadHidden &&
      nonOwnerPrivateLookup === null &&
      nonOwnerListPrivate.length === 0 &&
      nonOwnerUpdateRejected &&
      nonOwnerDeleteRejected &&
      ownerLookup?.repository.id === svcRepoA.id &&
      updatedRepoA.description === "Updated via service" &&
      switchedV2?.id === svcVer2?.id &&
      switchedV2?.is_latest === true &&
      latestAfterSwitch?.id === svcVer2?.id &&
      latestRowsCount === 1 &&
      crossRepoSwitchRejected &&
      !svcUpload.error &&
      !svcFileRowErr &&
      filesBeforeDelete.length === 1 &&
      deleteResult.deleted === true &&
      deleteResult.removedStorageObjects === 1 &&
      repoAfterDelete === null &&
      (storageListAfterDelete.data || []).length === 0;

    testResults.repoServiceAtomicOps = {
      passed: repoServiceAtomicOk,
      note: `initialV1=${svcVer1.version_tag}, dupSlugRejected=${dupSlugRejected}, unauthRejected=${unauthCreateRejected && unauthPrivateReadHidden}, nonOwnerBlocked=${nonOwnerUpdateRejected && nonOwnerDeleteRejected && nonOwnerPrivateLookup === null}, atomicSwitchSingleLatest=${latestRowsCount === 1 && latestAfterSwitch?.id === svcVer2?.id}, crossRepoSwitchRejected=${crossRepoSwitchRejected}, safeDeleteStorageAndDb=${deleteResult.deleted && deleteResult.removedStorageObjects === 1 && repoAfterDelete === null && (storageListAfterDelete.data || []).length === 0}`,
    };

    // Phase 3.3C: Live 3-type UI service flows (Model, Dataset, Space) + Owner vs Visitor vs Other User visibility
    const pubModelRes = await createRepository(
      {
        name: "UI Test Public Model",
        slug: `ui-model-${runId}`,
        repoType: "model",
        visibility: "public",
        task: "text-generation",
        library: "transformers",
        license: "mit",
        tags: ["arabic", "llm"],
      },
      clientA
    );
    const pubDatasetRes = await createRepository(
      {
        name: "UI Test Public Dataset",
        slug: `ui-dataset-${runId}`,
        repoType: "dataset",
        visibility: "public",
        task: "question-answering",
        library: "parquet",
        license: "apache-2.0",
        tags: ["qa"],
      },
      clientA
    );
    const pubSpaceRes = await createRepository(
      {
        name: "UI Test Public Space",
        slug: `ui-space-${runId}`,
        repoType: "space",
        visibility: "public",
        sdk: "gradio",
        license: "mit",
        tags: ["demo"],
      },
      clientA
    );

    const [
      ownerModelDetail,
      anonModelDetail,
      bModelDetail,
      anonDatasetDetail,
      anonSpaceDetail,
      ownerModelVersions,
      ownerModelLatest,
      ownerProfileRepos,
      anonProfileRepos,
      bProfileRepos,
    ] = await Promise.all([
      getRepositoryBySlug({ username: usernameA, slug: pubModelRes.repository.slug, repoType: "model" }, clientA),
      getRepositoryBySlug({ username: usernameA, slug: pubModelRes.repository.slug, repoType: "model" }, freshAnonClient),
      getRepositoryBySlug({ username: usernameA, slug: pubModelRes.repository.slug, repoType: "model" }, clientB),
      getRepositoryBySlug({ username: usernameA, slug: pubDatasetRes.repository.slug, repoType: "dataset" }, freshAnonClient),
      getRepositoryBySlug({ username: usernameA, slug: pubSpaceRes.repository.slug, repoType: "space" }, freshAnonClient),
      getRepositoryVersions(pubModelRes.repository.id, freshAnonClient),
      getLatestRepositoryVersion(pubModelRes.repository.id, freshAnonClient),
      getUserRepositories({ username: usernameA, limit: 100 }, clientA),
      getUserRepositories({ username: usernameA, limit: 100 }, freshAnonClient),
      getUserRepositories({ username: usernameA, limit: 100 }, clientB),
    ]);

    // Ensure private repo created earlier in Stage 3A is visible to Owner A in getUserRepositories but hidden from Anon & B
    const ownerSeesPriv = Boolean(privRepo && ownerProfileRepos.some((r) => r.id === privRepo.id));
    const anonSeesPriv = Boolean(privRepo && anonProfileRepos.some((r) => r.id === privRepo.id));
    const bSeesPriv = Boolean(privRepo && bProfileRepos.some((r) => r.id === privRepo.id));
    const anonPrivateDetailNull = privRepo
      ? (await getRepositoryBySlug({ username: usernameA, slug: `priv-repo-${runId}`, repoType: "model" }, freshAnonClient)) === null
      : false;
    const bPrivateDetailNull = privRepo
      ? (await getRepositoryBySlug({ username: usernameA, slug: `priv-repo-${runId}`, repoType: "model" }, clientB)) === null
      : false;

    const anonCounts = {
      model: anonProfileRepos.filter((r) => r.repo_type === "model").length,
      dataset: anonProfileRepos.filter((r) => r.repo_type === "dataset").length,
      space: anonProfileRepos.filter((r) => r.repo_type === "space").length,
    };

    await deleteRepository(pubModelRes.repository.id, clientA);
    await deleteRepository(pubDatasetRes.repository.id, clientA);
    await deleteRepository(pubSpaceRes.repository.id, clientA);

    const repoUiFlowsOk =
      ownerModelDetail?.repository.id === pubModelRes.repository.id &&
      anonModelDetail?.repository.id === pubModelRes.repository.id &&
      bModelDetail?.repository.id === pubModelRes.repository.id &&
      anonDatasetDetail?.repository.id === pubDatasetRes.repository.id &&
      anonSpaceDetail?.repository.id === pubSpaceRes.repository.id &&
      anonSpaceDetail?.repository.sdk === "gradio" &&
      ownerModelVersions.length === 1 &&
      ownerModelLatest?.version_tag === "v1.0.0" &&
      ownerSeesPriv &&
      !anonSeesPriv &&
      !bSeesPriv &&
      anonPrivateDetailNull &&
      bPrivateDetailNull &&
      anonCounts.model >= 1 &&
      anonCounts.dataset === 1 &&
      anonCounts.space === 1;

    testResults.repoUiServiceFlows = {
      passed: repoUiFlowsOk,
      note: `public3TypesVisibleToOwnerAndVisitor=${Boolean(ownerModelDetail && anonModelDetail && bModelDetail && anonDatasetDetail && anonSpaceDetail)}, profileCountsAnon=${JSON.stringify(anonCounts)}, ownerSeesPrivate=${ownerSeesPriv}, anonAndBBlockedFromPrivate=${!anonSeesPriv && !bSeesPriv && anonPrivateDetailNull && bPrivateDetailNull}`,
    };

    // Phase 3.3D-1: Live uploadRepositoryFile, getRepositoryFiles, and createRepositoryFileDownloadUrl checks
    const filesPubRes = await createRepository(
      {
        name: "Files Public Model",
        slug: `files-pub-${runId}`,
        repoType: "model",
        visibility: "public",
      },
      clientA
    );
    const filesPrivRes = await createRepository(
      {
        name: "Files Private Model",
        slug: `files-priv-${runId}`,
        repoType: "model",
        visibility: "private",
      },
      clientA
    );

    const filesPubRepo = filesPubRes.repository;
    const filesPubVer = filesPubRes.initialVersion;
    const filesPrivRepo = filesPrivRes.repository;
    const filesPrivVer = filesPrivRes.initialVersion;

    const { data: nonLatestPubVer } = await clientA
      .from("repository_versions")
      .insert({
        repository_id: filesPubRepo.id,
        created_by: userAId,
        version_tag: "v0.9.0",
        is_latest: false,
      })
      .select("id")
      .single();

    const pubReadmeV1Text = `# Public Model ${runId}`;
    const pubReadmeV2Text = `# Public Model ${runId} (updated)`;
    const pubConfigText = JSON.stringify({ hidden_size: 768, vocab_size: 32000 });
    const privWeightsText = `PRIVATE_WEIGHTS_${runId}`;

    const uploadedPubReadme = await uploadRepositoryFile(
      {
        repositoryId: filesPubRepo.id,
        versionId: filesPubVer.id,
        file: new Blob([pubReadmeV1Text], { type: "text/markdown" }),
        fileName: "README.md",
        mimeType: "text/markdown",
      },
      clientA
    );
    const uploadedPubConfig = await uploadRepositoryFile(
      {
        repositoryId: filesPubRepo.id,
        versionId: filesPubVer.id,
        file: new Blob([pubConfigText], { type: "application/json" }),
        fileName: "config.json",
        destinationFolder: "weights",
        mimeType: "application/json",
      },
      clientA
    );
    const uploadedPrivFile = await uploadRepositoryFile(
      {
        repositoryId: filesPrivRepo.id,
        versionId: filesPrivVer.id,
        file: new Blob([privWeightsText], { type: "application/octet-stream" }),
        fileName: "weights.bin",
        destinationFolder: "secret",
        mimeType: "application/octet-stream",
      },
      clientA
    );

    cleanupRepoFilesPaths.push(
      uploadedPubReadme.storage_path,
      uploadedPubConfig.storage_path,
      uploadedPrivFile.storage_path
    );

    // Overwrite existing file cleanly (upsert on repository_files + storage object)
    await uploadRepositoryFile(
      {
        repositoryId: filesPubRepo.id,
        versionId: filesPubVer.id,
        file: new Blob([pubReadmeV2Text], { type: "text/markdown" }),
        fileName: "README.md",
        mimeType: "text/markdown",
      },
      clientA
    );

    // Reject non-owner, anonymous, and non-latest version uploads
    let nonOwnerUploadRejected = false;
    try {
      await uploadRepositoryFile(
        {
          repositoryId: filesPubRepo.id,
          versionId: filesPubVer.id,
          file: new Blob(["tamper"], { type: "text/plain" }),
          fileName: "tamper.txt",
        },
        clientB
      );
    } catch {
      nonOwnerUploadRejected = true;
    }

    let anonUploadRejected = false;
    try {
      await uploadRepositoryFile(
        {
          repositoryId: filesPubRepo.id,
          versionId: filesPubVer.id,
          file: new Blob(["anon"], { type: "text/plain" }),
          fileName: "anon.txt",
        },
        freshAnonClient
      );
    } catch {
      anonUploadRejected = true;
    }

    let crossRepoVersionUploadRejected = false;
    try {
      await uploadRepositoryFile(
        {
          repositoryId: filesPubRepo.id,
          versionId: filesPrivVer.id,
          file: new Blob(["cross"], { type: "text/plain" }),
          fileName: "cross.txt",
        },
        clientA
      );
    } catch {
      crossRepoVersionUploadRejected = true;
    }

    // List files via RLS across Owner A, Non-owner B, and Anonymous Visitor
    const [
      ownerPubFiles,
      bPubFiles,
      anonPubFiles,
      ownerPrivFiles,
      bPrivFiles,
      anonPrivFiles,
    ] = await Promise.all([
      getRepositoryFiles(filesPubRepo.id, filesPubVer.id, clientA),
      getRepositoryFiles(filesPubRepo.id, filesPubVer.id, clientB),
      getRepositoryFiles(filesPubRepo.id, filesPubVer.id, freshAnonClient),
      getRepositoryFiles(filesPrivRepo.id, filesPrivVer.id, clientA),
      getRepositoryFiles(filesPrivRepo.id, filesPrivVer.id, clientB),
      getRepositoryFiles(filesPrivRepo.id, filesPrivVer.id, freshAnonClient),
    ]);

    // Public URL must remain blocked on private repo-files bucket
    const pubFilePublicUrl = clientA.storage
      .from("repo-files")
      .getPublicUrl(uploadedPubConfig.storage_path).data.publicUrl;
    const pubFilePublicFetch = pubFilePublicUrl ? await fetch(pubFilePublicUrl) : null;
    const pubFilePublicBlocked = Boolean(pubFilePublicFetch && !pubFilePublicFetch.ok);

    // Signed URL downloads on PUBLIC repo succeed for Owner A, User B, and Anon Visitor
    const [dlOwnerPub, dlBPub, dlAnonPub] = await Promise.all([
      createRepositoryFileDownloadUrl(
        { repositoryId: filesPubRepo.id, fileId: uploadedPubReadme.id },
        clientA
      ),
      createRepositoryFileDownloadUrl(
        { repositoryId: filesPubRepo.id, fileId: uploadedPubConfig.id },
        clientB
      ),
      createRepositoryFileDownloadUrl(
        { repositoryId: filesPubRepo.id, fileId: uploadedPubReadme.id },
        freshAnonClient
      ),
    ]);
    const [dlOwnerPubRes, dlBPubRes, dlAnonPubRes] = await Promise.all([
      fetch(dlOwnerPub.signedUrl),
      fetch(dlBPub.signedUrl),
      fetch(dlAnonPub.signedUrl),
    ]);
    const dlOwnerPubBody = dlOwnerPubRes.ok ? await dlOwnerPubRes.text() : "";
    const dlBPubBody = dlBPubRes.ok ? await dlBPubRes.text() : "";
    const dlAnonPubBody = dlAnonPubRes.ok ? await dlAnonPubRes.text() : "";

    // Signed URL downloads on PRIVATE repo succeed ONLY for Owner A and fail for User B & Anon Visitor
    const dlOwnerPriv = await createRepositoryFileDownloadUrl(
      { repositoryId: filesPrivRepo.id, fileId: uploadedPrivFile.id },
      clientA
    );
    const dlOwnerPrivRes = await fetch(dlOwnerPriv.signedUrl);
    const dlOwnerPrivBody = dlOwnerPrivRes.ok ? await dlOwnerPrivRes.text() : "";

    let bPrivDownloadRejected = false;
    try {
      await createRepositoryFileDownloadUrl(
        { repositoryId: filesPrivRepo.id, fileId: uploadedPrivFile.id },
        clientB
      );
    } catch {
      bPrivDownloadRejected = true;
    }

    let anonPrivDownloadRejected = false;
    try {
      await createRepositoryFileDownloadUrl(
        { repositoryId: filesPrivRepo.id, fileId: uploadedPrivFile.id },
        freshAnonClient
      );
    } catch {
      anonPrivDownloadRejected = true;
    }

    await deleteRepository(filesPubRepo.id, clientA);
    await deleteRepository(filesPrivRepo.id, clientA);

    const repoFilesFlowOk =
      uploadedPubReadme.file_path === "README.md" &&
      uploadedPubConfig.file_path === "weights/config.json" &&
      uploadedPrivFile.file_path === "secret/weights.bin" &&
      Boolean(nonLatestPubVer) &&
      nonOwnerUploadRejected &&
      anonUploadRejected &&
      crossRepoVersionUploadRejected &&
      ownerPubFiles.length === 2 &&
      bPubFiles.length === 2 &&
      anonPubFiles.length === 2 &&
      ownerPrivFiles.length === 1 &&
      bPrivFiles.length === 0 &&
      anonPrivFiles.length === 0 &&
      pubFilePublicBlocked &&
      dlOwnerPubBody === pubReadmeV2Text &&
      dlBPubBody === pubConfigText &&
      dlAnonPubBody === pubReadmeV2Text &&
      dlOwnerPrivBody === privWeightsText &&
      bPrivDownloadRejected &&
      anonPrivDownloadRejected;

    testResults.repoFileUploadBrowserDownload = {
      passed: repoFilesFlowOk,
      note: `pubUploadAndOverwrite=${dlOwnerPubBody === pubReadmeV2Text}, nestedFolder=${uploadedPubConfig.file_path === "weights/config.json"}, nonOwnerAndAnonAndCrossRepoVerBlocked=${nonOwnerUploadRejected && anonUploadRejected && crossRepoVersionUploadRejected}, pubDownloadsOk=${dlBPubBody === pubConfigText && dlAnonPubBody === pubReadmeV2Text}, privOwnerDownloadOk=${dlOwnerPrivBody === privWeightsText}, privNonOwnerAndAnonBlocked=${bPrivFiles.length === 0 && anonPrivFiles.length === 0 && bPrivDownloadRejected && anonPrivDownloadRejected}, publicUrlBlocked=${pubFilePublicBlocked}`,
    };

    // Phase 3.3D-2: Live version creation, atomic latest switching, per-version isolation, file deletion, and settings
    const mgmtRepoRes = await createRepository(
      {
        name: "Mgmt Test Model",
        slug: `mgmt-repo-${runId}`,
        repoType: "model",
        visibility: "public",
        description: "Initial description",
      },
      clientA
    );
    const mgmtRepo = mgmtRepoRes.repository;
    const mgmtV1 = mgmtRepoRes.initialVersion;

    const mgmtV1File = await uploadRepositoryFile(
      {
        repositoryId: mgmtRepo.id,
        versionId: mgmtV1.id,
        file: new Blob(["v1-artifact"], { type: "text/plain" }),
        fileName: "v1-only.txt",
        mimeType: "text/plain",
      },
      clientA
    );
    cleanupRepoFilesPaths.push(mgmtV1File.storage_path);

    // Create v1.1.0 -> must start with is_latest = false and NOT alter v1.0.0 or its files
    const mgmtV11 = await createRepositoryVersion(
      {
        repositoryId: mgmtRepo.id,
        versionTag: "v1.1.0",
        commitMessage: "Second release v1.1.0",
      },
      clientA
    );

    const latestAfterCreateV11 = await getLatestRepositoryVersion(mgmtRepo.id, clientA);

    // Duplicate & invalid version tags must be rejected; non-owner / anon version creation must be rejected
    let dupVersionRejected = false;
    try {
      await createRepositoryVersion({ repositoryId: mgmtRepo.id, versionTag: "V1.1.0" }, clientA);
    } catch {
      dupVersionRejected = true;
    }

    let invalidTagRejected = false;
    try {
      await createRepositoryVersion({ repositoryId: mgmtRepo.id, versionTag: "bad tag" }, clientA);
    } catch {
      invalidTagRejected = true;
    }

    let nonOwnerCreateVerRejected = false;
    try {
      await createRepositoryVersion({ repositoryId: mgmtRepo.id, versionTag: "v9.9.9" }, clientB);
    } catch {
      nonOwnerCreateVerRejected = true;
    }

    // Upload v1.1-only.bin into v1.1.0 and verify per-version file isolation
    const mgmtV11File = await uploadRepositoryFile(
      {
        repositoryId: mgmtRepo.id,
        versionId: mgmtV11.id,
        file: new Blob(["v11-artifact"], { type: "application/octet-stream" }),
        fileName: "v1.1-only.bin",
        destinationFolder: "release",
        mimeType: "application/octet-stream",
      },
      clientA
    );
    cleanupRepoFilesPaths.push(mgmtV11File.storage_path);

    const v1FilesBeforeSwitch = await getRepositoryFiles(mgmtRepo.id, mgmtV1.id, clientA);
    const v11FilesBeforeSwitch = await getRepositoryFiles(mgmtRepo.id, mgmtV11.id, clientA);

    // Non-owner cannot switch latest version or delete files
    let nonOwnerSwitchRejected = false;
    try {
      await switchRepositoryVersion(mgmtRepo.id, mgmtV11.id, clientB);
    } catch {
      nonOwnerSwitchRejected = true;
    }

    let nonOwnerFileDeleteRejected = false;
    try {
      await deleteRepositoryFile({ repositoryId: mgmtRepo.id, fileId: mgmtV11File.id }, clientB);
    } catch {
      nonOwnerFileDeleteRejected = true;
    }

    let anonFileDeleteRejected = false;
    try {
      await deleteRepositoryFile(
        { repositoryId: mgmtRepo.id, fileId: mgmtV11File.id },
        freshAnonClient
      );
    } catch {
      anonFileDeleteRejected = true;
    }

    // Owner switches Latest atomically to v1.1.0; v1.0.0 files remain completely intact
    const promotedV11 = await switchRepositoryVersion(mgmtRepo.id, mgmtV11.id, clientA);
    const versionsAfterSwitch = await getRepositoryVersions(mgmtRepo.id, clientA);
    const latestAfterPromoted = await getLatestRepositoryVersion(mgmtRepo.id, clientA);
    const v1FilesAfterSwitch = await getRepositoryFiles(mgmtRepo.id, mgmtV1.id, clientA);
    const v11FilesAfterSwitch = await getRepositoryFiles(mgmtRepo.id, mgmtV11.id, clientA);

    // Owner deletes v1.1-only.bin from v1.1.0 -> removes Storage object + DB row while leaving v1.0.0 untouched
    const deletedV11FileRes = await deleteRepositoryFile(
      { repositoryId: mgmtRepo.id, fileId: mgmtV11File.id, expectedVersionId: mgmtV11.id },
      clientA
    );
    const v11FilesAfterDelete = await getRepositoryFiles(mgmtRepo.id, mgmtV11.id, clientA);
    const v1FilesAfterDelete = await getRepositoryFiles(mgmtRepo.id, mgmtV1.id, clientA);
    let deletedFileSignedUrlFailed = false;
    try {
      await createRepositoryFileDownloadUrl(
        { repositoryId: mgmtRepo.id, fileId: mgmtV11File.id },
        clientA
      );
    } catch {
      deletedFileSignedUrlFailed = true;
    }

    // Verify Storage object is truly gone for v1.1-only.bin
    const v11StorageDownloadAfterDelete = await clientA.storage
      .from("repo-files")
      .download(mgmtV11File.storage_path);

    // Owner updates repository settings (visibility -> private, name, description, license, tags)
    const renamedSlug = `mgmt-renamed-${runId}`;
    const updatedMgmtRepo = await updateRepository(
      mgmtRepo.id,
      {
        name: "Mgmt Renamed Private Model",
        slug: renamedSlug,
        visibility: "private",
        description: "Updated repo settings",
        license: "apache-2.0",
        tags: ["verified", "v1.1"],
      },
      clientA
    );

    const bCannotSeeNowPrivate =
      (await getRepositoryBySlug(
        { username: usernameA, slug: renamedSlug, repoType: "model" },
        clientB
      )) === null;

    // Owner deletes entire repository and remaining Storage objects (v1-only.txt)
    const deletedMgmtRepoRes = await deleteRepository(mgmtRepo.id, clientA);
    const mgmtRepoAfterDelete = await getRepositoryBySlug(
      { username: usernameA, slug: renamedSlug, repoType: "model" },
      clientA
    );

    const repoMgmtOk =
      mgmtV11.is_latest === false &&
      latestAfterCreateV11?.id === mgmtV1.id &&
      dupVersionRejected &&
      invalidTagRejected &&
      nonOwnerCreateVerRejected &&
      v1FilesBeforeSwitch.length === 1 &&
      v1FilesBeforeSwitch[0].id === mgmtV1File.id &&
      v11FilesBeforeSwitch.length === 1 &&
      v11FilesBeforeSwitch[0].id === mgmtV11File.id &&
      nonOwnerSwitchRejected &&
      nonOwnerFileDeleteRejected &&
      anonFileDeleteRejected &&
      promotedV11.id === mgmtV11.id &&
      promotedV11.is_latest === true &&
      latestAfterPromoted?.id === mgmtV11.id &&
      versionsAfterSwitch.filter((v) => v.is_latest).length === 1 &&
      v1FilesAfterSwitch.length === 1 &&
      v11FilesAfterSwitch.length === 1 &&
      deletedV11FileRes.deleted === true &&
      v11FilesAfterDelete.length === 0 &&
      v1FilesAfterDelete.length === 1 &&
      deletedFileSignedUrlFailed &&
      Boolean(v11StorageDownloadAfterDelete.error) &&
      updatedMgmtRepo.visibility === "private" &&
      updatedMgmtRepo.slug === renamedSlug &&
      bCannotSeeNowPrivate &&
      deletedMgmtRepoRes.deleted === true &&
      deletedMgmtRepoRes.removedStorageObjects === 1 &&
      mgmtRepoAfterDelete === null;

    testResults.repoManagementAndVersionControl = {
      passed: repoMgmtOk,
      note: `createVerNonLatest=${mgmtV11.is_latest === false && latestAfterCreateV11?.id === mgmtV1.id}, dupAndInvalidRejected=${dupVersionRejected && invalidTagRejected}, perVersionIsolation=${v1FilesBeforeSwitch.length === 1 && v11FilesBeforeSwitch.length === 1}, atomicSwitchPreservesV1Files=${latestAfterPromoted?.id === mgmtV11.id && v1FilesAfterSwitch.length === 1}, fileDeleteStorageAndDb=${deletedV11FileRes.deleted && v11FilesAfterDelete.length === 0 && Boolean(v11StorageDownloadAfterDelete.error) && v1FilesAfterDelete.length === 1}, nonOwnerBlocked=${nonOwnerCreateVerRejected && nonOwnerSwitchRejected && nonOwnerFileDeleteRejected && anonFileDeleteRejected}, settingsAndRepoDelete=${bCannotSeeNowPrivate && deletedMgmtRepoRes.removedStorageObjects === 1 && mgmtRepoAfterDelete === null}`,
    };

    // Phase 3.5A: Live Likes + Nested Comments + Bookmarks Backend Foundation
    const [socialPubRes, socialPrivRes, socialPub2Res] = await Promise.all([
      createRepository(
        { name: "Social Public Model", slug: `social-pub-${runId}`, repoType: "model", visibility: "public" },
        clientA
      ),
      createRepository(
        { name: "Social Private Model", slug: `social-priv-${runId}`, repoType: "model", visibility: "private" },
        clientA
      ),
      createRepository(
        { name: "Social Second Model", slug: `social-pub2-${runId}`, repoType: "model", visibility: "public" },
        clientA
      ),
    ]);
    const socialPub = socialPubRes.repository;
    const socialPriv = socialPrivRes.repository;
    const socialPub2 = socialPub2Res.repository;

    // 1. Likes live checks
    let anonLikeRejected = false;
    try {
      await likeRepository(socialPub.id, freshAnonClient);
    } catch {
      anonLikeRejected = true;
    }

    let missingRepoLikeRejected = false;
    try {
      await likeRepository(crypto.randomUUID(), clientB);
    } catch {
      missingRepoLikeRejected = true;
    }

    let nonOwnerPrivLikeRejected = false;
    try {
      await likeRepository(socialPriv.id, clientB);
    } catch {
      nonOwnerPrivLikeRejected = true;
    }

    const aLikeRes = await likeRepository(socialPub.id, clientA);
    const bLikeRes = await likeRepository(socialPub.id, clientB);
    const bDupLikeRes = await likeRepository(socialPub.id, clientB);
    const { error: rawDupLikeErr } = await clientB.from("likes").insert({
      user_id: userBId,
      target_type: "repository",
      target_id: socialPub.id,
    });
    const dupLikeDb23505 =
      Boolean(rawDupLikeErr && "code" in rawDupLikeErr && rawDupLikeErr.code === "23505");

    // Owner likes own private repo -> must NOT appear in User B's getUserLikedRepositories(userAId)
    await likeRepository(socialPriv.id, clientA);

    const [
      likeCount2,
      bLikedTrue,
      anonLikedFalse,
      statusMapB,
      statusMapAnon,
      aLikedSeenByB,
      aLikedSeenByA,
    ] = await Promise.all([
      getRepositoryLikeCount(socialPub.id, freshAnonClient),
      isRepositoryLikedByUser(socialPub.id, clientB),
      isRepositoryLikedByUser(socialPub.id, freshAnonClient),
      getRepositoryLikeStatus([socialPub.id, socialPub2.id], clientB),
      getRepositoryLikeStatus([socialPub.id, socialPub2.id], freshAnonClient),
      getUserLikedRepositories(userAId, undefined, clientB),
      getUserLikedRepositories(userAId, undefined, clientA),
    ]);

    const bUnlikeRes = await unlikeRepository(socialPub.id, clientB);
    const bLikedAfterUnlike = await isRepositoryLikedByUser(socialPub.id, clientB);
    const aLikedStillTrue = await isRepositoryLikedByUser(socialPub.id, clientA);

    // 2. Nested Comments live checks
    let anonCommentRejected = false;
    try {
      await createComment(socialPub.id, "Anon comment", null, freshAnonClient);
    } catch {
      anonCommentRejected = true;
    }

    let nonOwnerPrivCommentRejected = false;
    try {
      await createComment(socialPriv.id, "Sneak comment", null, clientB);
    } catch {
      nonOwnerPrivCommentRejected = true;
    }

    const c1 = await createComment(socialPub.id, "Top level discussion", null, clientA);
    const r1 = await createComment(socialPub.id, "First reply from B", { parentId: c1.id }, clientB);
    const r2 = await createComment(socialPub.id, "Second-level reply from A", r1.id, clientA);
    const r3 = await createComment(socialPub.id, "Third-level reply from B", r2.id, clientB);

    // Depth > 3 MUST be rejected by trigger
    let depth4Rejected = false;
    try {
      await createComment(socialPub.id, "Depth 4 overflow", r3.id, clientA);
    } catch {
      depth4Rejected = true;
    }

    // Cross-repo parent_id MUST be rejected
    let crossRepoParentRejected = false;
    try {
      await createComment(socialPub2.id, "Cross repo reply", c1.id, clientB);
    } catch {
      crossRepoParentRejected = true;
    }

    // Private repo comment by Owner A must NOT leak to User B via getUserComments(userAId)
    const privCommentA = await createComment(socialPriv.id, "Owner private note", null, clientA);

    // Non-author A cannot update User B's comment r1
    let nonAuthorUpdateRejected = false;
    try {
      await updateComment(r1.id, "Tampered by A", clientA);
    } catch {
      nonAuthorUpdateRejected = true;
    }

    // Author B updates r1 -> sets is_edited = true
    const r1Updated = await updateComment(r1.id, "Edited reply from B", clientB);

    const [repoCommentsPage, c1RepliesPage, r1RepliesPage, bCommentsList, aCommentsSeenByB] =
      await Promise.all([
        getRepositoryComments(socialPub.id, { limit: 10, offset: 0 }, freshAnonClient),
        getCommentReplies(c1.id, { limit: 10, offset: 0 }, freshAnonClient),
        getCommentReplies(r1.id, { limit: 10, offset: 0 }, freshAnonClient),
        getUserComments(userBId, { limit: 20, offset: 0 }, freshAnonClient),
        getUserComments(userAId, { limit: 20, offset: 0 }, clientB),
      ]);

    // Non-author / non-repo-owner cannot delete A's comment c1; repo owner A can moderate/delete r3
    let nonAuthorDeleteRejected = false;
    try {
      await deleteComment(c1.id, clientB);
    } catch {
      nonAuthorDeleteRejected = true;
    }
    const ownerModDeleteR3 = await deleteComment(r3.id, clientA);
    const authorDeleteR1 = await deleteComment(r1.id, clientB); // cascades r2
    const c1RepliesAfterDelete = await getCommentReplies(c1.id, undefined, freshAnonClient);

    // 3. Bookmarks live checks
    let anonBookmarkRejected = false;
    try {
      await bookmarkRepository(socialPub.id, "anon", freshAnonClient);
    } catch {
      anonBookmarkRejected = true;
    }

    let nonOwnerPrivBookmarkRejected = false;
    try {
      await bookmarkRepository(socialPriv.id, "private sneak", clientB);
    } catch {
      nonOwnerPrivBookmarkRejected = true;
    }

    // Also verify raw RLS rejects bookmarking another user's private repo directly
    const { error: rawPrivBookmarkErr } = await clientB.from("bookmarks").insert({
      user_id: userBId,
      repository_id: socialPriv.id,
      resource_type: "model",
    });

    const bRepoBm = await bookmarkRepository(socialPub.id, "Saved model", clientB);
    const bRepoBmDup = await bookmarkRepository(socialPub.id, "Dup", clientB);
    const { error: rawDupBookmarkErr } = await clientB.from("bookmarks").insert({
      user_id: userBId,
      repository_id: socialPub.id,
      resource_type: "model",
    });
    const dupBookmarkDb23505 =
      Boolean(rawDupBookmarkErr && "code" in rawDupBookmarkErr && rawDupBookmarkErr.code === "23505");

    const bHubBm = await bookmarkHubResource(
      { hubResourceId: "Qwen/Qwen2.5-72B-Instruct", resourceType: "model", notes: "Chat base" },
      clientB
    );
    const updatedBmNotes = bRepoBm.bookmark
      ? await updateBookmarkNotes(bRepoBm.bookmark.id, "Updated note", clientB)
      : null;

    const [
      bIsBmTrue,
      bBmStatusMap,
      bAllBookmarks,
      bRepoOnlyBookmarks,
      aIsolatedBookmarks,
    ] = await Promise.all([
      isRepositoryBookmarkedByUser(socialPub.id, clientB),
      getRepositoryBookmarkStatus([socialPub.id, socialPub2.id], clientB),
      getUserBookmarks(undefined, clientB),
      getUserBookmarks({ targetKind: "repository", resourceType: "model" }, clientB),
      getUserBookmarks(undefined, clientA),
    ]);

    const bUnbmRepo = await unbookmarkRepository(socialPub.id, clientB);
    const bUnbmHub = await unbookmarkHubResource(
      { hubResourceId: "Qwen/Qwen2.5-72B-Instruct", resourceType: "model" },
      clientB
    );
    const bIsBmFalse = await isRepositoryBookmarkedByUser(socialPub.id, clientB);

    await deleteRepository(socialPub.id, clientA);
    await deleteRepository(socialPriv.id, clientA);
    await deleteRepository(socialPub2.id, clientA);

    const socialFoundationOk =
      anonLikeRejected &&
      missingRepoLikeRejected &&
      nonOwnerPrivLikeRejected &&
      aLikeRes.liked &&
      bLikeRes.liked &&
      bDupLikeRes.alreadyLiked === true &&
      dupLikeDb23505 &&
      likeCount2 === 2 &&
      bLikedTrue &&
      !anonLikedFalse &&
      statusMapB[socialPub.id]?.liked === true &&
      statusMapB[socialPub.id]?.likesCount === 2 &&
      statusMapAnon[socialPub.id]?.liked === false &&
      aLikedSeenByB.length === 1 &&
      aLikedSeenByA.length === 2 &&
      bUnlikeRes.removed === true &&
      bUnlikeRes.likesCount === 1 &&
      !bLikedAfterUnlike &&
      aLikedStillTrue &&
      anonCommentRejected &&
      nonOwnerPrivCommentRejected &&
      depth4Rejected &&
      crossRepoParentRejected &&
      nonAuthorUpdateRejected &&
      r1Updated.is_edited === true &&
      r1Updated.body === "Edited reply from B" &&
      repoCommentsPage.totalCount === 1 &&
      repoCommentsPage.comments[0]?.replyCount === 1 &&
      c1RepliesPage.comments[0]?.id === r1.id &&
      r1RepliesPage.comments[0]?.id === r2.id &&
      bCommentsList.some((c) => c.id === r1.id) &&
      !aCommentsSeenByB.some((c) => c.id === privCommentA.id) &&
      nonAuthorDeleteRejected &&
      ownerModDeleteR3.deleted &&
      authorDeleteR1.deleted &&
      c1RepliesAfterDelete.totalCount === 0 &&
      anonBookmarkRejected &&
      nonOwnerPrivBookmarkRejected &&
      Boolean(rawPrivBookmarkErr) &&
      bRepoBm.bookmarked &&
      bRepoBmDup.alreadyBookmarked === true &&
      dupBookmarkDb23505 &&
      bHubBm.bookmarked &&
      updatedBmNotes?.notes === "Updated note" &&
      bIsBmTrue &&
      bBmStatusMap[socialPub.id] === true &&
      bBmStatusMap[socialPub2.id] === false &&
      bAllBookmarks.totalCount === 2 &&
      bRepoOnlyBookmarks.totalCount === 1 &&
      aIsolatedBookmarks.totalCount === 0 &&
      bUnbmRepo.removed === true &&
      bUnbmHub.removed === true &&
      !bIsBmFalse;

    testResults.socialInteractionFoundation = {
      passed: socialFoundationOk,
      note: `likesTriggerAnd23505=${likeCount2 === 2 && dupLikeDb23505 && bUnlikeRes.likesCount === 1 && aLikedStillTrue}, nestedCommentsDepthAndRls=${depth4Rejected && crossRepoParentRejected && r1Updated.is_edited && !aCommentsSeenByB.some((c) => c.id === privCommentA.id) && c1RepliesAfterDelete.totalCount === 0}, bookmarksRepoAndHubIsolation=${Boolean(rawPrivBookmarkErr) && dupBookmarkDb23505 && bAllBookmarks.totalCount === 2 && aIsolatedBookmarks.totalCount === 0 && !bIsBmFalse}`,
    };

    // Phase 3.5B: Live Likes UI Service Integration (getPublicRepositories + batch hydration + multi-user persistence)
    const [uiPubModelRes, uiPrivModelRes] = await Promise.all([
      createRepository(
        {
          name: `UI Likes Public ${runId}`,
          slug: `ui-likes-pub-${runId}`,
          repoType: "model",
          visibility: "public",
          task: "text-generation",
        },
        clientA
      ),
      createRepository(
        {
          name: `UI Likes Private ${runId}`,
          slug: `ui-likes-priv-${runId}`,
          repoType: "model",
          visibility: "private",
          task: "text-generation",
        },
        clientA
      ),
    ]);
    const uiPubRepo = uiPubModelRes.repository;
    const uiPrivRepo = uiPrivModelRes.repository;

    const pubSearchRes = await getPublicRepositories(
      { repoType: "model", search: `ui-likes-`, sortBy: "likes", limit: 20 },
      freshAnonClient
    );
    const pubListIncludesPublicOnly =
      pubSearchRes.items.some((item) => item.repository.id === uiPubRepo.id) &&
      !pubSearchRes.items.some((item) => item.repository.id === uiPrivRepo.id);

    const aUiLike = await likeRepository(uiPubRepo.id, clientA);
    const [batchA, batchB, batchGuest, countAfterLike] = await Promise.all([
      getRepositoryLikeStatus([uiPubRepo.id], clientA),
      getRepositoryLikeStatus([uiPubRepo.id], clientB),
      getRepositoryLikeStatus([uiPubRepo.id], freshAnonClient),
      getRepositoryLikeCount(uiPubRepo.id, freshAnonClient),
    ]);

    const aUiUnlike = await unlikeRepository(uiPubRepo.id, clientA);
    const [batchAAfterUnlike, batchBAfterUnlike] = await Promise.all([
      getRepositoryLikeStatus([uiPubRepo.id], clientA),
      getRepositoryLikeStatus([uiPubRepo.id], clientB),
    ]);

    await deleteRepository(uiPubRepo.id, clientA);
    await deleteRepository(uiPrivRepo.id, clientA);

    const likesUiOk =
      pubListIncludesPublicOnly &&
      aUiLike.liked === true &&
      aUiLike.likesCount === 1 &&
      batchA[uiPubRepo.id]?.liked === true &&
      batchA[uiPubRepo.id]?.likesCount === 1 &&
      batchB[uiPubRepo.id]?.liked === false &&
      batchB[uiPubRepo.id]?.likesCount === 1 &&
      batchGuest[uiPubRepo.id]?.liked === false &&
      batchGuest[uiPubRepo.id]?.likesCount === 1 &&
      countAfterLike === 1 &&
      aUiUnlike.liked === false &&
      aUiUnlike.likesCount === 0 &&
      batchAAfterUnlike[uiPubRepo.id]?.liked === false &&
      batchAAfterUnlike[uiPubRepo.id]?.likesCount === 0 &&
      batchBAfterUnlike[uiPubRepo.id]?.liked === false &&
      batchBAfterUnlike[uiPubRepo.id]?.likesCount === 0;

    testResults.likesUiServiceIntegration = {
      passed: likesUiOk,
      note: `publicListingExcludesPrivate=${pubListIncludesPublicOnly}, persistForUserA=${batchA[uiPubRepo.id]?.liked === true && batchA[uiPubRepo.id]?.likesCount === 1}, userBAndGuestSeeCount1LikedFalse=${batchB[uiPubRepo.id]?.liked === false && batchGuest[uiPubRepo.id]?.liked === false && countAfterLike === 1}, unlikeResetsTo0=${batchAAfterUnlike[uiPubRepo.id]?.likesCount === 0 && batchBAfterUnlike[uiPubRepo.id]?.likesCount === 0}`,
    };
  } catch (err) {
    stage3FatalError = redactPreflightSecrets(
      err instanceof Error ? `${err.message}` : String(err)
    );
  } finally {
    for (const p of cleanupAvatarPaths) {
      await adminClient.storage.from("avatars").remove([p]).catch(() => {});
    }
    for (const p of cleanupRepoFilesPaths) {
      await adminClient.storage.from("repo-files").remove([p]).catch(() => {});
    }
    if (signupUserId) {
      await adminClient.auth.admin.deleteUser(signupUserId).catch(() => {});
    }
    if (userAId) {
      await adminClient.auth.admin.deleteUser(userAId).catch(() => {});
    }
    if (userBId) {
      await adminClient.auth.admin.deleteUser(userBId).catch(() => {});
    }
  }

  const requiredChecks = [
    "healthEndpoint",
    "publicConfigEndpoint",
    "unauthorizedApiRejection",
    "anonymousRlsRejection",
    "unconfirmedLoginBlocked",
    "emailConfirmationTokenFlow",
    "signInSignOutAndBackendMe",
    "sessionPersistenceAndRefresh",
    "autoProfileCreation",
    "editNameAndBio",
    "avatarUploadUpdateDelete",
    "passwordRecoveryAndUpdate",
    "twoUserRlsIsolation",
    "repoStorageFoundation",
    "repoServiceAtomicOps",
    "repoUiServiceFlows",
    "repoFileUploadBrowserDownload",
    "repoManagementAndVersionControl",
    "socialInteractionFoundation",
    "likesUiServiceIntegration",
  ];
  const allCorePassed = !stage3FatalError && requiredChecks.every((k) => testResults[k]?.passed === true);

  writeStage3({
    ok: allCorePassed,
    projectRef,
    authConfig,
    testResults,
    error: stage3FatalError,
    notExecutedInSandbox: [
      "Actual email inbox delivery check (requires real mailbox access / custom SMTP; built-in Supabase mailer is rate-limited at 2 emails/hour)",
      "Interactive headless Chromium DOM click-through (Playwright/Chromium binary not installed in container)",
      "Google OAuth sign-in (intentionally left disabled because GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not configured)",
      "DELETE /api/account via SUPABASE_SECRET_KEY (kept out of Frontend and .env; returns 501 safely when unset)",
    ],
  });
}
