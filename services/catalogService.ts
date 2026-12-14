import type { AIModelsResponse, ModelCapabilityMetadata, PricingTier } from '../types/ai';
import type { RepositoryRow, RepositoryType, VisibilityType } from '../types/database';
import type { HubItem, HubResourceType, HubSearchResponse } from '../types/hub';
import { fetchHubSearch } from '../utils/hubClient';
import { getRepositoryDetailPath } from '../utils/repoRoutes';
import {
  getPublicRepositories,
  type PublicRepositoriesResult,
  type RepositoryOwnerSummary,
} from './repositoryService';

export type CatalogSourceId = 'huggingmind' | 'huggingface' | 'groq' | 'openrouter';
export type CatalogSourceFilter = 'all' | CatalogSourceId;
export type CatalogSortOption = 'trendingScore' | 'downloads' | 'likes' | 'lastModified';
export type CatalogOwnershipKind = 'native' | 'external';

export interface UnifiedCatalogItem {
  canonicalKey: string;
  ownershipKind: CatalogOwnershipKind;
  source: CatalogSourceId;
  sourceLabel: string;
  id: string;
  name: string;
  author: string;
  repoType: RepositoryType;
  visibility?: VisibilityType;
  downloads: number;
  likes: number;
  trendingScore: number;
  lastModified?: string;
  task?: string;
  library?: string;
  sdk?: string;
  license?: string;
  tags: string[];
  url: string;
  detailPath?: string;
  chatCompatible?: boolean;
  provider?: CatalogSourceId;
  tier?: PricingTier;
  pricingNote?: string;
  emoji?: string;
  colorFrom?: string;
  colorTo?: string;
  description?: string;
  nativeRepository?: RepositoryRow;
  nativeOwner?: RepositoryOwnerSummary | null;
}

export interface UnifiedCatalogQuery {
  repoType: RepositoryType;
  search?: string;
  sourceFilter?: CatalogSourceFilter;
  sortBy?: CatalogSortOption;
  task?: string;
  library?: string;
  sdk?: string;
  license?: string;
  nativeLimit?: number;
  nativeOffset?: number;
  hfLimit?: number;
  hfCursor?: string | null;
  includeGatewayModels?: boolean;
  includeOwnPrivate?: boolean;
  viewerUserId?: string | null;
  signal?: AbortSignal;
}

export interface UnifiedCatalogResult {
  items: UnifiedCatalogItem[];
  nativeCount: number;
  externalCount: number;
  hfMode: 'live' | 'fallback' | 'skipped';
  hfNextCursor: string | null;
  hfHasMore: boolean;
  nativeHasMore: boolean;
  nativeTotalCount: number;
  availableSources: Array<{ id: CatalogSourceId; label: string; active: boolean }>;
  warnings: string[];
}

export interface UnifiedCatalogAdapters {
  fetchNative?: (params: {
    repoType: RepositoryType;
    search?: string;
    sortBy: 'trending' | 'likes' | 'recent' | 'downloads';
    task?: string;
    library?: string;
    sdk?: string;
    license?: string;
    limit: number;
    offset: number;
    includeOwnPrivate?: boolean;
    viewerUserId?: string | null;
  }) => Promise<PublicRepositoriesResult>;
  fetchExternalHf?: (
    params: URLSearchParams,
    options?: { signal?: AbortSignal }
  ) => Promise<HubSearchResponse>;
  fetchAiModels?: (signal?: AbortSignal) => Promise<AIModelsResponse | null>;
}

const CHAT_TASKS = new Set(['text-generation', 'image-text-to-text', 'conversational', 'any-to-any']);

function mapRepoTypeToHfType(repoType: RepositoryType): HubResourceType {
  if (repoType === 'dataset') return 'datasets';
  if (repoType === 'space') return 'spaces';
  return 'models';
}

function mapSortToNative(sortBy: CatalogSortOption): 'trending' | 'likes' | 'recent' | 'downloads' {
  if (sortBy === 'likes') return 'likes';
  if (sortBy === 'downloads') return 'downloads';
  if (sortBy === 'lastModified') return 'recent';
  return 'trending';
}

function extractLicenseFromTags(tags: string[]): string | undefined {
  for (const tag of tags) {
    if (tag.toLowerCase().startsWith('license:')) {
      const value = tag.slice('license:'.length).trim();
      if (value) return value;
    }
  }
  return undefined;
}

export function mapNativeRepositoryToCatalogItem(
  repo: RepositoryRow,
  owner: RepositoryOwnerSummary | null
): UnifiedCatalogItem {
  const ownerUsername = owner?.username || 'member';
  const id = `${ownerUsername}/${repo.slug}`;
  const detailPath = getRepositoryDetailPath(repo.repo_type, ownerUsername, repo.slug);

  return {
    canonicalKey: `huggingmind::${repo.id}`,
    ownershipKind: 'native',
    source: 'huggingmind',
    sourceLabel: 'HuggingMind (Native)',
    id,
    name: repo.name,
    author: owner?.full_name || ownerUsername,
    repoType: repo.repo_type,
    visibility: repo.visibility,
    downloads: repo.downloads_count,
    likes: repo.likes_count,
    trendingScore: repo.likes_count * 5 + repo.downloads_count,
    lastModified: repo.updated_at,
    task: repo.task || undefined,
    library: repo.library || undefined,
    sdk: repo.sdk || undefined,
    license: repo.license || undefined,
    tags: Array.isArray(repo.tags) ? repo.tags : [],
    url: detailPath,
    detailPath,
    provider: 'huggingmind',
    description: repo.description || undefined,
    nativeRepository: repo,
    nativeOwner: owner,
  };
}

export function mapHfItemToCatalogItem(
  item: HubItem,
  repoType: RepositoryType
): UnifiedCatalogItem {
  const license = extractLicenseFromTags(item.tags || []);
  const chatCompatible =
    typeof item.chatCompatible === 'boolean'
      ? item.chatCompatible
      : Boolean(item.task && CHAT_TASKS.has(item.task)) ||
        (item.tags || []).some((t) => CHAT_TASKS.has(t));

  return {
    canonicalKey: `huggingface::${repoType}::${item.id.toLowerCase()}`,
    ownershipKind: 'external',
    source: 'huggingface',
    sourceLabel: 'Hugging Face',
    id: item.id,
    name: item.name,
    author: item.author,
    repoType,
    downloads: item.downloads || 0,
    likes: item.likes || 0,
    trendingScore: item.trendingScore ?? (item.likes || 0) * 3 + (item.downloads || 0) * 0.01,
    lastModified: item.lastModified,
    task: item.task,
    library: item.library,
    sdk: item.sdk,
    license,
    tags: item.tags || [],
    url: item.url,
    chatCompatible,
    provider: 'huggingface',
    emoji: item.emoji,
    colorFrom: item.colorFrom,
    colorTo: item.colorTo,
    description: item.description,
  };
}

export function mapGatewayModelToCatalogItem(model: ModelCapabilityMetadata): UnifiedCatalogItem | null {
  if (model.provider !== 'groq' && model.provider !== 'openrouter') {
    return null;
  }
  const source: CatalogSourceId = model.provider;
  const sourceLabel = source === 'groq' ? 'Groq' : 'OpenRouter';
  const parts = model.id.split('/');
  const author = parts.length > 1 ? parts[0] : sourceLabel;

  return {
    canonicalKey: `${source}::model::${model.id.toLowerCase()}`,
    ownershipKind: 'external',
    source,
    sourceLabel,
    id: model.id,
    name: model.displayName || model.id,
    author,
    repoType: 'model',
    downloads: 0,
    likes: 0,
    trendingScore: model.tier === 'free' ? 40 : 20,
    task: model.taskLabel || 'text-generation',
    library: 'inference-gateway',
    tags: model.tags || [],
    url: '/chat',
    chatCompatible: model.chatCapable,
    provider: model.provider,
    tier: model.tier,
    pricingNote: model.pricing?.note,
    description:
      model.pricing?.note ||
      `Live inference model (${model.taskLabel || 'text-generation'}) via HuggingMind Universal Inference Gateway (${sourceLabel}).`,
  };
}

function matchesSearchAndFilters(
  item: UnifiedCatalogItem,
  query: UnifiedCatalogQuery
): boolean {
  const cleanSearch = (query.search || '').trim().toLowerCase();
  if (cleanSearch) {
    const haystack = [
      item.id,
      item.name,
      item.author,
      item.description || '',
      item.task || '',
      item.library || '',
      item.sdk || '',
      item.license || '',
      ...(item.tags || []),
    ]
      .join(' ')
      .toLowerCase();
    if (!haystack.includes(cleanSearch)) return false;
  }

  const cleanLicense = (query.license || '').trim().toLowerCase();
  if (cleanLicense) {
    const itemLicense = (item.license || '').toLowerCase();
    const hasTagLicense = (item.tags || []).some(
      (t) => t.toLowerCase() === `license:${cleanLicense}` || t.toLowerCase().includes(cleanLicense)
    );
    if (!itemLicense.includes(cleanLicense) && !hasTagLicense) {
      return false;
    }
  }

  if (query.task && (item.source === 'groq' || item.source === 'openrouter')) {
    const cleanTask = query.task.replace(/^task_categories:/i, '').toLowerCase();
    if (cleanTask && !CHAT_TASKS.has(cleanTask)) {
      return false;
    }
  }

  if (query.library) {
    const cleanLib = query.library.replace(/^(format|modality|library):/i, '').toLowerCase();
    if (item.source === 'groq' || item.source === 'openrouter') {
      if (cleanLib !== 'inference-gateway') return false;
    } else if (item.ownershipKind === 'native') {
      const itemLib = (item.library || '').toLowerCase();
      const hasTagLib = (item.tags || []).some((t) => t.toLowerCase().includes(cleanLib));
      if (!itemLib.includes(cleanLib) && !hasTagLib) {
        return false;
      }
    }
  }

  return true;
}

function compareCatalogItems(
  a: UnifiedCatalogItem,
  b: UnifiedCatalogItem,
  sortBy: CatalogSortOption,
  sourceFilter: CatalogSourceFilter
): number {
  if (sortBy === 'lastModified') {
    const ta = a.lastModified ? Date.parse(a.lastModified) : 0;
    const tb = b.lastModified ? Date.parse(b.lastModified) : 0;
    if (tb !== ta) return tb - ta;
  } else if (sortBy === 'downloads') {
    if (b.downloads !== a.downloads) return b.downloads - a.downloads;
  } else if (sortBy === 'likes') {
    if (b.likes !== a.likes) return b.likes - a.likes;
  } else {
    // When showing All Sources, give native HuggingMind repositories first-class visibility
    if (sourceFilter === 'all' && a.source === 'huggingmind' && b.source !== 'huggingmind') {
      return -1;
    }
    if (sourceFilter === 'all' && b.source === 'huggingmind' && a.source !== 'huggingmind') {
      return 1;
    }
    if (b.trendingScore !== a.trendingScore) return b.trendingScore - a.trendingScore;
    const ta = a.lastModified ? Date.parse(a.lastModified) : 0;
    const tb = b.lastModified ? Date.parse(b.lastModified) : 0;
    if (tb !== ta) return tb - ta;
  }
  return a.id.localeCompare(b.id);
}

export function deduplicateCatalogItems(items: UnifiedCatalogItem[]): UnifiedCatalogItem[] {
  const seen = new Set<string>();
  const unique: UnifiedCatalogItem[] = [];
  for (const item of items) {
    if (seen.has(item.canonicalKey)) continue;
    seen.add(item.canonicalKey);
    unique.push(item);
  }
  return unique;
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

export async function queryUnifiedCatalog(
  query: UnifiedCatalogQuery,
  adapters: UnifiedCatalogAdapters = {}
): Promise<UnifiedCatalogResult> {
  const sourceFilter: CatalogSourceFilter = query.sourceFilter || 'all';
  const sortBy: CatalogSortOption = query.sortBy || 'trendingScore';
  const warnings: string[] = [];

  const fetchNativeFn =
    adapters.fetchNative ?? ((params) => getPublicRepositories(params));
  const fetchHfFn =
    adapters.fetchExternalHf ?? ((params, opts) => fetchHubSearch(params, opts));
  const fetchAiFn =
    adapters.fetchAiModels ?? ((signal) => defaultFetchAiModels(signal));

  const shouldFetchNative = sourceFilter === 'all' || sourceFilter === 'huggingmind';
  const shouldFetchHf = sourceFilter === 'all' || sourceFilter === 'huggingface';
  const shouldFetchGateway =
    query.repoType === 'model' &&
    query.includeGatewayModels !== false &&
    (sourceFilter === 'all' || sourceFilter === 'groq' || sourceFilter === 'openrouter');

  const nativePromise: Promise<PublicRepositoriesResult | null> = shouldFetchNative
    ? fetchNativeFn({
        repoType: query.repoType,
        search: query.search?.trim() || undefined,
        sortBy: mapSortToNative(sortBy),
        task: query.task || undefined,
        library: query.library || undefined,
        sdk: query.sdk || undefined,
        license: query.license || undefined,
        limit: query.nativeLimit ?? 24,
        offset: query.nativeOffset ?? 0,
        includeOwnPrivate: query.includeOwnPrivate,
        viewerUserId: query.viewerUserId,
      }).catch((err) => {
        warnings.push(
          err instanceof Error ? `Native catalog error: ${err.message}` : 'Native catalog unavailable.'
        );
        return null;
      })
    : Promise.resolve(null);

  const hfPromise: Promise<HubSearchResponse | null> = shouldFetchHf
    ? (() => {
        const hfFilters = [
          query.task,
          query.library,
          query.sdk,
          query.license ? `license:${query.license.replace(/^license:/i, '')}` : '',
        ]
          .filter(Boolean)
          .join(',');
        const params = new URLSearchParams({
          type: mapRepoTypeToHfType(query.repoType),
          sort: sortBy,
          direction: '-1',
          limit: String(query.hfLimit ?? 24),
        });
        if (query.search?.trim()) params.set('q', query.search.trim());
        if (hfFilters) params.set('filter', hfFilters);
        if (query.hfCursor) params.set('cursor', query.hfCursor);
        return fetchHfFn(params, { signal: query.signal }).catch((err) => {
          if (err instanceof Error && err.name === 'AbortError') {
            throw err;
          }
          warnings.push(
            err instanceof Error
              ? `Hugging Face catalog unreachable: ${err.message}`
              : 'Hugging Face catalog unreachable.'
          );
          return null;
        });
      })()
    : Promise.resolve(null);

  const gatewayPromise: Promise<AIModelsResponse | null> = shouldFetchGateway
    ? fetchAiFn(query.signal).catch(() => null)
    : Promise.resolve(null);

  const [nativeRes, hfRes, gatewayRes] = await Promise.all([
    nativePromise,
    hfPromise,
    gatewayPromise,
  ]);

  const collected: UnifiedCatalogItem[] = [];

  if (nativeRes) {
    for (const entry of nativeRes.items) {
      collected.push(mapNativeRepositoryToCatalogItem(entry.repository, entry.owner));
    }
  }

  let hfMode: 'live' | 'fallback' | 'skipped' = 'skipped';
  if (hfRes) {
    hfMode = hfRes.mode;
    if (hfRes.mode === 'fallback') {
      warnings.push(
        hfRes.error
          ? `Hugging Face external catalog unavailable: ${hfRes.error} Showing HuggingMind native resources.`
          : 'Hugging Face Hub upstream is temporarily unavailable; showing available native resources.'
      );
    }
    for (const item of hfRes.items) {
      const mapped = mapHfItemToCatalogItem(item, query.repoType);
      if (matchesSearchAndFilters(mapped, query)) {
        collected.push(mapped);
      }
    }
  }

  let hasGroq = false;
  let hasOpenRouter = false;
  if (gatewayRes?.liveAvailable && Array.isArray(gatewayRes.models)) {
    for (const model of gatewayRes.models) {
      if (!model.isLive) continue;
      if (model.provider === 'groq') hasGroq = true;
      if (model.provider === 'openrouter') hasOpenRouter = true;
      if (sourceFilter !== 'all' && model.provider !== sourceFilter) continue;
      const mapped = mapGatewayModelToCatalogItem(model);
      if (mapped && matchesSearchAndFilters(mapped, query)) {
        collected.push(mapped);
      }
    }
  }

  const deduped = deduplicateCatalogItems(collected).sort((a, b) =>
    compareCatalogItems(a, b, sortBy, sourceFilter)
  );

  const nativeCount = deduped.filter((i) => i.source === 'huggingmind').length;
  const externalCount = deduped.length - nativeCount;

  const availableSources: Array<{ id: CatalogSourceId; label: string; active: boolean }> = [
    { id: 'huggingmind', label: 'HuggingMind (Native)', active: true },
    { id: 'huggingface', label: 'Hugging Face', active: hfMode !== 'fallback' },
  ];
  if (query.repoType === 'model') {
    if (hasGroq || sourceFilter === 'groq') {
      availableSources.push({ id: 'groq', label: 'Groq Gateway', active: hasGroq });
    }
    if (hasOpenRouter || sourceFilter === 'openrouter') {
      availableSources.push({ id: 'openrouter', label: 'OpenRouter Gateway', active: hasOpenRouter });
    }
  }

  return {
    items: deduped,
    nativeCount,
    externalCount,
    hfMode,
    hfNextCursor: hfRes?.nextCursor ?? null,
    hfHasMore: Boolean(hfRes?.hasMore && hfRes?.nextCursor),
    nativeHasMore: Boolean(nativeRes?.hasMore),
    nativeTotalCount: nativeRes?.totalCount ?? nativeCount,
    availableSources,
    warnings,
  };
}
