import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, BadgeCheck, UserCheck, UserPlus, Users, X } from 'lucide-react';
import { notifyUserFollowed } from '../../services/notificationService';
import {
  fetchFollowConnections,
  followProfileUser,
  unfollowProfileUser,
  type FollowListItem,
} from '../../services/profileService';

interface FollowConnectionsModalProps {
  isOpen: boolean;
  initialTab: 'followers' | 'following';
  profileId: string;
  profileUsername: string;
  followersCount: number;
  followingCount: number;
  viewerUserId: string | null;
  onClose: () => void;
  onNavigate: (path: string) => void;
  onViewerFollowDelta?: (targetProfileId: string, delta: 1 | -1) => void;
}

export const FollowConnectionsModal: React.FC<FollowConnectionsModalProps> = ({
  isOpen,
  initialTab,
  profileId,
  profileUsername,
  followersCount,
  followingCount,
  viewerUserId,
  onClose,
  onNavigate,
  onViewerFollowDelta,
}) => {
  const [activeTab, setActiveTab] = useState<'followers' | 'following'>(initialTab);
  const [items, setItems] = useState<FollowListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  const loadList = useCallback(async () => {
    if (!isOpen) return;
    setLoading(true);
    setError(null);
    try {
      const list = await fetchFollowConnections(profileId, activeTab, viewerUserId);
      setItems(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load connections.');
    } finally {
      setLoading(false);
    }
  }, [isOpen, profileId, activeTab, viewerUserId]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleToggleItemFollow = async (item: FollowListItem) => {
    if (!viewerUserId) {
      onClose();
      onNavigate(`/login?redirect=${encodeURIComponent(`/profile/${profileUsername}`)}`);
      return;
    }
    if (viewerUserId === item.profile.id || busyIds[item.profile.id]) return;

    setBusyIds((prev) => ({ ...prev, [item.profile.id]: true }));
    setError(null);
    try {
      if (item.isFollowedByViewer) {
        await unfollowProfileUser(viewerUserId, item.profile.id);
        setItems((prev) =>
          prev.map((row) =>
            row.profile.id === item.profile.id ? { ...row, isFollowedByViewer: false } : row
          )
        );
        onViewerFollowDelta?.(item.profile.id, -1);
      } else {
        const res = await followProfileUser(viewerUserId, item.profile.id);
        setItems((prev) =>
          prev.map((row) =>
            row.profile.id === item.profile.id ? { ...row, isFollowedByViewer: true } : row
          )
        );
        if (!res.alreadyFollowing) {
          onViewerFollowDelta?.(item.profile.id, 1);
          void notifyUserFollowed({
            targetUserId: item.profile.id,
            actorId: viewerUserId,
          });
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update follow status.');
    } finally {
      setBusyIds((prev) => ({ ...prev, [item.profile.id]: false }));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Connections for @${profileUsername}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[82vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-gray-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-gray-200 px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="truncate text-base font-bold text-gray-900">
              @{profileUsername}
            </h2>
            <p className="text-xs text-gray-500">Community connections</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close connections dialog"
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-50 hover:text-gray-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex border-b border-gray-200 bg-gray-50/70 px-5">
          <button
            type="button"
            onClick={() => setActiveTab('followers')}
            className={`border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
              activeTab === 'followers'
                ? 'border-gray-900 text-gray-900'
                : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            Followers ({followersCount})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('following')}
            className={`border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
              activeTab === 'following'
                ? 'border-gray-900 text-gray-900'
                : 'border-transparent text-gray-500 hover:text-gray-800'
            }`}
          >
            Following ({followingCount})
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {error && (
            <div className="mb-3 flex items-start justify-between gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={loadList}
                className="shrink-0 font-semibold underline hover:no-underline"
              >
                Retry
              </button>
            </div>
          )}

          {loading ? (
            <div className="space-y-3">
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-3 rounded-lg border border-gray-100 p-3"
                >
                  <div className="h-10 w-10 animate-pulse rounded-lg bg-gray-200" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-4 w-32 animate-pulse rounded bg-gray-200" />
                    <div className="h-3 w-24 animate-pulse rounded bg-gray-100" />
                  </div>
                </div>
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="py-10 text-center">
              <Users className="mx-auto mb-2.5 h-8 w-8 text-gray-300" />
              <p className="text-sm font-semibold text-gray-900">
                {activeTab === 'followers'
                  ? 'No followers yet'
                  : 'Not following anyone yet'}
              </p>
              <p className="mt-1 text-xs text-gray-500">
                {activeTab === 'followers'
                  ? `People who follow @${profileUsername} will appear here.`
                  : `Accounts that @${profileUsername} follows will appear here.`}
              </p>
            </div>
          ) : (
            <ul className="space-y-2.5">
              {items.map((item) => {
                const displayName = item.profile.full_name || item.profile.username;
                const initials = displayName.slice(0, 2).toUpperCase();
                const isSelf = viewerUserId === item.profile.id;
                const busy = Boolean(busyIds[item.profile.id]);

                return (
                  <li
                    key={item.profile.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white p-3 transition-colors hover:bg-gray-50/60"
                  >
                    <a
                      href={`/profile/${item.profile.username}`}
                      onClick={(e) => {
                        e.preventDefault();
                        onClose();
                        onNavigate(`/profile/${item.profile.username}`);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-3"
                    >
                      {item.profile.avatar_url ? (
                        <img
                          src={item.profile.avatar_url}
                          alt={displayName}
                          referrerPolicy="no-referrer"
                          className="h-10 w-10 shrink-0 rounded-lg border border-gray-200 object-cover bg-gray-50"
                        />
                      ) : (
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-gray-900 text-xs font-bold text-amber-400">
                          {initials}
                        </div>
                      )}

                      <div className="min-w-0">
                        <div className="flex items-center gap-1">
                          <span className="truncate text-sm font-semibold text-gray-900">
                            {displayName}
                          </span>
                          {item.profile.is_verified && (
                            <BadgeCheck className="h-4 w-4 shrink-0 text-indigo-600" />
                          )}
                        </div>
                        <p className="truncate font-mono text-xs text-gray-500">
                          @{item.profile.username}
                        </p>
                        {item.profile.bio && (
                          <p className="mt-0.5 truncate text-xs text-gray-600">
                            {item.profile.bio}
                          </p>
                        )}
                      </div>
                    </a>

                    {!isSelf && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleToggleItemFollow(item)}
                        className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                          item.isFollowedByViewer
                            ? 'border border-gray-300 bg-white text-gray-800 hover:bg-gray-50'
                            : 'bg-gray-900 text-white hover:bg-gray-800'
                        }`}
                      >
                        {item.isFollowedByViewer ? (
                          <>
                            <UserCheck className="h-3.5 w-3.5" />
                            <span>Following</span>
                          </>
                        ) : (
                          <>
                            <UserPlus className="h-3.5 w-3.5" />
                            <span>Follow</span>
                          </>
                        )}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
};
