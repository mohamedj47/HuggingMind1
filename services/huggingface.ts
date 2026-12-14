import type { Response } from 'express';
import {
  getHuggingFaceEndpoints,
  HuggingFaceProvider,
} from './ai/providers/huggingFaceProvider.ts';
import type { RepoFileEntry, RepoFilesResponse } from '../types/hub.ts';
import {
  isChatCompatibleHubMetadata,
  isValidModelIdentifier,
} from './ai/providers/hfCompatibility.ts';
import { serverProviderRegistry } from './ai/registry.ts';
import { validateChatPayload } from './ai/validation.ts';

export { isChatCompatibleHubMetadata, validateChatPayload };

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

const ALLOWED_RESOURCE_TYPES = new Set([
  'model',
  'models',
  'dataset',
  'datasets',
  'space',
  'spaces',
]);
const ALLOWED_SORTS = new Set(['trendingScore', 'downloads', 'likes', 'lastModified']);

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

function getHfToken(): string | undefined {
  const token = process.env.HF_API_TOKEN?.trim();
  return token ? token : undefined;
}

export function getHuggingFaceConfig(): HuggingFaceConfig {
  const endpoints = getHuggingFaceEndpoints();
  return {
    hubApiUrl: endpoints.hubApiUrl,
    inferenceApiUrl: endpoints.inferenceApiUrl,
    hasToken: Boolean(getHfToken()),
  };
}

export function isSupportedResourceType(rawType?: string): boolean {
  if (!rawType) return true;
  return ALLOWED_RESOURCE_TYPES.has(rawType.toLowerCase().trim());
}

export function normalizeResourceType(rawType?: string): HubResourceType {
  const value = (rawType || 'models').toLowerCase().trim();
  if (value === 'dataset' || value === 'datasets') return 'datasets';
  if (value === 'space' || value === 'spaces') return 'spaces';
  return 'models';
}

function extractNextCursor(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  const parts = linkHeader.split(',');
  for (const part of parts) {
    if (part.includes('rel="next"') || part.includes("rel='next'")) {
      const match = part.match(/<([^>]+)>/);
      if (match?.[1]) {
        try {
          const parsed = new URL(match[1]);
          return parsed.searchParams.get('cursor');
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function normalizeHubItem(raw: any, resourceType: HubResourceType): NormalizedHubItem {
  const id = String(raw?.id || raw?.modelId || 'unknown/item');
  const slashIdx = id.indexOf('/');
  const derivedAuthor = slashIdx > 0 ? id.slice(0, slashIdx) : 'huggingface';
  const derivedName = slashIdx > 0 ? id.slice(slashIdx + 1) : id;
  const tags: string[] = Array.isArray(raw?.tags) ? raw.tags.map(String) : [];

  let task: string | undefined = typeof raw?.pipeline_tag === 'string' ? raw.pipeline_tag : undefined;
  if (!task && resourceType === 'datasets') {
    const taskTag = tags.find((t) => t.startsWith('task_categories:'));
    if (taskTag) task = taskTag.replace('task_categories:', '');
  }

  const cardData = raw?.cardData && typeof raw.cardData === 'object' ? raw.cardData : {};
  const sdk =
    typeof raw?.sdk === 'string'
      ? raw.sdk
      : typeof cardData.sdk === 'string'
        ? cardData.sdk
        : undefined;
  const title =
    typeof cardData.title === 'string' && cardData.title.trim()
      ? cardData.title.trim()
      : derivedName;
  const description =
    typeof cardData.short_description === 'string' && cardData.short_description.trim()
      ? cardData.short_description.trim()
      : typeof raw?.description === 'string' && raw.description.trim()
        ? raw.description.trim().slice(0, 220)
        : undefined;

  const basePath = resourceType === 'models' ? '' : `${resourceType}/`;

  return {
    id,
    name: resourceType === 'spaces' ? title : derivedName,
    author: typeof raw?.author === 'string' && raw.author.trim() ? raw.author : derivedAuthor,
    type: resourceType,
    downloads: typeof raw?.downloads === 'number' ? raw.downloads : 0,
    likes: typeof raw?.likes === 'number' ? raw.likes : 0,
    trendingScore: typeof raw?.trendingScore === 'number' ? raw.trendingScore : undefined,
    lastModified:
      typeof raw?.lastModified === 'string'
        ? raw.lastModified
        : typeof raw?.createdAt === 'string'
          ? raw.createdAt
          : undefined,
    task,
    library: typeof raw?.library_name === 'string' ? raw.library_name : undefined,
    sdk,
    emoji: typeof cardData.emoji === 'string' ? cardData.emoji : undefined,
    colorFrom: typeof cardData.colorFrom === 'string' ? cardData.colorFrom : undefined,
    colorTo: typeof cardData.colorTo === 'string' ? cardData.colorTo : undefined,
    description,
    tags: tags.slice(0, 12),
    url: `https://huggingface.co/${basePath}${id}`,
    private: Boolean(raw?.private),
    chatCompatible: resourceType === 'models' ? isChatCompatibleHubMetadata(task, tags) : undefined,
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

export async function searchHubResources(params: HubSearchParams): Promise<HubSearchResult> {
  const { hubApiUrl } = getHuggingFaceConfig();
  const token = getHfToken();
  const resourceType = normalizeResourceType(params.type);
  const parsedLimit = Number.isFinite(Number(params.limit)) ? Math.floor(Number(params.limit)) : 24;
  const limit = Math.min(Math.max(parsedLimit || 24, 1), 50);

  const sort = params.sort && ALLOWED_SORTS.has(params.sort) ? params.sort : 'trendingScore';
  const direction = params.direction === '1' ? '1' : '-1';
  const query = (params.query || '').trim().slice(0, 160);
  const filter = (params.filter || '').trim().slice(0, 200);
  const cursor = (params.cursor || '').trim().slice(0, 512);

  const cacheKey = JSON.stringify({ resourceType, query, sort, direction, filter, limit, cursor });
  const cachedEntry = await getCachedSearchSafely(cacheKey);
  if (cachedEntry) {
    return { ...cachedEntry, cached: true };
  }

  const existingInFlight = inFlightSearches.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const runSearch = async (): Promise<HubSearchResult> => {
    const url = new URL(`${hubApiUrl}/${resourceType}`);
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('full', 'true');

    if (cursor) url.searchParams.set('cursor', cursor);
    if (query) url.searchParams.set('search', query);
    if (filter) url.searchParams.set('filter', filter);

    if (!(resourceType === 'spaces' && sort === 'downloads')) {
      url.searchParams.set('sort', sort);
      url.searchParams.set('direction', direction);
    } else {
      url.searchParams.set('sort', 'likes');
      url.searchParams.set('direction', direction);
    }

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    try {
      const response = await fetch(url.toString(), {
        headers,
        signal: AbortSignal.timeout(15_000),
      });

      if (!response.ok) {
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
          error: `Hugging Face Hub returned status ${response.status}.`,
        };
      }

      const rawItems = await response.json();
      const nextCursor = extractNextCursor(response.headers.get('link'));
      const items = Array.isArray(rawItems)
        ? rawItems.map((item) => normalizeHubItem(item, resourceType))
        : [];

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

      await setCachedSearchSafely(cacheKey, result);
      return result;
    } catch (err) {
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
        error:
          err instanceof Error && err.name === 'TimeoutError'
            ? 'Hugging Face Hub request timed out. Please retry.'
            : err instanceof Error
              ? err.message
              : 'Unable to reach Hugging Face Hub API.',
      };
    }
  };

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
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const fetchTree = async (recursive: boolean) => {
    const suffix = recursive ? '?recursive=true' : '';
    return fetch(`${hubApiUrl}/${repoType}/${safeEncodedRepoPath}/tree/main${suffix}`, {
      headers,
      signal: AbortSignal.timeout(12_000),
    });
  };

  try {
    let response = await fetchTree(true);
    if (
      !response.ok &&
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 401 &&
      response.status !== 403 &&
      response.status !== 404
    ) {
      response = await fetchTree(false);
    }

    if (!response.ok) {
      const errorMsg =
        response.status === 401 || response.status === 403
          ? 'This repository requires authentication or license acceptance on Hugging Face before listing files.'
          : response.status === 404
            ? `Repository "${repoId}" files were not found on Hugging Face Hub.`
            : `Hugging Face Hub returned status ${response.status} while listing files.`;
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
      error:
        err instanceof Error && err.name === 'TimeoutError'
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
