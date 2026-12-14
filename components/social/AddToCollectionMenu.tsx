import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookMarked,
  Check,
  FolderPlus,
  Globe,
  Loader2,
  Lock,
  LogIn,
  Plus,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  addRepositoryToCollection,
  createCollection,
  getUserCollectionsForRepository,
  removeCollectionItem,
} from '../../services/collectionService';
import type { CollectionRow, VisibilityType } from '../../types/database';

interface AddToCollectionMenuProps {
  repositoryId: string;
  repositoryVisibility: VisibilityType;
  redirectPath: string;
  onNavigate: (path: string) => void;
}

export const AddToCollectionMenu: React.FC<AddToCollectionMenuProps> = ({
  repositoryId,
  repositoryVisibility,
  redirectPath,
  onNavigate,
}) => {
  const { isAuthenticated, user, loading: authLoading } = useAuth();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<Array<{ collection: CollectionRow; itemId: string | null }>>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newVisibility, setNewVisibility] = useState<VisibilityType>(
    repositoryVisibility === 'private' ? 'private' : 'public'
  );
  const [creatingSubmit, setCreatingSubmit] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);

  const loadList = useCallback(async () => {
    if (!isAuthenticated || !user) return;
    setLoading(true);
    setError(null);
    try {
      const list = await getUserCollectionsForRepository(repositoryId);
      setItems(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load your collections.');
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated, user, repositoryId]);

  useEffect(() => {
    if (open && isAuthenticated) {
      void loadList();
    }
  }, [open, isAuthenticated, loadList]);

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

  const handleToggleCollection = async (entry: {
    collection: CollectionRow;
    itemId: string | null;
  }) => {
    if (busyId) return;
    setBusyId(entry.collection.id);
    setError(null);
    try {
      if (entry.itemId) {
        await removeCollectionItem(entry.itemId);
        setItems((prev) =>
          prev.map((row) =>
            row.collection.id === entry.collection.id ? { ...row, itemId: null } : row
          )
        );
      } else {
        const res = await addRepositoryToCollection({
          collectionId: entry.collection.id,
          repositoryId,
        });
        setItems((prev) =>
          prev.map((row) =>
            row.collection.id === entry.collection.id ? { ...row, itemId: res.item.id } : row
          )
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update collection.');
    } finally {
      setBusyId(null);
    }
  };

  const handleQuickCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingSubmit) return;
    const trimmed = newTitle.trim();
    if (!trimmed) {
      setError('Enter a collection title.');
      return;
    }

    setCreatingSubmit(true);
    setError(null);
    try {
      const created = await createCollection({
        title: trimmed,
        visibility: newVisibility,
      });
      const added = await addRepositoryToCollection({
        collectionId: created.id,
        repositoryId,
      });
      setItems((prev) => [{ collection: created, itemId: added.item.id }, ...prev]);
      setNewTitle('');
      setCreating(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create collection.');
    } finally {
      setCreatingSubmit(false);
    }
  };

  const membershipCount = items.filter((entry) => Boolean(entry.itemId)).length;

  return (
    <div ref={containerRef} className="relative inline-flex">
      <button
        type="button"
        disabled={authLoading}
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label="Add repository to collection"
        className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 whitespace-nowrap"
      >
        <FolderPlus className="h-4 w-4 text-gray-500" />
        <span className="hidden sm:inline">Collect</span>
        {membershipCount > 0 && (
          <span className="font-semibold text-indigo-700 tabular-nums">({membershipCount})</span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Add to collection"
          className="absolute top-full right-0 z-30 mt-2 w-72 rounded-xl border border-gray-200 bg-white p-3.5 text-left shadow-xl sm:w-80"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-gray-100 pb-2">
            <span className="text-xs font-bold text-gray-900">Add to Collection</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close collection menu"
              className="rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {!isAuthenticated ? (
            <div className="space-y-2.5">
              <p className="text-xs text-gray-600">
                Sign in to organize repositories into public or private collections.
              </p>
              <a
                href={`/login?redirect=${encodeURIComponent(redirectPath)}`}
                onClick={(e) => {
                  e.preventDefault();
                  setOpen(false);
                  onNavigate(`/login?redirect=${encodeURIComponent(redirectPath)}`);
                }}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-800"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>Sign in</span>
              </a>
            </div>
          ) : (
            <>
              {error && (
                <div className="mb-2.5 flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-800">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {loading ? (
                <div className="flex items-center justify-center py-6">
                  <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
                </div>
              ) : items.length === 0 ? (
                <div className="py-4 text-center">
                  <BookMarked className="mx-auto mb-1.5 h-6 w-6 text-gray-300" />
                  <p className="text-xs text-gray-600">You don’t have any collections yet.</p>
                </div>
              ) : (
                <ul className="max-h-52 space-y-1.5 overflow-y-auto pr-0.5">
                  {items.map((entry) => {
                    const isMember = Boolean(entry.itemId);
                    const isBusy = busyId === entry.collection.id;
                    const blockedPrivateToPublic =
                      repositoryVisibility === 'private' &&
                      entry.collection.visibility === 'public' &&
                      !isMember;

                    return (
                      <li key={entry.collection.id}>
                        <button
                          type="button"
                          disabled={Boolean(busyId) || blockedPrivateToPublic}
                          onClick={() => void handleToggleCollection(entry)}
                          title={
                            blockedPrivateToPublic
                              ? 'Private repositories cannot be added to public collections'
                              : undefined
                          }
                          className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${
                            isMember
                              ? 'border-indigo-200 bg-indigo-50/70 text-indigo-950'
                              : 'border-gray-200 bg-white text-gray-800 hover:bg-gray-50'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-semibold">{entry.collection.title}</p>
                            <p className="mt-0.5 flex items-center gap-1 text-[11px] text-gray-500">
                              {entry.collection.visibility === 'private' ? (
                                <Lock className="h-3 w-3 text-amber-700" />
                              ) : (
                                <Globe className="h-3 w-3 text-emerald-700" />
                              )}
                              <span className="capitalize">{entry.collection.visibility}</span>
                            </p>
                          </div>
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded border border-gray-300 bg-white">
                            {isBusy ? (
                              <Loader2 className="h-3 w-3 animate-spin text-gray-500" />
                            ) : isMember ? (
                              <Check className="h-3.5 w-3.5 text-indigo-700" />
                            ) : null}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}

              <div className="mt-3 border-t border-gray-100 pt-2.5">
                {creating ? (
                  <form onSubmit={(e) => void handleQuickCreate(e)} className="space-y-2">
                    <input
                      type="text"
                      maxLength={120}
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      placeholder="New collection title..."
                      className="h-8 w-full rounded-lg border border-gray-300 px-2.5 text-xs text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <select
                        value={newVisibility}
                        onChange={(e) =>
                          setNewVisibility(e.target.value === 'private' ? 'private' : 'public')
                        }
                        aria-label="New collection visibility"
                        className="h-8 rounded-lg border border-gray-300 bg-white px-2 text-xs text-gray-800"
                      >
                        <option value="public" disabled={repositoryVisibility === 'private'}>
                          Public
                        </option>
                        <option value="private">Private</option>
                      </select>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setCreating(false)}
                          className="min-h-[30px] rounded-md px-2 text-xs text-gray-600 hover:bg-gray-100"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={creatingSubmit || !newTitle.trim()}
                          className="min-h-[30px] rounded-md bg-gray-900 px-2.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-60"
                        >
                          {creatingSubmit ? 'Creating...' : 'Create & add'}
                        </button>
                      </div>
                    </div>
                  </form>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setCreating(true)}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-gray-800 hover:text-gray-950"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>New collection</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onNavigate('/collections');
                      }}
                      className="text-xs font-medium text-indigo-700 hover:underline"
                    >
                      Manage all
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
