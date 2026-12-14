import { useEffect, useState } from 'react';

export type DownloadStatus =
  | 'queued'
  | 'downloading'
  | 'paused'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type ChecksumStatus = 'pending' | 'verified' | 'mismatch' | 'unavailable';

export interface DownloadTask {
  id: string;
  fileName: string;
  url: string;
  sourceLabel?: string;
  expectedBytes: number | null;
  bytesReceived: number;
  totalBytes: number | null;
  progressPercent: number;
  speedBytesPerSec: number;
  status: DownloadStatus;
  supportsRange: boolean | null;
  resumeAttempted: boolean;
  sha256Expected: string | null;
  sha256Actual: string | null;
  sha256Status: ChecksumStatus;
  corsBlocked: boolean;
  error: string | null;
  createdAt: number;
  completedAt: number | null;
}

export interface EnqueueDownloadInput {
  fileName: string;
  url: string;
  expectedBytes?: number | null;
  sha256Expected?: string | null;
  sourceLabel?: string;
}

export const DOWNLOAD_PREFS_STORAGE_KEY = 'huggingmind_download_prefs_v1';

export interface DownloadPreferences {
  maxConcurrent: number;
  verifySha256: boolean;
}

export interface DownloadManagerDependencies {
  fetchFn?: typeof fetch;
  onSaveFile?: (blob: Blob, fileName: string) => void;
  maxConcurrent?: number;
}

interface InternalTaskRuntime {
  task: DownloadTask;
  chunks: Uint8Array[];
  controller: AbortController | null;
}

export function loadPersistedDownloadPreferences(): DownloadPreferences {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { maxConcurrent: 2, verifySha256: true };
  }
  try {
    const raw = window.localStorage.getItem(DOWNLOAD_PREFS_STORAGE_KEY);
    if (!raw) return { maxConcurrent: 2, verifySha256: true };
    const parsed = JSON.parse(raw) as Partial<DownloadPreferences>;
    const maxConcurrent =
      typeof parsed.maxConcurrent === 'number' && Number.isFinite(parsed.maxConcurrent)
        ? Math.max(1, Math.min(4, Math.floor(parsed.maxConcurrent)))
        : 2;
    const verifySha256 = typeof parsed.verifySha256 === 'boolean' ? parsed.verifySha256 : true;
    return { maxConcurrent, verifySha256 };
  } catch {
    return { maxConcurrent: 2, verifySha256: true };
  }
}

function savePersistedDownloadPreferences(prefs: DownloadPreferences): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(DOWNLOAD_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

function triggerBrowserSave(blob: Blob, fileName: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

function mergeChunks(chunks: Uint8Array[], totalLength: number): Uint8Array {
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function computeSha256Hex(data: Uint8Array): Promise<string | null> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') {
    return null;
  }
  const view = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', view);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function isLikelyCorsNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'AbortError') return false;
  const msg = err.message.toLowerCase();
  return (
    err.name === 'TypeError' ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('cors')
  );
}

function parseContentRangeTotal(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const match = headerValue.match(/^bytes\s+\d+-\d+\/(\d+|\*)$/i);
  if (!match || match[1] === '*') return null;
  const total = Number(match[1]);
  return Number.isFinite(total) && total > 0 ? total : null;
}

export class SmartDownloadManager {
  private entries = new Map<string, InternalTaskRuntime>();
  private order: string[] = [];
  private listeners = new Set<() => void>();
  private activeCount = 0;
  private maxConcurrent: number;
  private verifySha256: boolean;
  private fetchFn: typeof fetch;
  private onSaveFile: (blob: Blob, fileName: string) => void;

  constructor(deps: DownloadManagerDependencies = {}) {
    const persisted = loadPersistedDownloadPreferences();
    this.maxConcurrent = deps.maxConcurrent ?? persisted.maxConcurrent;
    this.verifySha256 = persisted.verifySha256;
    this.fetchFn = deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.onSaveFile = deps.onSaveFile ?? triggerBrowserSave;
  }

  public getPreferences(): DownloadPreferences {
    return {
      maxConcurrent: this.maxConcurrent,
      verifySha256: this.verifySha256,
    };
  }

  public setPreferences(next: Partial<DownloadPreferences>): DownloadPreferences {
    if (typeof next.maxConcurrent === 'number' && Number.isFinite(next.maxConcurrent)) {
      this.maxConcurrent = Math.max(1, Math.min(4, Math.floor(next.maxConcurrent)));
    }
    if (typeof next.verifySha256 === 'boolean') {
      this.verifySha256 = next.verifySha256;
    }
    const snapshot = this.getPreferences();
    savePersistedDownloadPreferences(snapshot);
    this.pumpQueue();
    return snapshot;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  public getTasks(): DownloadTask[] {
    return this.order
      .map((id) => this.entries.get(id)?.task)
      .filter((t): t is DownloadTask => Boolean(t));
  }

  public getTask(id: string): DownloadTask | null {
    return this.entries.get(id)?.task ?? null;
  }

  public enqueue(input: EnqueueDownloadInput): string {
    const id = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const expectedBytes =
      typeof input.expectedBytes === 'number' && Number.isFinite(input.expectedBytes) && input.expectedBytes > 0
        ? input.expectedBytes
        : null;
    const task: DownloadTask = {
      id,
      fileName: input.fileName || 'download',
      url: input.url,
      sourceLabel: input.sourceLabel,
      expectedBytes,
      bytesReceived: 0,
      totalBytes: expectedBytes,
      progressPercent: 0,
      speedBytesPerSec: 0,
      status: 'queued',
      supportsRange: null,
      resumeAttempted: false,
      sha256Expected: input.sha256Expected?.trim().toLowerCase() || null,
      sha256Actual: null,
      sha256Status: input.sha256Expected ? 'pending' : 'unavailable',
      corsBlocked: false,
      error: null,
      createdAt: Date.now(),
      completedAt: null,
    };

    this.entries.set(id, { task, chunks: [], controller: null });
    this.order.unshift(id);
    this.emit();
    this.pumpQueue();
    return id;
  }

  public enqueueBatch(inputs: EnqueueDownloadInput[]): string[] {
    return inputs.map((item) => this.enqueue(item));
  }

  public pause(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.task.status !== 'downloading') return;
    const bufferedBytes = entry.chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const bytesReceived = Math.max(entry.task.bytesReceived, bufferedBytes);
    const effectiveTotal = entry.task.totalBytes;
    const progressPercent =
      effectiveTotal && effectiveTotal > 0
        ? Math.min(99, Math.round((bytesReceived / effectiveTotal) * 100))
        : entry.task.progressPercent;
    entry.task = {
      ...entry.task,
      status: 'paused',
      bytesReceived,
      progressPercent,
      speedBytesPerSec: 0,
      error: null,
    };
    entry.controller?.abort('paused');
    entry.controller = null;
    this.emit();
  }

  public resume(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (entry.task.status !== 'paused' && entry.task.status !== 'failed') return;

    if (entry.task.status === 'failed') {
      // Failed downloads restart cleanly from 0
      entry.chunks = [];
      entry.task = {
        ...entry.task,
        bytesReceived: 0,
        progressPercent: 0,
        speedBytesPerSec: 0,
        sha256Actual: null,
        sha256Status: entry.task.sha256Expected ? 'pending' : 'unavailable',
        corsBlocked: false,
        error: null,
        status: 'queued',
      };
    } else {
      entry.task = {
        ...entry.task,
        resumeAttempted: entry.task.bytesReceived > 0,
        error: null,
        status: 'queued',
      };
    }
    this.emit();
    this.pumpQueue();
  }

  public cancel(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.task = {
      ...entry.task,
      status: 'cancelled',
      speedBytesPerSec: 0,
      error: null,
    };
    entry.controller?.abort('cancelled');
    entry.controller = null;
    entry.chunks = [];
    this.emit();
    this.pumpQueue();
  }

  public remove(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (entry.task.status === 'downloading') {
      entry.controller?.abort('cancelled');
    }
    entry.chunks = [];
    this.entries.delete(id);
    this.order = this.order.filter((item) => item !== id);
    this.emit();
    this.pumpQueue();
  }

  public clearFinished(): void {
    for (const id of [...this.order]) {
      const entry = this.entries.get(id);
      if (
        entry &&
        (entry.task.status === 'completed' ||
          entry.task.status === 'cancelled' ||
          entry.task.status === 'failed')
      ) {
        entry.chunks = [];
        this.entries.delete(id);
        this.order = this.order.filter((item) => item !== id);
      }
    }
    this.emit();
  }

  private pumpQueue(): void {
    while (this.activeCount < this.maxConcurrent) {
      const nextEntry = [...this.order]
        .reverse()
        .map((id) => this.entries.get(id))
        .find((entry) => entry && entry.task.status === 'queued');

      if (!nextEntry) break;
      void this.runDownload(nextEntry);
    }
  }

  private async runDownload(entry: InternalTaskRuntime): Promise<void> {
    this.activeCount += 1;
    const controller = new AbortController();
    entry.controller = controller;

    const resumeOffset = entry.task.bytesReceived;
    const isResuming = resumeOffset > 0 && entry.task.resumeAttempted;

    entry.task = {
      ...entry.task,
      status: 'downloading',
      error: null,
      corsBlocked: false,
    };
    this.emit();

    try {
      const headers: Record<string, string> = {};
      if (isResuming) {
        headers.Range = `bytes=${resumeOffset}-`;
      }

      const response = await this.fetchFn(entry.task.url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      const acceptRangesHeader = response.headers.get('accept-ranges')?.toLowerCase() ?? '';
      const headerSupportsRange = acceptRangesHeader.includes('bytes');

      if (isResuming) {
        if (response.status !== 206) {
          // Honest Range handling: origin returned 200 or 416 and ignored partial Range
          entry.chunks = [];
          entry.task = {
            ...entry.task,
            status: 'failed',
            supportsRange: false,
            bytesReceived: 0,
            progressPercent: 0,
            speedBytesPerSec: 0,
            error:
              response.status === 200
                ? 'Resume is not supported by this origin (server returned HTTP 200 instead of 206 Partial Content). Click Retry to restart from 0%.'
                : `Resume failed with HTTP ${response.status}. Click Retry to restart from 0%.`,
          };
          this.emit();
          return;
        }
      }

      if (!response.ok) {
        entry.task = {
          ...entry.task,
          status: 'failed',
          speedBytesPerSec: 0,
          error: `Download failed with HTTP ${response.status}.`,
        };
        this.emit();
        return;
      }

      const contentLengthHeader = response.headers.get('content-length');
      const parsedContentLength = contentLengthHeader ? Number(contentLengthHeader) : NaN;
      const rangeTotal = parseContentRangeTotal(response.headers.get('content-range'));

      const totalBytes =
        rangeTotal ??
        (Number.isFinite(parsedContentLength) && parsedContentLength > 0
          ? isResuming
            ? resumeOffset + parsedContentLength
            : parsedContentLength
          : entry.task.expectedBytes);

      entry.task = {
        ...entry.task,
        supportsRange: response.status === 206 ? true : headerSupportsRange ? true : false,
        totalBytes,
      };
      this.emit();

      let bytesReceived = isResuming ? resumeOffset : 0;
      if (!isResuming) {
        entry.chunks = [];
      }

      const startedAt = Date.now();
      let lastEmitAt = startedAt;

      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done || entry.task.status !== 'downloading') break;
            if (!value || value.byteLength === 0) continue;

            entry.chunks.push(value);
            bytesReceived += value.byteLength;

            const now = Date.now();
            if (entry.chunks.length === 1 || now - lastEmitAt >= 120) {
              const elapsedSec = Math.max(0.1, (now - startedAt) / 1000);
              const deltaBytes = bytesReceived - (isResuming ? resumeOffset : 0);
              const speedBytesPerSec = Math.round(deltaBytes / elapsedSec);
              const effectiveTotal = entry.task.totalBytes;
              const progressPercent =
                effectiveTotal && effectiveTotal > 0
                  ? Math.min(99, Math.round((bytesReceived / effectiveTotal) * 100))
                  : 0;

              entry.task = {
                ...entry.task,
                bytesReceived,
                speedBytesPerSec,
                progressPercent,
              };
              lastEmitAt = now;
              this.emit();
            }
          }
        } finally {
          reader.releaseLock();
        }
      } else {
        const buffer = await response.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        entry.chunks.push(bytes);
        bytesReceived += bytes.byteLength;
      }

      // If paused, cancelled, or superseded by a resumed attempt during read, stop cleanly without saving
      if (entry.controller !== controller || entry.task.status !== 'downloading') {
        return;
      }

      const finalBuffer = mergeChunks(entry.chunks, bytesReceived);
      entry.chunks = [];

      const mimeType = response.headers.get('content-type') || 'application/octet-stream';
      let sha256Actual: string | null = null;
      let sha256Status: ChecksumStatus = entry.task.sha256Expected ? 'pending' : 'unavailable';

      if (entry.task.sha256Expected && this.verifySha256) {
        entry.task = {
          ...entry.task,
          status: 'verifying',
          bytesReceived,
          totalBytes: entry.task.totalBytes ?? bytesReceived,
          progressPercent: 100,
          speedBytesPerSec: 0,
        };
        this.emit();

        sha256Actual = await computeSha256Hex(finalBuffer);
        if (!sha256Actual) {
          sha256Status = 'unavailable';
        } else if (sha256Actual.toLowerCase() === entry.task.sha256Expected.toLowerCase()) {
          sha256Status = 'verified';
        } else {
          sha256Status = 'mismatch';
          entry.task = {
            ...entry.task,
            status: 'failed',
            sha256Actual,
            sha256Status: 'mismatch',
            error: `SHA-256 verification failed (expected ${entry.task.sha256Expected.slice(0, 12)}…, got ${sha256Actual.slice(0, 12)}…). File was blocked from saving.`,
          };
          this.emit();
          return;
        }
      }

      const blob = new Blob([finalBuffer.buffer as ArrayBuffer], { type: mimeType });
      this.onSaveFile(blob, entry.task.fileName);

      entry.task = {
        ...entry.task,
        status: 'completed',
        bytesReceived,
        totalBytes: entry.task.totalBytes ?? bytesReceived,
        progressPercent: 100,
        speedBytesPerSec: 0,
        sha256Actual,
        sha256Status,
        completedAt: Date.now(),
      };
      this.emit();
    } catch (err) {
      if (controller.signal.aborted && controller.signal.reason === 'paused') {
        return;
      }
      if (entry.controller !== controller && entry.task.status !== 'cancelled') {
        return;
      }
      if (entry.task.status === 'paused' || entry.task.status === 'cancelled') {
        this.emit();
        return;
      }
      if (err instanceof Error && err.name === 'AbortError') {
        entry.task = {
          ...entry.task,
          status: 'cancelled',
          speedBytesPerSec: 0,
        };
        this.emit();
        return;
      }

      const corsBlocked = isLikelyCorsNetworkError(err);
      entry.chunks = [];
      entry.task = {
        ...entry.task,
        status: 'failed',
        speedBytesPerSec: 0,
        corsBlocked,
        error: corsBlocked
          ? 'Browser fetch was blocked by CORS or network rules on this file host. Use Direct Browser Download below.'
          : err instanceof Error
            ? err.message
            : 'Unexpected download failure.',
      };
      this.emit();
    } finally {
      if (entry.controller === controller) {
        entry.controller = null;
      }
      this.activeCount = Math.max(0, this.activeCount - 1);
      this.pumpQueue();
    }
  }
}

export const downloadManager = new SmartDownloadManager();

export function useDownloadManager() {
  const [tasks, setTasks] = useState<DownloadTask[]>(() => downloadManager.getTasks());

  useEffect(() => {
    return downloadManager.subscribe(() => {
      setTasks(downloadManager.getTasks());
    });
  }, []);

  return {
    tasks,
    enqueue: (input: EnqueueDownloadInput) => downloadManager.enqueue(input),
    enqueueBatch: (inputs: EnqueueDownloadInput[]) => downloadManager.enqueueBatch(inputs),
    pause: (id: string) => downloadManager.pause(id),
    resume: (id: string) => downloadManager.resume(id),
    cancel: (id: string) => downloadManager.cancel(id),
    remove: (id: string) => downloadManager.remove(id),
    clearFinished: () => downloadManager.clearFinished(),
  };
}
