import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClientAsync } from '../lib/supabase';
import type { Database, ProfileRow, RepositoryType } from '../types/database';
import type { HubItem, HubResourceType, HubSearchResponse } from '../types/hub';
import { fetchHubSearch } from '../utils/hubClient';
import { getRepositoryDetailPath } from '../utils/repoRoutes';
import {
  mapGatewayModelToCatalogItem,
  mapHfItemToCatalogItem,
  mapNativeRepositoryToCatalogItem,
  type CatalogSortOption,
  type CatalogSourceFilter,
  type UnifiedCatalogItem,
} from './catalogService';
import {
  getPublicCollections,
  type CollectionWithMeta,
  type PaginatedCollectionsResult,
} from './collectionService';
import { getPublicRepositories, type PublicRepositoriesResult } from './repositoryService';
import type { AIModelsResponse } from '../types/ai';

export type GlobalSearchCategory =
  | 'all'
  | 'models'
  | 'datasets'
  | 'spaces'
  | 'users'
  | 'collections';

export type GlobalSearchSort = 'relevance' | 'popular' | 'recent';

export interface SearchUserResult {
  id: string;
  username: string;
  fullName: string | null;
  avatarUrl: string | null;
  bio: string | null;
  isVerified: boolean;
  detailPath: string;
}

export interface SearchCollectionResult {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  ownerUsername: string;
  ownerDisplayName: string;
  itemsCount: number;
  updatedAt: string;
  detailPath: string;
}

export interface GlobalSearchQuery {
  query: string;
  category?: GlobalSearchCategory;
  source?: CatalogSourceFilter;
  sort?: GlobalSearchSort;
  page?: number;
  pageSize?: number;
  signal?: AbortSignal;
}

export interface GlobalSearchResult {
  query: string;
  category: GlobalSearchCategory;
  source: CatalogSourceFilter;
  sort: GlobalSearchSort;
  page: number;
  pageSize: number;
  models: UnifiedCatalogItem[];
  datasets: UnifiedCatalogItem[];
  spaces: UnifiedCatalogItem[];
  users: SearchUserResult[];
  collections: SearchCollectionResult[];
  counts: {
    models: number;
    datasets: number;
    spaces: number;
    users: number;
    collections: number;
    total: number;
  };
  hasMore: boolean;
  warnings: string[];
}

export interface QuickSuggestionItem {
  key: string;
  kind: 'model' | 'dataset' | 'space' | 'user' | 'collection';
  title: string;
  subtitle: string;
  sourceLabel: string;
  detailPath?: string;
  externalTarget?: { type: HubResourceType; id: string; url: string };
}

export interface GlobalSearchAdapters {
  searchUsers?: (query: string, limit: number) => Promise<SearchUserResult[]>;
  searchCollections?: (params: {
    search?: string;
    limit?: number;
    offset?: number;
  }) => Promise<PaginatedCollectionsResult>;
  searchPublicRepos?: (params: {
    repoType?: RepositoryType;
    search?: string;
    sortBy?: 'trending' | 'likes' | 'recent' | 'downloads';
    limit?: number;
    offset?: number;
  }) => Promise<PublicRepositoriesResult>;
  searchExternalHf?: (
    params: URLSearchParams,
    options?: { signal?: AbortSignal }
  ) => Promise<HubSearchResponse>;
  fetchAiModels?: (signal?: AbortSignal) => Promise<AIModelsResponse | null>;
}

function escapePostgrestLike(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
    .replace(/[,()]/g, ' ')
    .trim();
}

export async function searchPublicUsers(
  query: string,
  limit = 12
): Promise<SearchUserResult[]> {
  let client: SupabaseClient<Database>;
  try {
    client = await getSupabaseClientAsync();
  } catch {
    return [];
  }
  const safeLimit = Math.max(1, Math.min(30, Math.floor(limit)));
  const clean = escapePostgrestLike(query);

  let builder = client
    .from('profiles')
    .select('id, username, full_name, avatar_url, bio, is_verified, updated_at');

  if (clean) {
    builder = builder.or(
      `username.ilike.%${clean}%,full_name.ilike.%${clean}%,bio.ilike.%${clean}%`
    );
  }

  const { data, error } = await builder
    .order('updated_at', { ascending: false })
    .limit(safeLimit);

  if (error) {
    throw new Error(error.message || 'Unable to search profiles.');
  }

  return ((data || []) as Array<
    Pick<
      ProfileRow,
      'id' | 'username' | 'full_name' | 'avatar_url' | 'bio' | 'is_verified'
    >
  >).map((p) => ({
    id: p.id,
    username: p.username,
    fullName: p.full_name,
    avatarUrl: p.avatar_url,
    bio: p.bio,
    isVerified: p.is_verified,
    detailPath: `/profile/${encodeURIComponent(p.username)}`,
  }));
}

function mapCollectionToSearchResult(col: CollectionWithMeta): SearchCollectionResult | null {
  if (col.visibility !== 'public') return null;
  const ownerUsername = col.owner?.username || 'member';
  return {
    id: col.id,
    title: col.title,
    slug: col.slug,
    description: col.description,
    ownerUsername,
    ownerDisplayName: col.owner?.full_name || ownerUsername,
    itemsCount: col.itemsCount,
    updatedAt: col.updated_at,
    detailPath: `/collections/${encodeURIComponent(ownerUsername)}/${encodeURIComponent(col.slug)}`,
  };
}

async function defaultFetchAiModels(signal?: AbortSignal): Promise<AIModelsResponse | null> {
  try {
    const res = await fetch('/api/ai/models', { signal });
    if (!res.ok) return null;
    return (await res.json()) as AIModelsResponse;
  } catch {
    return null;
  }
}

function mapSortToNative(sort: GlobalSearchSort): 'trending' | 'likes' | 'recent' | 'downloads' {
  if (sort === 'recent') return 'recent';
  if (sort === 'popular') return 'downloads';
  return 'trending';
}

function mapSortToCatalog(sort: GlobalSearchSort): CatalogSortOption {
  if (sort === 'recent') return 'lastModified';
  if (sort === 'popular') return 'downloads';
  return 'trendingScore';
}

function filterAndSortCatalogItems(
  items: UnifiedCatalogItem[],
  query: string,
  sort: GlobalSearchSort,
  source: CatalogSourceFilter
): UnifiedCatalogItem[] {
  const q = query.trim().toLowerCase();
  const seen = new Set<string>();
  const filtered: UnifiedCatalogItem[] = [];

  for (const item of items) {
    // Defense-in-depth: never leak private native repositories into public search
    if (item.nativeRepository && item.nativeRepository.visibility !== 'public') {
      continue;
    }
    if (source !== 'all' && item.source !== source) {
      continue;
    }
    if (q) {
      const hay = `${item.id} ${item.name} ${item.author} ${item.description || ''} ${item.task || ''} ${item.library || ''} ${item.license || ''} ${item.tags.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    if (seen.has(item.canonicalKey)) continue;
    seen.add(item.canonicalKey);
    filtered.push(item);
  }

  return filtered.sort((a, b) => {
    if (sort === 'recent') {
      const ta = a.lastModified ? Date.parse(a.lastModified) : 0;
      const tb = b.lastModified ? Date.parse(b.lastModified) : 0;
      if (tb !== ta) return tb - ta;
    } else if (sort === 'popular') {
      const popA = a.downloads + a.likes * 10;
      const popB = b.downloads + b.likes * 10;
      if (popB !== popA) return popB - popA;
    } else {
      if (a.source === 'huggingmind' && b.source !== 'huggingmind') return -1;
      if (b.source === 'huggingmind' && a.source !== 'huggingmind') return 1;
      if (b.trendingScore !== a.trendingScore) return b.trendingScore - a.trendingScore;
    }
    return a.id.localeCompare(b.id);
  });
}

export async function runGlobalSearch(
  params: GlobalSearchQuery,
  adapters: GlobalSearchAdapters = {}
): Promise<GlobalSearchResult> {
  const query = (params.query || '').trim();
  const category: GlobalSearchCategory = params.category || 'all';
  const source: CatalogSourceFilter = params.source || 'all';
  const sort: GlobalSearchSort = params.sort || 'relevance';
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const pageSize = Math.max(4, Math.min(24, Math.floor(params.pageSize ?? 12)));
  const offset = (page - 1) * pageSize;
  const warnings: string[] = [];

  const searchUsersFn = adapters.searchUsers ?? searchPublicUsers;
  const searchCollectionsFn =
    adapters.searchCollections ?? ((p) => getPublicCollections(p));
  const searchReposFn =
    adapters.searchPublicRepos ?? ((p) => getPublicRepositories(p));
  const searchHfFn =
    adapters.searchExternalHf ?? ((p, opts) => fetchHubSearch(p, opts));
  const fetchAiFn =
    adapters.fetchAiModels ?? ((signal) => defaultFetchAiModels(signal));

  const needModels = category === 'all' || category === 'models';
  const needDatasets = category === 'all' || category === 'datasets';
  const needSpaces = category === 'all' || category === 'spaces';
  const needUsers = (category === 'all' || category === 'users') && (source === 'all' || source === 'huggingmind');
  const needCollections = (category === 'all' || category === 'collections') && (source === 'all' || source === 'huggingmind');

  const fetchNativeRepos = source === 'all' || source === 'huggingmind';
  const fetchHfExternal = source === 'all' || source === 'huggingface';
  const fetchGateway = needModels && (source === 'all' || source === 'groq' || source === 'openrouter');

  const hfLimit = category === 'all' ? 8 : pageSize;
  const nativeLimit = category === 'all' ? 8 : pageSize;
  const nativeOffset = category === 'all' ? 0 : offset;

  const nativeModelsPromise =
    needModels && fetchNativeRepos
      ? searchReposFn({
          repoType: 'model',
          search: query || undefined,
          sortBy: mapSortToNative(sort),
          limit: nativeLimit,
          offset: nativeOffset,
        }).catch((e) => {
          warnings.push(e instanceof Error ? e.message : 'Native models search failed.');
          return null;
        })
      : Promise.resolve(null);

  const nativeDatasetsPromise =
    needDatasets && fetchNativeRepos
      ? searchReposFn({
          repoType: 'dataset',
          search: query || undefined,
          sortBy: mapSortToNative(sort),
          limit: nativeLimit,
          offset: nativeOffset,
        }).catch((e) => {
          warnings.push(e instanceof Error ? e.message : 'Native datasets search failed.');
          return null;
        })
      : Promise.resolve(null);

  const nativeSpacesPromise =
    needSpaces && fetchNativeRepos
      ? searchReposFn({
          repoType: 'space',
          search: query || undefined,
          sortBy: mapSortToNative(sort),
          limit: nativeLimit,
          offset: nativeOffset,
        }).catch((e) => {
          warnings.push(e instanceof Error ? e.message : 'Native spaces search failed.');
          return null;
        })
      : Promise.resolve(null);

  const hfSearchFor = (type: HubResourceType): Promise<HubSearchResponse | null> => {
    const p = new URLSearchParams({
      type,
      sort: mapSortToCatalog(sort),
      direction: '-1',
      limit: String(hfLimit),
    });
    if (query) p.set('q', query);
    return searchHfFn(p, { signal: params.signal }).catch(() => null);
  };

  const hfModelsPromise = needModels && fetchHfExternal ? hfSearchFor('models') : Promise.resolve(null);
  const hfDatasetsPromise = needDatasets && fetchHfExternal ? hfSearchFor('datasets') : Promise.resolve(null);
  const hfSpacesPromise = needSpaces && fetchHfExternal ? hfSearchFor('spaces') : Promise.resolve(null);
  const gatewayPromise = fetchGateway ? fetchAiFn(params.signal).catch(() => null) : Promise.resolve(null);

  const usersPromise = needUsers
    ? searchUsersFn(query, category === 'users' ? pageSize : 6).catch((e) => {
        warnings.push(e instanceof Error ? e.message : 'Profile search unavailable.');
        return [];
      })
    : Promise.resolve([]);

  const collectionsPromise = needCollections
    ? searchCollectionsFn({
        search: query || undefined,
        limit: category === 'collections' ? pageSize : 6,
        offset: category === 'collections' ? offset : 0,
      }).catch((e) => {
        warnings.push(e instanceof Error ? e.message : 'Collections search unavailable.');
        return { collections: [], totalCount: 0, limit: 6, offset: 0, hasMore: false };
      })
    : Promise.resolve({ collections: [], totalCount: 0, limit: 6, offset: 0, hasMore: false });

  const [
    nativeModels,
    nativeDatasets,
    nativeSpaces,
    hfModels,
    hfDatasets,
    hfSpaces,
    gatewayRes,
    users,
    collectionsRes,
  ] = await Promise.all([
    nativeModelsPromise,
    nativeDatasetsPromise,
    nativeSpacesPromise,
    hfModelsPromise,
    hfDatasetsPromise,
    hfSpacesPromise,
    gatewayPromise,
    usersPromise,
    collectionsPromise,
  ]);

  const modelCandidates: UnifiedCatalogItem[] = [];
  if (nativeModels) {
    for (const item of nativeModels.items) {
      if (item.repository.visibility === 'public') {
        modelCandidates.push(mapNativeRepositoryToCatalogItem(item.repository, item.owner));
      }
    }
  }
  if (hfModels?.items) {
    for (const item of hfModels.items) {
      modelCandidates.push(mapHfItemToCatalogItem(item, 'model'));
    }
  }
  if (gatewayRes?.liveAvailable && Array.isArray(gatewayRes.models)) {
    for (const gm of gatewayRes.models) {
      if (!gm.isLive) continue;
      const mapped = mapGatewayModelToCatalogItem(gm);
      if (mapped) modelCandidates.push(mapped);
    }
  }

  const datasetCandidates: UnifiedCatalogItem[] = [];
  if (nativeDatasets) {
    for (const item of nativeDatasets.items) {
      if (item.repository.visibility === 'public') {
        datasetCandidates.push(mapNativeRepositoryToCatalogItem(item.repository, item.owner));
      }
    }
  }
  if (hfDatasets?.items) {
    for (const item of hfDatasets.items) {
      datasetCandidates.push(mapHfItemToCatalogItem(item, 'dataset'));
    }
  }

  const spaceCandidates: UnifiedCatalogItem[] = [];
  if (nativeSpaces) {
    for (const item of nativeSpaces.items) {
      if (item.repository.visibility === 'public') {
        spaceCandidates.push(mapNativeRepositoryToCatalogItem(item.repository, item.owner));
      }
    }
  }
  if (hfSpaces?.items) {
    for (const item of hfSpaces.items) {
      spaceCandidates.push(mapHfItemToCatalogItem(item, 'space'));
    }
  }

  const models = filterAndSortCatalogItems(modelCandidates, query, sort, source);
  const datasets = filterAndSortCatalogItems(datasetCandidates, query, sort, source);
  const spaces = filterAndSortCatalogItems(spaceCandidates, query, sort, source);

  const collections = (collectionsRes.collections || [])
    .map(mapCollectionToSearchResult)
    .filter((c): c is SearchCollectionResult => Boolean(c));

  const counts = {
    models: models.length,
    datasets: datasets.length,
    spaces: spaces.length,
    users: users.length,
    collections: collections.length,
    total: models.length + datasets.length + spaces.length + users.length + collections.length,
  };

  const hasMore = Boolean(
    (category === 'models' && (nativeModels?.hasMore || hfModels?.hasMore)) ||
      (category === 'datasets' && (nativeDatasets?.hasMore || hfDatasets?.hasMore)) ||
      (category === 'spaces' && (nativeSpaces?.hasMore || hfSpaces?.hasMore)) ||
      (category === 'collections' && collectionsRes.hasMore)
  );

  return {
    query,
    category,
    source,
    sort,
    page,
    pageSize,
    models,
    datasets,
    spaces,
    users,
    collections,
    counts,
    hasMore,
    warnings,
  };
}

export async function fetchQuickSearchSuggestions(
  query: string,
  signal?: AbortSignal,
  adapters: GlobalSearchAdapters = {}
): Promise<QuickSuggestionItem[]> {
  const clean = query.trim();
  if (clean.length < 2) return [];

  const result = await runGlobalSearch(
    {
      query: clean,
      category: 'all',
      source: 'all',
      sort: 'relevance',
      page: 1,
      pageSize: 6,
      signal,
    },
    adapters
  );

  const suggestions: QuickSuggestionItem[] = [];

  for (const m of result.models.slice(0, 3)) {
    suggestions.push({
      key: `model:${m.canonicalKey}`,
      kind: 'model',
      title: m.id,
      subtitle: m.task || 'Model',
      sourceLabel: m.sourceLabel,
      detailPath: m.detailPath || (m.url.startsWith('/') ? m.url : undefined),
      externalTarget:
        m.source === 'huggingface'
          ? { type: 'models', id: m.id, url: m.url }
          : undefined,
    });
  }

  for (const d of result.datasets.slice(0, 2)) {
    suggestions.push({
      key: `dataset:${d.canonicalKey}`,
      kind: 'dataset',
      title: d.id,
      subtitle: d.task || 'Dataset',
      sourceLabel: d.sourceLabel,
      detailPath: d.detailPath,
      externalTarget:
        d.source === 'huggingface'
          ? { type: 'datasets', id: d.id, url: d.url }
          : undefined,
    });
  }

  for (const s of result.spaces.slice(0, 2)) {
    suggestions.push({
      key: `space:${s.canonicalKey}`,
      kind: 'space',
      title: s.id,
      subtitle: s.sdk || 'Space',
      sourceLabel: s.sourceLabel,
      detailPath: s.detailPath,
      externalTarget:
        s.source === 'huggingface'
          ? { type: 'spaces', id: s.id, url: s.url }
          : undefined,
    });
  }

  for (const u of result.users.slice(0, 2)) {
    suggestions.push({
      key: `user:${u.id}`,
      kind: 'user',
      title: `@${u.username}`,
      subtitle: u.fullName || 'Community Member',
      sourceLabel: 'User',
      detailPath: u.detailPath,
    });
  }

  for (const c of result.collections.slice(0, 2)) {
    suggestions.push({
      key: `col:${c.id}`,
      kind: 'collection',
      title: c.title,
      subtitle: `Collection by @${c.ownerUsername}`,
      sourceLabel: 'Collection',
      detailPath: c.detailPath,
    });
  }

  return suggestions;
}

export function getCatalogItemLink(item: UnifiedCatalogItem): {
  internalPath?: string;
  externalUrl?: string;
  hfTarget?: { type: HubResourceType; id: string; url: string };
} {
  if (item.source === 'huggingmind' && item.nativeOwner?.username && item.nativeRepository) {
    return {
      internalPath: getRepositoryDetailPath(
        item.nativeRepository.repo_type,
        item.nativeOwner.username,
        item.nativeRepository.slug
      ),
    };
  }
  if (item.detailPath) {
    return { internalPath: item.detailPath };
  }
  if (item.source === 'groq' || item.source === 'openrouter') {
    return {
      internalPath: `/chat?model=${encodeURIComponent(item.id)}`,
    };
  }
  const hfType: HubResourceType =
    item.repoType === 'dataset' ? 'datasets' : item.repoType === 'space' ? 'spaces' : 'models';
  return {
    externalUrl: item.url,
    hfTarget: { type: hfType, id: item.id, url: item.url },
  };
}
