import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useDownloadManager, type DownloadTask } from '../../services/downloadManager';

function formatBytesCompact(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '';
  return `${formatBytesCompact(bytesPerSec)}/s`;
}

function getStatusLabel(task: DownloadTask): string {
  if (task.status === 'queued') return 'Queued';
  if (task.status === 'downloading') return 'Downloading';
  if (task.status === 'paused') return 'Paused';
  if (task.status === 'verifying') return 'Verifying SHA-256';
  if (task.status === 'completed') return 'Completed';
  if (task.status === 'cancelled') return 'Cancelled';
  return 'Failed';
}

export const DownloadManagerPanel: React.FC = () => {
  const { tasks, pause, resume, cancel, remove, clearFinished } = useDownloadManager();
  const [expanded, setExpanded] = useState(true);

  if (tasks.length === 0) {
    return null;
  }

  const activeTasks = tasks.filter(
    (t) => t.status === 'downloading' || t.status === 'queued' || t.status === 'verifying'
  );
  const completedCount = tasks.filter((t) => t.status === 'completed').length;
  const totalSpeed = activeTasks.reduce((acc, t) => acc + (t.speedBytesPerSec || 0), 0);

  return (
    <aside
      aria-label="Smart Download Manager"
      className="fixed right-4 bottom-4 z-40 w-[calc(100vw-2rem)] max-w-md overflow-hidden rounded-xl border border-gray-300 bg-white shadow-xl"
    >
      {/* Header Bar */}
      <div className="flex items-center justify-between gap-2 border-b border-gray-200 bg-gray-900 px-4 py-2.5 text-white">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          aria-expanded={expanded}
        >
          <Download className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-semibold">
              {activeTasks.length > 0
                ? `Downloading ${activeTasks.length} ${activeTasks.length === 1 ? 'file' : 'files'}`
                : `Downloads (${completedCount}/${tasks.length} done)`}
            </div>
            <div className="text-[11px] text-gray-300 tabular-nums">
              {activeTasks.length > 0 && totalSpeed > 0
                ? `${formatSpeed(totalSpeed)} · Direct signed stream`
                : 'Browser stream & SHA-256 verifier'}
            </div>
          </div>
          {expanded ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-gray-300" />
          ) : (
            <ChevronUp className="h-4 w-4 shrink-0 text-gray-300" />
          )}
        </button>

        {tasks.some(
          (t) => t.status === 'completed' || t.status === 'cancelled' || t.status === 'failed'
        ) && (
          <button
            type="button"
            onClick={clearFinished}
            className="rounded px-2 py-1 text-[11px] font-medium text-gray-300 hover:bg-white/10 hover:text-white whitespace-nowrap"
          >
            Clear done
          </button>
        )}
      </div>

      {/* Task List */}
      {expanded && (
        <div className="max-h-72 divide-y divide-gray-100 overflow-y-auto">
          {tasks.map((task) => {
            const pct =
              task.totalBytes && task.totalBytes > 0
                ? Math.min(100, Math.round((task.bytesReceived / task.totalBytes) * 100))
                : task.progressPercent;

            return (
              <div key={task.id} className="space-y-1.5 px-4 py-3 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-mono font-semibold text-gray-900" title={task.fileName}>
                      {task.fileName}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-gray-500 tabular-nums">
                      <span
                        className={
                          task.status === 'completed'
                            ? 'font-semibold text-emerald-700'
                            : task.status === 'failed'
                              ? 'font-semibold text-red-700'
                              : 'font-medium text-gray-700'
                        }
                      >
                        {getStatusLabel(task)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {formatBytesCompact(task.bytesReceived)}
                        {task.totalBytes ? ` / ${formatBytesCompact(task.totalBytes)}` : ''}
                      </span>
                      {task.status === 'downloading' && task.speedBytesPerSec > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatSpeed(task.speedBytesPerSec)}</span>
                        </>
                      )}
                      {task.sha256Status === 'verified' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-0.5 font-medium text-emerald-700">
                            <ShieldCheck className="h-3 w-3" />
                            SHA-256 verified
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {task.status === 'downloading' && (
                      <button
                        type="button"
                        onClick={() => pause(task.id)}
                        title="Pause download"
                        aria-label={`Pause ${task.fileName}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-gray-200 text-gray-600 hover:bg-gray-100"
                      >
                        <Pause className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {task.status === 'paused' && (
                      <button
                        type="button"
                        onClick={() => resume(task.id)}
                        title="Resume download"
                        aria-label={`Resume ${task.fileName}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-gray-200 text-indigo-700 hover:bg-indigo-50"
                      >
                        <Play className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {task.status === 'failed' && (
                      <button
                        type="button"
                        onClick={() => resume(task.id)}
                        title="Retry download"
                        aria-label={`Retry ${task.fileName}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-gray-200 text-gray-700 hover:bg-gray-100"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {(task.status === 'downloading' ||
                      task.status === 'queued' ||
                      task.status === 'paused') && (
                      <button
                        type="button"
                        onClick={() => cancel(task.id)}
                        title="Cancel download"
                        aria-label={`Cancel ${task.fileName}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-gray-200 text-gray-600 hover:bg-red-50 hover:text-red-700"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {(task.status === 'completed' ||
                      task.status === 'failed' ||
                      task.status === 'cancelled') && (
                      <button
                        type="button"
                        onClick={() => remove(task.id)}
                        title="Remove entry"
                        aria-label={`Remove ${task.fileName}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Progress Bar */}
                {(task.status === 'downloading' ||
                  task.status === 'paused' ||
                  task.status === 'verifying' ||
                  task.status === 'completed') && (
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-100">
                    <div
                      className={`h-full transition-all duration-150 ${
                        task.status === 'completed'
                          ? 'bg-emerald-600'
                          : task.status === 'paused'
                            ? 'bg-amber-500'
                            : 'bg-gray-900'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                )}

                {task.status === 'paused' && task.supportsRange === false && (
                  <p className="text-[11px] text-amber-700">
                    Origin did not advertise Range support; resume will attempt HTTP 206 or require restarting.
                  </p>
                )}

                {task.error && (
                  <div className="flex flex-col gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2 text-[11px] text-red-800">
                    <div className="flex items-start gap-1.5">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{task.error}</span>
                    </div>
                    {task.corsBlocked && (
                      <a
                        href={task.url}
                        download={task.fileName}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex w-fit items-center gap-1 rounded border border-red-300 bg-white px-2 py-1 font-semibold text-red-900 hover:bg-red-100"
                      >
                        <ExternalLink className="h-3 w-3" />
                        <span>Direct Browser Download</span>
                      </a>
                    )}
                  </div>
                )}

                {task.status === 'completed' && task.sha256Status === 'verified' && (
                  <div className="flex items-center gap-1 text-[11px] text-emerald-700">
                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                    <span className="truncate font-mono">sha256:{task.sha256Actual?.slice(0, 16)}…</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
};
