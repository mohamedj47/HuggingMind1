import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Download,
  File as FileIcon,
  Folder,
  FolderOpen,
  FolderUp,
  Loader2,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  assertValidRepoFileSize,
  SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES,
  resolveRepoFileSizeLimitBytes,
} from '../../lib/repoStorageConfig';
import {
  fetchStorageCapabilities,
  getFreeFirstStorageCapabilities,
  type StorageProviderCapabilities,
} from '../../services/storageAdapter';
import { downloadManager } from '../../services/downloadManager';
import {
  composeRepoTargetFilePath,
  createRepositoryFileDownloadUrl,
  deleteRepositoryFile,
  getRepositoryFiles,
  normalizeRepoDestinationFolder,
  uploadRepositoryFile,
} from '../../services/repositoryService';
import type { RepositoryFileRow, RepositoryVersionRow } from '../../types/database';
import { validateRepoUploadBlob } from '../../utils/fileValidation';

export interface DirectoryFolderEntry {
  name: string;
  path: string;
  fileCount: number;
  totalBytes: number;
}

export interface DirectoryFileEntry {
  name: string;
  row: RepositoryFileRow;
}

export interface DirectoryListing {
  currentDir: string;
  breadcrumbs: Array<{ label: string; path: string }>;
  folders: DirectoryFolderEntry[];
  files: DirectoryFileEntry[];
}

export interface QueuedUploadItem {
  id: string;
  file: File;
  fileName: string;
  relativePath: string;
  targetPath: string | null;
  sizeBytes: number;
  mimeType: string;
  validationError: string | null;
  status: 'pending' | 'uploading' | 'uploaded' | 'error';
  uploadError?: string | null;
}

interface RepositoryFileBrowserProps {
  repositoryId: string;
  repoLabel?: string;
  activeVersion: RepositoryVersionRow | null;
  isOwner: boolean;
  externalRefreshKey?: number;
  onFilesLoaded?: (files: RepositoryFileRow[]) => void;
}

export function formatRepoFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 2)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function getParentDirectory(currentDir: string): string {
  const clean = currentDir.replace(/^\/+|\/+$/g, '');
  if (!clean) return '';
  const parts = clean.split('/');
  parts.pop();
  return parts.join('/');
}

export function buildDirectoryListing(
  files: RepositoryFileRow[],
  rawCurrentDir: string
): DirectoryListing {
  const currentDir = rawCurrentDir.replace(/^\/+|\/+$/g, '');
  const prefix = currentDir ? `${currentDir}/` : '';

  const folderMap = new Map<string, { fileCount: number; totalBytes: number }>();
  const directFiles: DirectoryFileEntry[] = [];

  for (const row of files) {
    const filePath = (row.file_path || '').replace(/^\/+|\/+$/g, '');
    if (!filePath) continue;
    if (prefix && !filePath.startsWith(prefix)) continue;

    const remainder = prefix ? filePath.slice(prefix.length) : filePath;
    if (!remainder) continue;

    const slashIdx = remainder.indexOf('/');
    if (slashIdx === -1) {
      directFiles.push({ name: remainder, row });
    } else {
      const folderName = remainder.slice(0, slashIdx);
      const existing = folderMap.get(folderName) || { fileCount: 0, totalBytes: 0 };
      existing.fileCount += 1;
      existing.totalBytes += Number(row.size_bytes || 0);
      folderMap.set(folderName, existing);
    }
  }

  const folders: DirectoryFolderEntry[] = Array.from(folderMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, stats]) => ({
      name,
      path: currentDir ? `${currentDir}/${name}` : name,
      fileCount: stats.fileCount,
      totalBytes: stats.totalBytes,
    }));

  directFiles.sort((a, b) => a.name.localeCompare(b.name));

  const breadcrumbs: Array<{ label: string; path: string }> = [{ label: 'Root', path: '' }];
  if (currentDir) {
    const parts = currentDir.split('/');
    let running = '';
    for (const part of parts) {
      running = running ? `${running}/${part}` : part;
      breadcrumbs.push({ label: part, path: running });
    }
  }

  return { currentDir, breadcrumbs, folders, files: directFiles };
}

export function buildUploadPreviewItem(params: {
  id: string;
  file: File;
  destinationFolder: string;
  maxBytes?: number;
}): QueuedUploadItem {
  const fileName = params.file.name;
  const relFromPicker =
    (params.file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
  const relativePath = relFromPicker.trim() ? relFromPicker : fileName;
  const sizeBytes = params.file.size;
  const mimeType = params.file.type || 'application/octet-stream';

  let targetPath: string | null = null;
  let validationError: string | null = null;

  try {
    const effectiveMax = params.maxBytes ?? resolveRepoFileSizeLimitBytes();
    if (effectiveMax > SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES) {
      if (!Number.isFinite(sizeBytes) || sizeBytes < 0 || sizeBytes > effectiveMax) {
        const maxGiB = (effectiveMax / (1024 * 1024 * 1024)).toFixed(2);
        throw new Error(`File exceeds maximum external storage size (${maxGiB} GiB).`);
      }
    } else {
      assertValidRepoFileSize(sizeBytes, effectiveMax);
    }
    targetPath = composeRepoTargetFilePath({
      destinationFolder: params.destinationFolder,
      relativePath,
      fileName,
    });
  } catch (err) {
    validationError = err instanceof Error ? err.message : 'Invalid file or path.';
  }

  return {
    id: params.id,
    file: params.file,
    fileName,
    relativePath,
    targetPath,
    sizeBytes,
    mimeType,
    validationError,
    status: 'pending',
    uploadError: null,
  };
}

function formatShortDate(iso: string): string {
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

export const RepositoryFileBrowser: React.FC<RepositoryFileBrowserProps> = ({
  repositoryId,
  repoLabel,
  activeVersion,
  isOwner,
  externalRefreshKey = 0,
  onFilesLoaded,
}) => {
  const [files, setFiles] = useState<RepositoryFileRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [currentDir, setCurrentDir] = useState('');

  // Download state
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  // Owner Delete File state
  const [pendingDeleteRow, setPendingDeleteRow] = useState<RepositoryFileRow | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteSuccess, setDeleteSuccess] = useState<string | null>(null);

  // Owner Upload state
  const [uploadPanelOpen, setUploadPanelOpen] = useState(false);
  const [destinationFolder, setDestinationFolder] = useState('');
  const [queue, setQueue] = useState<QueuedUploadItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadSummary, setUploadSummary] = useState<{
    succeeded: number;
    failed: number;
    total: number;
  } | null>(null);

  const [storageCaps, setStorageCaps] = useState<StorageProviderCapabilities>(() =>
    getFreeFirstStorageCapabilities()
  );

  useEffect(() => {
    let active = true;
    void fetchStorageCapabilities().then((caps) => {
      if (active) setStorageCaps(caps);
    });
    return () => {
      active = false;
    };
  }, []);

  const uploadInFlightRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const maxFileSizeBytes = storageCaps.externalStorageConfigured
    ? storageCaps.maxFileSizeBytes
    : resolveRepoFileSizeLimitBytes();
  const maxFileSizeMiB = Math.round(maxFileSizeBytes / (1024 * 1024));
  const maxFileSizeLabel =
    maxFileSizeBytes >= 1024 * 1024 * 1024
      ? `${(maxFileSizeBytes / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/, '')} GiB`
      : `${maxFileSizeMiB} MiB`;

  const fetchFiles = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    if (!activeVersion?.id) {
      setFiles([]);
      onFilesLoaded?.([]);
      setLoading(false);
      return;
    }
    try {
      const rows = await getRepositoryFiles(repositoryId, activeVersion.id);
      setFiles(rows);
      onFilesLoaded?.(rows);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load repository files.');
    } finally {
      setLoading(false);
    }
  }, [repositoryId, activeVersion?.id, onFilesLoaded]);

  useEffect(() => {
    setCurrentDir('');
    setPendingDeleteRow(null);
    setDeleteError(null);
    setDeleteSuccess(null);
    setDownloadError(null);
    setUploadSummary(null);
    void fetchFiles();
  }, [fetchFiles, externalRefreshKey]);

  // Set webkitdirectory / directory attributes cleanly for folder selection where supported
  useEffect(() => {
    const el = folderInputRef.current;
    if (el) {
      el.setAttribute('webkitdirectory', '');
      el.setAttribute('directory', '');
    }
  }, [uploadPanelOpen]);

  // Re-evaluate queued target paths whenever destinationFolder changes (when not uploading)
  const destinationValidationError = useMemo(() => {
    if (!destinationFolder.trim()) return null;
    try {
      normalizeRepoDestinationFolder(destinationFolder);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : 'Invalid destination folder.';
    }
  }, [destinationFolder]);

  const handleDestinationChange = (nextFolder: string) => {
    setDestinationFolder(nextFolder);
    setUploadSummary(null);
    setQueue((prev) =>
      prev.map((item) => {
        if (item.status === 'uploaded') return item;
        return buildUploadPreviewItem({
          id: item.id,
          file: item.file,
          destinationFolder: nextFolder,
          maxBytes: maxFileSizeBytes,
        });
      })
    );
  };

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setUploadSummary(null);
    const additions: QueuedUploadItem[] = [];
    for (let i = 0; i < fileList.length; i += 1) {
      const file = fileList.item(i);
      if (!file) continue;
      const item = buildUploadPreviewItem({
        id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        destinationFolder,
        maxBytes: maxFileSizeBytes,
      });
      if (!item.validationError) {
        try {
          const check = await validateRepoUploadBlob(file.name, file, maxFileSizeBytes);
          if (!check.valid) {
            item.validationError = check.error || 'File failed validation.';
          } else {
            item.mimeType = check.normalizedMimeType;
          }
        } catch (err) {
          item.validationError = err instanceof Error ? err.message : 'Unable to validate file.';
        }
      }
      additions.push(item);
    }
    setQueue((prev) => [...prev, ...additions]);
  };

  const handleRemoveQueuedItem = (itemId: string) => {
    if (uploading) return;
    setQueue((prev) => prev.filter((item) => item.id !== itemId));
  };

  const handleClearQueue = () => {
    if (uploading) return;
    setQueue([]);
    setUploadSummary(null);
  };

  const validPendingItems = useMemo(
    () => queue.filter((item) => item.status !== 'uploaded' && !item.validationError),
    [queue]
  );

  const hasInvalidQueuedItems = useMemo(
    () => queue.some((item) => item.status !== 'uploaded' && Boolean(item.validationError)),
    [queue]
  );

  const handleUploadSubmit = async () => {
    if (uploadInFlightRef.current || uploading || !isOwner || !activeVersion) return;
    if (destinationValidationError || validPendingItems.length === 0 || hasInvalidQueuedItems) {
      return;
    }

    uploadInFlightRef.current = true;
    setUploading(true);
    setUploadSummary(null);

    let succeeded = 0;
    let failed = 0;
    const targets = queue.filter((item) => item.status !== 'uploaded' && !item.validationError);
    const total = targets.length;

    for (const item of targets) {
      setQueue((prev) =>
        prev.map((q) => (q.id === item.id ? { ...q, status: 'uploading', uploadError: null } : q))
      );

      try {
        await uploadRepositoryFile({
          repositoryId,
          versionId: activeVersion.id,
          file: item.file,
          fileName: item.fileName,
          relativePath: item.relativePath,
          destinationFolder,
          mimeType: item.mimeType,
        });
        succeeded += 1;
        setQueue((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, status: 'uploaded', uploadError: null } : q))
        );
      } catch (err) {
        failed += 1;
        const msg = err instanceof Error ? err.message : 'Upload failed.';
        setQueue((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, status: 'error', uploadError: msg } : q))
        );
      }
    }

    setUploadSummary({ succeeded, failed, total });
    uploadInFlightRef.current = false;
    setUploading(false);

    if (succeeded > 0) {
      await fetchFiles();
    }
  };

  const [downloadingAll, setDownloadingAll] = useState(false);

  const handleDownloadFile = async (row: RepositoryFileRow) => {
    if (downloadingId || downloadingAll) return;
    setDownloadError(null);
    setDownloadingId(row.id);
    try {
      const result = await createRepositoryFileDownloadUrl({
        repositoryId,
        fileId: row.id,
        expiresInSeconds: 300,
      });
      downloadManager.enqueue({
        fileName: result.fileName,
        url: result.signedUrl,
        expectedBytes: row.size_bytes,
        sha256Expected: row.sha256,
        sourceLabel: repoLabel || repositoryId.slice(0, 8),
      });
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Unable to download file.');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDownloadAllFiles = async () => {
    if (downloadingId || downloadingAll || files.length === 0) return;
    setDownloadError(null);
    setDownloadingAll(true);
    try {
      const items = await Promise.all(
        files.map(async (row) => {
          const result = await createRepositoryFileDownloadUrl({
            repositoryId,
            fileId: row.id,
            expiresInSeconds: 300,
          });
          return {
            fileName: result.fileName,
            url: result.signedUrl,
            expectedBytes: row.size_bytes,
            sha256Expected: row.sha256,
            sourceLabel: repoLabel || repositoryId.slice(0, 8),
          };
        })
      );
      downloadManager.enqueueBatch(items);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Unable to download all files.');
    } finally {
      setDownloadingAll(false);
    }
  };

  const handleExportManifest = () => {
    const manifest = {
      repositoryId,
      versionTag: activeVersion?.version_tag || null,
      totalFiles: files.length,
      totalBytes,
      files: files.map((f) => ({
        path: f.file_path,
        sizeBytes: f.size_bytes,
        mimeType: f.mime_type,
        createdAt: f.created_at,
      })),
    };
    const blob = new Blob([JSON.stringify(manifest, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `repo-${repositoryId.slice(0, 8)}-manifest.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleConfirmDeleteFile = async () => {
    if (!isOwner || !activeVersion || !pendingDeleteRow || deletingId) return;
    const targetRow = pendingDeleteRow;
    setDeletingId(targetRow.id);
    setDeleteError(null);
    setDeleteSuccess(null);
    try {
      await deleteRepositoryFile({
        repositoryId,
        fileId: targetRow.id,
        expectedVersionId: activeVersion.id,
      });
      setPendingDeleteRow(null);
      setDeleteSuccess(`Deleted "${targetRow.file_path}" from ${activeVersion.version_tag}.`);
      await fetchFiles();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Unable to delete repository file.');
      await fetchFiles();
    } finally {
      setDeletingId(null);
    }
  };

  const listing = useMemo(() => buildDirectoryListing(files, currentDir), [files, currentDir]);
  const totalBytes = useMemo(
    () => files.reduce((acc, f) => acc + Number(f.size_bytes || 0), 0),
    [files]
  );

  const completedCount = queue.filter((q) => q.status === 'uploaded').length;
  const processedCount = queue.filter((q) => q.status === 'uploaded' || q.status === 'error').length;
  const progressPercent =
    queue.length > 0 ? Math.round((processedCount / queue.length) * 100) : 0;

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-6">
      {/* Section Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
        <div className="flex flex-wrap items-center gap-2">
          <FolderOpen className="h-4 w-4 text-gray-500" />
          <h2 className="text-base font-semibold text-gray-900">Files &amp; Artifacts</h2>
          <span className="text-xs text-gray-500 tabular-nums">
            {activeVersion
              ? `${activeVersion.version_tag}${activeVersion.is_latest ? ' (Latest)' : ''} · `
              : ''}
            {files.length} {files.length === 1 ? 'file' : 'files'} · {formatRepoFileSize(totalBytes)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {files.length > 0 && (
            <>
              <button
                type="button"
                onClick={handleDownloadAllFiles}
                disabled={downloadingAll || Boolean(downloadingId)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{downloadingAll ? 'Downloading...' : 'Download all'}</span>
              </button>
              <button
                type="button"
                onClick={handleExportManifest}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 whitespace-nowrap"
              >
                <span>Manifest (.json)</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={fetchFiles}
            disabled={loading}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          {isOwner && activeVersion && (
            <button
              type="button"
              onClick={() => setUploadPanelOpen((prev) => !prev)}
              aria-expanded={uploadPanelOpen}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-gray-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{uploadPanelOpen ? 'Hide upload' : 'Upload files'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Owner Upload Panel */}
      {isOwner && activeVersion && uploadPanelOpen && (
        <div className="mt-4 rounded-xl border border-gray-200 bg-gray-50 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-gray-900">
                Upload to version {activeVersion.version_tag}
                {activeVersion.is_latest ? ' (Latest)' : ' (Selected version)'}
              </h3>
              <p className="mt-0.5 text-xs text-gray-600">
                {storageCaps.externalStorageConfigured
                  ? `Direct Cloudflare R2 / S3 storage active: max ${maxFileSizeLabel} per file.`
                  : `Private bucket limit: max ${maxFileSizeLabel} per file.`}{' '}
                Files are stored isolated under{' '}
                <code className="font-mono">{activeVersion.version_tag}</code>.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="repo-dest-folder"
                className="block text-xs font-semibold text-gray-800"
              >
                Destination folder inside repository (optional)
              </label>
              <div className="mt-1 flex gap-2">
                <input
                  id="repo-dest-folder"
                  type="text"
                  disabled={uploading}
                  value={destinationFolder}
                  onChange={(e) => handleDestinationChange(e.target.value)}
                  placeholder="e.g. weights or docs/en"
                  className="h-10 w-full rounded-lg border border-gray-300 bg-white px-3 font-mono text-xs text-gray-900 placeholder:text-gray-400 focus:border-gray-900 focus:outline-none disabled:bg-gray-100"
                />
                {currentDir && (
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => handleDestinationChange(currentDir)}
                    className="shrink-0 rounded-lg border border-gray-300 bg-white px-2.5 text-xs font-medium text-gray-700 hover:bg-gray-100 whitespace-nowrap"
                  >
                    Use current
                  </button>
                )}
              </div>
              {destinationValidationError && (
                <p className="mt-1 text-xs font-medium text-red-700">
                  {destinationValidationError}
                </p>
              )}
            </div>

            <div className="flex flex-col justify-end">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="sr-only"
                  aria-label="Select files to upload"
                  onChange={(e) => {
                    handleFilesSelected(e.target.files);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  className="sr-only"
                  aria-label="Select folder to upload"
                  onChange={(e) => {
                    handleFilesSelected(e.target.files);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-xs font-semibold text-gray-800 hover:bg-gray-100 disabled:opacity-50"
                >
                  <FileIcon className="h-3.5 w-3.5" />
                  <span>Select files</span>
                </button>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => folderInputRef.current?.click()}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-gray-300 bg-white px-3.5 py-2 text-xs font-semibold text-gray-800 hover:bg-gray-100 disabled:opacity-50"
                >
                  <FolderUp className="h-3.5 w-3.5" />
                  <span>Select folder</span>
                </button>
              </div>
            </div>
          </div>

          {uploadSummary && (
            <div
              className={`flex items-center gap-2 rounded-lg border p-3 text-xs font-medium ${
                uploadSummary.failed > 0
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-900'
              }`}
            >
              {uploadSummary.failed > 0 ? (
                <AlertCircle className="h-4 w-4 shrink-0" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              )}
              <span>
                Uploaded {uploadSummary.succeeded} of {uploadSummary.total} file(s)
                {uploadSummary.failed > 0 ? ` (${uploadSummary.failed} failed)` : ' successfully.'}
              </span>
            </div>
          )}

          {queue.length > 0 && (
            <div className="space-y-3">
              {uploading && (
                <div>
                  <div className="mb-1 flex items-center justify-between text-xs text-gray-600 tabular-nums">
                    <span>Uploading to {activeVersion.version_tag}...</span>
                    <span>
                      {completedCount}/{queue.length} ({progressPercent}%)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-gray-200">
                    <div
                      className="h-full bg-gray-900 transition-transform duration-150"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-gray-200 bg-gray-50 text-gray-600">
                      <th className="px-3 py-2 font-semibold">File</th>
                      <th className="px-3 py-2 font-semibold">Target repository path</th>
                      <th className="px-3 py-2 font-semibold text-right">Size</th>
                      <th className="px-3 py-2 font-semibold">Status</th>
                      <th className="px-3 py-2 text-right font-semibold">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {queue.map((item) => (
                      <tr key={item.id}>
                        <td className="px-3 py-2 font-medium text-gray-900 max-w-[180px] truncate">
                          {item.fileName}
                        </td>
                        <td className="px-3 py-2 font-mono text-gray-700 max-w-[260px] truncate">
                          {item.targetPath || item.relativePath}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-gray-600 tabular-nums whitespace-nowrap">
                          {formatRepoFileSize(item.sizeBytes)}
                        </td>
                        <td className="px-3 py-2">
                          {item.validationError ? (
                            <span className="font-medium text-red-700">{item.validationError}</span>
                          ) : item.status === 'uploading' ? (
                            <span className="inline-flex items-center gap-1 font-medium text-gray-800">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              Uploading
                            </span>
                          ) : item.status === 'uploaded' ? (
                            <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                              <CheckCircle2 className="h-3 w-3" />
                              Uploaded
                            </span>
                          ) : item.status === 'error' ? (
                            <span className="font-medium text-red-700">
                              {item.uploadError || 'Failed'}
                            </span>
                          ) : (
                            <span className="text-gray-600">Ready</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            disabled={uploading}
                            onClick={() => handleRemoveQueuedItem(item.id)}
                            aria-label={`Remove ${item.fileName} from queue`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded text-gray-500 hover:bg-gray-100 hover:text-red-700 disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={handleClearQueue}
                  className="min-h-[38px] rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-100 disabled:opacity-50"
                >
                  Clear list
                </button>

                <button
                  type="button"
                  disabled={
                    uploading ||
                    Boolean(destinationValidationError) ||
                    hasInvalidQueuedItems ||
                    validPendingItems.length === 0
                  }
                  onClick={handleUploadSubmit}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Uploading...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="h-3.5 w-3.5" />
                      <span>
                        Upload {validPendingItems.length}{' '}
                        {validPendingItems.length === 1 ? 'file' : 'files'}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Download Error Banner */}
      {downloadError && (
        <div
          role="alert"
          className="mt-4 flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{downloadError}</span>
          </div>
          <button
            type="button"
            onClick={() => setDownloadError(null)}
            className="font-semibold underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Owner Delete Confirmation / Feedback Banners */}
      {isOwner && pendingDeleteRow && activeVersion && (
        <div
          role="alertdialog"
          aria-labelledby="confirm-delete-file-title"
          className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p id="confirm-delete-file-title" className="text-xs font-semibold text-red-900">
                Confirm permanent file deletion ({activeVersion.version_tag})
              </p>
              <p className="mt-1 text-xs text-red-800 break-all">
                Are you sure you want to delete{' '}
                <code className="font-mono font-semibold">{pendingDeleteRow.file_path}</code>? This
                removes the file from Storage and cannot be undone.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={() => setPendingDeleteRow(null)}
                className="min-h-[34px] rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={handleConfirmDeleteFile}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-red-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50"
              >
                {deletingId === pendingDeleteRow.id ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Delete file</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteError && (
        <div
          role="alert"
          className="mt-4 flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{deleteError}</span>
          </div>
          <button
            type="button"
            onClick={() => setDeleteError(null)}
            className="shrink-0 font-semibold underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {deleteSuccess && (
        <div className="mt-4 flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{deleteSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setDeleteSuccess(null)}
            className="shrink-0 font-semibold underline hover:no-underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Directory Breadcrumbs */}
      {!loading && !loadError && files.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-1 text-gray-600">
            {listing.breadcrumbs.map((crumb, idx) => (
              <React.Fragment key={crumb.path || 'root'}>
                {idx > 0 && <span aria-hidden="true">/</span>}
                <button
                  type="button"
                  onClick={() => setCurrentDir(crumb.path)}
                  className={`rounded px-1.5 py-0.5 font-mono transition-colors ${
                    crumb.path === listing.currentDir
                      ? 'font-semibold text-gray-900'
                      : 'text-gray-600 hover:bg-gray-200/70 hover:text-gray-900'
                  }`}
                >
                  {crumb.label}
                </button>
              </React.Fragment>
            ))}
          </div>

          {listing.currentDir && (
            <button
              type="button"
              onClick={() => setCurrentDir(getParentDirectory(listing.currentDir))}
              className="inline-flex items-center gap-1 rounded px-2 py-1 font-medium text-gray-700 hover:bg-gray-200/70"
            >
              <ArrowLeft className="h-3 w-3" />
              <span>Up</span>
            </button>
          )}
        </div>
      )}

      {/* Browser Body */}
      {loading ? (
        <div className="mt-4 space-y-2">
          <div className="h-10 animate-pulse rounded-lg bg-gray-100" />
          <div className="h-10 animate-pulse rounded-lg bg-gray-100" />
          <div className="h-10 animate-pulse rounded-lg bg-gray-100" />
        </div>
      ) : loadError ? (
        <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-6 text-center">
          <AlertCircle className="mx-auto mb-2 h-6 w-6 text-red-700" />
          <p className="text-sm font-semibold text-red-900">Unable to load repository files</p>
          <p className="mt-1 text-xs text-red-700">{loadError}</p>
          <button
            type="button"
            onClick={fetchFiles}
            className="mt-3 inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-300 bg-white px-3.5 py-1.5 text-xs font-medium text-red-800 hover:bg-red-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Retry</span>
          </button>
        </div>
      ) : files.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-gray-200 bg-gray-50 px-6 py-9 text-center">
          <FolderOpen className="mx-auto mb-2 h-7 w-7 text-gray-400" />
          <p className="text-sm font-semibold text-gray-900">
            No files published in this repository yet
          </p>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-gray-600">
            {isOwner && activeVersion
              ? `Use the Upload files button above to add files or folders to ${activeVersion.version_tag}.`
              : activeVersion
                ? `No files have been published in version ${activeVersion.version_tag} yet.`
                : 'No active version is available for this repository.'}
          </p>
          {isOwner && activeVersion && !uploadPanelOpen && (
            <button
              type="button"
              onClick={() => setUploadPanelOpen(true)}
              className="mt-4 inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gray-900 px-4 py-2 text-xs font-semibold text-white hover:bg-gray-800"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Upload files</span>
            </button>
          )}
        </div>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-xl border border-gray-200">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50 text-xs text-gray-600">
                <th className="px-4 py-2.5 font-semibold">Name</th>
                <th className="px-4 py-2.5 font-semibold">Type</th>
                <th className="px-4 py-2.5 font-semibold text-right">Size</th>
                <th className="hidden px-4 py-2.5 font-semibold sm:table-cell">Uploaded</th>
                <th className="px-4 py-2.5 font-semibold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {listing.folders.map((folder) => (
                <tr key={folder.path} className="hover:bg-gray-50">
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => setCurrentDir(folder.path)}
                      className="inline-flex items-center gap-2 font-mono text-xs font-semibold text-gray-900 hover:underline"
                    >
                      <Folder className="h-4 w-4 shrink-0 text-amber-600" />
                      <span>{folder.name}/</span>
                    </button>
                  </td>
                  <td className="px-4 py-2.5 text-xs text-gray-500 tabular-nums">
                    Folder · {folder.fileCount} {folder.fileCount === 1 ? 'file' : 'files'}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs text-gray-600 tabular-nums whitespace-nowrap">
                    {formatRepoFileSize(folder.totalBytes)}
                  </td>
                  <td className="hidden px-4 py-2.5 text-xs text-gray-400 sm:table-cell">—</td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => setCurrentDir(folder.path)}
                      className="text-xs font-medium text-gray-700 hover:text-gray-950 hover:underline"
                    >
                      Open
                    </button>
                  </td>
                </tr>
              ))}

              {listing.files.map(({ name, row }) => {
                const isDownloading = downloadingId === row.id;
                return (
                  <tr key={row.id} className="hover:bg-gray-50">
                    <td className="px-4 py-2.5">
                      <div className="flex items-start gap-2">
                        <FileIcon className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
                        <div className="min-w-0">
                          <span className="block font-mono text-xs font-medium text-gray-900 break-all">
                            {name}
                          </span>
                          {row.sha256 && (
                            <span
                              title={`SHA-256: ${row.sha256}`}
                              className="block font-mono text-[10px] text-gray-400 tabular-nums"
                            >
                              sha256: {row.sha256.slice(0, 12)}…
                            </span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-gray-500">
                      {row.mime_type || 'application/octet-stream'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs text-gray-700 tabular-nums whitespace-nowrap">
                      {formatRepoFileSize(row.size_bytes)}
                    </td>
                    <td className="hidden px-4 py-2.5 text-xs text-gray-500 tabular-nums whitespace-nowrap sm:table-cell">
                      {formatShortDate(row.created_at)}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={Boolean(downloadingId) || Boolean(deletingId)}
                          onClick={() => handleDownloadFile(row)}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-gray-200 bg-white px-2.5 py-1 text-xs font-medium text-gray-800 hover:bg-gray-100 disabled:opacity-50 whitespace-nowrap"
                        >
                          {isDownloading ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Download className="h-3.5 w-3.5" />
                          )}
                          <span>{isDownloading ? 'Preparing...' : 'Download'}</span>
                        </button>

                        {isOwner && activeVersion && (
                          <button
                            type="button"
                            disabled={Boolean(deletingId) || Boolean(downloadingId)}
                            onClick={() => {
                              setDeleteError(null);
                              setDeleteSuccess(null);
                              setPendingDeleteRow(row);
                            }}
                            aria-label={`Delete ${name}`}
                            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {listing.folders.length === 0 && listing.files.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-xs text-gray-500">
                    This folder is empty.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
