import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  Check,
  CheckCheck,
  Heart,
  Loader2,
  MessageSquare,
  RefreshCw,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  NOTIFICATIONS_UPDATED_EVENT,
  deleteNotification,
  getNotifications,
  getSafeNotificationLink,
  getUnreadNotificationsCount,
  markAllNotificationsRead,
  markNotificationRead,
  type HydratedNotification,
} from '../../services/notificationService';
import { formatRelativeTime } from '../../types/hub';

interface NotificationsMenuProps {
  onNavigate: (path: string) => void;
}

const PAGE_SIZE = 12;

function getNotificationIcon(type: string) {
  if (type === 'like') return <Heart className="h-3.5 w-3.5 text-rose-600" />;
  if (type === 'follow') return <UserPlus className="h-3.5 w-3.5 text-emerald-700" />;
  return <MessageSquare className="h-3.5 w-3.5 text-indigo-600" />;
}

export const NotificationsMenu: React.FC<NotificationsMenuProps> = ({ onNavigate }) => {
  const { isAuthenticated, user } = useAuth();
  const userId = user?.id ?? null;

  const [open, setOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifications, setNotifications] = useState<HydratedNotification[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshUnreadCount = useCallback(async () => {
    if (!isAuthenticated || !userId) {
      setUnreadCount(0);
      return;
    }
    try {
      const count = await getUnreadNotificationsCount();
      if (mountedRef.current) setUnreadCount(count);
    } catch {
      // Ignore silent background polling failure
    }
  }, [isAuthenticated, userId]);

  const loadList = useCallback(
    async (offset = 0) => {
      if (!isAuthenticated || !userId) return;
      const isLoadMore = offset > 0;
      if (isLoadMore) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setError(null);
      }

      try {
        const res = await getNotifications({
          limit: PAGE_SIZE,
          offset,
          unreadOnly,
        });
        if (!mountedRef.current) return;

        setNotifications((prev) => {
          if (!isLoadMore) return res.notifications;
          const seen = new Set(prev.map((n) => n.id));
          return [...prev, ...res.notifications.filter((n) => !seen.has(n.id))];
        });
        setUnreadCount(res.unreadCount);
        setHasMore(res.hasMore);
      } catch (err) {
        if (!mountedRef.current) return;
        setError(err instanceof Error ? err.message : 'Unable to load notifications.');
      } finally {
        if (mountedRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [isAuthenticated, userId, unreadOnly]
  );

  useEffect(() => {
    void refreshUnreadCount();
    if (!isAuthenticated || !userId) {
      setNotifications([]);
      setOpen(false);
      return;
    }

    const onUpdated = () => {
      void refreshUnreadCount();
      if (open) {
        void loadList(0);
      }
    };
    const onFocus = () => {
      void refreshUnreadCount();
    };
    const interval = window.setInterval(() => {
      void refreshUnreadCount();
    }, 45000);

    window.addEventListener(NOTIFICATIONS_UPDATED_EVENT, onUpdated);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener(NOTIFICATIONS_UPDATED_EVENT, onUpdated);
      window.removeEventListener('focus', onFocus);
    };
  }, [isAuthenticated, userId, open, refreshUnreadCount, loadList]);

  useEffect(() => {
    if (open && isAuthenticated) {
      void loadList(0);
    }
  }, [open, isAuthenticated, unreadOnly, loadList]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!isAuthenticated) {
    return null;
  }

  const handleNotificationClick = async (item: HydratedNotification) => {
    if (!item.is_read) {
      setNotifications((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, is_read: true } : n))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      void markNotificationRead(item.id).catch(() => {});
    }
    const safeLink = getSafeNotificationLink(item.link_url);
    if (safeLink) {
      setOpen(false);
      onNavigate(safeLink);
    }
  };

  const handleMarkSingleRead = async (e: React.MouseEvent, item: HydratedNotification) => {
    e.stopPropagation();
    if (item.is_read) return;
    try {
      await markNotificationRead(item.id);
      if (!mountedRef.current) return;
      setNotifications((prev) =>
        unreadOnly
          ? prev.filter((n) => n.id !== item.id)
          : prev.map((n) => (n.id === item.id ? { ...n, is_read: true } : n))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Unable to mark notification as read.');
      }
    }
  };

  const handleDelete = async (e: React.MouseEvent, item: HydratedNotification) => {
    e.stopPropagation();
    try {
      await deleteNotification(item.id);
      if (!mountedRef.current) return;
      setNotifications((prev) => prev.filter((n) => n.id !== item.id));
      if (!item.is_read) {
        setUnreadCount((c) => Math.max(0, c - 1));
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Unable to delete notification.');
      }
    }
  };

  const handleMarkAllRead = async () => {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    setError(null);
    try {
      await markAllNotificationsRead();
      if (!mountedRef.current) return;
      setNotifications((prev) =>
        unreadOnly ? [] : prev.map((n) => ({ ...n, is_read: true }))
      );
      setUnreadCount(0);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Unable to mark notifications read.');
      }
    } finally {
      if (mountedRef.current) setMarkingAll(false);
    }
  };

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label={
          unreadCount > 0 ? `Notifications (${unreadCount} unread)` : 'Notifications'
        }
        title="Notifications"
        className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 hover:text-gray-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gray-900"
      >
        <Bell className="h-4 w-4" aria-hidden="true" />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-indigo-600 px-1 text-[10px] font-bold text-white tabular-nums">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className="fixed inset-x-3 top-16 z-40 rounded-xl border border-gray-200 bg-white shadow-xl sm:absolute sm:inset-x-auto sm:top-full sm:right-0 sm:mt-1.5 sm:w-96"
        >
          <div className="flex items-center justify-between gap-2 border-b border-gray-100 px-4 py-3">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-gray-900">Notifications</h2>
              {unreadCount > 0 && (
                <span className="text-xs font-semibold text-indigo-700 tabular-nums">
                  {unreadCount} unread
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setUnreadOnly((prev) => !prev)}
                className={`rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                  unreadOnly
                    ? 'bg-gray-900 text-white'
                    : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                }`}
              >
                Unread
              </button>
              <button
                type="button"
                disabled={markingAll || unreadCount === 0}
                onClick={() => void handleMarkAllRead()}
                title="Mark all as read"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-gray-600 hover:bg-gray-100 hover:text-gray-900 disabled:opacity-40"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                <span>Mark all</span>
              </button>
              <button
                type="button"
                onClick={() => void loadList(0)}
                aria-label="Refresh notifications"
                className="rounded-md p-1 text-gray-500 hover:bg-gray-100 hover:text-gray-900"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div className="max-h-[70vh] overflow-y-auto p-2 sm:max-h-96">
            {error && (
              <div className="m-2 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-800">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span className="flex-1">{error}</span>
              </div>
            )}

            {loading ? (
              <div className="space-y-2 p-2">
                {[0, 1, 2].map((idx) => (
                  <div key={idx} className="h-14 animate-pulse rounded-lg bg-gray-100" />
                ))}
              </div>
            ) : notifications.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <Bell className="mx-auto mb-2 h-7 w-7 text-gray-300" />
                <p className="text-sm font-semibold text-gray-900">
                  {unreadOnly ? 'No unread notifications' : 'No notifications yet'}
                </p>
                <p className="mt-1 text-xs text-gray-500">
                  Likes, comments, replies, and new followers will appear here.
                </p>
              </div>
            ) : (
              <ul className="space-y-1">
                {notifications.map((item) => {
                  const actorName =
                    item.actor?.full_name || item.actor?.username || 'HuggingMind Member';
                  const initials = actorName.slice(0, 2).toUpperCase();
                  const safeLink = getSafeNotificationLink(item.link_url);

                  return (
                    <li
                      key={item.id}
                      onClick={() => void handleNotificationClick(item)}
                      className={`group flex items-start gap-2.5 rounded-lg p-2.5 transition-colors ${
                        safeLink ? 'cursor-pointer' : ''
                      } ${
                        item.is_read
                          ? 'bg-white hover:bg-gray-50'
                          : 'bg-indigo-50/50 hover:bg-indigo-50'
                      }`}
                    >
                      <div className="relative mt-0.5 shrink-0">
                        {item.actor?.avatar_url ? (
                          <img
                            src={item.actor.avatar_url}
                            alt={actorName}
                            referrerPolicy="no-referrer"
                            className="h-8 w-8 rounded-lg object-cover border border-gray-200"
                          />
                        ) : (
                          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gray-900 text-xs font-bold text-amber-400">
                            {initials}
                          </span>
                        )}
                        <span className="absolute -right-1 -bottom-1 flex h-4 w-4 items-center justify-center rounded-full border border-gray-200 bg-white">
                          {getNotificationIcon(item.type)}
                        </span>
                      </div>

                      <div className="min-w-0 flex-1">
                        <p className="text-xs leading-snug font-semibold text-gray-900">
                          {item.title}
                        </p>
                        {item.body && (
                          <p className="mt-0.5 line-clamp-2 text-xs text-gray-600">{item.body}</p>
                        )}
                        <p className="mt-1 text-[11px] text-gray-400 tabular-nums">
                          {formatRelativeTime(item.created_at)}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {!item.is_read && (
                          <button
                            type="button"
                            onClick={(e) => void handleMarkSingleRead(e, item)}
                            aria-label="Mark notification read"
                            title="Mark read"
                            className="rounded p-1 text-indigo-600 hover:bg-indigo-100"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => void handleDelete(e, item)}
                          aria-label="Delete notification"
                          title="Delete"
                          className="rounded p-1 text-gray-400 opacity-75 hover:bg-red-50 hover:text-red-700 group-hover:opacity-100"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {hasMore && (
              <div className="pt-2 text-center">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadList(notifications.length)}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
                >
                  {loadingMore ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Loading...</span>
                    </>
                  ) : (
                    <span>Load older notifications</span>
                  )}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
