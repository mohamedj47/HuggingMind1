import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Globe,
  Loader2,
  Lock,
  Plus,
  Save,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import {
  REPO_SLUG_REGEX,
  deleteRepository,
  normalizeRepositorySlug,
  sanitizeRepositoryTags,
  updateRepository,
  validateDefaultBranch,
  validateRepositoryName,
} from '../../services/repositoryService';
import type { RepositoryRow, VisibilityType } from '../../types/database';

interface RepositorySettingsPanelProps {
  repository: RepositoryRow;
  onUpdated: (updated: RepositoryRow, previousSlug: string) => Promise<void> | void;
  onDeleted: () => void;
}

const LICENSE_OPTIONS = [
  { value: '', label: 'Not specified' },
  { value: 'mit', label: 'MIT License' },
  { value: 'apache-2.0', label: 'Apache 2.0' },
  { value: 'cc-by-4.0', label: 'CC BY 4.0' },
  { value: 'cc-by-nc-4.0', label: 'CC BY-NC 4.0' },
  { value: 'gpl-3.0', label: 'GPL 3.0' },
  { value: 'bsd-3-clause', label: 'BSD 3-Clause' },
  { value: 'other', label: 'Other / Custom' },
];

const MODEL_TASK_OPTIONS = [
  '',
  'text-generation',
  'text-classification',
  'image-text-to-text',
  'text-to-image',
  'feature-extraction',
  'automatic-speech-recognition',
  'translation',
  'summarization',
];

const MODEL_LIBRARY_OPTIONS = [
  '',
  'transformers',
  'pytorch',
  'safetensors',
  'diffusers',
  'gguf',
  'onnx',
  'mlx',
];

const DATASET_TASK_OPTIONS = [
  '',
  'text-generation',
  'question-answering',
  'text-classification',
  'summarization',
  'translation',
  'image-classification',
  'tabular-classification',
];

const DATASET_FORMAT_OPTIONS = ['', 'datasets', 'parquet', 'jsonl', 'csv', 'arrow'];

const SPACE_SDK_OPTIONS = [
  { value: 'static', label: 'Static HTML / CSS / JS (Browser Sandbox)' },
  { value: 'gradio-lite', label: 'Gradio-Lite (Browser Wasm)' },
  { value: 'pyodide', label: 'Pyodide Python (Browser Wasm)' },
  { value: 'webgpu', label: 'WebGPU Browser App' },
  { value: 'gradio', label: 'Gradio Server (External / Source)' },
  { value: 'streamlit', label: 'Streamlit Server (External / Source)' },
  { value: 'docker', label: 'Docker Container (External / Source)' },
];

export const RepositorySettingsPanel: React.FC<RepositorySettingsPanelProps> = ({
  repository,
  onUpdated,
  onDeleted,
}) => {
  const [name, setName] = useState(repository.name);
  const [slug, setSlug] = useState(repository.slug);
  const [visibility, setVisibility] = useState<VisibilityType>(repository.visibility);
  const [description, setDescription] = useState(repository.description || '');
  const [task, setTask] = useState(repository.task || '');
  const [library, setLibrary] = useState(repository.library || '');
  const [sdk, setSdk] = useState(repository.sdk || 'gradio');
  const [license, setLicense] = useState(repository.license || '');
  const [defaultBranch, setDefaultBranch] = useState(repository.default_branch || 'main');
  const [tags, setTags] = useState<string[]>(repository.tags || []);
  const [tagInput, setTagInput] = useState('');

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  // Danger Zone Delete Repo state
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirmSlug, setDeleteConfirmSlug] = useState('');
  const [deletingRepo, setDeletingRepo] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const saveInFlightRef = useRef(false);
  const deleteInFlightRef = useRef(false);

  useEffect(() => {
    setName(repository.name);
    setSlug(repository.slug);
    setVisibility(repository.visibility);
    setDescription(repository.description || '');
    setTask(repository.task || '');
    setLibrary(repository.library || '');
    setSdk(repository.sdk || 'gradio');
    setLicense(repository.license || '');
    setDefaultBranch(repository.default_branch || 'main');
    setTags(repository.tags || []);
    setDeleteConfirmSlug('');
    setDeleteOpen(false);
    setDeleteError(null);
  }, [repository]);

  const handleAddTag = () => {
    const rawParts = tagInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    if (rawParts.length === 0) return;
    setTags((prev) => sanitizeRepositoryTags([...prev, ...rawParts]));
    setTagInput('');
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setTags((prev) => prev.filter((t) => t !== tagToRemove));
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saveInFlightRef.current || saving) return;

    setSaveError(null);
    setSaveSuccess(null);

    let validatedName: string;
    let normalizedSlug: string;
    let validatedBranch: string;

    try {
      validatedName = validateRepositoryName(name);
      normalizedSlug = normalizeRepositorySlug(slug);
      validatedBranch = validateDefaultBranch(defaultBranch);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Invalid repository settings.');
      return;
    }

    const pendingExtraTags = tagInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const mergedTags = sanitizeRepositoryTags([...tags, ...pendingExtraTags]);

    saveInFlightRef.current = true;
    setSaving(true);
    try {
      const previousSlug = repository.slug;
      const updated = await updateRepository(repository.id, {
        name: validatedName,
        slug: normalizedSlug,
        visibility,
        description: description.trim() || null,
        task: repository.repo_type === 'space' ? null : task.trim() || null,
        library: repository.repo_type === 'space' ? null : library.trim() || null,
        sdk: repository.repo_type === 'space' ? sdk.trim() || 'gradio' : null,
        license: license.trim() || null,
        defaultBranch: validatedBranch,
        tags: mergedTags,
      });
      setTags(updated.tags || []);
      setTagInput('');
      setSaveSuccess('Repository settings updated successfully.');
      await onUpdated(updated, previousSlug);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save repository settings.');
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  };

  const handleDeleteRepository = async () => {
    if (deleteInFlightRef.current || deletingRepo) return;
    if (deleteConfirmSlug.trim() !== repository.slug) {
      setDeleteError(`Please type "${repository.slug}" exactly to confirm deletion.`);
      return;
    }

    deleteInFlightRef.current = true;
    setDeletingRepo(true);
    setDeleteError(null);
    try {
      await deleteRepository(repository.id);
      onDeleted();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Unable to delete repository.');
      deleteInFlightRef.current = false;
      setDeletingRepo(false);
    }
  };

  const taskOptions = repository.repo_type === 'dataset' ? DATASET_TASK_OPTIONS : MODEL_TASK_OPTIONS;
  const libraryOptions =
    repository.repo_type === 'dataset' ? DATASET_FORMAT_OPTIONS : MODEL_LIBRARY_OPTIONS;
  const normalizedLiveSlug = slug.trim().toLowerCase();
  const slugValid = !normalizedLiveSlug || REPO_SLUG_REGEX.test(normalizedLiveSlug);

  return (
    <div className="space-y-6">
      {/* General Settings Form */}
      <section className="rounded-2xl border border-gray-200 bg-white p-6">
        <div className="flex items-center gap-2 border-b border-gray-100 pb-4">
          <Settings className="h-4 w-4 text-gray-500" />
          <h2 className="text-base font-semibold text-gray-900">Repository Settings</h2>
        </div>

        <form onSubmit={handleSaveSettings} className="mt-5 space-y-5">
          {saveError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{saveError}</span>
            </div>
          )}

          {saveSuccess && (
            <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{saveSuccess}</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="settings-repo-name" className="block text-xs font-semibold text-gray-800">
                Repository name *
              </label>
              <input
                id="settings-repo-name"
                type="text"
                required
                disabled={saving}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none disabled:bg-gray-100"
              />
            </div>

            <div>
              <label htmlFor="settings-repo-slug" className="block text-xs font-semibold text-gray-800">
                Slug *
              </label>
              <input
                id="settings-repo-slug"
                type="text"
                required
                disabled={saving}
                value={slug}
                onChange={(e) => setSlug(e.target.value.toLowerCase())}
                className="mt-1 h-10 w-full rounded-lg border border-gray-300 bg-white px-3 font-mono text-sm text-gray-900 focus:border-gray-900 focus:outline-none disabled:bg-gray-100"
              />
              {!slugValid && (
                <p className="mt-1 text-xs font-medium text-red-700">
                  Slug must be 2–99 lowercase characters (letters, numbers, dots, underscores, hyphens).
                </p>
              )}
              {slugValid && normalizedLiveSlug && normalizedLiveSlug !== repository.slug && (
                <p className="mt-1 text-xs text-amber-700">
                  Changing the slug updates this repository&apos;s URL path.
                </p>
              )}
            </div>
          </div>

          {/* Visibility */}
          <div>
            <span className="block text-xs font-semibold text-gray-800">Visibility</span>
            <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => setVisibility('public')}
                className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-left transition-colors ${
                  visibility === 'public'
                    ? 'border-gray-900 bg-gray-50'
                    : 'border-gray-200 bg-white hover:bg-gray-50'
                }`}
              >
                <Globe className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                <div>
                  <span className="block text-xs font-semibold text-gray-900">Public</span>
                  <span className="block text-xs text-gray-600">
                    Visible to everyone and downloadable via Signed URLs.
                  </span>
                </div>
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={() => setVisibility('private')}
                className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-left transition-colors ${
                  visibility === 'private'
                    ? 'border-gray-900 bg-gray-50'
                    : 'border-gray-200 bg-white hover:bg-gray-50'
                }`}
              >
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <div>
                  <span className="block text-xs font-semibold text-gray-900">Private</span>
                  <span className="block text-xs text-gray-600">
                    Only you can view files, versions, and metadata.
                  </span>
                </div>
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="settings-repo-desc" className="block text-xs font-semibold text-gray-800">
              Description
            </label>
            <textarea
              id="settings-repo-desc"
              rows={3}
              disabled={saving}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Summarize purpose, training setup, or usage notes"
              className="mt-1 w-full rounded-lg border border-gray-300 bg-white p-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none disabled:bg-gray-100"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {repository.repo_type === 'space' ? (
              <div>
                <label htmlFor="settings-repo-sdk" className="block text-xs font-semibold text-gray-800">
                  Space SDK
                </label>
                <select
                  id="settings-repo-sdk"
                  disabled={saving}
                  value={sdk}
                  onChange={(e) => setSdk(e.target.value)}
                  className="mt-1 h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                >
                  {SPACE_SDK_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <>
                <div>
                  <label htmlFor="settings-repo-task" className="block text-xs font-semibold text-gray-800">
                    Task
                  </label>
                  <select
                    id="settings-repo-task"
                    disabled={saving}
                    value={task}
                    onChange={(e) => setTask(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                  >
                    <option value="">Not specified</option>
                    {taskOptions
                      .filter(Boolean)
                      .map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="settings-repo-library" className="block text-xs font-semibold text-gray-800">
                    {repository.repo_type === 'dataset' ? 'Format / Library' : 'Library'}
                  </label>
                  <select
                    id="settings-repo-library"
                    disabled={saving}
                    value={library}
                    onChange={(e) => setLibrary(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                  >
                    <option value="">Not specified</option>
                    {libraryOptions
                      .filter(Boolean)
                      .map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                  </select>
                </div>
              </>
            )}

            <div>
              <label htmlFor="settings-repo-license" className="block text-xs font-semibold text-gray-800">
                License
              </label>
              <select
                id="settings-repo-license"
                disabled={saving}
                value={license}
                onChange={(e) => setLicense(e.target.value)}
                className="mt-1 h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              >
                {LICENSE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="settings-repo-branch" className="block text-xs font-semibold text-gray-800">
                Default branch
              </label>
              <input
                id="settings-repo-branch"
                type="text"
                disabled={saving}
                value={defaultBranch}
                onChange={(e) => setDefaultBranch(e.target.value)}
                className="mt-1 h-10 w-full rounded-lg border border-gray-300 bg-white px-3 font-mono text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              />
            </div>
          </div>

          {/* Tags */}
          <div>
            <label htmlFor="settings-repo-tags" className="block text-xs font-semibold text-gray-800">
              Tags
            </label>
            <div className="mt-1 flex gap-2">
              <input
                id="settings-repo-tags"
                type="text"
                disabled={saving}
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddTag();
                  }
                }}
                placeholder="Add tag (comma-separated or Enter)"
                className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              />
              <button
                type="button"
                disabled={saving || !tagInput.trim()}
                onClick={handleAddTag}
                className="inline-flex h-10 shrink-0 items-center gap-1 rounded-lg border border-gray-300 bg-white px-3 text-xs font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add</span>
              </button>
            </div>

            {tags.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-gray-50 px-2 py-1 font-mono text-xs text-gray-800"
                  >
                    <span>{tag}</span>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleRemoveTag(tag)}
                      aria-label={`Remove tag ${tag}`}
                      className="text-gray-400 hover:text-red-700"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="flex justify-end border-t border-gray-100 pt-4">
            <button
              type="submit"
              disabled={saving || !slugValid}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-gray-900 px-5 py-2 text-xs font-semibold text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <>
                  <Save className="h-4 w-4" />
                  <span>Save settings</span>
                </>
              )}
            </button>
          </div>
        </form>
      </section>

      {/* Danger Zone: Delete Repository */}
      <section className="rounded-2xl border border-red-200 bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-red-800">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <h3 className="text-base font-semibold">Danger Zone</h3>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-gray-600">
              Deleting this repository permanently removes all versions, file metadata, and Storage
              objects inside <code className="font-mono">{repository.slug}</code>. This action
              cannot be undone.
            </p>
          </div>

          {!deleteOpen && (
            <button
              type="button"
              onClick={() => {
                setDeleteError(null);
                setDeleteConfirmSlug('');
                setDeleteOpen(true);
              }}
              className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg border border-red-300 bg-white px-4 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Delete repository</span>
            </button>
          )}
        </div>

        {deleteOpen && (
          <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4 space-y-3">
            {deleteError && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-lg border border-red-300 bg-white p-2.5 text-xs text-red-800"
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{deleteError}</span>
              </div>
            )}

            <div>
              <label
                htmlFor="confirm-delete-repo-slug"
                className="block text-xs font-semibold text-red-900"
              >
                Type <code className="font-mono">{repository.slug}</code> to confirm deletion:
              </label>
              <input
                id="confirm-delete-repo-slug"
                type="text"
                disabled={deletingRepo}
                value={deleteConfirmSlug}
                onChange={(e) => setDeleteConfirmSlug(e.target.value)}
                placeholder={repository.slug}
                className="mt-1.5 h-10 w-full rounded-lg border border-red-300 bg-white px-3 font-mono text-sm text-gray-900 focus:border-red-700 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={deletingRepo}
                onClick={() => {
                  setDeleteOpen(false);
                  setDeleteConfirmSlug('');
                  setDeleteError(null);
                }}
                className="min-h-[36px] rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingRepo || deleteConfirmSlug.trim() !== repository.slug}
                onClick={handleDeleteRepository}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-red-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {deletingRepo ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Deleting repository...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Permanently delete</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
