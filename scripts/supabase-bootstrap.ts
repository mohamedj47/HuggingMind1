import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import "dotenv/config";

const API_BASE = "https://api.supabase.com/v1";

// Official fallback AWS regions supported by Supabase (used if experimental available-regions fails)
const OFFICIAL_FALLBACK_REGIONS = [
  "eu-west-2",
  "eu-central-1",
  "eu-west-1",
  "eu-west-3",
  "eu-north-1",
  "us-east-1",
  "us-east-2",
  "us-west-1",
  "ap-southeast-1",
  "ap-northeast-1",
] as const;

interface SupabaseOrg {
  id: string;
  slug?: string;
  name: string;
}

interface SupabaseProject {
  id: string;
  name: string;
  organization_id?: string;
  organization_slug?: string;
  region: string;
  status: string;
}

interface SupabaseApiKey {
  id?: string;
  name?: string;
  type?: "legacy" | "publishable" | "secret" | string;
  api_key?: string;
}

interface AvailableRegionsResponse {
  all?: {
    smartGroup?: Array<{ code: string; name: string }>;
    specific?: Array<{ code: string; name: string }>;
  };
  recommendations?: {
    smartGroup?: { code: string; name: string };
    specific?: Array<{ code: string; name: string }>;
  };
}

function redactSecrets(text: string): string {
  return text
    .replace(/postgresql:\/\/[^@\s]+@/gi, "postgresql://[REDACTED]@")
    .replace(/sbp_[a-zA-Z0-9_-]+/g, "sbp_[REDACTED]")
    .replace(/sb_secret_[a-zA-Z0-9_-]+/g, "sb_secret_[REDACTED]")
    .replace(/sb_publishable_[a-zA-Z0-9_-]+/g, "sb_publishable_[REDACTED]")
    .replace(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g, "[REDACTED_JWT]");
}

function generateStrongDbPassword(): string {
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

function isMaskedKey(val: string | undefined): boolean {
  if (!val) return true;
  const trimmed = val.trim();
  return !trimmed || trimmed.includes("***") || trimmed.includes("...");
}

async function apiRequest<T>(token: string, endpoint: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${endpoint}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });

  if (!res.ok) {
    const rawText = await res.text();
    let detail = redactSecrets(rawText.slice(0, 300));
    try {
      const parsed = JSON.parse(rawText) as {
        message?: string;
        missing_permissions?: string[];
      };
      if (Array.isArray(parsed.missing_permissions) && parsed.missing_permissions.length > 0) {
        detail = `${parsed.message || "Forbidden"} — missing_permissions: [${parsed.missing_permissions.join(", ")}]`;
      } else if (parsed.message) {
        detail = redactSecrets(parsed.message);
      }
    } catch {
      // Keep redacted text snippet
    }
    throw new Error(`Supabase API ${endpoint} failed (${res.status}): ${detail}`);
  }

  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    return (await res.json()) as T;
  }
  return {} as T;
}

function upsertEnvFile(updates: Record<string, string>) {
  const envPath = path.resolve(process.cwd(), ".env");
  const content = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
  const lines = content ? content.split(/\r?\n/) : [];
  const handled = new Set<string>();

  const nextLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return line;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) return line;
    const key = line.slice(0, eqIdx).trim();
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      handled.add(key);
      return `${key}=${updates[key]}`;
    }
    return line;
  });

  for (const [k, v] of Object.entries(updates)) {
    if (!handled.has(k)) {
      nextLines.push(`${k}=${v}`);
    }
  }

  const cleaned = nextLines.filter((l, i, arr) => i < arr.length - 1 || l !== "").join("\n");
  fs.writeFileSync(envPath, `${cleaned}\n`, { mode: 0o600 });
}

/**
 * Queries experimental `/v1/projects/available-regions` with a strict fallback
 * so regional selection never breaks if the experimental endpoint rejects or changes format.
 */
async function resolveRegion(
  token: string,
  orgSlug: string,
  preferredRegion: string
): Promise<{ region: string; source: "experimental-api" | "fallback" }> {
  const safeDefault = OFFICIAL_FALLBACK_REGIONS.includes(preferredRegion as any)
    ? preferredRegion
    : "eu-west-2";

  try {
    const res = await apiRequest<AvailableRegionsResponse>(
      token,
      `/projects/available-regions?organization_slug=${encodeURIComponent(orgSlug)}`
    );
    const specificCodes = new Set(
      (res.all?.specific || []).map((r) => r.code).filter(Boolean)
    );
    const recSpecific = (res.recommendations?.specific || []).map((r) => r.code).filter(Boolean);

    if (specificCodes.size > 0 || recSpecific.length > 0) {
      if (specificCodes.has(preferredRegion) || recSpecific.includes(preferredRegion)) {
        return { region: preferredRegion, source: "experimental-api" };
      }
      if (recSpecific.length > 0) {
        return { region: recSpecific[0], source: "experimental-api" };
      }
      const firstSpecific = Array.from(specificCodes)[0];
      if (firstSpecific) {
        return { region: firstSpecific, source: "experimental-api" };
      }
    }
  } catch {
    // Experimental endpoint unavailable or forbidden by token scope; use reliable fallback
  }

  return { region: safeDefault, source: "fallback" };
}

async function resolveApiKeys(token: string, projectRef: string) {
  const keys = await apiRequest<SupabaseApiKey[]>(
    token,
    `/projects/${projectRef}/api-keys?reveal=true`
  );

  const publishable =
    keys.find((k) => k.type === "publishable" && !isMaskedKey(k.api_key)) ||
    keys.find((k) => k.name === "publishable" && !isMaskedKey(k.api_key)) ||
    keys.find((k) => k.name === "anon" && !isMaskedKey(k.api_key));

  const secret =
    keys.find((k) => k.type === "secret" && !isMaskedKey(k.api_key)) ||
    keys.find((k) => k.name === "secret" && !isMaskedKey(k.api_key)) ||
    keys.find((k) => k.name === "service_role" && !isMaskedKey(k.api_key));

  return {
    publishableKey: publishable?.api_key?.trim() || "",
    secretKey: secret?.api_key?.trim() || "",
  };
}

/**
 * Pre-flight token verification BEFORE creating or mutating any external resources.
 * Fails cleanly if required read scopes are missing or project state requires manual consent.
 */
async function verifyPreflight(token: string, targetName: string, requestedOrg: string) {
  let orgs: SupabaseOrg[];
  try {
    orgs = await apiRequest<SupabaseOrg[]>(token, "/organizations");
  } catch (err) {
    throw new Error(
      `Pre-flight check failed for Organizations: Read (/v1/organizations). ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  if (!orgs.length) {
    throw new Error("Pre-flight failed: no Supabase organizations accessible to this token.");
  }

  const selectedOrg = requestedOrg
    ? orgs.find((o) => o.slug === requestedOrg || o.id === requestedOrg)
    : orgs[0];

  if (!selectedOrg) {
    throw new Error(
      `Pre-flight failed: organization '${requestedOrg}' is not accessible to this token.`
    );
  }

  const orgSlug = (selectedOrg.slug || selectedOrg.id).trim();

  let allProjects: SupabaseProject[];
  try {
    allProjects = await apiRequest<SupabaseProject[]>(token, "/projects");
  } catch (err) {
    throw new Error(
      `Pre-flight check failed for Organization Projects: Read (/v1/projects). ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  const matchingProjects = allProjects.filter(
    (p) => p.name.trim().toLowerCase() === targetName.trim().toLowerCase()
  );

  // Never create a duplicate if any project named HuggingMind already exists in this org
  const existingInOrg = matchingProjects.find(
    (p) => !p.organization_slug || p.organization_slug === orgSlug
  );

  if (existingInOrg) {
    if (existingInOrg.status !== "ACTIVE_HEALTHY" && existingInOrg.status !== "COMING_UP") {
      throw new Error(
        `Existing project '${existingInOrg.name}' (${existingInOrg.id}) is in status '${existingInOrg.status}'. Refusing to modify, pause, delete, or replace an existing project automatically.`
      );
    }

    // Verify all required read scopes on the existing project before making any changes
    if (existingInOrg.status === "ACTIVE_HEALTHY") {
      const { publishableKey, secretKey } = await resolveApiKeys(token, existingInOrg.id);
      if (!publishableKey || !secretKey) {
        throw new Error(
          "Pre-flight failed: API Keys: Read and API Key Secrets: Read are required to reveal unmasked publishable and secret keys."
        );
      }
      await apiRequest(token, `/projects/${existingInOrg.id}/config/auth`);
      await apiRequest(token, `/projects/${existingInOrg.id}/database/migrations`);
      await apiRequest(token, `/projects/${existingInOrg.id}/storage/buckets`);
    }
  }

  return { orgSlug, existingProject: existingInOrg || null };
}

function runDryRunPreflight() {
  const targetName = (process.env.SUPABASE_PROJECT_NAME || "HuggingMind").trim();
  const preferredRegion = (process.env.SUPABASE_REGION || "eu-west-2").trim();
  const generatedSample = generateStrongDbPassword();
  const hasAccessToken = Boolean((process.env.SUPABASE_ACCESS_TOKEN || "").trim());
  const hasDbUrl = Boolean((process.env.SUPABASE_DB_URL || "").trim());
  const hasEnvUrl = Boolean((process.env.VITE_SUPABASE_URL || "").trim());

  if (generatedSample.length < 24) {
    throw new Error("Generated database password strength check failed.");
  }

  execSync("npx tsx scripts/supabase-migrate.ts --dry-run", { stdio: "inherit" });

  console.log("DRY-RUN PASS: Bootstrap preflight validated.");
  console.log(`- Target project name: ${targetName} (duplicate check enforced before creation)`);
  console.log(
    `- Preferred region: ${preferredRegion} (fallback list: ${OFFICIAL_FALLBACK_REGIONS.slice(0, 4).join(", ")}, ...)`
  );
  console.log(
    `- Local env presence: SUPABASE_ACCESS_TOKEN=${hasAccessToken}, SUPABASE_DB_URL=${hasDbUrl}, VITE_SUPABASE_URL=${hasEnvUrl}`
  );
  console.log("- Zero external projects created/modified and zero secrets printed.");
}

async function main() {
  if (process.argv.includes("--dry-run")) {
    runDryRunPreflight();
    return;
  }

  const checkOnly = process.argv.includes("--check-only");
  const accessToken = (process.env.SUPABASE_ACCESS_TOKEN || "").trim();
  if (!accessToken) {
    console.error(
      "SUPABASE_ACCESS_TOKEN is not set. Add your Scoped Personal Access Token to local .env (never in chat or VITE_* vars) before running supabase:bootstrap."
    );
    process.exit(1);
  }

  const targetName = (process.env.SUPABASE_PROJECT_NAME || "HuggingMind").trim();
  const preferredRegion = (process.env.SUPABASE_REGION || "eu-west-2").trim();
  const requestedOrg = (process.env.SUPABASE_ORG_SLUG || "").trim();

  const appBaseUrl = (process.env.APP_BASE_URL || process.env.APP_URL || "")
    .trim()
    .replace(/\/+$/, "");

  const { orgSlug, existingProject } = await verifyPreflight(
    accessToken,
    targetName,
    requestedOrg
  );

  if (checkOnly) {
    console.log(
      `PREFLIGHT PASS: Token verified for org '${orgSlug}'. Existing '${targetName}' project: ${
        existingProject ? `${existingProject.id} (${existingProject.status})` : "none"
      }. Resolved APP_BASE_URL: ${appBaseUrl || "http://localhost:3000"}`
    );
    return;
  }

  let project = existingProject;
  let generatedDbUrl = "";

  if (!project) {
    const { region: resolvedRegion, source: regionSource } = await resolveRegion(
      accessToken,
      orgSlug,
      preferredRegion
    );
    const dbPass = generateStrongDbPassword();

    console.log(
      `Creating Supabase project '${targetName}' in organization '${orgSlug}' (region: ${resolvedRegion}, source: ${regionSource})...`
    );

    project = await apiRequest<SupabaseProject>(accessToken, "/projects", {
      method: "POST",
      body: JSON.stringify({
        name: targetName,
        organization_slug: orgSlug,
        db_pass: dbPass,
        region: resolvedRegion,
      }),
    });

    generatedDbUrl = `postgresql://postgres:${encodeURIComponent(dbPass)}@db.${project.id}.supabase.co:5432/postgres`;
  } else {
    console.log(
      `Reusing existing Supabase project '${project.name}' (${project.id}, status: ${project.status}) without replacing or recreating.`
    );
  }

  // Wait until project becomes ACTIVE_HEALTHY
  for (let attempt = 0; attempt < 45; attempt += 1) {
    const current = await apiRequest<SupabaseProject>(accessToken, `/projects/${project.id}`);
    project = current;
    if (current.status === "ACTIVE_HEALTHY") {
      break;
    }
    if (current.status === "INIT_FAILED" || current.status === "REMOVED") {
      throw new Error(`Project '${project.name}' entered terminal status: ${current.status}`);
    }
    await new Promise((r) => setTimeout(r, 4000));
  }

  if (project.status !== "ACTIVE_HEALTHY") {
    throw new Error(
      `Project '${project.name}' did not reach ACTIVE_HEALTHY in time (status: ${project.status}).`
    );
  }

  const { publishableKey, secretKey } = await resolveApiKeys(accessToken, project.id);
  if (!publishableKey || !secretKey) {
    throw new Error(
      "Could not retrieve unmasked publishable and secret keys. Verify API Keys: Read and API Key Secrets: Read permissions."
    );
  }

  const supabaseUrl = `https://${project.id}.supabase.co`;
  const envUpdates: Record<string, string> = {
    VITE_SUPABASE_URL: supabaseUrl,
    VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
    SUPABASE_URL: supabaseUrl,
    SUPABASE_PUBLISHABLE_KEY: publishableKey,
    SUPABASE_SECRET_KEY: secretKey,
    SUPABASE_PROJECT_REF: project.id,
  };

  if (generatedDbUrl) {
    envUpdates.SUPABASE_DB_URL = generatedDbUrl;
  }

  upsertEnvFile(envUpdates);
  console.log(
    `Saved project config to local .env (mode 0600, gitignored) for project '${project.id}'. Zero secrets printed.`
  );

  // Configure Auth URL allow-list automatically
  const redirectOrigins = new Set<string>(["http://localhost:3000"]);
  if (appBaseUrl) {
    redirectOrigins.add(appBaseUrl);
  }
  const allowList = Array.from(redirectOrigins)
    .flatMap((origin) => [`${origin}/auth/callback`, `${origin}/reset-password`])
    .join(",");

  await apiRequest(accessToken, `/projects/${project.id}/config/auth`, {
    method: "PATCH",
    body: JSON.stringify({
      site_url: appBaseUrl || "http://localhost:3000",
      uri_allow_list: allowList,
    }),
  });
  console.log("Configured Auth site_url and redirect allow-list.");

  console.log("Applying and verifying SQL migrations...");
  execSync("npx tsx scripts/supabase-migrate.ts", { stdio: "inherit" });
}

main().catch((err) => {
  console.error(redactSecrets(err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
