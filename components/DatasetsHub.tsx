import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BadgeCheck,
  Clock,
  Code2,
  Database,
  Download,
  Filter,
  Heart,
  Layers,
  Lock,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Table2,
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

interface DatasetsHubProps {
  initialQuery?: string;
  onQueryReset?: () => void;
  onNavigate?: (path: string) => void;
}

const DATASET_TASKS = [
  { id: '', label: 'All Task Categories' },
  { id: 'task_categories:text-generation', label: 'Text Generation' },
  { id: 'task_categories:question-answering', label: 'Question Answering' },
  { id: 'task_categories:text-classification', label: 'Text Classification' },
  { id: 'task_categories:translation', label: 'Translation' },
  { id: 'task_categories:summarization', label: 'Summarization' },
  { id: 'task_categories:image-classification', label: 'Image Classification' },
  { id: 'task_categories:automatic-speech-recognition', label: 'Speech Recognition' },
];

const DATASET_FORMATS = [
  { id: '', label: 'All Formats & Modalities' },
  { id: 'format:parquet', label: 'Parquet' },
  { id: 'format:json', label: 'JSON / JSONL' },
  { id: 'format:csv', label: 'CSV' },
  { id: 'modality:text', label: 'Text' },
  { id: 'modality:image', label: 'Image' },
  { id: 'modality:audio', label: 'Audio' },
];

const DATASET_LICENSES = [
  { id: '', label: 'All Licenses' },
  { id: 'apache-2.0', label: 'Apache 2.0' },
  { id: 'mit', label: 'MIT' },
  { id: 'cc-by-4.0', label: 'CC BY 4.0' },
  { id: 'cc-by-nc-4.0', label: 'CC BY-NC 4.0' },
  { id: 'gpl-3.0', label: 'GPL 3.0' },
  { id: 'bsd-3-clause', label: 'BSD 3-Clause' },
];

const SORT_OPTIONS: Array<{ value: CatalogSortOption; label: string }> = [
  { value: 'trendingScore', label: 'Trending' },
  { value: 'downloads', label: 'Most Downloads' },
  { value: 'likes', label: 'Most Likes' },
  { value: 'lastModified', label: 'Recently Updated' },
];

const NATIVE_PAGE_SIZE = 12;

function toNativeTaskValue(taskFilter: string): string | undefined {
  if (!taskFilter) return undefined;
  return taskFilter.replace(/^task_categories:/i, '');
}

function toNativeLibraryValue(formatFilter: string): string | undefined {
  if (!formatFilter) return undefined;
  if (formatFilter.startsWith('format:')) {
    return formatFilter.replace('format:', '');
  }
  return undefined;
}

export const DatasetsHub: React.FC<DatasetsHubProps> = ({
  initialQuery = '',
  onQueryReset,
  onNavigate,
}) => {
  const { isAuthenticated, isConfigured, loading: authLoading, user } = useAuth();
  const userId = user?.id ?? null;

  const [searchInput, setSearchInput] = useState(initialQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery);
  const [sourceFilter, setSourceFilter] = useState<CatalogSourceFilter>('all');
  const [selectedTask, setSelectedTask] = useState('');
  const [selectedFormat, setSelectedFormat] = useState('');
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
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [selectedDataset, setSelectedDataset] = useState<UnifiedCatalogItem | null>(null);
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
    (dataset: UnifiedCatalogItem, initialTab: 'files' | 'api' = 'files') => {
      setResourceModalTarget({
        type: 'datasets',
        id: dataset.id,
        name: dataset.name,
        url: dataset.url,
        task: dataset.task,
        library: dataset.library,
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
        setSelectedDataset(null);
        setMobileFiltersOpen(false);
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
        const effectiveTask =
          sourceFilter === 'huggingmind' ? toNativeTaskValue(selectedTask) : selectedTask || undefined;
        const effectiveLibrary =
          sourceFilter === 'huggingmind'
            ? toNativeLibraryValue(selectedFormat)
            : selectedFormat || undefined;

        const result = await queryUnifiedCatalog({
          repoType: 'dataset',
          search: debouncedQuery.trim() || undefined,
          sourceFilter,
          sortBy,
          task: effectiveTask,
          library: effectiveLibrary,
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
        setError(err instanceof Error ? err.message : 'Unable to load datasets catalog.');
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
      selectedTask,
      selectedFormat,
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
  }, [
    authLoading,
    isConfigured,
    userId,
    debouncedQuery,
    sourceFilter,
    sortBy,
    selectedTask,
    selectedFormat,
    selectedLicense,
  ]);

  const resetFilters = () => {
    setSearchInput('');
    setDebouncedQuery('');
    setSourceFilter('all');
    setSelectedTask('');
    setSelectedFormat('');
    setSelectedLicense('');
    setSortBy('trendingScore');
    onQueryReset?.();
  };

  const hasActiveFilters = Boolean(
    debouncedQuery ||
      sourceFilter !== 'all' ||
      selectedTask ||
      selectedFormat ||
      selectedLicense ||
      sortBy !== 'trendingScore'
  );

  const FilterControls = () => (
    <div className="space-y-6">
      <div>
        <div className="mb-2.5 flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-gray-900">
            <Layers className="h-3.5 w-3.5 text-red-600" />
            <span>Sources</span>
          </h3>
          {sourceFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setSourceFilter('all')}
              className="text-xs font-medium text-red-600 hover:underline"
            >
              All
            </button>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <button
            type="button"
            onClick={() => {
              setSourceFilter('all');
              setMobileFiltersOpen(false);
            }}
            className={`flex min-h-[36px] items-center justify-between rounded-lg px-3 py-1.5 text-left text-xs transition-colors ${
              sourceFilter === 'all'
                ? 'bg-gray-900 font-semibold text-white'
                : 'text-gray-700 hover:bg-gray-100'
            }`}
          >
            <span>All Integrated Sources</span>
          </button>
          {availableSources.map((src) => {
            const active = sourceFilter === src.id;
            return (
              <button
                key={src.id}
                type="button"
                onClick={() => {
                  setSourceFilter(src.id);
                  setMobileFiltersOpen(false);
                }}
                className={`flex min-h-[36px] items-center justify-between rounded-lg px-3 py-1.5 text-left text-xs transition-colors ${
                  active
                    ? 'bg-red-50 font-semibold text-red-700'
                    : 'text-gray-700 hover:bg-gray-100'
                }`}
              >
                <span className="truncate">{src.label}</span>
                {!src.active && <span className="text-[10px] text-amber-700">Offline</span>}
              </button>
            );
          })}
        </div>
      </div>

      <div className="border-t border-gray-200 pt-5">
        <div className="mb-2.5 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-gray-900">Task Categories</h3>
          {selectedTask && (
            <button
              type="button"
              onClick={() => setSelectedTask('')}
              className="text-xs font-medium text-red-600 hover:underline"
            >
              Clear
            </button>
          )}
        </div>
        <div className="flex flex-col gap-1">
          {DATASET_TASKS.map((task) => {
            const active = selectedTask === task.id;
            return (
              <button
                key={task.id || 'all'}
                type="button"
                onClick={() => {
                  setSelectedTask(task.id);
                  setMobileFiltersOpen(false);
                }}
                className={`flex min-h-[36px] items-center justify-between rounded-lg px-3 py-1.5 text-left text-sm transition-colors ${
                  active ? 'bg-red-50 font-semibold text-red-700' : 'text-gray-700 hover:bg-gray-100'
                }`}
              >
                <span className="truncate">{task.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="border-t border-gray-200 pt-5">
        <div className="mb-2.5 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-gray-900">Formats &amp; Modalities</h3>
          {selectedFormat && (
            <button
              type="button"
              onClick={() => setSelectedFormat('')}
              className="text-xs font-medium text-red-600 hover:underline"
            >
              Clear
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {DATASET_FORMATS.map((fmt) => {
            const active = selectedFormat === fmt.id;
            return (
              <button
                key={fmt.id || 'all-fmts'}
                type="button"
                onClick={() => {
                  setSelectedFormat(fmt.id);
                  setMobileFiltersOpen(false);
                }}
                className={`min-h-[34px] rounded-lg border px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                  active
                    ? 'border-red-600 bg-red-600 text-white'
                    : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50'
                }`}
              >
                {fmt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="border-t border-gray-200 pt-5">
        <label htmlFor="datasets-license-filter" className="mb-2 block text-sm font-semibold text-gray-900">
          License
        </label>
        <select
          id="datasets-license-filter"
          value={selectedLicense}
          onChange={(e) => {
            setSelectedLicense(e.target.value);
            setMobileFiltersOpen(false);
          }}
          className="h-9 w-full rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-medium text-gray-700 focus:border-red-500 focus:outline-none"
        >
          {DATASET_LICENSES.map((lic) => (
            <option key={lic.id || 'all'} value={lic.id}>
              {lic.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );

  return (
    <div className="flex-1 bg-white">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:py-8">
        <div className="mb-6 flex flex-col gap-4 border-b border-gray-200 pb-6 md:flex-row md:items-end md:justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <Database className="h-6 w-6 text-red-600" aria-hidden="true" />
              <h1 className="text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
                Datasets Hub
              </h1>
            </div>
            <p className="mt-1 text-sm text-gray-600">
              Native HuggingMind datasets with interactive table previews unified alongside Hugging Face corpora.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {onNavigate && (
              <button
                type="button"
                onClick={() =>
                  onNavigate(isAuthenticated ? '/new?type=dataset' : '/login?redirect=%2Fnew%3Ftype%3Ddataset')
                }
                className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-gray-900 px-3.5 text-xs font-semibold text-white hover:bg-gray-800 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Dataset</span>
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
                placeholder="Filter datasets..."
                aria-label="Filter datasets by name"
                className="h-10 w-full rounded-lg border border-gray-200 bg-gray-50 pr-3 pl-9 text-sm text-gray-900 placeholder:text-gray-400 focus:border-red-500 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-2">
              <label htmlFor="datasets-sort" className="sr-only">
                Sort datasets
              </label>
              <select
                id="datasets-sort"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as CatalogSortOption)}
                className="h-10 rounded-lg border border-gray-200 bg-white px-3 text-sm font-medium text-gray-700 focus:border-red-500 focus:outline-none"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    Sort: {opt.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => setMobileFiltersOpen(true)}
                className="flex h-10 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 text-sm font-medium text-gray-700 hover:bg-gray-50 lg:hidden"
              >
                <SlidersHorizontal className="h-4 w-4" />
                <span>Filters</span>
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-8 lg:flex-row">
          <aside className="hidden w-64 shrink-0 lg:block">
            <FilterControls />
          </aside>

          <main className="min-w-0 flex-1">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-sm text-gray-500">
              <div className="flex flex-wrap items-center gap-2 tabular-nums">
                {loading ? (
                  <span>Loading unified datasets catalog...</span>
                ) : (
                  <span>
                    Showing <strong className="font-semibold text-gray-900">{items.length}</strong>{' '}
                    {items.length === 1 ? 'dataset' : 'datasets'}
                    {sourceFilter === 'all' && items.length > 0
                      ? ` · ${nativeCount} HuggingMind (Native) · ${externalCount} external`
                      : sourceFilter === 'huggingmind' && items.length > 0
                        ? ' · HuggingMind (Native)'
                        : ''}
                    {debouncedQuery ? ` for "${debouncedQuery}"` : ''}
                  </span>
                )}
                {hfMode === 'fallback' && !loading && sourceFilter !== 'huggingmind' && (
                  <span className="text-amber-700">· Hugging Face upstream unavailable</span>
                )}
              </div>

              {hasActiveFilters && (
                <div className="flex flex-wrap items-center gap-2">
                  {sourceFilter !== 'all' && (
                    <button
                      type="button"
                      onClick={() => setSourceFilter('all')}
                      className="inline-flex items-center gap-1 rounded-md border border-gray-300 bg-gray-100 px-2 py-1 text-xs font-medium text-gray-800 hover:bg-gray-200"
                    >
                      <span>Source: {sourceFilter}</span>
                      <X className="h-3 w-3" />
                    </button>
                  )}
                  {selectedTask && (
                    <button
                      type="button"
                      onClick={() => setSelectedTask('')}
                      className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-100"
                    >
                      <span>{selectedTask.replace('task_categories:', '')}</span>
                      <X className="h-3 w-3" />
                    </button>
                  )}
                  {selectedFormat && (
                    <button
                      type="button"
                      onClick={() => setSelectedFormat('')}
                      className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-100"
                    >
                      <span>{selectedFormat.replace(/^(format|modality):/, '')}</span>
                      <X className="h-3 w-3" />
                    </button>
                  )}
                  {selectedLicense && (
                    <button
                      type="button"
                      onClick={() => setSelectedLicense('')}
                      className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-100"
                    >
                      <span>License: {selectedLicense}</span>
                      <X className="h-3 w-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1 text-xs font-medium text-gray-600 hover:text-gray-900"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Reset filters</span>
                  </button>
                </div>
              )}
            </div>

            {warnings.length > 0 && !loading && (
              <div className="mb-4 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{warnings[0]}</span>
              </div>
            )}

            {error && !loading && (
              <div className="mb-4 flex flex-col items-start justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 sm:flex-row sm:items-center">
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
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {Array.from({ length: 8 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="h-32 animate-pulse rounded-xl border border-gray-200 bg-gray-50 p-4"
                  >
                    <div className="h-4 w-2/3 rounded bg-gray-200" />
                    <div className="mt-3 h-3 w-full rounded bg-gray-200" />
                    <div className="mt-6 h-3 w-1/2 rounded bg-gray-200" />
                  </div>
                ))}
              </div>
            ) : items.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-gray-200 bg-gray-50 px-6 py-16 text-center">
                <Filter className="mb-3 h-8 w-8 text-gray-400" />
                <h2 className="text-base font-semibold text-gray-900">
                  No datasets matched your filters
                </h2>
                <p className="mt-1 max-w-md text-sm text-gray-600">
                  Try clearing active task, format, or source filters, or enter a different search term.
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
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {items.map((dataset) => {
                    const isNative = dataset.source === 'huggingmind' && Boolean(dataset.nativeRepository);
                    const nativeRepo = dataset.nativeRepository;
                    const nativeOwner = dataset.nativeOwner;
                    const detailPath =
                      dataset.detailPath ||
                      (nativeRepo
                        ? getRepositoryDetailPath(
                            'dataset',
                            nativeOwner?.username || 'member',
                            nativeRepo.slug
                          )
                        : null);
                    const likeEntry = nativeRepo ? likeStatusMap[nativeRepo.id] : undefined;
                    const formatTags = dataset.tags
                      .filter((t) => t.startsWith('format:'))
                      .slice(0, 2)
                      .map((t) => t.replace('format:', ''));

                    return (
                      <article
                        key={dataset.canonicalKey}
                        className={`group flex flex-col justify-between rounded-xl border p-4 transition-colors ${
                          isNative
                            ? 'border-red-200 bg-white hover:border-red-400 hover:bg-red-50/20'
                            : 'border-gray-200 bg-white hover:border-red-300 hover:bg-gray-50/50'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-gray-500">
                                <span className={isNative ? 'font-semibold text-red-700' : 'text-gray-600'}>
                                  Source: {dataset.sourceLabel}
                                </span>
                                {isNative && nativeRepo?.visibility === 'private' && (
                                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                    <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                                    <span>Private</span>
                                  </span>
                                )}
                                {dataset.license && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono text-gray-600">{dataset.license}</span>
                                  </>
                                )}
                              </div>

                              {isNative && detailPath ? (
                                <a
                                  href={detailPath}
                                  onClick={(e) => {
                                    if (onNavigate) {
                                      e.preventDefault();
                                      onNavigate(detailPath);
                                    }
                                  }}
                                  className="block min-w-0 font-mono text-sm font-semibold text-gray-900 group-hover:text-red-600"
                                >
                                  <span className="block truncate">{dataset.id}</span>
                                </a>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setSelectedDataset(dataset)}
                                  className="min-w-0 text-left font-mono text-sm font-semibold text-gray-900 group-hover:text-red-600 focus-visible:outline-2 focus-visible:outline-red-600"
                                >
                                  <span className="block truncate">{dataset.id}</span>
                                </button>
                              )}
                            </div>

                            {isNative && detailPath ? (
                              <a
                                href={detailPath}
                                onClick={(e) => {
                                  if (onNavigate) {
                                    e.preventDefault();
                                    onNavigate(detailPath);
                                  }
                                }}
                                title={`Explore ${dataset.id} on HuggingMind`}
                                className="shrink-0 rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                              >
                                <ArrowUpRight className="h-4 w-4" />
                              </a>
                            ) : (
                              <a
                                href={dataset.url}
                                target="_blank"
                                rel="noreferrer"
                                title="View dataset on Hugging Face"
                                aria-label={`View ${dataset.id} on Hugging Face`}
                                className="shrink-0 rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                              >
                                <ArrowUpRight className="h-4 w-4" />
                              </a>
                            )}
                          </div>

                          <p className="mt-1 flex items-center gap-1 truncate text-xs text-gray-500">
                            <span>
                              By <span className="font-medium text-gray-700">{dataset.author}</span>
                            </span>
                            {nativeOwner?.is_verified && (
                              <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                            )}
                            {(dataset.library || formatTags.length > 0) && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{dataset.library || formatTags.join(', ')}</span>
                              </>
                            )}
                          </p>

                          {dataset.description && (
                            <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-gray-600">
                              {dataset.description}
                            </p>
                          )}
                        </div>

                        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500 tabular-nums">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                            {dataset.task && (
                              <>
                                <span className="font-medium text-red-700">{dataset.task}</span>
                                <span aria-hidden="true">·</span>
                              </>
                            )}
                            {isNative && detailPath ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onNavigate?.(detailPath)}
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-red-700 hover:bg-red-50"
                                >
                                  <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Preview</span>
                                </button>
                                <span aria-hidden="true">·</span>
                                <span className="inline-flex items-center gap-1">
                                  <Download className="h-3.5 w-3.5 text-gray-400" />
                                  {formatCompactNumber(dataset.downloads)}
                                </span>
                                {dataset.lastModified && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="inline-flex items-center gap-1">
                                      <Clock className="h-3.5 w-3.5 text-gray-400" />
                                      {formatRelativeTime(dataset.lastModified)}
                                    </span>
                                  </>
                                )}
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openResourceModal(dataset, 'files');
                                  }}
                                  title={`Download files for ${dataset.id}`}
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-red-600 transition-colors hover:bg-red-50 hover:text-red-700"
                                >
                                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>{formatCompactNumber(dataset.downloads)}</span>
                                </button>
                                <span aria-hidden="true">·</span>
                                <span className="inline-flex items-center gap-1" title="Likes">
                                  <Heart className="h-3.5 w-3.5 text-gray-400" />
                                  {formatCompactNumber(dataset.likes)}
                                </span>
                                {dataset.lastModified && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="inline-flex items-center gap-1">
                                      <Clock className="h-3.5 w-3.5 text-gray-400" />
                                      {formatRelativeTime(dataset.lastModified)}
                                    </span>
                                  </>
                                )}
                                <span aria-hidden="true">·</span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openResourceModal(dataset, 'api');
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-gray-700 transition-colors hover:bg-gray-100 hover:text-gray-950"
                                >
                                  <Code2 className="h-3.5 w-3.5 text-gray-500" aria-hidden="true" />
                                  <span>API</span>
                                </button>
                              </>
                            )}
                          </div>

                          {isNative && nativeRepo && (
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
                          )}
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
                      {loadingMore ? 'Loading more datasets...' : 'Load more datasets'}
                    </button>
                  </div>
                )}
              </>
            )}
          </main>
        </div>
      </div>

      {mobileFiltersOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setMobileFiltersOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-50 flex h-full w-80 max-w-[85vw] flex-col overflow-y-auto bg-white p-5 shadow-xl">
            <div className="mb-4 flex items-center justify-between border-b border-gray-200 pb-3">
              <h2 className="text-base font-semibold text-gray-900">Filter Datasets</h2>
              <button
                type="button"
                onClick={() => setMobileFiltersOpen(false)}
                aria-label="Close filters"
                className="flex h-10 w-10 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <FilterControls />
          </div>
        </div>
      )}

      {selectedDataset && (
        <div className="fixed inset-0 z-40 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setSelectedDataset(null)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="dataset-detail-title"
            className="relative z-50 w-full max-w-lg rounded-xl border border-gray-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-gray-500">
                  {selectedDataset.sourceLabel} · Dataset Summary
                </p>
                <h2
                  id="dataset-detail-title"
                  className="mt-1 truncate font-mono text-lg font-bold text-gray-900"
                >
                  {selectedDataset.id}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDataset(null)}
                aria-label="Close dataset details"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {selectedDataset.description && (
              <p className="mt-3 text-sm leading-relaxed text-gray-700">
                {selectedDataset.description}
              </p>
            )}

            <div className="mt-4 grid grid-cols-3 gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-center tabular-nums">
              <div>
                <div className="text-xs text-gray-500">Downloads</div>
                <div className="mt-0.5 text-sm font-semibold text-gray-900">
                  {formatCompactNumber(selectedDataset.downloads)}
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500">Likes</div>
                <div className="mt-0.5 text-sm font-semibold text-gray-900">
                  {formatCompactNumber(selectedDataset.likes)}
                </div>
              </div>
              <div>
                <div className="text-xs text-gray-500">Task</div>
                <div className="mt-0.5 truncate text-sm font-semibold text-red-700">
                  {selectedDataset.task || 'General'}
                </div>
              </div>
            </div>

            {selectedDataset.tags.length > 0 && (
              <div className="mt-4">
                <div className="mb-1.5 text-xs font-semibold text-gray-600">Tags</div>
                <p className="text-xs leading-relaxed text-gray-600">
                  {selectedDataset.tags.join(' · ')}
                </p>
              </div>
            )}

            <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-gray-200 pt-4">
              <button
                type="button"
                onClick={() => {
                  const target = selectedDataset;
                  setSelectedDataset(null);
                  openResourceModal(target, 'files');
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-sm font-medium text-red-700 hover:bg-red-100"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Download Files</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = selectedDataset;
                  setSelectedDataset(null);
                  openResourceModal(target, 'api');
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
              >
                <Code2 className="h-4 w-4" aria-hidden="true" />
                <span>API &amp; Code</span>
              </button>
              <a
                href={selectedDataset.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
              >
                <span>View on Hugging Face</span>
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
