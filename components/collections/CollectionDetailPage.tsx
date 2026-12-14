import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  BadgeCheck,
  BookMarked,
  Box,
  Check,
  Database,
  Edit3,
  Globe,
  LayoutGrid,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  addRepositoryToCollection,
  deleteCollection,
  getCollectionByOwnerAndSlug,
  removeCollectionItem,
  updateCollection,
  updateCollectionItemNote,
  type CollectionDetailBundle,
} from '../../services/collectionService';
import {
  getRepositoryBookmarkStatus,
  getRepositoryLikeStatus,
  type RepositoryLikeStatus,
} from '../../services/interactionService';
import {
  getPublicRepositories,
  getUserRepositories,
  type PublicRepositoryItem,
} from '../../services/repositoryService';
import type { RepositoryType, VisibilityType } from '../../types/database';
import { formatRelativeTime } from '../../types/hub';
import { getRepositoryDetailPath } from '../../utils/repoRoutes';
import { SupabaseSetupNotice } from '../auth/SupabaseSetupNotice';
import { BookmarkButton } from '../social/BookmarkButton';
import { LikeButton } from '../social/LikeButton';

interface CollectionDetailPageProps {
  username: string;
  slug: string;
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

export const CollectionDetailPage: React.FC<CollectionDetailPageProps> = ({
  username,
  slug,
  onNavigate,
}) => {
  const { isConfigured, configIssues, loading: authLoading, user } = useAuth();
  const userId = user?.id ?? null;

  const [bundle, setBundle] = useState<CollectionDetailBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [likeStatusMap, setLikeStatusMap] = useState<Record<string, RepositoryLikeStatus>>({});
  const [bookmarkStatusMap, setBookmarkStatusMap] = useState<Record<string, boolean>>({});

  // Edit collection metadata state
  const [editOpen, setEditOpen] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [slugDraft, setSlugDraft] = useState('');
  const [descDraft, setDescDraft] = useState('');
  const [visDraft, setVisDraft] = useState<VisibilityType>('public');
  const [savingMeta, setSavingMeta] = useState(false);

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Add repository picker state (owner only)
  const [addOpen, setAddOpen] = useState(false);
  const [repoSearch, setRepoSearch] = useState('');
  const [searchResults, setSearchResults] = useState<PublicRepositoryItem[]>([]);
  const [searchingRepos, setSearchingRepos] = useState(false);
  const [addingRepoId, setAddingRepoId] = useState<string | null>(null);

  // Item note / delete
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [itemNoteDraft, setItemNoteDraft] = useState('');
  const [savingItemNote, setSavingItemNote] = useState(false);
  const [removingItemId, setRemovingItemId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadCollection = useCallback(async () => {
    if (!isConfigured) {
      setLoading(false);
      return;
    }
    if (authLoading) return;

    setLoading(true);
    setError(null);
    try {
      const data = await getCollectionByOwnerAndSlug({ username, slug });
      setBundle(data);
      if (data) {
        setTitleDraft(data.collection.title);
        setSlugDraft(data.collection.slug);
        setDescDraft(data.collection.description || '');
        setVisDraft(data.collection.visibility);

        const repoIds = data.items
          .map((item) => item.repository?.id)
          .filter((id): id is string => Boolean(id));
        if (repoIds.length > 0) {
          const [likes, bookmarks] = await Promise.all([
            getRepositoryLikeStatus(repoIds).catch(() => ({})),
            getRepositoryBookmarkStatus(repoIds).catch(() => ({})),
          ]);
          setLikeStatusMap(likes);
          setBookmarkStatusMap(bookmarks);
        } else {
          setLikeStatusMap({});
          setBookmarkStatusMap({});
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load collection.');
    } finally {
      setLoading(false);
    }
  }, [isConfigured, authLoading, username, slug, userId]);

  useEffect(() => {
    void loadCollection();
  }, [loadCollection]);

  const loadCandidateRepos = useCallback(
    async (query: string) => {
      if (!bundle || !userId || userId !== bundle.collection.owner_id) return;
      setSearchingRepos(true);
      try {
        const [publicRes, ownRepos] = await Promise.all([
          getPublicRepositories({ search: query, limit: 12 }),
          bundle.collection.visibility === 'private'
            ? getUserRepositories({ ownerId: userId, limit: 20 })
            : Promise.resolve([]),
        ]);

        const merged: PublicRepositoryItem[] = [...publicRes.items];
        const seen = new Set(merged.map((m) => m.repository.id));
        const lowerQuery = query.trim().toLowerCase();

        for (const repo of ownRepos) {
          if (seen.has(repo.id)) continue;
          if (
            !lowerQuery ||
            repo.name.toLowerCase().includes(lowerQuery) ||
            repo.slug.toLowerCase().includes(lowerQuery)
          ) {
            seen.add(repo.id);
            merged.unshift({
              repository: repo,
              owner: bundle.owner,
            });
          }
        }
        setSearchResults(merged);
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Unable to search repositories.');
      } finally {
        setSearchingRepos(false);
      }
    },
    [bundle, userId]
  );

  useEffect(() => {
    if (addOpen) {
      void loadCandidateRepos(repoSearch);
    }
  }, [addOpen, repoSearch, loadCandidateRepos]);

  if (!isConfigured) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6">
        <h1 className="mb-4 text-2xl font-bold text-gray-900">Collection</h1>
        <SupabaseSetupNotice issues={configIssues} />
      </main>
    );
  }

  if (loading || authLoading) {
    return (
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">
        <div className="mb-6 h-5 w-48 animate-pulse rounded bg-gray-200" />
        <div className="mb-6 h-40 animate-pulse rounded-2xl border border-gray-200 bg-gray-50" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="h-32 animate-pulse rounded-xl border border-gray-200 bg-gray-50" />
          <div className="h-32 animate-pulse rounded-xl border border-gray-200 bg-gray-50" />
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col items-center justify-center px-4 py-16 text-center">
        <AlertCircle className="mb-3 h-10 w-10 text-red-600" />
        <h1 className="text-xl font-bold text-gray-900">Unable to load collection</h1>
        <p className="mt-1.5 text-sm text-gray-600">{error}</p>
        <div className="mt-6 flex gap-3">
          <button
            type="button"
            onClick={() => void loadCollection()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
          >
            <RefreshCw className="h-4 w-4" />
            <span>Retry</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/collections')}
            className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
          >
            Back to Collections
          </button>
        </div>
      </main>
    );
  }

  if (!bundle) {
    return (
      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col items-center justify-center px-4 py-16 text-center">
        <BookMarked className="mb-3 h-10 w-10 text-gray-400" />
        <h1 className="text-xl font-bold text-gray-900">Collection not found</h1>
        <p className="mt-1.5 text-sm text-gray-600">
          This collection does not exist, or it is private and only accessible to its owner.
        </p>
        <div className="mt-6 flex gap-3">
          <button
            type="button"
            onClick={() => onNavigate(`/profile/${encodeURIComponent(username)}`)}
            className="min-h-[40px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50"
          >
            View @{username}
          </button>
          <button
            type="button"
            onClick={() => onNavigate('/collections')}
            className="min-h-[40px] rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800"
          >
            Browse Collections
          </button>
        </div>
      </main>
    );
  }

  const { collection, owner, items } = bundle;
  const isOwner = Boolean(userId && userId === collection.owner_id);
  const ownerUsername = owner?.username || username;
  const ownerDisplay = owner?.full_name || ownerUsername;
  const existingRepoIds = new Set(
    items.map((item) => item.repository_id).filter((id): id is string => Boolean(id))
  );

  const handleSaveMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingMeta) return;
    setSavingMeta(true);
    setActionError(null);
    try {
      const prevSlug = collection.slug;
      const updated = await updateCollection(collection.id, {
        title: titleDraft,
        slug: slugDraft,
        description: descDraft,
        visibility: visDraft,
      });
      setBundle((prev) => (prev ? { ...prev, collection: updated } : prev));
      setEditOpen(false);
      if (updated.slug !== prevSlug) {
        onNavigate(`/collections/${encodeURIComponent(ownerUsername)}/${encodeURIComponent(updated.slug)}`);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update collection.');
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDeleteCollection = async () => {
    if (deleting) return;
    setDeleting(true);
    setActionError(null);
    try {
      await deleteCollection(collection.id);
      onNavigate('/collections');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to delete collection.');
      setDeleting(false);
    }
  };

  const handleAddRepo = async (repoId: string) => {
    if (addingRepoId) return;
    setAddingRepoId(repoId);
    setActionError(null);
    try {
      await addRepositoryToCollection({
        collectionId: collection.id,
        repositoryId: repoId,
      });
      await loadCollection();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to add repository.');
    } finally {
      setAddingRepoId(null);
    }
  };

  const handleSaveItemNote = async (e: React.FormEvent, itemId: string) => {
    e.preventDefault();
    if (savingItemNote) return;
    setSavingItemNote(true);
    setActionError(null);
    try {
      const updated = await updateCollectionItemNote(itemId, itemNoteDraft);
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((row) =>
                row.id === itemId ? { ...row, note: updated.note } : row
              ),
            }
          : prev
      );
      setEditingItemId(null);
      setItemNoteDraft('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update item note.');
    } finally {
      setSavingItemNote(false);
    }
  };

  const handleRemoveItem = async (itemId: string) => {
    if (removingItemId) return;
    setRemovingItemId(itemId);
    setActionError(null);
    try {
      await removeCollectionItem(itemId);
      setBundle((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.filter((row) => row.id !== itemId),
            }
          : prev
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to remove item.');
    } finally {
      setRemovingItemId(null);
    }
  };

  return (
    <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-sm text-gray-600">
          <button
            type="button"
            onClick={() => onNavigate('/collections')}
            className="inline-flex items-center gap-1 font-medium hover:text-gray-900 hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Collections</span>
          </button>
          <span aria-hidden="true">/</span>
          <button
            type="button"
            onClick={() => onNavigate(`/profile/${encodeURIComponent(ownerUsername)}`)}
            className="font-mono font-medium text-gray-800 hover:underline"
          >
            @{ownerUsername}
          </button>
          <span aria-hidden="true">/</span>
          <span className="font-mono font-semibold text-gray-900">{collection.slug}</span>
        </nav>

        {isOwner && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setAddOpen((prev) => !prev)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gray-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-gray-800"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add repository</span>
            </button>
            <button
              type="button"
              onClick={() => setEditOpen((prev) => !prev)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50"
            >
              <Edit3 className="h-3.5 w-3.5" />
              <span>Edit</span>
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Delete</span>
            </button>
          </div>
        )}
      </div>

      {actionError && (
        <div
          role="alert"
          className="mb-5 flex items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button type="button" onClick={() => setActionError(null)} className="rounded p-0.5 hover:bg-red-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {confirmDelete && isOwner && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <span className="font-medium">
            Permanently delete “{collection.title}” and all item entries?
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={deleting}
              onClick={() => void handleDeleteCollection()}
              className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60"
            >
              {deleting ? 'Deleting...' : 'Confirm delete'}
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Header Card */}
      <section className="mb-6 rounded-2xl border border-gray-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-gray-600">
              <span className="inline-flex items-center gap-1 font-semibold text-amber-700">
                <BookMarked className="h-3.5 w-3.5" />
                <span>Collection</span>
              </span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1">
                {collection.visibility === 'private' ? (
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
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {items.length} {items.length === 1 ? 'repository' : 'repositories'}
              </span>
            </div>

            <h1 className="mt-2 text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">
              {collection.title}
            </h1>
            {collection.description ? (
              <p className="mt-2 max-w-3xl text-sm leading-relaxed text-gray-700 whitespace-pre-line">
                {collection.description}
              </p>
            ) : (
              <p className="mt-2 text-sm text-gray-400 italic">No description provided.</p>
            )}
          </div>

          <button
            type="button"
            onClick={() => onNavigate(`/profile/${encodeURIComponent(ownerUsername)}`)}
            className="flex shrink-0 items-center gap-2.5 self-start rounded-xl border border-gray-200 bg-gray-50 px-3.5 py-2 text-left hover:bg-gray-100"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gray-900 text-xs font-bold text-amber-400">
              {ownerDisplay.slice(0, 2).toUpperCase()}
            </span>
            <div>
              <div className="flex items-center gap-1">
                <span className="text-sm font-semibold text-gray-900">{ownerDisplay}</span>
                {owner?.is_verified && <BadgeCheck className="h-4 w-4 text-indigo-600" />}
              </div>
              <span className="block font-mono text-xs text-gray-500">@{ownerUsername}</span>
            </div>
          </button>
        </div>
      </section>

      {/* Edit Metadata Panel */}
      {editOpen && isOwner && (
        <section className="mb-6 rounded-2xl border border-gray-200 bg-gray-50 p-5">
          <h2 className="mb-3 text-sm font-bold text-gray-900">Edit Collection Settings</h2>
          <form onSubmit={(e) => void handleSaveMetadata(e)} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="edit-col-title" className="mb-1 block text-xs font-semibold text-gray-700">
                  Title
                </label>
                <input
                  id="edit-col-title"
                  type="text"
                  required
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  className="h-9 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm"
                />
              </div>
              <div>
                <label htmlFor="edit-col-slug" className="mb-1 block text-xs font-semibold text-gray-700">
                  Slug
                </label>
                <input
                  id="edit-col-slug"
                  type="text"
                  required
                  value={slugDraft}
                  onChange={(e) => setSlugDraft(e.target.value.toLowerCase())}
                  className="h-9 w-full rounded-lg border border-gray-300 bg-white px-3 font-mono text-xs"
                />
              </div>
            </div>
            <div>
              <label htmlFor="edit-col-desc" className="mb-1 block text-xs font-semibold text-gray-700">
                Description
              </label>
              <textarea
                id="edit-col-desc"
                rows={2}
                value={descDraft}
                onChange={(e) => setDescDraft(e.target.value)}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <select
                value={visDraft}
                onChange={(e) => setVisDraft(e.target.value === 'private' ? 'private' : 'public')}
                aria-label="Collection visibility"
                className="h-9 rounded-lg border border-gray-300 bg-white px-3 text-xs font-medium text-gray-800"
              >
                <option value="public">Public</option>
                <option value="private">Private</option>
              </select>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditOpen(false)}
                  className="min-h-[36px] rounded-lg border border-gray-300 bg-white px-3 text-xs font-medium text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingMeta}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-gray-900 px-3.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-60"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>{savingMeta ? 'Saving...' : 'Save changes'}</span>
                </button>
              </div>
            </div>
          </form>
        </section>
      )}

      {/* Owner Add Repository Drawer */}
      {addOpen && isOwner && (
        <section className="mb-6 rounded-2xl border border-gray-200 bg-gray-50 p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-gray-900">Add Repository to Collection</h2>
            <button
              type="button"
              onClick={() => setAddOpen(false)}
              className="rounded p-1 text-gray-500 hover:bg-white hover:text-gray-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="relative mb-3">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="search"
              value={repoSearch}
              onChange={(e) => setRepoSearch(e.target.value)}
              placeholder="Search public models, datasets, or spaces to add..."
              className="h-9 w-full rounded-lg border border-gray-300 bg-white pr-3 pl-9 text-sm"
            />
          </div>
          {searchingRepos ? (
            <div className="flex items-center justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
            </div>
          ) : searchResults.length === 0 ? (
            <p className="py-4 text-center text-xs text-gray-500">No matching repositories found.</p>
          ) : (
            <ul className="max-h-60 space-y-2 overflow-y-auto">
              {searchResults.map(({ repository: r, owner: rOwner }) => {
                const alreadyAdded = existingRepoIds.has(r.id);
                const blockedPrivate =
                  collection.visibility === 'public' && r.visibility === 'private';
                return (
                  <li
                    key={r.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-gray-200 bg-white px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-mono text-xs font-semibold text-gray-900">
                        {rOwner?.username || 'member'}/{r.slug}
                      </p>
                      <p className="text-[11px] text-gray-500 capitalize">
                        {r.repo_type} · {r.visibility}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={alreadyAdded || blockedPrivate || addingRepoId === r.id}
                      onClick={() => void handleAddRepo(r.id)}
                      className="min-h-[32px] shrink-0 rounded-lg border border-gray-300 bg-white px-3 py-1 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {alreadyAdded
                        ? 'Added'
                        : blockedPrivate
                          ? 'Private repo'
                          : addingRepoId === r.id
                            ? 'Adding...'
                            : 'Add'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* Collection Items List */}
      {items.length === 0 ? (
        <div className="rounded-2xl border border-gray-200 bg-gray-50 p-10 text-center">
          <BookMarked className="mx-auto mb-3 h-9 w-9 text-gray-300" />
          <h2 className="text-base font-bold text-gray-900">No items in this collection yet</h2>
          <p className="mt-1 text-sm text-gray-600">
            {isOwner
              ? 'Use "Add repository" above or visit any repository page to add it here.'
              : 'Repositories curated into this collection will appear here.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {items.map((item) => {
            const repo = item.repository;
            const repoOwner = item.repositoryOwner;
            const ownerHandle = repoOwner?.username || 'member';
            const meta = TYPE_META[item.item_type];
            const TypeIcon = meta.icon;
            const detailPath = repo
              ? getRepositoryDetailPath(repo.repo_type, ownerHandle, repo.slug)
              : null;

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
                      Added {formatRelativeTime(item.created_at)}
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
                          {ownerHandle}/{repo.slug}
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
                    <p className="text-xs text-gray-500 italic">
                      Referenced repository is private or no longer available.
                    </p>
                  )}

                  {editingItemId === item.id && isOwner ? (
                    <form
                      onSubmit={(e) => void handleSaveItemNote(e, item.id)}
                      className="mt-3 space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-2.5"
                    >
                      <textarea
                        rows={2}
                        maxLength={500}
                        value={itemNoteDraft}
                        onChange={(e) => setItemNoteDraft(e.target.value)}
                        placeholder="Add curator note for this item..."
                        className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingItemId(null)}
                          className="rounded px-2 py-1 text-xs text-gray-600 hover:bg-white"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingItemNote}
                          className="rounded bg-gray-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-gray-800"
                        >
                          {savingItemNote ? 'Saving...' : 'Save note'}
                        </button>
                      </div>
                    </form>
                  ) : item.note ? (
                    <div className="mt-2.5 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-700 whitespace-pre-wrap">
                      {item.note}
                    </div>
                  ) : null}
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-3">
                  {repo ? (
                    <div className="flex items-center gap-1.5">
                      <LikeButton
                        repositoryId={repo.id}
                        initialLikesCount={likeStatusMap[repo.id]?.likesCount ?? repo.likes_count}
                        initialLiked={likeStatusMap[repo.id]?.liked ?? false}
                        skipInitialFetch
                        size="sm"
                        onNavigate={onNavigate}
                      />
                      <BookmarkButton
                        repositoryId={repo.id}
                        initialBookmarked={bookmarkStatusMap[repo.id] ?? false}
                        skipInitialFetch
                        size="sm"
                        onNavigate={onNavigate}
                      />
                    </div>
                  ) : (
                    <span />
                  )}

                  {isOwner && (
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingItemId(item.id);
                          setItemNoteDraft(item.note || '');
                        }}
                        className="font-medium text-gray-600 hover:text-gray-950"
                      >
                        {item.note ? 'Edit note' : 'Add note'}
                      </button>
                      <button
                        type="button"
                        disabled={removingItemId === item.id}
                        onClick={() => void handleRemoveItem(item.id)}
                        className="font-medium text-red-600 hover:text-red-800 disabled:opacity-60"
                      >
                        {removingItemId === item.id ? 'Removing...' : 'Remove'}
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </main>
  );
};
