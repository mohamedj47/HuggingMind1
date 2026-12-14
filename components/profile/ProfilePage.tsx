import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BadgeCheck,
  BookMarked,
  Box,
  Calendar,
  Database,
  Download,
  Edit3,
  Flag,
  Globe,
  LayoutGrid,
  Link2,
  Lock,
  MapPin,
  Plus,
  RefreshCw,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  getRepositoryBookmarkStatus,
  getRepositoryLikeStatus,
  type RepositoryLikeStatus,
} from '../../services/interactionService';
import { notifyRepositoryLiked, notifyUserFollowed } from '../../services/notificationService';
import {
  fetchProfileBundleByUsername,
  followProfileUser,
  unfollowProfileUser,
} from '../../services/profileService';
import { getUserRepositories } from '../../services/repositoryService';
import type { CollectionRow, ProfileRow, RepositoryRow, RepositoryType } from '../../types/database';
import { formatCompactNumber } from '../../types/hub';
import { getRepositoryDetailPath } from '../../utils/repoRoutes';
import { SupabaseSetupNotice } from '../auth/SupabaseSetupNotice';
import { BookmarkButton } from '../social/BookmarkButton';
import { LikeButton } from '../social/LikeButton';
import { ReportContentModal } from '../social/ReportContentModal';
import { FollowConnectionsModal } from './FollowConnectionsModal';

interface ProfilePageProps {
  username: string;
  onNavigate: (path: string) => void;
}

export function getSafeHttpWebsiteUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function normalizeSocialUrl(value: string, platform: 'github' | 'x' | 'huggingface' | 'linkedin'): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  const cleanHandle = trimmed.replace(/^@+/, '').replace(/^\/+/, '');
  if (platform === 'github') return `https://github.com/${cleanHandle}`;
  if (platform === 'x') return `https://x.com/${cleanHandle}`;
  if (platform === 'huggingface') return `https://huggingface.co/${cleanHandle}`;
  return `https://linkedin.com/in/${cleanHandle}`;
}

export const ProfilePage: React.FC<ProfilePageProps> = ({ username, onNavigate }) => {
  const { isConfigured, configIssues, user, isAuthenticated } = useAuth();

  const [profile, setProfile] = useState<ProfileRow | null>(null);
  const [repositories, setRepositories] = useState<RepositoryRow[]>([]);
  const [collections, setCollections] = useState<CollectionRow[]>([]);
  const [publicReposCount, setPublicReposCount] = useState(0);
  const [publicLikesCount, setPublicLikesCount] = useState(0);
  const [followersCount, setFollowersCount] = useState(0);
  const [followingCount, setFollowingCount] = useState(0);
  const [isFollowing, setIsFollowing] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [coverImageFailed, setCoverImageFailed] = useState(false);
  const [activeTab, setActiveTab] = useState<'model' | 'dataset' | 'space' | 'collections'>('model');
  const [likeStatusMap, setLikeStatusMap] = useState<Record<string, RepositoryLikeStatus>>({});
  const [bookmarkStatusMap, setBookmarkStatusMap] = useState<Record<string, boolean>>({});
  const [likeStatusLoading, setLikeStatusLoading] = useState(false);
  const [connectionsModal, setConnectionsModal] = useState<{
    open: boolean;
    tab: 'followers' | 'following';
  }>({ open: false, tab: 'followers' });
  const [reportProfileOpen, setReportProfileOpen] = useState(false);

  const fetchProfileData = useCallback(async () => {
    if (!isConfigured) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    setCoverImageFailed(false);
    try {
      const [bundle, userRepos] = await Promise.all([
        fetchProfileBundleByUsername(username, user?.id),
        getUserRepositories({ username, limit: 100 }),
      ]);
      if (!bundle) {
        setProfile(null);
        setRepositories([]);
        setCollections([]);
        setPublicReposCount(0);
        setPublicLikesCount(0);
        setFollowersCount(0);
        setFollowingCount(0);
        setIsFollowing(false);
        return;
      }

      setProfile(bundle.profile);
      setRepositories(userRepos);
      setCollections(bundle.collections);
      setPublicReposCount(bundle.publicReposCount);
      setPublicLikesCount(bundle.publicLikesCount);
      setFollowersCount(bundle.followersCount);
      setFollowingCount(bundle.followingCount);
      setIsFollowing(bundle.isFollowing);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load profile.');
    } finally {
      setLoading(false);
    }
  }, [isConfigured, username, user?.id]);

  useEffect(() => {
    fetchProfileData();
  }, [fetchProfileData]);

  useEffect(() => {
    if (!isConfigured || repositories.length === 0) {
      setLikeStatusMap({});
      setBookmarkStatusMap({});
      setLikeStatusLoading(false);
      return;
    }

    let active = true;
    const repoIds = repositories.map((repo) => repo.id);
    setLikeStatusLoading(true);

    void Promise.all([
      getRepositoryLikeStatus(repoIds),
      getRepositoryBookmarkStatus(repoIds).catch(() => ({})),
    ])
      .then(([statusBatch, bookmarkBatch]) => {
        if (!active) return;
        setLikeStatusMap(statusBatch);
        setBookmarkStatusMap(bookmarkBatch);
      })
      .catch(() => {
        // Keep repo.likes_count fallback on transient error
      })
      .finally(() => {
        if (active) setLikeStatusLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isConfigured, repositories, user?.id]);

  const handleToggleFollow = async () => {
    if (!profile || followBusy) return;
    if (!isAuthenticated || !user) {
      onNavigate(`/login?redirect=${encodeURIComponent(`/profile/${profile.username}`)}`);
      return;
    }
    if (user.id === profile.id) return;

    setFollowBusy(true);
    setError(null);
    try {
      if (isFollowing) {
        await unfollowProfileUser(user.id, profile.id);
        setIsFollowing(false);
        setFollowersCount((c) => Math.max(0, c - 1));
      } else {
        const res = await followProfileUser(user.id, profile.id);
        setIsFollowing(true);
        if (!res.alreadyFollowing) {
          setFollowersCount((c) => c + 1);
          void notifyUserFollowed({
            targetUserId: profile.id,
            actorId: user.id,
          });
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update follow status.');
    } finally {
      setFollowBusy(false);
    }
  };

  if (!isConfigured) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6">
        <h1 className="mb-4 text-2xl font-bold text-gray-900">User Profile</h1>
        <SupabaseSetupNotice issues={configIssues} />
      </main>
    );
  }

  if (loading) {
    return (
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
        <div className="mb-8 overflow-hidden rounded-2xl border border-gray-200 bg-white">
          <div className="h-32 animate-pulse bg-gray-200 sm:h-44" />
          <div className="px-6 pb-6">
            <div className="-mt-12 h-24 w-24 animate-pulse rounded-2xl border-4 border-white bg-gray-300" />
            <div className="mt-4 h-6 w-48 animate-pulse rounded bg-gray-200" />
            <div className="mt-2 h-4 w-32 animate-pulse rounded bg-gray-100" />
          </div>
        </div>
        <div className="flex flex-col gap-8 lg:flex-row">
          <div className="w-full space-y-3 lg:w-72">
            <div className="h-24 animate-pulse rounded-xl bg-gray-100" />
          </div>
          <div className="flex-1 space-y-4">
            <div className="h-32 animate-pulse rounded-xl border border-gray-200 bg-gray-50" />
          </div>
        </div>
      </main>
    );
  }

  if (!profile) {
    return (
      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col items-center justify-center px-4 py-16 text-center">
        <Users className="mb-3 h-10 w-10 text-gray-400" />
        <h1 className="text-xl font-bold text-gray-900">
          {error ? 'Unable to load profile' : 'Profile not found'}
        </h1>
        <p className="mt-1 text-sm text-gray-600">
          {error
            ? error
            : (
              <>
                No HuggingMind user exists with username{' '}
                <code className="font-mono">@{username}</code>.
              </>
            )}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          {error && (
            <button
              type="button"
              onClick={fetchProfileData}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Retry</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('/models')}
            className="min-h-[40px] rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
          >
            Explore Models Hub
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
          >
            Go Home
          </button>
        </div>
      </main>
    );
  }

  const isOwnProfile = Boolean(user && user.id === profile.id);
  const displayName = profile.full_name || profile.username;
  const initials = displayName.slice(0, 2).toUpperCase();
  const socialLinks = profile.social_links || {};
  const showCoverImage = Boolean(profile.cover_url && !coverImageFailed);
  const safeWebsiteUrl = getSafeHttpWebsiteUrl(profile.website);

  // RLS enforces privacy at the PostgreSQL layer; filter defensively in UI as well
  const visibleRepositories = isOwnProfile
    ? repositories
    : repositories.filter((repo) => repo.visibility === 'public');
  const visibleCollections = isOwnProfile
    ? collections
    : collections.filter((col) => col.visibility === 'public');
  const modelRepositories = visibleRepositories.filter((r) => r.repo_type === 'model');
  const datasetRepositories = visibleRepositories.filter((r) => r.repo_type === 'dataset');
  const spaceRepositories = visibleRepositories.filter((r) => r.repo_type === 'space');
  const activeRepositories =
    activeTab === 'model'
      ? modelRepositories
      : activeTab === 'dataset'
        ? datasetRepositories
        : activeTab === 'space'
          ? spaceRepositories
          : [];

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
      {error && (
        <div className="mb-6 flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-xs font-semibold underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Cover Banner + Identity Header */}
      <section className="mb-8 overflow-hidden rounded-2xl border border-gray-200 bg-white">
        <div className="relative h-32 w-full bg-gradient-to-r from-gray-900 via-slate-800 to-gray-900 sm:h-44">
          {showCoverImage ? (
            <img
              src={profile.cover_url!}
              alt={`${displayName} profile cover`}
              onError={() => setCoverImageFailed(true)}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="relative h-full w-full overflow-hidden">
              <div
                aria-hidden="true"
                className="absolute inset-0 opacity-20"
                style={{
                  backgroundImage:
                    'radial-gradient(circle at 20% 35%, #fbbf24 0, transparent 42%), radial-gradient(circle at 82% 65%, #6366f1 0, transparent 45%)',
                }}
              />
              <div className="absolute right-4 bottom-3 hidden items-center gap-1.5 rounded-md border border-white/15 bg-black/25 px-2.5 py-1 text-[11px] font-medium text-white/80 sm:inline-flex">
                <span>HuggingMind Member</span>
              </div>
            </div>
          )}

          {isOwnProfile && (
            <button
              type="button"
              onClick={() => onNavigate('/settings/profile')}
              className="absolute top-3 right-3 inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/25 bg-gray-950/75 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-xs transition-colors hover:bg-gray-900"
            >
              <Edit3 className="h-3.5 w-3.5" />
              <span>Edit Profile &amp; Cover</span>
            </button>
          )}
        </div>

        <div className="px-5 pb-6 sm:px-7">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
              {profile.avatar_url ? (
                <img
                  src={profile.avatar_url}
                  alt={displayName}
                  referrerPolicy="no-referrer"
                  className="-mt-12 relative z-10 h-24 w-24 shrink-0 rounded-2xl border-4 border-white bg-gray-50 object-cover shadow-sm sm:-mt-14 sm:h-28 sm:w-28"
                />
              ) : (
                <div className="-mt-12 relative z-10 flex h-24 w-24 shrink-0 items-center justify-center rounded-2xl border-4 border-white bg-gray-900 text-2xl font-bold text-amber-400 shadow-sm sm:-mt-14 sm:h-28 sm:w-28">
                  {initials}
                </div>
              )}

              <div className="min-w-0 pt-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h1 className="truncate text-2xl font-bold tracking-tight text-gray-900">
                    {displayName}
                  </h1>
                  {profile.is_verified && (
                    <span title="Verified account" className="text-indigo-600">
                      <BadgeCheck className="h-5 w-5" />
                    </span>
                  )}
                </div>
                <p className="truncate font-mono text-sm text-gray-500">@{profile.username}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 sm:pb-1">
              {isOwnProfile ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      onNavigate(
                        activeTab === 'dataset' || activeTab === 'space'
                          ? `/new?type=${activeTab}`
                          : '/new'
                      )
                    }
                    className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 whitespace-nowrap"
                  >
                    <Plus className="h-4 w-4" />
                    <span>Create a repository</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('/settings/profile')}
                    className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 hover:bg-gray-50 whitespace-nowrap"
                  >
                    <Edit3 className="h-4 w-4" />
                    <span>Edit Profile</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={followBusy}
                    onClick={handleToggleFollow}
                    className={`inline-flex min-h-[40px] min-w-[132px] items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:opacity-60 ${
                      isFollowing
                        ? 'border border-gray-300 bg-white text-gray-900 hover:bg-gray-50'
                        : 'bg-gray-900 text-white hover:bg-gray-800'
                    }`}
                  >
                    {isFollowing ? (
                      <>
                        <UserCheck className="h-4 w-4" />
                        <span>{followBusy ? 'Updating...' : 'Following'}</span>
                      </>
                    ) : (
                      <>
                        <UserPlus className="h-4 w-4" />
                        <span>{followBusy ? 'Following...' : 'Follow'}</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setReportProfileOpen(true)}
                    aria-label={`Report @${profile.username}`}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-medium text-gray-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                  >
                    <Flag className="h-3.5 w-3.5" />
                    <span>Report</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Stats Bar */}
          <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-gray-100 pt-4 text-sm text-gray-600 tabular-nums">
            <button
              type="button"
              onClick={() => setConnectionsModal({ open: true, tab: 'followers' })}
              className="group inline-flex items-center gap-1.5 rounded-md py-0.5 text-left transition-colors hover:text-gray-950"
            >
              <strong className="font-semibold text-gray-900 group-hover:underline">
                {followersCount}
              </strong>
              <span>followers</span>
            </button>

            <button
              type="button"
              onClick={() => setConnectionsModal({ open: true, tab: 'following' })}
              className="group inline-flex items-center gap-1.5 rounded-md py-0.5 text-left transition-colors hover:text-gray-950"
            >
              <strong className="font-semibold text-gray-900 group-hover:underline">
                {followingCount}
              </strong>
              <span>following</span>
            </button>

            <div className="inline-flex items-center gap-1.5">
              <strong className="font-semibold text-gray-900">{publicReposCount}</strong>
              <span>public repositories</span>
            </div>

            <div className="inline-flex items-center gap-1.5">
              <strong className="font-semibold text-gray-900">{publicLikesCount}</strong>
              <span>total likes</span>
            </div>
          </div>
        </div>
      </section>

      <div className="flex flex-col gap-8 lg:flex-row">
        <aside className="w-full shrink-0 space-y-5 lg:w-72">
          <div className="rounded-xl border border-gray-200 bg-white p-5 space-y-4">
            <div>
              <h2 className="text-xs font-semibold tracking-wider text-gray-500 uppercase">
                About
              </h2>
              {profile.bio ? (
                <p className="mt-2 text-sm leading-relaxed text-gray-700 whitespace-pre-line">
                  {profile.bio}
                </p>
              ) : (
                <p className="mt-2 text-xs text-gray-400 italic">
                  {isOwnProfile
                    ? 'Add a short bio in Profile Settings so the community knows what you build.'
                    : 'No bio provided yet.'}
                </p>
              )}
            </div>

            <div className="space-y-2.5 border-t border-gray-100 pt-4 text-xs text-gray-600">
              {profile.location && (
                <div className="flex items-center gap-2 text-gray-700">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                  <span className="truncate">{profile.location}</span>
                </div>
              )}

              {safeWebsiteUrl && (
                <a
                  href={safeWebsiteUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 text-indigo-700 hover:underline"
                >
                  <Globe className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{safeWebsiteUrl.replace(/^https?:\/\//, '')}</span>
                </a>
              )}

              {socialLinks.github && (
                <a
                  href={normalizeSocialUrl(socialLinks.github, 'github')}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 text-gray-700 hover:text-gray-900 hover:underline"
                >
                  <Link2 className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                  <span className="truncate">GitHub · {socialLinks.github}</span>
                </a>
              )}

              {socialLinks.x && (
                <a
                  href={normalizeSocialUrl(socialLinks.x, 'x')}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 text-gray-700 hover:text-gray-900 hover:underline"
                >
                  <Link2 className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                  <span className="truncate">X (Twitter) · {socialLinks.x}</span>
                </a>
              )}

              {socialLinks.huggingface && (
                <a
                  href={normalizeSocialUrl(socialLinks.huggingface, 'huggingface')}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 text-gray-700 hover:text-gray-900 hover:underline"
                >
                  <Link2 className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                  <span className="truncate">Hugging Face · {socialLinks.huggingface}</span>
                </a>
              )}

              {socialLinks.linkedin && (
                <a
                  href={normalizeSocialUrl(socialLinks.linkedin, 'linkedin')}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 text-gray-700 hover:text-gray-900 hover:underline"
                >
                  <Link2 className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                  <span className="truncate">LinkedIn</span>
                </a>
              )}

              <div className="flex items-center gap-2 pt-1 text-gray-500">
                <Calendar className="h-3.5 w-3.5 shrink-0 text-gray-400" />
                <span>
                  Joined{' '}
                  {new Date(profile.created_at).toLocaleDateString('en-US', {
                    month: 'short',
                    day: 'numeric',
                    year: 'numeric',
                  })}
                </span>
              </div>
            </div>
          </div>
        </aside>

        <section className="min-w-0 flex-1">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'model', label: 'Models', count: modelRepositories.length, icon: Box },
                  { id: 'dataset', label: 'Datasets', count: datasetRepositories.length, icon: Database },
                  { id: 'space', label: 'Spaces', count: spaceRepositories.length, icon: LayoutGrid },
                  { id: 'collections', label: 'Collections', count: visibleCollections.length, icon: BookMarked },
                ] as Array<{
                  id: 'model' | 'dataset' | 'space' | 'collections';
                  label: string;
                  count: number;
                  icon: React.ComponentType<{ className?: string }>;
                }>
              ).map((tab) => {
                const TabIcon = tab.icon;
                const isSelected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors tabular-nums ${
                      isSelected
                        ? 'bg-gray-900 text-white'
                        : 'text-gray-700 hover:bg-gray-100'
                    }`}
                  >
                    <TabIcon className="h-4 w-4 shrink-0" />
                    <span>{tab.label}</span>
                    <span
                      className={`text-xs ${isSelected ? 'text-gray-300' : 'text-gray-500'}`}
                    >
                      ({tab.count})
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {isAuthenticated && isOwnProfile && (
                <button
                  type="button"
                  onClick={() =>
                    activeTab === 'collections'
                      ? onNavigate('/collections')
                      : onNavigate(
                          activeTab === 'dataset' || activeTab === 'space'
                            ? `/new?type=${activeTab}`
                            : '/new'
                        )
                  }
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1 text-xs font-semibold text-gray-800 hover:bg-gray-50 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{activeTab === 'collections' ? 'Manage collections' : 'New'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setConnectionsModal({ open: true, tab: 'followers' })}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 tabular-nums whitespace-nowrap"
              >
                <Users className="h-3.5 w-3.5 text-gray-400" />
                <span>Followers ({followersCount})</span>
              </button>
              <button
                type="button"
                onClick={() => setConnectionsModal({ open: true, tab: 'following' })}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 tabular-nums whitespace-nowrap"
              >
                <span>Following ({followingCount})</span>
              </button>
            </div>
          </div>

          {activeTab !== 'collections' ? (
            activeRepositories.length === 0 ? (
              <div className="rounded-xl border border-gray-200 bg-gray-50 p-10 text-center">
                <Box className="mx-auto mb-2.5 h-8 w-8 text-gray-400" />
                <h2 className="text-base font-semibold text-gray-900">
                  No {activeTab === 'model' ? 'models' : activeTab === 'dataset' ? 'datasets' : 'Spaces'} yet
                </h2>
                <p className="mt-1 text-sm text-gray-600">
                  {isOwnProfile
                    ? `Create a ${activeTab} repository to manage versions and publish to your profile.`
                    : `@${profile.username} has no public ${activeTab === 'model' ? 'models' : activeTab === 'dataset' ? 'datasets' : 'Spaces'} yet.`}
                </p>
                {isOwnProfile && (
                  <button
                    type="button"
                    onClick={() => onNavigate(`/new?type=${activeTab as RepositoryType}`)}
                    className="mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
                  >
                    <Plus className="h-4 w-4" />
                    <span>Create a repository</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {activeRepositories.map((repo) => {
                  const detailPath = getRepositoryDetailPath(
                    repo.repo_type,
                    profile.username,
                    repo.slug
                  );
                  const likeStatus = likeStatusMap[repo.id];
                  const effectiveLikesCount = likeStatus?.likesCount ?? repo.likes_count;
                  const effectiveLiked = likeStatus?.liked ?? false;

                  return (
                    <article
                      key={repo.id}
                      className="group flex flex-col justify-between rounded-xl border border-gray-200 bg-white p-4 transition-colors hover:border-gray-300 hover:bg-gray-50/50"
                    >
                      <div className="min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <a
                            href={detailPath}
                            onClick={(e) => {
                              e.preventDefault();
                              onNavigate(detailPath);
                            }}
                            className="min-w-0 flex-1"
                          >
                            <h3 className="truncate font-mono text-sm font-semibold text-gray-900 group-hover:underline">
                              {profile.username}/{repo.slug}
                            </h3>
                          </a>
                          <a
                            href={detailPath}
                            onClick={(e) => {
                              e.preventDefault();
                              onNavigate(detailPath);
                            }}
                            aria-label={`Open ${profile.username}/${repo.slug}`}
                            className="shrink-0 rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                          >
                            <ArrowUpRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-gray-700" />
                          </a>
                        </div>

                        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-gray-500">
                          <span className="capitalize">{repo.repo_type}</span>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 capitalize">
                            {repo.visibility === 'private' && (
                              <Lock className="h-3 w-3 text-amber-700" />
                            )}
                            {repo.visibility}
                          </span>
                          {(repo.task || repo.sdk) && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{repo.sdk || repo.task}</span>
                            </>
                          )}
                        </p>

                        {repo.description && (
                          <p className="mt-2 line-clamp-2 text-xs text-gray-600">{repo.description}</p>
                        )}
                      </div>

                      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
                        <span className="inline-flex items-center gap-1 text-xs text-gray-500 tabular-nums">
                          <Download className="h-3.5 w-3.5 text-gray-400" />
                          {formatCompactNumber(repo.downloads_count)} downloads
                        </span>

                        <div className="flex items-center gap-1.5">
                          <BookmarkButton
                            repositoryId={repo.id}
                            initialBookmarked={bookmarkStatusMap[repo.id] ?? false}
                            skipInitialFetch
                            externalLoading={likeStatusLoading && !(repo.id in bookmarkStatusMap)}
                            size="sm"
                            redirectPath={`/profile/${encodeURIComponent(profile.username)}`}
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
                            redirectPath={`/profile/${encodeURIComponent(profile.username)}`}
                            onNavigate={onNavigate}
                            onLikeChange={(nextLiked, nextCount) => {
                              if (nextLiked && !effectiveLiked && user?.id) {
                                void notifyRepositoryLiked({
                                  repositoryId: repo.id,
                                  actorId: user.id,
                                });
                              }
                              const prevCount = repo.likes_count;
                              if (repo.visibility === 'public') {
                                setPublicLikesCount((total) => Math.max(0, total + (nextCount - prevCount)));
                              }
                              setLikeStatusMap((prev) => ({
                                ...prev,
                                [repo.id]: {
                                  repositoryId: repo.id,
                                  liked: nextLiked,
                                  likesCount: nextCount,
                                },
                              }));
                              setRepositories((prev) =>
                                prev.map((r) =>
                                  r.id === repo.id ? { ...r, likes_count: nextCount } : r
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
            )
          ) : visibleCollections.length === 0 ? (
            <div className="rounded-xl border border-gray-200 bg-gray-50 p-10 text-center">
              <BookMarked className="mx-auto mb-2.5 h-8 w-8 text-gray-400" />
              <h2 className="text-base font-semibold text-gray-900">No collections yet</h2>
              <p className="mt-1 text-sm text-gray-600">
                {isOwnProfile
                  ? 'Organize repositories into curated public or private collections.'
                  : `Public collections curated by @${profile.username} will appear here.`}
              </p>
              {isOwnProfile && (
                <button
                  type="button"
                  onClick={() => onNavigate('/collections')}
                  className="mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
                >
                  <Plus className="h-4 w-4" />
                  <span>Create a collection</span>
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {visibleCollections.map((col) => {
                const detailPath = `/collections/${encodeURIComponent(profile.username)}/${encodeURIComponent(col.slug)}`;
                return (
                  <article
                    key={col.id}
                    className="group flex flex-col justify-between rounded-xl border border-gray-200 bg-white p-4 transition-colors hover:border-gray-300 hover:bg-gray-50/50"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <a
                          href={detailPath}
                          onClick={(e) => {
                            e.preventDefault();
                            onNavigate(detailPath);
                          }}
                          className="min-w-0 flex-1"
                        >
                          <h3 className="truncate text-sm font-semibold text-gray-900 group-hover:underline">
                            {col.title}
                          </h3>
                        </a>
                        <a
                          href={detailPath}
                          onClick={(e) => {
                            e.preventDefault();
                            onNavigate(detailPath);
                          }}
                          aria-label={`Open ${col.title}`}
                          className="shrink-0 rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                        >
                          <ArrowUpRight className="h-4 w-4" />
                        </a>
                      </div>

                      <p className="mt-1 flex items-center gap-1 text-xs text-gray-500 capitalize">
                        {col.visibility === 'private' ? (
                          <Lock className="h-3 w-3 text-amber-700" />
                        ) : (
                          <Globe className="h-3 w-3 text-emerald-700" />
                        )}
                        <span>{col.visibility}</span>
                      </p>

                      {col.description && (
                        <p className="mt-2 line-clamp-2 text-xs text-gray-600">{col.description}</p>
                      )}
                    </div>

                    <div className="mt-3 border-t border-gray-100 pt-2.5 text-right">
                      <a
                        href={detailPath}
                        onClick={(e) => {
                          e.preventDefault();
                          onNavigate(detailPath);
                        }}
                        className="text-xs font-semibold text-indigo-700 hover:underline"
                      >
                        Open collection
                      </a>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <FollowConnectionsModal
        isOpen={connectionsModal.open}
        initialTab={connectionsModal.tab}
        profileId={profile.id}
        profileUsername={profile.username}
        followersCount={followersCount}
        followingCount={followingCount}
        viewerUserId={user?.id || null}
        onClose={() => setConnectionsModal((prev) => ({ ...prev, open: false }))}
        onNavigate={onNavigate}
        onViewerFollowDelta={(targetId, delta) => {
          if (targetId === profile.id) {
            setIsFollowing(delta === 1);
            setFollowersCount((c) => Math.max(0, c + delta));
          } else if (isOwnProfile) {
            setFollowingCount((c) => Math.max(0, c + delta));
          }
        }}
      />

      <ReportContentModal
        isOpen={reportProfileOpen}
        targetType="profile"
        targetId={profile.id}
        targetLabel={`@${profile.username}`}
        redirectPath={`/profile/${encodeURIComponent(profile.username)}`}
        onClose={() => setReportProfileOpen(false)}
        onNavigate={onNavigate}
      />
    </main>
  );
};
