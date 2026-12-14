export const REPO_FILES_BUCKET = 'repo-files' as const;

/**
 * Actual Storage global limit verified against Supabase project kkjsacxhdliizgxqovks
 * via GET /v1/projects/{ref}/config/storage (fileSizeLimit = 52428800 bytes / 50 MiB).
 */
export const SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES = 52_428_800;

export const DEFAULT_REPO_FILE_SIZE_LIMIT_BYTES = SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolves a configurable file size limit while guaranteeing it can never exceed
 * the verified Supabase project Storage ceiling.
 */
export function resolveRepoFileSizeLimitBytes(configuredBytes?: number | null): number {
  if (typeof configuredBytes !== 'number' || !Number.isFinite(configuredBytes)) {
    return DEFAULT_REPO_FILE_SIZE_LIMIT_BYTES;
  }
  const normalized = Math.floor(configuredBytes);
  if (normalized <= 0) {
    throw new Error('Repository file size limit must be greater than zero bytes.');
  }
  if (normalized > SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES) {
    throw new Error(
      `Configured limit (${normalized} bytes) exceeds verified Supabase Storage ceiling (${SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES} bytes).`
    );
  }
  return normalized;
}

export function assertValidRepoFileSize(
  sizeBytes: number,
  maxBytes: number = resolveRepoFileSizeLimitBytes()
): void {
  const effectiveMax = resolveRepoFileSizeLimitBytes(maxBytes);
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
    throw new Error('File size must be a non-negative number of bytes.');
  }
  if (sizeBytes > effectiveMax) {
    const maxMiB = (effectiveMax / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
    throw new Error(`File exceeds maximum allowed repository object size (${maxMiB} MiB).`);
  }
}

export function sanitizeRepoRelativeFilePath(rawFilePath: string): string {
  const normalized = rawFilePath.replace(/\\/g, '/').trim().replace(/^\/+|\/+$/g, '');
  if (!normalized) {
    throw new Error('Repository file path cannot be empty.');
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new Error('Repository file path contains invalid directory traversal segments.');
    }
    if (/[\u0000-\u001f\u007f]/.test(seg)) {
      throw new Error('Repository file path contains invalid control characters.');
    }
  }
  return segments.join('/');
}

/**
 * Builds canonical object key inside 'repo-files':
 *   <owner_id>/<repository_id>/<version_id>/<file_path>
 */
export function buildRepoStorageObjectPath(params: {
  ownerId: string;
  repositoryId: string;
  versionId: string;
  filePath: string;
}): string {
  const ownerId = params.ownerId.trim();
  const repositoryId = params.repositoryId.trim();
  const versionId = params.versionId.trim();

  if (!UUID_REGEX.test(ownerId)) {
    throw new Error('Invalid ownerId UUID for repository storage path.');
  }
  if (!UUID_REGEX.test(repositoryId)) {
    throw new Error('Invalid repositoryId UUID for repository storage path.');
  }
  if (!UUID_REGEX.test(versionId)) {
    throw new Error('Invalid versionId UUID for repository storage path.');
  }

  const cleanFilePath = sanitizeRepoRelativeFilePath(params.filePath);
  return `${ownerId}/${repositoryId}/${versionId}/${cleanFilePath}`;
}
