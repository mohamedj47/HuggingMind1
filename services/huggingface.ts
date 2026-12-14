import type { Response } from 'express';
import {
  getHuggingFaceEndpoints,
  HuggingFaceProvider,
} from './ai/providers/huggingFaceProvider.ts';
import type {
  HubErrorCode,
  RepoFileEntry,
  RepoFilesResponse,
} from '../types/hub.ts';
import {
  isChatCompatibleHubMetadata,
  isValidModelIdentifier,
} from './ai/providers/hfCompatibility.ts';
import {
  buildHuggingFaceHubSearchUrl,
  extractNextCursor,
  isSupportedResourceType,
  normalizeHubItem,
  normalizeResourceType,
  parseRetryAfterSeconds,
  redactHfSecrets,
} from '../utils/hfNormalizer.ts';
import { serverProviderRegistry } from './ai/registry.ts';
import { validateChatPayload } from './ai/validation.ts';

export {
  isChatCompatibleHubMetadata,
  isSupportedResourceType,
  normalizeResourceType,
  validateChatPayload,
};

export interface HuggingFaceConfig {
  hubApiUrl: string;
  inferenceApiUrl: string;
  hasToken: boolean;
}

export type HubResourceType = 'models' | 'datasets' | 'spaces';

export interface HubSearchParams {
  type?: string;
  query?: string;
  sort?: string;
  direction?: string;
  filter?: string;
  limit?: number;
  cursor?: string;
}

export interface HubSearchOptions {
  fetchFn?: typeof fetch;
  skipCache?: boolean;
  tokenOverride?: string | null;
}

export interface NormalizedHubItem {
  id: string;
  name: string;
  author: string;
  type: HubResourceType;
  downloads: number;
  likes: number;
  trendingScore?: number;
  lastModified?: string;
  task?: string;
  library?: string;
  sdk?: string;
  emoji?: string;
  colorFrom?: string;
  colorTo?: string;
  description?: string;
  tags: string[];
  url: string;
  private: boolean;
  chatCompatible?: boolean;
}

export interface ChatModelOption {
  id: string;
  ownedBy: string;
  inputModalities: string[];
  outputModalities: string[];
  chatCapable: true;
  taskLabel: string;
  providersCount: number;
}

export interface ChatModelsResult {
  available: boolean;
  source: 'hf-router' | 'hf-hub' | 'preview' | 'unavailable';
  liveAvailable?: boolean;
  previewOnly?: boolean;
  defaultModel: string | null;
  models: ChatModelOption[];
  error?: string;
}

export interface ModelCompatibilityCheck {
  status: 'compatible' | 'incompatible' | 'unknown';
  source?: string;
  task?: string;
  reason?: string;
}

export interface HubSearchResult {
  mode: 'live' | 'fallback';
  source: 'huggingface-hub' | 'local-preview';
  type: HubResourceType;
  query: string;
  sort: string;
  filter: string;
  items: NormalizedHubItem[];
  nextCursor: string | null;
  hasMore: boolean;
  cached?: boolean;
  upstreamStatus?: number;
  errorCode?: HubErrorCode;
  retryAfterSeconds?: number;
  error?: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionParams {
  model?: string;
  messages: ChatMessage[];
  forcePreview?: boolean;
}

export interface SearchCacheStore {
  readonly isDistributed: boolean;
  get(key: string): Promise<HubSearchResult | null> | HubSearchResult | null;
  set(key: string, value: HubSearchResult, ttlMs: number): Promise<void> | void;
}

export class MemorySearchCacheStore implements SearchCacheStore {
  public readonly isDistributed = false;
  private readonly store = new Map<string, { expiresAt: number; value: HubSearchResult }>();
  private readonly maxEntries: number;

  constructor(maxEntries = 120) {
    this.maxEntries = maxEntries;
  }

  public get(key: string): HubSearchResult | null {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  public set(key: string, value: HubSearchResult, ttlMs: number): void {
    if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) this.store.delete(oldestKey);
    }
    this.store.set(key, {
      expiresAt: Date.now() + ttlMs,
      value,
    });
  }
}

export interface ChatCacheStore {
  readonly isDistributed: boolean;
  get(key: string): Promise<string | null> | string | null;
  set(key: string, reply: string, ttlMs: number): Promise<void> | void;
}

/**
 * Conversational chat completions are uncached by default to keep replies dynamic and user-scoped.
 */
export class NoopChatCacheStore implements ChatCacheStore {
  public readonly isDistributed = false;
  public get(): null {
    return null;
  }
  public set(): void {}
}

const SEARCH_CACHE_TTL_MS = 60_000;
let activeSearchCacheStore: SearchCacheStore = new MemorySearchCacheStore(120);
let activeChatCacheStore: ChatCacheStore = new NoopChatCacheStore();
const inFlightSearches = new Map<string, Promise<HubSearchResult>>();

export function setSearchCacheStore(store: SearchCacheStore): void {
  activeSearchCacheStore = store;
}

export function setChatCacheStore(store: ChatCacheStore): void {
  activeChatCacheStore = store;
}

export function getChatCacheStore(): ChatCacheStore {
  return activeChatCacheStore;
}

function sanitizeOptionalHfToken(rawToken?: string | null): string | undefined {
  const token = rawToken?.trim();
  if (!token) return undefined;
  const lower = token.toLowerCase();
  if (
    lower === 'your_hf_token' ||
    lower === 'replace_me' ||
    lower === 'changeme' ||
    lower === 'undefined' ||
    lower === 'null'
  ) {
    return undefined;
  }
  return token;
}

function getHfToken(): string | undefined {
  return sanitizeOptionalHfToken(process.env.HF_API_TOKEN);
}

export function getHuggingFaceConfig(): HuggingFaceConfig {
  const endpoints = getHuggingFaceEndpoints();
  return {
    hubApiUrl: endpoints.hubApiUrl,
    inferenceApiUrl: endpoints.inferenceApiUrl,
    hasToken: Boolean(getHfToken()),
  };
}

async function getCachedSearchSafely(key: string): Promise<HubSearchResult | null> {
  try {
    return await activeSearchCacheStore.get(key);
  } catch {
    return null;
  }
}

async function setCachedSearchSafely(key: string, value: HubSearchResult): Promise<void> {
  try {
    await activeSearchCacheStore.set(key, value, SEARCH_CACHE_TTL_MS);
  } catch {
    // Non-fatal: cache write failure must never fail the primary search response
  }
}

export async function searchHubResources(
  params: HubSearchParams,
  options?: HubSearchOptions
): Promise<HubSearchResult> {
  const { hubApiUrl } = getHuggingFaceConfig();
  const token =
    options && 'tokenOverride' in options
      ? sanitizeOptionalHfToken(options.tokenOverride)
      : getHfToken();
  const fetchImpl = options?.fetchFn ?? fetch;
  const useSharedCache = !options?.skipCache && !options?.fetchFn && !('tokenOverride' in (options || {}));

  const built = buildHuggingFaceHubSearchUrl(hubApiUrl, params);
  const { url, resourceType, query, sort, direction, filter, limit, cursor } = built;

  const cacheKey = JSON.stringify({ resourceType, query, sort, direction, filter, limit, cursor });
  if (useSharedCache) {
    const cachedEntry = await getCachedSearchSafely(cacheKey);
    if (cachedEntry) {
      return { ...cachedEntry, cached: true };
    }

    const existingInFlight = inFlightSearches.get(cacheKey);
    if (existingInFlight) {
      return existingInFlight;
    }
  }

  const runSearch = async (): Promise<HubSearchResult> => {
    const requestHub = async (authToken?: string) => {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }
      return fetchImpl(url, {
        headers,
        signal: AbortSignal.timeout(15_000),
      });
    };

    try {
      let response = await requestHub(token);

      // If an expired/invalid/scoped HF_API_TOKEN caused 401/403, retry anonymously against public Hub API
      if (token && (response.status === 401 || response.status === 403)) {
        console.warn(
          `[huggingface] Hub search received HTTP ${response.status} using configured HF_API_TOKEN; retrying public catalog without token.`
        );
        response = await requestHub(undefined);
      }

      if (!response.ok) {
        const retryAfterSeconds = parseRetryAfterSeconds(response.headers);
        const errorCode: HubErrorCode =
          response.status === 429
            ? 'rate_limited'
            : response.status === 401 || response.status === 403
              ? 'invalid_token'
              : 'upstream_error';
        const errorMessage =
          response.status === 429
            ? retryAfterSeconds
              ? `Hugging Face Hub rate limit reached (HTTP 429). Retry after ${retryAfterSeconds}s.`
              : 'Hugging Face Hub rate limit reached (HTTP 429). Please retry shortly.'
            : response.status === 401 || response.status === 403
              ? `Hugging Face Hub rejected authorization (HTTP ${response.status}).`
              : `Hugging Face Hub returned status ${response.status}.`;

        console.warn(
          `[huggingface] Hub search degraded (${errorCode}, status=${response.status}, type=${resourceType}): ${redactHfSecrets(errorMessage)}`
        );

        return {
          mode: 'fallback',
          source: 'local-preview',
          type: resourceType,
          query,
          sort,
          filter,
          items: [],
          nextCursor: null,
          hasMore: false,
          upstreamStatus: response.status,
          errorCode,
          ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
          error: errorMessage,
        };
      }

      const rawItems = await response.json();
      if (!Array.isArray(rawItems)) {
        console.warn(
          `[huggingface] Hub search returned non-array payload for type=${resourceType}.`
        );
        return {
          mode: 'fallback',
          source: 'local-preview',
          type: resourceType,
          query,
          sort,
          filter,
          items: [],
          nextCursor: null,
          hasMore: false,
          upstreamStatus: 502,
          errorCode: 'upstream_error',
          error: 'Hugging Face Hub returned an unexpected catalog response format.',
        };
      }

      const nextCursor = extractNextCursor(response.headers.get('link'));
      const items = rawItems.map((item) => normalizeHubItem(item, resourceType));

      const result: HubSearchResult = {
        mode: 'live',
        source: 'huggingface-hub',
        type: resourceType,
        query,
        sort,
        filter,
        items,
        nextCursor,
        hasMore: Boolean(nextCursor) && items.length >= limit,
        cached: false,
      };

      if (useSharedCache) {
        await setCachedSearchSafely(cacheKey, result);
      }
      return result;
    } catch (err) {
      const isTimeout =
        err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      const errorCode: HubErrorCode = isTimeout ? 'timeout' : 'network_error';
      const safeDetail = err instanceof Error ? redactHfSecrets(err.message) : 'Network failure';
      const errorMessage = isTimeout
        ? 'Hugging Face Hub request timed out. Please retry.'
        : 'Unable to reach Hugging Face Hub API right now.';

      console.warn(
        `[huggingface] Hub search failed (${errorCode}, type=${resourceType}): ${safeDetail}`
      );

      return {
        mode: 'fallback',
        source: 'local-preview',
        type: resourceType,
        query,
        sort,
        filter,
        items: [],
        nextCursor: null,
        hasMore: false,
        errorCode,
        error: errorMessage,
      };
    }
  };

  if (!useSharedCache) {
    return runSearch();
  }

  const promise = runSearch().finally(() => {
    inFlightSearches.delete(cacheKey);
  });
  inFlightSearches.set(cacheKey, promise);
  return promise;
}

const MODEL_FILES_CACHE_TTL_MS = 2 * 60_000;
const repoFilesCache = new Map<string, { expiresAt: number; value: RepoFilesResponse }>();

const WEIGHT_FILE_REGEX = /\.(safetensors|gguf|bin|pt|pth|ckpt|onnx|h5|msgpack|tflite)$/i;
const DATASET_FILE_REGEX = /\.(parquet|jsonl|json|csv|tsv|arrow|tar|zip|gz|zst|xlsx|sqlite|db)$/i;
const SPACE_ENTRY_REGEX = /(^|\/)(app\.py|main\.py|server\.py|index\.html|Dockerfile|requirements\.txt|package\.json)|\.(py|ts|tsx|js|yaml|yml)$/i;

function isPrimaryRepoFile(repoType: HubResourceType, filePath: string): boolean {
  if (repoType === 'datasets') return DATASET_FILE_REGEX.test(filePath);
  if (repoType === 'spaces') return SPACE_ENTRY_REGEX.test(filePath);
  return WEIGHT_FILE_REGEX.test(filePath);
}

export async function getHubRepoFiles(
  rawType: HubResourceType | string,
  rawRepoId: string
): Promise<RepoFilesResponse> {
  const repoType = normalizeResourceType(rawType);
  const repoId = rawRepoId.trim();
  const segments = repoId.split('/').filter(Boolean);
  const safeEncodedRepoPath = segments.map((seg) => encodeURIComponent(seg)).join('/');
  const webPrefix =
    repoType === 'datasets' ? 'datasets/' : repoType === 'spaces' ? 'spaces/' : '';
  const fallbackUrl = safeEncodedRepoPath
    ? `https://huggingface.co/${webPrefix}${safeEncodedRepoPath}/tree/main`
    : `https://huggingface.co/${repoType}`;

  if (
    !repoId ||
    repoId.includes(':') ||
    segments.length < 1 ||
    segments.length > 2 ||
    !isValidModelIdentifier(repoId)
  ) {
    return {
      available: false,
      repoType,
      repoId,
      modelId: repoId,
      revision: 'main',
      totalFiles: 0,
      totalSizeBytes: 0,
      files: [],
      fallbackUrl,
      upstreamStatus: 400,
      error: `Invalid ${repoType.slice(0, -1)} identifier format.`,
    };
  }

  const cacheKey = `${repoType}::${repoId}`;
  const cached = repoFilesCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const { hubApiUrl } = getHuggingFaceConfig();
  const token = getHfToken();

  const fetchTree = async (recursive: boolean, authToken?: string) => {
    const suffix = recursive ? '?recursive=true' : '';
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    return fetch(`${hubApiUrl}/${repoType}/${safeEncodedRepoPath}/tree/main${suffix}`, {
      headers,
      signal: AbortSignal.timeout(12_000),
    });
  };

  try {
    let response = await fetchTree(true, token);
    if (token && (response.status === 401 || response.status === 403)) {
      console.warn(
        `[huggingface] Repo files lookup received HTTP ${response.status} with HF_API_TOKEN; retrying without token.`
      );
      response = await fetchTree(true, undefined);
    }

    if (
      !response.ok &&
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 401 &&
      response.status !== 403 &&
      response.status !== 404 &&
      response.status !== 429
    ) {
      response = await fetchTree(false, token);
      if (token && (response.status === 401 || response.status === 403)) {
        response = await fetchTree(false, undefined);
      }
    }

    if (!response.ok) {
      const retryAfterSeconds = parseRetryAfterSeconds(response.headers);
      const errorCode: HubErrorCode =
        response.status === 429
          ? 'rate_limited'
          : response.status === 401 || response.status === 403
            ? 'invalid_token'
            : 'upstream_error';
      const errorMsg =
        response.status === 429
          ? retryAfterSeconds
            ? `Hugging Face Hub rate limit reached (HTTP 429). Retry after ${retryAfterSeconds}s.`
            : 'Hugging Face Hub rate limit reached (HTTP 429). Please retry shortly.'
          : response.status === 401 || response.status === 403
            ? 'This repository requires authentication or license acceptance on Hugging Face before listing files.'
            : response.status === 404
              ? `Repository "${repoId}" files were not found on Hugging Face Hub.`
              : `Hugging Face Hub returned status ${response.status} while listing files.`;

      if (response.status !== 404) {
        console.warn(
          `[huggingface] Repo files lookup degraded (${errorCode}, status=${response.status}, repo=${repoId}).`
        );
      }

      return {
        available: false,
        repoType,
        repoId,
        modelId: repoId,
        revision: 'main',
        totalFiles: 0,
        totalSizeBytes: 0,
        files: [],
        fallbackUrl,
        upstreamStatus: response.status,
        errorCode,
        ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
        error: errorMsg,
      };
    }

    const rawEntries = await response.json();
    const files: RepoFileEntry[] = [];
    let totalSizeBytes = 0;

    if (Array.isArray(rawEntries)) {
      for (const entry of rawEntries) {
        if (entry?.type !== 'file' || typeof entry?.path !== 'string') continue;
        const filePath = entry.path.trim();
        if (!filePath || filePath.includes('..')) continue;

        const encodedFilePath = filePath
          .split('/')
          .map((seg) => encodeURIComponent(seg))
          .join('/');
        const fileName = filePath.split('/').pop() || filePath;
        const size =
          typeof entry?.size === 'number' && Number.isFinite(entry.size)
            ? entry.size
            : typeof entry?.lfs?.size === 'number' && Number.isFinite(entry.lfs.size)
              ? entry.lfs.size
              : 0;

        totalSizeBytes += size;
        files.push({
          path: filePath,
          fileName,
          size,
          isLfs: Boolean(entry?.lfs),
          downloadUrl: `https://huggingface.co/${webPrefix}${safeEncodedRepoPath}/resolve/main/${encodedFilePath}?download=true`,
        });
      }
    }

    files.sort((a, b) => {
      const aPrimary = isPrimaryRepoFile(repoType, a.path) ? 0 : 1;
      const bPrimary = isPrimaryRepoFile(repoType, b.path) ? 0 : 1;
      if (aPrimary !== bPrimary) return aPrimary - bPrimary;
      if (aPrimary === 0 && b.size !== a.size) return b.size - a.size;
      return a.path.localeCompare(b.path);
    });

    const result: RepoFilesResponse = {
      available: true,
      repoType,
      repoId,
      modelId: repoId,
      revision: 'main',
      totalFiles: files.length,
      totalSizeBytes,
      files,
      fallbackUrl,
    };

    if (repoFilesCache.size > 100) {
      const oldest = repoFilesCache.keys().next().value;
      if (oldest) repoFilesCache.delete(oldest);
    }
    repoFilesCache.set(cacheKey, {
      expiresAt: Date.now() + MODEL_FILES_CACHE_TTL_MS,
      value: result,
    });

    return result;
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    console.warn(
      `[huggingface] Repo files lookup failed (${isTimeout ? 'timeout' : 'network_error'}, repo=${repoId}): ${
        err instanceof Error ? redactHfSecrets(err.message) : 'Unknown error'
      }`
    );
    return {
      available: false,
      repoType,
      repoId,
      modelId: repoId,
      revision: 'main',
      totalFiles: 0,
      totalSizeBytes: 0,
      files: [],
      fallbackUrl,
      upstreamStatus: 502,
      errorCode: isTimeout ? 'timeout' : 'network_error',
      error: isTimeout
        ? 'Timed out while retrieving repository files from Hugging Face Hub.'
        : 'Unable to retrieve repository file list from Hugging Face Hub.',
    };
  }
}

export async function getModelFiles(rawModelId: string): Promise<RepoFilesResponse> {
  return getHubRepoFiles('models', rawModelId);
}

// Legacy AI wrappers delegated cleanly to ServerProviderRegistry (Unified AI Architecture Phase 1)

export function getInferenceStatus() {
  const status = serverProviderRegistry.getStatus();
  const cfg = getHuggingFaceConfig();
  const activeProvider =
    status.defaultProvider === 'huggingface' ||
    status.defaultProvider === 'groq' ||
    status.defaultProvider === 'openrouter'
      ? status.defaultProvider
      : 'local-preview';

  return {
    mode:
      status.mode === 'live-ready'
        ? ('live-ready' as const)
        : status.mode === 'credits-exhausted'
          ? ('credits-exhausted' as const)
          : ('local-preview' as const),
    hubApiUrl: cfg.hubApiUrl,
    inferenceConfigured: status.liveAvailable,
    requiresApiKey: false,
    isPreview: status.isPreview,
    activeProvider,
    creditsExhausted: status.mode === 'credits-exhausted',
    fallbackProviders: status.availableLiveProviders.slice(1),
    configuredProviders: status.configuredLiveProviders,
  };
}

export async function getChatModels(forceRefresh = false): Promise<ChatModelsResult> {
  const unified = await serverProviderRegistry.listModels({ forceRefresh });
  const hfProvider = serverProviderRegistry.getProvider('huggingface');

  let source: ChatModelsResult['source'] = 'unavailable';
  if (unified.previewOnly) {
    source = 'preview';
  } else if (unified.liveAvailable && hfProvider instanceof HuggingFaceProvider) {
    source =
      unified.defaultProvider === 'huggingface'
        ? hfProvider.getLastCatalogSource()
        : 'hf-router';
  }

  return {
    available: unified.available,
    source,
    liveAvailable: unified.liveAvailable,
    previewOnly: unified.previewOnly,
    defaultModel: unified.defaultModel,
    models: unified.models.map((m) => ({
      id: m.id,
      ownedBy: m.ownedBy,
      inputModalities: m.inputModalities,
      outputModalities: m.outputModalities,
      chatCapable: true as const,
      taskLabel: m.taskLabel,
      providersCount: m.providersCount ?? (m.isLive ? 1 : 0),
    })),
    ...(unified.error ? { error: unified.error } : {}),
  };
}

export async function verifyModelChatCompatibility(
  modelId: string
): Promise<ModelCompatibilityCheck> {
  const check = await serverProviderRegistry.verifyCompatibility(modelId);
  return {
    status: check.status,
    source: check.source,
    task: check.task,
    reason: check.reason,
  };
}

export async function sendChatCompletion(params: ChatCompletionParams) {
  const { body } = await serverProviderRegistry.executeCompletion({
    provider: 'auto',
    model: params.model,
    messages: params.messages,
    stream: false,
    forcePreview: params.forcePreview,
  });
  return body;
}

export async function streamChatCompletion(params: ChatCompletionParams, res: Response) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const abortController = new AbortController();
  let completed = false;
  const onClose = () => {
    if (!completed && !res.writableEnded) {
      abortController.abort(new Error('Client disconnected during stream.'));
    }
  };
  res.on('close', onClose);

  try {
    for await (const evt of serverProviderRegistry.executeStream({
      provider: 'auto',
      model: params.model,
      messages: params.messages,
      stream: true,
      forcePreview: params.forcePreview,
      signal: abortController.signal,
    })) {
      if (abortController.signal.aborted || res.writableEnded) break;
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    }
    completed = true;
    if (!res.writableEnded) {
      res.end();
    }
  } finally {
    completed = true;
    res.off('close', onClose);
  }
}
