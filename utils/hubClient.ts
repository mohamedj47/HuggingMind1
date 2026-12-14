import type { HubItem, HubSearchResponse } from '../types/hub';

interface ClientCacheEntry {
  expiresAt: number;
  data: HubSearchResponse;
}

const CLIENT_CACHE_TTL_MS = 45_000;
const MAX_CLIENT_CACHE = 80;
const clientSearchCache = new Map<string, ClientCacheEntry>();

export async function fetchHubSearch(
  params: URLSearchParams,
  options?: { signal?: AbortSignal; skipCache?: boolean }
): Promise<HubSearchResponse> {
  const key = params.toString();
  if (!options?.skipCache) {
    const cached = clientSearchCache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
  }

  const res = await fetch(`/api/hf/search?${key}`, {
    signal: options?.signal,
  });
  if (!res.ok) {
    const errPayload = await res.json().catch(() => null);
    throw new Error(
      errPayload?.error || `Request failed with status ${res.status}`
    );
  }

  const data: HubSearchResponse = await res.json();
  if (data.mode === 'live') {
    if (clientSearchCache.size >= MAX_CLIENT_CACHE) {
      const oldestKey = clientSearchCache.keys().next().value;
      if (oldestKey) clientSearchCache.delete(oldestKey);
    }
    clientSearchCache.set(key, {
      expiresAt: Date.now() + CLIENT_CACHE_TTL_MS,
      data,
    });
  }
  return data;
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
