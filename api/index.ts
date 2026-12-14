import type { IncomingMessage, ServerResponse } from "node:http";
import { app } from "../server/app.ts";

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
 * Does NOT call `app.listen()`, does NOT load Vite, and does NOT auto-execute Stage 1/2/3 tests.
 * Reconstructs `/api/...` ONLY when invoked via `/api` or `/api/index` with a valid `__vercel_path`.
 */
export default function handler(req: IncomingMessage, res: ServerResponse) {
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
    return app(req as any, res as any);
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : "Serverless handler failure";
    const safeMsg = rawMsg
      .replace(/hf_[a-zA-Z0-9_-]{6,}/g, "hf_[REDACTED]")
      .replace(/Bearer\s+[^\s"']+/gi, "Bearer [REDACTED]")
      .replace(/postgresql:\/\/[^@\s]+@/gi, "postgresql://[REDACTED]@")
      .replace(/sbp_[a-zA-Z0-9_-]+/g, "sbp_[REDACTED]")
      .replace(/sb_secret_[a-zA-Z0-9_-]+/g, "sb_secret_[REDACTED]");
    console.error(`[api/index] handler failure: ${safeMsg}`);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Internal API handler error." }));
    }
  }
}
