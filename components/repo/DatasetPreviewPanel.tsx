import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  FileSpreadsheet,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { downloadManager } from '../../services/downloadManager';
import {
  createRepositoryFileDownloadUrl,
  fetchRepositoryFileBytes,
} from '../../services/repositoryService';
import type { RepositoryFileRow, RepositoryVersionRow } from '../../types/database';
import {
  inspectParquetBinaryHeader,
  parseDatasetTextContent,
  type ParsedDatasetPreview,
} from '../../utils/datasetParser';
import { formatRepoFileSize } from './RepositoryFileBrowser';

interface DatasetPreviewPanelProps {
  repositoryId: string;
  repoLabel: string;
  activeVersion: RepositoryVersionRow | null;
  files: RepositoryFileRow[];
}

const DATA_EXT_REGEX = /\.(csv|tsv|json|jsonl|ndjson|parquet)$/i;
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024;

function stringifyCell(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export const DatasetPreviewPanel: React.FC<DatasetPreviewPanelProps> = ({
  repositoryId,
  repoLabel,
  activeVersion,
  files,
}) => {
  const dataFiles = useMemo(
    () => files.filter((f) => DATA_EXT_REGEX.test(f.file_path)),
    [files]
  );

  const [selectedFileId, setSelectedFileId] = useState<string>('');
  const [preview, setPreview] = useState<ParsedDatasetPreview | null>(null);
  const [truncatedBytes, setTruncatedBytes] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rowSearch, setRowSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  useEffect(() => {
    if (dataFiles.length === 0) {
      setSelectedFileId('');
      setPreview(null);
      return;
    }
    if (!dataFiles.some((f) => f.id === selectedFileId)) {
      const preferred =
        dataFiles.find((f) => /\.(csv|tsv|jsonl|ndjson|json)$/i.test(f.file_path)) ?? dataFiles[0];
      setSelectedFileId(preferred.id);
    }
  }, [dataFiles, selectedFileId]);

  const activeFile = useMemo(
    () => dataFiles.find((f) => f.id === selectedFileId) ?? null,
    [dataFiles, selectedFileId]
  );

  const loadPreview = useCallback(async () => {
    if (!activeFile) {
      setPreview(null);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    setPage(1);
    try {
      const isParquet = activeFile.file_path.toLowerCase().endsWith('.parquet');
      const result = await fetchRepositoryFileBytes({
        repositoryId,
        fileId: activeFile.id,
        maxBytes: MAX_PREVIEW_BYTES,
      });
      setTruncatedBytes(result.truncated);

      if (isParquet) {
        setPreview(inspectParquetBinaryHeader(result.bytes, activeFile.size_bytes));
      } else {
        const text = new TextDecoder('utf-8', { fatal: false }).decode(result.bytes);
        setPreview(
          parseDatasetTextContent({
            fileName: activeFile.file_path,
            text,
            maxRows: 500,
          })
        );
      }
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : 'Unable to preview dataset file.');
    } finally {
      setLoading(false);
    }
  }, [repositoryId, activeFile]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  const filteredRows = useMemo(() => {
    if (!preview) return [];
    const q = rowSearch.trim().toLowerCase();
    if (!q) return preview.rows;
    return preview.rows.filter((row) =>
      Object.values(row).some((val) => stringifyCell(val).toLowerCase().includes(q))
    );
  }, [preview, rowSearch]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const visibleRows = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [filteredRows, safePage, pageSize]);

  const handleSmartDownload = async () => {
    if (!activeFile) return;
    const dl = await createRepositoryFileDownloadUrl({
      repositoryId,
      fileId: activeFile.id,
      expiresInSeconds: 300,
    });
    downloadManager.enqueue({
      fileName: dl.fileName,
      url: dl.signedUrl,
      expectedBytes: activeFile.size_bytes,
      sha256Expected: activeFile.sha256,
      sourceLabel: repoLabel,
    });
  };

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-red-600" aria-hidden="true" />
          <h2 className="text-base font-semibold text-gray-900">Dataset Explorer &amp; Preview</h2>
          {activeVersion && (
            <span className="font-mono text-xs text-gray-500">· {activeVersion.version_tag}</span>
          )}
        </div>

        {activeFile && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Select dataset file to preview"
              value={activeFile.id}
              onChange={(e) => setSelectedFileId(e.target.value)}
              className="h-9 max-w-[240px] rounded-lg border border-gray-300 bg-white px-2.5 font-mono text-xs text-gray-800 focus:border-gray-900 focus:outline-none"
            >
              {dataFiles.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.file_path} ({formatRepoFileSize(f.size_bytes)})
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleSmartDownload}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Download</span>
            </button>
          </div>
        )}
      </div>

      {dataFiles.length === 0 ? (
        <div className="rounded-xl border border-dashed border-gray-200 bg-gray-50 p-6 text-center">
          <FileSpreadsheet className="mx-auto mb-2 h-6 w-6 text-gray-400" />
          <p className="text-sm font-medium text-gray-900">No previewable data files uploaded yet</p>
          <p className="mt-1 text-xs text-gray-600">
            Upload <code className="font-mono">.csv</code>, <code className="font-mono">.tsv</code>,{' '}
            <code className="font-mono">.json</code>, <code className="font-mono">.jsonl</code>, or{' '}
            <code className="font-mono">.parquet</code> files below to inspect schema and records.
          </p>
        </div>
      ) : loading ? (
        <div className="space-y-2 py-4">
          <div className="h-8 w-full animate-pulse rounded bg-gray-100" />
          <div className="h-8 w-full animate-pulse rounded bg-gray-100" />
          <div className="h-8 w-full animate-pulse rounded bg-gray-100" />
        </div>
      ) : error ? (
        <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-800">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : preview?.format === 'parquet' && preview.parquetInfo ? (
        <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck
                className={`h-4 w-4 ${
                  preview.parquetInfo.magicValid ? 'text-emerald-600' : 'text-red-600'
                }`}
              />
              <span className="text-sm font-semibold text-gray-900">
                Apache Parquet Inspection ({activeFile?.file_path})
              </span>
            </div>
            <span className="font-mono text-xs text-gray-600 tabular-nums">
              {formatRepoFileSize(preview.parquetInfo.fileSizeBytes)}
            </span>
          </div>

          <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
            <div>
              <dt className="text-gray-500">PAR1 Signature</dt>
              <dd className="mt-0.5 font-semibold text-gray-900">
                {preview.parquetInfo.magicValid ? 'Valid PAR1 magic header' : 'Invalid / truncated'}
              </dd>
            </div>
            <div>
              <dt className="text-gray-500">Footer Metadata Size</dt>
              <dd className="mt-0.5 font-mono font-semibold text-gray-900 tabular-nums">
                {preview.parquetInfo.footerMetadataBytes !== null
                  ? `${preview.parquetInfo.footerMetadataBytes.toLocaleString()} bytes`
                  : 'Truncated preview (> 4 MiB)'}
              </dd>
            </div>
            <div>
              <dt className="text-gray-500">Row Decoding</dt>
              <dd className="mt-0.5 text-gray-700">Download required (DuckDB / PyArrow)</dd>
            </div>
          </dl>

          {preview.previewNote && (
            <p className="text-xs leading-relaxed text-gray-600">{preview.previewNote}</p>
          )}
        </div>
      ) : preview?.error ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          {preview.error}
        </div>
      ) : preview ? (
        <div className="space-y-4">
          {/* Stats & Schema */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-gray-600 tabular-nums">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono font-semibold uppercase text-gray-900">
                {preview.format}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {preview.columns.length} {preview.columns.length === 1 ? 'column' : 'columns'}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Showing {preview.rows.length.toLocaleString()} of{' '}
                {preview.totalParsedRows.toLocaleString()} rows
              </span>
              {(preview.truncated || truncatedBytes) && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-700">Preview capped safely in browser</span>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
                <input
                  type="search"
                  value={rowSearch}
                  onChange={(e) => {
                    setRowSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search loaded rows..."
                  className="h-8 w-48 rounded-lg border border-gray-200 bg-gray-50 pr-2.5 pl-8 text-xs text-gray-900 focus:border-gray-900 focus:bg-white focus:outline-none"
                />
              </div>

              <select
                aria-label="Rows per page"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="h-8 rounded-lg border border-gray-200 bg-white px-2 text-xs text-gray-700"
              >
                <option value={10}>10 / page</option>
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
              </select>
            </div>
          </div>

          {preview.columns.length > 0 && (
            <div className="flex flex-wrap gap-2 rounded-xl border border-gray-200 bg-gray-50 p-3 text-[11px]">
              {preview.columns.map((col) => (
                <div
                  key={col.name}
                  className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2 py-1"
                >
                  <span className="font-mono font-semibold text-gray-900">{col.name}</span>
                  <span className="font-mono text-gray-500">{col.inferredType}</span>
                </div>
              ))}
            </div>
          )}

          {preview.previewNote && (
            <p className="text-xs text-amber-700">{preview.previewNote}</p>
          )}

          {/* Paginated Table */}
          <div className="overflow-x-auto rounded-xl border border-gray-200">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50 text-gray-700">
                  <th className="w-10 px-3 py-2 font-mono text-gray-400">#</th>
                  {preview.columns.map((col) => (
                    <th key={col.name} className="max-w-[220px] truncate px-3 py-2 font-mono font-semibold">
                      {col.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {visibleRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={Math.max(1, preview.columns.length + 1)}
                      className="px-4 py-8 text-center text-gray-500"
                    >
                      No rows match your search filter.
                    </td>
                  </tr>
                ) : (
                  visibleRows.map((row, idx) => (
                    <tr key={(safePage - 1) * pageSize + idx} className="hover:bg-gray-50/70">
                      <td className="px-3 py-2 font-mono text-gray-400 tabular-nums">
                        {(safePage - 1) * pageSize + idx + 1}
                      </td>
                      {preview.columns.map((col) => (
                        <td
                          key={col.name}
                          title={stringifyCell(row[col.name])}
                          className="max-w-[260px] truncate px-3 py-2 font-mono text-gray-800"
                        >
                          {stringifyCell(row[col.name])}
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between text-xs text-gray-600 tabular-nums">
              <span>
                Page {safePage} of {totalPages} ({filteredRows.length} rows)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-gray-200 bg-white px-2.5 font-medium hover:bg-gray-50 disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Prev</span>
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-gray-200 bg-white px-2.5 font-medium hover:bg-gray-50 disabled:opacity-40"
                >
                  <span>Next</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
};
