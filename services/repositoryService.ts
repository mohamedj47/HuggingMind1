import type { SupabaseClient } from '@supabase/supabase-js';
import {
  REPO_FILES_BUCKET,
  assertValidRepoFileSize,
  buildRepoStorageObjectPath,
  resolveRepoFileSizeLimitBytes,
  sanitizeRepoRelativeFilePath,
} from '../lib/repoStorageConfig';
import { getSupabaseClient, getSupabaseClientAsync } from '../lib/supabase';
import { validateRepoUploadBlob } from '../utils/fileValidation';
import {
  CloudflareR2RepoStorageAdapter,
  R2_STORAGE_PATH_PREFIX,
  SupabaseRepoStorageAdapter,
  fetchStorageCapabilities,
  isR2StoragePath,
  stripR2StoragePrefix,
} from './storageAdapter';
import type {
  Database,
  ProfileRow,
  RepositoryFileRow,
  RepositoryRow,
  RepositoryType,
  RepositoryVersionRow,
  VisibilityType,
} from '../types/database';

export const REPO_SLUG_REGEX = /^[a-z0-9][a-z0-9._-]{1,98}$/;
export const REPO_BRANCH_REGEX = /^[a-zA-Z0-9._/-]{1,64}$/;
export const REPO_VERSION_TAG_REGEX = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,31})?$/;
export const VALID_REPO_TYPES: ReadonlySet<RepositoryType> = new Set([
  'model',
  'dataset',
  'space',
]);
export const VALID_VISIBILITIES: ReadonlySet<VisibilityType> = new Set(['public', 'private']);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RepositoryOwnerSummary = Pick<
  ProfileRow,
  'id' | 'username' | 'full_name' | 'avatar_url' | 'is_verified'
>;

export interface CreateRepositoryInput {
  name: string;
  slug: string;
  repoType: RepositoryType;
  visibility?: VisibilityType;
  description?: string | null;
  task?: string | null;
  library?: string | null;
  sdk?: string | null;
  tags?: string[];
  license?: string | null;
  defaultBranch?: string;
  initialCommitMessage?: string | null;
}

export interface CreateRepositoryResult {
  repository: RepositoryRow;
  initialVersion: RepositoryVersionRow;
}

export interface RepositoryDetailBundle {
  repository: RepositoryRow;
  owner: RepositoryOwnerSummary;
  latestVersion: RepositoryVersionRow | null;
}

export interface UpdateRepositoryInput {
  name?: string;
  slug?: string;
  visibility?: VisibilityType;
  description?: string | null;
  task?: string | null;
  library?: string | null;
  sdk?: string | null;
  tags?: string[];
  license?: string | null;
  defaultBranch?: string;
}

export interface DeleteRepositoryResult {
  deleted: true;
  repositoryId: string;
  removedStorageObjects: number;
}

export interface SafeRepoDeletionAdapter {
  ownerId: string;
  repositoryId: string;
  listDbStoragePaths: () => Promise<string[]>;
  listBucketStoragePaths: () => Promise<string[]>;
  removeStoragePaths: (paths: string[]) => Promise<{ error: { message: string } | null }>;
  deleteRepositoryRow: () => Promise<{ deletedId: string | null; error: { message: string } | null }>;
}

function resolveClient(clientOverride?: SupabaseClient<Database>): SupabaseClient<Database> {
  return clientOverride ?? getSupabaseClient();
}

async function resolveClientAsync(
  clientOverride?: SupabaseClient<Database>
): Promise<SupabaseClient<Database>> {
  if (clientOverride) return clientOverride;
  return getSupabaseClientAsync();
}

function assertValidUuid(value: string, label: string): string {
  const trimmed = (value || '').trim();
  if (!UUID_REGEX.test(trimmed)) {
    throw new Error(`Invalid ${label}.`);
  }
  return trimmed;
}

export function normalizeRepositorySlug(raw: string): string {
  const normalized = (raw || '').trim().toLowerCase();
  if (!REPO_SLUG_REGEX.test(normalized)) {
    throw new Error(
      'Repository slug must be 2–99 characters, start with a lowercase letter or number, and contain only lowercase letters, numbers, dots, underscores, or hyphens.'
    );
  }
  return normalized;
}

export function validateRepositoryName(raw: string): string {
  const trimmed = (raw || '').trim();
  if (trimmed.length < 1 || trimmed.length > 120) {
    throw new Error('Repository name must be between 1 and 120 characters.');
  }
  return trimmed;
}

export function validateRepositoryType(raw: string): RepositoryType {
  if (!VALID_REPO_TYPES.has(raw as RepositoryType)) {
    throw new Error('Repository type must be one of: model, dataset, or space.');
  }
  return raw as RepositoryType;
}

export function validateRepositoryVisibility(raw?: string): VisibilityType {
  const value = raw === undefined ? 'public' : raw;
  if (!VALID_VISIBILITIES.has(value as VisibilityType)) {
    throw new Error('Repository visibility must be either public or private.');
  }
  return value as VisibilityType;
}

export function validateDefaultBranch(raw?: string): string {
  const value = (raw === undefined ? 'main' : raw).trim();
  if (!REPO_BRANCH_REGEX.test(value)) {
    throw new Error('Default branch must be 1–64 valid branch characters.');
  }
  return value;
}

export function sanitizeRepositoryTags(tags?: string[]): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const tag of tags) {
    if (typeof tag !== 'string') continue;
    const t = tag.trim().toLowerCase();
    if (!t || t.length > 48 || seen.has(t)) continue;
    seen.add(t);
    clean.push(t);
    if (clean.length >= 25) break;
  }
  return clean;
}

export function isOwnedRepoStoragePath(
  storagePath: string,
  ownerId: string,
  repositoryId: string
): boolean {
  if (!storagePath || typeof storagePath !== 'string') return false;
  const withoutR2 = stripR2StoragePrefix(storagePath.trim());
  const normalized = withoutR2.replace(/\\/g, '/').trim();
  const expectedPrefix = `${ownerId}/${repositoryId}/`;
  if (!normalized.startsWith(expectedPrefix)) return false;
  const remainder = normalized.slice(expectedPrefix.length);
  if (!remainder) return false;
  const segments = remainder.split('/');
  if (segments.length < 2) return false; // Must include <version_id>/<file_path>
  return segments.every((seg) => Boolean(seg) && seg !== '.' && seg !== '..');
}

async function requireAuthenticatedUserId(client: SupabaseClient<Database>): Promise<string> {
  const { data, error } = await client.auth.getUser();
  if (error || !data.user?.id) {
    throw new Error('Authentication required.');
  }
  return data.user.id;
}

async function listRepoBucketObjectsRecursive(
  client: SupabaseClient<Database>,
  ownerId: string,
  repositoryId: string
): Promise<string[]> {
  const storageAdapter = new SupabaseRepoStorageAdapter(client);
  const repoPrefix = `${ownerId}/${repositoryId}`;
  const collected: string[] = [];
  const queue: string[] = [repoPrefix];
  const visitedPrefixes = new Set<string>();

  while (queue.length > 0) {
    const currentPrefix = queue.shift()!;
    if (visitedPrefixes.has(currentPrefix)) continue;
    visitedPrefixes.add(currentPrefix);

    let offset = 0;
    const limit = 100;
    while (true) {
      const { entries, error } = await storageAdapter.listObjects(currentPrefix, { limit, offset });
      if (error) {
        throw new Error(`Failed to inspect repository storage files: ${error.message}`);
      }
      for (const entry of entries) {
        if (!entry.name || entry.name === '.' || entry.name === '..') continue;
        const fullPath = `${currentPrefix}/${entry.name}`;
        // Supabase Storage folders have id === null
        if (entry.id === null) {
          queue.push(fullPath);
        } else {
          collected.push(fullPath);
        }
      }
      if (entries.length < limit) break;
      offset += limit;
    }
  }

  return collected;
}

export async function executeSafeRepositoryDeletion(
  adapter: SafeRepoDeletionAdapter
): Promise<DeleteRepositoryResult> {
  const ownerId = assertValidUuid(adapter.ownerId, 'ownerId');
  const repositoryId = assertValidUuid(adapter.repositoryId, 'repositoryId');

  const [dbPaths, bucketPaths] = await Promise.all([
    adapter.listDbStoragePaths(),
    adapter.listBucketStoragePaths(),
  ]);

  const unsafeDbPath = dbPaths.find((p) => !isOwnedRepoStoragePath(p, ownerId, repositoryId));
  if (unsafeDbPath) {
    throw new Error(
      'Aborted repository deletion: detected file reference outside the repository storage boundary.'
    );
  }

  const scopedPaths = Array.from(
    new Set(
      [...dbPaths, ...bucketPaths].filter((p) =>
        isOwnedRepoStoragePath(p, ownerId, repositoryId)
      )
    )
  );

  // 1. Delete all owned Storage files FIRST while repositories row still exists for Storage RLS
  if (scopedPaths.length > 0) {
    const batchSize = 100;
    for (let i = 0; i < scopedPaths.length; i += batchSize) {
      const batch = scopedPaths.slice(i, i + batchSize);
      const { error: removeErr } = await adapter.removeStoragePaths(batch);
      if (removeErr) {
        throw new Error(
          `Repository was not deleted because storage cleanup failed: ${removeErr.message}`
        );
      }
    }

    // Re-verify nothing remains inside the repository storage prefix
    const remainingBucketPaths = (await adapter.listBucketStoragePaths()).filter((p) =>
      isOwnedRepoStoragePath(p, ownerId, repositoryId)
    );
    if (remainingBucketPaths.length > 0) {
      throw new Error(
        `Repository was not deleted because ${remainingBucketPaths.length} storage file(s) could not be removed.`
      );
    }
  }

  // 2. Delete repository row (cascades repository_versions, repository_files, etc.)
  const { deletedId, error: dbDeleteErr } = await adapter.deleteRepositoryRow();
  if (dbDeleteErr || !deletedId) {
    throw new Error(
      dbDeleteErr?.message ||
        'Repository deletion failed or you do not have permission to delete this repository.'
    );
  }

  return {
    deleted: true,
    repositoryId: deletedId,
    removedStorageObjects: scopedPaths.length,
  };
}

export async function createRepository(
  input: CreateRepositoryInput,
  clientOverride?: SupabaseClient<Database>
): Promise<CreateRepositoryResult> {
  const client = await resolveClientAsync(clientOverride);
  await requireAuthenticatedUserId(client);

  const name = validateRepositoryName(input.name);
  const slug = normalizeRepositorySlug(input.slug);
  const repoType = validateRepositoryType(input.repoType);
  const visibility = validateRepositoryVisibility(input.visibility);
  const defaultBranch = validateDefaultBranch(input.defaultBranch);
  const tags = sanitizeRepositoryTags(input.tags);

  const { data, error } = await client.rpc('create_repository_with_initial_version', {
    p_name: name,
    p_slug: slug,
    p_repo_type: repoType,
    p_visibility: visibility,
    p_description: input.description?.trim() || null,
    p_task: input.task?.trim() || null,
    p_library: input.library?.trim() || null,
    p_sdk: input.sdk?.trim() || null,
    p_tags: tags,
    p_license: input.license?.trim() || null,
    p_default_branch: defaultBranch,
    p_initial_commit_message: input.initialCommitMessage?.trim() || 'Initial version',
  });

  if (error) {
    if (error.code === '23505') {
      throw new Error(
        `A ${repoType} repository with slug "${slug}" already exists on your account.`
      );
    }
    if (error.code === '42501') {
      throw new Error('Authentication required to create a repository.');
    }
    throw new Error(error.message || 'Unable to create repository.');
  }

  const payload = data as unknown as {
    repository?: RepositoryRow;
    initial_version?: RepositoryVersionRow;
  } | null;

  if (!payload?.repository || !payload?.initial_version) {
    throw new Error('Unexpected response while creating repository and initial version.');
  }

  return {
    repository: payload.repository,
    initialVersion: payload.initial_version,
  };
}

export async function getRepositoryBySlug(
  params: {
    username: string;
    slug: string;
    repoType?: RepositoryType;
  },
  clientOverride?: SupabaseClient<Database>
): Promise<RepositoryDetailBundle | null> {
  const client = await resolveClientAsync(clientOverride);
  const normalizedUsername = decodeURIComponent(params.username || '').trim().toLowerCase();
  if (!normalizedUsername) return null;

  const normalizedSlug = normalizeRepositorySlug(params.slug);
  if (params.repoType !== undefined) {
    validateRepositoryType(params.repoType);
  }

  const { data: owner, error: ownerErr } = await client
    .from('profiles')
    .select('id, username, full_name, avatar_url, is_verified')
    .eq('username', normalizedUsername)
    .maybeSingle();

  if (ownerErr) throw new Error(ownerErr.message);
  if (!owner) return null;

  let repoQuery = client
    .from('repositories')
    .select('*')
    .eq('owner_id', owner.id)
    .eq('slug', normalizedSlug);

  if (params.repoType) {
    repoQuery = repoQuery.eq('repo_type', params.repoType);
  }

  const { data: repoRows, error: repoErr } = await repoQuery
    .order('updated_at', { ascending: false })
    .limit(2);

  if (repoErr) throw new Error(repoErr.message);
  const repository = repoRows?.[0] ?? null;
  if (!repository) return null;

  const latestVersion = await getLatestRepositoryVersion(repository.id, client);

  return {
    repository,
    owner,
    latestVersion,
  };
}

export async function getUserRepositories(
  params: {
    ownerId?: string;
    username?: string;
    repoType?: RepositoryType;
    visibility?: VisibilityType;
    limit?: number;
  },
  clientOverride?: SupabaseClient<Database>
): Promise<RepositoryRow[]> {
  const client = await resolveClientAsync(clientOverride);
  let targetOwnerId = params.ownerId ? assertValidUuid(params.ownerId, 'ownerId') : '';

  if (!targetOwnerId && params.username) {
    const normalizedUsername = decodeURIComponent(params.username).trim().toLowerCase();
    if (!normalizedUsername) return [];
    const { data: prof, error: profErr } = await client
      .from('profiles')
      .select('id')
      .eq('username', normalizedUsername)
      .maybeSingle();
    if (profErr) throw new Error(profErr.message);
    if (!prof) return [];
    targetOwnerId = prof.id;
  }

  if (!targetOwnerId) {
    throw new Error('Either ownerId or username must be provided to list user repositories.');
  }

  let query = client.from('repositories').select('*').eq('owner_id', targetOwnerId);

  if (params.repoType !== undefined) {
    query = query.eq('repo_type', validateRepositoryType(params.repoType));
  }
  if (params.visibility !== undefined) {
    query = query.eq('visibility', validateRepositoryVisibility(params.visibility));
  }

  const safeLimit =
    typeof params.limit === 'number' && Number.isFinite(params.limit)
      ? Math.max(1, Math.min(100, Math.floor(params.limit)))
      : 50;

  const { data, error } = await query
    .order('updated_at', { ascending: false })
    .limit(safeLimit);

  if (error) throw new Error(error.message);
  return data || [];
}

export interface PublicRepositoryItem {
  repository: RepositoryRow;
  owner: RepositoryOwnerSummary | null;
}

export interface PublicRepositoriesResult {
  items: PublicRepositoryItem[];
  totalCount: number;
  hasMore: boolean;
}

function escapePostgrestLikePattern(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
    .replace(/[,()]/g, ' ')
    .trim();
}

export async function getPublicRepositories(
  params: {
    repoType?: RepositoryType;
    search?: string;
    sortBy?: 'trending' | 'likes' | 'recent' | 'downloads';
    task?: string;
    library?: string;
    sdk?: string;
    license?: string;
    limit?: number;
    offset?: number;
    includeOwnPrivate?: boolean;
    viewerUserId?: string | null;
  } = {},
  clientOverride?: SupabaseClient<Database>
): Promise<PublicRepositoriesResult> {
  const client = await resolveClientAsync(clientOverride);

  const safeLimit =
    typeof params.limit === 'number' && Number.isFinite(params.limit)
      ? Math.max(1, Math.min(50, Math.floor(params.limit)))
      : 12;
  const safeOffset =
    typeof params.offset === 'number' && Number.isFinite(params.offset)
      ? Math.max(0, Math.floor(params.offset))
      : 0;
  const safeViewerId =
    params.includeOwnPrivate && params.viewerUserId && UUID_REGEX.test(params.viewerUserId.trim())
      ? params.viewerUserId.trim()
      : null;

  let query = client.from('repositories').select('*', { count: 'exact' });

  if (safeViewerId) {
    query = query.or(
      `and(visibility.eq.public,is_hidden.eq.false),owner_id.eq.${safeViewerId}`
    );
  } else {
    query = query.eq('visibility', 'public');
  }

  if (params.repoType !== undefined) {
    query = query.eq('repo_type', validateRepositoryType(params.repoType));
  }

  const cleanTask = params.task?.trim();
  if (cleanTask) {
    const normalizedTask = cleanTask.replace(/^task_categories:/i, '');
    query = query.ilike('task', `%${escapePostgrestLikePattern(normalizedTask)}%`);
  }

  const cleanLibrary = params.library?.trim();
  if (cleanLibrary) {
    const normalizedLib = cleanLibrary.replace(/^(format|modality|library):/i, '');
    const escapedLib = escapePostgrestLikePattern(normalizedLib);
    const libTag = normalizedLib.toLowerCase();
    if (/^[a-z0-9._-]+$/i.test(libTag)) {
      query = query.or(`library.ilike.%${escapedLib}%,tags.cs.{${libTag}}`);
    } else {
      query = query.ilike('library', `%${escapedLib}%`);
    }
  }

  const cleanSdk = params.sdk?.trim();
  if (cleanSdk) {
    query = query.ilike('sdk', `%${escapePostgrestLikePattern(cleanSdk)}%`);
  }

  const cleanLicense = params.license?.trim();
  if (cleanLicense) {
    const normalizedLicense = cleanLicense.replace(/^license:/i, '');
    const escapedLic = escapePostgrestLikePattern(normalizedLicense);
    const licTag = `license:${normalizedLicense.toLowerCase()}`;
    if (/^[a-z0-9._:-]+$/i.test(licTag)) {
      query = query.or(`license.ilike.%${escapedLic}%,tags.cs.{${licTag}}`);
    } else {
      query = query.ilike('license', `%${escapedLic}%`);
    }
  }

  const rawSearch = params.search?.trim() || '';
  const cleanSearch = rawSearch ? escapePostgrestLikePattern(rawSearch) : '';
  if (cleanSearch) {
    const orClauses = [
      `name.ilike.%${cleanSearch}%`,
      `slug.ilike.%${cleanSearch}%`,
      `description.ilike.%${cleanSearch}%`,
      `task.ilike.%${cleanSearch}%`,
      `library.ilike.%${cleanSearch}%`,
      `license.ilike.%${cleanSearch}%`,
    ];
    const tagCandidate = rawSearch.toLowerCase();
    if (/^[a-z0-9._:-]{1,48}$/.test(tagCandidate)) {
      orClauses.push(`tags.cs.{${tagCandidate}}`);
    }
    try {
      const { data: matchedOwners } = await client
        .from('profiles')
        .select('id')
        .or(`username.ilike.%${cleanSearch}%,full_name.ilike.%${cleanSearch}%`)
        .limit(20);
      const matchedOwnerIds = (matchedOwners || [])
        .map((p) => p.id)
        .filter((id) => UUID_REGEX.test(id));
      if (matchedOwnerIds.length > 0) {
        orClauses.push(`owner_id.in.(${matchedOwnerIds.join(',')})`);
      }
    } catch {
      // Fallback to direct repository column matching if profile lookup fails
    }
    query = query.or(orClauses.join(','));
  }

  const sortMode = params.sortBy || 'trending';
  if (sortMode === 'downloads') {
    query = query
      .order('downloads_count', { ascending: false })
      .order('likes_count', { ascending: false })
      .order('updated_at', { ascending: false });
  } else if (sortMode === 'recent') {
    query = query.order('updated_at', { ascending: false });
  } else {
    query = query
      .order('likes_count', { ascending: false })
      .order('downloads_count', { ascending: false })
      .order('updated_at', { ascending: false });
  }

  const { data: repos, count, error } = await query.range(safeOffset, safeOffset + safeLimit - 1);
  if (error) {
    throw new Error(error.message || 'Unable to load public repositories.');
  }

  const visibleRows = (repos || []).filter((repo) => {
    if (safeViewerId && repo.owner_id === safeViewerId) {
      return true;
    }
    if (repo.visibility !== 'public') return false;
    if ((repo as RepositoryRow & { is_hidden?: boolean | null }).is_hidden === true) return false;
    return true;
  });

  const ownerIds = Array.from(new Set(visibleRows.map((r) => r.owner_id).filter(Boolean)));
  const ownerMap = new Map<string, RepositoryOwnerSummary>();

  if (ownerIds.length > 0) {
    const { data: owners, error: ownersErr } = await client
      .from('profiles')
      .select('id, username, full_name, avatar_url, is_verified')
      .in('id', ownerIds);

    if (ownersErr) {
      throw new Error(ownersErr.message || 'Unable to load repository owners.');
    }

    for (const owner of owners || []) {
      ownerMap.set(owner.id, owner);
    }
  }

  const items: PublicRepositoryItem[] = visibleRows.map((repo) => ({
    repository: repo,
    owner: ownerMap.get(repo.owner_id) ?? null,
  }));

  const rawRowCount = (repos || []).length;
  const totalCount =
    visibleRows.length === rawRowCount && typeof count === 'number'
      ? count
      : safeOffset + items.length;
  return {
    items,
    totalCount,
    hasMore: safeOffset + rawRowCount < totalCount && visibleRows.length > 0,
  };
}

export async function updateRepository(
  repositoryId: string,
  updates: UpdateRepositoryInput,
  clientOverride?: SupabaseClient<Database>
): Promise<RepositoryRow> {
  const client = await resolveClientAsync(clientOverride);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');
  const userId = await requireAuthenticatedUserId(client);

  const safePatch: Database['public']['Tables']['repositories']['Update'] = {};

  if (updates.name !== undefined) {
    safePatch.name = validateRepositoryName(updates.name);
  }
  if (updates.slug !== undefined) {
    safePatch.slug = normalizeRepositorySlug(updates.slug);
  }
  if (updates.visibility !== undefined) {
    safePatch.visibility = validateRepositoryVisibility(updates.visibility);
  }
  if (updates.description !== undefined) {
    safePatch.description = updates.description ? updates.description.trim() || null : null;
  }
  if (updates.task !== undefined) {
    safePatch.task = updates.task ? updates.task.trim() || null : null;
  }
  if (updates.library !== undefined) {
    safePatch.library = updates.library ? updates.library.trim() || null : null;
  }
  if (updates.sdk !== undefined) {
    safePatch.sdk = updates.sdk ? updates.sdk.trim() || null : null;
  }
  if (updates.tags !== undefined) {
    safePatch.tags = sanitizeRepositoryTags(updates.tags);
  }
  if (updates.license !== undefined) {
    safePatch.license = updates.license ? updates.license.trim() || null : null;
  }
  if (updates.defaultBranch !== undefined) {
    safePatch.default_branch = validateDefaultBranch(updates.defaultBranch);
  }

  if (Object.keys(safePatch).length === 0) {
    throw new Error('No repository fields provided to update.');
  }

  const { data, error } = await client
    .from('repositories')
    .update(safePatch)
    .eq('id', repoId)
    .eq('owner_id', userId)
    .select('*')
    .maybeSingle();

  if (error) {
    if (error.code === '23505') {
      throw new Error('A repository with this slug and type already exists on your account.');
    }
    throw new Error(error.message || 'Unable to update repository.');
  }

  if (!data) {
    throw new Error('Repository not found or you do not have permission to modify it.');
  }

  return data;
}

export async function deleteRepository(
  repositoryId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<DeleteRepositoryResult> {
  const client = await resolveClientAsync(clientOverride);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');
  const userId = await requireAuthenticatedUserId(client);

  const { data: repo, error: fetchErr } = await client
    .from('repositories')
    .select('id, owner_id')
    .eq('id', repoId)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(fetchErr.message || 'Unable to verify repository ownership.');
  }
  if (!repo || repo.owner_id !== userId) {
    throw new Error('Repository not found or you do not have permission to delete it.');
  }

  return executeSafeRepositoryDeletion({
    ownerId: userId,
    repositoryId: repoId,
    listDbStoragePaths: async () => {
      const { data: fileRows, error: filesErr } = await client
        .from('repository_files')
        .select('storage_path')
        .eq('repository_id', repoId);
      if (filesErr) {
        throw new Error(`Failed to enumerate repository file records: ${filesErr.message}`);
      }
      return (fileRows || []).map((r) => r.storage_path).filter(Boolean);
    },
    listBucketStoragePaths: async () => listRepoBucketObjectsRecursive(client, userId, repoId),
    removeStoragePaths: async (paths) => {
      const r2Paths = paths.filter((p) => isR2StoragePath(p));
      const sbPaths = paths.filter((p) => !isR2StoragePath(p));
      if (r2Paths.length > 0) {
        const r2Adapter = new CloudflareR2RepoStorageAdapter(client, 0);
        const { error: r2Err } = await r2Adapter.removeObjects(r2Paths);
        if (r2Err) return { error: r2Err };
      }
      if (sbPaths.length > 0) {
        const storageAdapter = new SupabaseRepoStorageAdapter(client);
        const { error: removeErr } = await storageAdapter.removeObjects(sbPaths);
        if (removeErr) return { error: removeErr };
      }
      return { error: null };
    },
    deleteRepositoryRow: async () => {
      const { data: deletedRow, error: delErr } = await client
        .from('repositories')
        .delete()
        .eq('id', repoId)
        .eq('owner_id', userId)
        .select('id')
        .maybeSingle();
      return {
        deletedId: deletedRow?.id ?? null,
        error: delErr ? { message: delErr.message } : null,
      };
    },
  });
}

export async function getRepositoryVersions(
  repositoryId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<RepositoryVersionRow[]> {
  const client = await resolveClientAsync(clientOverride);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');

  const { data, error } = await client
    .from('repository_versions')
    .select('*')
    .eq('repository_id', repoId)
    .order('is_latest', { ascending: false })
    .order('created_at', { ascending: false });

  if (error) throw new Error(error.message);
  return data || [];
}

export async function getLatestRepositoryVersion(
  repositoryId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<RepositoryVersionRow | null> {
  const client = await resolveClientAsync(clientOverride);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');

  const { data, error } = await client
    .from('repository_versions')
    .select('*')
    .eq('repository_id', repoId)
    .eq('is_latest', true)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return data ?? null;
}

export async function switchRepositoryVersion(
  repositoryId: string,
  versionId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<RepositoryVersionRow> {
  const client = await resolveClientAsync(clientOverride);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');
  const verId = assertValidUuid(versionId, 'versionId');
  await requireAuthenticatedUserId(client);

  const { data, error } = await client.rpc('switch_repository_latest_version', {
    p_repository_id: repoId,
    p_version_id: verId,
  });

  if (error) {
    if (error.code === '42501') {
      throw new Error('Repository not found or you do not have permission to switch versions.');
    }
    if (error.code === 'P0002') {
      throw new Error('Target version does not belong to this repository.');
    }
    throw new Error(error.message || 'Unable to switch repository latest version.');
  }

  if (!data) {
    throw new Error('Unable to switch repository latest version.');
  }

  return data;
}

export async function getRepositoryFiles(
  repositoryId: string,
  versionId?: string | null,
  clientOverride?: SupabaseClient<Database>
): Promise<RepositoryFileRow[]> {
  const client = await resolveClientAsync(clientOverride);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');

  let targetVersionId: string | null = null;
  if (typeof versionId === 'string' && versionId.trim()) {
    targetVersionId = assertValidUuid(versionId, 'versionId');
  } else if (versionId === undefined) {
    const latest = await getLatestRepositoryVersion(repoId, client);
    targetVersionId = latest?.id ?? null;
  }

  let query = client.from('repository_files').select('*').eq('repository_id', repoId);
  if (targetVersionId) {
    query = query.eq('version_id', targetVersionId);
  }

  const { data, error } = await query.order('file_path', { ascending: true });
  if (error) throw new Error(error.message);
  return data || [];
}

export interface UploadRepositoryFileInput {
  repositoryId: string;
  versionId: string;
  file: Blob;
  fileName: string;
  relativePath?: string;
  destinationFolder?: string;
  mimeType?: string | null;
}

export interface RepositoryFileDownloadResult {
  signedUrl: string;
  fileName: string;
  filePath: string;
  sizeBytes: number;
  expiresInSeconds: number;
}

export interface SafeFileUploadAdapter {
  ownerId: string;
  repositoryId: string;
  versionId: string;
  filePath: string;
  sizeBytes: number;
  maxSizeBytes?: number;
  storagePathPrefix?: string;
  checkExistingFileRecord: () => Promise<boolean>;
  uploadStorageObject: (storagePath: string) => Promise<{ error: { message: string } | null }>;
  upsertFileRecord: (storagePath: string) => Promise<{
    data: RepositoryFileRow | null;
    error: { message: string } | null;
  }>;
  removeStorageObject: (storagePath: string) => Promise<{ error: { message: string } | null }>;
}

export function assertSafeRelativePathInput(rawPath: string, label = 'File path'): string {
  if (typeof rawPath !== 'string') {
    throw new Error(`${label} must be a string.`);
  }
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new Error(`${label} cannot be empty.`);
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error(`${label} cannot be an absolute path.`);
  }
  if (trimmed.includes('\\')) {
    throw new Error(`${label} cannot contain backslash characters.`);
  }
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (!seg) {
      throw new Error(`${label} cannot contain empty path segments.`);
    }
    if (seg === '.' || seg === '..') {
      throw new Error(`${label} cannot contain directory traversal segments (.. or .).`);
    }
    if (/[\u0000-\u001f\u007f]/.test(seg)) {
      throw new Error(`${label} contains invalid control characters.`);
    }
  }
  return sanitizeRepoRelativeFilePath(segments.join('/'));
}

export function normalizeRepoDestinationFolder(rawFolder?: string | null): string {
  if (!rawFolder || !rawFolder.trim()) return '';
  const trimmed = rawFolder.trim();
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error('Destination folder cannot be an absolute path.');
  }
  const withoutTrailing = trimmed.replace(/\/+$/, '');
  if (!withoutTrailing) {
    throw new Error('Destination folder cannot be an absolute path.');
  }
  return assertSafeRelativePathInput(withoutTrailing, 'Destination folder');
}

export function composeRepoTargetFilePath(params: {
  destinationFolder?: string | null;
  relativePath?: string | null;
  fileName: string;
}): string {
  const cleanRel = assertSafeRelativePathInput(
    params.relativePath?.trim() ? params.relativePath : params.fileName,
    'File path'
  );
  const cleanDest = normalizeRepoDestinationFolder(params.destinationFolder);
  const combined = cleanDest ? `${cleanDest}/${cleanRel}` : cleanRel;
  return assertSafeRelativePathInput(combined, 'Target repository path');
}

async function computeBlobSha256Hex(blob: Blob): Promise<string | null> {
  try {
    if (typeof globalThis.crypto?.subtle?.digest !== 'function') return null;
    const buffer = await blob.arrayBuffer();
    const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
}

export async function executeSafeFileUpload(
  adapter: SafeFileUploadAdapter
): Promise<RepositoryFileRow> {
  if (adapter.storagePathPrefix === R2_STORAGE_PATH_PREFIX) {
    if (!Number.isFinite(adapter.sizeBytes) || adapter.sizeBytes < 0) {
      throw new Error('File size must be a non-negative number of bytes.');
    }
    if (
      typeof adapter.maxSizeBytes === 'number' &&
      adapter.sizeBytes > adapter.maxSizeBytes
    ) {
      const maxGiB = (adapter.maxSizeBytes / (1024 * 1024 * 1024)).toFixed(2);
      throw new Error(`File exceeds maximum external R2 object size (${maxGiB} GiB).`);
    }
  } else {
    const maxBytes = resolveRepoFileSizeLimitBytes(adapter.maxSizeBytes);
    assertValidRepoFileSize(adapter.sizeBytes, maxBytes);
  }

  const cleanFilePath = assertSafeRelativePathInput(adapter.filePath, 'File path');
  const rawStoragePath = buildRepoStorageObjectPath({
    ownerId: adapter.ownerId,
    repositoryId: adapter.repositoryId,
    versionId: adapter.versionId,
    filePath: cleanFilePath,
  });
  const storagePath =
    adapter.storagePathPrefix === R2_STORAGE_PATH_PREFIX
      ? `${R2_STORAGE_PATH_PREFIX}${rawStoragePath}`
      : rawStoragePath;

  if (!isOwnedRepoStoragePath(storagePath, adapter.ownerId, adapter.repositoryId)) {
    throw new Error('Storage path escapes repository ownership boundary.');
  }

  const existedBefore = await adapter.checkExistingFileRecord();

  const { error: uploadErr } = await adapter.uploadStorageObject(storagePath);
  if (uploadErr) {
    throw new Error(`Storage upload failed: ${uploadErr.message}`);
  }

  const { data: savedRow, error: dbErr } = await adapter.upsertFileRecord(storagePath);
  if (dbErr || !savedRow) {
    if (!existedBefore) {
      await adapter.removeStorageObject(storagePath).catch(() => {});
    }
    throw new Error(
      `Failed to save repository file metadata: ${dbErr?.message || 'Unknown error'}`
    );
  }

  return savedRow;
}

export async function uploadRepositoryFile(
  input: UploadRepositoryFileInput,
  clientOverride?: SupabaseClient<Database>
): Promise<RepositoryFileRow> {
  const client = await resolveClientAsync(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const repoId = assertValidUuid(input.repositoryId, 'repositoryId');
  const verId = assertValidUuid(input.versionId, 'versionId');

  const caps = await fetchStorageCapabilities();
  const useR2 =
    caps.activeProvider === 'cloudflare-r2' &&
    caps.externalStorageConfigured &&
    input.file.size > resolveRepoFileSizeLimitBytes();

  const storageAdapter = useR2
    ? new CloudflareR2RepoStorageAdapter(client, caps.maxFileSizeBytes)
    : new SupabaseRepoStorageAdapter(client);
  const maxBytes = useR2
    ? caps.maxFileSizeBytes
    : resolveRepoFileSizeLimitBytes(storageAdapter.maxFileSizeBytes);
  const sizeBytes = input.file.size;

  if (useR2) {
    if (sizeBytes > maxBytes) {
      throw new Error('File exceeds configured R2 storage size limit.');
    }
  } else {
    assertValidRepoFileSize(sizeBytes, maxBytes);
  }

  const cleanFilePath = composeRepoTargetFilePath({
    destinationFolder: input.destinationFolder,
    relativePath: input.relativePath,
    fileName: input.fileName,
  });

  // Security validation: verify file extension & magic bytes / structure before touching Storage
  const baseName = cleanFilePath.split('/').pop() || input.fileName;
  const headerValidation = await validateRepoUploadBlob(baseName, input.file, maxBytes);
  if (!headerValidation.valid) {
    throw new Error(headerValidation.error || `File "${baseName}" failed security validation.`);
  }

  // Verify ownership & that target version belongs to this repository
  const [{ data: repo, error: repoErr }, { data: ver, error: verErr }] = await Promise.all([
    client.from('repositories').select('id, owner_id').eq('id', repoId).maybeSingle(),
    client
      .from('repository_versions')
      .select('id, repository_id, is_latest')
      .eq('id', verId)
      .eq('repository_id', repoId)
      .maybeSingle(),
  ]);

  if (repoErr) {
    throw new Error(repoErr.message || 'Unable to verify repository ownership.');
  }
  if (!repo || repo.owner_id !== userId) {
    throw new Error('Repository not found or you do not have permission to upload files.');
  }
  if (verErr) {
    throw new Error(verErr.message || 'Unable to verify target repository version.');
  }
  if (!ver) {
    throw new Error('Target version does not belong to this repository.');
  }

  // Never trust browser-supplied executable/HTML MIME types over validated normalized MIME type
  const resolvedMimeType = headerValidation.normalizedMimeType || 'application/octet-stream';
  const sha256 = await computeBlobSha256Hex(input.file);

  return executeSafeFileUpload({
    ownerId: userId,
    repositoryId: repoId,
    versionId: verId,
    filePath: cleanFilePath,
    sizeBytes,
    maxSizeBytes: maxBytes,
    ...(useR2 ? { storagePathPrefix: R2_STORAGE_PATH_PREFIX } : {}),
    checkExistingFileRecord: async () => {
      const { data: existing } = await client
        .from('repository_files')
        .select('id')
        .eq('repository_id', repoId)
        .eq('version_id', verId)
        .eq('file_path', cleanFilePath)
        .maybeSingle();
      return Boolean(existing?.id);
    },
    uploadStorageObject: async (storagePath) =>
      storageAdapter.uploadObject({
        storagePath,
        file: input.file,
        mimeType: resolvedMimeType,
      }),
    upsertFileRecord: async (storagePath) => {
      const { data, error } = await client
        .from('repository_files')
        .upsert(
          {
            repository_id: repoId,
            version_id: verId,
            uploaded_by: userId,
            file_path: cleanFilePath,
            storage_path: storagePath,
            size_bytes: sizeBytes,
            mime_type: resolvedMimeType,
            sha256,
          },
          { onConflict: 'repository_id,version_id,file_path' }
        )
        .select('*')
        .single();
      return {
        data: data ?? null,
        error: error ? { message: error.message } : null,
      };
    },
    removeStorageObject: async (storagePath) => {
      const { error } = await storageAdapter.removeObjects([storagePath]);
      return { error };
    },
  });
}

export async function uploadRepositoryTextFile(
  params: {
    repositoryId: string;
    versionId: string;
    filePath: string;
    content: string;
    mimeType?: string;
  },
  clientOverride?: SupabaseClient<Database>
): Promise<RepositoryFileRow> {
  const cleanPath = assertSafeRelativePathInput(params.filePath, 'File path');
  const fileName = cleanPath.split('/').pop() || cleanPath;
  const blob = new Blob([params.content], {
    type: params.mimeType || 'text/plain; charset=utf-8',
  });
  return uploadRepositoryFile(
    {
      repositoryId: params.repositoryId,
      versionId: params.versionId,
      file: blob,
      fileName,
      relativePath: cleanPath,
      mimeType: params.mimeType,
    },
    clientOverride
  );
}

export async function createRepositoryFileDownloadUrl(
  params: {
    repositoryId: string;
    fileId: string;
    expiresInSeconds?: number;
  },
  clientOverride?: SupabaseClient<Database>
): Promise<RepositoryFileDownloadResult> {
  const client = await resolveClientAsync(clientOverride);
  const repoId = assertValidUuid(params.repositoryId, 'repositoryId');
  const fileId = assertValidUuid(params.fileId, 'fileId');

  const { data: fileRow, error: fileErr } = await client
    .from('repository_files')
    .select('*')
    .eq('id', fileId)
    .eq('repository_id', repoId)
    .maybeSingle();

  if (fileErr) {
    throw new Error(fileErr.message || 'Unable to inspect repository file.');
  }
  if (!fileRow) {
    throw new Error('File not found or you do not have permission to download it.');
  }

  const rawExpires =
    typeof params.expiresInSeconds === 'number' && Number.isFinite(params.expiresInSeconds)
      ? Math.floor(params.expiresInSeconds)
      : 120;
  const ttl = Math.max(30, Math.min(3600, rawExpires));

  const segments = fileRow.file_path.split('/');
  const downloadName = segments[segments.length - 1] || 'download';

  const storageAdapter = isR2StoragePath(fileRow.storage_path)
    ? new CloudflareR2RepoStorageAdapter(client, 0)
    : new SupabaseRepoStorageAdapter(client);

  const { signedUrl, error: signedErr } = await storageAdapter.createSignedDownloadUrl({
    storagePath: fileRow.storage_path,
    fileName: downloadName,
    expiresInSeconds: ttl,
  });

  if (signedErr || !signedUrl) {
    throw new Error(
      signedErr?.message || 'Unable to create signed download URL for this repository file.'
    );
  }

  return {
    signedUrl,
    fileName: downloadName,
    filePath: fileRow.file_path,
    sizeBytes: fileRow.size_bytes,
    expiresInSeconds: ttl,
  };
}

export async function fetchRepositoryFileBytes(
  params: {
    repositoryId: string;
    fileId: string;
    maxBytes?: number;
  },
  clientOverride?: SupabaseClient<Database>
): Promise<{
  bytes: Uint8Array;
  fileName: string;
  filePath: string;
  totalSizeBytes: number;
  truncated: boolean;
}> {
  const maxBytes =
    typeof params.maxBytes === 'number' && Number.isFinite(params.maxBytes) && params.maxBytes > 0
      ? Math.floor(params.maxBytes)
      : 4 * 1024 * 1024;

  const downloadInfo = await createRepositoryFileDownloadUrl(
    {
      repositoryId: params.repositoryId,
      fileId: params.fileId,
      expiresInSeconds: 120,
    },
    clientOverride
  );

  const response = await fetch(downloadInfo.signedUrl);
  if (!response.ok) {
    throw new Error(`Failed to fetch repository file preview (HTTP ${response.status}).`);
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    const buffer = await response.arrayBuffer();
    const view = new Uint8Array(buffer);
    const truncated = view.byteLength > maxBytes || downloadInfo.sizeBytes > maxBytes;
    return {
      bytes: truncated ? view.slice(0, maxBytes) : view,
      fileName: downloadInfo.fileName,
      filePath: downloadInfo.filePath,
      totalSizeBytes: downloadInfo.sizeBytes,
      truncated,
    };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalRead = 0;
  let truncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const remaining = maxBytes - totalRead;
      if (value.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(value.slice(0, remaining));
          totalRead += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }

      chunks.push(value);
      totalRead += value.byteLength;
      if (totalRead >= maxBytes) {
        truncated = downloadInfo.sizeBytes > maxBytes;
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalRead);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return {
    bytes: merged,
    fileName: downloadInfo.fileName,
    filePath: downloadInfo.filePath,
    totalSizeBytes: downloadInfo.sizeBytes,
    truncated,
  };
}

export async function fetchRepositoryFileText(
  params: {
    repositoryId: string;
    fileId: string;
    maxBytes?: number;
  },
  clientOverride?: SupabaseClient<Database>
): Promise<{
  text: string;
  fileName: string;
  filePath: string;
  totalSizeBytes: number;
  truncated: boolean;
}> {
  const result = await fetchRepositoryFileBytes(params, clientOverride);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  return {
    text: decoder.decode(result.bytes),
    fileName: result.fileName,
    filePath: result.filePath,
    totalSizeBytes: result.totalSizeBytes,
    truncated: result.truncated,
  };
}

export interface CreateRepositoryVersionInput {
  repositoryId: string;
  versionTag: string;
  commitMessage?: string | null;
}

export function normalizeRepositoryVersionTag(rawTag: string): string {
  const trimmed = (rawTag || '').trim();
  const normalized = /^V\d/.test(trimmed) ? `v${trimmed.slice(1)}` : trimmed;
  if (!normalized || normalized.length > 64 || !REPO_VERSION_TAG_REGEX.test(normalized)) {
    throw new Error(
      'Version tag must use semantic format such as v1.1.0, v2.0.0, or v1.2.0-beta.1.'
    );
  }
  return normalized;
}

/**
 * Creates a new version tag on an owned repository with is_latest = false.
 * Never flips is_latest automatically; latest promotion must use switchRepositoryVersion().
 */
export async function createRepositoryVersion(
  input: CreateRepositoryVersionInput,
  clientOverride?: SupabaseClient<Database>
): Promise<RepositoryVersionRow> {
  const client = await resolveClientAsync(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const repoId = assertValidUuid(input.repositoryId, 'repositoryId');
  const versionTag = normalizeRepositoryVersionTag(input.versionTag);
  const commitMessage = input.commitMessage
    ? input.commitMessage.trim().slice(0, 500) || null
    : null;

  const { data: repo, error: repoErr } = await client
    .from('repositories')
    .select('id, owner_id')
    .eq('id', repoId)
    .maybeSingle();

  if (repoErr) {
    throw new Error(repoErr.message || 'Unable to verify repository ownership.');
  }
  if (!repo || repo.owner_id !== userId) {
    throw new Error('Repository not found or you do not have permission to create versions.');
  }

  const { data: existingVersions, error: listErr } = await client
    .from('repository_versions')
    .select('id, version_tag')
    .eq('repository_id', repoId);

  if (listErr) {
    throw new Error(listErr.message || 'Unable to check existing repository versions.');
  }

  const duplicate = (existingVersions || []).some(
    (v) => v.version_tag.trim().toLowerCase() === versionTag.toLowerCase()
  );
  if (duplicate) {
    throw new Error(`Version "${versionTag}" already exists in this repository.`);
  }

  const { data, error } = await client
    .from('repository_versions')
    .insert({
      repository_id: repoId,
      created_by: userId,
      version_tag: versionTag,
      commit_message: commitMessage || `Release ${versionTag}`,
      is_latest: false,
    })
    .select('*')
    .single();

  if (error) {
    if (error.code === '23505') {
      throw new Error(`Version "${versionTag}" already exists in this repository.`);
    }
    if (error.code === '42501') {
      throw new Error('Repository not found or you do not have permission to create versions.');
    }
    throw new Error(error.message || 'Unable to create repository version.');
  }

  return data;
}

export interface DeleteRepositoryFileInput {
  repositoryId: string;
  fileId: string;
  expectedVersionId?: string | null;
}

export interface DeleteRepositoryFileResult {
  deleted: true;
  fileId: string;
  repositoryId: string;
  versionId: string;
  filePath: string;
  storagePath: string;
}

export interface SafeFileDeletionAdapter {
  ownerId: string;
  repositoryId: string;
  versionId: string;
  fileId: string;
  filePath: string;
  storagePath: string;
  removeStorageObject: (storagePath: string) => Promise<{
    removedCount: number;
    error: { message: string } | null;
  }>;
  checkStorageObjectExists: (storagePath: string) => Promise<boolean>;
  deleteFileRecord: () => Promise<{
    deletedId: string | null;
    error: { message: string } | null;
  }>;
}

export async function executeSafeFileDeletion(
  adapter: SafeFileDeletionAdapter
): Promise<DeleteRepositoryFileResult> {
  const ownerId = assertValidUuid(adapter.ownerId, 'ownerId');
  const repositoryId = assertValidUuid(adapter.repositoryId, 'repositoryId');
  const versionId = assertValidUuid(adapter.versionId, 'versionId');
  const fileId = assertValidUuid(adapter.fileId, 'fileId');

  const cleanFilePath = assertSafeRelativePathInput(adapter.filePath, 'File path');
  const rawExpectedPath = buildRepoStorageObjectPath({
    ownerId,
    repositoryId,
    versionId,
    filePath: cleanFilePath,
  });
  const normalizedStoragePath = (adapter.storagePath || '').replace(/\\/g, '/').trim();
  const isR2 = isR2StoragePath(normalizedStoragePath);
  const expectedStoragePath = isR2 ? `${R2_STORAGE_PATH_PREFIX}${rawExpectedPath}` : rawExpectedPath;

  if (
    !isOwnedRepoStoragePath(normalizedStoragePath, ownerId, repositoryId) ||
    normalizedStoragePath !== expectedStoragePath
  ) {
    throw new Error(
      'Aborted file deletion: storage path does not match the repository, owner, and version boundary.'
    );
  }

  const { removedCount, error: removeErr } = await adapter.removeStorageObject(normalizedStoragePath);
  if (removeErr) {
    throw new Error(`Storage deletion failed: ${removeErr.message}`);
  }

  if (removedCount === 0) {
    const stillExists = await adapter.checkStorageObjectExists(normalizedStoragePath);
    if (stillExists) {
      throw new Error(
        'File could not be removed from Storage (object still exists or permission was denied).'
      );
    }
  }

  const { deletedId, error: dbErr } = await adapter.deleteFileRecord();
  if (dbErr || !deletedId) {
    throw new Error(
      `Storage file "${cleanFilePath}" was removed from "${REPO_FILES_BUCKET}", but deleting its database record failed: ${
        dbErr?.message || 'record not found or permission denied'
      }. Please refresh to inspect remaining metadata.`
    );
  }

  return {
    deleted: true,
    fileId: deletedId,
    repositoryId,
    versionId,
    filePath: cleanFilePath,
    storagePath: normalizedStoragePath,
  };
}

export async function deleteRepositoryFile(
  input: DeleteRepositoryFileInput,
  clientOverride?: SupabaseClient<Database>
): Promise<DeleteRepositoryFileResult> {
  const client = await resolveClientAsync(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const repoId = assertValidUuid(input.repositoryId, 'repositoryId');
  const fileId = assertValidUuid(input.fileId, 'fileId');
  const expectedVersionId =
    input.expectedVersionId !== undefined && input.expectedVersionId !== null
      ? assertValidUuid(input.expectedVersionId, 'expectedVersionId')
      : null;

  const [{ data: repo, error: repoErr }, { data: fileRow, error: fileErr }] = await Promise.all([
    client.from('repositories').select('id, owner_id').eq('id', repoId).maybeSingle(),
    client
      .from('repository_files')
      .select('*')
      .eq('id', fileId)
      .eq('repository_id', repoId)
      .maybeSingle(),
  ]);

  if (repoErr) {
    throw new Error(repoErr.message || 'Unable to verify repository ownership.');
  }
  if (!repo || repo.owner_id !== userId) {
    throw new Error('Repository not found or you do not have permission to delete files.');
  }
  if (fileErr) {
    throw new Error(fileErr.message || 'Unable to inspect repository file record.');
  }
  if (!fileRow) {
    throw new Error('Repository file not found.');
  }
  if (!fileRow.version_id) {
    throw new Error('Repository file is missing an associated version_id.');
  }
  if (expectedVersionId && fileRow.version_id !== expectedVersionId) {
    throw new Error('File does not belong to the selected repository version.');
  }

  const { data: versionRow, error: verErr } = await client
    .from('repository_versions')
    .select('id, repository_id')
    .eq('id', fileRow.version_id)
    .eq('repository_id', repoId)
    .maybeSingle();

  if (verErr) {
    throw new Error(verErr.message || 'Unable to verify file version ownership.');
  }
  if (!versionRow) {
    throw new Error('File version does not belong to this repository.');
  }

  const isR2 = isR2StoragePath(fileRow.storage_path);
  const storageAdapter = isR2
    ? new CloudflareR2RepoStorageAdapter(client, 0)
    : new SupabaseRepoStorageAdapter(client);
  return executeSafeFileDeletion({
    ownerId: userId,
    repositoryId: repoId,
    versionId: versionRow.id,
    fileId: fileRow.id,
    filePath: fileRow.file_path,
    storagePath: fileRow.storage_path,
    removeStorageObject: async (storagePath) => storageAdapter.removeObjects([storagePath]),
    checkStorageObjectExists: async (storagePath) => {
      if (isR2) return false;
      const lastSlash = storagePath.lastIndexOf('/');
      const folder = lastSlash === -1 ? '' : storagePath.slice(0, lastSlash);
      const fileName = lastSlash === -1 ? storagePath : storagePath.slice(lastSlash + 1);
      const { entries, error } = await storageAdapter.listObjects(folder, {
        limit: 25,
        search: fileName,
      });
      if (error) return true;
      return entries.some((entry) => entry.name === fileName && entry.id !== null);
    },
    deleteFileRecord: async () => {
      const { data, error } = await client
        .from('repository_files')
        .delete()
        .eq('id', fileRow.id)
        .eq('repository_id', repoId)
        .select('id')
        .maybeSingle();
      return {
        deletedId: data?.id ?? null,
        error: error ? { message: error.message } : null,
      };
    },
  });
}
