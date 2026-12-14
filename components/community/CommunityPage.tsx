import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BadgeCheck,
  BookMarked,
  Box,
  Clock,
  Compass,
  Database,
  Download,
  LayoutGrid,
  Loader2,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  getRepositoryBookmarkStatus,
  getRepositoryLikeStatus,
  type RepositoryLikeStatus,
} from '../../services/interactionService';
import { notifyRepositoryLiked } from '../../services/notificationService';
import {
  getPublicRepositories,
  type PublicRepositoryItem,
} from '../../services/repositoryService';
import type { RepositoryType } from '../../types/database';
import { formatCompactNumber, formatRelativeTime } from '../../types/hub';
import { getRepositoryDetailPath } from '../../utils/repoRoutes';
import { SupabaseSetupNotice } from '../auth/SupabaseSetupNotice';
import { BookmarkButton } from '../social/BookmarkButton';
import { LikeButton } from '../social/LikeButton';

interface CommunityPageProps {
  onNavigate: (path: string) => void;
}

type TypeFilter = 'all' | RepositoryType;
type SortMode = 'likes' | 'recent' | 'trending' | 'downloads';

const PAGE_SIZE = 12;

const TYPE_OPTIONS: Array<{
  id: TypeFilter;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'all', label: 'All Repositories', icon: Compass },
  { id: 'model', label: 'Models', icon: Box },
  { id: 'dataset', label: 'Datasets', icon: Database },
  { id: 'space', label: 'Spaces', icon: LayoutGrid },
];

const REPO_TYPE_META: Record<
  RepositoryType,
  { label: string; accentText: string; icon: React.ComponentType<{ className?: string }> }
> = {
  model: { label: 'Model', accentText: 'text-indigo-700', icon: Box },
  dataset: { label: 'Dataset', accentText: 'text-red-700', icon: Database },
  space: { label: 'Space', accentText: 'text-blue-700', icon: LayoutGrid },
};

export const CommunityPage: React.FC<CommunityPageProps> = ({ onNavigate }) => {
  const { isConfigured, configIssues, loading: authLoading, user, isAuthenticated } = useAuth();
  const userId = user?.id ?? null;

  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [sortBy, setSortBy] = useState<SortMode>('likes');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');

  const [items, setItems] = useState<PublicRepositoryItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [likeStatusMap, setLikeStatusMap] = useState<Record<string, RepositoryLikeStatus>>({});
  const [bookmarkStatusMap, setBookmarkStatusMap] = useState<Record<string, boolean>>({});
  const [socialStatusLoading, setSocialStatusLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const listEpochRef = useRef(0);
  const statusEpochRef = useRef(0);
  const itemsRef = useRef<PublicRepositoryItem[]>([]);
  itemsRef.current = items;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const hydrateSocialStatuses = useCallback(async (repoIds: string[]) => {
    if (repoIds.length === 0) return;
    const epoch = ++statusEpochRef.current;
    setSocialStatusLoading(true);
    try {
      const [likesBatch, bookmarksBatch] = await Promise.all([
        getRepositoryLikeStatus(repoIds),
        getRepositoryBookmarkStatus(repoIds),
      ]);
      if (!mountedRef.current || statusEpochRef.current !== epoch) return;
      setLikeStatusMap((prev) => ({ ...prev, ...likesBatch }));
      setBookmarkStatusMap((prev) => ({ ...prev, ...bookmarksBatch }));
    } catch {
      // Keep repository count fallbacks
    } finally {
      if (mountedRef.current && statusEpochRef.current === epoch) {
        setSocialStatusLoading(false);
      }
    }
  }, []);

  const loadRepositories = useCallback(
    async (offset = 0) => {
      if (!isConfigured) {
        setLoading(false);
        return;
      }

      const isLoadMore = offset > 0;
      const epoch = ++listEpochRef.current;
      if (isLoadMore) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setError(null);
      }

      try {
        const result = await getPublicRepositories({
          repoType: typeFilter === 'all' ? undefined : typeFilter,
          search: appliedSearch,
          sortBy,
          limit: PAGE_SIZE,
          offset,
        });

        if (!mountedRef.current || listEpochRef.current !== epoch) return;

        setItems((prev) => {
          if (!isLoadMore) return result.items;
          const seen = new Set(prev.map((entry) => entry.repository.id));
          return [...prev, ...result.items.filter((entry) => !seen.has(entry.repository.id))];
        });
        setTotalCount(result.totalCount);
        setHasMore(result.hasMore);

        const loadedIds = result.items.map((entry) => entry.repository.id);
        if (loadedIds.length > 0) {
          void hydrateSocialStatuses(loadedIds);
        }
      } catch (err) {
        if (!mountedRef.current || listEpochRef.current !== epoch) return;
        setError(err instanceof Error ? err.message : 'Unable to load community repositories.');
      } finally {
        if (mountedRef.current && listEpochRef.current === epoch) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [isConfigured, typeFilter, appliedSearch, sortBy, hydrateSocialStatuses]
  );

  useEffect(() => {
    void loadRepositories(0);
  }, [loadRepositories]);

  useEffect(() => {
    if (!isConfigured || authLoading) return;
    const ids = itemsRef.current.map((entry) => entry.repository.id);
    if (ids.length === 0) return;
    void hydrateSocialStatuses(ids);
  }, [isConfigured, authLoading, userId, hydrateSocialStatuses]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedSearch(searchInput.trim());
  };

  if (!isConfigured) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6">
        <h1 className="mb-4 text-2xl font-bold text-gray-900">HuggingMind Community</h1>
        <SupabaseSetupNotice issues={configIssues} />
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6">
      {/* Page Header */}
      <div className="mb-6 flex flex-col justify-between gap-4 border-b border-gray-200 pb-6 sm:flex-row sm:items-end">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-indigo-700 uppercase">
            <Compass className="h-4 w-4" aria-hidden="true" />
            <span>Community Hub</span>
          </div>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
            Community Repositories
          </h1>
          <p className="mt-1 text-sm text-gray-600">
            Explore public models, datasets, and spaces shared by members across HuggingMind.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('/collections')}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 whitespace-nowrap"
          >
            <BookMarked className="h-4 w-4 text-gray-500" />
            <span>Collections &amp; Bookmarks</span>
          </button>
          {isAuthenticated && (
            <button
              type="button"
              onClick={() => onNavigate('/new')}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800 whitespace-nowrap"
            >
              <Plus className="h-4 w-4" />
              <span>New repository</span>
            </button>
          )}
        </div>
      </div>

      {/* Filters & Search Bar */}
      <div className="mb-6 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter by repository type">
          {TYPE_OPTIONS.map((option) => {
            const Icon = option.icon;
            const selected = typeFilter === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setTypeFilter(option.id)}
                className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors ${
                  selected
                    ? 'bg-gray-900 text-white'
                    : 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 hover:text-gray-950'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{option.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <form onSubmit={handleSearchSubmit} className="relative flex-1 sm:w-64">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-gray-400"
            />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                if (!e.target.value.trim() && appliedSearch) {
                  setAppliedSearch('');
                }
              }}
              placeholder="Filter community repositories..."
              aria-label="Search community repositories"
              className="h-10 w-full rounded-lg border border-gray-300 bg-white pr-3 pl-9 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
            />
          </form>

          <div className="flex items-center gap-2">
            <label htmlFor="community-sort-select" className="text-xs font-medium text-gray-500 whitespace-nowrap">
              Sort by
            </label>
            <select
              id="community-sort-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortMode)}
              className="h-10 rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium text-gray-800 focus:border-gray-900 focus:outline-none"
            >
              <option value="likes">Most Liked</option>
              <option value="recent">Most Recent</option>
              <option value="trending">Trending</option>
              <option value="downloads">Most Downloaded</option>
            </select>
          </div>
        </div>
      </div>

      {/* Results Header */}
      {!loading && !error && (
        <div className="mb-4 flex items-center justify-between text-xs text-gray-500 tabular-nums">
          <span>
            Showing <strong className="font-semibold text-gray-900">{items.length}</strong> of{' '}
            <strong className="font-semibold text-gray-900">{totalCount}</strong> public repositories
            {appliedSearch ? (
              <>
                {' '}
                matching <code className="font-mono text-gray-800">“{appliedSearch}”</code>
              </>
            ) : null}
          </span>
          {appliedSearch && (
            <button
              type="button"
              onClick={() => {
                setSearchInput('');
                setAppliedSearch('');
              }}
              className="font-semibold text-indigo-700 hover:underline"
            >
              Clear filter
            </button>
          )}
        </div>
      )}

      {/* Error State */}
      {error && !loading && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadRepositories(0)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-100"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* Loading / Empty / Grid */}
      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-44 animate-pulse rounded-xl border border-gray-200 bg-gray-50 p-4"
            >
              <div className="h-4 w-1/3 rounded bg-gray-200" />
              <div className="mt-3 h-4 w-2/3 rounded bg-gray-200" />
              <div className="mt-4 h-10 w-full rounded bg-gray-100" />
              <div className="mt-6 h-4 w-1/2 rounded bg-gray-200" />
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-gray-200 bg-gray-50 p-12 text-center">
          <Compass className="mx-auto mb-3 h-9 w-9 text-gray-300" />
          <h2 className="text-base font-bold text-gray-900">No public repositories found</h2>
          <p className="mt-1 text-sm text-gray-600">
            {appliedSearch
              ? 'Try another search term or switch repository category filters.'
              : 'Be the first to publish a public repository to the HuggingMind community.'}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            {appliedSearch && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setAppliedSearch('');
                }}
                className="min-h-[38px] rounded-lg border border-gray-300 bg-white px-4 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50"
              >
                Reset search
              </button>
            )}
            {isAuthenticated && (
              <button
                type="button"
                onClick={() => onNavigate('/new')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-1.5 text-sm font-semibold text-white hover:bg-gray-800"
              >
                <Plus className="h-4 w-4" />
                <span>Publish repository</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {items.map(({ repository: repo, owner }) => {
              const ownerUsername = owner?.username || 'member';
              const ownerDisplay = owner?.full_name || ownerUsername;
              const detailPath = getRepositoryDetailPath(repo.repo_type, ownerUsername, repo.slug);
              const meta = REPO_TYPE_META[repo.repo_type];
              const TypeIcon = meta.icon;
              const likeStatus = likeStatusMap[repo.id];
              const effectiveLikesCount = likeStatus?.likesCount ?? repo.likes_count;
              const effectiveLiked = likeStatus?.liked ?? false;
              const effectiveBookmarked = bookmarkStatusMap[repo.id] ?? false;

              return (
                <article
                  key={repo.id}
                  className="group flex flex-col justify-between rounded-xl border border-gray-200 bg-white p-4 transition-colors hover:border-gray-300 hover:bg-gray-50/40"
                >
                  <div className="min-w-0">
                    <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
                      <span className={`inline-flex items-center gap-1 font-semibold ${meta.accentText}`}>
                        <TypeIcon className="h-3.5 w-3.5" />
                        <span>{meta.label}</span>
                      </span>
                      <span className="inline-flex items-center gap-1 text-gray-500 tabular-nums">
                        <Clock className="h-3 w-3 text-gray-400" />
                        <span>{formatRelativeTime(repo.updated_at)}</span>
                      </span>
                    </div>

                    <div className="flex items-start justify-between gap-2">
                      <a
                        href={detailPath}
                        onClick={(e) => {
                          e.preventDefault();
                          onNavigate(detailPath);
                        }}
                        className="min-w-0 flex-1 font-mono text-sm font-semibold text-gray-900 hover:underline"
                      >
                        <span className="block truncate">
                          {ownerUsername}/{repo.slug}
                        </span>
                      </a>
                      <a
                        href={detailPath}
                        onClick={(e) => {
                          e.preventDefault();
                          onNavigate(detailPath);
                        }}
                        aria-label={`Open ${ownerUsername}/${repo.slug}`}
                        className="shrink-0 rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                      >
                        <ArrowUpRight className="h-4 w-4" />
                      </a>
                    </div>

                    <div className="mt-1.5 flex items-center gap-1.5 text-xs text-gray-600">
                      <button
                        type="button"
                        onClick={() => onNavigate(`/profile/${encodeURIComponent(ownerUsername)}`)}
                        className="inline-flex min-w-0 items-center gap-1 font-medium text-gray-700 hover:text-gray-950 hover:underline"
                      >
                        <span className="truncate">{ownerDisplay}</span>
                        {owner?.is_verified && (
                          <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                        )}
                      </button>
                      {(repo.task || repo.sdk || repo.library) && (
                        <>
                          <span aria-hidden="true" className="text-gray-300">·</span>
                          <span className="truncate text-gray-500">
                            {repo.task || repo.sdk || repo.library}
                          </span>
                        </>
                      )}
                    </div>

                    {repo.description ? (
                      <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-gray-600">
                        {repo.description}
                      </p>
                    ) : (
                      <p className="mt-2.5 text-xs text-gray-400 italic">No description provided.</p>
                    )}
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-2 border-t border-gray-100 pt-3">
                    <span className="inline-flex items-center gap-1 text-xs text-gray-500 tabular-nums">
                      <Download className="h-3.5 w-3.5 text-gray-400" />
                      {formatCompactNumber(repo.downloads_count)}
                    </span>

                    <div className="flex items-center gap-1.5">
                      <BookmarkButton
                        repositoryId={repo.id}
                        initialBookmarked={effectiveBookmarked}
                        skipInitialFetch
                        externalLoading={socialStatusLoading && !(repo.id in bookmarkStatusMap)}
                        size="sm"
                        redirectPath="/community"
                        onNavigate={onNavigate}
                        onBookmarkChange={(nextBookmarked) => {
                          setBookmarkStatusMap((prev) => ({
                            ...prev,
                            [repo.id]: nextBookmarked,
                          }));
                        }}
                      />

                      <LikeButton
                        repositoryId={repo.id}
                        initialLikesCount={effectiveLikesCount}
                        initialLiked={effectiveLiked}
                        skipInitialFetch
                        externalLoading={socialStatusLoading && !likeStatus}
                        size="sm"
                        redirectPath="/community"
                        onNavigate={onNavigate}
                        onLikeChange={(nextLiked, nextCount) => {
                          if (nextLiked && !effectiveLiked && userId) {
                            void notifyRepositoryLiked({
                              repositoryId: repo.id,
                              actorId: userId,
                            });
                          }
                          setLikeStatusMap((prev) => ({
                            ...prev,
                            [repo.id]: {
                              repositoryId: repo.id,
                              liked: nextLiked,
                              likesCount: nextCount,
                            },
                          }));
                          setItems((prev) =>
                            prev.map((entry) =>
                              entry.repository.id === repo.id
                                ? {
                                    ...entry,
                                    repository: {
                                      ...entry.repository,
                                      likes_count: nextCount,
                                    },
                                  }
                                : entry
                            )
                          );
                        }}
                      />
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {hasMore && (
            <div className="mt-6 flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadRepositories(items.length)}
                className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-gray-300 bg-white px-5 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-60"
              >
                {loadingMore ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Loading...</span>
                  </>
                ) : (
                  <span>Load more repositories</span>
                )}
              </button>
            </div>
          )}
        </>
      )}
    </main>
  );
};
