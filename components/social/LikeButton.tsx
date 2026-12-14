import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Heart, Loader2, LogIn, RefreshCw, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  getRepositoryLikeCount,
  getRepositoryLikeStatus,
  likeRepository,
  unlikeRepository,
  type LikeActionResult,
} from '../../services/interactionService';
import { formatCompactNumber } from '../../types/hub';

export type LikeButtonSize = 'sm' | 'md' | 'lg';

export interface LikeButtonProps {
  repositoryId: string;
  initialLikesCount?: number;
  initialLiked?: boolean;
  skipInitialFetch?: boolean;
  externalLoading?: boolean;
  size?: LikeButtonSize;
  showLabel?: boolean;
  popoverAlign?: 'left' | 'right';
  redirectPath?: string;
  onNavigate?: (path: string) => void;
  onLikeChange?: (liked: boolean, likesCount: number) => void;
  className?: string;
}

export function normalizeSafeLikeCount(value?: number | null): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

export function computeOptimisticLikeState(
  currentLiked: boolean,
  currentCount: number
): { liked: boolean; likesCount: number } {
  const safeCount = normalizeSafeLikeCount(currentCount);
  if (currentLiked) {
    return {
      liked: false,
      likesCount: Math.max(0, safeCount - 1),
    };
  }
  return {
    liked: true,
    likesCount: safeCount + 1,
  };
}

export function buildLikeAuthRedirectUrl(redirectPath?: string): string {
  const fallback =
    typeof window !== 'undefined'
      ? `${window.location.pathname}${window.location.search}`
      : '/';
  const raw = (redirectPath || fallback).trim();
  const safeRedirect = raw.startsWith('/') && !raw.startsWith('//') && raw !== '/login' ? raw : '/';
  return `/login?redirect=${encodeURIComponent(safeRedirect)}`;
}

export function formatLikeButtonAriaLabel(
  liked: boolean,
  count: number,
  isBusy = false
): string {
  const safeCount = normalizeSafeLikeCount(count);
  const countText = `${safeCount} ${safeCount === 1 ? 'like' : 'likes'}`;
  const actionText = liked ? 'Unlike repository' : 'Like repository';
  return isBusy ? `${actionText}, updating (${countText})` : `${actionText} (${countText})`;
}

export interface LikeToggleExecutorInput {
  repositoryId: string;
  currentLiked: boolean;
  currentCount: number;
  isAlreadyInFlight: boolean;
  applyOptimistic: (nextLiked: boolean, nextCount: number) => void;
  commitServerResult: (nextLiked: boolean, nextCount: number) => void;
  rollbackState: (prevLiked: boolean, prevCount: number, friendlyMessage: string) => void;
  performLike: (repositoryId: string) => Promise<LikeActionResult>;
  performUnlike: (repositoryId: string) => Promise<LikeActionResult>;
  isStillValid?: () => boolean;
}

export async function executeOptimisticLikeToggle(
  input: LikeToggleExecutorInput
): Promise<{ executed: boolean; succeeded: boolean; liked: boolean; likesCount: number }> {
  if (input.isAlreadyInFlight) {
    return {
      executed: false,
      succeeded: false,
      liked: input.currentLiked,
      likesCount: normalizeSafeLikeCount(input.currentCount),
    };
  }

  const prevLiked = input.currentLiked;
  const prevCount = normalizeSafeLikeCount(input.currentCount);
  const optimistic = computeOptimisticLikeState(prevLiked, prevCount);

  input.applyOptimistic(optimistic.liked, optimistic.likesCount);

  try {
    const result = prevLiked
      ? await input.performUnlike(input.repositoryId)
      : await input.performLike(input.repositoryId);

    if (input.isStillValid && !input.isStillValid()) {
      return {
        executed: true,
        succeeded: true,
        liked: result.liked,
        likesCount: normalizeSafeLikeCount(result.likesCount),
      };
    }

    const finalCount = normalizeSafeLikeCount(result.likesCount);
    input.commitServerResult(result.liked, finalCount);
    return {
      executed: true,
      succeeded: true,
      liked: result.liked,
      likesCount: finalCount,
    };
  } catch {
    if (!input.isStillValid || input.isStillValid()) {
      const actionVerb = prevLiked ? 'remove your like' : 'save your like';
      input.rollbackState(
        prevLiked,
        prevCount,
        `Could not ${actionVerb} right now. Please try again.`
      );
    }
    return {
      executed: true,
      succeeded: false,
      liked: prevLiked,
      likesCount: prevCount,
    };
  }
}

const SIZE_CLASSES: Record<
  LikeButtonSize,
  { button: string; icon: string; count: string; label: string }
> = {
  sm: {
    button: 'min-h-[34px] rounded-lg px-2.5 py-1 text-xs gap-1.5',
    icon: 'h-3.5 w-3.5',
    count: 'text-xs',
    label: 'text-xs',
  },
  md: {
    button: 'min-h-[40px] rounded-lg px-3.5 py-1.5 text-sm gap-2',
    icon: 'h-4 w-4',
    count: 'text-sm',
    label: 'text-sm',
  },
  lg: {
    button: 'min-h-[44px] rounded-xl px-4 py-2 text-sm gap-2',
    icon: 'h-4 w-4',
    count: 'text-sm',
    label: 'text-sm',
  },
};

export const LikeButton: React.FC<LikeButtonProps> = ({
  repositoryId,
  initialLikesCount = 0,
  initialLiked = false,
  skipInitialFetch = false,
  externalLoading = false,
  size = 'md',
  showLabel = false,
  popoverAlign = 'right',
  redirectPath,
  onNavigate,
  onLikeChange,
  className = '',
}) => {
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const userId = user?.id ?? null;

  const [liked, setLiked] = useState<boolean>(initialLiked);
  const [likesCount, setLikesCount] = useState<number>(() =>
    normalizeSafeLikeCount(initialLikesCount)
  );
  const [statusLoading, setStatusLoading] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [popping, setPopping] = useState<boolean>(false);
  const [guestPromptOpen, setGuestPromptOpen] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorType, setErrorType] = useState<'load' | 'toggle' | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState<string>('');

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const fetchEpochRef = useRef(0);
  const sessionKeyRef = useRef(`${repositoryId}:${userId ?? 'anon'}`);
  const popTimerRef = useRef<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (popTimerRef.current !== null) {
        window.clearTimeout(popTimerRef.current);
      }
    };
  }, []);

  // Reset transient feedback and track session/repository identity
  useEffect(() => {
    sessionKeyRef.current = `${repositoryId}:${userId ?? 'anon'}`;
    inFlightRef.current = false;
    setSubmitting(false);
    setGuestPromptOpen(false);
    setErrorMessage(null);
    setErrorType(null);
    setStatusAnnouncement('');
  }, [repositoryId, userId]);

  // Sync parent-provided hydrated props when no local mutation is in flight
  useEffect(() => {
    if (inFlightRef.current) return;
    setLiked(Boolean(initialLiked));
  }, [initialLiked, repositoryId]);

  useEffect(() => {
    if (inFlightRef.current) return;
    setLikesCount(normalizeSafeLikeCount(initialLikesCount));
  }, [initialLikesCount, repositoryId]);

  const loadLikeStatus = useCallback(async () => {
    if (!repositoryId) return;
    const epoch = ++fetchEpochRef.current;
    const expectedKey = sessionKeyRef.current;

    setStatusLoading(true);
    setErrorMessage(null);
    setErrorType(null);

    try {
      if (userId) {
        const statusMap = await getRepositoryLikeStatus([repositoryId]);
        if (!mountedRef.current || fetchEpochRef.current !== epoch || sessionKeyRef.current !== expectedKey) {
          return;
        }
        const entry = statusMap[repositoryId];
        if (entry) {
          setLiked(entry.liked);
          setLikesCount(normalizeSafeLikeCount(entry.likesCount));
        }
      } else {
        const count = await getRepositoryLikeCount(repositoryId);
        if (!mountedRef.current || fetchEpochRef.current !== epoch || sessionKeyRef.current !== expectedKey) {
          return;
        }
        setLiked(false);
        setLikesCount(normalizeSafeLikeCount(count));
      }
    } catch {
      if (!mountedRef.current || fetchEpochRef.current !== epoch || sessionKeyRef.current !== expectedKey) {
        return;
      }
      setErrorType('load');
      setErrorMessage('Unable to refresh likes right now.');
    } finally {
      if (mountedRef.current && fetchEpochRef.current === epoch) {
        setStatusLoading(false);
      }
    }
  }, [repositoryId, userId]);

  useEffect(() => {
    if (skipInitialFetch || authLoading || !repositoryId) return;
    void loadLikeStatus();
  }, [skipInitialFetch, authLoading, repositoryId, loadLikeStatus]);

  // Close guest/error popover on Escape or outside click
  useEffect(() => {
    if (!guestPromptOpen && !errorMessage) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setGuestPromptOpen(false);
        setErrorMessage(null);
        setErrorType(null);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setGuestPromptOpen(false);
        setErrorMessage(null);
        setErrorType(null);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [guestPromptOpen, errorMessage]);

  const triggerPopAnimation = () => {
    if (popTimerRef.current !== null) {
      window.clearTimeout(popTimerRef.current);
    }
    setPopping(true);
    popTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) {
        setPopping(false);
      }
    }, 180);
  };

  const navigateToLogin = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const loginUrl = buildLikeAuthRedirectUrl(redirectPath);
    setGuestPromptOpen(false);
    if (onNavigate) {
      e?.preventDefault();
      onNavigate(loginUrl);
      return;
    }
    window.location.assign(loginUrl);
  };

  const handleToggle = async (event?: React.MouseEvent) => {
    event?.stopPropagation();
    if (authLoading || !repositoryId) return;

    if (!isAuthenticated || !userId) {
      setErrorMessage(null);
      setErrorType(null);
      setGuestPromptOpen((prev) => !prev);
      setStatusAnnouncement('Sign in required to like this repository.');
      return;
    }

    if (inFlightRef.current) {
      return;
    }

    const activeSessionKey = `${repositoryId}:${userId}`;
    inFlightRef.current = true;
    fetchEpochRef.current += 1;
    setSubmitting(true);
    setGuestPromptOpen(false);
    setErrorMessage(null);
    setErrorType(null);

    await executeOptimisticLikeToggle({
      repositoryId,
      currentLiked: liked,
      currentCount: likesCount,
      isAlreadyInFlight: false,
      performLike: (id) => likeRepository(id),
      performUnlike: (id) => unlikeRepository(id),
      isStillValid: () => mountedRef.current && sessionKeyRef.current === activeSessionKey,
      applyOptimistic: (nextLiked, nextCount) => {
        setLiked(nextLiked);
        setLikesCount(nextCount);
        if (nextLiked) {
          triggerPopAnimation();
        }
        onLikeChange?.(nextLiked, nextCount);
      },
      commitServerResult: (nextLiked, nextCount) => {
        setLiked(nextLiked);
        setLikesCount(nextCount);
        setStatusAnnouncement(nextLiked ? 'Liked repository.' : 'Removed like.');
        onLikeChange?.(nextLiked, nextCount);
      },
      rollbackState: (prevLiked, prevCount, friendlyMessage) => {
        setLiked(prevLiked);
        setLikesCount(prevCount);
        setErrorType('toggle');
        setErrorMessage(friendlyMessage);
        setStatusAnnouncement(friendlyMessage);
        onLikeChange?.(prevLiked, prevCount);
      },
    });

    if (mountedRef.current && sessionKeyRef.current === activeSessionKey) {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const handleRetry = (event: React.MouseEvent) => {
    event.stopPropagation();
    if (errorType === 'load') {
      void loadLikeStatus();
      return;
    }
    void handleToggle();
  };

  const sizeStyles = SIZE_CLASSES[size];
  const isBusy = submitting || statusLoading || externalLoading;
  const formattedCount =
    likesCount >= 1000 ? formatCompactNumber(likesCount) : String(likesCount);
  const popoverPositionClass = popoverAlign === 'left' ? 'left-0' : 'right-0';
  const loginHref = buildLikeAuthRedirectUrl(redirectPath);

  return (
    <div ref={containerRef} className={`relative inline-flex items-center ${className}`}>
      <button
        type="button"
        onClick={handleToggle}
        disabled={submitting || authLoading}
        aria-pressed={liked}
        aria-busy={isBusy}
        aria-label={formatLikeButtonAriaLabel(liked, likesCount, submitting)}
        title={`${likesCount.toLocaleString()} ${likesCount === 1 ? 'like' : 'likes'}`}
        className={`inline-flex items-center justify-center border font-medium whitespace-nowrap shrink-0 transition-colors duration-150 active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600 disabled:cursor-wait disabled:opacity-75 ${sizeStyles.button} ${
          liked
            ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100/80 dark:border-rose-800/80 dark:bg-rose-950/60 dark:text-rose-300 dark:hover:bg-rose-900/60'
            : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50 hover:text-gray-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-slate-600 dark:hover:bg-slate-800 dark:hover:text-white'
        }`}
      >
        {statusLoading || externalLoading ? (
          <Loader2
            aria-hidden="true"
            className={`${sizeStyles.icon} animate-spin text-gray-400 dark:text-slate-400`}
          />
        ) : (
          <Heart
            aria-hidden="true"
            className={`${sizeStyles.icon} transition-transform duration-150 motion-reduce:transition-none ${
              popping ? 'scale-125' : 'scale-100'
            } ${
              liked
                ? 'fill-rose-600 text-rose-600 dark:fill-rose-400 dark:text-rose-400'
                : 'text-gray-500 dark:text-slate-400'
            }`}
          />
        )}

        {showLabel && (
          <span className={`${sizeStyles.label} font-semibold`}>
            {liked ? 'Liked' : 'Like'}
          </span>
        )}

        <span
          className={`${sizeStyles.count} font-semibold tabular-nums ${
            liked ? 'text-rose-700 dark:text-rose-300' : 'text-gray-800 dark:text-slate-100'
          }`}
        >
          {formattedCount}
        </span>
      </button>

      <span className="sr-only" aria-live="polite">
        {statusAnnouncement}
      </span>

      {guestPromptOpen && (
        <div
          role="status"
          onClick={(e) => e.stopPropagation()}
          className={`absolute top-full z-30 mt-2 w-64 rounded-xl border border-gray-200 bg-white p-3.5 text-left shadow-lg dark:border-slate-700 dark:bg-slate-900 ${popoverPositionClass}`}
        >
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-semibold text-gray-900 dark:text-slate-100">
              Sign in to like this repository
            </p>
            <button
              type="button"
              onClick={() => setGuestPromptOpen(false)}
              aria-label="Dismiss sign-in prompt"
              className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-gray-600 dark:text-slate-300">
            Save repositories you appreciate and return directly to this page after signing in.
          </p>
          <div className="mt-2.5 flex items-center gap-2">
            <a
              href={loginHref}
              onClick={navigateToLogin}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>Sign in</span>
            </a>
            <button
              type="button"
              onClick={() => setGuestPromptOpen(false)}
              className="min-h-[34px] rounded-lg px-2.5 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Not now
            </button>
          </div>
        </div>
      )}

      {errorMessage && !guestPromptOpen && (
        <div
          role="alert"
          onClick={(e) => e.stopPropagation()}
          className={`absolute top-full z-30 mt-2 w-64 rounded-xl border border-red-200 bg-white p-3.5 text-left shadow-lg dark:border-red-900/60 dark:bg-slate-900 ${popoverPositionClass}`}
        >
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-medium leading-relaxed text-red-700 dark:text-red-300">
              {errorMessage}
            </p>
            <button
              type="button"
              onClick={() => {
                setErrorMessage(null);
                setErrorType(null);
              }}
              aria-label="Dismiss error"
              className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="mt-2.5 flex items-center gap-2">
            <button
              type="button"
              onClick={handleRetry}
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100 dark:border-red-800 dark:bg-red-950/60 dark:text-red-300 dark:hover:bg-red-900/60"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Retry</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
