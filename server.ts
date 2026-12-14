import "./server/loadEnv.ts";
import express from "express";
import fs from "fs";
import path from "path";
import { pathToFileURL } from "node:url";
import {
  attachCommonErrorHandlers,
  buildSupabaseResendSmtpAuthPatch,
  createApp,
  ensurePublicSupabaseConfigHydrated,
  getResendSmtpReadiness,
} from "./server/app.ts";
import {
  getSupabaseAccessTokenDiagnostics,
  isProductionRuntime,
  isServerlessRuntime,
  syncSupabaseAuthSiteAndSmtp,
} from "./server/supabaseConfig.ts";
import { provisionLocalExpressInspectToken } from "./server/supabaseReadOnlyInspect.ts";

export {
  buildSupabaseResendSmtpAuthPatch,
  createApp,
  ensurePublicSupabaseConfigHydrated,
  getResendSmtpReadiness,
};

const PORT = Number(process.env.PORT || 3000);

export const app = createApp({ attachErrorHandlers: false });

let serverInitialized = false;

async function configureNodeHosting(expressApp: express.Express): Promise<void> {
  if (serverInitialized) return;
  serverInitialized = true;

  const publicDir = path.join(process.cwd(), "public");
  expressApp.use("/project-files/:id/assets", express.static(path.join(publicDir, "assets")));
  expressApp.use(express.static(publicDir));

  expressApp.get("/pages", (_req, res) => {
    res.redirect("/pages/index.html");
  });

  expressApp.get("/pages/*", (_req, res) => {
    const indexHtml = path.join(publicDir, "pages", "index.html");
    if (fs.existsSync(indexHtml)) {
      return res.sendFile(indexHtml);
    }
    return res.status(404).send("No reconstructed HTML page exists at this route.");
  });

  if (!isProductionRuntime()) {
    expressApp.use("/assets", (_req, res) => {
      res.status(404).type("text/plain").send("Asset not found");
    });
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    expressApp.use(vite.middlewares);
  } else {
    const distDir = path.join(process.cwd(), "dist");
    expressApp.use(express.static(distDir));
    expressApp.use("/assets", (_req, res) => {
      res.status(404).type("text/plain").send("Asset not found");
    });
    expressApp.get("*", (_req, res) => res.sendFile(path.join(distDir, "index.html")));
  }

  attachCommonErrorHandlers(expressApp);
}

export async function start(): Promise<void> {
  if (!isProductionRuntime()) {
    provisionLocalExpressInspectToken();
  }

  await ensurePublicSupabaseConfigHydrated().catch(() => {
    // Non-fatal: /api/supabase/health reports configuration status cleanly
  });

  await configureNodeHosting(app);

  app.listen(PORT, "0.0.0.0", () => {
    const tokenDiag = getSupabaseAccessTokenDiagnostics();
    console.log(`HuggingMind server listening on http://0.0.0.0:${PORT}`);
    console.log(
      `[Express Main Env] SUPABASE_ACCESS_TOKEN present=${tokenDiag.present} nonEmpty=${tokenDiag.nonEmpty} source=${tokenDiag.source}`
    );

    if (!isProductionRuntime() && tokenDiag.nonEmpty && getResendSmtpReadiness().configured) {
      void syncSupabaseAuthSiteAndSmtp()
        .then((syncRes) => {
          console.log(
            `[Supabase Auth Sync] ok=${syncRes.ok} smtpApplied=${syncRes.smtpApplied} provider=${syncRes.smtpProvider}`
          );
        })
        .catch(() => {});
    }

    // Stage 1/2/3 bootstrap & verification runs ONLY when explicitly opted-in during local dev.
    // Never runs automatically in Production, Serverless, or normal app boots.
    if (!isProductionRuntime() && process.env.HUGGINGMIND_AUTO_STAGE_VERIFY === "true") {
      void import("./server/stageVerification.ts")
        .then(async (mod) => {
          await mod.runSupabasePreflightReadOnly();
          await mod.runSupabaseStage1CreateProject();
          await mod.runSupabaseStage2ApplyMigrations();
          await mod.runSupabaseStage3AuthAndVerify(`http://127.0.0.1:${PORT}`);
        })
        .catch((err) => {
          console.warn(
            "Supabase Stage verification notice:",
            err instanceof Error ? err.message : String(err)
          );
        });
    }
  });
}

function isDirectMainExecution(): boolean {
  if (isServerlessRuntime()) return false;
  if (typeof require !== "undefined" && typeof module !== "undefined" && require.main === module) {
    return true;
  }
  const entryArg = process.argv[1];
  if (!entryArg) return false;
  try {
    return pathToFileURL(path.resolve(entryArg)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isDirectMainExecution()) {
  void start();
}
