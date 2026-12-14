import type { HubErrorCode, HubItem, HubSearchResponse } from '../types/hub';
import {
  buildHuggingFaceHubSearchUrl,
  extractNextCursor,
  isSupportedResourceType,
  normalizeHubItem,
  normalizeResourceType,
  parseRetryAfterSeconds,
} from './hfNormalizer';

interface ClientCacheEntry {
  expiresAt: number;
  data: HubSearchResponse;
}

const CLIENT_CACHE_TTL_MS = 45_000;
const MAX_CLIENT_CACHE = 80;
const DIRECT_PUBLIC_HF_HUB_API = 'https://huggingface.co/api';
const clientSearchCache = new Map<string, ClientCacheEntry>();

export interface FetchHubSearchOptions {
  signal?: AbortSignal;
  skipCache?: boolean;
  fetchFn?: typeof fetch;
}

function cacheSearchResponse(key: string, data: HubSearchResponse): void {
  if (data.mode !== 'live') return;
  if (clientSearchCache.size >= MAX_CLIENT_CACHE) {
    const oldestKey = clientSearchCache.keys().next().value;
    if (oldestKey) clientSearchCache.delete(oldestKey);
  }
  clientSearchCache.set(key, {
    expiresAt: Date.now() + CLIENT_CACHE_TTL_MS,
    data,
  });
}

function buildCombinedSignal(externalSignal?: AbortSignal, timeoutMs = 12_000): AbortSignal | undefined {
  const timeoutSignal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined;

  if (
    externalSignal &&
    timeoutSignal &&
    typeof AbortSignal !== 'undefined' &&
    typeof AbortSignal.any === 'function'
  ) {
    return AbortSignal.any([externalSignal, timeoutSignal]);
  }
  return externalSignal || timeoutSignal;
}

async function fetchDirectPublicHfHub(
  params: URLSearchParams,
  options?: FetchHubSearchOptions
): Promise<HubSearchResponse> {
  const fetchImpl = options?.fetchFn ?? fetch;
  const rawLimit = params.get('limit');
  const built = buildHuggingFaceHubSearchUrl(DIRECT_PUBLIC_HF_HUB_API, {
    type: params.get('type') || 'models',
    query: params.get('q') || params.get('search') || '',
    sort: params.get('sort') || 'trendingScore',
    direction: params.get('direction') || '-1',
    filter: params.get('filter') || '',
    limit: rawLimit ? Number(rawLimit) : 24,
    cursor: params.get('cursor') || '',
  });

  try {
    const res = await fetchImpl(built.url, {
      headers: { Accept: 'application/json' },
      signal: buildCombinedSignal(options?.signal, 12_000),
    });

    if (!res.ok) {
      const retryAfterSeconds = parseRetryAfterSeconds(res.headers);
      const errorCode: HubErrorCode = res.status === 429 ? 'rate_limited' : 'upstream_error';
      const error =
        res.status === 429
          ? retryAfterSeconds
            ? `Hugging Face Hub rate limit reached (HTTP 429). Retry after ${retryAfterSeconds}s.`
            : 'Hugging Face Hub rate limit reached (HTTP 429). Please retry shortly.'
          : `Hugging Face Hub returned status ${res.status}.`;

      return {
        mode: 'fallback',
        source: 'local-preview',
        type: built.resourceType,
        query: built.query,
        sort: built.sort,
        filter: built.filter,
        items: [],
        nextCursor: null,
        hasMore: false,
        upstreamStatus: res.status,
        errorCode,
        ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
        error,
      };
    }

    const rawItems = await res.json();
    if (!Array.isArray(rawItems)) {
      return {
        mode: 'fallback',
        source: 'local-preview',
        type: built.resourceType,
        query: built.query,
        sort: built.sort,
        filter: built.filter,
        items: [],
        nextCursor: null,
        hasMore: false,
        upstreamStatus: 502,
        errorCode: 'upstream_error',
        error: 'Hugging Face Hub returned an unexpected catalog response format.',
      };
    }

    const nextCursor = extractNextCursor(res.headers.get('link'));
    const items = rawItems.map((item) => normalizeHubItem(item, built.resourceType));

    return {
      mode: 'live',
      source: 'huggingface-hub',
      type: built.resourceType,
      query: built.query,
      sort: built.sort,
      filter: built.filter,
      items,
      nextCursor,
      hasMore: Boolean(nextCursor) && items.length >= built.limit,
      cached: false,
    };
  } catch (err) {
    if (options?.signal?.aborted) {
      throw err;
    }
    const isTimeout =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      mode: 'fallback',
      source: 'local-preview',
      type: built.resourceType,
      query: built.query,
      sort: built.sort,
      filter: built.filter,
      items: [],
      nextCursor: null,
      hasMore: false,
      errorCode: isTimeout ? 'timeout' : 'network_error',
      error: isTimeout
        ? 'Hugging Face Hub request timed out. Showing available HuggingMind native resources.'
        : 'Unable to reach Hugging Face external catalog right now; showing available HuggingMind resources.',
    };
  }
}

export async function fetchHubSearch(
  params: URLSearchParams,
  options?: FetchHubSearchOptions
): Promise<HubSearchResponse> {
  const key = params.toString();
  const useCache = !options?.skipCache && !options?.fetchFn;
  if (useCache) {
    const cached = clientSearchCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
  }

  const rawType = params.get('type') || 'models';
  if (!isSupportedResourceType(rawType)) {
    throw new Error('Invalid resource type. Supported values: models, datasets, spaces.');
  }

  const fetchImpl = options?.fetchFn ?? fetch;

  try {
    const res = await fetchImpl(`/api/hf/search?${key}`, {
      signal: buildCombinedSignal(options?.signal, 15_000),
    });

    if (res.status === 400) {
      const errPayload = await res.json().catch(() => null);
      throw new Error(errPayload?.error || 'Request failed with status 400');
    }

    if (res.ok) {
      const data = (await res.json().catch(() => null)) as HubSearchResponse | null;
      if (data && data.mode === 'live' && Array.isArray(data.items)) {
        if (useCache) {
          cacheSearchResponse(key, data);
        }
        return data;
      }

      if (data && data.mode === 'fallback') {
        if (data.upstreamStatus === 429 || data.errorCode === 'rate_limited') {
          return data;
        }
        const directData = await fetchDirectPublicHfHub(params, options);
        if (directData.mode === 'live') {
          if (useCache) {
            cacheSearchResponse(key, directData);
          }
          return directData;
        }
        return directData.error ? directData : data;
      }
    }

    // Proxy failed (e.g. HTTP 500 FUNCTION_INVOCATION_FAILED / 502 / 503 / non-JSON) -> try tokenless public HF Hub API
    const directData = await fetchDirectPublicHfHub(params, options);
    if (directData.mode === 'live') {
      if (useCache) {
        cacheSearchResponse(key, directData);
      }
      return directData;
    }

    return {
      ...directData,
      error:
        directData.error ||
        `Hugging Face catalog proxy unavailable (HTTP ${res.status}); showing HuggingMind native resources.`,
    };
  } catch (err) {
    if (
      options?.signal?.aborted ||
      (err instanceof Error && err.message.startsWith('Invalid resource type')) ||
      (err instanceof Error && err.message.startsWith('Request failed with status 400'))
    ) {
      throw err;
    }

    const directData = await fetchDirectPublicHfHub(params, options);
    if (directData.mode === 'live') {
      if (useCache) {
        cacheSearchResponse(key, directData);
      }
      return directData;
    }
    return directData;
  }
}

export function clearHubSearchClientCache(): void {
  clientSearchCache.clear();
}

export function mergeUniqueHubItems(existing: HubItem[], incoming: HubItem[]): HubItem[] {
  const seen = new Set(existing.map((item) => item.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

export { normalizeResourceType };
