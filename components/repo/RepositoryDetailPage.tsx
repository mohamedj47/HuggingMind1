import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BadgeCheck,
  BookOpen,
  Box,
  Calendar,
  Clock,
  Database,
  Download,
  Flag,
  FolderOpen,
  GitBranch,
  Globe,
  LayoutGrid,
  Lock,
  Plus,
  RefreshCw,
  Scale,
  Settings,
  Tag,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  getRepositoryBookmarkStatus,
  getRepositoryLikeStatus,
} from '../../services/interactionService';
import { notifyRepositoryLiked } from '../../services/notificationService';
import {
  getLatestRepositoryVersion,
  getRepositoryBySlug,
  getRepositoryFiles,
  getRepositoryVersions,
  type RepositoryDetailBundle,
} from '../../services/repositoryService';
import type {
  RepositoryFileRow,
  RepositoryRow,
  RepositoryType,
  RepositoryVersionRow,
} from '../../types/database';
import { getRepositoryDetailPath, repoTypeToHubSegment } from '../../utils/repoRoutes';
import { SupabaseSetupNotice } from '../auth/SupabaseSetupNotice';
import { AddToCollectionMenu } from '../social/AddToCollectionMenu';
import { BookmarkButton } from '../social/BookmarkButton';
import { CommentsSection } from '../social/CommentsSection';
import { LikeButton } from '../social/LikeButton';
import { ReportContentModal } from '../social/ReportContentModal';
import { DatasetPreviewPanel } from './DatasetPreviewPanel';
import { ModelInspectorPanel } from './ModelInspectorPanel';
import { ReadmeCardPanel } from './ReadmeCardPanel';
import { RepositoryFileBrowser } from './RepositoryFileBrowser';
import { RepositorySettingsPanel } from './RepositorySettingsPanel';
import { RepositoryVersionsPanel } from './RepositoryVersionsPanel';
import { SpaceRuntimePanel } from './SpaceRuntimePanel';

interface RepositoryDetailPageProps {
  repoType: RepositoryType;
  username: string;
  slug: string;
  onNavigate: (path: string) => void;
}

const TYPE_META: Record<
  RepositoryType,
  {
    label: string;
    hubLabel: string;
    hubPath: string;
    accentTextClass: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  model: {
    label: 'Model',
    hubLabel: 'Models Hub',
    hubPath: '/models',
    accentTextClass: 'text-indigo-700',
    icon: Box,
  },
  dataset: {
    label: 'Dataset',
    hubLabel: 'Datasets Hub',
    hubPath: '/datasets',
    accentTextClass: 'text-red-700',
    icon: Database,
  },
  space: {
    label: 'Space',
    hubLabel: 'Spaces Hub',
    hubPath: '/spaces',
    accentTextClass: 'text-blue-700',
    icon: LayoutGrid,
  },
};

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

export const RepositoryDetailPage: React.FC<RepositoryDetailPageProps> = ({
  repoType,
  username,
  slug,
  onNavigate,
}) => {
  const { isConfigured, configIssues, loading: authLoading, user, isAuthenticated } = useAuth();

  const [bundle, setBundle] = useState<RepositoryDetailBundle | null>(null);
  const [versions, setVersions] = useState<RepositoryVersionRow[]>([]);
  const [latestVersion, setLatestVersion] = useState<RepositoryVersionRow | null>(null);
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [activeVersionFiles, setActiveVersionFiles] = useState<RepositoryFileRow[]>([]);
  const [filesRefreshKey, setFilesRefreshKey] = useState(0);
  const [activeTab, setActiveTab] = useState<'overview' | 'files' | 'settings'>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [likedByViewer, setLikedByViewer] = useState(false);
  const [bookmarkedByViewer, setBookmarkedByViewer] = useState(false);
  const [likeStatusLoading, setLikeStatusLoading] = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);

  const meta = TYPE_META[repoType];
  const TypeIcon = meta.icon;

  const loadRepository = useCallback(async () => {
    if (!isConfigured) {
      setLoading(false);
      return;
    }
    if (authLoading) {
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const detail = await getRepositoryBySlug({ username, slug, repoType });
      if (!detail) {
        setBundle(null);
        setVersions([]);
        setLatestVersion(null);
        setSelectedVersionId(null);
        setLikedByViewer(false);
        setBookmarkedByViewer(false);
        return;
      }

      const [allVersions, latestVer, likeStatuses, bookmarkStatuses] = await Promise.all([
        getRepositoryVersions(detail.repository.id),
        getLatestRepositoryVersion(detail.repository.id),
        getRepositoryLikeStatus([detail.repository.id]).catch(() => ({})),
        getRepositoryBookmarkStatus([detail.repository.id]).catch(() => ({})),
      ]);

      const resolvedLatest = latestVer ?? detail.latestVersion;
      const likeEntry = likeStatuses[detail.repository.id];
      const resolvedBundle = likeEntry
        ? {
            ...detail,
            repository: {
              ...detail.repository,
              likes_count: likeEntry.likesCount,
            },
          }
        : detail;

      setBundle(resolvedBundle);
      setVersions(allVersions);
      setLatestVersion(resolvedLatest);
      setSelectedVersionId(resolvedLatest?.id ?? allVersions[0]?.id ?? null);
      setLikedByViewer(Boolean(likeEntry?.liked));
      setBookmarkedByViewer(Boolean(bookmarkStatuses[detail.repository.id]));
      setActiveTab('overview');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load repository details.');
    } finally {
      setLoading(false);
    }
  }, [isConfigured, authLoading, username, slug, repoType, user?.id]);

  useEffect(() => {
    loadRepository();
  }, [loadRepository]);

  const loadedRepoId = bundle?.repository.id ?? null;
  useEffect(() => {
    if (!isConfigured || authLoading || !loadedRepoId) return;
    let active = true;
    setLikeStatusLoading(true);
    void Promise.all([
      getRepositoryLikeStatus([loadedRepoId]),
      getRepositoryBookmarkStatus([loadedRepoId]).catch(() => ({})),
    ])
      .then(([likeMap, bookmarkMap]) => {
        if (!active) return;
        setBookmarkedByViewer(Boolean(bookmarkMap[loadedRepoId]));
        const entry = likeMap[loadedRepoId];
        if (!entry) return;
        setLikedByViewer(entry.liked);
        setBundle((prev) =>
          prev && prev.repository.id === loadedRepoId
            ? {
                ...prev,
                repository: {
                  ...prev.repository,
                  likes_count: entry.likesCount,
                },
              }
            : prev
        );
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLikeStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isConfigured, authLoading, loadedRepoId, user?.id]);

  const effectiveSelectedVersionId =
    selectedVersionId && versions.some((v) => v.id === selectedVersionId)
      ? selectedVersionId
      : latestVersion?.id ?? versions[0]?.id ?? null;

  useEffect(() => {
    if (!loadedRepoId || !effectiveSelectedVersionId) {
      setActiveVersionFiles([]);
      return;
    }
    let active = true;
    void getRepositoryFiles(loadedRepoId, effectiveSelectedVersionId)
      .then((rows) => {
        if (active) setActiveVersionFiles(rows);
      })
      .catch(() => {
        if (active) setActiveVersionFiles([]);
      });
    return () => {
      active = false;
    };
  }, [loadedRepoId, effectiveSelectedVersionId, filesRefreshKey]);

  const handleFilesUpdated = useCallback(() => {
    setFilesRefreshKey((prev) => prev + 1);
  }, []);

  const handleVersionsUpdated = useCallback(
    async (preferredSelectedVersionId?: string) => {
      if (!bundle) return;
      const [allVersions, latestVer] = await Promise.all([
        getRepositoryVersions(bundle.repository.id),
        getLatestRepositoryVersion(bundle.repository.id),
      ]);
      const resolvedLatest = latestVer ?? allVersions.find((v) => v.is_latest) ?? null;
      setVersions(allVersions);
      setLatestVersion(resolvedLatest);
      setBundle((prev) => (prev ? { ...prev, latestVersion: resolvedLatest } : prev));

      if (
        preferredSelectedVersionId &&
        allVersions.some((v) => v.id === preferredSelectedVersionId)
      ) {
        setSelectedVersionId(preferredSelectedVersionId);
      } else if (!selectedVersionId || !allVersions.some((v) => v.id === selectedVersionId)) {
        setSelectedVersionId(resolvedLatest?.id ?? allVersions[0]?.id ?? null);
      }
      setFilesRefreshKey((prev) => prev + 1);
    },
    [bundle, selectedVersionId]
  );

  const handleRepositoryUpdated = useCallback(
    (updated: RepositoryRow, previousSlug: string) => {
      setBundle((prev) => (prev ? { ...prev, repository: updated } : prev));
      if (updated.slug !== previousSlug && bundle?.owner.username) {
        onNavigate(getRepositoryDetailPath(updated.repo_type, bundle.owner.username, updated.slug));
      }
    },
    [bundle?.owner.username, onNavigate]
  );

  if (!isConfigured) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6">
        <h1 className="mb-4 text-2xl font-bold text-gray-900">{meta.label} Repository</h1>
        <SupabaseSetupNotice issues={configIssues} />
      </main>
    );
  }

  if (loading || authLoading) {
    return (
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
        <div className="mb-6 h-5 w-64 animate-pulse rounded bg-gray-200" />
        <div className="mb-8 rounded-2xl border border-gray-200 bg-white p-6">
          <div className="h-7 w-72 animate-pulse rounded bg-gray-200" />
          <div className="mt-3 h-4 w-48 animate-pulse rounded bg-gray-100" />
          <div className="mt-4 h-12 w-full animate-pulse rounded bg-gray-100" />
        </div>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-4 lg:col-span-2">
            <div className="h-44 animate-pulse rounded-xl border border-gray-200 bg-gray-50" />
            <div className="h-36 animate-pulse rounded-xl border border-gray-200 bg-gray-50" />
          </div>
          <div className="h-64 animate-pulse rounded-xl border border-gray-200 bg-gray-50" />
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col items-center justify-center px-4 py-16 text-center">
        <AlertCircle className="mb-3 h-10 w-10 text-red-600" />
        <h1 className="text-xl font-bold text-gray-900">Unable to load repository</h1>
        <p className="mt-1.5 text-sm text-gray-600">{error}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={loadRepository}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
          >
            <RefreshCw className="h-4 w-4" />
            <span>Retry</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate(meta.hubPath)}
            className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
          >
            Browse {meta.hubLabel}
          </button>
        </div>
      </main>
    );
  }

  if (!bundle) {
    return (
      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col items-center justify-center px-4 py-16 text-center">
        <TypeIcon className="mb-3 h-10 w-10 text-gray-400" />
        <h1 className="text-xl font-bold text-gray-900">Repository not found</h1>
        <p className="mt-1.5 text-sm text-gray-600">
          The {meta.label.toLowerCase()} repository{' '}
          <code className="font-mono text-gray-800">
            {username}/{slug}
          </code>{' '}
          does not exist, or it is private and only accessible to its owner.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate(`/profile/${encodeURIComponent(username)}`)}
            className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
          >
            View @{username}
          </button>
          <button
            type="button"
            onClick={() => onNavigate(meta.hubPath)}
            className="min-h-[40px] rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
          >
            Browse {meta.hubLabel}
          </button>
        </div>
      </main>
    );
  }

  const { repository, owner } = bundle;
  const isOwner = Boolean(user && user.id === repository.owner_id);
  const ownerDisplay = owner.full_name || owner.username;
  const ownerInitials = ownerDisplay.slice(0, 2).toUpperCase();
  const activeVersion =
    versions.find((v) => v.id === selectedVersionId) ?? latestVersion ?? versions[0] ?? null;
  const effectiveTab =
    isOwner && activeTab === 'settings'
      ? 'settings'
      : activeTab === 'files'
        ? 'files'
        : 'overview';
  const overviewTabLabel =
    repository.repo_type === 'space'
      ? 'App & Card'
      : repository.repo_type === 'dataset'
        ? 'Dataset Card & Preview'
        : 'Model Card & Overview';
  const repoFullLabel = `${owner.username}/${repository.slug}`;

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
      {/* Top Breadcrumb & Quick Actions */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-sm text-gray-600">
          <button
            type="button"
            onClick={() => onNavigate(`/${repoTypeToHubSegment(repository.repo_type)}`)}
            className="inline-flex items-center gap-1 font-medium hover:text-gray-900 hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{meta.hubLabel}</span>
          </button>
          <span aria-hidden="true">/</span>
          <button
            type="button"
            onClick={() => onNavigate(`/profile/${encodeURIComponent(owner.username)}`)}
            className="font-mono font-medium text-gray-800 hover:text-gray-950 hover:underline"
          >
            @{owner.username}
          </button>
          <span aria-hidden="true">/</span>
          <span className="font-mono font-semibold text-gray-900">{repository.slug}</span>
        </nav>

        {isAuthenticated && (
          <button
            type="button"
            onClick={() => onNavigate(`/new?type=${repository.repo_type}`)}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New repository</span>
          </button>
        )}
      </div>

      {/* Header Card */}
      <section className="mb-8 rounded-2xl border border-gray-200 bg-white p-6 sm:p-7">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-gray-600">
              <span className={`inline-flex items-center gap-1 font-semibold ${meta.accentTextClass}`}>
                <TypeIcon className="h-3.5 w-3.5" />
                <span>{meta.label}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 text-gray-700">
                {repository.visibility === 'private' ? (
                  <>
                    <Lock className="h-3.5 w-3.5 text-amber-700" />
                    <span>Private</span>
                  </>
                ) : (
                  <>
                    <Globe className="h-3.5 w-3.5 text-emerald-700" />
                    <span>Public</span>
                  </>
                )}
              </span>
              {latestVersion && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-gray-700">
                    Latest: {latestVersion.version_tag}
                  </span>
                </>
              )}
              {isOwner && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-gray-700">Owner view</span>
                </>
              )}
            </div>

            <h1 className="mt-2 break-words text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
              {repository.name}
            </h1>

            <p className="mt-1 font-mono text-sm text-gray-500">
              {owner.username}/{repository.slug}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 self-start">
            <LikeButton
              repositoryId={repository.id}
              initialLikesCount={repository.likes_count}
              initialLiked={likedByViewer}
              skipInitialFetch
              externalLoading={likeStatusLoading}
              size="md"
              showLabel
              redirectPath={getRepositoryDetailPath(
                repository.repo_type,
                owner.username,
                repository.slug
              )}
              onNavigate={onNavigate}
              onLikeChange={(nextLiked, nextCount) => {
                if (nextLiked && !likedByViewer && user?.id) {
                  void notifyRepositoryLiked({
                    repositoryId: repository.id,
                    actorId: user.id,
                  });
                }
                setLikedByViewer(nextLiked);
                setBundle((prev) =>
                  prev
                    ? {
                        ...prev,
                        repository: {
                          ...prev.repository,
                          likes_count: nextCount,
                        },
                      }
                    : prev
                );
              }}
            />

            <BookmarkButton
              repositoryId={repository.id}
              initialBookmarked={bookmarkedByViewer}
              skipInitialFetch
              externalLoading={likeStatusLoading}
              size="md"
              showLabel
              allowNoteQuickEdit
              redirectPath={getRepositoryDetailPath(
                repository.repo_type,
                owner.username,
                repository.slug
              )}
              onNavigate={onNavigate}
              onBookmarkChange={(nextBookmarked) => {
                setBookmarkedByViewer(nextBookmarked);
              }}
            />

            <AddToCollectionMenu
              repositoryId={repository.id}
              repositoryVisibility={repository.visibility}
              redirectPath={getRepositoryDetailPath(
                repository.repo_type,
                owner.username,
                repository.slug
              )}
              onNavigate={onNavigate}
            />

            {!isOwner && (
              <button
                type="button"
                onClick={() => setReportModalOpen(true)}
                aria-label={`Report ${repoFullLabel}`}
                title="Report repository"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
              >
                <Flag className="h-3.5 w-3.5" />
                <span>Report</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => onNavigate(`/profile/${encodeURIComponent(owner.username)}`)}
              className="flex shrink-0 items-center gap-2.5 rounded-xl border border-gray-200 bg-gray-50 px-3.5 py-2 text-left transition-colors hover:bg-gray-100"
            >
              {owner.avatar_url ? (
                <img
                  src={owner.avatar_url}
                  alt={ownerDisplay}
                  referrerPolicy="no-referrer"
                  className="h-8 w-8 rounded-lg object-cover"
                />
              ) : (
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gray-900 text-xs font-bold text-amber-400">
                  {ownerInitials}
                </span>
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-1">
                  <span className="truncate text-sm font-semibold text-gray-900">{ownerDisplay}</span>
                  {owner.is_verified && <BadgeCheck className="h-4 w-4 shrink-0 text-indigo-600" />}
                </div>
                <span className="block truncate font-mono text-xs text-gray-500">
                  @{owner.username}
                </span>
              </div>
            </button>
          </div>
        </div>

        <div className="mt-5 border-t border-gray-100 pt-5">
          {repository.description ? (
            <p className="max-w-3xl text-sm leading-relaxed text-gray-700 whitespace-pre-line">
              {repository.description}
            </p>
          ) : (
            <p className="text-sm text-gray-400 italic">No description provided yet.</p>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-gray-100 pt-4 text-xs text-gray-600 tabular-nums">
          <div className="inline-flex items-center gap-1.5">
            <Calendar className="h-3.5 w-3.5 text-gray-400" />
            <span>Created {formatDateTime(repository.created_at)}</span>
          </div>
          <div className="inline-flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5 text-gray-400" />
            <span>Updated {formatDateTime(repository.updated_at)}</span>
          </div>
          <div className="inline-flex items-center gap-1.5">
            <GitBranch className="h-3.5 w-3.5 text-gray-400" />
            <span>
              Branch <code className="font-mono text-gray-800">{repository.default_branch}</code>
            </span>
          </div>
          <div className="inline-flex items-center gap-1.5">
            <strong className="font-semibold text-gray-900">{repository.likes_count}</strong>
            <span>likes</span>
          </div>
          <div className="inline-flex items-center gap-1.5">
            <strong className="font-semibold text-gray-900">{repository.downloads_count}</strong>
            <span>downloads</span>
          </div>
        </div>
      </section>

      {/* Section Tabs (Settings strictly owner-only) */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-gray-200">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors whitespace-nowrap ${
              effectiveTab === 'overview'
                ? 'border-gray-900 text-gray-900'
                : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            <BookOpen className="h-4 w-4" />
            <span>{overviewTabLabel}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('files')}
            className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors whitespace-nowrap ${
              effectiveTab === 'files'
                ? 'border-gray-900 text-gray-900'
                : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            <FolderOpen className="h-4 w-4" />
            <span>Files &amp; Versions ({activeVersionFiles.length})</span>
          </button>

          {isOwner && (
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-semibold transition-colors whitespace-nowrap ${
                effectiveTab === 'settings'
                  ? 'border-gray-900 text-gray-900'
                  : 'border-transparent text-gray-500 hover:text-gray-800'
              }`}
            >
              <Settings className="h-4 w-4" />
              <span>Settings</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 pb-1.5">
          {versions.length > 1 && (
            <select
              aria-label="Select repository version"
              value={activeVersion?.id || ''}
              onChange={(e) => setSelectedVersionId(e.target.value)}
              className="h-8 rounded-lg border border-gray-200 bg-white px-2.5 font-mono text-xs text-gray-800 focus:border-gray-900 focus:outline-none"
            >
              {versions.map((ver) => (
                <option key={ver.id} value={ver.id}>
                  {ver.version_tag}
                  {ver.is_latest ? ' (Latest)' : ''}
                </option>
              ))}
            </select>
          )}

          {effectiveTab !== 'files' && (
            <button
              type="button"
              onClick={() => setActiveTab('files')}
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Files &amp; Download</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Content + Metadata Sidebar */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {effectiveTab === 'settings' && isOwner ? (
            <RepositorySettingsPanel
              repository={repository}
              onUpdated={handleRepositoryUpdated}
              onDeleted={() => onNavigate(`/profile/${encodeURIComponent(owner.username)}`)}
            />
          ) : effectiveTab === 'overview' ? (
            <>
              {repository.repo_type === 'space' && (
                <SpaceRuntimePanel
                  repository={repository}
                  ownerUsername={owner.username}
                  activeVersion={activeVersion}
                  files={activeVersionFiles}
                  isOwner={isOwner}
                  onFilesUpdated={handleFilesUpdated}
                />
              )}

              {repository.repo_type === 'model' && (
                <ModelInspectorPanel
                  repository={repository}
                  ownerUsername={owner.username}
                  activeVersion={activeVersion}
                  files={activeVersionFiles}
                  onNavigate={onNavigate}
                />
              )}

              {repository.repo_type === 'dataset' && (
                <DatasetPreviewPanel
                  repositoryId={repository.id}
                  repoLabel={repoFullLabel}
                  activeVersion={activeVersion}
                  files={activeVersionFiles}
                />
              )}

              <ReadmeCardPanel
                repository={repository}
                ownerUsername={owner.username}
                activeVersion={activeVersion}
                files={activeVersionFiles}
                isOwner={isOwner}
                onFilesUpdated={handleFilesUpdated}
              />

              <CommentsSection
                repositoryId={repository.id}
                repositoryOwnerId={repository.owner_id}
                repositoryPath={getRepositoryDetailPath(
                  repository.repo_type,
                  owner.username,
                  repository.slug
                )}
                onNavigate={onNavigate}
              />
            </>
          ) : (
            <>
              <RepositoryVersionsPanel
                repositoryId={repository.id}
                versions={versions}
                selectedVersionId={activeVersion?.id ?? null}
                isOwner={isOwner}
                onSelectVersion={(versionId) => setSelectedVersionId(versionId)}
                onVersionsUpdated={handleVersionsUpdated}
              />

              <RepositoryFileBrowser
                repositoryId={repository.id}
                repoLabel={repoFullLabel}
                activeVersion={activeVersion}
                isOwner={isOwner}
                externalRefreshKey={filesRefreshKey}
                onFilesLoaded={setActiveVersionFiles}
              />

              <CommentsSection
                repositoryId={repository.id}
                repositoryOwnerId={repository.owner_id}
                repositoryPath={getRepositoryDetailPath(
                  repository.repo_type,
                  owner.username,
                  repository.slug
                )}
                onNavigate={onNavigate}
              />
            </>
          )}
        </div>

        {/* Metadata Sidebar */}
        <aside className="space-y-5">
          <section className="rounded-2xl border border-gray-200 bg-white p-5 space-y-4">
            <h2 className="text-xs font-semibold tracking-wider text-gray-500 uppercase">
              Metadata
            </h2>

            <dl className="space-y-3 text-sm">
              <div className="flex items-center justify-between gap-3 border-b border-gray-100 pb-2.5">
                <dt className="text-gray-500">Type</dt>
                <dd className="font-medium text-gray-900">{meta.label}</dd>
              </div>

              <div className="flex items-center justify-between gap-3 border-b border-gray-100 pb-2.5">
                <dt className="text-gray-500">Visibility</dt>
                <dd className="font-medium capitalize text-gray-900">{repository.visibility}</dd>
              </div>

              {repository.repo_type === 'space' ? (
                <div className="flex items-center justify-between gap-3 border-b border-gray-100 pb-2.5">
                  <dt className="text-gray-500">SDK</dt>
                  <dd className="font-mono text-xs font-medium text-gray-900">
                    {repository.sdk || 'Not specified'}
                  </dd>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-3 border-b border-gray-100 pb-2.5">
                    <dt className="text-gray-500">Task</dt>
                    <dd className="font-mono text-xs font-medium text-gray-900">
                      {repository.task || 'Not specified'}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-3 border-b border-gray-100 pb-2.5">
                    <dt className="text-gray-500">
                      {repository.repo_type === 'dataset' ? 'Format / Library' : 'Library'}
                    </dt>
                    <dd className="font-mono text-xs font-medium text-gray-900">
                      {repository.library || 'Not specified'}
                    </dd>
                  </div>
                </>
              )}

              <div className="flex items-center justify-between gap-3 border-b border-gray-100 pb-2.5">
                <dt className="inline-flex items-center gap-1.5 text-gray-500">
                  <Scale className="h-3.5 w-3.5 text-gray-400" />
                  <span>License</span>
                </dt>
                <dd className="font-mono text-xs font-medium text-gray-900">
                  {repository.license || 'Not specified'}
                </dd>
              </div>

              <div className="flex items-center justify-between gap-3">
                <dt className="text-gray-500">Default branch</dt>
                <dd className="font-mono text-xs font-medium text-gray-900">
                  {repository.default_branch}
                </dd>
              </div>
            </dl>

            <div className="border-t border-gray-100 pt-4">
              <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-gray-500 uppercase">
                <Tag className="h-3.5 w-3.5" />
                <span>Tags</span>
              </div>
              {repository.tags && repository.tags.length > 0 ? (
                <p className="mt-2 text-xs leading-relaxed text-gray-700">
                  {repository.tags.join(' · ')}
                </p>
              ) : (
                <p className="mt-2 text-xs text-gray-400 italic">No tags added.</p>
              )}
            </div>
          </section>
        </aside>
      </div>
      <ReportContentModal
        isOpen={reportModalOpen}
        targetType="repository"
        targetId={repository.id}
        targetLabel={repoFullLabel}
        redirectPath={getRepositoryDetailPath(repository.repo_type, owner.username, repository.slug)}
        onClose={() => setReportModalOpen(false)}
        onNavigate={onNavigate}
      />
    </main>
  );
};
