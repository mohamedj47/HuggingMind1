import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BadgeCheck,
  BookMarked,
  Box,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  Heart,
  LayoutGrid,
  Search,
  User,
} from 'lucide-react';
import {
  getCatalogItemLink,
  runGlobalSearch,
  type GlobalSearchCategory,
  type GlobalSearchResult,
  type GlobalSearchSort,
} from '../services/searchService';
import type { CatalogSourceFilter, UnifiedCatalogItem } from '../services/catalogService';
import { useAuth } from '../context/AuthContext';
import { formatCompactNumber } from '../types/hub';
import { HubResourceModal, type HubResourceTarget } from './HubResourceModal';

interface SearchPageProps {
  initialQuery?: string;
  onNavigate: (path: string, nextQuery?: string) => void;
  onOpenChatWithModel: (modelId: string) => void;
}

const CATEGORIES: Array<{ id: GlobalSearchCategory; label: string }> = [
  { id: 'all', label: 'All Results' },
  { id: 'models', label: 'Models' },
  { id: 'datasets', label: 'Datasets' },
  { id: 'spaces', label: 'Spaces' },
  { id: 'users', label: 'Users' },
  { id: 'collections', label: 'Collections' },
];

const SOURCE_OPTIONS: Array<{ id: CatalogSourceFilter; label: string }> = [
  { id: 'all', label: 'All sources' },
  { id: 'huggingmind', label: 'HuggingMind (Native)' },
  { id: 'huggingface', label: 'Hugging Face' },
  { id: 'groq', label: 'Groq Gateway' },
  { id: 'openrouter', label: 'OpenRouter Gateway' },
];

export const SearchPage: React.FC<SearchPageProps> = ({
  initialQuery = '',
  onNavigate,
  onOpenChatWithModel,
}) => {
  const { isConfigured, loading: authLoading } = useAuth();
  const [queryInput, setQueryInput] = useState(initialQuery);
  const [activeQuery, setActiveQuery] = useState(initialQuery);
  const [category, setCategory] = useState<GlobalSearchCategory>('all');
  const [source, setSource] = useState<CatalogSourceFilter>('all');
  const [sort, setSort] = useState<GlobalSearchSort>('relevance');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GlobalSearchResult | null>(null);
  const [modalTarget, setModalTarget] = useState<HubResourceTarget | null>(null);

  useEffect(() => {
    setQueryInput(initialQuery);
    setActiveQuery(initialQuery);
    setPage(1);
  }, [initialQuery]);

  const executeSearch = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await runGlobalSearch({
          query: activeQuery,
          category,
          source,
          sort,
          page,
          pageSize: 12,
          signal,
        });
        if (!signal?.aborted) {
          setResult(res);
        }
      } catch (err) {
        if (!signal?.aborted) {
          setError(err instanceof Error ? err.message : 'Unable to execute global search.');
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [isConfigured, activeQuery, category, source, sort, page]
  );

  useEffect(() => {
    if (authLoading) return;
    const controller = new AbortController();
    void executeSearch(controller.signal);
    return () => controller.abort();
  }, [authLoading, executeSearch]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = queryInput.trim();
    setActiveQuery(cleaned);
    setPage(1);
    onNavigate(cleaned ? `/search?q=${encodeURIComponent(cleaned)}` : '/search', cleaned);
  };

  const openCatalogItem = (item: UnifiedCatalogItem) => {
    const link = getCatalogItemLink(item);
    if (link.internalPath) {
      onNavigate(link.internalPath);
      return;
    }
    if (link.hfTarget) {
      setModalTarget({
        type: link.hfTarget.type,
        id: link.hfTarget.id,
        url: link.hfTarget.url,
        initialTab: 'files',
      });
    }
  };

  const renderCatalogCard = (item: UnifiedCatalogItem) => {
    const TypeIcon =
      item.repoType === 'dataset' ? Database : item.repoType === 'space' ? LayoutGrid : Box;

    return (
      <article
        key={item.canonicalKey}
        className="flex flex-col justify-between rounded-xl border border-gray-200 bg-white p-4 transition-colors hover:border-gray-300"
      >
        <div>
          <div className="flex items-start justify-between gap-2">
            <button
              type="button"
              onClick={() => openCatalogItem(item)}
              className="flex min-w-0 items-center gap-2 text-left group"
            >
              <TypeIcon className="h-4 w-4 shrink-0 text-gray-500" />
              <span className="truncate font-mono text-sm font-semibold text-gray-900 group-hover:underline">
                {item.id}
              </span>
            </button>
            <span className="shrink-0 text-[11px] font-medium text-gray-500 whitespace-nowrap">
              {item.sourceLabel}
            </span>
          </div>

          <p className="mt-1.5 text-xs text-gray-500">
            <span className="capitalize">{item.repoType}</span>
            {item.task && (
              <>
                <span aria-hidden="true"> · </span>
                <span>{item.task}</span>
              </>
            )}
            {item.sdk && (
              <>
                <span aria-hidden="true"> · </span>
                <span>{item.sdk}</span>
              </>
            )}
          </p>

          {item.description && (
            <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-gray-600">
              {item.description}
            </p>
          )}
        </div>

        <div className="mt-4 flex items-center justify-between border-t border-gray-100 pt-2.5 text-xs text-gray-500 tabular-nums">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <Download className="h-3.5 w-3.5 text-gray-400" />
              {formatCompactNumber(item.downloads)}
            </span>
            <span className="inline-flex items-center gap-1">
              <Heart className="h-3.5 w-3.5 text-gray-400" />
              {formatCompactNumber(item.likes)}
            </span>
          </div>

          <button
            type="button"
            onClick={() => openCatalogItem(item)}
            className="inline-flex items-center gap-1 font-semibold text-gray-900 hover:underline"
          >
            <span>Open</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </article>
    );
  };

  const showModels =
    result && (category === 'all' || category === 'models') && result.models.length > 0;
  const showDatasets =
    result && (category === 'all' || category === 'datasets') && result.datasets.length > 0;
  const showSpaces =
    result && (category === 'all' || category === 'spaces') && result.spaces.length > 0;
  const showUsers =
    result && (category === 'all' || category === 'users') && result.users.length > 0;
  const showCollections =
    result &&
    (category === 'all' || category === 'collections') &&
    result.collections.length > 0;

  const hasAnyResults = Boolean(
    showModels || showDatasets || showSpaces || showUsers || showCollections
  );

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
      <div className="mb-6 border-b border-gray-200 pb-6">
        <h1 className="text-2xl font-bold tracking-tight text-gray-900">Global Search</h1>
        <p className="mt-1 text-sm text-gray-600">
          Search across public HuggingMind repositories, member profiles, public collections, and
          connected inference or hub catalogs.
        </p>

        <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-gray-400"
            />
            <input
              type="search"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="Search models, datasets, spaces, @users, or collections..."
              aria-label="Global search query"
              className="h-11 w-full rounded-xl border border-gray-300 bg-white pr-4 pl-10 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            className="min-h-[44px] rounded-xl bg-gray-900 px-5 py-2 text-sm font-semibold text-white hover:bg-gray-800 whitespace-nowrap"
          >
            Search
          </button>
        </form>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Search categories">
            {CATEGORIES.map((cat) => {
              const count =
                result && cat.id !== 'all' ? result.counts[cat.id] : result?.counts.total;
              const isActive = category === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => {
                    setCategory(cat.id);
                    setPage(1);
                  }}
                  className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors tabular-nums ${
                    isActive
                      ? 'border-gray-900 bg-gray-900 text-white'
                      : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  <span>{cat.label}</span>
                  {result && typeof count === 'number' && (
                    <span className={isActive ? 'text-gray-300' : 'text-gray-500'}>
                      ({count})
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="search-source-select" className="sr-only">
              Filter by source
            </label>
            <select
              id="search-source-select"
              value={source}
              onChange={(e) => {
                setSource(e.target.value as CatalogSourceFilter);
                setPage(1);
              }}
              className="h-9 rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-medium text-gray-700 focus:border-gray-900 focus:outline-none"
            >
              {SOURCE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>

            <label htmlFor="search-sort-select" className="sr-only">
              Sort results
            </label>
            <select
              id="search-sort-select"
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as GlobalSearchSort);
                setPage(1);
              }}
              className="h-9 rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-medium text-gray-700 focus:border-gray-900 focus:outline-none"
            >
              <option value="relevance">Relevance &amp; Native first</option>
              <option value="popular">Most Popular</option>
              <option value="recent">Recently Updated</option>
            </select>
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-6 flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {result && result.warnings.length > 0 && (
        <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
          {result.warnings[0]}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="h-36 animate-pulse rounded-xl border border-gray-200 bg-gray-50" />
          ))}
        </div>
      ) : !hasAnyResults ? (
        <div className="rounded-2xl border border-gray-200 bg-gray-50 p-12 text-center">
          <Search className="mx-auto mb-3 h-8 w-8 text-gray-300" />
          <h2 className="text-base font-semibold text-gray-900">No matching results found</h2>
          <p className="mt-1 text-sm text-gray-600">
            {activeQuery
              ? `Nothing matched "${activeQuery}" across the selected category and source filters.`
              : 'Try entering a keyword or switching source filters.'}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                setCategory('all');
                setSource('all');
                setQueryInput('');
                setActiveQuery('');
                onNavigate('/search');
              }}
              className="min-h-[38px] rounded-lg border border-gray-300 bg-white px-4 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50"
            >
              Reset filters
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/models')}
              className="min-h-[38px] rounded-lg bg-gray-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-gray-800"
            >
              Browse Models Hub
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-8">
          {showModels && result && (
            <section aria-label="Model results">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-base font-bold text-gray-900">
                  <Box className="h-4 w-4 text-indigo-600" />
                  <span>Models</span>
                  <span className="text-xs font-normal text-gray-500 tabular-nums">
                    ({result.models.length})
                  </span>
                </h2>
                {category === 'all' && (
                  <button
                    type="button"
                    onClick={() => setCategory('models')}
                    className="text-xs font-semibold text-indigo-700 hover:underline"
                  >
                    Filter models only
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {result.models.map(renderCatalogCard)}
              </div>
            </section>
          )}

          {showDatasets && result && (
            <section aria-label="Dataset results">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-base font-bold text-gray-900">
                  <Database className="h-4 w-4 text-red-600" />
                  <span>Datasets</span>
                  <span className="text-xs font-normal text-gray-500 tabular-nums">
                    ({result.datasets.length})
                  </span>
                </h2>
                {category === 'all' && (
                  <button
                    type="button"
                    onClick={() => setCategory('datasets')}
                    className="text-xs font-semibold text-indigo-700 hover:underline"
                  >
                    Filter datasets only
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {result.datasets.map(renderCatalogCard)}
              </div>
            </section>
          )}

          {showSpaces && result && (
            <section aria-label="Space results">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-base font-bold text-gray-900">
                  <LayoutGrid className="h-4 w-4 text-blue-600" />
                  <span>Spaces</span>
                  <span className="text-xs font-normal text-gray-500 tabular-nums">
                    ({result.spaces.length})
                  </span>
                </h2>
                {category === 'all' && (
                  <button
                    type="button"
                    onClick={() => setCategory('spaces')}
                    className="text-xs font-semibold text-indigo-700 hover:underline"
                  >
                    Filter spaces only
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {result.spaces.map(renderCatalogCard)}
              </div>
            </section>
          )}

          {showUsers && result && (
            <section aria-label="User results">
              <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-gray-900">
                <User className="h-4 w-4 text-gray-700" />
                <span>Users</span>
                <span className="text-xs font-normal text-gray-500 tabular-nums">
                  ({result.users.length})
                </span>
              </h2>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {result.users.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => onNavigate(u.detailPath)}
                    className="flex items-start gap-3 rounded-xl border border-gray-200 bg-white p-4 text-left transition-colors hover:border-gray-300"
                  >
                    {u.avatarUrl ? (
                      <img
                        src={u.avatarUrl}
                        alt={u.username}
                        referrerPolicy="no-referrer"
                        className="h-10 w-10 shrink-0 rounded-lg border border-gray-200 object-cover"
                      />
                    ) : (
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-gray-900 text-xs font-bold text-amber-400">
                        {(u.fullName || u.username).slice(0, 2).toUpperCase()}
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span className="truncate text-sm font-semibold text-gray-900">
                          {u.fullName || u.username}
                        </span>
                        {u.isVerified && <BadgeCheck className="h-4 w-4 shrink-0 text-indigo-600" />}
                      </div>
                      <p className="truncate font-mono text-xs text-gray-500">@{u.username}</p>
                      {u.bio && (
                        <p className="mt-1.5 line-clamp-2 text-xs text-gray-600">{u.bio}</p>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {showCollections && result && (
            <section aria-label="Collection results">
              <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-gray-900">
                <BookMarked className="h-4 w-4 text-emerald-700" />
                <span>Public Collections</span>
                <span className="text-xs font-normal text-gray-500 tabular-nums">
                  ({result.collections.length})
                </span>
              </h2>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {result.collections.map((col) => (
                  <button
                    key={col.id}
                    type="button"
                    onClick={() => onNavigate(col.detailPath)}
                    className="flex flex-col justify-between rounded-xl border border-gray-200 bg-white p-4 text-left transition-colors hover:border-gray-300"
                  >
                    <div>
                      <h3 className="truncate text-sm font-semibold text-gray-900">{col.title}</h3>
                      <p className="mt-1 font-mono text-xs text-gray-500">
                        @{col.ownerUsername}/{col.slug}
                      </p>
                      {col.description && (
                        <p className="mt-2 line-clamp-2 text-xs text-gray-600">
                          {col.description}
                        </p>
                      )}
                    </div>
                    <p className="mt-3 border-t border-gray-100 pt-2 text-xs text-gray-500 tabular-nums">
                      {col.itemsCount} {col.itemsCount === 1 ? 'item' : 'items'}
                    </p>
                  </button>
                ))}
              </div>
            </section>
          )}

          {category !== 'all' && (page > 1 || result?.hasMore) && (
            <div className="flex items-center justify-center gap-3 pt-4">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50"
              >
                <ChevronLeft className="h-4 w-4" />
                <span>Previous</span>
              </button>
              <span className="text-xs font-medium text-gray-600 tabular-nums">Page {page}</span>
              <button
                type="button"
                disabled={!result?.hasMore}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50"
              >
                <span>Next</span>
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      )}

      <HubResourceModal
        target={modalTarget}
        onClose={() => setModalTarget(null)}
        onOpenChatWithModel={onOpenChatWithModel}
      />
    </main>
  );
};
