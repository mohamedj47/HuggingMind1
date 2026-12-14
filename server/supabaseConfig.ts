export interface SupabaseGetResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  message?: string;
  missingPermissions?: string[];
}

export interface ResendSmtpReadiness {
  configured: boolean;
  provider: "resend-custom-smtp" | "supabase-builtin-rate-limited";
  smtpHost: string;
  smtpPort: string;
  smtpUser: string;
  senderName: string;
  maxFrequencySeconds: number;
  hasApiKeyOrPass: boolean;
  hasSenderEmail: boolean;
  missingSecretKeys: string[];
}

export const DEFAULT_SUPABASE_PROJECT_REF = "kkjsacxhdliizgxqovks";

export interface SupabaseAccessTokenDiagnostics {
  present: boolean;
  nonEmpty: boolean;
  source: "process.env" | "missing";
}

/**
 * Safely reports whether SUPABASE_ACCESS_TOKEN exists and is non-empty in process.env
 * without ever exposing its value, length, prefix, or character content.
 */
export function getSupabaseAccessTokenDiagnostics(): SupabaseAccessTokenDiagnostics {
  const present = Object.prototype.hasOwnProperty.call(process.env, "SUPABASE_ACCESS_TOKEN");
  const raw = process.env.SUPABASE_ACCESS_TOKEN;
  const nonEmpty = typeof raw === "string" && raw.trim().length > 0;
  return {
    present,
    nonEmpty,
    source: nonEmpty ? "process.env" : "missing",
  };
}

export function isProductionRuntime(): boolean {
  return (
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL === "1" ||
    Boolean(process.env.VERCEL_ENV)
  );
}

export function isServerlessRuntime(): boolean {
  return Boolean(
    process.env.VERCEL === "1" ||
      process.env.VERCEL_ENV ||
      process.env.AWS_LAMBDA_FUNCTION_NAME
  );
}

export function isSecretLikeSupabaseKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("sb_secret_") || trimmed.startsWith("sbp_")) return true;
  const parts = trimmed.split(".");
  if (parts.length === 3) {
    try {
      const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
      const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
      const payload = JSON.parse(Buffer.from(padded, "base64").toString("utf8")) as {
        role?: string;
      };
      if (payload?.role === "service_role") return true;
    } catch {
      // ignore non-JWT keys
    }
  }
  return false;
}

export function redactPreflightSecrets(text: string): string {
  return text
    .replace(/postgresql:\/\/[^@\s]+@/gi, "postgresql://[REDACTED]@")
    .replace(/sbp_[a-zA-Z0-9_-]+/g, "sbp_[REDACTED]")
    .replace(/sb_secret_[a-zA-Z0-9_-]+/g, "sb_secret_[REDACTED]")
    .replace(/sb_publishable_[a-zA-Z0-9_-]+/g, "sb_publishable_[REDACTED]")
    .replace(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g, "[REDACTED_JWT]");
}

export async function supabaseReadOnlyGet<T>(
  accessToken: string,
  endpoint: string
): Promise<SupabaseGetResult<T>> {
  if (!endpoint.startsWith("/")) {
    throw new Error("Invalid read-only Supabase Management API path.");
  }

  const res = await fetch(`https://api.supabase.com/v1${endpoint}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(10_000),
  });

  if (res.ok) {
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data };
  }

  const raw = await res.text();
  let message = redactPreflightSecrets(raw.slice(0, 220));
  let missingPermissions: string[] = [];
  try {
    const parsed = JSON.parse(raw) as { message?: string; missing_permissions?: string[] };
    if (parsed.message) message = redactPreflightSecrets(parsed.message);
    if (Array.isArray(parsed.missing_permissions)) {
      missingPermissions = parsed.missing_permissions.map((p) => redactPreflightSecrets(String(p)));
    }
  } catch {
    // Keep redacted plain snippet
  }

  return { ok: false, status: res.status, message, missingPermissions };
}

export function getResendSmtpReadiness(): ResendSmtpReadiness {
  const apiKeyOrPass = (process.env.SMTP_PASS || process.env.RESEND_API_KEY || "").trim();
  const senderEmail = (process.env.SMTP_SENDER_EMAIL || "").trim();
  const smtpHost = (process.env.SMTP_HOST || "smtp.resend.com").trim();
  const smtpPort = (process.env.SMTP_PORT || "465").trim();
  const smtpUser = (process.env.SMTP_USER || "resend").trim();
  const senderName = (process.env.SMTP_SENDER_NAME || "HuggingMind").trim();
  const rawFreq = Number(process.env.SMTP_MAX_FREQUENCY || 60);
  const maxFrequencySeconds =
    Number.isFinite(rawFreq) && rawFreq >= 10 ? Math.floor(rawFreq) : 60;

  const missingSecretKeys: string[] = [];
  if (!apiKeyOrPass) missingSecretKeys.push("RESEND_API_KEY (or SMTP_PASS)");
  if (!senderEmail) missingSecretKeys.push("SMTP_SENDER_EMAIL");

  const configured = missingSecretKeys.length === 0;
  return {
    configured,
    provider: configured ? "resend-custom-smtp" : "supabase-builtin-rate-limited",
    smtpHost,
    smtpPort,
    smtpUser,
    senderName,
    maxFrequencySeconds,
    hasApiKeyOrPass: Boolean(apiKeyOrPass),
    hasSenderEmail: Boolean(senderEmail),
    missingSecretKeys,
  };
}

export function buildSupabaseResendSmtpAuthPatch(): {
  smtp_admin_email: string;
  smtp_host: string;
  smtp_port: string;
  smtp_user: string;
  smtp_pass: string;
  smtp_sender_name: string;
  smtp_max_frequency: number;
} {
  const readiness = getResendSmtpReadiness();
  if (!readiness.configured) {
    throw new Error(
      `Resend Custom SMTP secrets are missing: ${readiness.missingSecretKeys.join(", ")}`
    );
  }
  return {
    smtp_admin_email: (process.env.SMTP_SENDER_EMAIL || "").trim(),
    smtp_host: readiness.smtpHost,
    smtp_port: readiness.smtpPort,
    smtp_user: readiness.smtpUser,
    smtp_pass: (process.env.SMTP_PASS || process.env.RESEND_API_KEY || "").trim(),
    smtp_sender_name: readiness.senderName,
    smtp_max_frequency: readiness.maxFrequencySeconds,
  };
}

let hydrationPromise: Promise<void> | null = null;

/**
 * Lazily hydrates public Supabase URL & publishable key into memory if they are missing
 * from process.env and SUPABASE_ACCESS_TOKEN is available. Safe for Serverless cold starts
 * (no import-time side effects, runs at most once per warm runtime).
 */
export async function ensurePublicSupabaseConfigHydrated(): Promise<void> {
  const existingUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").trim();
  const existingPub = (
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    ""
  ).trim();

  if (existingUrl && existingPub && !isSecretLikeSupabaseKey(existingPub)) {
    if (!process.env.VITE_SUPABASE_URL) process.env.VITE_SUPABASE_URL = existingUrl;
    if (!process.env.VITE_SUPABASE_PUBLISHABLE_KEY) {
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY = existingPub;
    }
    return;
  }

  if (hydrationPromise) {
    return hydrationPromise;
  }

  hydrationPromise = (async () => {
    const projectRef = (
      process.env.SUPABASE_PROJECT_REF || DEFAULT_SUPABASE_PROJECT_REF
    ).trim();
    const accessToken = (process.env.SUPABASE_ACCESS_TOKEN || "").trim();
    if (!accessToken || !projectRef) return;

    try {
      const keysRes = await supabaseReadOnlyGet<
        Array<{ type?: string; name?: string; api_key?: string }>
      >(accessToken, `/projects/${projectRef}/api-keys?reveal=true`);
      if (!keysRes.ok || !keysRes.data) return;

      const pubKey = keysRes.data
        .find(
          (k) =>
            (k.type === "publishable" || k.name === "publishable" || k.name === "anon") &&
            Boolean(k.api_key && !k.api_key.includes("***") && !k.api_key.includes("..."))
        )
        ?.api_key?.trim();

      if (pubKey && !isSecretLikeSupabaseKey(pubKey)) {
        process.env.VITE_SUPABASE_URL = `https://${projectRef}.supabase.co`;
        process.env.VITE_SUPABASE_PUBLISHABLE_KEY = pubKey;
      }
    } catch {
      // Allow routes to report unconfigured state cleanly without crashing startup
    }
  })();

  return hydrationPromise;
}
