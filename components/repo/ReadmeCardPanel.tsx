import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Edit3,
  Eye,
  FileText,
  Loader2,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import {
  fetchRepositoryFileText,
  uploadRepositoryTextFile,
} from '../../services/repositoryService';
import type {
  RepositoryFileRow,
  RepositoryRow,
  RepositoryType,
  RepositoryVersionRow,
} from '../../types/database';
import { MarkdownRenderer } from './MarkdownRenderer';

interface ReadmeCardPanelProps {
  repository: RepositoryRow;
  ownerUsername: string;
  activeVersion: RepositoryVersionRow | null;
  files: RepositoryFileRow[];
  isOwner: boolean;
  onFilesUpdated: () => Promise<void> | void;
}

function buildStarterCardTemplate(
  repo: RepositoryRow,
  ownerUsername: string
): string {
  const license = repo.license || 'apache-2.0';
  const tagLines =
    repo.tags && repo.tags.length > 0
      ? repo.tags.map((t) => `  - ${t}`).join('\n')
      : `  - ${repo.repo_type}`;

  if (repo.repo_type === 'dataset') {
    return `---
license: ${license}
task_categories:
  - ${repo.task || 'text-generation'}
tags:
${tagLines}
---

# ${repo.name}

${repo.description || 'Structured dataset hosted natively on HuggingMind.'}

## Dataset Structure

- **Repository**: \`${ownerUsername}/${repo.slug}\`
- **Format**: \`${repo.library || 'csv / jsonl / parquet'}\`
- **License**: \`${license}\`

## Usage Example

\`\`\`python
import pandas as pd

# Download files from the Files tab and load locally
df = pd.read_csv("data.csv")
print(df.head())
\`\`\`

## Limitations & Bias

Describe data collection methodology, filtering steps, and known limitations here.
`;
  }

  if (repo.repo_type === 'space') {
    return `---
title: ${repo.name}
sdk: ${repo.sdk || 'static'}
license: ${license}
tags:
${tagLines}
---

# ${repo.name}

${repo.description || 'Interactive HuggingMind Space application.'}

## Runtime & Architecture

- **SDK**: \`${repo.sdk || 'static'}\`
- **Repository**: \`${ownerUsername}/${repo.slug}\`

## Local Setup

Download the source files from **Files & Versions** to run or customize locally.
`;
  }

  return `---
license: ${license}
pipeline_tag: ${repo.task || 'text-generation'}
library_name: ${repo.library || 'transformers'}
tags:
${tagLines}
---

# ${repo.name}

${repo.description || 'Model repository hosted natively on HuggingMind.'}

## Model Details

- **Repository**: \`${ownerUsername}/${repo.slug}\`
- **Task**: \`${repo.task || 'text-generation'}\`
- **Library**: \`${repo.library || 'transformers'}\`
- **License**: \`${license}\`

## Intended Use & Limitations

Document training data, evaluation metrics, hardware requirements, and out-of-scope uses here.
`;
}

const CARD_TITLES: Record<RepositoryType, string> = {
  model: 'Model Card (README.md)',
  dataset: 'Dataset Card (README.md)',
  space: 'Space Card (README.md)',
};

export const ReadmeCardPanel: React.FC<ReadmeCardPanelProps> = ({
  repository,
  ownerUsername,
  activeVersion,
  files,
  isOwner,
  onFilesUpdated,
}) => {
  const readmeFile = useMemo(
    () => files.find((f) => f.file_path.toLowerCase() === 'readme.md') ?? null,
    [files]
  );

  const [readmeContent, setReadmeContent] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [editorMode, setEditorMode] = useState<'split' | 'write' | 'preview'>('split');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  const loadReadme = useCallback(async () => {
    if (!readmeFile) {
      setReadmeContent('');
      setLoadError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchRepositoryFileText({
        repositoryId: repository.id,
        fileId: readmeFile.id,
        maxBytes: 512 * 1024,
      });
      setReadmeContent(res.text);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load README.md.');
    } finally {
      setLoading(false);
    }
  }, [repository.id, readmeFile]);

  useEffect(() => {
    setEditing(false);
    setSaveError(null);
    setSaveSuccess(null);
    void loadReadme();
  }, [loadReadme]);

  const handleOpenEditor = () => {
    const initial = readmeFile
      ? readmeContent
      : buildStarterCardTemplate(repository, ownerUsername);
    setDraft(initial);
    setSaveError(null);
    setSaveSuccess(null);
    setEditing(true);
  };

  const handleInsertTemplate = () => {
    setDraft(buildStarterCardTemplate(repository, ownerUsername));
  };

  const handleSaveReadme = async () => {
    if (!isOwner || !activeVersion || saving) return;
    if (!draft.trim()) {
      setSaveError('README.md cannot be empty.');
      return;
    }

    setSaving(true);
    setSaveError(null);
    setSaveSuccess(null);
    try {
      await uploadRepositoryTextFile({
        repositoryId: repository.id,
        versionId: activeVersion.id,
        filePath: 'README.md',
        content: draft,
        mimeType: 'text/markdown; charset=utf-8',
      });
      setReadmeContent(draft);
      setEditing(false);
      setSaveSuccess(`Saved README.md to ${activeVersion.version_tag}.`);
      await onFilesUpdated();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save README.md.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-gray-500" aria-hidden="true" />
          <h2 className="text-base font-semibold text-gray-900">
            {CARD_TITLES[repository.repo_type]}
          </h2>
          {activeVersion && (
            <span className="font-mono text-xs text-gray-500">· {activeVersion.version_tag}</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isOwner && activeVersion && !editing && (
            <button
              type="button"
              onClick={handleOpenEditor}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-800 hover:bg-gray-50 whitespace-nowrap"
            >
              <Edit3 className="h-3.5 w-3.5" />
              <span>{readmeFile ? 'Edit README.md' : 'Create README.md'}</span>
            </button>
          )}
        </div>
      </div>

      {saveSuccess && (
        <div className="mt-4 flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{saveSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setSaveSuccess(null)}
            className="font-semibold underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {editing ? (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-gray-100 p-1">
              {(
                [
                  { id: 'split', label: 'Split View' },
                  { id: 'write', label: 'Write' },
                  { id: 'preview', label: 'Preview' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setEditorMode(tab.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                    editorMode === tab.id
                      ? 'bg-white text-gray-900 shadow-xs'
                      : 'text-gray-600 hover:text-gray-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleInsertTemplate}
              className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-100 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Load {repository.repo_type} template</span>
            </button>
          </div>

          {saveError && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800"
            >
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{saveError}</span>
            </div>
          )}

          <div
            className={`grid gap-4 ${
              editorMode === 'split' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'
            }`}
          >
            {editorMode !== 'preview' && (
              <div>
                <label htmlFor="readme-editor-textarea" className="sr-only">
                  README Markdown content
                </label>
                <textarea
                  id="readme-editor-textarea"
                  rows={16}
                  disabled={saving}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  className="w-full rounded-xl border border-gray-300 bg-white p-3.5 font-mono text-xs leading-relaxed text-gray-900 focus:border-gray-900 focus:outline-none"
                />
              </div>
            )}

            {editorMode !== 'write' && (
              <div className="max-h-[420px] overflow-y-auto rounded-xl border border-gray-200 bg-gray-50/40 p-4">
                <div className="mb-3 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-gray-500 uppercase">
                  <Eye className="h-3.5 w-3.5" />
                  <span>Live Safe Preview</span>
                </div>
                <MarkdownRenderer content={draft} />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-gray-100 pt-3">
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                setEditing(false);
                setSaveError(null);
              }}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
              <span>Cancel</span>
            </button>

            <button
              type="button"
              disabled={saving || !draft.trim()}
              onClick={handleSaveReadme}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:opacity-50"
            >
              {saving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Saving README.md...</span>
                </>
              ) : (
                <>
                  <Save className="h-3.5 w-3.5" />
                  <span>Save README.md</span>
                </>
              )}
            </button>
          </div>
        </div>
      ) : loading ? (
        <div className="mt-4 space-y-2.5">
          <div className="h-5 w-1/3 animate-pulse rounded bg-gray-200" />
          <div className="h-4 w-full animate-pulse rounded bg-gray-100" />
          <div className="h-4 w-4/5 animate-pulse rounded bg-gray-100" />
        </div>
      ) : loadError ? (
        <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-800">
          {loadError}
        </div>
      ) : readmeFile ? (
        <div className="mt-5">
          <MarkdownRenderer content={readmeContent} />
        </div>
      ) : (
        <div className="mt-4 rounded-xl border border-dashed border-gray-200 bg-gray-50 p-6 text-center">
          <FileText className="mx-auto mb-2 h-6 w-6 text-gray-400" />
          <p className="text-sm font-medium text-gray-900">No README.md uploaded yet</p>
          <p className="mt-1 text-xs text-gray-600">
            {isOwner
              ? `Create a structured ${repository.repo_type} card with YAML metadata and Markdown documentation.`
              : 'The repository author has not published a README.md card for this version yet.'}
          </p>
          {isOwner && activeVersion && (
            <button
              type="button"
              onClick={handleOpenEditor}
              className="mt-4 inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-gray-800"
            >
              <Edit3 className="h-3.5 w-3.5" />
              <span>Create README.md</span>
            </button>
          )}
        </div>
      )}
    </section>
  );
};
