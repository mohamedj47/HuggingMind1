import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";

type ExpressHandler = (req: IncomingMessage, res: ServerResponse) => unknown;

function redactErrorMessage(rawMsg: string): string {
  return rawMsg
    .replace(/hf_[a-zA-Z0-9_-]{6,}/g, "hf_[REDACTED]")
    .replace(/Bearer\s+[^\s"']+/gi, "Bearer [REDACTED]")
    .replace(/postgresql:\/\/[^@\s]+@/gi, "postgresql://[REDACTED]@")
    .replace(/sbp_[a-zA-Z0-9_-]+/g, "sbp_[REDACTED]")
    .replace(/sb_secret_[a-zA-Z0-9_-]+/g, "sb_secret_[REDACTED]")
    .replace(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g, "[REDACTED_JWT]");
}

let cachedAppPromise: Promise<ExpressHandler> | null = null;

async function resolveExpressApp(): Promise<ExpressHandler> {
  if (cachedAppPromise) {
    return cachedAppPromise;
  }

  cachedAppPromise = (async () => {
    // 1. Prefer the build-time CommonJS bundle (api/_app.cjs) so Vercel Serverless
    //    never encounters Node ESM `.ts` extension / TS5096 resolution errors.
    const tryLoadBundledCjs = (): ExpressHandler | null => {
      try {
        if (typeof require === "function") {
          const mod = require("./_app.cjs") as { app?: ExpressHandler; default?: ExpressHandler };
          if (typeof mod?.app === "function") return mod.app;
          if (typeof mod?.default === "function") return mod.default;
        }
      } catch {
        // Fall through to ESM createRequire check
      }

      const metaUrl = typeof import.meta !== "undefined" ? import.meta.url : undefined;
      if (metaUrl) {
        try {
          const localRequire = createRequire(metaUrl);
          const mod = localRequire("./_app.cjs") as {
            app?: ExpressHandler;
            default?: ExpressHandler;
          };
          if (typeof mod?.app === "function") return mod.app;
          if (typeof mod?.default === "function") return mod.default;
        } catch {
          // Bundle not present yet (e.g., local tsx verification before npm run build)
        }
      }

      return null;
    };

    const bundled = tryLoadBundledCjs();
    if (bundled) {
      return bundled;
    }

    // 2. Local tsx / development fallback when running unbundled TypeScript tests.
    //    Split specifier prevents Vercel's static bundler from choking on `.ts` extensions.
    const devEntry = "../server/" + "app.ts";
    const devMod = (await import(/* @vite-ignore */ devEntry)) as {
      app?: ExpressHandler;
      default?: ExpressHandler;
    };
    const resolved = devMod?.app || devMod?.default;
    if (typeof resolved !== "function") {
      throw new Error("Express server app export is unavailable.");
    }
    return resolved;
  })().catch((err) => {
    cachedAppPromise = null;
    throw err;
  });

  return cachedAppPromise;
}

function sanitizeVercelApiSubpath(rawValue: string): { ok: true; subpath: string } | { ok: false } {
  if (/[\u0000-\u001f\u007f\\]/.test(rawValue) || rawValue.includes("..")) {
    return { ok: false };
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawValue);
  } catch {
    return { ok: false };
  }

  if (
    /[\u0000-\u001f\u007f\\:]/.test(decoded) ||
    decoded.includes("..") ||
    decoded.startsWith("//")
  ) {
    return { ok: false };
  }

  const trimmed = decoded.replace(/^\/+/, "");
  if (trimmed === "") {
    return { ok: true, subpath: "" };
  }

  if (!/^[a-zA-Z0-9._/-]+$/.test(trimmed)) {
    return { ok: false };
  }

  const segments = trimmed.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) {
    return { ok: false };
  }

  // Verify the resolved URL strictly remains inside /api
  const checkUrl = new URL(`/api/${trimmed}`, "https://huggingmind.local");
  if (!checkUrl.pathname.startsWith("/api/")) {
    return { ok: false };
  }

  return { ok: true, subpath: trimmed };
}

/**
 * Vercel Serverless Function entrypoint for `/api` and `/api/*`.
 * Loads the esbuild-bundled CommonJS Express app (`./_app.cjs`) in production builds
 * and falls back cleanly to `../server/app.ts` in local tsx runs.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.url) {
    let parsed: URL;
    try {
      parsed = new URL(req.url, "https://huggingmind.local");
    } catch {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Malformed request URL." }));
      return;
    }

    const isVercelRewriteOrigin =
      parsed.pathname === "/api" || parsed.pathname === "/api/index";
    const rewrittenValues = parsed.searchParams.getAll("__vercel_path");

    if (isVercelRewriteOrigin && rewrittenValues.length > 0) {
      if (rewrittenValues.length > 1) {
        res.statusCode = 400;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "Invalid API route parameter." }));
        return;
      }

      const checked = sanitizeVercelApiSubpath(rewrittenValues[0]);
      if (!checked.ok) {
        res.statusCode = 400;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "Invalid API route path." }));
        return;
      }

      parsed.searchParams.delete("__vercel_path");
      const restQuery = parsed.searchParams.toString();
      const targetPath = checked.subpath ? `/api/${checked.subpath}` : "/api";
      req.url = `${targetPath}${restQuery ? `?${restQuery}` : ""}`;
    } else if (!isVercelRewriteOrigin && parsed.searchParams.has("__vercel_path")) {
      // Never allow __vercel_path on direct routes such as /api/health
      parsed.searchParams.delete("__vercel_path");
      const restQuery = parsed.searchParams.toString();
      req.url = `${parsed.pathname}${restQuery ? `?${restQuery}` : ""}`;
    }
  }

  try {
    const app = await resolveExpressApp();
    await new Promise<void>((resolve, reject) => {
      if (res.writableEnded) {
        resolve();
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        res.off("finish", done);
        res.off("close", done);
        resolve();
      };
      res.on("finish", done);
      res.on("close", done);
      try {
        app(req, res);
        if (res.writableEnded) {
          done();
        }
      } catch (innerErr) {
        settled = true;
        res.off("finish", done);
        res.off("close", done);
        reject(innerErr);
      }
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : "Serverless handler failure";
    const safeMsg = redactErrorMessage(rawMsg);
    console.error(`[api/index] handler failure: ${safeMsg}`);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Internal API handler error." }));
    }
  }
}
