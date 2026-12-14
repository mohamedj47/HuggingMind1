import path from "node:path";
import { pathToFileURL } from "node:url";
import "../server/loadEnv.ts";
import { redactPreflightSecrets } from "../server/supabaseConfig.ts";
import {
  EXPECTED_SUPABASE_PROJECT_REF,
  EXPECTED_SUPABASE_PROJECT_URL,
  assertReadOnlySql,
  collectReadOnlySupabaseInspection,
  readLocalExpressInspectToken,
  verifyProjectIdentity,
  type ProjectSummary,
  type ReadOnlyInspectionReport,
} from "../server/supabaseReadOnlyInspect.ts";

export {
  EXPECTED_SUPABASE_PROJECT_REF,
  EXPECTED_SUPABASE_PROJECT_URL,
  assertReadOnlySql,
  verifyProjectIdentity,
  type ProjectSummary,
};

async function tryInspectViaMainExpressProcess(): Promise<ReadOnlyInspectionReport | null> {
  const token = readLocalExpressInspectToken();
  if (!token) return null;

  const candidatePorts = Array.from(
    new Set(
      [
        Number(process.env.DEFAULT_APP_PORT || 3000),
        3000,
        Number(process.env.PORT || 3000),
      ].filter((p) => Number.isFinite(p) && p > 0)
    )
  );

  for (const port of candidatePorts) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/internal/supabase-inspect`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as ReadOnlyInspectionReport;
      if (
        data &&
        typeof data.exitCode === "number" &&
        Array.isArray(data.lines) &&
        data.executionContext === "main-express-process"
      ) {
        return data;
      }
    } catch {
      // Try next candidate port
    }
  }

  return null;
}

export async function runReadOnlySupabaseInspection(): Promise<number> {
  const expressReport = await tryInspectViaMainExpressProcess();
  const report = expressReport ?? (await collectReadOnlySupabaseInspection("standalone-cli"));

  for (const line of report.lines) {
    console.log(line);
  }
  return report.exitCode;
}

const isMain =
  typeof process.argv[1] === "string" &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  runReadOnlySupabaseInspection()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(
        "Read-only Supabase inspection failed:",
        redactPreflightSecrets(err instanceof Error ? err.message : String(err))
      );
      process.exit(1);
    });
}
