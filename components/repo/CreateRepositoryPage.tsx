import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Box,
  Database,
  Globe,
  LayoutGrid,
  Loader2,
  Lock,
  Plus,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import {
  REPO_SLUG_REGEX,
  createRepository,
  normalizeRepositorySlug,
  sanitizeRepositoryTags,
  uploadRepositoryTextFile,
  validateDefaultBranch,
  validateRepositoryName,
} from '../../services/repositoryService';
import type { RepositoryType, VisibilityType } from '../../types/database';
import { getRepositoryDetailPath } from '../../utils/repoRoutes';
import { STARTER_SPACE_TEMPLATES } from '../../utils/spaceRuntime';
import { SupabaseSetupNotice } from '../auth/SupabaseSetupNotice';

interface CreateRepositoryPageProps {
  onNavigate: (path: string) => void;
  initialType?: RepositoryType;
}

const REPO_TYPES: Array<{
  value: RepositoryType;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    value: 'model',
    label: 'Model',
    subtitle: 'AI weights, fine-tunes, adapters, or checkpoints',
    icon: Box,
  },
  {
    value: 'dataset',
    label: 'Dataset',
    subtitle: 'Training corpora, evaluation benchmarks, or structured tables',
    icon: Database,
  },
  {
    value: 'space',
    label: 'Space',
    subtitle: 'Interactive demo app powered by an SDK or container',
    icon: LayoutGrid,
  },
];

const LICENSE_OPTIONS = [
  { value: '', label: 'Select a license (optional)' },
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

type BrowserTemplateSdk = 'static' | 'gradio-lite' | 'pyodide' | 'webgpu';

function isBrowserTemplateSdk(value: string): value is BrowserTemplateSdk {
  return value === 'static' || value === 'gradio-lite' || value === 'pyodide' || value === 'webgpu';
}

function buildInitialReadme(params: {
  name: string;
  repoType: RepositoryType;
  ownerUsername: string;
  slug: string;
  description: string;
  license: string;
  task: string;
  library: string;
  sdk: string;
  tags: string[];
}): string {
  const lic = params.license || 'apache-2.0';
  const tagLines =
    params.tags.length > 0
      ? params.tags.map((t) => `  - ${t}`).join('\n')
      : `  - ${params.repoType}`;

  if (params.repoType === 'dataset') {
    return `---
license: ${lic}
task_categories:
  - ${params.task || 'text-generation'}
tags:
${tagLines}
---

# ${params.name}

${params.description || 'Structured dataset repository hosted natively on HuggingMind.'}

- **Repository**: \`${params.ownerUsername}/${params.slug}\`
- **Format**: \`${params.library || 'csv / jsonl / parquet'}\`
`;
  }
  if (params.repoType === 'space') {
    return `---
title: ${params.name}
sdk: ${params.sdk || 'static'}
license: ${lic}
tags:
${tagLines}
---

# ${params.name}

${params.description || 'Interactive HuggingMind Space application.'}

- **SDK**: \`${params.sdk || 'static'}\`
- **Repository**: \`${params.ownerUsername}/${params.slug}\`
`;
  }
  return `---
license: ${lic}
pipeline_tag: ${params.task || 'text-generation'}
library_name: ${params.library || 'transformers'}
tags:
${tagLines}
---

# ${params.name}

${params.description || 'Native HuggingMind model repository.'}

- **Repository**: \`${params.ownerUsername}/${params.slug}\`
- **Library**: \`${params.library || 'transformers'}\`
`;
}

export function suggestSlugFromName(rawName: string): string {
  const cleaned = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[-_.]+$/, '')
    .replace(/-+/g, '-')
    .slice(0, 99);
  return cleaned;
}

export const CreateRepositoryPage: React.FC<CreateRepositoryPageProps> = ({
  onNavigate,
  initialType = 'model',
}) => {
  const { isConfigured, configIssues, profile, settings, user } = useAuth();

  const [repoType, setRepoType] = useState<RepositoryType>(initialType);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState<VisibilityType>(
    settings?.default_repo_visibility === 'private' ? 'private' : 'public'
  );
  const [license, setLicense] = useState('');
  const [task, setTask] = useState('');
  const [library, setLibrary] = useState('');
  const [sdk, setSdk] = useState('static');
  const [defaultBranch, setDefaultBranch] = useState('main');
  const [tagInput, setTagInput] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [initReadme, setInitReadme] = useState(true);
  const [initSpaceStarter, setInitSpaceStarter] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submitInFlightRef = useRef(false);

  useEffect(() => {
    setRepoType(initialType);
  }, [initialType]);

  useEffect(() => {
    if (settings?.default_repo_visibility) {
      setVisibility(settings.default_repo_visibility);
    }
  }, [settings?.default_repo_visibility]);

  const ownerUsername =
    profile?.username ||
    (typeof user?.user_metadata?.username === 'string' ? user.user_metadata.username : '') ||
    '';

  const handleNameChange = (value: string) => {
    setName(value);
    if (!slugManuallyEdited) {
      setSlug(suggestSlugFromName(value));
    }
  };

  const handleSlugChange = (value: string) => {
    setSlugManuallyEdited(true);
    setSlug(value.toLowerCase().replace(/\s+/g, '-'));
  };

  const handleTypeChange = (nextType: RepositoryType) => {
    setRepoType(nextType);
    setTask('');
    setLibrary('');
    if (nextType === 'space' && !sdk) {
      setSdk('gradio');
    }
    setError(null);
  };

  const commitPendingTags = (rawInput: string, currentTags: string[]): string[] => {
    if (!rawInput.trim()) return currentTags;
    const split = rawInput
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    return sanitizeRepositoryTags([...currentTags, ...split]);
  };

  const handleAddTagFromInput = () => {
    if (!tagInput.trim()) return;
    setTags((prev) => commitPendingTags(tagInput, prev));
    setTagInput('');
  };

  const handleTagKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      handleAddTagFromInput();
    }
  };

  const handleRemoveTag = (target: string) => {
    setTags((prev) => prev.filter((item) => item !== target));
  };

  const normalizedSlugPreview = slug.trim().toLowerCase() || 'repository-slug';
  const isSlugValid = slug.trim().length > 0 && REPO_SLUG_REGEX.test(slug.trim().toLowerCase());

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitInFlightRef.current || submitting) return;

    setError(null);

    let cleanName: string;
    let cleanSlug: string;
    let cleanBranch: string;
    try {
      cleanName = validateRepositoryName(name);
      cleanSlug = normalizeRepositorySlug(slug);
      cleanBranch = validateDefaultBranch(defaultBranch);
    } catch (validationErr) {
      setError(
        validationErr instanceof Error
          ? validationErr.message
          : 'Please check your repository details.'
      );
      return;
    }

    if (!ownerUsername) {
      setError('Your user profile is still loading. Please try again in a moment.');
      return;
    }

    const finalTags = commitPendingTags(tagInput, tags);
    if (tagInput.trim()) {
      setTags(finalTags);
      setTagInput('');
    }

    submitInFlightRef.current = true;
    setSubmitting(true);
    try {
      const result = await createRepository({
        name: cleanName,
        slug: cleanSlug,
        repoType,
        visibility,
        description: description.trim() || null,
        task: repoType === 'space' ? null : task.trim() || null,
        library: repoType === 'space' ? null : library.trim() || null,
        sdk: repoType === 'space' ? sdk.trim() || 'static' : null,
        tags: finalTags,
        license: license.trim() || null,
        defaultBranch: cleanBranch,
      });

      const versionId = result.initialVersion?.id;
      if (versionId) {
        const uploadStarterWithRetry = async (
          params: Parameters<typeof uploadRepositoryTextFile>[0]
        ) => {
          try {
            await uploadRepositoryTextFile(params);
          } catch (firstErr) {
            try {
              await new Promise((r) => setTimeout(r, 250));
              await uploadRepositoryTextFile(params);
            } catch (retryErr) {
              console.warn(
                `Starter file "${params.filePath}" could not be uploaded automatically:`,
                retryErr instanceof Error ? retryErr.message : String(firstErr)
              );
            }
          }
        };

        if (initReadme) {
          await uploadStarterWithRetry({
            repositoryId: result.repository.id,
            versionId,
            filePath: 'README.md',
            mimeType: 'text/markdown; charset=utf-8',
            content: buildInitialReadme({
              name: cleanName,
              repoType,
              ownerUsername,
              slug: result.repository.slug,
              description: description.trim(),
              license: license.trim(),
              task: task.trim(),
              library: library.trim(),
              sdk: sdk.trim() || 'static',
              tags: finalTags,
            }),
          });
        }

        if (repoType === 'space' && initSpaceStarter && isBrowserTemplateSdk(sdk)) {
          const entries = STARTER_SPACE_TEMPLATES[sdk];
          for (const entry of entries) {
            await uploadStarterWithRetry({
              repositoryId: result.repository.id,
              versionId,
              filePath: entry.filePath,
              content: entry.content,
              mimeType: entry.mimeType,
            });
          }
        }
      }

      const targetPath = getRepositoryDetailPath(
        result.repository.repo_type,
        ownerUsername,
        result.repository.slug
      );
      onNavigate(targetPath);
    } catch (submitErr) {
      setError(
        submitErr instanceof Error
          ? submitErr.message
          : 'Unable to create repository. Please try again.'
      );
    } finally {
      submitInFlightRef.current = false;
      setSubmitting(false);
    }
  };

  if (!isConfigured) {
    return (
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 sm:px-6">
        <h1 className="mb-4 text-2xl font-bold text-gray-900">Create Repository</h1>
        <SupabaseSetupNotice issues={configIssues} />
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() =>
            onNavigate(ownerUsername ? `/profile/${ownerUsername}` : '/models')
          }
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>{ownerUsername ? `Back to @${ownerUsername}` : 'Back'}</span>
        </button>

        <p className="text-xs text-gray-500">
          Initial version <code className="font-mono text-gray-800">v1.0.0</code> is created automatically
        </p>
      </div>

      <div className="rounded-2xl border border-gray-200 bg-white p-6 sm:p-8">
        <div className="border-b border-gray-100 pb-5">
          <h1 className="text-2xl font-bold tracking-tight text-gray-900 text-balance">
            Create a new repository
          </h1>
          <p className="mt-1 text-sm text-gray-600">
            Publish a Model, Dataset, or Space under your HuggingMind account.
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-5 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-6">
          {/* 1. Repository Type */}
          <div>
            <span className="block text-sm font-semibold text-gray-900">Repository type</span>
            <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-3">
              {REPO_TYPES.map((item) => {
                const Icon = item.icon;
                const selected = repoType === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => handleTypeChange(item.value)}
                    aria-pressed={selected}
                    className={`flex flex-col items-start rounded-xl border p-3.5 text-left transition-colors ${
                      selected
                        ? 'border-gray-900 bg-gray-900 text-white'
                        : 'border-gray-200 bg-white text-gray-800 hover:border-gray-300 hover:bg-gray-50'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <Icon className={`h-4 w-4 ${selected ? 'text-amber-400' : 'text-gray-500'}`} />
                      <span className="text-sm font-semibold">{item.label}</span>
                    </div>
                    <span
                      className={`mt-1.5 text-xs leading-snug ${
                        selected ? 'text-gray-300' : 'text-gray-500'
                      }`}
                    >
                      {item.subtitle}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Name & Slug */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="repo-name" className="block text-sm font-semibold text-gray-900">
                Repository name <span className="text-red-600">*</span>
              </label>
              <input
                id="repo-name"
                type="text"
                required
                maxLength={120}
                value={name}
                onChange={(e) => handleNameChange(e.target.value)}
                placeholder={
                  repoType === 'model'
                    ? 'e.g. Arabic Whisper Small'
                    : repoType === 'dataset'
                      ? 'e.g. Open Instruction Corpus'
                      : 'e.g. Prompt Playground'
                }
                className="mt-1.5 h-11 w-full rounded-lg border border-gray-300 bg-white px-3.5 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="repo-slug" className="block text-sm font-semibold text-gray-900">
                Slug <span className="text-red-600">*</span>
              </label>
              <div className="mt-1.5 flex h-11 items-center overflow-hidden rounded-lg border border-gray-300 bg-white focus-within:border-gray-900">
                <span className="shrink-0 border-r border-gray-200 bg-gray-50 px-3 py-2.5 font-mono text-xs text-gray-600">
                  {ownerUsername || 'you'}/
                </span>
                <input
                  id="repo-slug"
                  type="text"
                  required
                  maxLength={99}
                  value={slug}
                  onChange={(e) => handleSlugChange(e.target.value)}
                  placeholder="my-repository"
                  className="h-full w-full min-w-0 bg-white px-3 font-mono text-sm text-gray-900 placeholder:text-gray-400 focus:outline-none"
                />
              </div>
              <p className="mt-1 text-xs text-gray-500">
                URL:{' '}
                <code className="font-mono text-gray-700">
                  /{repoType === 'model' ? 'models' : repoType === 'dataset' ? 'datasets' : 'spaces'}/
                  {ownerUsername || 'username'}/{normalizedSlugPreview}
                </code>
                {slug.length > 0 && !isSlugValid && (
                  <span className="ml-2 text-red-700">
                    (2–99 chars: a-z, 0-9, ., _, -)
                  </span>
                )}
              </p>
            </div>
          </div>

          {/* 3. Description */}
          <div>
            <label htmlFor="repo-description" className="block text-sm font-semibold text-gray-900">
              Description
            </label>
            <textarea
              id="repo-description"
              rows={3}
              maxLength={2000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Briefly describe what this repository contains, its intended use, or architecture..."
              className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3.5 py-2.5 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
            />
          </div>

          {/* 4. Type-specific fields */}
          {repoType === 'space' ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="repo-sdk" className="block text-sm font-semibold text-gray-900">
                  Space SDK
                </label>
                <select
                  id="repo-sdk"
                  value={sdk}
                  onChange={(e) => setSdk(e.target.value)}
                  className="mt-1.5 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                >
                  {SPACE_SDK_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="repo-license" className="block text-sm font-semibold text-gray-900">
                  License
                </label>
                <select
                  id="repo-license"
                  value={license}
                  onChange={(e) => setLicense(e.target.value)}
                  className="mt-1.5 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                >
                  {LICENSE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label htmlFor="repo-task" className="block text-sm font-semibold text-gray-900">
                  {repoType === 'model' ? 'Primary task' : 'Dataset task'}
                </label>
                <select
                  id="repo-task"
                  value={task}
                  onChange={(e) => setTask(e.target.value)}
                  className="mt-1.5 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                >
                  <option value="">Optional</option>
                  {(repoType === 'model' ? MODEL_TASK_OPTIONS : DATASET_TASK_OPTIONS)
                    .filter(Boolean)
                    .map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label htmlFor="repo-library" className="block text-sm font-semibold text-gray-900">
                  {repoType === 'model' ? 'Library / Framework' : 'Format / Library'}
                </label>
                <select
                  id="repo-library"
                  value={library}
                  onChange={(e) => setLibrary(e.target.value)}
                  className="mt-1.5 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                >
                  <option value="">Optional</option>
                  {(repoType === 'model' ? MODEL_LIBRARY_OPTIONS : DATASET_FORMAT_OPTIONS)
                    .filter(Boolean)
                    .map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label htmlFor="repo-license" className="block text-sm font-semibold text-gray-900">
                  License
                </label>
                <select
                  id="repo-license"
                  value={license}
                  onChange={(e) => setLicense(e.target.value)}
                  className="mt-1.5 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
                >
                  {LICENSE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {/* 5. Tags & Default Branch */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="repo-tags" className="block text-sm font-semibold text-gray-900">
                Tags
              </label>
              <div className="mt-1.5 flex gap-2">
                <input
                  id="repo-tags"
                  type="text"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={handleTagKeyDown}
                  placeholder="e.g. arabic, llm, benchmark (press Enter)"
                  className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3.5 text-sm text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleAddTagFromInput}
                  className="inline-flex h-11 shrink-0 items-center gap-1 rounded-lg border border-gray-300 bg-white px-3.5 text-sm font-medium text-gray-800 hover:bg-gray-50"
                >
                  <Plus className="h-4 w-4" />
                  <span>Add</span>
                </button>
              </div>
              {tags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {tags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => handleRemoveTag(tag)}
                      title={`Remove ${tag}`}
                      className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-gray-50 px-2.5 py-1 text-xs font-medium text-gray-700 hover:border-gray-300 hover:bg-gray-100"
                    >
                      <span>{tag}</span>
                      <X className="h-3 w-3 text-gray-500" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label htmlFor="repo-branch" className="block text-sm font-semibold text-gray-900">
                Default branch
              </label>
              <input
                id="repo-branch"
                type="text"
                maxLength={64}
                value={defaultBranch}
                onChange={(e) => setDefaultBranch(e.target.value)}
                className="mt-1.5 h-11 w-full rounded-lg border border-gray-300 bg-white px-3.5 font-mono text-sm text-gray-900 focus:border-gray-900 focus:outline-none"
              />
            </div>
          </div>

          {/* 6. Visibility */}
          <div>
            <span className="block text-sm font-semibold text-gray-900">Visibility</span>
            <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setVisibility('public')}
                aria-pressed={visibility === 'public'}
                className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition-colors ${
                  visibility === 'public'
                    ? 'border-gray-900 bg-gray-50'
                    : 'border-gray-200 bg-white hover:bg-gray-50'
                }`}
              >
                <Globe className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                <div>
                  <span className="block text-sm font-semibold text-gray-900">Public</span>
                  <span className="mt-0.5 block text-xs text-gray-600">
                    Anyone on the internet can discover and view this repository.
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setVisibility('private')}
                aria-pressed={visibility === 'private'}
                className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition-colors ${
                  visibility === 'private'
                    ? 'border-gray-900 bg-gray-50'
                    : 'border-gray-200 bg-white hover:bg-gray-50'
                }`}
              >
                <Lock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <div>
                  <span className="block text-sm font-semibold text-gray-900">Private</span>
                  <span className="mt-0.5 block text-xs text-gray-600">
                    Only your account can access this repository via database RLS.
                  </span>
                </div>
              </button>
            </div>
          </div>

          {/* 7. Starter Templates */}
          <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 space-y-2.5">
            <label className="flex items-start gap-2.5 text-xs text-gray-800 cursor-pointer">
              <input
                type="checkbox"
                checked={initReadme}
                onChange={(e) => setInitReadme(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-gray-900"
              />
              <span>
                <strong className="font-semibold text-gray-900">Initialize README.md card</strong>
                <span className="block text-gray-600">
                  Creates a starter {repoType} card with YAML frontmatter metadata in v1.0.0.
                </span>
              </span>
            </label>

            {repoType === 'space' && isBrowserTemplateSdk(sdk) && (
              <label className="flex items-start gap-2.5 text-xs text-gray-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={initSpaceStarter}
                  onChange={(e) => setInitSpaceStarter(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-gray-300 text-gray-900"
                />
                <span>
                  <strong className="font-semibold text-gray-900">
                    Initialize starter {sdk} app files
                  </strong>
                  <span className="block text-gray-600">
                    Uploads a working browser-sandboxed entry file so this Space runs immediately.
                  </span>
                </span>
              </label>
            )}
          </div>

          {/* Submit */}
          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-gray-100 pt-5">
            <button
              type="button"
              disabled={submitting}
              onClick={() =>
                onNavigate(ownerUsername ? `/profile/${ownerUsername}` : '/models')
              }
              className="min-h-[42px] rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50"
            >
              Cancel
            </button>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-gray-900 px-5 py-2 text-sm font-semibold text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Creating repository...</span>
                </>
              ) : (
                <span>Create repository</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </main>
  );
};
