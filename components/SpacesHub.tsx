import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BadgeCheck,
  Clock,
  Code2,
  Download,
  Filter,
  Heart,
  Layers,
  LayoutGrid,
  Lock,
  Play,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  deduplicateCatalogItems,
  queryUnifiedCatalog,
  type CatalogSortOption,
  type CatalogSourceFilter,
  type CatalogSourceId,
  type UnifiedCatalogItem,
} from '../services/catalogService';
import {
  getRepositoryBookmarkStatus,
  getRepositoryLikeStatus,
  type RepositoryLikeStatus,
} from '../services/interactionService';
import { notifyRepositoryLiked } from '../services/notificationService';
import { formatCompactNumber, formatRelativeTime } from '../types/hub';
import { getRepositoryDetailPath } from '../utils/repoRoutes';
import { HubResourceModal, type HubResourceTarget } from './HubResourceModal';
import { BookmarkButton } from './social/BookmarkButton';
import { LikeButton } from './social/LikeButton';

interface SpacesHubProps {
  initialQuery?: string;
  onQueryReset?: () => void;
  onNavigate?: (path: string) => void;
}

const SDK_FILTERS = [
  { id: '', label: 'All SDKs' },
  { id: 'static', label: 'Static HTML' },
  { id: 'gradio-lite', label: 'Gradio-Lite' },
  { id: 'pyodide', label: 'Pyodide' },
  { id: 'webgpu', label: 'WebGPU' },
  { id: 'gradio', label: 'Gradio' },
  { id: 'streamlit', label: 'Streamlit' },
  { id: 'docker', label: 'Docker' },
];

const SPACE_LICENSES = [
  { id: '', label: 'All Licenses' },
  { id: 'mit', label: 'MIT' },
  { id: 'apache-2.0', label: 'Apache 2.0' },
  { id: 'gpl-3.0', label: 'GPL 3.0' },
  { id: 'cc-by-4.0', label: 'CC BY 4.0' },
  { id: 'bsd-3-clause', label: 'BSD 3-Clause' },
];

const SORT_OPTIONS: Array<{ value: CatalogSortOption; label: string }> = [
  { value: 'trendingScore', label: 'Trending' },
  { value: 'likes', label: 'Most Likes' },
  { value: 'lastModified', label: 'Recently Updated' },
];

const FROM_CLASS_MAP: Record<string, string> = {
  blue: 'from-blue-600',
  indigo: 'from-indigo-600',
  purple: 'from-purple-600',
  pink: 'from-pink-600',
  red: 'from-red-600',
  orange: 'from-orange-500',
  yellow: 'from-amber-500',
  green: 'from-emerald-600',
  teal: 'from-teal-600',
  cyan: 'from-cyan-600',
  gray: 'from-slate-600',
};

const TO_CLASS_MAP: Record<string, string> = {
  blue: 'to-blue-800',
  indigo: 'to-indigo-800',
  purple: 'to-purple-800',
  pink: 'to-rose-700',
  red: 'to-red-800',
  orange: 'to-orange-700',
  yellow: 'to-amber-700',
  green: 'to-emerald-800',
  teal: 'to-teal-800',
  cyan: 'to-cyan-800',
  gray: 'to-slate-800',
};

const NATIVE_PAGE_SIZE = 12;

function getSpaceGradientClasses(colorFrom?: string, colorTo?: string): string {
  const from = (colorFrom && FROM_CLASS_MAP[colorFrom.toLowerCase()]) || 'from-slate-700';
  const to = (colorTo && TO_CLASS_MAP[colorTo.toLowerCase()]) || 'to-indigo-800';
  return `bg-gradient-to-br ${from} ${to}`;
}

function isBrowserSandboxSdk(sdk?: string): boolean {
  const lower = (sdk || '').toLowerCase();
  return lower === 'static' || lower === 'gradio-lite' || lower === 'pyodide' || lower === 'webgpu';
}

export const SpacesHub: React.FC<SpacesHubProps> = ({
  initialQuery = '',
  onQueryReset,
  onNavigate,
}) => {
  const { isAuthenticated, isConfigured, loading: authLoading, user } = useAuth();
  const userId = user?.id ?? null;

  const [searchInput, setSearchInput] = useState(initialQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery);
  const [sourceFilter, setSourceFilter] = useState<CatalogSourceFilter>('all');
  const [selectedSdk, setSelectedSdk] = useState('');
  const [selectedLicense, setSelectedLicense] = useState('');
  const [sortBy, setSortBy] = useState<CatalogSortOption>('trendingScore');

  const [items, setItems] = useState<UnifiedCatalogItem[]>([]);
  const [availableSources, setAvailableSources] = useState<
    Array<{ id: CatalogSourceId; label: string; active: boolean }>
  >([
    { id: 'huggingmind', label: 'HuggingMind (Native)', active: true },
    { id: 'huggingface', label: 'Hugging Face', active: true },
  ]);
  const [hfNextCursor, setHfNextCursor] = useState<string | null>(null);
  const [hfHasMore, setHfHasMore] = useState(false);
  const [nativeHasMore, setNativeHasMore] = useState(false);
  const [nativeOffset, setNativeOffset] = useState(0);
  const [hfMode, setHfMode] = useState<'live' | 'fallback' | 'skipped'>('live');
  const [warnings, setWarnings] = useState<string[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedSpace, setSelectedSpace] = useState<UnifiedCatalogItem | null>(null);
  const [resourceModalTarget, setResourceModalTarget] = useState<HubResourceTarget | null>(null);

  const [likeStatusMap, setLikeStatusMap] = useState<Record<string, RepositoryLikeStatus>>({});
  const [bookmarkStatusMap, setBookmarkStatusMap] = useState<Record<string, boolean>>({});
  const [likeStatusLoading, setLikeStatusLoading] = useState(false);

  const requestAbortRef = useRef<AbortController | null>(null);
  const itemsRef = useRef<UnifiedCatalogItem[]>([]);
  itemsRef.current = items;

  const nativeCount = useMemo(
    () => items.filter((item) => item.ownershipKind === 'native' || item.source === 'huggingmind').length,
    [items]
  );
  const externalCount = items.length - nativeCount;

  const hydrateNativeStatuses = useCallback(async (repoIds: string[]) => {
    if (repoIds.length === 0) return;
    setLikeStatusLoading(true);
    try {
      const [likesBatch, bookmarksBatch] = await Promise.all([
        getRepositoryLikeStatus(repoIds),
        getRepositoryBookmarkStatus(repoIds),
      ]);
      setLikeStatusMap((prev) => ({ ...prev, ...likesBatch }));
      setBookmarkStatusMap((prev) => ({ ...prev, ...bookmarksBatch }));
    } catch {
      // Keep fallback count
    } finally {
      setLikeStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    const nativeIds = itemsRef.current
      .map((item) => item.nativeRepository?.id)
      .filter((id): id is string => Boolean(id));
    if (nativeIds.length > 0) {
      void hydrateNativeStatuses(nativeIds);
    }
  }, [userId, hydrateNativeStatuses]);

  const openResourceModal = useCallback(
    (space: UnifiedCatalogItem, initialTab: 'files' | 'api' = 'files') => {
      setResourceModalTarget({
        type: 'spaces',
        id: space.id,
        name: space.name,
        url: space.url,
        sdk: space.sdk,
        initialTab,
      });
    },
    []
  );

  useEffect(() => {
    setSearchInput(initialQuery);
    setDebouncedQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedSpace(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const fetchCatalog = useCallback(
    async (opts?: { loadMore?: boolean; nextCursorVal?: string | null; nextNativeOffset?: number }) => {
      const isLoadMore = Boolean(opts?.loadMore);
      if (!isLoadMore) {
        requestAbortRef.current?.abort();
      }
      const controller = new AbortController();
      if (!isLoadMore) {
        requestAbortRef.current = controller;
        setLoading(true);
        setError(null);
      } else {
        setLoadingMore(true);
      }

      try {
        const result = await queryUnifiedCatalog({
          repoType: 'space',
          search: debouncedQuery.trim() || undefined,
          sourceFilter,
          sortBy,
          sdk: selectedSdk || undefined,
          license: selectedLicense || undefined,
          nativeLimit: NATIVE_PAGE_SIZE,
          nativeOffset: isLoadMore ? (opts?.nextNativeOffset ?? nativeOffset) : 0,
          hfLimit: 20,
          hfCursor: isLoadMore ? opts?.nextCursorVal : null,
          includeGatewayModels: false,
          includeOwnPrivate: Boolean(userId),
          viewerUserId: userId,
          signal: controller.signal,
        });

        if (controller.signal.aborted) return;

        setAvailableSources(result.availableSources);
        setHfMode(result.hfMode);
        setWarnings(result.warnings);
        setHfNextCursor(result.hfNextCursor);
        setHfHasMore(result.hfHasMore);
        setNativeHasMore(result.nativeHasMore);

        if (isLoadMore) {
          setItems((prev) => deduplicateCatalogItems([...prev, ...result.items]));
          setNativeOffset((prev) => prev + NATIVE_PAGE_SIZE);
        } else {
          setItems(result.items);
          setNativeOffset(NATIVE_PAGE_SIZE);
        }

        const nativeIds = result.items
          .map((item) => item.nativeRepository?.id)
          .filter((id): id is string => Boolean(id));
        if (nativeIds.length > 0) {
          void hydrateNativeStatuses(nativeIds);
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Unable to load Spaces catalog.');
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [
      userId,
      debouncedQuery,
      sourceFilter,
      sortBy,
      selectedSdk,
      selectedLicense,
      nativeOffset,
      hydrateNativeStatuses,
    ]
  );

  useEffect(() => {
    if (authLoading) return;
    void fetchCatalog({ loadMore: false });
    return () => {
      requestAbortRef.current?.abort();
    };
  }, [authLoading, isConfigured, userId, debouncedQuery, sourceFilter, sortBy, selectedSdk, selectedLicense]);

  const resetFilters = () => {
    setSearchInput('');
    setDebouncedQuery('');
    setSourceFilter('all');
    setSelectedSdk('');
    setSelectedLicense('');
    setSortBy('trendingScore');
    onQueryReset?.();
  };

  const hasActiveFilters = Boolean(
    debouncedQuery ||
      sourceFilter !== 'all' ||
      selectedSdk ||
      selectedLicense ||
      sortBy !== 'trendingScore'
  );

  return (
    <div className="flex-1 bg-white">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:py-8">
        <div className="mb-6 flex flex-col gap-4 border-b border-gray-200 pb-6 md:flex-row md:items-end md:justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <LayoutGrid className="h-6 w-6 text-blue-600" aria-hidden="true" />
              <h1 className="text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
                Spaces Hub
              </h1>
            </div>
            <p className="mt-1 text-sm text-gray-600">
              Native sandboxed browser AI apps (Static HTML, Gradio-Lite, Pyodide, WebGPU) unified with Hugging Face Spaces.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {onNavigate && (
              <button
                type="button"
                onClick={() =>
                  onNavigate(isAuthenticated ? '/new?type=space' : '/login?redirect=%2Fnew%3Ftype%3Dspace')
                }
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-gray-900 px-3.5 text-xs font-semibold text-white hover:bg-gray-800 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Space</span>
              </button>
            )}

            <div className="relative flex-1 sm:w-64 sm:flex-initial">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-gray-400"
              />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Filter Spaces..."
                aria-label="Filter Spaces by name"
                className="h-10 w-full rounded-lg border border-gray-200 bg-gray-50 pr-3 pl-9 text-sm text-gray-900 placeholder:text-gray-400 focus:border-blue-500 focus:bg-white focus:outline-none"
              />
            </div>

            <select
              aria-label="Filter Spaces by license"
              value={selectedLicense}
              onChange={(e) => setSelectedLicense(e.target.value)}
              className="h-10 rounded-lg border border-gray-200 bg-white px-3 text-sm font-medium text-gray-700 focus:border-blue-500 focus:outline-none"
            >
              {SPACE_LICENSES.map((lic) => (
                <option key={lic.id || 'all-lic'} value={lic.id}>
                  {lic.label}
                </option>
              ))}
            </select>

            <label htmlFor="spaces-sort" className="sr-only">
              Sort Spaces
            </label>
            <select
              id="spaces-sort"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as CatalogSortOption)}
              className="h-10 rounded-lg border border-gray-200 bg-white px-3 text-sm font-medium text-gray-700 focus:border-blue-500 focus:outline-none"
            >
              {SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  Sort: {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Source & SDK Bar */}
        <div className="mb-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter Spaces by source">
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-gray-600 mr-1">
                <Layers className="h-3.5 w-3.5 text-blue-600" />
                <span>Source:</span>
              </span>
              <button
                type="button"
                onClick={() => setSourceFilter('all')}
                className={`min-h-[32px] rounded-lg border px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                  sourceFilter === 'all'
                    ? 'border-gray-900 bg-gray-900 text-white'
                    : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                }`}
              >
                All Sources
              </button>
              {availableSources.map((src) => (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => setSourceFilter(src.id)}
                  className={`min-h-[32px] rounded-lg border px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    sourceFilter === src.id
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  {src.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3 text-sm text-gray-500 tabular-nums">
              {loading ? (
                <span>Loading unified Spaces catalog...</span>
              ) : (
                <span>
                  Showing <strong className="font-semibold text-gray-900">{items.length}</strong>{' '}
                  {items.length === 1 ? 'Space' : 'Spaces'}
                  {sourceFilter === 'all' && items.length > 0
                    ? ` · ${nativeCount} HuggingMind (Native) · ${externalCount} external`
                    : sourceFilter === 'huggingmind' && items.length > 0
                      ? ' · HuggingMind (Native)'
                      : ''}
                  {hfMode === 'fallback' && sourceFilter !== 'huggingmind'
                    ? ' · Upstream unavailable'
                    : ''}
                </span>
              )}
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="inline-flex items-center gap-1 text-xs font-medium text-gray-600 hover:text-gray-900"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Reset</span>
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Filter Spaces by SDK">
            {SDK_FILTERS.map((sdk) => {
              const active = selectedSdk === sdk.id;
              return (
                <button
                  key={sdk.id || 'all-sdks'}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSelectedSdk(sdk.id)}
                  className={`min-h-[34px] rounded-lg border px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    active
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50'
                  }`}
                >
                  {sdk.label}
                </button>
              );
            })}
          </div>
        </div>

        {warnings.length > 0 && !loading && (
          <div className="mb-5 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{warnings[0]}</span>
          </div>
        )}

        {error && !loading && (
          <div className="mb-5 flex flex-col items-start justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 sm:flex-row sm:items-center">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void fetchCatalog({ loadMore: false })}
              className="rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-100"
            >
              Retry
            </button>
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 9 }).map((_, idx) => (
              <div
                key={idx}
                className="h-44 animate-pulse rounded-xl border border-gray-200 bg-gray-100 p-4"
              >
                <div className="h-5 w-12 rounded bg-gray-200" />
                <div className="mt-5 h-5 w-3/4 rounded bg-gray-200" />
                <div className="mt-2 h-3 w-1/2 rounded bg-gray-200" />
                <div className="mt-8 h-3 w-1/3 rounded bg-gray-200" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-gray-200 bg-gray-50 px-6 py-16 text-center">
            <Filter className="mb-3 h-8 w-8 text-gray-400" />
            <h2 className="text-base font-semibold text-gray-900">No Spaces matched your filters</h2>
            <p className="mt-1 max-w-md text-sm text-gray-600">
              Try selecting All SDKs, switching Sources, or clearing your current search query.
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="mt-4 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
              >
                Reset all filters
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((space) => {
                const isNative = space.source === 'huggingmind' && Boolean(space.nativeRepository);
                const nativeRepo = space.nativeRepository;
                const nativeOwner = space.nativeOwner;
                const detailPath =
                  space.detailPath ||
                  (nativeRepo
                    ? getRepositoryDetailPath(
                        'space',
                        nativeOwner?.username || 'member',
                        nativeRepo.slug
                      )
                    : null);

                if (isNative && nativeRepo && detailPath) {
                  const likeEntry = likeStatusMap[nativeRepo.id];
                  const browserCapable = isBrowserSandboxSdk(space.sdk);

                  return (
                    <article
                      key={space.canonicalKey}
                      className="group flex min-h-[168px] flex-col justify-between rounded-xl border border-blue-200 bg-white p-5 transition-colors hover:border-blue-400 hover:bg-blue-50/20"
                    >
                      <div className="min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-gray-500">
                              <span className="font-semibold text-blue-700">Source: {space.sourceLabel}</span>
                              {nativeRepo.visibility === 'private' && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                  <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                                  <span>Private</span>
                                </span>
                              )}
                              <span aria-hidden="true">·</span>
                              <span className={browserCapable ? 'text-emerald-700' : 'text-amber-700'}>
                                {browserCapable ? 'Browser Runtime' : 'External / Source'}
                              </span>
                            </div>

                            <a
                              href={detailPath}
                              onClick={(e) => {
                                if (onNavigate) {
                                  e.preventDefault();
                                  onNavigate(detailPath);
                                }
                              }}
                              className="block truncate text-base font-bold text-gray-900 group-hover:text-blue-700 hover:underline"
                            >
                              {space.name}
                            </a>

                            <p className="mt-0.5 flex items-center gap-1 truncate font-mono text-xs text-gray-500">
                              <span>{space.id}</span>
                              {nativeOwner?.is_verified && (
                                <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                              )}
                            </p>
                          </div>

                          <a
                            href={detailPath}
                            onClick={(e) => {
                              if (onNavigate) {
                                e.preventDefault();
                                onNavigate(detailPath);
                              }
                            }}
                            aria-label={`Launch ${space.name}`}
                            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-2.5 text-xs font-semibold text-white hover:bg-blue-700"
                          >
                            <Play className="h-3 w-3" />
                            <span>Open</span>
                          </a>
                        </div>

                        {space.description && (
                          <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-gray-600">
                            {space.description}
                          </p>
                        )}
                      </div>

                      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-gray-500 tabular-nums">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          {space.sdk && (
                            <>
                              <span className="font-mono font-semibold uppercase text-blue-700">
                                {space.sdk}
                              </span>
                              <span aria-hidden="true">·</span>
                            </>
                          )}
                          {space.license && (
                            <>
                              <span className="font-mono">{space.license}</span>
                              <span aria-hidden="true">·</span>
                            </>
                          )}
                          {space.lastModified && (
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3.5 w-3.5 text-gray-400" />
                              {formatRelativeTime(space.lastModified)}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1">
                          <BookmarkButton
                            repositoryId={nativeRepo.id}
                            initialBookmarked={bookmarkStatusMap[nativeRepo.id] ?? false}
                            skipInitialFetch
                            externalLoading={likeStatusLoading && !(nativeRepo.id in bookmarkStatusMap)}
                            size="sm"
                            onNavigate={onNavigate}
                            onBookmarkChange={(next) =>
                              setBookmarkStatusMap((prev) => ({
                                ...prev,
                                [nativeRepo.id]: next,
                              }))
                            }
                          />
                          <LikeButton
                            repositoryId={nativeRepo.id}
                            initialLikesCount={likeEntry?.likesCount ?? nativeRepo.likes_count}
                            initialLiked={likeEntry?.liked ?? false}
                            skipInitialFetch
                            externalLoading={likeStatusLoading && !(nativeRepo.id in likeStatusMap)}
                            size="sm"
                            onNavigate={onNavigate}
                            onLikeChange={(nextLiked, nextCount) => {
                              if (nextLiked && !likeEntry?.liked && userId) {
                                void notifyRepositoryLiked({
                                  repositoryId: nativeRepo.id,
                                  actorId: userId,
                                });
                              }
                              setLikeStatusMap((prev) => ({
                                ...prev,
                                [nativeRepo.id]: {
                                  repositoryId: nativeRepo.id,
                                  liked: nextLiked,
                                  likesCount: nextCount,
                                },
                              }));
                            }}
                          />
                        </div>
                      </div>
                    </article>
                  );
                }

                return (
                  <article
                    key={space.canonicalKey}
                    className={`group relative flex min-h-[168px] flex-col justify-between overflow-hidden rounded-xl border border-black/10 p-5 text-white shadow-xs transition-transform hover:-translate-y-0.5 ${getSpaceGradientClasses(
                      space.colorFrom,
                      space.colorTo
                    )}`}
                  >
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-black/25 to-black/10"
                    />

                    <div className="relative z-10 flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/15 text-lg backdrop-blur-xs"
                        >
                          {space.emoji || '🚀'}
                        </span>
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => setSelectedSpace(space)}
                            className="block max-w-full truncate text-left text-base font-bold text-white hover:underline focus-visible:outline-2 focus-visible:outline-white"
                          >
                            {space.name}
                          </button>
                          <p className="truncate text-xs text-white/80">
                            {space.author} · {space.sourceLabel}
                          </p>
                        </div>
                      </div>

                      <a
                        href={space.url}
                        target="_blank"
                        rel="noreferrer"
                        title="Open Space on Hugging Face"
                        aria-label={`Open ${space.id} on Hugging Face`}
                        className="shrink-0 rounded-lg bg-white/15 p-1.5 text-white transition-colors hover:bg-white/25"
                      >
                        <ArrowUpRight className="h-4 w-4" />
                      </a>
                    </div>

                    <div className="relative z-10 mt-4">
                      {space.description && (
                        <p className="mb-3 line-clamp-2 text-xs leading-relaxed text-white/90">
                          {space.description}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-white/90 tabular-nums">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          {space.sdk && (
                            <>
                              <span className="font-semibold uppercase tracking-wide">{space.sdk}</span>
                              <span aria-hidden="true">·</span>
                            </>
                          )}
                          <span className="inline-flex items-center gap-1" title="Likes">
                            <Heart className="h-3.5 w-3.5" />
                            {formatCompactNumber(space.likes)}
                          </span>
                          {space.lastModified && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1">
                                <Clock className="h-3.5 w-3.5" />
                                {formatRelativeTime(space.lastModified)}
                              </span>
                            </>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openResourceModal(space, 'files');
                            }}
                            title={`Download source files for ${space.id}`}
                            className="inline-flex items-center gap-1 rounded-md bg-white/15 px-2 py-1 text-[11px] font-medium text-white transition-colors hover:bg-white/25"
                          >
                            <Download className="h-3 w-3" aria-hidden="true" />
                            <span>Files</span>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openResourceModal(space, 'api');
                            }}
                            title={`API & Code snippets for ${space.id}`}
                            className="inline-flex items-center gap-1 rounded-md bg-white/15 px-2 py-1 text-[11px] font-medium text-white transition-colors hover:bg-white/25"
                          >
                            <Code2 className="h-3 w-3" aria-hidden="true" />
                            <span>API</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>

            {(hfHasMore || nativeHasMore) && (
              <div className="mt-8 flex justify-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() =>
                    void fetchCatalog({
                      loadMore: true,
                      nextCursorVal: hfNextCursor,
                      nextNativeOffset: nativeOffset,
                    })
                  }
                  className="min-h-[42px] rounded-lg border border-gray-300 bg-white px-6 py-2 text-sm font-semibold text-gray-900 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {loadingMore ? 'Loading more Spaces...' : 'Load more Spaces'}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {selectedSpace && (
        <div className="fixed inset-0 z-40 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setSelectedSpace(null)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="space-detail-title"
            className="relative z-50 w-full max-w-lg rounded-xl border border-gray-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <span
                  aria-hidden="true"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-gray-50 text-xl"
                >
                  {selectedSpace.emoji || '🚀'}
                </span>
                <div className="min-w-0">
                  <h2 id="space-detail-title" className="truncate text-lg font-bold text-gray-900">
                    {selectedSpace.name}
                  </h2>
                  <p className="truncate font-mono text-xs text-gray-500">
                    {selectedSpace.id} · {selectedSpace.sourceLabel}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSpace(null)}
                aria-label="Close Space details"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {selectedSpace.description && (
              <p className="mt-4 text-sm leading-relaxed text-gray-700">
                {selectedSpace.description}
              </p>
            )}

            <div className="mt-4 grid grid-cols-3 gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-center tabular-nums">
              <div>
                <div className="text-xs text-gray-500">Likes</div>
                <div className="mt-0.5 text-sm font-semibold text-gray-900">
                  {formatCompactNumber(selectedSpace.likes)}
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500">SDK</div>
                <div className="mt-0.5 text-sm font-semibold text-blue-700 uppercase">
                  {selectedSpace.sdk || 'App'}
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500">Updated</div>
                <div className="mt-0.5 truncate text-sm font-semibold text-gray-900">
                  {formatRelativeTime(selectedSpace.lastModified)}
                </div>
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-gray-200 pt-4">
              <button
                type="button"
                onClick={() => {
                  const target = selectedSpace;
                  setSelectedSpace(null);
                  openResourceModal(target, 'files');
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Download Files</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = selectedSpace;
                  setSelectedSpace(null);
                  openResourceModal(target, 'api');
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
              >
                <Code2 className="h-4 w-4" aria-hidden="true" />
                <span>API &amp; Code</span>
              </button>
              <a
                href={selectedSpace.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
              >
                <span>Open on Hugging Face</span>
                <ArrowUpRight className="h-4 w-4" />
              </a>
            </div>
          </div>
        </div>
      )}

      <HubResourceModal
        target={resourceModalTarget}
        onClose={() => setResourceModalTarget(null)}
        onNavigate={onNavigate}
      />
    </div>
  );
};
