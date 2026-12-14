import express from "express";
import crypto from "node:crypto";
import path from "path";
import fs from "fs";
import {
  getChatModels,
  getHubRepoFiles,
  getInferenceStatus,
  getModelFiles,
  isSupportedResourceType,
  searchHubResources,
} from "../services/huggingface.ts";
import { handleChatHttpRequest } from "../services/ai/httpChatHandler.ts";
import {
  buildOpenAIError,
  createOpenAIApiKeyMiddleware,
  createOpenAIRateLimiter,
  handleOpenAIChatCompletions,
  handleOpenAIListModels,
} from "../services/ai/openaiGateway.ts";
import {
  serverProviderRegistry,
  type ServerProviderRegistry,
} from "../services/ai/registry.ts";
import type { AIProviderId } from "../types/ai.ts";
import {
  createServerAdminClient,
  createServerUserClient,
  deleteAccountServerSide,
  getSupabaseServerStatus,
  requireSupabaseAuth,
  testSupabaseConnection,
  type AuthenticatedRequest,
} from "../services/supabaseServer.ts";
import {
  ModerationServiceError,
  VALID_REPORT_STATUSES,
  canModerateRole,
  validateModerationActionPayload,
  validateReportPayload,
  type ModerationStoreAdapter,
} from "../services/moderationService.ts";
import { createSupabaseModerationStore } from "../services/moderationServerStore.ts";
import {
  ApiKeyServiceError,
  createApiKey,
  createSupabaseApiKeyStore,
  getApiKeySubsystemCapabilities,
  hashApiKey,
  listApiKeys,
  logApiKeyEnvReadinessOnce,
  revokeApiKey,
  timingSafeHexEquals,
  updateApiKeyName,
  updateApiKeyScopes,
  validateApiKey,
  type ApiKeyStoreAdapter,
} from "../services/apiKeyService.ts";
import { API_KEY_SCOPE_DEFINITIONS } from "../types/apiKeys.ts";
import { createRateLimiter, type RateLimitStore } from "./rateLimit.ts";
import {
  buildSupabaseResendSmtpAuthPatch,
  ensurePublicSupabaseConfigHydrated,
  getResendSmtpReadiness,
  getSupabaseAccessTokenDiagnostics,
  isProductionRuntime,
  isSecretLikeSupabaseKey,
  isServerlessRuntime,
  redactPreflightSecrets,
  syncSupabaseAuthSiteAndSmtp,
} from "./supabaseConfig.ts";
import {
  collectReadOnlySupabaseInspection,
  readLocalExpressInspectToken,
} from "./supabaseReadOnlyInspect.ts";
import {
  applyPendingMigrationsViaMainExpress,
  diagnoseSupabaseDbAuth,
  runPreMigrationPgCheck,
  verifyActivatedMigrationsViaPg,
} from "./supabaseDbMigrate.ts";
import {
  createPresignedR2Url,
  getServerStorageCapabilities,
  readR2Config,
} from "./r2Storage.ts";
import {
  buildRepoStorageObjectPath,
  sanitizeRepoRelativeFilePath,
} from "../lib/repoStorageConfig.ts";
import { createClient } from "@supabase/supabase-js";
import type { Database, ReportStatus } from "../types/database.ts";

export {
  buildSupabaseResendSmtpAuthPatch,
  ensurePublicSupabaseConfigHydrated,
  getResendSmtpReadiness,
};

const SIMULATED_MOCKS = [
  {
    id: "mock-1795107823123-olgm2",
    url: "/api/v1/items",
    method: "GET",
    description: "Simulated JSON response",
    responseBody:
      '{\n  "simulated": true,\n  "items": [\n    {\n      "id": 1,\n      "name": "Sample Item"\n    }\n  ]\n}',
    statusCode: 200,
    headers: { "Content-Type": "application/json" },
    delayMs: 80,
    enabled: true,
    sourceType: "SIMULATED_MOCK",
  },
  {
    id: "mock-1",
    url: "/api/v1/user/profile",
    method: "GET",
    description: "User profile and authentication session payload",
    statusCode: 200,
    headers: { "Content-Type": "application/json" },
    delayMs: 120,
    enabled: true,
    responseBody:
      '{\n  "status": "success",\n  "user": {\n    "id": "usr_98241",\n    "name": "Cloner Admin",\n    "email": "admin@intercept.local",\n    "role": "engineer",\n    "permissions": [\n      "read",\n      "write",\n      "clone",\n      "intercept"\n    ],\n    "avatar": "/assets/avatar-default.png"\n  },\n  "sessionExpiresAt": "2026-12-31T23:59:59Z"\n}',
    sourceType: "SIMULATED_MOCK",
  },
  {
    id: "mock-2",
    url: "/api/v1/analytics/metrics",
    method: "GET",
    description: "System traffic telemetry and crawl stats",
    statusCode: 200,
    headers: { "Content-Type": "application/json" },
    delayMs: 80,
    enabled: true,
    responseBody:
      '{\n  "totalRequests": 14290,\n  "interceptedCount": 842,\n  "cacheHitRate": "94.2%",\n  "activeSessions": 38,\n  "bandwidthSavedKb": 45290\n}',
    sourceType: "SIMULATED_MOCK",
  },
  {
    id: "mock-3",
    url: "/api/v1/checkout/session",
    method: "POST",
    description: "Simulated e-commerce checkout response",
    statusCode: 201,
    headers: { "Content-Type": "application/json" },
    delayMs: 250,
    enabled: true,
    responseBody:
      '{\n  "status": "completed",\n  "transactionId": "tx_77391942",\n  "currency": "USD",\n  "amount": 89.99,\n  "items": [\n    {\n      "id": "item_1",\n      "name": "Standard Subscription",\n      "quantity": 1\n    }\n  ]\n}',
    sourceType: "SIMULATED_MOCK",
  },
  {
    id: "mock-4",
    url: "/api/v1/notifications",
    method: "GET",
    description: "Real-time alert notifications payload",
    statusCode: 200,
    headers: { "Content-Type": "application/json" },
    delayMs: 50,
    enabled: true,
    responseBody:
      '{\n  "notifications": [\n    {\n      "id": "nt_1",\n      "title": "DOM Snapshot Completed",\n      "time": "2 mins ago",\n      "unread": true\n    },\n    {\n      "id": "nt_2",\n      "title": "14 Network Assets Captured",\n      "time": "12 mins ago",\n      "unread": false\n    }\n  ]\n}',
    sourceType: "SIMULATED_MOCK",
  },
];

function timingSafeBearerMatch(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || !authHeader.startsWith("Bearer ") || !expectedToken) {
    return false;
  }
  const providedToken = authHeader.slice("Bearer ".length).trim();
  const providedBuf = Buffer.from(providedToken, "utf8");
  const expectedBuf = Buffer.from(expectedToken, "utf8");
  return (
    providedBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(providedBuf, expectedBuf)
  );
}

/**
 * Protects development mock & report diagnostics routes in Production / Serverless
 * unless explicitly authorized via server-side INTERNAL_DIAGNOSTICS_TOKEN.
 */
function requireDevOrDiagnosticsToken(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  if (!isProductionRuntime()) {
    return next();
  }

  const configuredToken = (process.env.INTERNAL_DIAGNOSTICS_TOKEN || "").trim();
  if (configuredToken && timingSafeBearerMatch(req.headers.authorization, configuredToken)) {
    return next();
  }

  return res.status(403).json({
    error: "Diagnostics and mock endpoints are disabled in production.",
  });
}

export interface CreateAppOptions {
  attachErrorHandlers?: boolean;
  searchRateLimitStore?: RateLimitStore;
  chatRateLimitStore?: RateLimitStore;
  apiKeysReadRateLimitStore?: RateLimitStore;
  apiKeysWriteRateLimitStore?: RateLimitStore;
  apiKeysVerifyRateLimitStore?: RateLimitStore;
  v1ModelsRateLimitStore?: RateLimitStore;
  v1InferenceRateLimitStore?: RateLimitStore;
  apiKeyStoreOverride?: ApiKeyStoreAdapter;
  moderationStoreOverride?: ModerationStoreAdapter;
  authMiddlewareOverride?: express.RequestHandler;
  aiRegistryOverride?: ServerProviderRegistry;
}

function parseConfiguredCorsOrigins(): Set<string> {
  const candidates = [
    process.env.CORS_ALLOWED_ORIGIN || "",
    process.env.APP_URL || "",
    process.env.VITE_APP_URL || "",
  ]
    .join(",")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  const allowed = new Set<string>();
  for (const item of candidates) {
    try {
      const parsed = new URL(item);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        allowed.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin values
    }
  }
  return allowed;
}

function resolvePublicSiteBaseUrl(req: express.Request): string {
  const configured = (process.env.APP_URL || process.env.VITE_APP_URL || "").trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
    } catch {
      // Fall through to request host
    }
  }
  const host = (req.get("host") || "").replace(/[\r\n"'<>]/g, "").trim();
  if (host) {
    const proto = req.protocol === "https" ? "https" : "http";
    return `${proto}://${host}`;
  }
  return "https://huggingmind.app";
}

export function attachCommonErrorHandlers(targetApp: express.Express): void {
  targetApp.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      const isV1Gateway = req.path.startsWith("/api/v1/");
      if (
        err &&
        typeof err === "object" &&
        "type" in err &&
        (err as { type?: string }).type === "entity.too.large"
      ) {
        if (isV1Gateway) {
          return res.status(413).json(
            buildOpenAIError({
              message: "Request body is too large.",
              type: "invalid_request_error",
              code: "payload_too_large",
            })
          );
        }
        return res.status(413).json({ error: "Request body is too large." });
      }
      if (err instanceof SyntaxError) {
        if (isV1Gateway) {
          return res.status(400).json(
            buildOpenAIError({
              message: "Malformed JSON request body.",
              type: "invalid_request_error",
              code: "invalid_json",
            })
          );
        }
        return res.status(400).json({ error: "Malformed JSON request body." });
      }
      return next(err);
    }
  );
}

export function createApp(options: CreateAppOptions = {}): express.Express {
  const expressApp = express();

  expressApp.disable("x-powered-by");
  if (isServerlessRuntime() || process.env.TRUST_PROXY === "1") {
    expressApp.set("trust proxy", 1);
  } else {
    expressApp.set("trust proxy", false);
  }
  expressApp.use(express.json({ limit: "256kb" }));

  const configuredCorsOrigins = parseConfiguredCorsOrigins();

  expressApp.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

    const requestOrigin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (requestOrigin) {
      res.setHeader("Vary", "Origin");
      const hostHeader = (req.get("host") || "").trim();
      const sameOriginUrl = hostHeader ? `${req.protocol}://${hostHeader}` : "";
      if (requestOrigin === sameOriginUrl || configuredCorsOrigins.has(requestOrigin)) {
        res.setHeader("Access-Control-Allow-Origin", requestOrigin);
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
      }
    }

    if (req.method === "OPTIONS") {
      return res.status(204).end();
    }
    next();
  });

  const searchRateLimit = createRateLimiter({
    windowMs: 60_000,
    max: 90,
    keyPrefix: "hf-search",
    store: options.searchRateLimitStore,
  });

  const chatRateLimit = createRateLimiter({
    windowMs: 60_000,
    max: 30,
    keyPrefix: "hf-chat",
    store: options.chatRateLimitStore,
  });

  const apiKeysReadRateLimit = createRateLimiter({
    windowMs: 60_000,
    max: 60,
    keyPrefix: "hm-keys-read",
    store: options.apiKeysReadRateLimitStore,
  });

  const apiKeysWriteRateLimit = createRateLimiter({
    windowMs: 60_000,
    max: 20,
    keyPrefix: "hm-keys-write",
    store: options.apiKeysWriteRateLimitStore,
  });

  const apiKeysVerifyRateLimit = createRateLimiter({
    windowMs: 60_000,
    max: 30,
    keyPrefix: "hm-keys-verify",
    store: options.apiKeysVerifyRateLimitStore,
  });

  const v1ModelsRateLimit = createOpenAIRateLimiter({
    windowMs: 60_000,
    max: 60,
    keyPrefix: "hm-v1-models",
    store: options.v1ModelsRateLimitStore,
  });

  const v1InferenceRateLimit = createOpenAIRateLimiter({
    windowMs: 60_000,
    max: 30,
    keyPrefix: "hm-v1-chat",
    store: options.v1InferenceRateLimitStore,
  });

  const requireV1ModelsToken = createOpenAIApiKeyMiddleware({
    acceptedScopeSets: [["read:inference"], ["read:models"]],
    store: options.apiKeyStoreOverride,
  });

  const requireV1InferenceToken = createOpenAIApiKeyMiddleware({
    acceptedScopeSets: [["read:inference"]],
    store: options.apiKeyStoreOverride,
  });

  const gatewayRegistry = options.aiRegistryOverride ?? serverProviderRegistry;

  const resolveUserReadApiKeyStore = (req: AuthenticatedRequest): ApiKeyStoreAdapter | null => {
    if (options.apiKeyStoreOverride) return options.apiKeyStoreOverride;
    if (!req.accessToken) return null;
    const client = createServerUserClient(req.accessToken);
    return client ? createSupabaseApiKeyStore(client) : null;
  };

  const resolveAdminWriteApiKeyStore = (): ApiKeyStoreAdapter | null => {
    if (options.apiKeyStoreOverride) return options.apiKeyStoreOverride;
    const adminClient = createServerAdminClient();
    return adminClient ? createSupabaseApiKeyStore(adminClient) : null;
  };

  const apiKeysAuth = options.authMiddlewareOverride || requireSupabaseAuth;
  logApiKeyEnvReadinessOnce();

  const resolveModerationStore = (req: AuthenticatedRequest): ModerationStoreAdapter | null => {
    if (options.moderationStoreOverride) return options.moderationStoreOverride;
    const adminClient = createServerAdminClient();
    if (!adminClient) return null;
    const userClient = req.accessToken ? createServerUserClient(req.accessToken) : null;
    return createSupabaseModerationStore(adminClient, userClient);
  };

  // Core platform health (safe boolean capability flags only, never expose secrets)
  expressApp.get("/api/health", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const supabaseStatus = getSupabaseServerStatus();
    const aiStatus = gatewayRegistry.getStatus();
    const keyCaps = getApiKeySubsystemCapabilities();
    const storageCaps = readR2Config();
    const tokenDiag = getSupabaseAccessTokenDiagnostics();
    res.json({
      status: "ok",
      mode: "huggingmind-platform",
      runtime: isServerlessRuntime() ? "serverless" : "node",
      services: {
        supabaseConfigured: supabaseStatus.configured,
        supabaseAdminConfigured: supabaseStatus.adminConfigured,
        supabaseAccessTokenConfigured: tokenDiag.nonEmpty,
        aiLiveProvidersConfigured: aiStatus.configuredLiveProviders.length > 0,
        externalR2Configured: storageCaps.configured,
        apiKeySigningConfigured: keyCaps.hashSecretConfigured,
      },
    });
  });

  // Crawler SEO routes (dynamic origin-aware fallbacks alongside static public/* files)
  expressApp.get("/robots.txt", (req, res) => {
    const baseUrl = resolvePublicSiteBaseUrl(req);
    res.type("text/plain; charset=utf-8");
    res.send(
      [
        "User-agent: *",
        "Allow: /",
        "Disallow: /api/",
        "Disallow: /settings/",
        "Disallow: /moderation",
        "Disallow: /auth/",
        "Disallow: /new",
        "",
        `Sitemap: ${baseUrl}/sitemap.xml`,
      ].join("\n")
    );
  });

  expressApp.get("/sitemap.xml", (req, res) => {
    const baseUrl = resolvePublicSiteBaseUrl(req);
    const urls = [
      { path: "/", priority: "1.0", changefreq: "daily" },
      { path: "/models", priority: "0.9", changefreq: "daily" },
      { path: "/datasets", priority: "0.9", changefreq: "daily" },
      { path: "/spaces", priority: "0.9", changefreq: "daily" },
      { path: "/search", priority: "0.8", changefreq: "daily" },
      { path: "/community", priority: "0.8", changefreq: "daily" },
      { path: "/collections", priority: "0.7", changefreq: "weekly" },
      { path: "/chat", priority: "0.8", changefreq: "weekly" },
      { path: "/docs", priority: "0.8", changefreq: "weekly" },
      { path: "/pricing", priority: "0.6", changefreq: "monthly" },
      { path: "/limits", priority: "0.6", changefreq: "monthly" },
      { path: "/about", priority: "0.6", changefreq: "monthly" },
      { path: "/privacy", priority: "0.5", changefreq: "monthly" },
      { path: "/terms", priority: "0.5", changefreq: "monthly" },
      { path: "/contact", priority: "0.5", changefreq: "monthly" },
    ];
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...urls.map(
        (u) =>
          `  <url><loc>${baseUrl}${u.path}</loc><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`
      ),
      "</urlset>",
    ].join("\n");
    res.type("application/xml; charset=utf-8");
    res.send(xml);
  });

  // Protected dev/QA mock & artifact report routes
  expressApp.get("/api/mocks", requireDevOrDiagnosticsToken, (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, source: "SIMULATED_MOCK_REGISTRY", mocks: SIMULATED_MOCKS });
  });

  expressApp.get("/api/reports", requireDevOrDiagnosticsToken, (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const safeRead = (rel: string) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(process.cwd(), rel), "utf8"));
      } catch {
        return null;
      }
    };
    res.json({
      project: safeRead("reports/project-metadata.json"),
      sitemap: safeRead("sitemap.json"),
      assetManifestSummary: (() => {
        const m = safeRead("asset-manifest.json");
        return m
          ? {
              totalDiscovered: m.totalDiscovered,
              downloadedCount: m.downloadedCount,
              byCategory: m.byCategory,
            }
          : null;
      })(),
      interceptedRequestsCount: (safeRead("reports/intercepted-network.json") || []).length,
      comparisonsCount: (safeRead("reports/visual-comparisons.json") || []).length,
    });
  });

  expressApp.all("/api/mock/*", requireDevOrDiagnosticsToken, async (req, res) => {
    const reqPath = req.path.replace(/^\/api\/mock/, "") || "/";
    const method = req.method.toUpperCase();
    const matched = SIMULATED_MOCKS.find(
      (m) => m.enabled !== false && m.method === method && (m.url === reqPath || m.url === "/" + reqPath)
    );
    if (!matched) {
      return res
        .status(404)
        .json({ error: "No mock route matched", method, path: reqPath, simulated: true });
    }
    if (matched.delayMs > 0) await new Promise((r) => setTimeout(r, matched.delayMs));
    res.setHeader("X-Response-Origin", "SIMULATED_MOCK_SERVER");
    try {
      return res.status(matched.statusCode || 200).json(JSON.parse(matched.responseBody));
    } catch {
      return res.status(matched.statusCode || 200).send(matched.responseBody);
    }
  });

  // OpenAI-compatible Universal Inference Gateway (authenticated via HuggingMind API Keys)
  expressApp.get(
    "/api/v1/models",
    requireV1ModelsToken,
    v1ModelsRateLimit,
    async (req, res) => {
      await handleOpenAIListModels(req, res, gatewayRegistry);
    }
  );

  expressApp.post(
    "/api/v1/chat/completions",
    requireV1InferenceToken,
    v1InferenceRateLimit,
    async (req, res) => {
      await handleOpenAIChatCompletions(req, res, gatewayRegistry);
    }
  );

  // Unified AI Provider Architecture API routes (Phase 1)
  expressApp.get("/api/ai/status", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(gatewayRegistry.getStatus());
  });

  expressApp.get("/api/ai/models", searchRateLimit, async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
      const rawProvider =
        typeof req.query.provider === "string" ? req.query.provider.trim().toLowerCase() : "";

      if (rawProvider) {
        const validProviders = new Set<string>([
          "huggingface",
          "groq",
          "openrouter",
          "preview",
          "browser-local",
          "ollama",
        ]);
        if (!validProviders.has(rawProvider)) {
          res.setHeader("Cache-Control", "no-store");
          return res.status(400).json({
            available: false,
            liveAvailable: false,
            previewOnly: false,
            defaultProvider: null,
            defaultModel: null,
            providers: gatewayRegistry.getProviderSnapshots(),
            models: [],
            error: `Unsupported provider "${rawProvider}".`,
          });
        }
        if (rawProvider === "browser-local" || rawProvider === "ollama") {
          res.setHeader("Cache-Control", "no-store");
          return res.status(400).json({
            available: false,
            liveAvailable: false,
            previewOnly: false,
            defaultProvider: null,
            defaultModel: null,
            providers: gatewayRegistry.getProviderSnapshots(),
            models: [],
            error: "Browser/Local AI and Ollama models run in the browser and are separated from the server registry.",
          });
        }
      }

      const result = await gatewayRegistry.listModels({
        provider: (rawProvider || undefined) as AIProviderId | undefined,
        forceRefresh,
      });

      res.setHeader(
        "Cache-Control",
        result.liveAvailable ? "public, max-age=120, stale-while-revalidate=300" : "no-store"
      );
      const httpCode = rawProvider && !result.available ? 503 : result.available ? 200 : 503;
      return res.status(httpCode).json(result);
    } catch {
      res.setHeader("Cache-Control", "no-store");
      return res.status(503).json({
        available: false,
        liveAvailable: false,
        previewOnly: false,
        defaultProvider: null,
        defaultModel: null,
        providers: gatewayRegistry.getProviderSnapshots(),
        models: [],
        error: "Unable to load compatible chat models right now.",
      });
    }
  });

  expressApp.post("/api/ai/chat", chatRateLimit, async (req, res) => {
    await handleChatHttpRequest(req, res, { registry: gatewayRegistry });
  });

  // Legacy Hugging Face Hub / Chat API routes (internally backed by Unified AI Provider layer)
  expressApp.get("/api/hf/status", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(getInferenceStatus());
  });

  expressApp.get("/api/hf/chat-models", searchRateLimit, async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
      const result = await getChatModels(forceRefresh);
      res.setHeader(
        "Cache-Control",
        result.liveAvailable ? "public, max-age=120, stale-while-revalidate=300" : "no-store"
      );
      return res.status(result.available ? 200 : 503).json(result);
    } catch {
      res.setHeader("Cache-Control", "no-store");
      return res.status(503).json({
        available: false,
        source: "unavailable",
        defaultModel: null,
        models: [],
        error: "Unable to load compatible chat models right now.",
      });
    }
  });

  expressApp.get("/api/hf/search", searchRateLimit, async (req, res) => {
    const rawType = typeof req.query.type === "string" ? req.query.type : "models";
    if (!isSupportedResourceType(rawType)) {
      res.setHeader("Cache-Control", "no-store");
      return res
        .status(400)
        .json({ error: "Invalid resource type. Supported values: models, datasets, spaces." });
    }

    const query =
      typeof req.query.q === "string"
        ? req.query.q
        : typeof req.query.search === "string"
          ? req.query.search
          : "";
    const sort = typeof req.query.sort === "string" ? req.query.sort : "trendingScore";
    const direction = typeof req.query.direction === "string" ? req.query.direction : "-1";
    const filter = typeof req.query.filter === "string" ? req.query.filter : "";
    const cursor = typeof req.query.cursor === "string" ? req.query.cursor : "";
    const parsedLimit =
      typeof req.query.limit === "string" && req.query.limit.trim() !== ""
        ? Number(req.query.limit)
        : 24;
    const limit = Number.isFinite(parsedLimit) ? parsedLimit : 24;

    try {
      const result = await searchHubResources({
        type: rawType,
        query,
        sort,
        direction,
        filter,
        limit,
        cursor,
      });
      res.setHeader(
        "Cache-Control",
        result.mode === "live" ? "public, max-age=30, stale-while-revalidate=60" : "no-store"
      );
      return res.json(result);
    } catch (err) {
      const safeMsg = err instanceof Error ? redactPreflightSecrets(err.message) : "Unknown error";
      console.error(`[api/hf/search] unexpected proxy failure: ${safeMsg}`);
      res.setHeader("Cache-Control", "no-store");
      const normalizedType =
        rawType.toLowerCase().trim() === "dataset" || rawType.toLowerCase().trim() === "datasets"
          ? "datasets"
          : rawType.toLowerCase().trim() === "space" || rawType.toLowerCase().trim() === "spaces"
            ? "spaces"
            : "models";
      return res.status(200).json({
        mode: "fallback",
        source: "local-preview",
        type: normalizedType,
        query: query.trim().slice(0, 160),
        sort,
        filter: filter.trim().slice(0, 200),
        items: [],
        nextCursor: null,
        hasMore: false,
        errorCode: "proxy_error",
        error: "Hugging Face catalog proxy encountered an internal error; showing available native resources.",
      });
    }
  });

  expressApp.get("/api/hf/repo-files", searchRateLimit, async (req, res) => {
    const rawType = typeof req.query.type === "string" ? req.query.type.trim() : "models";
    if (!isSupportedResourceType(rawType)) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(400).json({
        available: false,
        repoType: "models",
        repoId: "",
        modelId: "",
        revision: "main",
        totalFiles: 0,
        totalSizeBytes: 0,
        files: [],
        fallbackUrl: "https://huggingface.co/models",
        error: "Invalid resource type. Supported values: models, datasets, spaces.",
      });
    }

    const rawId =
      typeof req.query.id === "string"
        ? req.query.id
        : typeof req.query.repoId === "string"
          ? req.query.repoId
          : typeof req.query.modelId === "string"
            ? req.query.modelId
            : "";
    const repoId = rawId.trim();
    if (!repoId) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(400).json({
        available: false,
        repoType: rawType,
        repoId: "",
        modelId: "",
        revision: "main",
        totalFiles: 0,
        totalSizeBytes: 0,
        files: [],
        fallbackUrl: `https://huggingface.co/${rawType}`,
        error: "Missing id query parameter.",
      });
    }

    const result = await getHubRepoFiles(rawType, repoId);
    res.setHeader(
      "Cache-Control",
      result.available ? "public, max-age=120, stale-while-revalidate=300" : "no-store"
    );
    const statusCode = result.available
      ? 200
      : result.upstreamStatus === 400 ||
          result.upstreamStatus === 401 ||
          result.upstreamStatus === 403 ||
          result.upstreamStatus === 404
        ? result.upstreamStatus
        : 502;
    return res.status(statusCode).json(result);
  });

  expressApp.get("/api/hf/model-files", searchRateLimit, async (req, res) => {
    const modelId = typeof req.query.modelId === "string" ? req.query.modelId.trim() : "";
    if (!modelId) {
      res.setHeader("Cache-Control", "no-store");
      return res.status(400).json({
        available: false,
        repoType: "models",
        repoId: "",
        modelId: "",
        revision: "main",
        totalFiles: 0,
        totalSizeBytes: 0,
        files: [],
        fallbackUrl: "https://huggingface.co/models",
        error: "Missing modelId query parameter.",
      });
    }

    const result = await getModelFiles(modelId);
    res.setHeader(
      "Cache-Control",
      result.available ? "public, max-age=120, stale-while-revalidate=300" : "no-store"
    );
    const statusCode = result.available
      ? 200
      : result.upstreamStatus === 400 ||
          result.upstreamStatus === 401 ||
          result.upstreamStatus === 403 ||
          result.upstreamStatus === 404
        ? result.upstreamStatus
        : 502;
    return res.status(statusCode).json(result);
  });

  expressApp.post("/api/hf/chat", chatRateLimit, async (req, res) => {
    await handleChatHttpRequest(req, res);
  });

  // Supabase health & public client config routes
  expressApp.get("/api/supabase/health", async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    await ensurePublicSupabaseConfigHydrated();
    const status = await testSupabaseConnection();
    const smtp = getResendSmtpReadiness();
    const tokenDiag = getSupabaseAccessTokenDiagnostics();
    res.json({
      ...status,
      supabaseAccessToken: tokenDiag,
      smtp: {
        configured: smtp.configured,
        provider: smtp.provider,
        smtpHost: smtp.smtpHost,
        smtpPort: smtp.smtpPort,
        missingSecretKeys: smtp.missingSecretKeys,
      },
    });
  });

  expressApp.get("/api/supabase/config", async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    await ensurePublicSupabaseConfigHydrated();
    const url = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").trim();
    const publishableKey = (
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      ""
    ).trim();

    if (!url || !publishableKey || isSecretLikeSupabaseKey(publishableKey)) {
      return res.json({ configured: false });
    }

    return res.json({
      configured: true,
      url,
      publishableKey,
    });
  });

  // Dev-only internal preflight route (never mounted in production or serverless)
  if (!isProductionRuntime()) {
    expressApp.get("/api/internal/supabase-preflight", async (req, res) => {
      res.setHeader("Cache-Control", "no-store");

      const hasProxyHeaders = Boolean(
        req.headers["x-forwarded-for"] ||
          req.headers["x-forwarded-host"] ||
          req.headers["forwarded"]
      );
      const remote = req.socket.remoteAddress || "";
      const isLoopback =
        remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";

      try {
        const mod = await import("./stageVerification.ts");
        const tokenMatches = timingSafeBearerMatch(
          req.headers.authorization,
          mod.INTERNAL_PREFLIGHT_TOKEN
        );

        if (hasProxyHeaders || !isLoopback || !tokenMatches) {
          return res.status(403).json({
            error: "Forbidden: internal preflight endpoint is not accessible externally.",
          });
        }

        const report = await mod.runSupabasePreflightReadOnly();
        return res.json(report);
      } catch (err) {
        return res.status(500).json({
          error: redactPreflightSecrets(
            err instanceof Error ? err.message : "Preflight execution failed."
          ),
        });
      }
    });

    expressApp.get("/api/internal/supabase-inspect", async (req, res) => {
      res.setHeader("Cache-Control", "no-store");

      const hasProxyHeaders = Boolean(
        req.headers["x-forwarded-for"] ||
          req.headers["x-forwarded-host"] ||
          req.headers["forwarded"]
      );
      const remote = req.socket.remoteAddress || "";
      const isLoopback =
        remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
      const localToken = readLocalExpressInspectToken();
      const tokenMatches = Boolean(
        localToken && timingSafeBearerMatch(req.headers.authorization, localToken)
      );

      if (hasProxyHeaders || !isLoopback || !tokenMatches) {
        return res.status(403).json({
          error: "Forbidden: internal read-only inspect endpoint is loopback-only.",
        });
      }

      try {
        const report = await collectReadOnlySupabaseInspection("main-express-process");
        return res.json(report);
      } catch (err) {
        return res.status(500).json({
          error: redactPreflightSecrets(
            err instanceof Error ? err.message : "Read-only inspection failed."
          ),
        });
      }
    });

    expressApp.get("/api/internal/supabase-db-check", async (req, res) => {
      res.setHeader("Cache-Control", "no-store");

      const hasProxyHeaders = Boolean(
        req.headers["x-forwarded-for"] ||
          req.headers["x-forwarded-host"] ||
          req.headers["forwarded"]
      );
      const remote = req.socket.remoteAddress || "";
      const isLoopback =
        remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
      const localToken = readLocalExpressInspectToken();
      const tokenMatches = Boolean(
        localToken && timingSafeBearerMatch(req.headers.authorization, localToken)
      );

      if (hasProxyHeaders || !isLoopback || !tokenMatches) {
        return res.status(403).json({
          error: "Forbidden: internal database precheck endpoint is loopback-only.",
        });
      }

      try {
        const result = await runPreMigrationPgCheck();
        return res.json(result);
      } catch (err) {
        return res.status(500).json({
          error: redactPreflightSecrets(
            err instanceof Error ? err.message : "Database precheck failed."
          ),
        });
      }
    });

    expressApp.get("/api/internal/supabase-db-auth-diagnose", async (req, res) => {
      res.setHeader("Cache-Control", "no-store");

      const hasProxyHeaders = Boolean(
        req.headers["x-forwarded-for"] ||
          req.headers["x-forwarded-host"] ||
          req.headers["forwarded"]
      );
      const remote = req.socket.remoteAddress || "";
      const isLoopback =
        remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
      const localToken = readLocalExpressInspectToken();
      const tokenMatches = Boolean(
        localToken && timingSafeBearerMatch(req.headers.authorization, localToken)
      );

      if (hasProxyHeaders || !isLoopback || !tokenMatches) {
        return res.status(403).json({
          error: "Forbidden: internal database auth diagnostic endpoint is loopback-only.",
        });
      }

      try {
        const diagnosis = await diagnoseSupabaseDbAuth();
        return res.json(diagnosis);
      } catch (err) {
        return res.status(500).json({
          error: redactPreflightSecrets(
            err instanceof Error ? err.message : "Database auth diagnosis failed."
          ),
        });
      }
    });

    expressApp.post("/api/internal/supabase-migrate-pending", async (req, res) => {
      res.setHeader("Cache-Control", "no-store");

      const hasProxyHeaders = Boolean(
        req.headers["x-forwarded-for"] ||
          req.headers["x-forwarded-host"] ||
          req.headers["forwarded"]
      );
      const remote = req.socket.remoteAddress || "";
      const isLoopback =
        remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
      const localToken = readLocalExpressInspectToken();
      const tokenMatches = Boolean(
        localToken && timingSafeBearerMatch(req.headers.authorization, localToken)
      );

      if (hasProxyHeaders || !isLoopback || !tokenMatches) {
        return res.status(403).json({
          error: "Forbidden: internal migration endpoint is loopback-only.",
        });
      }

      try {
        const result = await applyPendingMigrationsViaMainExpress();
        return res.status(result.ok ? 200 : 422).json(result);
      } catch (err) {
        return res.status(500).json({
          error: redactPreflightSecrets(
            err instanceof Error ? err.message : "Pending migrations execution failed."
          ),
        });
      }
    });

    expressApp.get("/api/internal/supabase-db-verify-activation", async (req, res) => {
      res.setHeader("Cache-Control", "no-store");

      const hasProxyHeaders = Boolean(
        req.headers["x-forwarded-for"] ||
          req.headers["x-forwarded-host"] ||
          req.headers["forwarded"]
      );
      const remote = req.socket.remoteAddress || "";
      const isLoopback =
        remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
      const localToken = readLocalExpressInspectToken();
      const tokenMatches = Boolean(
        localToken && timingSafeBearerMatch(req.headers.authorization, localToken)
      );

      if (hasProxyHeaders || !isLoopback || !tokenMatches) {
        return res.status(403).json({
          error: "Forbidden: internal database verification endpoint is loopback-only.",
        });
      }

      try {
        const result = await verifyActivatedMigrationsViaPg();
        return res.json(result);
      } catch (err) {
        return res.status(500).json({
          error: redactPreflightSecrets(
            err instanceof Error ? err.message : "Database verification failed."
          ),
        });
      }
    });

    expressApp.get("/api/internal/supabase-admin-readonly-test", async (req, res) => {
      res.setHeader("Cache-Control", "no-store");

      const hasProxyHeaders = Boolean(
        req.headers["x-forwarded-for"] ||
          req.headers["x-forwarded-host"] ||
          req.headers["forwarded"]
      );
      const remote = req.socket.remoteAddress || "";
      const isLoopback =
        remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
      const localToken = readLocalExpressInspectToken();
      const tokenMatches = Boolean(
        localToken && timingSafeBearerMatch(req.headers.authorization, localToken)
      );

      if (hasProxyHeaders || !isLoopback || !tokenMatches) {
        return res.status(403).json({
          error: "Forbidden: internal admin read-only check is loopback-only.",
        });
      }

      const secretKeyRaw = process.env.SUPABASE_SECRET_KEY;
      const secretKeyPresent = Object.prototype.hasOwnProperty.call(
        process.env,
        "SUPABASE_SECRET_KEY"
      );
      const secretKeyNonEmpty =
        typeof secretKeyRaw === "string" && secretKeyRaw.trim().length > 0;

      const hashSecretRaw = process.env.API_KEY_HASH_SECRET;
      const hashSecretPresent = Object.prototype.hasOwnProperty.call(
        process.env,
        "API_KEY_HASH_SECRET"
      );
      const hashSecretNonEmpty =
        typeof hashSecretRaw === "string" && hashSecretRaw.trim().length > 0;
      const apiKeyCaps = getApiKeySubsystemCapabilities();

      const configuredUrl = (
        process.env.SUPABASE_URL ||
        process.env.VITE_SUPABASE_URL ||
        ""
      ).trim();
      const urlMatchesExpectedProject =
        configuredUrl === "https://kkjsacxhdliizgxqovks.supabase.co";

      const adminClient = createServerAdminClient();
      const adminClientInitialized = Boolean(adminClient);

      const readOnlyAdminCheck: {
        ok: boolean;
        profilesCountOk: boolean;
        apiKeysCountOk: boolean;
        verifyRpcCallableOk: boolean;
        authAdminReadOk: boolean;
        error: string | null;
      } = {
        ok: false,
        profilesCountOk: false,
        apiKeysCountOk: false,
        verifyRpcCallableOk: false,
        authAdminReadOk: false,
        error: null,
      };

      if (!adminClient || !urlMatchesExpectedProject) {
        readOnlyAdminCheck.error = !urlMatchesExpectedProject
          ? "Configured Supabase URL does not match https://kkjsacxhdliizgxqovks.supabase.co."
          : "createServerAdminClient() returned null.";
      } else {
        try {
          const [profRes, keysRes, rpcRes, authUsersRes] = await Promise.all([
            adminClient.from("profiles").select("id", { count: "exact", head: true }),
            adminClient.from("api_keys").select("id", { count: "exact", head: true }),
            adminClient.rpc("verify_api_key_by_hash", { p_key_hash: "0".repeat(64) }),
            adminClient.auth.admin.listUsers({ page: 1, perPage: 1 }),
          ]);

          readOnlyAdminCheck.profilesCountOk = !profRes.error;
          readOnlyAdminCheck.apiKeysCountOk = !keysRes.error;
          readOnlyAdminCheck.verifyRpcCallableOk = !rpcRes.error;
          readOnlyAdminCheck.authAdminReadOk = !authUsersRes.error;

          const firstErr =
            profRes.error?.message ||
            keysRes.error?.message ||
            rpcRes.error?.message ||
            authUsersRes.error?.message ||
            null;
          readOnlyAdminCheck.error = firstErr ? redactPreflightSecrets(firstErr) : null;
          readOnlyAdminCheck.ok =
            readOnlyAdminCheck.profilesCountOk &&
            readOnlyAdminCheck.apiKeysCountOk &&
            readOnlyAdminCheck.verifyRpcCallableOk &&
            readOnlyAdminCheck.authAdminReadOk;
        } catch (err) {
          readOnlyAdminCheck.error = redactPreflightSecrets(
            err instanceof Error ? err.message : String(err)
          );
        }
      }

      let byteLengthAtLeast32 = false;
      let distinctFromSupabaseSecretKey = false;
      if (hashSecretNonEmpty && typeof hashSecretRaw === "string") {
        const trimmedHashSecret = hashSecretRaw.trim();
        byteLengthAtLeast32 = Buffer.byteLength(trimmedHashSecret, "utf8") >= 32;
        if (secretKeyNonEmpty && typeof secretKeyRaw === "string") {
          const d1 = crypto.createHash("sha256").update(trimmedHashSecret, "utf8").digest();
          const d2 = crypto.createHash("sha256").update(secretKeyRaw.trim(), "utf8").digest();
          distinctFromSupabaseSecretKey = !crypto.timingSafeEqual(d1, d2);
        } else {
          distinctFromSupabaseSecretKey = apiKeyCaps.hashSecretReason !== "reused_supabase_secret";
        }
      }

      let inMemoryHashRoundtripOk = false;
      let inMemoryMismatchRejected = false;
      if (apiKeyCaps.hashSecretConfigured) {
        try {
          const h1 = hashApiKey("hm_mem_selftest_sample_a");
          const h2 = hashApiKey("hm_mem_selftest_sample_a");
          const hOther = hashApiKey("hm_mem_selftest_sample_b");
          inMemoryHashRoundtripOk =
            /^[0-9a-f]{64}$/.test(h1) && timingSafeHexEquals(h1, h2);
          inMemoryMismatchRejected = !timingSafeHexEquals(h1, hOther);
        } catch {
          inMemoryHashRoundtripOk = false;
          inMemoryMismatchRejected = false;
        }
      }

      return res.json({
        supabaseSecretKey: {
          present: secretKeyPresent,
          nonEmpty: secretKeyNonEmpty,
        },
        urlMatchesExpectedProject,
        adminClientInitialized,
        readOnlyAdminCheck,
        apiKeyHashSecret: {
          present: hashSecretPresent,
          nonEmpty: hashSecretNonEmpty,
          byteLengthAtLeast32,
          distinctFromSupabaseSecretKey,
          configured: apiKeyCaps.hashSecretConfigured,
          reason: apiKeyCaps.hashSecretReason,
          issuanceEnabled: apiKeyCaps.issuanceEnabled,
          verificationEnabled: apiKeyCaps.verificationEnabled,
          inMemoryHashRoundtripOk,
          inMemoryMismatchRejected,
        },
      });
    });

    expressApp.post("/api/internal/supabase-auth-sync", async (req, res) => {
      res.setHeader("Cache-Control", "no-store");

      const hasProxyHeaders = Boolean(
        req.headers["x-forwarded-for"] ||
          req.headers["x-forwarded-host"] ||
          req.headers["forwarded"]
      );
      const remote = req.socket.remoteAddress || "";
      const isLoopback =
        remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
      const localToken = readLocalExpressInspectToken();
      const tokenMatches = Boolean(
        localToken && timingSafeBearerMatch(req.headers.authorization, localToken)
      );

      if (hasProxyHeaders || !isLoopback || !tokenMatches) {
        return res.status(403).json({
          error: "Forbidden: internal auth sync endpoint is loopback-only.",
        });
      }

      try {
        const result = await syncSupabaseAuthSiteAndSmtp();
        return res.status(result.ok ? 200 : 500).json(result);
      } catch (err) {
        return res.status(500).json({
          ok: false,
          error: redactPreflightSecrets(
            err instanceof Error ? err.message : "Auth URL/SMTP sync failed."
          ),
        });
      }
    });
  }

  // Authenticated account routes
  expressApp.get(
    "/api/account/me",
    requireSupabaseAuth,
    async (req: AuthenticatedRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      const user = req.authUser!;
      const client = req.accessToken ? createServerUserClient(req.accessToken) : null;
      if (!client || !req.accessToken) {
        return res.status(503).json({ error: "Supabase client unavailable." });
      }
      const { data: profile } = await client
        .from("profiles")
        .select("*")
        .eq("id", user.id)
        .maybeSingle();

      return res.json({
        user: {
          id: user.id,
          email: user.email,
          emailConfirmedAt: user.email_confirmed_at,
          provider: user.app_metadata?.provider || "email",
        },
        profile: profile || null,
      });
    }
  );

  expressApp.delete(
    "/api/account",
    requireSupabaseAuth,
    async (req: AuthenticatedRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      const result = await deleteAccountServerSide(req.authUser!.id);
      return res.status(result.status).json({ ok: result.ok, message: result.message });
    }
  );

  const sendApiKeyRouteError = (
    res: express.Response,
    err: unknown,
    fallbackMessage: string
  ) => {
    if (err instanceof ApiKeyServiceError) {
      if (err.code === "SCHEMA_MISSING" && !isProductionRuntime()) {
        let migrationSql: string | null = null;
        const migrationRel = "supabase/migrations/202611250001_api_keys.sql";
        try {
          migrationSql = fs.readFileSync(path.join(process.cwd(), migrationRel), "utf8");
        } catch {
          migrationSql = null;
        }
        const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").trim();
        const refMatch = supabaseUrl.match(/^https:\/\/([a-z0-9-]+)\.supabase\.co/i);
        const supabaseSqlEditorUrl = refMatch
          ? `https://supabase.com/dashboard/project/${refMatch[1]}/sql/new`
          : null;

        return res.status(err.statusCode).json({
          error: err.message,
          code: err.code,
          migrationPath: migrationRel,
          supabaseSqlEditorUrl,
          migrationSql,
        });
      }
      return res.status(err.statusCode).json({ error: err.message, code: err.code });
    }
    return res.status(500).json({ error: fallbackMessage });
  };

  // HuggingMind Native API Keys routes (authenticated via Supabase Auth + server-only admin writes)
  expressApp.get(
    "/api/keys",
    apiKeysReadRateLimit,
    apiKeysAuth,
    async (req: AuthenticatedRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      const store = resolveUserReadApiKeyStore(req);
      if (!store) {
        return res.status(503).json({ error: "Supabase client unavailable." });
      }
      try {
        const keys = await listApiKeys(store, req.authUser!.id);
        return res.json({
          keys,
          availableScopes: API_KEY_SCOPE_DEFINITIONS,
          capabilities: getApiKeySubsystemCapabilities(),
        });
      } catch (err) {
        return sendApiKeyRouteError(res, err, "Unable to list HuggingMind API keys.");
      }
    }
  );

  expressApp.post(
    "/api/keys",
    apiKeysWriteRateLimit,
    apiKeysAuth,
    async (req: AuthenticatedRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      const store = resolveAdminWriteApiKeyStore();
      if (!store) {
        return res.status(503).json({
          error:
            "HuggingMind API key issuance is disabled until server-side SUPABASE_SECRET_KEY is configured.",
          code: "CONFIGURATION_ERROR",
        });
      }
      try {
        const body = (req.body || {}) as {
          name?: unknown;
          scopes?: unknown;
          expiresAt?: unknown;
          expiresInDays?: unknown;
        };
        const created = await createApiKey(store, {
          userId: req.authUser!.id,
          name: typeof body.name === "string" ? body.name : "",
          scopes: Array.isArray(body.scopes) ? (body.scopes as string[]) : [],
          expiresAt: typeof body.expiresAt === "string" ? body.expiresAt : null,
          expiresInDays: typeof body.expiresInDays === "number" ? body.expiresInDays : null,
        });
        return res.status(201).json(created);
      } catch (err) {
        return sendApiKeyRouteError(res, err, "Unable to create HuggingMind API key.");
      }
    }
  );

  expressApp.patch(
    "/api/keys/:id/name",
    apiKeysWriteRateLimit,
    apiKeysAuth,
    async (req: AuthenticatedRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      const store = resolveAdminWriteApiKeyStore();
      if (!store) {
        return res.status(503).json({
          error:
            "HuggingMind API key management is disabled until server-side SUPABASE_SECRET_KEY is configured.",
          code: "CONFIGURATION_ERROR",
        });
      }
      try {
        const body = (req.body || {}) as { name?: unknown };
        const updated = await updateApiKeyName(
          store,
          req.authUser!.id,
          String(req.params.id || ""),
          typeof body.name === "string" ? body.name : ""
        );
        return res.json({ apiKey: updated });
      } catch (err) {
        return sendApiKeyRouteError(res, err, "Unable to update API key name.");
      }
    }
  );

  expressApp.patch(
    "/api/keys/:id/scopes",
    apiKeysWriteRateLimit,
    apiKeysAuth,
    async (req: AuthenticatedRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      const store = resolveAdminWriteApiKeyStore();
      if (!store) {
        return res.status(503).json({
          error:
            "HuggingMind API key management is disabled until server-side SUPABASE_SECRET_KEY is configured.",
          code: "CONFIGURATION_ERROR",
        });
      }
      try {
        const body = (req.body || {}) as { scopes?: unknown };
        const updated = await updateApiKeyScopes(
          store,
          req.authUser!.id,
          String(req.params.id || ""),
          Array.isArray(body.scopes) ? (body.scopes as string[]) : []
        );
        return res.json({ apiKey: updated });
      } catch (err) {
        return sendApiKeyRouteError(res, err, "Unable to update API key scopes.");
      }
    }
  );

  const handleRevokeApiKey = async (req: AuthenticatedRequest, res: express.Response) => {
    res.setHeader("Cache-Control", "no-store");
    const store = resolveAdminWriteApiKeyStore();
    if (!store) {
      return res.status(503).json({
        error:
          "HuggingMind API key revocation is disabled until server-side SUPABASE_SECRET_KEY is configured.",
        code: "CONFIGURATION_ERROR",
      });
    }
    try {
      const revoked = await revokeApiKey(store, req.authUser!.id, String(req.params.id || ""));
      return res.json({ apiKey: revoked });
    } catch (err) {
      return sendApiKeyRouteError(res, err, "Unable to revoke API key.");
    }
  };

  expressApp.post(
    "/api/keys/:id/revoke",
    apiKeysWriteRateLimit,
    apiKeysAuth,
    handleRevokeApiKey
  );

  expressApp.delete(
    "/api/keys/:id",
    apiKeysWriteRateLimit,
    apiKeysAuth,
    handleRevokeApiKey
  );

  expressApp.post("/api/keys/verify", apiKeysVerifyRateLimit, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const authHeader = req.headers.authorization || "";
    const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    const bearerKey = bearerMatch ? bearerMatch[1].trim() : "";
    const body = (req.body || {}) as { apiKey?: unknown };
    const candidateKey =
      bearerKey || (typeof body.apiKey === "string" ? body.apiKey.trim() : "");

    // Server-side verification never trusts client-supplied requiredScopes;
    // protected resource routes must enforce their own fixed server-side scopes via createRequireApiKeyMiddleware.
    const result = await validateApiKey(candidateKey, {
      store: options.apiKeyStoreOverride,
    });

    if (!result.valid) {
      const status =
        result.reason === "insufficient_scope"
          ? 403
          : result.reason === "unavailable"
            ? 503
            : 401;
      return res.status(status).json({
        valid: false,
        reason: result.reason,
        error: result.message || "Invalid API key.",
      });
    }

    return res.json({
      valid: true,
      key: {
        id: result.key!.id,
        name: result.key!.name,
        keyPrefix: result.key!.keyPrefix,
        scopes: result.key!.scopes,
        expiresAt: result.key!.expiresAt,
        lastUsedAt: result.key!.lastUsedAt,
      },
    });
  });

  // Large Model External Storage (Cloudflare R2 / S3-compatible direct browser presigning)
  expressApp.get("/api/storage/capabilities", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(getServerStorageCapabilities());
  });

  expressApp.post(
    "/api/storage/r2/presign-upload",
    apiKeysWriteRateLimit,
    apiKeysAuth,
    async (req: AuthenticatedRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      const r2Config = readR2Config();
      if (!r2Config.configured) {
        return res.status(503).json({
          error:
            "External R2/S3 storage is not configured. Uploads remain capped at Supabase Free Tier (50 MiB/file).",
        });
      }

      const body = (req.body || {}) as {
        repositoryId?: unknown;
        versionId?: unknown;
        filePath?: unknown;
        sizeBytes?: unknown;
        mimeType?: unknown;
      };

      const repositoryId = typeof body.repositoryId === "string" ? body.repositoryId.trim() : "";
      const versionId = typeof body.versionId === "string" ? body.versionId.trim() : "";
      const rawFilePath = typeof body.filePath === "string" ? body.filePath.trim() : "";
      const sizeBytes = typeof body.sizeBytes === "number" ? body.sizeBytes : -1;
      const mimeType =
        typeof body.mimeType === "string" && body.mimeType.trim()
          ? body.mimeType.trim()
          : "application/octet-stream";

      if (!Number.isFinite(sizeBytes) || sizeBytes < 0 || sizeBytes > r2Config.maxFileSizeBytes) {
        return res.status(400).json({
          error: "Invalid file size or size exceeds R2 limit.",
        });
      }

      const userClient = req.accessToken ? createServerUserClient(req.accessToken) : null;
      if (!userClient || !req.authUser?.id) {
        return res.status(503).json({ error: "Supabase client unavailable." });
      }

      try {
        const cleanFilePath = sanitizeRepoRelativeFilePath(rawFilePath);
        const [{ data: repo }, { data: ver }] = await Promise.all([
          userClient
            .from("repositories")
            .select("id, owner_id")
            .eq("id", repositoryId)
            .maybeSingle(),
          userClient
            .from("repository_versions")
            .select("id")
            .eq("id", versionId)
            .eq("repository_id", repositoryId)
            .maybeSingle(),
        ]);

        if (!repo || repo.owner_id !== req.authUser.id || !ver) {
          return res.status(403).json({
            error: "You do not have permission to upload into this repository version.",
          });
        }

        const objectKey = buildRepoStorageObjectPath({
          ownerId: req.authUser.id,
          repositoryId,
          versionId,
          filePath: cleanFilePath,
        });

        const signed = createPresignedR2Url(r2Config, {
          method: "PUT",
          objectKey,
          expiresInSeconds: 900,
          contentType: mimeType,
        });

        return res.json({
          provider: "cloudflare-r2",
          uploadUrl: signed.signedUrl,
          storagePath: `r2://${objectKey}`,
          expiresInSeconds: signed.expiresInSeconds,
        });
      } catch (err) {
        return res.status(400).json({
          error: err instanceof Error ? err.message : "Invalid R2 upload request.",
        });
      }
    }
  );

  expressApp.post("/api/storage/r2/presign-download", apiKeysReadRateLimit, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const r2Config = readR2Config();
    if (!r2Config.configured) {
      return res.status(503).json({
        error: "External R2/S3 storage is not configured on the server.",
      });
    }

    const body = (req.body || {}) as {
      repositoryId?: unknown;
      storagePath?: unknown;
      fileName?: unknown;
      expiresInSeconds?: unknown;
    };
    const repositoryId = typeof body.repositoryId === "string" ? body.repositoryId.trim() : "";
    const storagePath = typeof body.storagePath === "string" ? body.storagePath.trim() : "";
    const fileName =
      typeof body.fileName === "string" && body.fileName.trim()
        ? body.fileName.trim().replace(/["\r\n]/g, "")
        : "download";
    const ttl =
      typeof body.expiresInSeconds === "number" ? body.expiresInSeconds : 300;

    if (!repositoryId || !storagePath.startsWith("r2://")) {
      return res.status(400).json({ error: "Invalid R2 storage download request." });
    }

    await ensurePublicSupabaseConfigHydrated();
    const authHeader = req.headers.authorization || "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "").trim();
    const supabaseAnonKey = (
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      ""
    ).trim();

    const readerClient = bearer
      ? createServerUserClient(bearer)
      : supabaseUrl && supabaseAnonKey
        ? createClient<Database>(supabaseUrl, supabaseAnonKey, {
            auth: { autoRefreshToken: false, persistSession: false },
          })
        : null;

    if (!readerClient) {
      return res.status(503).json({ error: "Supabase client unavailable." });
    }

    // Verify caller can read this file row under Supabase RLS
    const { data: fileRow } = await readerClient
      .from("repository_files")
      .select("id, storage_path")
      .eq("repository_id", repositoryId)
      .eq("storage_path", storagePath)
      .maybeSingle();

    if (!fileRow) {
      return res.status(404).json({
        error: "File not found or you do not have permission to download it.",
      });
    }

    try {
      const signed = createPresignedR2Url(r2Config, {
        method: "GET",
        objectKey: storagePath,
        expiresInSeconds: ttl,
        responseContentDisposition: `attachment; filename="${fileName}"`,
      });
      return res.json(signed);
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : "Unable to sign R2 download URL.",
      });
    }
  });

  expressApp.post(
    "/api/storage/r2/delete",
    apiKeysWriteRateLimit,
    apiKeysAuth,
    async (req: AuthenticatedRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      const r2Config = readR2Config();
      if (!r2Config.configured) {
        return res.status(503).json({
          error: "External R2/S3 storage is not configured on the server.",
        });
      }

      const body = (req.body || {}) as { storagePaths?: unknown };
      const rawPaths = Array.isArray(body.storagePaths)
        ? body.storagePaths.filter((p): p is string => typeof p === "string" && p.startsWith("r2://"))
        : [];

      if (rawPaths.length === 0 || !req.authUser?.id) {
        return res.status(400).json({ error: "No valid R2 storage paths provided." });
      }

      const ownerPrefix = `r2://${req.authUser.id}/`;
      if (rawPaths.some((p) => !p.startsWith(ownerPrefix) || p.includes(".."))) {
        return res.status(403).json({
          error: "Forbidden: cannot delete R2 objects outside your ownership boundary.",
        });
      }

      let removedCount = 0;
      for (const p of rawPaths) {
        const signedDel = createPresignedR2Url(r2Config, {
          method: "DELETE",
          objectKey: p,
          expiresInSeconds: 120,
        });
        const resp = await fetch(signedDel.signedUrl, { method: "DELETE" });
        if (resp.ok || resp.status === 404) {
          removedCount += 1;
        } else {
          return res.status(502).json({
            error: `Failed to remove object from R2 bucket (HTTP ${resp.status}).`,
          });
        }
      }

      return res.json({ removedCount });
    }
  );

  // Community Safety & Moderation API routes
  expressApp.post(
    "/api/reports",
    apiKeysWriteRateLimit,
    apiKeysAuth,
    async (req: AuthenticatedRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      const store = resolveModerationStore(req);
      if (!store || !req.authUser?.id) {
        return res.status(503).json({
          error:
            "Content reporting requires server-side SUPABASE_SECRET_KEY configuration.",
          code: "UNAVAILABLE",
        });
      }

      try {
        const validated = validateReportPayload(req.body);
        const report = await store.createReport(req.authUser.id, validated);
        return res.status(201).json({ report });
      } catch (err) {
        if (err instanceof ModerationServiceError) {
          return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        return res.status(500).json({ error: "Unable to submit content report." });
      }
    }
  );

  expressApp.get(
    "/api/moderation/reports",
    apiKeysReadRateLimit,
    apiKeysAuth,
    async (req: AuthenticatedRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      const store = resolveModerationStore(req);
      if (!store || !req.authUser?.id) {
        return res.status(503).json({
          error:
            "Moderation queue requires server-side SUPABASE_SECRET_KEY configuration.",
          code: "UNAVAILABLE",
        });
      }

      try {
        const role = await store.getUserRole(req.authUser.id);
        if (!canModerateRole(role)) {
          return res.status(403).json({
            error: "Forbidden: moderator or admin privileges required.",
            code: "FORBIDDEN",
          });
        }

        const rawStatus =
          typeof req.query.status === "string" ? req.query.status.trim() : "all";
        const statusFilter: ReportStatus | "all" =
          rawStatus !== "all" && VALID_REPORT_STATUSES.has(rawStatus as ReportStatus)
            ? (rawStatus as ReportStatus)
            : "all";

        const queue = await store.listQueue(statusFilter);
        return res.json({
          role: role!,
          reports: queue.reports,
          actions: queue.actions,
        });
      } catch (err) {
        if (err instanceof ModerationServiceError) {
          return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        return res.status(500).json({ error: "Unable to load moderation queue." });
      }
    }
  );

  expressApp.post(
    "/api/moderation/actions",
    apiKeysWriteRateLimit,
    apiKeysAuth,
    async (req: AuthenticatedRequest, res) => {
      res.setHeader("Cache-Control", "no-store");
      const store = resolveModerationStore(req);
      if (!store || !req.authUser?.id) {
        return res.status(503).json({
          error:
            "Moderation actions require server-side SUPABASE_SECRET_KEY configuration.",
          code: "UNAVAILABLE",
        });
      }

      try {
        const role = await store.getUserRole(req.authUser.id);
        if (!canModerateRole(role)) {
          return res.status(403).json({
            error: "Forbidden: moderator or admin privileges required.",
            code: "FORBIDDEN",
          });
        }

        const validated = validateModerationActionPayload(req.body);
        const result = await store.applyAction(req.authUser.id, validated);
        return res.status(201).json(result);
      } catch (err) {
        if (err instanceof ModerationServiceError) {
          return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        return res.status(500).json({ error: "Unable to execute moderation action." });
      }
    }
  );

  if (options.attachErrorHandlers !== false) {
    attachCommonErrorHandlers(expressApp);
  }

  return expressApp;
}

export const app = createApp({ attachErrorHandlers: true });
