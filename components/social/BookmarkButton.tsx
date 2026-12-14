import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bookmark, Check, Loader2, LogIn, RefreshCw, StickyNote, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  MAX_BOOKMARK_NOTES_LENGTH,
  bookmarkRepository,
  isRepositoryBookmarkedByUser,
  unbookmarkRepository,
  updateBookmarkNotes,
} from '../../services/interactionService';
import type { BookmarkRow } from '../../types/database';

export type BookmarkButtonSize = 'sm' | 'md' | 'lg';

export interface BookmarkButtonProps {
  repositoryId: string;
  initialBookmarked?: boolean;
  skipInitialFetch?: boolean;
  externalLoading?: boolean;
  size?: BookmarkButtonSize;
  showLabel?: boolean;
  allowNoteQuickEdit?: boolean;
  popoverAlign?: 'left' | 'right';
  redirectPath?: string;
  onNavigate?: (path: string) => void;
  onBookmarkChange?: (bookmarked: boolean, bookmark?: BookmarkRow | null) => void;
  className?: string;
}

function buildAuthRedirectUrl(redirectPath?: string): string {
  const fallback =
    typeof window !== 'undefined'
      ? `${window.location.pathname}${window.location.search}`
      : '/';
  const raw = (redirectPath || fallback).trim();
  const safeRedirect = raw.startsWith('/') && !raw.startsWith('//') && raw !== '/login' ? raw : '/';
  return `/login?redirect=${encodeURIComponent(safeRedirect)}`;
}

const SIZE_CLASSES: Record<
  BookmarkButtonSize,
  { button: string; icon: string; label: string }
> = {
  sm: {
    button: 'min-h-[34px] rounded-lg px-2.5 py-1 text-xs gap-1.5',
    icon: 'h-3.5 w-3.5',
    label: 'text-xs',
  },
  md: {
    button: 'min-h-[40px] rounded-lg px-3.5 py-1.5 text-sm gap-2',
    icon: 'h-4 w-4',
    label: 'text-sm',
  },
  lg: {
    button: 'min-h-[44px] rounded-xl px-4 py-2 text-sm gap-2',
    icon: 'h-4 w-4',
    label: 'text-sm',
  },
};

export const BookmarkButton: React.FC<BookmarkButtonProps> = ({
  repositoryId,
  initialBookmarked = false,
  skipInitialFetch = false,
  externalLoading = false,
  size = 'md',
  showLabel = false,
  allowNoteQuickEdit = false,
  popoverAlign = 'right',
  redirectPath,
  onNavigate,
  onBookmarkChange,
  className = '',
}) => {
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const userId = user?.id ?? null;

  const [bookmarked, setBookmarked] = useState<boolean>(initialBookmarked);
  const [bookmarkRecord, setBookmarkRecord] = useState<BookmarkRow | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [guestPromptOpen, setGuestPromptOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteSavedToast, setNoteSavedToast] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorType, setErrorType] = useState<'load' | 'toggle' | 'note' | null>(null);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const fetchEpochRef = useRef(0);
  const sessionKeyRef = useRef(`${repositoryId}:${userId ?? 'anon'}`);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    sessionKeyRef.current = `${repositoryId}:${userId ?? 'anon'}`;
    inFlightRef.current = false;
    setSubmitting(false);
    setGuestPromptOpen(false);
    setNoteOpen(false);
    setErrorMessage(null);
    setErrorType(null);
  }, [repositoryId, userId]);

  useEffect(() => {
    if (inFlightRef.current) return;
    setBookmarked(Boolean(initialBookmarked));
  }, [initialBookmarked, repositoryId]);

  const loadBookmarkStatus = useCallback(async () => {
    if (!repositoryId || !userId) {
      setBookmarked(false);
      setBookmarkRecord(null);
      return;
    }
    const epoch = ++fetchEpochRef.current;
    const expectedKey = sessionKeyRef.current;
    setStatusLoading(true);
    try {
      const saved = await isRepositoryBookmarkedByUser(repositoryId);
      if (!mountedRef.current || fetchEpochRef.current !== epoch || sessionKeyRef.current !== expectedKey) {
        return;
      }
      setBookmarked(saved);
    } catch {
      if (!mountedRef.current || fetchEpochRef.current !== epoch || sessionKeyRef.current !== expectedKey) {
        return;
      }
      setErrorType('load');
      setErrorMessage('Unable to refresh bookmark status.');
    } finally {
      if (mountedRef.current && fetchEpochRef.current === epoch) {
        setStatusLoading(false);
      }
    }
  }, [repositoryId, userId]);

  useEffect(() => {
    if (skipInitialFetch || authLoading || !repositoryId) return;
    void loadBookmarkStatus();
  }, [skipInitialFetch, authLoading, repositoryId, loadBookmarkStatus]);

  useEffect(() => {
    if (!guestPromptOpen && !errorMessage && !noteOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setGuestPromptOpen(false);
        setNoteOpen(false);
        setErrorMessage(null);
        setErrorType(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setGuestPromptOpen(false);
        setNoteOpen(false);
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
  }, [guestPromptOpen, errorMessage, noteOpen]);

  const navigateToLogin = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const loginUrl = buildAuthRedirectUrl(redirectPath);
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
      return;
    }

    if (inFlightRef.current) return;

    const activeKey = `${repositoryId}:${userId}`;
    const prevBookmarked = bookmarked;
    inFlightRef.current = true;
    fetchEpochRef.current += 1;
    setSubmitting(true);
    setGuestPromptOpen(false);
    setErrorMessage(null);
    setErrorType(null);

    // Optimistic state update
    setBookmarked(!prevBookmarked);
    if (prevBookmarked) {
      setNoteOpen(false);
    }

    try {
      const result = prevBookmarked
        ? await unbookmarkRepository(repositoryId)
        : await bookmarkRepository(repositoryId);

      if (!mountedRef.current || sessionKeyRef.current !== activeKey) return;

      setBookmarked(result.bookmarked);
      setBookmarkRecord(result.bookmark ?? null);
      if (result.bookmark?.notes) {
        setNoteDraft(result.bookmark.notes);
      } else if (!result.bookmarked) {
        setNoteDraft('');
      }
      onBookmarkChange?.(result.bookmarked, result.bookmark ?? null);
    } catch {
      if (!mountedRef.current || sessionKeyRef.current !== activeKey) return;
      setBookmarked(prevBookmarked);
      setErrorType('toggle');
      setErrorMessage(
        prevBookmarked
          ? 'Could not remove bookmark right now. Please try again.'
          : 'Could not save bookmark right now. Please try again.'
      );
    } finally {
      if (mountedRef.current && sessionKeyRef.current === activeKey) {
        inFlightRef.current = false;
        setSubmitting(false);
      }
    }
  };

  const handleSaveNote = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!userId || !repositoryId || noteSaving) return;

    setNoteSaving(true);
    setErrorMessage(null);
    setErrorType(null);
    try {
      let activeRecord = bookmarkRecord;
      if (!activeRecord) {
        const res = await bookmarkRepository(repositoryId, noteDraft);
        activeRecord = res.bookmark ?? null;
        if (activeRecord && activeRecord.notes !== noteDraft.trim()) {
          activeRecord = await updateBookmarkNotes(activeRecord.id, noteDraft);
        }
      } else {
        activeRecord = await updateBookmarkNotes(activeRecord.id, noteDraft);
      }

      if (!mountedRef.current) return;
      setBookmarked(true);
      setBookmarkRecord(activeRecord);
      setNoteDraft(activeRecord?.notes ?? '');
      setNoteSavedToast(true);
      window.setTimeout(() => {
        if (mountedRef.current) {
          setNoteSavedToast(false);
          setNoteOpen(false);
        }
      }, 900);
      onBookmarkChange?.(true, activeRecord);
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorType('note');
      setErrorMessage(err instanceof Error ? err.message : 'Unable to save bookmark note.');
    } finally {
      if (mountedRef.current) {
        setNoteSaving(false);
      }
    }
  };

  const sizeStyles = SIZE_CLASSES[size];
  const isBusy = submitting || statusLoading || externalLoading;
  const popoverPositionClass = popoverAlign === 'left' ? 'left-0' : 'right-0';
  const loginHref = buildAuthRedirectUrl(redirectPath);

  return (
    <div ref={containerRef} className={`relative inline-flex items-center gap-1.5 ${className}`}>
      <button
        type="button"
        onClick={handleToggle}
        disabled={submitting || authLoading}
        aria-pressed={bookmarked}
        aria-busy={isBusy}
        aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark repository'}
        title={bookmarked ? 'Saved to Bookmarks' : 'Save to Bookmarks'}
        className={`inline-flex items-center justify-center border font-medium whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600 disabled:cursor-wait disabled:opacity-75 ${sizeStyles.button} ${
          bookmarked
            ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100/80'
            : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50 hover:text-gray-900'
        }`}
      >
        {statusLoading || externalLoading ? (
          <Loader2 aria-hidden="true" className={`${sizeStyles.icon} animate-spin text-gray-400`} />
        ) : (
          <Bookmark
            aria-hidden="true"
            className={`${sizeStyles.icon} ${
              bookmarked ? 'fill-amber-500 text-amber-600' : 'text-gray-500'
            }`}
          />
        )}

        {showLabel && (
          <span className={`${sizeStyles.label} font-semibold`}>
            {bookmarked ? 'Saved' : 'Save'}
          </span>
        )}
      </button>

      {allowNoteQuickEdit && isAuthenticated && bookmarked && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setErrorMessage(null);
            setNoteOpen((prev) => !prev);
          }}
          aria-expanded={noteOpen}
          title="Edit bookmark note"
          className={`inline-flex items-center justify-center border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 hover:text-gray-900 whitespace-nowrap shrink-0 ${sizeStyles.button}`}
        >
          <StickyNote className={sizeStyles.icon} />
          <span className="hidden sm:inline text-xs font-medium">Note</span>
        </button>
      )}

      {noteOpen && allowNoteQuickEdit && (
        <form
          onSubmit={handleSaveNote}
          onClick={(e) => e.stopPropagation()}
          className={`absolute top-full z-30 mt-2 w-72 rounded-xl border border-gray-200 bg-white p-3.5 text-left shadow-lg ${popoverPositionClass}`}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <label
              htmlFor={`bookmark-note-${repositoryId}`}
              className="text-xs font-semibold text-gray-900"
            >
              Bookmark Note (Private)
            </label>
            <button
              type="button"
              onClick={() => setNoteOpen(false)}
              aria-label="Close bookmark note editor"
              className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <textarea
            id={`bookmark-note-${repositoryId}`}
            rows={3}
            maxLength={MAX_BOOKMARK_NOTES_LENGTH}
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            placeholder="Why you saved this repository, usage notes, benchmark observations..."
            className="w-full rounded-lg border border-gray-300 bg-white px-2.5 py-2 text-xs text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
          />
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-[11px] text-gray-400 tabular-nums">
              {noteDraft.length}/{MAX_BOOKMARK_NOTES_LENGTH}
            </span>
            <div className="flex items-center gap-2">
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => {
                    setNoteOpen(false);
                    onNavigate('/bookmarks');
                  }}
                  className="text-xs font-medium text-indigo-700 hover:underline"
                >
                  All bookmarks
                </button>
              )}
              <button
                type="submit"
                disabled={noteSaving}
                className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-gray-900 px-3 py-1 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-60"
              >
                {noteSavedToast ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    <span>Saved</span>
                  </>
                ) : noteSaving ? (
                  <span>Saving...</span>
                ) : (
                  <span>Save note</span>
                )}
              </button>
            </div>
          </div>
        </form>
      )}

      {guestPromptOpen && (
        <div
          role="status"
          onClick={(e) => e.stopPropagation()}
          className={`absolute top-full z-30 mt-2 w-64 rounded-xl border border-gray-200 bg-white p-3.5 text-left shadow-lg ${popoverPositionClass}`}
        >
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-semibold text-gray-900">
              Sign in to bookmark repositories
            </p>
            <button
              type="button"
              onClick={() => setGuestPromptOpen(false)}
              aria-label="Dismiss sign-in prompt"
              className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-gray-600">
            Save models, datasets, and spaces with personal notes for quick access later.
          </p>
          <div className="mt-2.5 flex items-center gap-2">
            <a
              href={loginHref}
              onClick={navigateToLogin}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-800"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>Sign in</span>
            </a>
            <button
              type="button"
              onClick={() => setGuestPromptOpen(false)}
              className="min-h-[34px] rounded-lg px-2.5 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-100"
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
          className={`absolute top-full z-30 mt-2 w-64 rounded-xl border border-red-200 bg-white p-3.5 text-left shadow-lg ${popoverPositionClass}`}
        >
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-medium leading-relaxed text-red-700">{errorMessage}</p>
            <button
              type="button"
              onClick={() => {
                setErrorMessage(null);
                setErrorType(null);
              }}
              aria-label="Dismiss error"
              className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {errorType !== 'note' && (
            <div className="mt-2.5 flex items-center gap-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (errorType === 'load') {
                    void loadBookmarkStatus();
                  } else {
                    void handleToggle();
                  }
                }}
                className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
              >
                <RefreshCw className="h-3 w-3" />
                <span>Retry</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
