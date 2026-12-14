import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  BadgeCheck,
  BookMarked,
  Bookmark,
  Box,
  Check,
  Compass,
  Database,
  Edit3,
  Globe,
  LayoutGrid,
  Loader2,
  Lock,
  LogIn,
  Plus,
  RefreshCw,
  Search,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  createCollection,
  deleteCollection,
  getPublicCollections,
  getUserCollections,
  slugifyCollectionTitle,
  type CollectionWithMeta,
} from '../../services/collectionService';
import {
  MAX_BOOKMARK_NOTES_LENGTH,
  getUserBookmarks,
  unbookmarkHubResource,
  unbookmarkRepository,
  updateBookmarkNotes,
  type HydratedBookmarkItem,
} from '../../services/interactionService';
import type { RepositoryType, VisibilityType } from '../../types/database';
import { formatRelativeTime } from '../../types/hub';
import { getRepositoryDetailPath } from '../../utils/repoRoutes';
import { SupabaseSetupNotice } from '../auth/SupabaseSetupNotice';

interface CollectionsPageProps {
  initialTab?: 'collections' | 'bookmarks' | 'discover';
  onNavigate: (path: string) => void;
}

const TYPE_META: Record<
  RepositoryType,
  { label: string; accentText: string; icon: React.ComponentType<{ className?: string }> }
> = {
  model: { label: 'Model', accentText: 'text-indigo-700', icon: Box },
  dataset: { label: 'Dataset', accentText: 'text-red-700', icon: Database },
  space: { label: 'Space', accentText: 'text-blue-700', icon: LayoutGrid },
};

export const CollectionsPage: React.FC<CollectionsPageProps> = ({
  initialTab = 'collections',
  onNavigate,
}) => {
  const { isConfigured, configIssues, isAuthenticated, user, profile, loading: authLoading } =
    useAuth();
  const userId = user?.id ?? null;

  const [activeTab, setActiveTab] = useState<'collections' | 'bookmarks' | 'discover'>(() =>
    !isAuthenticated && initialTab === 'collections' ? 'discover' : initialTab
  );

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // My Collections state
  const [myCollections, setMyCollections] = useState<CollectionWithMeta[]>([]);
  const [myLoading, setMyLoading] = useState(false);
  const [myError, setMyError] = useState<string | null>(null);
  const [deletingColId, setDeletingColId] = useState<string | null>(null);
  const [confirmDeleteColId, setConfirmDeleteColId] = useState<string | null>(null);

  // Create collection modal/drawer state
  const [createOpen, setCreateOpen] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [slugDraft, setSlugDraft] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [descDraft, setDescDraft] = useState('');
  const [visibilityDraft, setVisibilityDraft] = useState<VisibilityType>('public');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Public Collections state
  const [publicCollections, setPublicCollections] = useState<CollectionWithMeta[]>([]);
  const [publicHasMore, setPublicHasMore] = useState(false);
  const [publicLoading, setPublicLoading] = useState(false);
  const [publicLoadingMore, setPublicLoadingMore] = useState(false);
  const [publicError, setPublicError] = useState<string | null>(null);
  const [publicSearchInput, setPublicSearchInput] = useState('');
  const [publicSearch, setPublicSearch] = useState('');

  // Saved Bookmarks state
  const [bookmarkFilter, setBookmarkFilter] = useState<'all' | RepositoryType>('all');
  const [bookmarks, setBookmarks] = useState<HydratedBookmarkItem[]>([]);
  const [bookmarksTotal, setBookmarksTotal] = useState(0);
  const [bookmarksHasMore, setBookmarksHasMore] = useState(false);
  const [bookmarksLoading, setBookmarksLoading] = useState(false);
  const [bookmarksLoadingMore, setBookmarksLoadingMore] = useState(false);
  const [bookmarksError, setBookmarksError] = useState<string | null>(null);
  const [editingNoteBookmarkId, setEditingNoteBookmarkId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [removingBookmarkId, setRemovingBookmarkId] = useState<string | null>(null);

  const loadMyCollections = useCallback(async () => {
    if (!isConfigured || !isAuthenticated || !userId) {
      setMyCollections([]);
      return;
    }
    setMyLoading(true);
    setMyError(null);
    try {
      const res = await getUserCollections({ ownerId: userId, limit: 50 });
      setMyCollections(res.collections);
    } catch (err) {
      setMyError(err instanceof Error ? err.message : 'Unable to load your collections.');
    } finally {
      setMyLoading(false);
    }
  }, [isConfigured, isAuthenticated, userId]);

  const loadPublicCollections = useCallback(
    async (offset = 0) => {
      if (!isConfigured) return;
      const isMore = offset > 0;
      if (isMore) setPublicLoadingMore(true);
      else {
        setPublicLoading(true);
        setPublicError(null);
      }

      try {
        const res = await getPublicCollections({
          search: publicSearch,
          limit: 12,
          offset,
        });
        setPublicCollections((prev) => {
          if (!isMore) return res.collections;
          const seen = new Set(prev.map((c) => c.id));
          return [...prev, ...res.collections.filter((c) => !seen.has(c.id))];
        });
        setPublicHasMore(res.hasMore);
      } catch (err) {
        setPublicError(err instanceof Error ? err.message : 'Unable to load public collections.');
      } finally {
        setPublicLoading(false);
        setPublicLoadingMore(false);
      }
    },
    [isConfigured, publicSearch]
  );

  const loadBookmarks = useCallback(
    async (offset = 0) => {
      if (!isConfigured || !isAuthenticated || !userId) {
        setBookmarks([]);
        setBookmarksTotal(0);
        setBookmarksHasMore(false);
        return;
      }
      const isMore = offset > 0;
      if (isMore) setBookmarksLoadingMore(true);
      else {
        setBookmarksLoading(true);
        setBookmarksError(null);
      }

      try {
        const res = await getUserBookmarks({
          resourceType: bookmarkFilter === 'all' ? undefined : bookmarkFilter,
          limit: 18,
          offset,
        });
        setBookmarks((prev) => {
          if (!isMore) return res.bookmarks;
          const seen = new Set(prev.map((b) => b.id));
          return [...prev, ...res.bookmarks.filter((b) => !seen.has(b.id))];
        });
        setBookmarksTotal(res.totalCount);
        setBookmarksHasMore(res.hasMore);
      } catch (err) {
        setBookmarksError(err instanceof Error ? err.message : 'Unable to load your bookmarks.');
      } finally {
        setBookmarksLoading(false);
        setBookmarksLoadingMore(false);
      }
    },
    [isConfigured, isAuthenticated, userId, bookmarkFilter]
  );

  useEffect(() => {
    if (authLoading) return;
    if (activeTab === 'collections') {
      void loadMyCollections();
    } else if (activeTab === 'bookmarks') {
      void loadBookmarks(0);
    } else {
      void loadPublicCollections(0);
    }
  }, [authLoading, activeTab, loadMyCollections, loadBookmarks, loadPublicCollections]);

  const handleCreateCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const created = await createCollection({
        title: titleDraft,
        slug: slugDraft || undefined,
        description: descDraft,
        visibility: visibilityDraft,
      });
      setMyCollections((prev) => [created, ...prev]);
      setCreateOpen(false);
      setTitleDraft('');
      setSlugDraft('');
      setSlugTouched(false);
      setDescDraft('');
      setVisibilityDraft('public');
      const targetOwner = created.owner?.username || profile?.username;
      if (targetOwner) {
        onNavigate(`/collections/${encodeURIComponent(targetOwner)}/${encodeURIComponent(created.slug)}`);
      }
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Unable to create collection.');
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteCollection = async (collectionId: string) => {
    if (deletingColId) return;
    setDeletingColId(collectionId);
    setMyError(null);
    try {
      await deleteCollection(collectionId);
      setMyCollections((prev) => prev.filter((c) => c.id !== collectionId));
      setConfirmDeleteColId(null);
    } catch (err) {
      setMyError(err instanceof Error ? err.message : 'Unable to delete collection.');
    } finally {
      setDeletingColId(null);
    }
  };

  const handleSaveBookmarkNote = async (e: React.FormEvent, bookmarkId: string) => {
    e.preventDefault();
    if (savingNote) return;
    setSavingNote(true);
    setBookmarksError(null);
    try {
      const updated = await updateBookmarkNotes(bookmarkId, noteDraft);
      setBookmarks((prev) =>
        prev.map((item) => (item.id === bookmarkId ? { ...item, notes: updated.notes } : item))
      );
      setEditingNoteBookmarkId(null);
      setNoteDraft('');
    } catch (err) {
      setBookmarksError(err instanceof Error ? err.message : 'Unable to update bookmark note.');
    } finally {
      setSavingNote(false);
    }
  };

  const handleRemoveBookmark = async (item: HydratedBookmarkItem) => {
    if (removingBookmarkId) return;
    setRemovingBookmarkId(item.id);
    setBookmarksError(null);
    try {
      if (item.repository_id) {
        await unbookmarkRepository(item.repository_id);
      } else if (item.hub_resource_id) {
        await unbookmarkHubResource({
          hubResourceId: item.hub_resource_id,
          resourceType: item.resource_type,
        });
      }
      setBookmarks((prev) => prev.filter((b) => b.id !== item.id));
      setBookmarksTotal((c) => Math.max(0, c - 1));
    } catch (err) {
      setBookmarksError(err instanceof Error ? err.message : 'Unable to remove bookmark.');
    } finally {
      setRemovingBookmarkId(null);
    }
  };

  if (!isConfigured) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6">
        <h1 className="mb-4 text-2xl font-bold text-gray-900">Collections &amp; Bookmarks</h1>
        <SupabaseSetupNotice issues={configIssues} />
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-col justify-between gap-4 border-b border-gray-200 pb-6 sm:flex-row sm:items-end">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-amber-700 uppercase">
            <BookMarked className="h-4 w-4" aria-hidden="true" />
            <span>Curate &amp; Save</span>
          </div>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
            Collections &amp; Bookmarks
          </h1>
          <p className="mt-1 text-sm text-gray-600">
            Organize AI models, datasets, and spaces into curated collections or private saved bookmarks.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('/community')}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 whitespace-nowrap"
          >
            <Compass className="h-4 w-4 text-gray-500" />
            <span>Community Hub</span>
          </button>
          {isAuthenticated && (
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800 whitespace-nowrap"
            >
              <Plus className="h-4 w-4" />
              <span>New collection</span>
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="mb-6 flex flex-wrap items-center gap-2 border-b border-gray-200 pb-3">
        {(
          [
            { id: 'collections', label: 'My Collections', icon: BookMarked },
            { id: 'bookmarks', label: 'Saved Bookmarks', icon: Bookmark },
            { id: 'discover', label: 'Public Collections', icon: Compass },
          ] as Array<{
            id: 'collections' | 'bookmarks' | 'discover';
            label: string;
            icon: React.ComponentType<{ className?: string }>;
          }>
        ).map((tab) => {
          const Icon = tab.icon;
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors ${
                selected ? 'bg-gray-900 text-white' : 'text-gray-700 hover:bg-gray-100'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Create Collection Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/50 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-label="Create collection"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCreateOpen(false);
          }}
        >
          <div className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-gray-900">Create Collection</h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                aria-label="Close dialog"
                className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {createError && (
              <div className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{createError}</span>
              </div>
            )}

            <form onSubmit={(e) => void handleCreateCollection(e)} className="space-y-4">
              <div>
                <label htmlFor="new-col-title" className="mb-1 block text-xs font-semibold text-gray-700">
                  Title
                </label>
                <input
                  id="new-col-title"
                  type="text"
                  required
                  maxLength={120}
                  value={titleDraft}
                  onChange={(e) => {
                    const nextTitle = e.target.value;
                    setTitleDraft(nextTitle);
                    if (!slugTouched) {
                      setSlugDraft(slugifyCollectionTitle(nextTitle));
                    }
                  }}
                  placeholder="e.g. Arabic NLP Fine-Tuning Stack"
                  className="h-10 w-full rounded-lg border border-gray-300 px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="new-col-slug" className="mb-1 block text-xs font-semibold text-gray-700">
                  URL Slug
                </label>
                <input
                  id="new-col-slug"
                  type="text"
                  required
                  maxLength={99}
                  value={slugDraft}
                  onChange={(e) => {
                    setSlugTouched(true);
                    setSlugDraft(e.target.value.toLowerCase());
                  }}
                  placeholder="arabic-nlp-stack"
                  className="h-10 w-full rounded-lg border border-gray-300 px-3 font-mono text-xs text-gray-900 focus:border-gray-900 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="new-col-desc" className="mb-1 block text-xs font-semibold text-gray-700">
                  Description (optional)
                </label>
                <textarea
                  id="new-col-desc"
                  rows={3}
                  maxLength={1000}
                  value={descDraft}
                  onChange={(e) => setDescDraft(e.target.value)}
                  placeholder="Describe the focus or criteria for repositories in this collection..."
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                />
              </div>

              <div>
                <span className="mb-1.5 block text-xs font-semibold text-gray-700">Visibility</span>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setVisibilityDraft('public')}
                    className={`flex items-center gap-2 rounded-xl border p-3 text-left text-xs transition-colors ${
                      visibilityDraft === 'public'
                        ? 'border-gray-900 bg-gray-50 font-semibold text-gray-900'
                        : 'border-gray-200 text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    <Globe className="h-4 w-4 text-emerald-700" />
                    <div>
                      <p>Public</p>
                      <p className="text-[11px] font-normal text-gray-500">Visible to anyone</p>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibilityDraft('private')}
                    className={`flex items-center gap-2 rounded-xl border p-3 text-left text-xs transition-colors ${
                      visibilityDraft === 'private'
                        ? 'border-gray-900 bg-gray-50 font-semibold text-gray-900'
                        : 'border-gray-200 text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    <Lock className="h-4 w-4 text-amber-700" />
                    <div>
                      <p>Private</p>
                      <p className="text-[11px] font-normal text-gray-500">Only visible to you</p>
                    </div>
                  </button>
                </div>
              </div>

              <div className="flex justify-end gap-2 border-t border-gray-100 pt-4">
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => setCreateOpen(false)}
                  className="min-h-[38px] rounded-lg border border-gray-300 bg-white px-4 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating || !titleDraft.trim()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-1.5 text-sm font-semibold text-white hover:bg-gray-800 disabled:opacity-60"
                >
                  {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                  <span>{creating ? 'Creating...' : 'Create collection'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Tab 1: My Collections */}
      {activeTab === 'collections' && (
        !isAuthenticated ? (
          <div className="rounded-2xl border border-gray-200 bg-gray-50 p-10 text-center">
            <BookMarked className="mx-auto mb-3 h-9 w-9 text-gray-300" />
            <h2 className="text-base font-bold text-gray-900">Sign in to manage your collections</h2>
            <p className="mt-1 text-sm text-gray-600">
              Create public or private lists of models, datasets, and spaces, or browse public collections.
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate('/login?redirect=%2Fcollections')}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
              >
                <LogIn className="h-4 w-4" />
                <span>Sign In</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('discover')}
                className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
              >
                Browse Public Collections
              </button>
            </div>
          </div>
        ) : (
          <div>
            {myError && (
              <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{myError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void loadMyCollections()}
                  className="font-semibold underline"
                >
                  Retry
                </button>
              </div>
            )}

            {myLoading ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {[0, 1].map((idx) => (
                  <div key={idx} className="h-32 animate-pulse rounded-xl border border-gray-200 bg-gray-50" />
                ))}
              </div>
            ) : myCollections.length === 0 ? (
              <div className="rounded-2xl border border-gray-200 bg-gray-50 p-10 text-center">
                <BookMarked className="mx-auto mb-3 h-9 w-9 text-gray-300" />
                <h2 className="text-base font-bold text-gray-900">No collections yet</h2>
                <p className="mt-1 text-sm text-gray-600">
                  Group your favorite repositories into curated public or private collections.
                </p>
                <button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  className="mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
                >
                  <Plus className="h-4 w-4" />
                  <span>Create your first collection</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {myCollections.map((col) => {
                  const ownerHandle = col.owner?.username || profile?.username || 'member';
                  const detailPath = `/collections/${encodeURIComponent(ownerHandle)}/${encodeURIComponent(col.slug)}`;
                  return (
                    <article
                      key={col.id}
                      className="flex flex-col justify-between rounded-xl border border-gray-200 bg-white p-5 transition-colors hover:border-gray-300"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-3">
                          <a
                            href={detailPath}
                            onClick={(e) => {
                              e.preventDefault();
                              onNavigate(detailPath);
                            }}
                            className="min-w-0 flex-1 text-base font-bold text-gray-900 hover:underline"
                          >
                            <span className="block truncate">{col.title}</span>
                          </a>
                          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-gray-600">
                            {col.visibility === 'private' ? (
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
                        </div>

                        <p className="mt-0.5 font-mono text-xs text-gray-400">
                          {ownerHandle}/{col.slug}
                        </p>

                        {col.description && (
                          <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-gray-600">
                            {col.description}
                          </p>
                        )}
                      </div>

                      {confirmDeleteColId === col.id ? (
                        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                          <span className="font-medium">Delete this collection?</span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={deletingColId === col.id}
                              onClick={() => void handleDeleteCollection(col.id)}
                              className="rounded-md bg-red-600 px-2.5 py-1 font-semibold text-white hover:bg-red-700"
                            >
                              {deletingColId === col.id ? 'Deleting...' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteColId(null)}
                              className="rounded-md px-2 py-1 font-medium text-gray-700 hover:bg-white"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-4 flex items-center justify-between gap-2 border-t border-gray-100 pt-3 text-xs text-gray-500 tabular-nums">
                          <span>
                            <strong className="font-semibold text-gray-900">{col.itemsCount}</strong>{' '}
                            {col.itemsCount === 1 ? 'item' : 'items'} · Updated{' '}
                            {formatRelativeTime(col.updated_at)}
                          </span>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => onNavigate(detailPath)}
                              className="inline-flex items-center gap-1 font-semibold text-indigo-700 hover:underline"
                            >
                              <span>Open</span>
                              <ArrowUpRight className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteColId(col.id)}
                              aria-label={`Delete ${col.title}`}
                              className="rounded p-1 text-gray-400 hover:bg-red-50 hover:text-red-700"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )
      )}

      {/* Tab 2: Saved Bookmarks */}
      {activeTab === 'bookmarks' && (
        !isAuthenticated ? (
          <div className="rounded-2xl border border-gray-200 bg-gray-50 p-10 text-center">
            <Bookmark className="mx-auto mb-3 h-9 w-9 text-gray-300" />
            <h2 className="text-base font-bold text-gray-900">Sign in to view your saved bookmarks</h2>
            <p className="mt-1 text-sm text-gray-600">
              Bookmarks and private notes stay synced to your HuggingMind account.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('/login?redirect=%2Fbookmarks')}
              className="mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
            >
              <LogIn className="h-4 w-4" />
              <span>Sign In</span>
            </button>
          </div>
        ) : (
          <div>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'model', label: 'Models' },
                    { id: 'dataset', label: 'Datasets' },
                    { id: 'space', label: 'Spaces' },
                  ] as Array<{ id: 'all' | RepositoryType; label: string }>
                ).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setBookmarkFilter(cat.id)}
                    className={`min-h-[34px] rounded-lg px-3 py-1 text-xs font-medium transition-colors ${
                      bookmarkFilter === cat.id
                        ? 'bg-gray-900 text-white'
                        : 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
              {!bookmarksLoading && (
                <span className="text-xs text-gray-500 tabular-nums">
                  {bookmarksTotal} saved {bookmarksTotal === 1 ? 'bookmark' : 'bookmarks'}
                </span>
              )}
            </div>

            {bookmarksError && (
              <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{bookmarksError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void loadBookmarks(0)}
                  className="inline-flex items-center gap-1 font-semibold underline"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            )}

            {bookmarksLoading ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {[0, 1].map((idx) => (
                  <div key={idx} className="h-36 animate-pulse rounded-xl border border-gray-200 bg-gray-50" />
                ))}
              </div>
            ) : bookmarks.length === 0 ? (
              <div className="rounded-2xl border border-gray-200 bg-gray-50 p-10 text-center">
                <Bookmark className="mx-auto mb-3 h-9 w-9 text-gray-300" />
                <h2 className="text-base font-bold text-gray-900">No bookmarks in this category</h2>
                <p className="mt-1 text-sm text-gray-600">
                  Save models, datasets, or spaces from Community Hub or any repository page.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('/community')}
                  className="mt-4 min-h-[40px] rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-800"
                >
                  Explore Community Hub
                </button>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {bookmarks.map((item) => {
                    const meta = TYPE_META[item.resource_type];
                    const TypeIcon = meta.icon;
                    const repo = item.repository;
                    const ownerUsername = item.owner?.username || 'member';
                    const detailPath = repo
                      ? getRepositoryDetailPath(repo.repo_type, ownerUsername, repo.slug)
                      : null;
                    const isEditingNote = editingNoteBookmarkId === item.id;

                    return (
                      <article
                        key={item.id}
                        className="flex flex-col justify-between rounded-xl border border-gray-200 bg-white p-4"
                      >
                        <div>
                          <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
                            <span className={`inline-flex items-center gap-1 font-semibold ${meta.accentText}`}>
                              <TypeIcon className="h-3.5 w-3.5" />
                              <span>{meta.label}</span>
                            </span>
                            <span className="text-gray-400 tabular-nums">
                              Saved {formatRelativeTime(item.created_at)}
                            </span>
                          </div>

                          {repo && detailPath ? (
                            <>
                              <a
                                href={detailPath}
                                onClick={(e) => {
                                  e.preventDefault();
                                  onNavigate(detailPath);
                                }}
                                className="inline-flex items-center gap-1 font-mono text-sm font-semibold text-gray-900 hover:underline"
                              >
                                <span>
                                  {ownerUsername}/{repo.slug}
                                </span>
                                <ArrowUpRight className="h-3.5 w-3.5 text-gray-400" />
                              </a>
                              {repo.description && (
                                <p className="mt-1.5 line-clamp-2 text-xs text-gray-600">
                                  {repo.description}
                                </p>
                              )}
                            </>
                          ) : (
                            <p className="font-mono text-sm font-semibold text-gray-900">
                              {item.hub_resource_id || 'Saved resource'}
                            </p>
                          )}

                          {/* Notes Section */}
                          {isEditingNote ? (
                            <form
                              onSubmit={(e) => void handleSaveBookmarkNote(e, item.id)}
                              className="mt-3 space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-2.5"
                            >
                              <textarea
                                rows={2}
                                maxLength={MAX_BOOKMARK_NOTES_LENGTH}
                                value={noteDraft}
                                onChange={(e) => setNoteDraft(e.target.value)}
                                placeholder="Add private notes about this saved item..."
                                className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs text-gray-900 focus:border-gray-900 focus:outline-none"
                              />
                              <div className="flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  disabled={savingNote}
                                  onClick={() => {
                                    setEditingNoteBookmarkId(null);
                                    setNoteDraft('');
                                  }}
                                  className="rounded px-2 py-1 text-xs text-gray-600 hover:bg-white"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="submit"
                                  disabled={savingNote}
                                  className="inline-flex items-center gap-1 rounded bg-gray-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-gray-800"
                                >
                                  <Check className="h-3 w-3" />
                                  <span>{savingNote ? 'Saving...' : 'Save note'}</span>
                                </button>
                              </div>
                            </form>
                          ) : item.notes ? (
                            <div className="mt-3 rounded-lg border border-amber-200/70 bg-amber-50/50 px-3 py-2 text-xs text-gray-700 whitespace-pre-wrap">
                              {item.notes}
                            </div>
                          ) : null}
                        </div>

                        <div className="mt-4 flex items-center justify-between gap-2 border-t border-gray-100 pt-3 text-xs">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingNoteBookmarkId(item.id);
                              setNoteDraft(item.notes || '');
                            }}
                            className="inline-flex items-center gap-1 font-medium text-gray-600 hover:text-gray-950"
                          >
                            {item.notes ? <Edit3 className="h-3.5 w-3.5" /> : <StickyNote className="h-3.5 w-3.5" />}
                            <span>{item.notes ? 'Edit note' : 'Add note'}</span>
                          </button>

                          <button
                            type="button"
                            disabled={removingBookmarkId === item.id}
                            onClick={() => void handleRemoveBookmark(item)}
                            className="inline-flex items-center gap-1 font-medium text-red-600 hover:text-red-800 disabled:opacity-60"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>
                              {removingBookmarkId === item.id ? 'Removing...' : 'Remove bookmark'}
                            </span>
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>

                {bookmarksHasMore && (
                  <div className="mt-6 flex justify-center">
                    <button
                      type="button"
                      disabled={bookmarksLoadingMore}
                      onClick={() => void loadBookmarks(bookmarks.length)}
                      className="min-h-[38px] rounded-lg border border-gray-300 bg-white px-4 py-1.5 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-60"
                    >
                      {bookmarksLoadingMore ? 'Loading...' : 'Load more bookmarks'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )
      )}

      {/* Tab 3: Discover Public Collections */}
      {activeTab === 'discover' && (
        <div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPublicSearch(publicSearchInput.trim());
            }}
            className="relative mb-5 max-w-md"
          >
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-gray-400"
            />
            <input
              type="search"
              value={publicSearchInput}
              onChange={(e) => {
                setPublicSearchInput(e.target.value);
                if (!e.target.value.trim() && publicSearch) setPublicSearch('');
              }}
              placeholder="Search public collections..."
              aria-label="Search public collections"
              className="h-10 w-full rounded-lg border border-gray-300 bg-white pr-3 pl-9 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
            />
          </form>

          {publicError && (
            <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800">
              <span>{publicError}</span>
              <button
                type="button"
                onClick={() => void loadPublicCollections(0)}
                className="font-semibold underline"
              >
                Retry
              </button>
            </div>
          )}

          {publicLoading ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((idx) => (
                <div key={idx} className="h-36 animate-pulse rounded-xl border border-gray-200 bg-gray-50" />
              ))}
            </div>
          ) : publicCollections.length === 0 ? (
            <div className="rounded-2xl border border-gray-200 bg-gray-50 p-10 text-center">
              <BookMarked className="mx-auto mb-3 h-9 w-9 text-gray-300" />
              <h2 className="text-base font-bold text-gray-900">No public collections found</h2>
              <p className="mt-1 text-sm text-gray-600">
                Create a public collection to showcase curated models, datasets, and spaces.
              </p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {publicCollections.map((col) => {
                  const ownerHandle = col.owner?.username || 'member';
                  const detailPath = `/collections/${encodeURIComponent(ownerHandle)}/${encodeURIComponent(col.slug)}`;
                  return (
                    <article
                      key={col.id}
                      className="flex flex-col justify-between rounded-xl border border-gray-200 bg-white p-5 transition-colors hover:border-gray-300 hover:bg-gray-50/40"
                    >
                      <div>
                        <a
                          href={detailPath}
                          onClick={(e) => {
                            e.preventDefault();
                            onNavigate(detailPath);
                          }}
                          className="text-base font-bold text-gray-900 hover:underline"
                        >
                          {col.title}
                        </a>

                        <div className="mt-1 flex items-center gap-1.5 text-xs text-gray-500">
                          <button
                            type="button"
                            onClick={() => onNavigate(`/profile/${encodeURIComponent(ownerHandle)}`)}
                            className="inline-flex items-center gap-1 font-medium text-gray-700 hover:text-gray-950 hover:underline"
                          >
                            <span>@{ownerHandle}</span>
                            {col.owner?.is_verified && (
                              <BadgeCheck className="h-3.5 w-3.5 text-indigo-600" />
                            )}
                          </button>
                        </div>

                        {col.description && (
                          <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-gray-600">
                            {col.description}
                          </p>
                        )}
                      </div>

                      <div className="mt-4 flex items-center justify-between gap-2 border-t border-gray-100 pt-3 text-xs text-gray-500 tabular-nums">
                        <span>
                          <strong className="font-semibold text-gray-900">{col.itemsCount}</strong>{' '}
                          {col.itemsCount === 1 ? 'item' : 'items'}
                        </span>
                        <a
                          href={detailPath}
                          onClick={(e) => {
                            e.preventDefault();
                            onNavigate(detailPath);
                          }}
                          className="inline-flex items-center gap-1 font-semibold text-indigo-700 hover:underline"
                        >
                          <span>View collection</span>
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    </article>
                  );
                })}
              </div>

              {publicHasMore && (
                <div className="mt-6 flex justify-center">
                  <button
                    type="button"
                    disabled={publicLoadingMore}
                    onClick={() => void loadPublicCollections(publicCollections.length)}
                    className="min-h-[38px] rounded-lg border border-gray-300 bg-white px-4 py-1.5 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-60"
                  >
                    {publicLoadingMore ? 'Loading...' : 'Load more collections'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </main>
  );
};
