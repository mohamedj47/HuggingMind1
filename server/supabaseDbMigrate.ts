import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { redactPreflightSecrets, supabaseReadOnlyGet } from "./supabaseConfig.ts";
import {
  EXPECTED_SUPABASE_PROJECT_REF,
  type ProjectSummary,
} from "./supabaseReadOnlyInspect.ts";

export interface MigrationFile {
  filename: string;
  version: string;
  name: string;
  sql: string;
  checksum: string;
}

export interface SupabaseDbUrlDiagnostics {
  present: boolean;
  nonEmpty: boolean;
  validFormat: boolean;
  protocolOk: boolean;
  detectedProjectRef: string | null;
  projectRefMatchesExpected: boolean;
  isPooler: boolean;
  sslRequiredMode: "tls";
}

export interface PreMigrationPgCheckResult {
  ok: boolean;
  dbDiagnostics: SupabaseDbUrlDiagnostics;
  projectIdentityConfirmed: boolean;
  projectName: string | null;
  projectStatus: string | null;
  sslActive: boolean | null;
  sslVersion: string | null;
  recordedMigrationsCount: number;
  recordedMigrations: Array<{ version: string; name: string | null }>;
  pendingMigrations: string[];
  error?: string;
}

export interface PendingMigrationExecutionResult {
  ok: boolean;
  applied: string[];
  skipped: string[];
  failedMigration: string | null;
  recordedMigrationsCountAfter: number;
  recordedMigrationsAfter: Array<{ version: string; name: string | null }>;
  error?: string;
}

const EXPECTED_INITIAL_EIGHT_NAMES = [
  "initial_schema",
  "rls_and_auth_triggers",
  "storage_avatars",
  "profile_cover_location",
  "repo_storage_foundation",
  "fix_repo_files_rls_qualify_object_name",
  "repo_atomic_rpcs",
  "social_interaction_hardening",
] as const;

const ALLOWED_PENDING_TARGET_FILES = new Set([
  "202611250001_api_keys.sql",
  "202612090001_community_moderation.sql",
  "202612090002_comments_moderation_guard.sql",
]);

export function loadOrderedMigrationFiles(): MigrationFile[] {
  const migrationsDir = path.resolve(process.cwd(), "supabase", "migrations");
  if (!fs.existsSync(migrationsDir)) {
    throw new Error("Missing supabase/migrations directory.");
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  return files.map((filename) => {
    const sql = fs.readFileSync(path.join(migrationsDir, filename), "utf8");
    const checksum = crypto.createHash("sha256").update(sql).digest("hex");
    const base = filename.replace(/\.sql$/i, "");
    const underscoreIdx = base.indexOf("_");
    const version = underscoreIdx === -1 ? base : base.slice(0, underscoreIdx);
    const name = underscoreIdx === -1 ? base : base.slice(underscoreIdx + 1);
    return { filename, version, name, sql, checksum };
  });
}

export function getSupabaseDbUrlDiagnostics(): SupabaseDbUrlDiagnostics {
  const present = Object.prototype.hasOwnProperty.call(process.env, "SUPABASE_DB_URL");
  const raw = (process.env.SUPABASE_DB_URL || "").trim();
  const nonEmpty = raw.length > 0;

  if (!nonEmpty) {
    return {
      present,
      nonEmpty: false,
      validFormat: false,
      protocolOk: false,
      detectedProjectRef: null,
      projectRefMatchesExpected: false,
      isPooler: false,
      sslRequiredMode: "tls",
    };
  }

  let protocolOk = false;
  let host = "";
  let username = "";
  let validFormat = false;

  try {
    const parsed = new URL(raw);
    protocolOk = parsed.protocol === "postgres:" || parsed.protocol === "postgresql:";
    host = parsed.hostname.toLowerCase();
    username = decodeURIComponent(parsed.username || "");
    validFormat = protocolOk && Boolean(host);
  } catch {
    const protoMatch = raw.match(/^(postgres(?:ql)?):\/\/(.+)$/i);
    if (protoMatch) {
      protocolOk = true;
      const rest = protoMatch[2];
      const atIdx = rest.lastIndexOf("@");
      if (atIdx !== -1) {
        const authPart = rest.slice(0, atIdx);
        const hostPart = rest.slice(atIdx + 1);
        const colonIdx = authPart.indexOf(":");
        username = colonIdx === -1 ? authPart : authPart.slice(0, colonIdx);
        host = hostPart.split(/[/:?]/)[0]?.toLowerCase() || "";
        validFormat = Boolean(host);
      }
    }
  }

  let detectedProjectRef: string | null = null;
  const directHostMatch = host.match(/^db\.([a-z0-9]+)\.supabase\.co$/i);
  if (directHostMatch) {
    detectedProjectRef = directHostMatch[1];
  } else {
    const poolerUserMatch = username.match(/^postgres\.([a-z0-9]+)$/i);
    if (poolerUserMatch) {
      detectedProjectRef = poolerUserMatch[1];
    }
  }

  const isPooler = host.includes("pooler.supabase.com");
  const projectRefMatchesExpected = detectedProjectRef === EXPECTED_SUPABASE_PROJECT_REF;

  return {
    present,
    nonEmpty,
    validFormat,
    protocolOk,
    detectedProjectRef,
    projectRefMatchesExpected,
    isPooler,
    sslRequiredMode: "tls",
  };
}

function createPgClient(dbUrl: string): Client {
  const isLocal = dbUrl.includes("127.0.0.1") || dbUrl.includes("localhost");
  return new Client({
    connectionString: dbUrl,
    ssl: isLocal ? undefined : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15_000,
    query_timeout: 30_000,
  });
}

export interface SupabaseDbAuthDiagnosis {
  expressPid: number;
  expressUptimeSeconds: number;
  envSourceChecks: {
    processEnvPresent: boolean;
    processEnvNonEmpty: boolean;
    envFilesDefiningDbOrPgVars: string[];
    conflictingPgEnvVarsPresent: string[];
  };
  uriChecks: {
    hasSurroundingQuotes: boolean;
    hasLeadingOrTrailingWhitespace: boolean;
    hasInternalWhitespaceOrNewline: boolean;
    hasEnvAssignmentPrefix: boolean;
    standardUrlParseSucceeded: boolean;
    protocolOk: boolean;
    hostname: string | null;
    isPoolerHost: boolean;
    matchesEuWest2PoolerPattern: boolean;
    usernameKind: "postgres.<expected_ref>" | "postgres.<other_ref>" | "postgres" | "other" | "missing";
    usernameMatchesExpectedPoolerUser: boolean;
    port: number | null;
    portIs5432: boolean;
    database: string | null;
    databaseIsPostgres: boolean;
    urlSslModeParam: string | null;
  };
  passwordChecks: {
    passwordPresent: boolean;
    looksLikePlaceholder: boolean;
    hasPercentEncodingMarkers: boolean;
    hasMalformedPercentSequence: boolean;
    hasPossibleDoubleEncoding: boolean;
    hasUnescapedSpecialChars: boolean;
  };
  pgDriverChecks: {
    passesConnectionStringDirectly: boolean;
    sslConfigured: boolean;
    pgParsedHostMatchesUrlHost: boolean;
    pgParsedUserMatchesExpected: boolean;
    pgParsedPortIs5432: boolean;
    pgParsedDatabaseIsPostgres: boolean;
    pgParsedPasswordNonEmpty: boolean;
    pgParsedPasswordMatchesDecodedUrlPassword: boolean;
  };
  singleConnectionTest: {
    attempted: boolean;
    skippedReason: string | null;
    connected: boolean;
    sslActive: boolean | null;
    sslVersion: string | null;
    pgCurrentUser: string | null;
    pgCurrentDatabase: string | null;
    error: string | null;
  };
  rootCauseCategory:
    | "connected_ok"
    | "missing_env"
    | "uri_format_or_wrapper_issue"
    | "pooler_host_or_user_mismatch"
    | "password_placeholder_or_encoding_issue"
    | "pg_driver_or_env_conflict"
    | "supabase_password_auth_rejected";
}

export async function diagnoseSupabaseDbAuth(): Promise<SupabaseDbAuthDiagnosis> {
  const rawOriginal = process.env.SUPABASE_DB_URL;
  const processEnvPresent = Object.prototype.hasOwnProperty.call(process.env, "SUPABASE_DB_URL");
  const processEnvNonEmpty = typeof rawOriginal === "string" && rawOriginal.trim().length > 0;

  // Check .env files for any DB/PG overrides (key names only, zero values read/logged)
  const envFilesDefiningDbOrPgVars: string[] = [];
  for (const filename of [".env", ".env.local", ".env.production"]) {
    const fullPath = path.join(process.cwd(), filename);
    if (!fs.existsSync(fullPath)) continue;
    try {
      const content = fs.readFileSync(fullPath, "utf8");
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        const trimmedLine = line.trim();
        if (!trimmedLine || trimmedLine.startsWith("#")) continue;
        const eqIdx = trimmedLine.indexOf("=");
        if (eqIdx === -1) continue;
        const key = trimmedLine.slice(0, eqIdx).trim();
        const val = trimmedLine.slice(eqIdx + 1).trim();
        if (
          val.length > 0 &&
          /^(SUPABASE_DB_URL|DATABASE_URL|PGHOST|PGPORT|PGUSER|PGPASSWORD|PGDATABASE|PGSSLMODE)$/i.test(
            key
          )
        ) {
          envFilesDefiningDbOrPgVars.push(`${filename}:${key}`);
        }
      }
    } catch {
      // ignore unreadable files
    }
  }

  const conflictingPgEnvVarsPresent = [
    "PGHOST",
    "PGPORT",
    "PGUSER",
    "PGPASSWORD",
    "PGDATABASE",
    "PGSSLMODE",
    "DATABASE_URL",
  ].filter((k) => {
    const v = process.env[k];
    return typeof v === "string" && v.trim().length > 0;
  });

  const raw = rawOriginal || "";
  const hasLeadingOrTrailingWhitespace = raw !== raw.trim();
  const trimmed = raw.trim();
  const hasSurroundingQuotes =
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"));
  const hasInternalWhitespaceOrNewline = /\s/.test(trimmed);
  const hasEnvAssignmentPrefix = /^SUPABASE_DB_URL\s*=/i.test(trimmed);

  let standardUrlParseSucceeded = false;
  let protocolOk = false;
  let hostname: string | null = null;
  let rawUser = "";
  let rawPasswordSegment = "";
  let port: number | null = null;
  let database: string | null = null;
  let urlSslModeParam: string | null = null;

  try {
    const parsed = new URL(trimmed);
    standardUrlParseSucceeded = true;
    protocolOk = parsed.protocol === "postgres:" || parsed.protocol === "postgresql:";
    hostname = parsed.hostname ? parsed.hostname.toLowerCase() : null;
    rawUser = parsed.username || "";
    rawPasswordSegment = parsed.password || "";
    port = parsed.port ? Number(parsed.port) : 5432;
    database = parsed.pathname.replace(/^\//, "") || null;
    urlSslModeParam = parsed.searchParams.get("sslmode");
  } catch {
    const protoMatch = trimmed.match(/^(postgres(?:ql)?):\/\/(.+)$/i);
    if (protoMatch) {
      protocolOk = true;
      const rest = protoMatch[2];
      const atIdx = rest.lastIndexOf("@");
      if (atIdx !== -1) {
        const authPart = rest.slice(0, atIdx);
        const hostAndPath = rest.slice(atIdx + 1);
        const colonIdx = authPart.indexOf(":");
        rawUser = colonIdx === -1 ? authPart : authPart.slice(0, colonIdx);
        rawPasswordSegment = colonIdx === -1 ? "" : authPart.slice(colonIdx + 1);
        const slashIdx = hostAndPath.indexOf("/");
        const hostPort = slashIdx === -1 ? hostAndPath : hostAndPath.slice(0, slashIdx);
        const pathAndQuery = slashIdx === -1 ? "" : hostAndPath.slice(slashIdx + 1);
        const hpColon = hostPort.lastIndexOf(":");
        hostname = (hpColon === -1 ? hostPort : hostPort.slice(0, hpColon)).toLowerCase() || null;
        if (hpColon !== -1) {
          const parsedPort = Number(hostPort.slice(hpColon + 1));
          port = Number.isFinite(parsedPort) ? parsedPort : null;
        }
        const qIdx = pathAndQuery.indexOf("?");
        database = (qIdx === -1 ? pathAndQuery : pathAndQuery.slice(0, qIdx)) || null;
      }
    }
  }

  let decodedUser = rawUser;
  try {
    decodedUser = decodeURIComponent(rawUser);
  } catch {
    // keep rawUser
  }

  const isPoolerHost = Boolean(hostname && hostname.endsWith(".pooler.supabase.com"));
  const matchesEuWest2PoolerPattern = Boolean(
    hostname && /^aws-\d+-eu-west-2\.pooler\.supabase\.com$/i.test(hostname)
  );
  const expectedPoolerUser = `postgres.${EXPECTED_SUPABASE_PROJECT_REF}`;
  const usernameMatchesExpectedPoolerUser = decodedUser === expectedPoolerUser;
  let usernameKind: SupabaseDbAuthDiagnosis["uriChecks"]["usernameKind"] = "missing";
  if (decodedUser) {
    if (decodedUser === expectedPoolerUser) usernameKind = "postgres.<expected_ref>";
    else if (/^postgres\.[a-z0-9]+$/i.test(decodedUser)) usernameKind = "postgres.<other_ref>";
    else if (decodedUser === "postgres") usernameKind = "postgres";
    else usernameKind = "other";
  }
  const portIs5432 = port === 5432;
  const databaseIsPostgres = database === "postgres";

  const passwordPresent = rawPasswordSegment.length > 0;
  const looksLikePlaceholder =
    /\[?YOUR[-_ ]?PASSWORD\]?/i.test(rawPasswordSegment) ||
    (rawPasswordSegment.startsWith("[") && rawPasswordSegment.endsWith("]"));
  const hasPercentEncodingMarkers = /%[0-9A-Fa-f]{2}/.test(rawPasswordSegment);
  let hasMalformedPercentSequence = /%(?![0-9A-Fa-f]{2})/.test(rawPasswordSegment);
  let decodedOnce = rawPasswordSegment;
  if (!hasMalformedPercentSequence && passwordPresent) {
    try {
      decodedOnce = decodeURIComponent(rawPasswordSegment);
    } catch {
      hasMalformedPercentSequence = true;
    }
  }
  let hasPossibleDoubleEncoding = false;
  if (!hasMalformedPercentSequence && /%[0-9A-Fa-f]{2}/.test(decodedOnce)) {
    try {
      const decodedTwice = decodeURIComponent(decodedOnce);
      if (decodedTwice !== decodedOnce) {
        hasPossibleDoubleEncoding = true;
      }
    } catch {
      // ignore
    }
  }
  const hasUnescapedSpecialChars =
    !standardUrlParseSucceeded || /[@#?/\s]/.test(rawPasswordSegment);

  // Inspect how pg's internal parser reads the exact same connectionString (in-memory only, no secret output)
  const testClient = createPgClient(trimmed);
  const clientAny = testClient as unknown as {
    host?: string;
    port?: number | string;
    user?: string;
    database?: string;
    password?: string;
    ssl?: unknown;
  };
  const pgParsedHostMatchesUrlHost = Boolean(
    hostname && clientAny.host && clientAny.host.toLowerCase() === hostname
  );
  const pgParsedUserMatchesExpected = clientAny.user === expectedPoolerUser;
  const pgParsedPortIs5432 = Number(clientAny.port) === 5432;
  const pgParsedDatabaseIsPostgres = clientAny.database === "postgres";
  const pgParsedPasswordNonEmpty =
    typeof clientAny.password === "string" && clientAny.password.length > 0;
  const pgParsedPasswordMatchesDecodedUrlPassword =
    !hasMalformedPercentSequence && clientAny.password === decodedOnce;
  const sslConfigured = Boolean(clientAny.ssl);

  let singleConnectionTest: SupabaseDbAuthDiagnosis["singleConnectionTest"] = {
    attempted: false,
    skippedReason: null,
    connected: false,
    sslActive: null,
    sslVersion: null,
    pgCurrentUser: null,
    pgCurrentDatabase: null,
    error: null,
  };

  if (!processEnvNonEmpty) {
    singleConnectionTest.skippedReason = "SUPABASE_DB_URL is missing or empty in Express.";
  } else if (
    hasSurroundingQuotes ||
    hasInternalWhitespaceOrNewline ||
    hasEnvAssignmentPrefix ||
    !standardUrlParseSucceeded ||
    !protocolOk
  ) {
    singleConnectionTest.skippedReason = "URI wrapper/syntax issue prevented safe connection attempt.";
  } else if (!isPoolerHost || !usernameMatchesExpectedPoolerUser || !portIs5432 || !databaseIsPostgres) {
    singleConnectionTest.skippedReason = "Pooler host, username, port, or database mismatch.";
  } else if (looksLikePlaceholder || hasMalformedPercentSequence) {
    singleConnectionTest.skippedReason = "Password placeholder or malformed URL percent-encoding detected.";
  } else {
    // Strictly ONE connection test after structural checks pass
    singleConnectionTest.attempted = true;
    try {
      await testClient.connect();
      const sslRes = await testClient.query<{ ssl: boolean; version: string | null }>(
        "SELECT ssl, version FROM pg_stat_ssl WHERE pid = pg_backend_pid();"
      );
      const idRes = await testClient.query<{ usr: string; db: string }>(
        "SELECT current_user AS usr, current_database() AS db;"
      );
      singleConnectionTest.connected = true;
      singleConnectionTest.sslActive = Boolean(sslRes.rows[0]?.ssl);
      singleConnectionTest.sslVersion = sslRes.rows[0]?.version || null;
      singleConnectionTest.pgCurrentUser = idRes.rows[0]?.usr || null;
      singleConnectionTest.pgCurrentDatabase = idRes.rows[0]?.db || null;
    } catch (err) {
      singleConnectionTest.connected = false;
      singleConnectionTest.error = redactPreflightSecrets(
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      await testClient.end().catch(() => {});
    }
  }

  let rootCauseCategory: SupabaseDbAuthDiagnosis["rootCauseCategory"] =
    "supabase_password_auth_rejected";
  if (!processEnvNonEmpty) {
    rootCauseCategory = "missing_env";
  } else if (
    hasSurroundingQuotes ||
    hasInternalWhitespaceOrNewline ||
    hasEnvAssignmentPrefix ||
    !standardUrlParseSucceeded ||
    !protocolOk
  ) {
    rootCauseCategory = "uri_format_or_wrapper_issue";
  } else if (!isPoolerHost || !usernameMatchesExpectedPoolerUser || !portIs5432 || !databaseIsPostgres) {
    rootCauseCategory = "pooler_host_or_user_mismatch";
  } else if (
    looksLikePlaceholder ||
    hasMalformedPercentSequence ||
    hasPossibleDoubleEncoding ||
    hasUnescapedSpecialChars
  ) {
    rootCauseCategory = "password_placeholder_or_encoding_issue";
  } else if (
    conflictingPgEnvVarsPresent.length > 0 ||
    !pgParsedHostMatchesUrlHost ||
    !pgParsedUserMatchesExpected ||
    !pgParsedPasswordMatchesDecodedUrlPassword
  ) {
    rootCauseCategory = "pg_driver_or_env_conflict";
  } else if (singleConnectionTest.connected) {
    rootCauseCategory = "connected_ok";
  } else {
    rootCauseCategory = "supabase_password_auth_rejected";
  }

  return {
    expressPid: process.pid,
    expressUptimeSeconds: Math.round(process.uptime()),
    envSourceChecks: {
      processEnvPresent,
      processEnvNonEmpty,
      envFilesDefiningDbOrPgVars,
      conflictingPgEnvVarsPresent,
    },
    uriChecks: {
      hasSurroundingQuotes,
      hasLeadingOrTrailingWhitespace,
      hasInternalWhitespaceOrNewline,
      hasEnvAssignmentPrefix,
      standardUrlParseSucceeded,
      protocolOk,
      hostname,
      isPoolerHost,
      matchesEuWest2PoolerPattern,
      usernameKind,
      usernameMatchesExpectedPoolerUser,
      port,
      portIs5432,
      database,
      databaseIsPostgres,
      urlSslModeParam,
    },
    passwordChecks: {
      passwordPresent,
      looksLikePlaceholder,
      hasPercentEncodingMarkers,
      hasMalformedPercentSequence,
      hasPossibleDoubleEncoding,
      hasUnescapedSpecialChars,
    },
    pgDriverChecks: {
      passesConnectionStringDirectly: true,
      sslConfigured,
      pgParsedHostMatchesUrlHost,
      pgParsedUserMatchesExpected,
      pgParsedPortIs5432,
      pgParsedDatabaseIsPostgres,
      pgParsedPasswordNonEmpty,
      pgParsedPasswordMatchesDecodedUrlPassword,
    },
    singleConnectionTest,
    rootCauseCategory,
  };
}

function isMigrationRecorded(
  m: MigrationFile,
  officialRows: Array<{ version: string; name: string | null }>,
  customChecksums?: Map<string, string>
): boolean {
  if (customChecksums?.has(m.filename)) {
    const existingChecksum = customChecksums.get(m.filename);
    if (existingChecksum && existingChecksum !== m.checksum) {
      throw new Error(
        `Checksum mismatch for already-applied migration ${m.filename}. Aborting safely.`
      );
    }
    return true;
  }

  return officialRows.some(
    (r) =>
      String(r.version || "") === m.version ||
      String(r.name || "") === m.name ||
      String(r.name || "") === m.filename
  );
}

async function fetchRecordedOfficialMigrations(
  client: Client
): Promise<Array<{ version: string; name: string | null }>> {
  const hasTableRes = await client.query<{ exists: boolean }>(`
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.tables
      WHERE table_schema = 'supabase_migrations'
        AND table_name = 'schema_migrations'
    ) AS exists;
  `);
  if (!hasTableRes.rows[0]?.exists) {
    throw new Error("Missing supabase_migrations.schema_migrations table on target database.");
  }

  const hasNameColRes = await client.query<{ exists: boolean }>(`
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'supabase_migrations'
        AND table_name = 'schema_migrations'
        AND column_name = 'name'
    ) AS exists;
  `);

  if (hasNameColRes.rows[0]?.exists) {
    const rows = await client.query<{ version: string; name: string | null }>(
      "SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version ASC;"
    );
    return rows.rows;
  }

  const rows = await client.query<{ version: string }>(
    "SELECT version FROM supabase_migrations.schema_migrations ORDER BY version ASC;"
  );
  return rows.rows.map((r) => ({ version: r.version, name: null }));
}

export async function runPreMigrationPgCheck(): Promise<PreMigrationPgCheckResult> {
  const dbDiagnostics = getSupabaseDbUrlDiagnostics();
  const baseFailure = (error: string): PreMigrationPgCheckResult => ({
    ok: false,
    dbDiagnostics,
    projectIdentityConfirmed: false,
    projectName: null,
    projectStatus: null,
    sslActive: null,
    sslVersion: null,
    recordedMigrationsCount: 0,
    recordedMigrations: [],
    pendingMigrations: [],
    error: redactPreflightSecrets(error),
  });

  if (!dbDiagnostics.nonEmpty) {
    return baseFailure("SUPABASE_DB_URL is not set or empty in the main Express process.");
  }
  if (!dbDiagnostics.validFormat || !dbDiagnostics.protocolOk) {
    return baseFailure("SUPABASE_DB_URL is not a valid PostgreSQL connection URI.");
  }
  if (!dbDiagnostics.projectRefMatchesExpected) {
    return baseFailure(
      `Refusing to connect: SUPABASE_DB_URL target ref ('${dbDiagnostics.detectedProjectRef || "unknown"}') does not match required project '${EXPECTED_SUPABASE_PROJECT_REF}'.`
    );
  }

  // Confirm project name/status via Management API if read token is available
  let projectName: string | null = null;
  let projectStatus: string | null = null;
  let projectIdentityConfirmed = false;
  const accessToken = (process.env.SUPABASE_ACCESS_TOKEN || "").trim();
  if (accessToken) {
    const projRes = await supabaseReadOnlyGet<ProjectSummary>(
      accessToken,
      `/projects/${EXPECTED_SUPABASE_PROJECT_REF}`
    );
    if (!projRes.ok || !projRes.data || projRes.data.id !== EXPECTED_SUPABASE_PROJECT_REF) {
      return baseFailure(
        `Project identity check via Management API failed (HTTP ${projRes.status}).`
      );
    }
    projectName = projRes.data.name;
    projectStatus = projRes.data.status;
    projectIdentityConfirmed = projRes.data.name === "HuggingMind";
    if (!projectIdentityConfirmed) {
      return baseFailure(
        `Project name mismatch: expected 'HuggingMind', found '${projRes.data.name}'.`
      );
    }
  } else {
    // Verified via project ref embedded in SUPABASE_DB_URL
    projectIdentityConfirmed = true;
  }

  const dbUrl = (process.env.SUPABASE_DB_URL || "").trim();
  const client = createPgClient(dbUrl);

  try {
    await client.connect();

    const sslRes = await client.query<{ ssl: boolean; version: string | null }>(
      "SELECT ssl, version FROM pg_stat_ssl WHERE pid = pg_backend_pid();"
    );
    const sslActive = Boolean(sslRes.rows[0]?.ssl);
    const sslVersion = sslRes.rows[0]?.version || null;
    if (!sslActive && !dbDiagnostics.isPooler) {
      return {
        ...baseFailure("PostgreSQL direct connection is not using SSL/TLS."),
        projectIdentityConfirmed,
        projectName,
        projectStatus,
        sslActive,
        sslVersion,
      };
    }

    const officialRows = await fetchRecordedOfficialMigrations(client);
    const allMigrations = loadOrderedMigrationFiles();
    const pendingMigrations = allMigrations
      .filter((m) => !isMigrationRecorded(m, officialRows))
      .map((m) => m.filename);

    const recordedNames = new Set(officialRows.map((r) => String(r.name || "")));
    const missingInitial = EXPECTED_INITIAL_EIGHT_NAMES.filter((n) => !recordedNames.has(n));
    if (missingInitial.length > 0) {
      return {
        ok: false,
        dbDiagnostics,
        projectIdentityConfirmed,
        projectName,
        projectStatus,
        sslActive,
        sslVersion,
        recordedMigrationsCount: officialRows.length,
        recordedMigrations: officialRows,
        pendingMigrations,
        error: `Unexpected migration baseline on target DB; missing baseline migrations: ${missingInitial.join(", ")}`,
      };
    }

    return {
      ok: true,
      dbDiagnostics,
      projectIdentityConfirmed,
      projectName,
      projectStatus,
      sslActive,
      sslVersion,
      recordedMigrationsCount: officialRows.length,
      recordedMigrations: officialRows,
      pendingMigrations,
    };
  } catch (err) {
    return baseFailure(err instanceof Error ? err.message : String(err));
  } finally {
    await client.end().catch(() => {});
  }
}

export async function applyPendingMigrationsViaMainExpress(): Promise<PendingMigrationExecutionResult> {
  const precheck = await runPreMigrationPgCheck();
  if (!precheck.ok) {
    return {
      ok: false,
      applied: [],
      skipped: [],
      failedMigration: null,
      recordedMigrationsCountAfter: precheck.recordedMigrationsCount,
      recordedMigrationsAfter: precheck.recordedMigrations,
      error: precheck.error || "Pre-migration safety check failed.",
    };
  }

  for (const pendingName of precheck.pendingMigrations) {
    if (!ALLOWED_PENDING_TARGET_FILES.has(pendingName)) {
      return {
        ok: false,
        applied: [],
        skipped: [],
        failedMigration: pendingName,
        recordedMigrationsCountAfter: precheck.recordedMigrationsCount,
        recordedMigrationsAfter: precheck.recordedMigrations,
        error: `Refusing to apply unexpected pending migration '${pendingName}'. Only the 3 target migrations may run.`,
      };
    }
  }

  const allMigrations = loadOrderedMigrationFiles();
  for (const m of allMigrations) {
    if (/^\s*BEGIN\s*;/im.test(m.sql) || /^\s*COMMIT\s*;/im.test(m.sql)) {
      return {
        ok: false,
        applied: [],
        skipped: [],
        failedMigration: m.filename,
        recordedMigrationsCountAfter: precheck.recordedMigrationsCount,
        recordedMigrationsAfter: precheck.recordedMigrations,
        error: `Migration ${m.filename} contains explicit BEGIN/COMMIT which is unsafe inside a transaction wrapper.`,
      };
    }
  }

  const dbUrl = (process.env.SUPABASE_DB_URL || "").trim();
  const client = createPgClient(dbUrl);
  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    await client.connect();

    await client.query(`
      CREATE TABLE IF NOT EXISTS public._huggingmind_migrations (
        filename TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
      );
    `);

    const customRes = await client.query<{ filename: string; checksum: string }>(
      "SELECT filename, checksum FROM public._huggingmind_migrations;"
    );
    const customChecksums = new Map(customRes.rows.map((r) => [r.filename, r.checksum]));
    const officialRows = await fetchRecordedOfficialMigrations(client);

    for (const m of allMigrations) {
      if (isMigrationRecorded(m, officialRows, customChecksums)) {
        skipped.push(m.filename);
        continue;
      }

      if (!ALLOWED_PENDING_TARGET_FILES.has(m.filename)) {
        throw new Error(`Refusing unexpected migration: ${m.filename}`);
      }

      await client.query("BEGIN");
      try {
        await client.query(m.sql);
        await client.query(
          `
            INSERT INTO public._huggingmind_migrations (filename, version, checksum)
            VALUES ($1, $2, $3)
            ON CONFLICT (filename) DO NOTHING;
          `,
          [m.filename, m.version, m.checksum]
        );
        await client.query(
          `
            INSERT INTO supabase_migrations.schema_migrations (version, name)
            VALUES ($1, $2)
            ON CONFLICT (version) DO NOTHING;
          `,
          [m.version, m.name]
        );
        await client.query("COMMIT");
        applied.push(m.filename);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        const msg = err instanceof Error ? redactPreflightSecrets(err.message) : String(err);
        const afterFailureRows = await fetchRecordedOfficialMigrations(client).catch(
          () => officialRows
        );
        return {
          ok: false,
          applied,
          skipped,
          failedMigration: m.filename,
          recordedMigrationsCountAfter: afterFailureRows.length,
          recordedMigrationsAfter: afterFailureRows,
          error: `Migration ${m.filename} failed and rolled back cleanly: ${msg}`,
        };
      }
    }

    const finalRows = await fetchRecordedOfficialMigrations(client);
    return {
      ok: true,
      applied,
      skipped,
      failedMigration: null,
      recordedMigrationsCountAfter: finalRows.length,
      recordedMigrationsAfter: finalRows,
    };
  } catch (err) {
    return {
      ok: false,
      applied,
      skipped,
      failedMigration: null,
      recordedMigrationsCountAfter: precheck.recordedMigrationsCount,
      recordedMigrationsAfter: precheck.recordedMigrations,
      error: redactPreflightSecrets(err instanceof Error ? err.message : String(err)),
    };
  } finally {
    await client.end().catch(() => {});
  }
}

export interface LiveActivationVerificationResult {
  ok: boolean;
  recordedMigrationsCount: number;
  recordedMigrations: Array<{ version: string; name: string | null }>;
  customTrackingRows: Array<{ filename: string; version: string }>;
  apiKeysSecurity: {
    tableExists: boolean;
    rlsEnabled: boolean;
    policies: Array<{ policyname: string; cmd: string; roles: string[] }>;
    anonKeyHashSelectAllowed: boolean;
    authenticatedKeyHashSelectAllowed: boolean;
    authenticatedTableInsertAllowed: boolean;
    authenticatedTableUpdateAllowed: boolean;
    authenticatedTableDeleteAllowed: boolean;
    anonVerifyRpcAllowed: boolean;
    authenticatedVerifyRpcAllowed: boolean;
    serviceRoleVerifyRpcAllowed: boolean;
  };
  moderationSecurity: {
    contentReportsPolicies: Array<{ policyname: string; cmd: string }>;
    moderationActionsPolicies: Array<{ policyname: string; cmd: string }>;
    repositoriesSelectPolicyPresent: boolean;
    commentsSelectPolicyPresent: boolean;
    profileRoleCounts: Array<{ role: string; count: number }>;
  };
  allExpectedTablesRls: Array<{ tablename: string; rlsEnabled: boolean }>;
  error?: string;
}

export async function verifyActivatedMigrationsViaPg(): Promise<LiveActivationVerificationResult> {
  const dbDiag = getSupabaseDbUrlDiagnostics();
  if (!dbDiag.nonEmpty || !dbDiag.projectRefMatchesExpected) {
    throw new Error("Invalid or mismatched SUPABASE_DB_URL.");
  }

  const client = createPgClient((process.env.SUPABASE_DB_URL || "").trim());
  await client.connect();
  try {
    const officialRows = await fetchRecordedOfficialMigrations(client);
    const customRowsRes = await client.query<{ filename: string; version: string }>(
      "SELECT filename, version FROM public._huggingmind_migrations ORDER BY filename ASC;"
    );

    const apiKeyPrivRes = await client.query<{
      table_exists: boolean;
      rls_enabled: boolean;
      anon_key_hash_select: boolean;
      auth_key_hash_select: boolean;
      auth_insert: boolean;
      auth_update: boolean;
      auth_delete: boolean;
      anon_verify_rpc: boolean;
      auth_verify_rpc: boolean;
      svc_verify_rpc: boolean;
    }>(`
      SELECT
        to_regclass('public.api_keys') IS NOT NULL AS table_exists,
        COALESCE((SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'api_keys'), false) AS rls_enabled,
        CASE WHEN to_regclass('public.api_keys') IS NOT NULL THEN has_column_privilege('anon', 'public.api_keys', 'key_hash', 'SELECT') ELSE false END AS anon_key_hash_select,
        CASE WHEN to_regclass('public.api_keys') IS NOT NULL THEN has_column_privilege('authenticated', 'public.api_keys', 'key_hash', 'SELECT') ELSE false END AS auth_key_hash_select,
        CASE WHEN to_regclass('public.api_keys') IS NOT NULL THEN has_table_privilege('authenticated', 'public.api_keys', 'INSERT') ELSE false END AS auth_insert,
        CASE WHEN to_regclass('public.api_keys') IS NOT NULL THEN has_table_privilege('authenticated', 'public.api_keys', 'UPDATE') ELSE false END AS auth_update,
        CASE WHEN to_regclass('public.api_keys') IS NOT NULL THEN has_table_privilege('authenticated', 'public.api_keys', 'DELETE') ELSE false END AS auth_delete,
        CASE WHEN to_regprocedure('public.verify_api_key_by_hash(text)') IS NOT NULL THEN has_function_privilege('anon', 'public.verify_api_key_by_hash(text)', 'EXECUTE') ELSE false END AS anon_verify_rpc,
        CASE WHEN to_regprocedure('public.verify_api_key_by_hash(text)') IS NOT NULL THEN has_function_privilege('authenticated', 'public.verify_api_key_by_hash(text)', 'EXECUTE') ELSE false END AS auth_verify_rpc,
        CASE WHEN to_regprocedure('public.verify_api_key_by_hash(text)') IS NOT NULL THEN has_function_privilege('service_role', 'public.verify_api_key_by_hash(text)', 'EXECUTE') ELSE false END AS svc_verify_rpc;
    `);
    const ak = apiKeyPrivRes.rows[0];

    const policiesRes = await client.query<{
      tablename: string;
      policyname: string;
      cmd: string;
      roles: string[];
    }>(`
      SELECT tablename, policyname, cmd, roles::text[] AS roles
      FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename IN ('api_keys', 'content_reports', 'moderation_actions', 'repositories', 'comments')
      ORDER BY tablename, policyname;
    `);

    const roleCountsRes = await client.query<{ role: string; count: number }>(
      "SELECT role, COUNT(*)::int AS count FROM public.profiles GROUP BY role ORDER BY role;"
    );

    const allTablesRes = await client.query<{ tablename: string; rls_enabled: boolean }>(`
      SELECT tablename, rowsecurity AS rls_enabled
      FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename IN (
          'profiles','follows','repositories','repository_versions','repository_files',
          'likes','comments','bookmarks','collections','collection_items',
          'notifications','user_settings','api_keys','content_reports','moderation_actions'
        )
      ORDER BY tablename;
    `);

    const apiKeyPolicies = policiesRes.rows
      .filter((p) => p.tablename === "api_keys")
      .map((p) => ({ policyname: p.policyname, cmd: p.cmd, roles: p.roles }));
    const contentReportsPolicies = policiesRes.rows
      .filter((p) => p.tablename === "content_reports")
      .map((p) => ({ policyname: p.policyname, cmd: p.cmd }));
    const moderationActionsPolicies = policiesRes.rows
      .filter((p) => p.tablename === "moderation_actions")
      .map((p) => ({ policyname: p.policyname, cmd: p.cmd }));
    const repositoriesSelectPolicyPresent = policiesRes.rows.some(
      (p) => p.tablename === "repositories" && p.policyname === "repositories_public_or_owner_select"
    );
    const commentsSelectPolicyPresent = policiesRes.rows.some(
      (p) => p.tablename === "comments" && p.policyname === "comments_select_visible_repo"
    );

    const ok =
      officialRows.length === 11 &&
      ak.table_exists &&
      ak.rls_enabled &&
      !ak.anon_key_hash_select &&
      !ak.auth_key_hash_select &&
      !ak.auth_insert &&
      !ak.auth_update &&
      !ak.auth_delete &&
      !ak.anon_verify_rpc &&
      !ak.auth_verify_rpc &&
      ak.svc_verify_rpc &&
      apiKeyPolicies.length === 1 &&
      contentReportsPolicies.length === 3 &&
      moderationActionsPolicies.length === 2 &&
      repositoriesSelectPolicyPresent &&
      commentsSelectPolicyPresent &&
      allTablesRes.rows.length === 15 &&
      allTablesRes.rows.every((r) => r.rls_enabled);

    return {
      ok,
      recordedMigrationsCount: officialRows.length,
      recordedMigrations: officialRows,
      customTrackingRows: customRowsRes.rows,
      apiKeysSecurity: {
        tableExists: ak.table_exists,
        rlsEnabled: ak.rls_enabled,
        policies: apiKeyPolicies,
        anonKeyHashSelectAllowed: ak.anon_key_hash_select,
        authenticatedKeyHashSelectAllowed: ak.auth_key_hash_select,
        authenticatedTableInsertAllowed: ak.auth_insert,
        authenticatedTableUpdateAllowed: ak.auth_update,
        authenticatedTableDeleteAllowed: ak.auth_delete,
        anonVerifyRpcAllowed: ak.anon_verify_rpc,
        authenticatedVerifyRpcAllowed: ak.auth_verify_rpc,
        serviceRoleVerifyRpcAllowed: ak.svc_verify_rpc,
      },
      moderationSecurity: {
        contentReportsPolicies,
        moderationActionsPolicies,
        repositoriesSelectPolicyPresent,
        commentsSelectPolicyPresent,
        profileRoleCounts: roleCountsRes.rows,
      },
      allExpectedTablesRls: allTablesRes.rows.map((r) => ({
        tablename: r.tablename,
        rlsEnabled: r.rls_enabled,
      })),
    };
  } finally {
    await client.end().catch(() => {});
  }
}
