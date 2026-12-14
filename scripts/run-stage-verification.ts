import http from "node:http";
import type { AddressInfo } from "node:net";
import "dotenv/config";
import { createApp } from "../server/app.ts";
import { ensurePublicSupabaseConfigHydrated, redactPreflightSecrets } from "../server/supabaseConfig.ts";
import {
  runSupabasePreflightReadOnly,
  runSupabaseStage1CreateProject,
  runSupabaseStage2ApplyMigrations,
  runSupabaseStage3AuthAndVerify,
} from "../server/stageVerification.ts";

async function main() {
  const forceAll = process.argv.includes("--force");
  if (forceAll) {
    console.log("Running full Supabase Stage 1/2/3 verification explicitly...");
  } else {
    console.log("Running Supabase Stage 1/2/3 verification explicitly (using cached pass markers if present)...");
  }

  await ensurePublicSupabaseConfigHydrated();

  const externalBaseUrl = (process.env.VERIFY_BASE_URL || "").trim().replace(/\/+$/, "");
  let ephemeralServer: http.Server | null = null;
  let targetBaseUrl = externalBaseUrl;

  if (!targetBaseUrl) {
    const app = createApp({ attachErrorHandlers: true });
    ephemeralServer = await new Promise<http.Server>((resolve, reject) => {
      const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
      srv.on("error", reject);
    });
    const addr = ephemeralServer.address() as AddressInfo;
    targetBaseUrl = `http://127.0.0.1:${addr.port}`;
  }

  try {
    const preflight = await runSupabasePreflightReadOnly();
    console.log(
      `Preflight: tokenReadable=${preflight.tokenReadable}, existingProject=${preflight.existingProject?.id || "none"}`
    );

    await runSupabaseStage1CreateProject();
    console.log("Stage 1 check completed.");

    await runSupabaseStage2ApplyMigrations();
    console.log("Stage 2 check completed.");

    await runSupabaseStage3AuthAndVerify(targetBaseUrl);
    console.log("Stage 3 verification completed. Inspect /tmp/huggingmind-stage3-status.json for details.");
  } finally {
    if (ephemeralServer) {
      await new Promise<void>((resolve) => ephemeralServer!.close(() => resolve()));
    }
  }
}

main().catch((err) => {
  console.error(
    "Stage verification failed:",
    redactPreflightSecrets(err instanceof Error ? err.message : String(err))
  );
  process.exit(1);
});
