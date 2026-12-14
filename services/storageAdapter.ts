import type { SupabaseClient } from '@supabase/supabase-js';
import {
  REPO_FILES_BUCKET,
  SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES,
  assertValidRepoFileSize,
  resolveRepoFileSizeLimitBytes,
} from '../lib/repoStorageConfig';
import type { Database } from '../types/database';

export type StorageProviderId = 'supabase-free' | 'cloudflare-r2';

export interface StorageProviderCapabilities {
  activeProvider: StorageProviderId;
  maxFileSizeBytes: number;
  externalStorageConfigured: boolean;
  supportsDirectSignedDownloads: boolean;
  supportsDirectSignedUploads: boolean;
  summary: string;
}

export interface RepoStorageAdapter {
  readonly providerId: StorageProviderId;
  readonly maxFileSizeBytes: number;
  uploadObject(params: {
    storagePath: string;
    file: Blob;
    mimeType: string;
  }): Promise<{ error: { message: string } | null }>;
  createSignedDownloadUrl(params: {
    storagePath: string;
    fileName: string;
    expiresInSeconds: number;
  }): Promise<{ signedUrl: string | null; error: { message: string } | null }>;
  removeObjects(paths: string[]): Promise<{ removedCount: number; error: { message: string } | null }>;
  listObjects(prefix: string, options?: { limit?: number; offset?: number; search?: string }): Promise<{
    entries: Array<{ id: string | null; name: string }>;
    error: { message: string } | null;
  }>;
}

/**
 * Default Zero-Budget / Free-First storage adapter using Supabase Private Storage ('repo-files')
 * capped strictly at the verified 50 MiB Supabase ceiling.
 */
export class SupabaseRepoStorageAdapter implements RepoStorageAdapter {
  public readonly providerId: StorageProviderId = 'supabase-free';
  public readonly maxFileSizeBytes = SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES;

  constructor(private readonly client: SupabaseClient<Database>) {}

  public async uploadObject(params: {
    storagePath: string;
    file: Blob;
    mimeType: string;
  }): Promise<{ error: { message: string } | null }> {
    assertValidRepoFileSize(params.file.size, resolveRepoFileSizeLimitBytes(this.maxFileSizeBytes));
    const { error } = await this.client.storage
      .from(REPO_FILES_BUCKET)
      .upload(params.storagePath, params.file, {
        cacheControl: '3600',
        contentType: params.mimeType || 'application/octet-stream',
        upsert: true,
      });
    return { error: error ? { message: error.message } : null };
  }

  public async createSignedDownloadUrl(params: {
    storagePath: string;
    fileName: string;
    expiresInSeconds: number;
  }): Promise<{ signedUrl: string | null; error: { message: string } | null }> {
    const ttl = Math.max(30, Math.min(3600, Math.floor(params.expiresInSeconds || 120)));
    const { data, error } = await this.client.storage
      .from(REPO_FILES_BUCKET)
      .createSignedUrl(params.storagePath, ttl, { download: params.fileName });
    return {
      signedUrl: data?.signedUrl ?? null,
      error: error ? { message: error.message } : null,
    };
  }

  public async removeObjects(
    paths: string[]
  ): Promise<{ removedCount: number; error: { message: string } | null }> {
    if (paths.length === 0) return { removedCount: 0, error: null };
    const { data, error } = await this.client.storage.from(REPO_FILES_BUCKET).remove(paths);
    return {
      removedCount: Array.isArray(data) ? data.length : 0,
      error: error ? { message: error.message } : null,
    };
  }

  public async listObjects(
    prefix: string,
    options?: { limit?: number; offset?: number; search?: string }
  ): Promise<{
    entries: Array<{ id: string | null; name: string }>;
    error: { message: string } | null;
  }> {
    const { data, error } = await this.client.storage.from(REPO_FILES_BUCKET).list(prefix, {
      limit: options?.limit ?? 100,
      offset: options?.offset ?? 0,
      sortBy: { column: 'name', order: 'asc' },
      ...(options?.search ? { search: options.search } : {}),
    });
    return {
      entries: (data || []).map((entry) => ({ id: entry.id ?? null, name: entry.name })),
      error: error ? { message: error.message } : null,
    };
  }
}

export const R2_STORAGE_PATH_PREFIX = 'r2://' as const;

export function isR2StoragePath(storagePath: string): boolean {
  return typeof storagePath === 'string' && storagePath.startsWith(R2_STORAGE_PATH_PREFIX);
}

export function stripR2StoragePrefix(storagePath: string): string {
  return isR2StoragePath(storagePath)
    ? storagePath.slice(R2_STORAGE_PATH_PREFIX.length)
    : storagePath;
}

/**
 * Browser-safe external R2/S3 adapter: uploads and downloads go directly from browser <-> R2
 * via server-signed AWS SigV4 URLs (/api/storage/r2/presign-*). Zero binary data traverses Express/Vercel.
 */
export class CloudflareR2RepoStorageAdapter implements RepoStorageAdapter {
  public readonly providerId: StorageProviderId = 'cloudflare-r2';

  constructor(
    private readonly client: SupabaseClient<Database>,
    public readonly maxFileSizeBytes: number
  ) {}

  private async getAccessToken(): Promise<string> {
    const { data } = await this.client.auth.getSession();
    const token = data.session?.access_token;
    if (!token) {
      throw new Error('Authentication session required to request direct R2 upload URL.');
    }
    return token;
  }

  public async uploadObject(params: {
    storagePath: string;
    file: Blob;
    mimeType: string;
  }): Promise<{ error: { message: string } | null }> {
    const cleanKey = stripR2StoragePrefix(params.storagePath);
    const segments = cleanKey.split('/');
    if (segments.length < 4) {
      return { error: { message: 'Invalid repository storage path for R2 upload.' } };
    }
    const [, repositoryId, versionId, ...rest] = segments;
    const filePath = rest.join('/');
    const normalizedMime = params.mimeType || 'application/octet-stream';

    try {
      const token = await this.getAccessToken();
      const presignRes = await fetch('/api/storage/r2/presign-upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          repositoryId,
          versionId,
          filePath,
          sizeBytes: params.file.size,
          mimeType: normalizedMime,
        }),
      });

      const presignBody = (await presignRes.json().catch(() => null)) as {
        uploadUrl?: string;
        error?: string;
      } | null;

      if (!presignRes.ok || !presignBody?.uploadUrl) {
        return {
          error: {
            message: presignBody?.error || `Failed to obtain R2 upload URL (HTTP ${presignRes.status}).`,
          },
        };
      }

      const uploadRes = await fetch(presignBody.uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': normalizedMime,
        },
        body: params.file,
      });

      if (!uploadRes.ok) {
        return {
          error: {
            message: `Direct R2 upload failed with HTTP ${uploadRes.status}. Check bucket CORS policy.`,
          },
        };
      }

      return { error: null };
    } catch (err) {
      return {
        error: {
          message: err instanceof Error ? err.message : 'Direct R2 upload failed.',
        },
      };
    }
  }

  public async createSignedDownloadUrl(params: {
    storagePath: string;
    fileName: string;
    expiresInSeconds: number;
  }): Promise<{ signedUrl: string | null; error: { message: string } | null }> {
    const cleanKey = stripR2StoragePrefix(params.storagePath);
    const segments = cleanKey.split('/');
    if (segments.length < 4) {
      return { signedUrl: null, error: { message: 'Invalid R2 object key.' } };
    }
    const [, repositoryId] = segments;

    try {
      const { data } = await this.client.auth.getSession();
      const token = data.session?.access_token;
      const res = await fetch('/api/storage/r2/presign-download', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          repositoryId,
          storagePath: params.storagePath,
          fileName: params.fileName,
          expiresInSeconds: params.expiresInSeconds,
        }),
      });
      const body = (await res.json().catch(() => null)) as {
        signedUrl?: string;
        error?: string;
      } | null;
      if (!res.ok || !body?.signedUrl) {
        return {
          signedUrl: null,
          error: {
            message: body?.error || `Unable to sign R2 download URL (HTTP ${res.status}).`,
          },
        };
      }
      return { signedUrl: body.signedUrl, error: null };
    } catch (err) {
      return {
        signedUrl: null,
        error: { message: err instanceof Error ? err.message : 'Unable to reach R2 presign endpoint.' },
      };
    }
  }

  public async removeObjects(
    paths: string[]
  ): Promise<{ removedCount: number; error: { message: string } | null }> {
    if (paths.length === 0) return { removedCount: 0, error: null };
    try {
      const token = await this.getAccessToken();
      const res = await fetch('/api/storage/r2/delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ storagePaths: paths }),
      });
      const body = (await res.json().catch(() => null)) as {
        removedCount?: number;
        error?: string;
      } | null;
      if (!res.ok) {
        return {
          removedCount: 0,
          error: { message: body?.error || `Failed to delete R2 objects (HTTP ${res.status}).` },
        };
      }
      return { removedCount: body?.removedCount ?? paths.length, error: null };
    } catch (err) {
      return {
        removedCount: 0,
        error: { message: err instanceof Error ? err.message : 'Unable to delete R2 objects.' },
      };
    }
  }

  public async listObjects(): Promise<{
    entries: Array<{ id: string | null; name: string }>;
    error: { message: string } | null;
  }> {
    return { entries: [], error: null };
  }
}

export function getFreeFirstStorageCapabilities(): StorageProviderCapabilities {
  return {
    activeProvider: 'supabase-free',
    maxFileSizeBytes: SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES,
    externalStorageConfigured: false,
    supportsDirectSignedDownloads: true,
    supportsDirectSignedUploads: true,
    summary:
      'Supabase Private Storage (Free-First, 50 MiB/file max). External S3/R2 bucket adapter is supported when configured; large weights are never proxied through Vercel or Express.',
  };
}

export async function fetchStorageCapabilities(): Promise<StorageProviderCapabilities> {
  if (typeof window === 'undefined') {
    return getFreeFirstStorageCapabilities();
  }
  try {
    const res = await fetch('/api/storage/capabilities');
    if (!res.ok) return getFreeFirstStorageCapabilities();
    const data = (await res.json().catch(() => null)) as StorageProviderCapabilities | null;
    if (data && typeof data.maxFileSizeBytes === 'number' && data.activeProvider) {
      return data;
    }
  } catch {
    // Fallback safely to Free-First 50 MiB limit
  }
  return getFreeFirstStorageCapabilities();
}

