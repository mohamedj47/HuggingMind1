import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FolderOpen,
  GitBranch,
  History,
  Loader2,
  Plus,
  Star,
} from 'lucide-react';
import {
  createRepositoryVersion,
  normalizeRepositoryVersionTag,
  switchRepositoryVersion,
} from '../../services/repositoryService';
import type { RepositoryVersionRow } from '../../types/database';

interface RepositoryVersionsPanelProps {
  repositoryId: string;
  versions: RepositoryVersionRow[];
  selectedVersionId: string | null;
  isOwner: boolean;
  onSelectVersion: (versionId: string) => void;
  onVersionsUpdated: (preferredSelectedVersionId?: string) => Promise<void>;
}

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

export const RepositoryVersionsPanel: React.FC<RepositoryVersionsPanelProps> = ({
  repositoryId,
  versions,
  selectedVersionId,
  isOwner,
  onSelectVersion,
  onVersionsUpdated,
}) => {
  const [createOpen, setCreateOpen] = useState(false);
  const [versionTag, setVersionTag] = useState('');
  const [commitMessage, setCommitMessage] = useState('');
  const [creating, setCreating] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const createInFlightRef = useRef(false);
  const switchInFlightRef = useRef(false);

  const tagValidationError = useMemo(() => {
    const trimmed = versionTag.trim();
    if (!trimmed) return null;
    try {
      const normalized = normalizeRepositoryVersionTag(trimmed);
      const exists = versions.some(
        (v) => v.version_tag.trim().toLowerCase() === normalized.toLowerCase()
      );
      if (exists) {
        return `Version "${normalized}" already exists in this repository.`;
      }
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Invalid version tag.';
    }
  }, [versionTag, versions]);

  const handleCreateVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner || createInFlightRef.current || creating) return;
    setError(null);
    setSuccess(null);

    let normalizedTag: string;
    try {
      normalizedTag = normalizeRepositoryVersionTag(versionTag);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid version tag.');
      return;
    }

    if (versions.some((v) => v.version_tag.trim().toLowerCase() === normalizedTag.toLowerCase())) {
      setError(`Version "${normalizedTag}" already exists in this repository.`);
      return;
    }

    createInFlightRef.current = true;
    setCreating(true);
    try {
      const created = await createRepositoryVersion({
        repositoryId,
        versionTag: normalizedTag,
        commitMessage,
      });
      setVersionTag('');
      setCommitMessage('');
      setCreateOpen(false);
      setSuccess(
        `Created version ${created.version_tag}. Latest release remains unchanged until you promote it.`
      );
      await onVersionsUpdated(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create version.');
    } finally {
      createInFlightRef.current = false;
      setCreating(false);
    }
  };

  const handleSwitchLatest = async (version: RepositoryVersionRow) => {
    if (!isOwner || version.is_latest || switchInFlightRef.current || switchingId) return;
    switchInFlightRef.current = true;
    setSwitchingId(version.id);
    setError(null);
    setSuccess(null);
    try {
      const promoted = await switchRepositoryVersion(repositoryId, version.id);
      setSuccess(
        `Switched latest release to ${promoted.version_tag}. File Browser now displays ${promoted.version_tag}.`
      );
      await onVersionsUpdated(promoted.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch latest repository version.');
    } finally {
      switchInFlightRef.current = false;
      setSwitchingId(null);
    }
  };

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-gray-500" />
          <h2 className="text-base font-semibold text-gray-900">Repository Versions</h2>
          <span className="text-xs text-gray-500 tabular-nums">
            ({versions.length} {versions.length === 1 ? 'version' : 'versions'})
          </span>
        </div>

        {isOwner && (
          <button
            type="button"
            onClick={() => {
              setError(null);
              setCreateOpen((prev) => !prev);
            }}
            aria-expanded={createOpen}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{createOpen ? 'Cancel' : 'New version'}</span>
          </button>
        )}
      </div>

      {/* Owner New Version Form */}
      {isOwner && createOpen && (
        <form
          onSubmit={handleCreateVersion}
          className="mt-4 rounded-xl border border-gray-200 bg-gray-50 p-4 space-y-3"
        >
          <div>
            <h3 className="text-sm font-semibold text-gray-900">Create new version</h3>
            <p className="mt-0.5 text-xs text-gray-600">
              Creates a new version tag while preserving all existing releases and files. The
              current Latest release will not change automatically.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="new-version-tag"
                className="block text-xs font-semibold text-gray-800"
              >
                Version tag *
              </label>
              <input
                id="new-version-tag"
                type="text"
                required
                disabled={creating}
                value={versionTag}
                onChange={(e) => setVersionTag(e.target.value)}
                placeholder="e.g. v1.1.0 or v2.0.0"
                className="mt-1 h-10 w-full rounded-lg border border-gray-300 bg-white px-3 font-mono text-xs text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none disabled:bg-gray-100"
              />
              {tagValidationError && (
                <p className="mt-1 text-xs font-medium text-red-700">{tagValidationError}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="new-version-message"
                className="block text-xs font-semibold text-gray-800"
              >
                Commit message
              </label>
              <input
                id="new-version-message"
                type="text"
                disabled={creating}
                maxLength={500}
                value={commitMessage}
                onChange={(e) => setCommitMessage(e.target.value)}
                placeholder="Describe changes in this release"
                className="mt-1 h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-xs text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none disabled:bg-gray-100"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={creating}
              onClick={() => setCreateOpen(false)}
              className="min-h-[36px] rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating || !versionTag.trim() || Boolean(tagValidationError)}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {creating ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Creating...</span>
                </>
              ) : (
                <>
                  <GitBranch className="h-3.5 w-3.5" />
                  <span>Create version</span>
                </>
              )}
            </button>
          </div>
        </form>
      )}

      {error && (
        <div
          role="alert"
          className="mt-4 flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="shrink-0 font-semibold underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {success && (
        <div className="mt-4 flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{success}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccess(null)}
            className="shrink-0 font-semibold underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Version List */}
      {versions.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500">No versions recorded for this repository yet.</p>
      ) : (
        <ul className="mt-4 divide-y divide-gray-100 rounded-xl border border-gray-200">
          {versions.map((ver) => {
            const isSelected = ver.id === selectedVersionId;
            const isSwitchingThis = switchingId === ver.id;
            return (
              <li
                key={ver.id}
                className={`flex flex-col justify-between gap-3 px-4 py-3.5 transition-colors sm:flex-row sm:items-center ${
                  isSelected ? 'bg-amber-50/50' : 'bg-white hover:bg-gray-50/70'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold text-gray-900">
                      {ver.version_tag}
                    </span>
                    {ver.is_latest && (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                        <Star className="h-3 w-3" />
                        <span>Latest release</span>
                      </span>
                    )}
                    {isSelected && (
                      <span className="inline-flex items-center gap-1 rounded bg-gray-900 px-2 py-0.5 text-[11px] font-semibold text-white">
                        <FolderOpen className="h-3 w-3" />
                        <span>Viewing files</span>
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-gray-700">
                    {ver.commit_message || 'Version release'}
                  </p>
                  <p className="mt-0.5 text-[11px] text-gray-500 tabular-nums">
                    Created {formatDateTime(ver.created_at)}
                    {ver.commit_hash ? ` · Commit ${ver.commit_hash}` : ''}
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isSelected}
                    onClick={() => onSelectVersion(ver.id)}
                    className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                      isSelected
                        ? 'border-gray-300 bg-gray-100 text-gray-500 cursor-default'
                        : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50'
                    }`}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>{isSelected ? 'Selected' : 'Browse files'}</span>
                  </button>

                  {isOwner && !ver.is_latest && (
                    <button
                      type="button"
                      disabled={Boolean(switchingId) || creating}
                      onClick={() => handleSwitchLatest(ver)}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-50 whitespace-nowrap"
                    >
                      {isSwitchingThis ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          <span>Switching...</span>
                        </>
                      ) : (
                        <>
                          <Star className="h-3.5 w-3.5" />
                          <span>Set as latest</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
