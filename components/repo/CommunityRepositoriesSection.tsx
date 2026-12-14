import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BadgeCheck,
  Box,
  Clock,
  Database,
  Download,
  LayoutGrid,
  RefreshCw,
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
import { BookmarkButton } from '../social/BookmarkButton';
import { LikeButton } from '../social/LikeButton';

interface CommunityRepositoriesSectionProps {
  repoType: RepositoryType;
  searchQuery?: string;
  sortBy?: string;
  taskFilter?: string;
  libraryFilter?: string;
  sdkFilter?: string;
  onNavigate?: (path: string) => void;
}

const SECTION_META: Record<
  RepositoryType,
  {
    title: string;
    subtitle: string;
    accentText: string;
    borderHover: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  model: {
    title: 'Community Models on HuggingMind',
    subtitle: 'Public model repositories published by HuggingMind members.',
    accentText: 'text-indigo-700',
    borderHover: 'hover:border-indigo-300',
    icon: Box,
  },
  dataset: {
    title: 'Community Datasets on HuggingMind',
    subtitle: 'Public dataset repositories published by HuggingMind members.',
    accentText: 'text-red-700',
    borderHover: 'hover:border-red-300',
    icon: Database,
  },
  space: {
    title: 'Community Spaces on HuggingMind',
    subtitle: 'Public Space repositories published by HuggingMind members.',
    accentText: 'text-blue-700',
    borderHover: 'hover:border-blue-300',
    icon: LayoutGrid,
  },
};

function mapHubSortToRepoSort(
  sortBy?: string
): 'trending' | 'likes' | 'recent' | 'downloads' {
  if (sortBy === 'likes') return 'likes';
  if (sortBy === 'downloads') return 'downloads';
  if (sortBy === 'lastModified') return 'recent';
  return 'trending';
}

const PAGE_SIZE = 6;

export const CommunityRepositoriesSection: React.FC<CommunityRepositoriesSectionProps> = ({
  repoType,
  searchQuery = '',
  sortBy = 'trendingScore',
  taskFilter = '',
  libraryFilter = '',
  sdkFilter = '',
  onNavigate,
}) => {
  const { isConfigured, loading: authLoading, user } = useAuth();
  const userId = user?.id ?? null;

  const [items, setItems] = useState<PublicRepositoryItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [likeStatusMap, setLikeStatusMap] = useState<Record<string, RepositoryLikeStatus>>({});
  const [bookmarkStatusMap, setBookmarkStatusMap] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [likeStatusLoading, setLikeStatusLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const listFetchEpochRef = useRef(0);
  const likeStatusEpochRef = useRef(0);
  const itemsRef = useRef<PublicRepositoryItem[]>([]);
  itemsRef.current = items;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const hydrateLikeStatuses = useCallback(async (repoIds: string[]) => {
    if (repoIds.length === 0) return;
    const epoch = ++likeStatusEpochRef.current;
    setLikeStatusLoading(true);
    try {
      const [likesBatch, bookmarksBatch] = await Promise.all([
        getRepositoryLikeStatus(repoIds),
        getRepositoryBookmarkStatus(repoIds),
      ]);
      if (!mountedRef.current || likeStatusEpochRef.current !== epoch) return;
      setLikeStatusMap((prev) => ({ ...prev, ...likesBatch }));
      setBookmarkStatusMap((prev) => ({ ...prev, ...bookmarksBatch }));
    } catch {
      // Keep repository.likes_count fallback if like status batch fails
    } finally {
      if (mountedRef.current && likeStatusEpochRef.current === epoch) {
        setLikeStatusLoading(false);
      }
    }
  }, []);

  const fetchCommunityRepos = useCallback(
    async (offset = 0) => {
      if (!isConfigured) {
        setItems([]);
        setTotalCount(0);
        setHasMore(false);
        return;
      }

      const isLoadMore = offset > 0;
      const epoch = ++listFetchEpochRef.current;

      if (isLoadMore) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setError(null);
      }

      try {
        const result = await getPublicRepositories({
          repoType,
          search: searchQuery,
          sortBy: mapHubSortToRepoSort(sortBy),
          task: taskFilter || undefined,
          library: libraryFilter || undefined,
          sdk: sdkFilter || undefined,
          limit: PAGE_SIZE,
          offset,
        });

        if (!mountedRef.current || listFetchEpochRef.current !== epoch) return;

        setItems((prev) => {
          if (!isLoadMore) return result.items;
          const seen = new Set(prev.map((entry) => entry.repository.id));
          return [
            ...prev,
            ...result.items.filter((entry) => !seen.has(entry.repository.id)),
          ];
        });
        setTotalCount(result.totalCount);
        setHasMore(result.hasMore);

        const loadedIds = result.items.map((entry) => entry.repository.id);
        if (loadedIds.length > 0) {
          void hydrateLikeStatuses(loadedIds);
        }
      } catch (err) {
        if (!mountedRef.current || listFetchEpochRef.current !== epoch) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load community repositories right now.'
        );
      } finally {
        if (mountedRef.current && listFetchEpochRef.current === epoch) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [
      isConfigured,
      repoType,
      searchQuery,
      sortBy,
      taskFilter,
      libraryFilter,
      sdkFilter,
      hydrateLikeStatuses,
    ]
  );

  useEffect(() => {
    void fetchCommunityRepos(0);
  }, [fetchCommunityRepos]);

  // Re-hydrate batched like statuses when auth session changes
  useEffect(() => {
    if (!isConfigured || authLoading) return;
    const currentIds = itemsRef.current.map((entry) => entry.repository.id);
    if (currentIds.length === 0) return;
    void hydrateLikeStatuses(currentIds);
  }, [isConfigured, authLoading, userId, hydrateLikeStatuses]);

  if (!isConfigured) {
    return null;
  }

  if (!loading && !error && items.length === 0) {
    return null;
  }

  const meta = SECTION_META[repoType];
  const SectionIcon = meta.icon;

  return (
    <section
      aria-label={meta.title}
      className="mb-8 border-b border-gray-200 pb-7"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <SectionIcon className={`h-4 w-4 ${meta.accentText}`} aria-hidden="true" />
            <h2 className="text-base font-bold text-gray-900">{meta.title}</h2>
            {!loading && totalCount > 0 && (
              <span className="text-xs font-medium text-gray-500 tabular-nums">
                ({totalCount})
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-gray-500">{meta.subtitle}</p>
        </div>

        {onNavigate && (
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate('/community')}
              className="text-xs font-medium text-indigo-700 hover:underline whitespace-nowrap"
            >
              Explore Community
            </button>
            <button
              type="button"
              onClick={() => onNavigate(`/new?type=${repoType}`)}
              className="text-xs font-semibold text-gray-700 hover:text-gray-950 hover:underline whitespace-nowrap"
            >
              + Publish {repoType}
            </button>
          </div>
        )}
      </div>

      {error && !loading && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void fetchCommunityRepos(0)}
            className="inline-flex items-center gap-1 rounded-lg border border-red-300 bg-white px-2.5 py-1 font-semibold text-red-800 hover:bg-red-100"
          >
            <RefreshCw className="h-3 w-3" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {Array.from({ length: 2 }).map((_, idx) => (
            <div
              key={idx}
              className="h-28 animate-pulse rounded-xl border border-gray-200 bg-gray-50 p-4"
            >
              <div className="h-4 w-1/2 rounded bg-gray-200" />
              <div className="mt-3 h-3 w-3/4 rounded bg-gray-200" />
              <div className="mt-5 h-3 w-1/3 rounded bg-gray-200" />
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {items.map(({ repository: repo, owner }) => {
              const ownerUsername = owner?.username || 'member';
              const detailPath = getRepositoryDetailPath(
                repo.repo_type,
                ownerUsername,
                repo.slug
              );
              const likeStatus = likeStatusMap[repo.id];
              const effectiveLikesCount =
                likeStatus?.likesCount ?? repo.likes_count;
              const effectiveLiked = likeStatus?.liked ?? false;

              return (
                <article
                  key={repo.id}
                  className={`group flex flex-col justify-between rounded-xl border border-gray-200 bg-white p-4 transition-colors hover:bg-gray-50/50 ${meta.borderHover}`}
                >
                  <div className="min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <a
                        href={detailPath}
                        onClick={(e) => {
                          if (onNavigate) {
                            e.preventDefault();
                            onNavigate(detailPath);
                          }
                        }}
                        className="min-w-0 font-mono text-sm font-semibold text-gray-900 hover:underline focus-visible:outline-2 focus-visible:outline-indigo-600"
                      >
                        <span className="block truncate">
                          {ownerUsername}/{repo.slug}
                        </span>
                      </a>

                      <a
                        href={detailPath}
                        onClick={(e) => {
                          if (onNavigate) {
                            e.preventDefault();
                            onNavigate(detailPath);
                          }
                        }}
                        aria-label={`Open ${ownerUsername}/${repo.slug}`}
                        className="shrink-0 rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                      >
                        <ArrowUpRight className="h-4 w-4" />
                      </a>
                    </div>

                    <p className="mt-1 flex items-center gap-1 truncate text-xs text-gray-500">
                      <span>
                        By{' '}
                        <span className="font-medium text-gray-700">
                          {owner?.full_name || ownerUsername}
                        </span>
                      </span>
                      {owner?.is_verified && (
                        <BadgeCheck
                          aria-label="Verified creator"
                          className="h-3.5 w-3.5 shrink-0 text-indigo-600"
                        />
                      )}
                      {(repo.library || repo.sdk) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{repo.sdk || repo.library}</span>
                        </>
                      )}
                    </p>

                    {repo.description && (
                      <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-gray-600">
                        {repo.description}
                      </p>
                    )}
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-gray-500 tabular-nums">
                      {repo.task && (
                        <>
                          <span className={`font-medium ${meta.accentText}`}>{repo.task}</span>
                          <span aria-hidden="true">·</span>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => onNavigate?.(detailPath)}
                        title={`Browse & download files in ${ownerUsername}/${repo.slug}`}
                        className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-medium text-gray-700 hover:bg-gray-100 hover:text-gray-950"
                      >
                        <Download className="h-3.5 w-3.5 text-gray-500" aria-hidden="true" />
                        <span>{formatCompactNumber(repo.downloads_count)}</span>
                      </button>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5 text-gray-400" />
                        {formatRelativeTime(repo.updated_at)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <BookmarkButton
                        repositoryId={repo.id}
                        initialBookmarked={bookmarkStatusMap[repo.id] ?? false}
                        skipInitialFetch
                        externalLoading={likeStatusLoading && !(repo.id in bookmarkStatusMap)}
                        size="sm"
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
                        externalLoading={likeStatusLoading && !likeStatus}
                        size="sm"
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
            <div className="mt-4 flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void fetchCommunityRepos(items.length)}
                className="min-h-[38px] rounded-lg border border-gray-300 bg-white px-4 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {loadingMore ? 'Loading more...' : 'Show more community repositories'}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
};
