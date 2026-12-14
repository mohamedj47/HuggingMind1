import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BadgeCheck,
  Check,
  ChevronDown,
  CornerDownRight,
  Edit3,
  Flag,
  Loader2,
  LogIn,
  MessageSquare,
  RefreshCw,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  MAX_COMMENT_LENGTH,
  MAX_COMMENT_REPLY_DEPTH,
  createComment,
  deleteComment,
  getCommentReplies,
  getRepositoryCommentCount,
  getRepositoryComments,
  updateComment,
  type CommentWithAuthor,
} from '../../services/interactionService';
import { notifyCommentCreated } from '../../services/notificationService';
import { formatRelativeTime } from '../../types/hub';
import { ReportContentModal } from './ReportContentModal';

interface CommentsSectionProps {
  repositoryId: string;
  repositoryOwnerId: string;
  repositoryPath: string;
  onNavigate: (path: string) => void;
}

const TOP_PAGE_SIZE = 10;
const REPLIES_PAGE_SIZE = 10;

interface CommentNodeState {
  repliesLoaded: boolean;
  repliesHasMore: boolean;
  loadingReplies: boolean;
  repliesError: string | null;
}

function updateCommentInTree(
  list: CommentWithAuthor[],
  targetId: string,
  updater: (node: CommentWithAuthor) => CommentWithAuthor
): CommentWithAuthor[] {
  return list.map((item) => {
    const nextReplies = item.replies
      ? updateCommentInTree(item.replies, targetId, updater)
      : item.replies;
    const base = nextReplies !== item.replies ? { ...item, replies: nextReplies } : item;
    return base.id === targetId ? updater(base) : base;
  });
}

function appendReplyInTree(
  list: CommentWithAuthor[],
  parentId: string,
  newReply: CommentWithAuthor
): CommentWithAuthor[] {
  return list.map((item) => {
    if (item.id === parentId) {
      const existing = item.replies || [];
      if (existing.some((r) => r.id === newReply.id)) return item;
      return {
        ...item,
        replyCount: item.replyCount + 1,
        replies: [...existing, newReply],
      };
    }
    if (item.replies && item.replies.length > 0) {
      return {
        ...item,
        replies: appendReplyInTree(item.replies, parentId, newReply),
      };
    }
    return item;
  });
}

function mergeRepliesInTree(
  list: CommentWithAuthor[],
  parentId: string,
  incomingReplies: CommentWithAuthor[],
  replace: boolean
): CommentWithAuthor[] {
  return list.map((item) => {
    if (item.id === parentId) {
      const current = replace ? [] : item.replies || [];
      const seen = new Set(current.map((r) => r.id));
      const merged = [...current, ...incomingReplies.filter((r) => !seen.has(r.id))];
      return {
        ...item,
        replies: merged,
      };
    }
    if (item.replies && item.replies.length > 0) {
      return {
        ...item,
        replies: mergeRepliesInTree(item.replies, parentId, incomingReplies, replace),
      };
    }
    return item;
  });
}

function removeCommentFromTree(
  list: CommentWithAuthor[],
  targetId: string
): { next: CommentWithAuthor[]; removedSubtreeSize: number } {
  let removedCount = 0;
  const countDescendants = (c: CommentWithAuthor): number =>
    1 + (c.replies ? c.replies.reduce((sum, r) => sum + countDescendants(r), 0) : 0);

  const next: CommentWithAuthor[] = [];
  for (const item of list) {
    if (item.id === targetId) {
      removedCount += countDescendants(item);
      continue;
    }
    if (item.replies && item.replies.length > 0) {
      const childRes = removeCommentFromTree(item.replies, targetId);
      if (childRes.removedSubtreeSize > 0) {
        removedCount += childRes.removedSubtreeSize;
        const deletedDirectChild = item.replies.some((r) => r.id === targetId);
        next.push({
          ...item,
          replyCount: deletedDirectChild ? Math.max(0, item.replyCount - 1) : item.replyCount,
          replies: childRes.next,
        });
        continue;
      }
    }
    next.push(item);
  }
  return { next, removedSubtreeSize: removedCount };
}

export const CommentsSection: React.FC<CommentsSectionProps> = ({
  repositoryId,
  repositoryOwnerId,
  repositoryPath,
  onNavigate,
}) => {
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const userId = user?.id ?? null;

  const [comments, setComments] = useState<CommentWithAuthor[]>([]);
  const [topTotalCount, setTopTotalCount] = useState(0);
  const [totalAllCommentsCount, setTotalAllCommentsCount] = useState(0);
  const [hasMoreTop, setHasMoreTop] = useState(false);
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [newCommentBody, setNewCommentBody] = useState('');
  const [submittingTop, setSubmittingTop] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [replyTargetId, setReplyTargetId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState('');
  const [submittingReply, setSubmittingReply] = useState(false);

  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [reportingComment, setReportingComment] = useState<{
    id: string;
    label: string;
  } | null>(null);

  const [nodeStates, setNodeStates] = useState<Record<string, CommentNodeState>>({});

  const mountedRef = useRef(true);
  const fetchEpochRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadComments = useCallback(
    async (offset = 0) => {
      if (!repositoryId) return;
      const isLoadMore = offset > 0;
      const epoch = ++fetchEpochRef.current;

      if (isLoadMore) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setLoadError(null);
      }

      try {
        const [result, totalCountRes] = await Promise.all([
          getRepositoryComments(repositoryId, {
            limit: TOP_PAGE_SIZE,
            offset,
            sortOrder,
            includeReplies: true,
            repliesLimit: 5,
          }),
          offset === 0
            ? getRepositoryCommentCount(repositoryId).catch(() => null)
            : Promise.resolve(null),
        ]);

        if (!mountedRef.current || fetchEpochRef.current !== epoch) return;

        setComments((prev) => {
          if (!isLoadMore) return result.comments;
          const seen = new Set(prev.map((c) => c.id));
          return [...prev, ...result.comments.filter((c) => !seen.has(c.id))];
        });

        setNodeStates((prev) => {
          const next = { ...prev };
          for (const c of result.comments) {
            const loadedRepliesCount = c.replies?.length ?? 0;
            next[c.id] = {
              repliesLoaded: c.replyCount <= loadedRepliesCount,
              repliesHasMore: c.replyCount > loadedRepliesCount,
              loadingReplies: false,
              repliesError: null,
            };
          }
          return next;
        });

        setTopTotalCount(result.totalCount);
        setHasMoreTop(result.hasMore);
        if (typeof totalCountRes === 'number') {
          setTotalAllCommentsCount(totalCountRes);
        } else if (offset === 0) {
          setTotalAllCommentsCount(result.totalCount);
        }
      } catch (err) {
        if (!mountedRef.current || fetchEpochRef.current !== epoch) return;
        setLoadError(err instanceof Error ? err.message : 'Unable to load discussion comments.');
      } finally {
        if (mountedRef.current && fetchEpochRef.current === epoch) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [repositoryId, sortOrder]
  );

  useEffect(() => {
    void loadComments(0);
  }, [loadComments]);

  const handleCreateTopComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated || !userId) {
      onNavigate(`/login?redirect=${encodeURIComponent(repositoryPath)}`);
      return;
    }
    if (submittingTop) return;

    const trimmed = newCommentBody.trim();
    if (!trimmed) {
      setActionError('Please enter a comment before posting.');
      return;
    }

    setSubmittingTop(true);
    setActionError(null);
    try {
      const created = await createComment(repositoryId, trimmed, null);
      if (!mountedRef.current) return;

      setNewCommentBody('');
      setComments((prev) => (sortOrder === 'desc' ? [created, ...prev] : [...prev, created]));
      setTopTotalCount((c) => c + 1);
      setTotalAllCommentsCount((c) => c + 1);
      setNodeStates((prev) => ({
        ...prev,
        [created.id]: {
          repliesLoaded: true,
          repliesHasMore: false,
          loadingReplies: false,
          repliesError: null,
        },
      }));

      void notifyCommentCreated({
        repositoryId,
        commentId: created.id,
        parentId: null,
        actorId: userId,
        body: created.body,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setActionError(err instanceof Error ? err.message : 'Unable to post comment.');
    } finally {
      if (mountedRef.current) {
        setSubmittingTop(false);
      }
    }
  };

  const handleLoadReplies = async (parentComment: CommentWithAuthor, append = false) => {
    const existingReplies = parentComment.replies || [];
    const offset = append ? existingReplies.length : 0;

    setNodeStates((prev) => ({
      ...prev,
      [parentComment.id]: {
        ...(prev[parentComment.id] || {
          repliesLoaded: false,
          repliesHasMore: false,
          loadingReplies: false,
          repliesError: null,
        }),
        loadingReplies: true,
        repliesError: null,
      },
    }));

    try {
      const res = await getCommentReplies(parentComment.id, {
        limit: REPLIES_PAGE_SIZE,
        offset,
        sortOrder: 'asc',
      });
      if (!mountedRef.current) return;

      setComments((prev) => mergeRepliesInTree(prev, parentComment.id, res.comments, !append));
      setNodeStates((prev) => ({
        ...prev,
        [parentComment.id]: {
          repliesLoaded: true,
          repliesHasMore: res.hasMore,
          loadingReplies: false,
          repliesError: null,
        },
      }));
    } catch (err) {
      if (!mountedRef.current) return;
      setNodeStates((prev) => ({
        ...prev,
        [parentComment.id]: {
          ...(prev[parentComment.id] || {
            repliesLoaded: false,
            repliesHasMore: false,
            loadingReplies: false,
            repliesError: null,
          }),
          loadingReplies: false,
          repliesError: err instanceof Error ? err.message : 'Unable to load replies.',
        },
      }));
    }
  };

  const handleCreateReply = async (e: React.FormEvent, parentId: string, parentDepth: number) => {
    e.preventDefault();
    if (!isAuthenticated || !userId) {
      onNavigate(`/login?redirect=${encodeURIComponent(repositoryPath)}`);
      return;
    }
    if (submittingReply) return;

    if (parentDepth >= MAX_COMMENT_REPLY_DEPTH) {
      setActionError(
        `Comment reply nesting exceeds maximum allowed depth (${MAX_COMMENT_REPLY_DEPTH} levels).`
      );
      return;
    }

    const trimmed = replyDraft.trim();
    if (!trimmed) {
      setActionError('Please enter a reply before posting.');
      return;
    }

    setSubmittingReply(true);
    setActionError(null);
    try {
      const created = await createComment(repositoryId, trimmed, parentId);
      if (!mountedRef.current) return;

      setReplyDraft('');
      setReplyTargetId(null);
      setComments((prev) => appendReplyInTree(prev, parentId, created));
      setTotalAllCommentsCount((c) => c + 1);
      setNodeStates((prev) => ({
        ...prev,
        [parentId]: {
          ...(prev[parentId] || {
            repliesLoaded: true,
            repliesHasMore: false,
            loadingReplies: false,
            repliesError: null,
          }),
          repliesLoaded: true,
        },
        [created.id]: {
          repliesLoaded: true,
          repliesHasMore: false,
          loadingReplies: false,
          repliesError: null,
        },
      }));

      void notifyCommentCreated({
        repositoryId,
        commentId: created.id,
        parentId,
        actorId: userId,
        body: created.body,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setActionError(err instanceof Error ? err.message : 'Unable to post reply.');
    } finally {
      if (mountedRef.current) {
        setSubmittingReply(false);
      }
    }
  };

  const handleSaveEdit = async (e: React.FormEvent, commentId: string) => {
    e.preventDefault();
    if (savingEdit) return;
    const trimmed = editDraft.trim();
    if (!trimmed) {
      setActionError('Comment cannot be empty.');
      return;
    }

    setSavingEdit(true);
    setActionError(null);
    try {
      const updated = await updateComment(commentId, trimmed);
      if (!mountedRef.current) return;

      setComments((prev) =>
        updateCommentInTree(prev, commentId, (node) => ({
          ...node,
          body: updated.body,
          is_edited: true,
          updated_at: updated.updated_at,
        }))
      );
      setEditingCommentId(null);
      setEditDraft('');
    } catch (err) {
      if (!mountedRef.current) return;
      setActionError(err instanceof Error ? err.message : 'Unable to update comment.');
    } finally {
      if (mountedRef.current) {
        setSavingEdit(false);
      }
    }
  };

  const handleDeleteComment = async (comment: CommentWithAuthor, isTopLevel: boolean) => {
    if (deletingId) return;
    setDeletingId(comment.id);
    setActionError(null);
    try {
      await deleteComment(comment.id);
      if (!mountedRef.current) return;

      setComments((prev) => {
        const res = removeCommentFromTree(prev, comment.id);
        setTotalAllCommentsCount((count) => Math.max(0, count - res.removedSubtreeSize));
        return res.next;
      });
      if (isTopLevel) {
        setTopTotalCount((c) => Math.max(0, c - 1));
      }
      setConfirmDeleteId(null);
    } catch (err) {
      if (!mountedRef.current) return;
      setActionError(err instanceof Error ? err.message : 'Unable to delete comment.');
    } finally {
      if (mountedRef.current) {
        setDeletingId(null);
      }
    }
  };

  const renderCommentNode = (comment: CommentWithAuthor, depth: number) => {
    const authorName = comment.author?.full_name || comment.author?.username || 'Member';
    const authorUsername = comment.author?.username || 'member';
    const initials = authorName.slice(0, 2).toUpperCase();
    const isAuthor = Boolean(userId && userId === comment.author_id);
    const isRepoOwner = Boolean(userId && userId === repositoryOwnerId);
    const canDelete = isAuthor || isRepoOwner;
    const canReply = depth < MAX_COMMENT_REPLY_DEPTH;
    const nodeState = nodeStates[comment.id];
    const loadedReplies = comment.replies || [];
    const remainingToLoad = Math.max(0, comment.replyCount - loadedReplies.length);

    return (
      <div
        key={comment.id}
        className={depth > 0 ? 'mt-3 border-l border-gray-200 pl-3.5 sm:pl-4' : ''}
      >
        <article className="rounded-xl border border-gray-200 bg-white p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <button
                type="button"
                onClick={() => onNavigate(`/profile/${encodeURIComponent(authorUsername)}`)}
                className="shrink-0 rounded-lg focus-visible:outline-2 focus-visible:outline-gray-900"
              >
                {comment.author?.avatar_url ? (
                  <img
                    src={comment.author.avatar_url}
                    alt={authorName}
                    referrerPolicy="no-referrer"
                    className="h-8 w-8 rounded-lg object-cover border border-gray-200"
                  />
                ) : (
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gray-900 text-xs font-bold text-amber-400">
                    {initials}
                  </span>
                )}
              </button>

              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onNavigate(`/profile/${encodeURIComponent(authorUsername)}`)}
                    className="truncate text-sm font-semibold text-gray-900 hover:underline"
                  >
                    {authorName}
                  </button>
                  {comment.author?.is_verified && (
                    <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
                  )}
                  <span className="font-mono text-xs text-gray-500">@{authorUsername}</span>
                  {comment.author_id === repositoryOwnerId && (
                    <>
                      <span aria-hidden="true" className="text-gray-300">·</span>
                      <span className="text-[11px] font-semibold text-indigo-700">Author</span>
                    </>
                  )}
                </div>
                <p className="text-xs text-gray-500 tabular-nums">
                  <span>{formatRelativeTime(comment.created_at)}</span>
                  {comment.is_edited && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span className="italic text-gray-400">edited</span>
                    </>
                  )}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {isAuthor && editingCommentId !== comment.id && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingCommentId(comment.id);
                    setEditDraft(comment.body);
                    setConfirmDeleteId(null);
                    setActionError(null);
                  }}
                  aria-label="Edit comment"
                  className="inline-flex min-h-[30px] items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Edit</span>
                </button>
              )}

              {canDelete && confirmDeleteId !== comment.id && (
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDeleteId(comment.id);
                    setEditingCommentId(null);
                    setActionError(null);
                  }}
                  aria-label="Delete comment"
                  className="inline-flex min-h-[30px] items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-red-600 hover:bg-red-50 hover:text-red-800"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Delete</span>
                </button>
              )}

              {!isAuthor && (
                <button
                  type="button"
                  onClick={() =>
                    setReportingComment({
                      id: comment.id,
                      label: `Comment by @${authorUsername}`,
                    })
                  }
                  aria-label={`Report comment by @${authorUsername}`}
                  className="inline-flex min-h-[30px] items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-gray-500 hover:bg-red-50 hover:text-red-700"
                >
                  <Flag className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Report</span>
                </button>
              )}
            </div>
          </div>

          {confirmDeleteId === comment.id && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              <span className="font-medium">Delete this comment and its replies?</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={deletingId === comment.id}
                  onClick={() => void handleDeleteComment(comment, depth === 0)}
                  className="inline-flex min-h-[28px] items-center gap-1 rounded-md bg-red-600 px-2.5 py-1 font-semibold text-white hover:bg-red-700 disabled:opacity-60"
                >
                  {deletingId === comment.id ? 'Deleting...' : 'Confirm delete'}
                </button>
                <button
                  type="button"
                  disabled={deletingId === comment.id}
                  onClick={() => setConfirmDeleteId(null)}
                  className="min-h-[28px] rounded-md px-2 py-1 font-medium text-gray-700 hover:bg-white"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {editingCommentId === comment.id ? (
            <form onSubmit={(e) => void handleSaveEdit(e, comment.id)} className="mt-3 space-y-2">
              <textarea
                rows={3}
                maxLength={MAX_COMMENT_LENGTH}
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                aria-label="Edit comment text"
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              />
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-gray-400 tabular-nums">
                  {editDraft.length}/{MAX_COMMENT_LENGTH}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={savingEdit}
                    onClick={() => {
                      setEditingCommentId(null);
                      setEditDraft('');
                    }}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>Cancel</span>
                  </button>
                  <button
                    type="submit"
                    disabled={savingEdit || !editDraft.trim()}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-60"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>{savingEdit ? 'Saving...' : 'Save changes'}</span>
                  </button>
                </div>
              </div>
            </form>
          ) : (
            <p className="mt-2.5 text-sm leading-relaxed text-gray-800 whitespace-pre-wrap break-words">
              {comment.body}
            </p>
          )}

          {/* Footer actions */}
          <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
            {canReply ? (
              <button
                type="button"
                onClick={() => {
                  if (!isAuthenticated) {
                    onNavigate(`/login?redirect=${encodeURIComponent(repositoryPath)}`);
                    return;
                  }
                  setReplyTargetId((prev) => (prev === comment.id ? null : comment.id));
                  setReplyDraft('');
                  setActionError(null);
                }}
                className="inline-flex items-center gap-1 font-medium text-gray-600 hover:text-gray-950"
              >
                <CornerDownRight className="h-3.5 w-3.5" />
                <span>{replyTargetId === comment.id ? 'Cancel reply' : 'Reply'}</span>
              </button>
            ) : (
              <span className="text-[11px] text-gray-400">
                Max thread depth ({MAX_COMMENT_REPLY_DEPTH} levels)
              </span>
            )}

            {comment.replyCount > 0 && loadedReplies.length === 0 && (
              <button
                type="button"
                disabled={nodeState?.loadingReplies}
                onClick={() => void handleLoadReplies(comment, false)}
                className="inline-flex items-center gap-1 font-semibold text-indigo-700 hover:underline disabled:opacity-60"
              >
                {nodeState?.loadingReplies ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
                <span>
                  View {comment.replyCount} {comment.replyCount === 1 ? 'reply' : 'replies'}
                </span>
              </button>
            )}
          </div>

          {/* Inline Reply Form */}
          {replyTargetId === comment.id && canReply && (
            <form
              onSubmit={(e) => void handleCreateReply(e, comment.id, depth)}
              className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3"
            >
              <label htmlFor={`reply-input-${comment.id}`} className="sr-only">
                Write a reply to @{authorUsername}
              </label>
              <textarea
                id={`reply-input-${comment.id}`}
                rows={2}
                maxLength={MAX_COMMENT_LENGTH}
                value={replyDraft}
                onChange={(e) => setReplyDraft(e.target.value)}
                placeholder={`Reply to @${authorUsername}...`}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
              />
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-[11px] text-gray-400 tabular-nums">
                  {replyDraft.length}/{MAX_COMMENT_LENGTH}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={submittingReply}
                    onClick={() => {
                      setReplyTargetId(null);
                      setReplyDraft('');
                    }}
                    className="min-h-[32px] rounded-lg px-2.5 py-1 text-xs font-medium text-gray-600 hover:bg-gray-200/70"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submittingReply || !replyDraft.trim()}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-1 text-xs font-semibold text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <Send className="h-3 w-3" />
                    <span>{submittingReply ? 'Posting...' : 'Post reply'}</span>
                  </button>
                </div>
              </div>
            </form>
          )}
        </article>

        {/* Nested Replies */}
        {loadedReplies.length > 0 && (
          <div className="space-y-2.5">
            {loadedReplies.map((reply) => renderCommentNode(reply, depth + 1))}

            {remainingToLoad > 0 && (
              <div className="mt-2 pl-3.5 sm:pl-4">
                <button
                  type="button"
                  disabled={nodeState?.loadingReplies}
                  onClick={() => void handleLoadReplies(comment, true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-gray-50 disabled:opacity-60"
                >
                  {nodeState?.loadingReplies ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                  <span>Load {remainingToLoad} more {remainingToLoad === 1 ? 'reply' : 'replies'}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {nodeState?.repliesError && (
          <p className="mt-2 pl-4 text-xs text-red-700">{nodeState.repliesError}</p>
        )}
      </div>
    );
  };

  return (
    <section aria-label="Community discussion" className="rounded-2xl border border-gray-200 bg-white p-5 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-3.5">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-gray-700" aria-hidden="true" />
          <h2 className="text-base font-bold text-gray-900">Discussion</h2>
          <span className="text-xs font-semibold text-gray-500 tabular-nums">
            ({totalAllCommentsCount})
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <label htmlFor="comments-sort-select" className="sr-only">
            Sort comments
          </label>
          <select
            id="comments-sort-select"
            value={sortOrder}
            onChange={(e) => setSortOrder(e.target.value === 'asc' ? 'asc' : 'desc')}
            className="h-8 rounded-lg border border-gray-200 bg-white px-2.5 text-xs font-medium text-gray-700 focus:border-gray-400 focus:outline-none"
          >
            <option value="desc">Newest first</option>
            <option value="asc">Oldest first</option>
          </select>
        </div>
      </div>

      {/* Top-level Comment Composer */}
      {isAuthenticated ? (
        <form onSubmit={(e) => void handleCreateTopComment(e)} className="mb-6">
          <label htmlFor="new-repo-comment" className="sr-only">
            Add a comment to this repository
          </label>
          <textarea
            id="new-repo-comment"
            rows={3}
            maxLength={MAX_COMMENT_LENGTH}
            value={newCommentBody}
            onChange={(e) => setNewCommentBody(e.target.value)}
            placeholder="Share feedback, ask a question, or report usage notes..."
            className="w-full rounded-xl border border-gray-300 bg-white px-3.5 py-2.5 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-gray-400 tabular-nums">
              {newCommentBody.length}/{MAX_COMMENT_LENGTH}
            </span>
            <button
              type="submit"
              disabled={submittingTop || !newCommentBody.trim() || authLoading}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-1.5 text-sm font-semibold text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submittingTop ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              <span>{submittingTop ? 'Posting...' : 'Post comment'}</span>
            </button>
          </div>
        </form>
      ) : (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-200 bg-gray-50 px-4 py-3">
          <p className="text-sm text-gray-700">
            Sign in to post comments or reply to members in this discussion.
          </p>
          <a
            href={`/login?redirect=${encodeURIComponent(repositoryPath)}`}
            onClick={(e) => {
              e.preventDefault();
              onNavigate(`/login?redirect=${encodeURIComponent(repositoryPath)}`);
            }}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg bg-gray-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 whitespace-nowrap"
          >
            <LogIn className="h-3.5 w-3.5" />
            <span>Sign in to comment</span>
          </a>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="Dismiss comment error"
            className="rounded p-0.5 hover:bg-red-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {loading ? (
        <div className="space-y-3">
          {[0, 1].map((idx) => (
            <div key={idx} className="h-24 animate-pulse rounded-xl border border-gray-200 bg-gray-50" />
          ))}
        </div>
      ) : loadError ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadComments(0)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-100"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Retry</span>
          </button>
        </div>
      ) : comments.length === 0 ? (
        <div className="rounded-xl border border-gray-200 bg-gray-50 p-8 text-center">
          <MessageSquare className="mx-auto mb-2 h-7 w-7 text-gray-300" />
          <p className="text-sm font-semibold text-gray-900">No comments yet</p>
          <p className="mt-1 text-xs text-gray-500">
            Start the conversation about this repository above.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {comments.map((comment) => renderCommentNode(comment, 0))}

          {hasMoreTop && (
            <div className="pt-3 text-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadComments(comments.length)}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-4 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-60"
              >
                {loadingMore ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Loading...</span>
                  </>
                ) : (
                  <span>
                    Load more comments ({Math.max(0, topTotalCount - comments.length)} remaining)
                  </span>
                )}
              </button>
            </div>
          )}
        </div>
      )}
      <ReportContentModal
        isOpen={Boolean(reportingComment)}
        targetType="comment"
        targetId={reportingComment?.id || ''}
        targetLabel={reportingComment?.label || 'Comment'}
        redirectPath={repositoryPath}
        onClose={() => setReportingComment(null)}
        onNavigate={onNavigate}
      />
    </section>
  );
};
