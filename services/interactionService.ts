import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../lib/supabase';
import type {
  BookmarkRow,
  CommentRow,
  Database,
  ProfileRow,
  RepositoryRow,
  RepositoryType,
} from '../types/database';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_REPO_TYPES: ReadonlySet<RepositoryType> = new Set(['model', 'dataset', 'space']);

export const MAX_COMMENT_LENGTH = 4000;
export const MAX_COMMENT_REPLY_DEPTH = 3;
export const MAX_BOOKMARK_NOTES_LENGTH = 1000;

export type InteractionProfileSummary = Pick<
  ProfileRow,
  'id' | 'username' | 'full_name' | 'avatar_url' | 'is_verified'
>;

export type InteractionRepoSummary = Pick<
  RepositoryRow,
  'id' | 'owner_id' | 'name' | 'slug' | 'repo_type' | 'visibility'
>;

export interface RepositoryLikeStatus {
  repositoryId: string;
  liked: boolean;
  likesCount: number;
}

export interface LikeActionResult {
  liked: boolean;
  alreadyLiked?: boolean;
  removed?: boolean;
  likesCount: number;
}

export interface LikedRepositoryItem {
  likeId: string;
  likedAt: string;
  repository: RepositoryRow;
  owner: InteractionProfileSummary | null;
}

export interface CommentPaginationOptions {
  limit?: number;
  offset?: number;
  sortOrder?: 'asc' | 'desc';
  includeReplies?: boolean;
  repliesLimit?: number;
}

export interface CommentWithAuthor extends CommentRow {
  author: InteractionProfileSummary | null;
  replyCount: number;
  replies?: CommentWithAuthor[];
}

export interface PaginatedCommentsResult {
  comments: CommentWithAuthor[];
  totalCount: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface UserCommentItem extends CommentRow {
  author: InteractionProfileSummary | null;
  repository: InteractionRepoSummary | null;
}

export interface CreateCommentOptions {
  parentId?: string | null;
}

export interface BookmarkActionResult {
  bookmarked: boolean;
  alreadyBookmarked?: boolean;
  removed?: boolean;
  bookmark?: BookmarkRow | null;
}

export interface HydratedBookmarkItem extends BookmarkRow {
  repository: RepositoryRow | null;
  owner: InteractionProfileSummary | null;
}

export interface BookmarksQueryOptions {
  resourceType?: RepositoryType;
  targetKind?: 'all' | 'repository' | 'hub';
  limit?: number;
  offset?: number;
}

export interface PaginatedBookmarksResult {
  bookmarks: HydratedBookmarkItem[];
  totalCount: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

function resolveClient(clientOverride?: SupabaseClient<Database>): SupabaseClient<Database> {
  return clientOverride ?? getSupabaseClient();
}

function assertValidUuid(value: string, label: string): string {
  const trimmed = (value || '').trim();
  if (!UUID_REGEX.test(trimmed)) {
    throw new Error(`Invalid ${label}.`);
  }
  return trimmed;
}

function validateRepoType(rawType: string): RepositoryType {
  if (!VALID_REPO_TYPES.has(rawType as RepositoryType)) {
    throw new Error('Resource type must be one of: model, dataset, or space.');
  }
  return rawType as RepositoryType;
}

export function validateCommentBody(rawContent: string): string {
  if (typeof rawContent !== 'string') {
    throw new Error('Comment content must be text.');
  }
  const trimmed = rawContent.trim();
  if (!trimmed) {
    throw new Error('Comment content cannot be empty.');
  }
  if (trimmed.length > MAX_COMMENT_LENGTH) {
    throw new Error(`Comment content cannot exceed ${MAX_COMMENT_LENGTH} characters.`);
  }
  return trimmed;
}

export function validateHubResourceId(rawId: string): string {
  if (typeof rawId !== 'string') {
    throw new Error('Hub resource ID must be a string.');
  }
  const trimmed = rawId.trim();
  if (!trimmed || trimmed.length > 200) {
    throw new Error('Hub resource ID must be between 1 and 200 characters.');
  }
  return trimmed;
}

export function validateBookmarkNotes(rawNotes?: string | null): string | null {
  if (rawNotes === undefined || rawNotes === null) return null;
  if (typeof rawNotes !== 'string') {
    throw new Error('Bookmark notes must be text.');
  }
  const trimmed = rawNotes.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_BOOKMARK_NOTES_LENGTH) {
    throw new Error(`Bookmark notes cannot exceed ${MAX_BOOKMARK_NOTES_LENGTH} characters.`);
  }
  return trimmed;
}

export function normalizePagination(
  options?: { limit?: number; offset?: number },
  defaultLimit = 20,
  maxLimit = 100
): { limit: number; offset: number } {
  const rawLimit = options?.limit;
  const rawOffset = options?.offset;
  const limit =
    typeof rawLimit === 'number' && Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(maxLimit, Math.floor(rawLimit)))
      : defaultLimit;
  const offset =
    typeof rawOffset === 'number' && Number.isFinite(rawOffset)
      ? Math.max(0, Math.floor(rawOffset))
      : 0;
  return { limit, offset };
}

async function requireAuthenticatedUserId(client: SupabaseClient<Database>): Promise<string> {
  const { data, error } = await client.auth.getUser();
  if (error || !data.user?.id) {
    throw new Error('Authentication required.');
  }
  return data.user.id;
}

async function getOptionalAuthenticatedUserId(
  client: SupabaseClient<Database>
): Promise<string | null> {
  const { data, error } = await client.auth.getUser();
  if (error || !data.user?.id) return null;
  return data.user.id;
}

async function fetchProfileSummariesMap(
  client: SupabaseClient<Database>,
  userIds: string[]
): Promise<Map<string, InteractionProfileSummary>> {
  const uniqueIds = Array.from(new Set(userIds.filter((id) => UUID_REGEX.test(id))));
  const map = new Map<string, InteractionProfileSummary>();
  if (uniqueIds.length === 0) return map;

  const { data, error } = await client
    .from('profiles')
    .select('id, username, full_name, avatar_url, is_verified')
    .in('id', uniqueIds);

  if (error) {
    throw new Error(error.message || 'Unable to load user profiles.');
  }

  for (const row of data || []) {
    map.set(row.id, row);
  }
  return map;
}

// ============================================================================
// 1. LIKES SERVICE
// ============================================================================

export async function likeRepository(
  repositoryId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<LikeActionResult> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');

  // Verify repository exists and is visible to the authenticated user
  const { data: repo, error: repoErr } = await client
    .from('repositories')
    .select('id, likes_count')
    .eq('id', repoId)
    .maybeSingle();

  if (repoErr) {
    throw new Error(repoErr.message || 'Unable to verify target repository.');
  }
  if (!repo) {
    throw new Error('Repository not found or you do not have permission to access it.');
  }

  const { error: insertErr } = await client.from('likes').insert({
    user_id: userId,
    target_type: 'repository',
    target_id: repoId,
    repository_id: repoId,
  });

  if (insertErr) {
    if (insertErr.code === '23505') {
      const { data: refreshed } = await client
        .from('repositories')
        .select('likes_count')
        .eq('id', repoId)
        .maybeSingle();
      return {
        liked: true,
        alreadyLiked: true,
        likesCount: refreshed?.likes_count ?? repo.likes_count,
      };
    }
    if (insertErr.code === '42501') {
      throw new Error('You do not have permission to like this repository.');
    }
    throw new Error(insertErr.message || 'Unable to like repository.');
  }

  const { data: updatedRepo, error: countErr } = await client
    .from('repositories')
    .select('likes_count')
    .eq('id', repoId)
    .maybeSingle();

  if (countErr) {
    throw new Error(countErr.message || 'Unable to read updated repository like count.');
  }

  return {
    liked: true,
    alreadyLiked: false,
    likesCount: updatedRepo?.likes_count ?? repo.likes_count + 1,
  };
}

export async function unlikeRepository(
  repositoryId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<LikeActionResult> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');

  const { data: repo, error: repoErr } = await client
    .from('repositories')
    .select('id, likes_count')
    .eq('id', repoId)
    .maybeSingle();

  if (repoErr) {
    throw new Error(repoErr.message || 'Unable to verify target repository.');
  }
  if (!repo) {
    throw new Error('Repository not found or you do not have permission to access it.');
  }

  const { data: deletedRows, error: deleteErr } = await client
    .from('likes')
    .delete()
    .eq('user_id', userId)
    .eq('target_type', 'repository')
    .eq('target_id', repoId)
    .select('id');

  if (deleteErr) {
    throw new Error(deleteErr.message || 'Unable to remove repository like.');
  }

  const removed = (deletedRows || []).length > 0;

  const { data: updatedRepo, error: countErr } = await client
    .from('repositories')
    .select('likes_count')
    .eq('id', repoId)
    .maybeSingle();

  if (countErr) {
    throw new Error(countErr.message || 'Unable to read updated repository like count.');
  }

  return {
    liked: false,
    removed,
    likesCount: updatedRepo?.likes_count ?? Math.max(0, repo.likes_count - (removed ? 1 : 0)),
  };
}

export async function isRepositoryLikedByUser(
  repositoryId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<boolean> {
  const client = resolveClient(clientOverride);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');
  const userId = await getOptionalAuthenticatedUserId(client);
  if (!userId) return false;

  const { data, error } = await client
    .from('likes')
    .select('id')
    .eq('user_id', userId)
    .eq('target_type', 'repository')
    .eq('target_id', repoId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Unable to check repository like status.');
  }

  return Boolean(data?.id);
}

export async function getRepositoryLikeCount(
  repositoryId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<number> {
  const client = resolveClient(clientOverride);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');

  const { data, error } = await client
    .from('repositories')
    .select('likes_count')
    .eq('id', repoId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Unable to load repository like count.');
  }
  if (!data) {
    throw new Error('Repository not found or access denied.');
  }

  return data.likes_count;
}

export async function getUserLikedRepositories(
  userId: string,
  pagination?: { limit?: number; offset?: number },
  clientOverride?: SupabaseClient<Database>
): Promise<LikedRepositoryItem[]> {
  const client = resolveClient(clientOverride);
  const targetUserId = assertValidUuid(userId, 'userId');
  const { limit, offset } = normalizePagination(pagination, 24, 100);

  const { data: likeRows, error: likeErr } = await client
    .from('likes')
    .select('id, repository_id, created_at')
    .eq('user_id', targetUserId)
    .eq('target_type', 'repository')
    .not('repository_id', 'is', null)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (likeErr) {
    throw new Error(likeErr.message || 'Unable to load liked repositories.');
  }
  if (!likeRows || likeRows.length === 0) return [];

  const repoIds = Array.from(
    new Set(likeRows.map((l) => l.repository_id).filter((id): id is string => Boolean(id)))
  );
  if (repoIds.length === 0) return [];

  const { data: repos, error: reposErr } = await client
    .from('repositories')
    .select('*')
    .in('id', repoIds);

  if (reposErr) {
    throw new Error(reposErr.message || 'Unable to load repository metadata for likes.');
  }

  const repoMap = new Map<string, RepositoryRow>();
  for (const r of repos || []) {
    repoMap.set(r.id, r);
  }

  const ownerMap = await fetchProfileSummariesMap(
    client,
    (repos || []).map((r) => r.owner_id)
  );

  const results: LikedRepositoryItem[] = [];
  for (const like of likeRows) {
    if (!like.repository_id) continue;
    const repo = repoMap.get(like.repository_id);
    if (!repo) continue;
    results.push({
      likeId: like.id,
      likedAt: like.created_at,
      repository: repo,
      owner: ownerMap.get(repo.owner_id) ?? null,
    });
  }

  return results;
}

export async function getRepositoryLikeStatus(
  repositoryIds: string[],
  clientOverride?: SupabaseClient<Database>
): Promise<Record<string, RepositoryLikeStatus>> {
  const client = resolveClient(clientOverride);
  if (!Array.isArray(repositoryIds) || repositoryIds.length === 0) {
    return {};
  }

  const cleanIds = Array.from(
    new Set(repositoryIds.map((id) => assertValidUuid(id, 'repositoryId')))
  ).slice(0, 100);

  const userId = await getOptionalAuthenticatedUserId(client);

  const [{ data: repos, error: reposErr }, likesResult] = await Promise.all([
    client.from('repositories').select('id, likes_count').in('id', cleanIds),
    userId
      ? client
          .from('likes')
          .select('target_id')
          .eq('user_id', userId)
          .eq('target_type', 'repository')
          .in('target_id', cleanIds)
      : Promise.resolve({ data: [] as Array<{ target_id: string }>, error: null }),
  ]);

  if (reposErr) {
    throw new Error(reposErr.message || 'Unable to load repository like counts.');
  }
  if (likesResult.error) {
    throw new Error(likesResult.error.message || 'Unable to load user like statuses.');
  }

  const likedSet = new Set((likesResult.data || []).map((row) => row.target_id));
  const statusMap: Record<string, RepositoryLikeStatus> = {};

  for (const repo of repos || []) {
    statusMap[repo.id] = {
      repositoryId: repo.id,
      liked: likedSet.has(repo.id),
      likesCount: repo.likes_count,
    };
  }

  return statusMap;
}

// ============================================================================
// 2. COMMENTS SERVICE (Supports nested replies via parent_id)
// ============================================================================

export async function createComment(
  repositoryId: string,
  content: string,
  parentIdOrOptions?: string | CreateCommentOptions | null,
  clientOverride?: SupabaseClient<Database>
): Promise<CommentWithAuthor> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');
  const body = validateCommentBody(content);

  const rawParentId =
    typeof parentIdOrOptions === 'string'
      ? parentIdOrOptions
      : parentIdOrOptions?.parentId ?? null;
  const parentId = rawParentId ? assertValidUuid(rawParentId, 'parentId') : null;

  const { data: repo, error: repoErr } = await client
    .from('repositories')
    .select('id')
    .eq('id', repoId)
    .maybeSingle();

  if (repoErr) {
    throw new Error(repoErr.message || 'Unable to verify target repository.');
  }
  if (!repo) {
    throw new Error('Repository not found or you do not have permission to comment.');
  }

  if (parentId) {
    const { data: parentComment, error: parentErr } = await client
      .from('comments')
      .select('id, repository_id, parent_id')
      .eq('id', parentId)
      .maybeSingle();

    if (parentErr) {
      throw new Error(parentErr.message || 'Unable to verify parent comment.');
    }
    if (!parentComment) {
      throw new Error('Parent comment not found.');
    }
    if (parentComment.repository_id !== repoId) {
      throw new Error('Parent comment belongs to a different repository.');
    }

    let cursorParentId: string | null = parentComment.parent_id;
    let replyDepth = 1;
    const visited = new Set<string>([parentComment.id]);

    while (cursorParentId) {
      if (visited.has(cursorParentId)) {
        throw new Error('Invalid parent comment hierarchy.');
      }
      visited.add(cursorParentId);
      replyDepth += 1;
      if (replyDepth > MAX_COMMENT_REPLY_DEPTH) {
        throw new Error(
          `Comment reply nesting exceeds maximum allowed depth (${MAX_COMMENT_REPLY_DEPTH} levels).`
        );
      }

      const { data: ancestor, error: ancestorErr } = await client
        .from('comments')
        .select('id, parent_id')
        .eq('id', cursorParentId)
        .maybeSingle();

      if (ancestorErr) {
        throw new Error(ancestorErr.message || 'Unable to verify comment reply depth.');
      }
      if (!ancestor) break;
      cursorParentId = ancestor.parent_id;
    }
  }

  const { data: inserted, error: insertErr } = await client
    .from('comments')
    .insert({
      repository_id: repoId,
      author_id: userId,
      parent_id: parentId,
      body,
    })
    .select('*')
    .single();

  if (insertErr) {
    if (insertErr.code === '42501') {
      throw new Error('You do not have permission to comment on this repository.');
    }
    throw new Error(insertErr.message || 'Unable to create comment.');
  }

  const authorMap = await fetchProfileSummariesMap(client, [inserted.author_id]);

  return {
    ...inserted,
    author: authorMap.get(inserted.author_id) ?? null,
    replyCount: 0,
    replies: [],
  };
}

export async function updateComment(
  commentId: string,
  content: string,
  clientOverride?: SupabaseClient<Database>
): Promise<CommentWithAuthor> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const id = assertValidUuid(commentId, 'commentId');
  const body = validateCommentBody(content);

  const { data: updated, error: updateErr } = await client
    .from('comments')
    .update({
      body,
      is_edited: true,
    })
    .eq('id', id)
    .eq('author_id', userId)
    .select('*')
    .maybeSingle();

  if (updateErr) {
    if (updateErr.code === '42501') {
      throw new Error('You do not have permission to edit this comment.');
    }
    throw new Error(updateErr.message || 'Unable to update comment.');
  }
  if (!updated) {
    throw new Error('Comment not found or you do not have permission to edit it.');
  }

  const [authorMap, replyCountRes] = await Promise.all([
    fetchProfileSummariesMap(client, [updated.author_id]),
    client
      .from('comments')
      .select('id', { count: 'exact', head: true })
      .eq('parent_id', updated.id),
  ]);

  return {
    ...updated,
    author: authorMap.get(updated.author_id) ?? null,
    replyCount: replyCountRes.count ?? 0,
  };
}

export async function deleteComment(
  commentId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<{ deleted: true; commentId: string }> {
  const client = resolveClient(clientOverride);
  await requireAuthenticatedUserId(client);
  const id = assertValidUuid(commentId, 'commentId');

  // RLS permits deletion by the comment author OR the parent repository owner
  const { data: deleted, error: deleteErr } = await client
    .from('comments')
    .delete()
    .eq('id', id)
    .select('id')
    .maybeSingle();

  if (deleteErr) {
    if (deleteErr.code === '42501') {
      throw new Error('You do not have permission to delete this comment.');
    }
    throw new Error(deleteErr.message || 'Unable to delete comment.');
  }
  if (!deleted) {
    throw new Error('Comment not found or you do not have permission to delete it.');
  }

  return {
    deleted: true,
    commentId: deleted.id,
  };
}

export async function getRepositoryComments(
  repositoryId: string,
  pagination?: CommentPaginationOptions,
  clientOverride?: SupabaseClient<Database>
): Promise<PaginatedCommentsResult> {
  const client = resolveClient(clientOverride);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');
  const { limit, offset } = normalizePagination(pagination, 20, 100);
  const ascending = pagination?.sortOrder === 'asc';
  const includeReplies = pagination?.includeReplies !== false;
  const repliesLimit =
    typeof pagination?.repliesLimit === 'number' && Number.isFinite(pagination.repliesLimit)
      ? Math.max(1, Math.min(50, Math.floor(pagination.repliesLimit)))
      : 5;

  const {
    data: topComments,
    count,
    error,
  } = await client
    .from('comments')
    .select('*', { count: 'exact' })
    .eq('repository_id', repoId)
    .is('parent_id', null)
    .order('created_at', { ascending })
    .range(offset, offset + limit - 1);

  if (error) {
    throw new Error(error.message || 'Unable to load repository comments.');
  }

  const rows = topComments || [];
  const totalCount = count ?? rows.length;
  if (rows.length === 0) {
    return {
      comments: [],
      totalCount,
      limit,
      offset,
      hasMore: false,
    };
  }

  const parentIds = rows.map((c) => c.id);
  let replyRows: CommentRow[] = [];

  if (includeReplies) {
    const { data: repliesData, error: repliesErr } = await client
      .from('comments')
      .select('*')
      .eq('repository_id', repoId)
      .in('parent_id', parentIds)
      .order('created_at', { ascending: true });

    if (repliesErr) {
      throw new Error(repliesErr.message || 'Unable to load comment replies.');
    }
    replyRows = repliesData || [];
  } else {
    const { data: replyMeta, error: replyMetaErr } = await client
      .from('comments')
      .select('id, parent_id')
      .eq('repository_id', repoId)
      .in('parent_id', parentIds);

    if (replyMetaErr) {
      throw new Error(replyMetaErr.message || 'Unable to count comment replies.');
    }
    replyRows = (replyMeta || []) as CommentRow[];
  }

  const authorIds = [
    ...rows.map((r) => r.author_id),
    ...(includeReplies ? replyRows.map((r) => r.author_id) : []),
  ];
  const authorMap = await fetchProfileSummariesMap(client, authorIds);

  const repliesByParent = new Map<string, CommentWithAuthor[]>();
  const replyCountByParent = new Map<string, number>();

  for (const r of replyRows) {
    if (!r.parent_id) continue;
    replyCountByParent.set(r.parent_id, (replyCountByParent.get(r.parent_id) ?? 0) + 1);
    if (includeReplies) {
      const list = repliesByParent.get(r.parent_id) || [];
      if (list.length < repliesLimit) {
        list.push({
          ...r,
          author: authorMap.get(r.author_id) ?? null,
          replyCount: 0,
        });
        repliesByParent.set(r.parent_id, list);
      }
    }
  }

  const hydrated: CommentWithAuthor[] = rows.map((row) => ({
    ...row,
    author: authorMap.get(row.author_id) ?? null,
    replyCount: replyCountByParent.get(row.id) ?? 0,
    ...(includeReplies ? { replies: repliesByParent.get(row.id) ?? [] } : {}),
  }));

  return {
    comments: hydrated,
    totalCount,
    limit,
    offset,
    hasMore: offset + rows.length < totalCount,
  };
}

export async function getCommentReplies(
  commentId: string,
  pagination?: { limit?: number; offset?: number; sortOrder?: 'asc' | 'desc' },
  clientOverride?: SupabaseClient<Database>
): Promise<PaginatedCommentsResult> {
  const client = resolveClient(clientOverride);
  const parentId = assertValidUuid(commentId, 'commentId');
  const { limit, offset } = normalizePagination(pagination, 20, 100);
  const ascending = pagination?.sortOrder !== 'desc';

  const {
    data: replies,
    count,
    error,
  } = await client
    .from('comments')
    .select('*', { count: 'exact' })
    .eq('parent_id', parentId)
    .order('created_at', { ascending })
    .range(offset, offset + limit - 1);

  if (error) {
    throw new Error(error.message || 'Unable to load comment replies.');
  }

  const rows = replies || [];
  const totalCount = count ?? rows.length;
  if (rows.length === 0) {
    return {
      comments: [],
      totalCount,
      limit,
      offset,
      hasMore: false,
    };
  }

  const replyIds = rows.map((r) => r.id);
  const [authorMap, nestedMetaRes] = await Promise.all([
    fetchProfileSummariesMap(
      client,
      rows.map((r) => r.author_id)
    ),
    client.from('comments').select('parent_id').in('parent_id', replyIds),
  ]);

  const nestedCountMap = new Map<string, number>();
  for (const item of nestedMetaRes.data || []) {
    if (item.parent_id) {
      nestedCountMap.set(item.parent_id, (nestedCountMap.get(item.parent_id) ?? 0) + 1);
    }
  }

  return {
    comments: rows.map((row) => ({
      ...row,
      author: authorMap.get(row.author_id) ?? null,
      replyCount: nestedCountMap.get(row.id) ?? 0,
    })),
    totalCount,
    limit,
    offset,
    hasMore: offset + rows.length < totalCount,
  };
}

export async function getUserComments(
  userId: string,
  pagination?: { limit?: number; offset?: number },
  clientOverride?: SupabaseClient<Database>
): Promise<UserCommentItem[]> {
  const client = resolveClient(clientOverride);
  const targetUserId = assertValidUuid(userId, 'userId');
  const { limit, offset } = normalizePagination(pagination, 25, 100);

  const { data: comments, error } = await client
    .from('comments')
    .select('*')
    .eq('author_id', targetUserId)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) {
    throw new Error(error.message || 'Unable to load user comments.');
  }
  if (!comments || comments.length === 0) return [];

  const repoIds = Array.from(new Set(comments.map((c) => c.repository_id)));

  const [authorMap, reposRes] = await Promise.all([
    fetchProfileSummariesMap(client, [targetUserId]),
    client
      .from('repositories')
      .select('id, owner_id, name, slug, repo_type, visibility')
      .in('id', repoIds),
  ]);

  if (reposRes.error) {
    throw new Error(reposRes.error.message || 'Unable to load repository metadata for comments.');
  }

  const repoMap = new Map<string, InteractionRepoSummary>();
  for (const r of reposRes.data || []) {
    repoMap.set(r.id, r);
  }

  return comments.map((comment) => ({
    ...comment,
    author: authorMap.get(comment.author_id) ?? null,
    repository: repoMap.get(comment.repository_id) ?? null,
  }));
}

export async function getRepositoryCommentCount(
  repositoryId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<number> {
  const client = resolveClient(clientOverride);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');

  const { count, error } = await client
    .from('comments')
    .select('id', { count: 'exact', head: true })
    .eq('repository_id', repoId);

  if (error) {
    throw new Error(error.message || 'Unable to count repository comments.');
  }
  return count ?? 0;
}

// ============================================================================
// 3. BOOKMARKS SERVICE (Supports repositories & Hugging Face Hub resources)
// ============================================================================

export async function bookmarkRepository(
  repositoryId: string,
  notes?: string | null,
  clientOverride?: SupabaseClient<Database>
): Promise<BookmarkActionResult> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');
  const cleanNotes = validateBookmarkNotes(notes);

  const { data: repo, error: repoErr } = await client
    .from('repositories')
    .select('id, repo_type')
    .eq('id', repoId)
    .maybeSingle();

  if (repoErr) {
    throw new Error(repoErr.message || 'Unable to verify target repository.');
  }
  if (!repo) {
    throw new Error('Repository not found or you do not have permission to bookmark it.');
  }

  const { data: inserted, error: insertErr } = await client
    .from('bookmarks')
    .insert({
      user_id: userId,
      repository_id: repoId,
      hub_resource_id: null,
      resource_type: repo.repo_type,
      notes: cleanNotes,
    })
    .select('*')
    .single();

  if (insertErr) {
    if (insertErr.code === '23505') {
      const { data: existing } = await client
        .from('bookmarks')
        .select('*')
        .eq('user_id', userId)
        .eq('repository_id', repoId)
        .maybeSingle();
      return {
        bookmarked: true,
        alreadyBookmarked: true,
        bookmark: existing ?? null,
      };
    }
    if (insertErr.code === '42501') {
      throw new Error('You do not have permission to bookmark this repository.');
    }
    throw new Error(insertErr.message || 'Unable to bookmark repository.');
  }

  return {
    bookmarked: true,
    alreadyBookmarked: false,
    bookmark: inserted,
  };
}

export async function unbookmarkRepository(
  repositoryId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<BookmarkActionResult> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');

  const { data: deletedRows, error: deleteErr } = await client
    .from('bookmarks')
    .delete()
    .eq('user_id', userId)
    .eq('repository_id', repoId)
    .select('id');

  if (deleteErr) {
    throw new Error(deleteErr.message || 'Unable to remove repository bookmark.');
  }

  return {
    bookmarked: false,
    removed: (deletedRows || []).length > 0,
  };
}

export async function isRepositoryBookmarkedByUser(
  repositoryId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<boolean> {
  const client = resolveClient(clientOverride);
  const repoId = assertValidUuid(repositoryId, 'repositoryId');
  const userId = await getOptionalAuthenticatedUserId(client);
  if (!userId) return false;

  const { data, error } = await client
    .from('bookmarks')
    .select('id')
    .eq('user_id', userId)
    .eq('repository_id', repoId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Unable to check repository bookmark status.');
  }

  return Boolean(data?.id);
}

export async function getRepositoryBookmarkStatus(
  repositoryIds: string[],
  clientOverride?: SupabaseClient<Database>
): Promise<Record<string, boolean>> {
  const client = resolveClient(clientOverride);
  if (!Array.isArray(repositoryIds) || repositoryIds.length === 0) {
    return {};
  }

  const cleanIds = Array.from(
    new Set(repositoryIds.map((id) => assertValidUuid(id, 'repositoryId')))
  ).slice(0, 100);

  const statusMap: Record<string, boolean> = {};
  for (const id of cleanIds) {
    statusMap[id] = false;
  }

  const userId = await getOptionalAuthenticatedUserId(client);
  if (!userId) return statusMap;

  const { data, error } = await client
    .from('bookmarks')
    .select('repository_id')
    .eq('user_id', userId)
    .in('repository_id', cleanIds);

  if (error) {
    throw new Error(error.message || 'Unable to check repository bookmark statuses.');
  }

  for (const row of data || []) {
    if (row.repository_id) {
      statusMap[row.repository_id] = true;
    }
  }

  return statusMap;
}

export async function bookmarkHubResource(
  input: {
    hubResourceId: string;
    resourceType: RepositoryType;
    notes?: string | null;
  },
  clientOverride?: SupabaseClient<Database>
): Promise<BookmarkActionResult> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const hubResourceId = validateHubResourceId(input.hubResourceId);
  const resourceType = validateRepoType(input.resourceType);
  const cleanNotes = validateBookmarkNotes(input.notes);

  const { data: inserted, error: insertErr } = await client
    .from('bookmarks')
    .insert({
      user_id: userId,
      repository_id: null,
      hub_resource_id: hubResourceId,
      resource_type: resourceType,
      notes: cleanNotes,
    })
    .select('*')
    .single();

  if (insertErr) {
    if (insertErr.code === '23505') {
      const { data: existing } = await client
        .from('bookmarks')
        .select('*')
        .eq('user_id', userId)
        .eq('resource_type', resourceType)
        .eq('hub_resource_id', hubResourceId)
        .maybeSingle();
      return {
        bookmarked: true,
        alreadyBookmarked: true,
        bookmark: existing ?? null,
      };
    }
    throw new Error(insertErr.message || 'Unable to bookmark Hub resource.');
  }

  return {
    bookmarked: true,
    alreadyBookmarked: false,
    bookmark: inserted,
  };
}

export async function unbookmarkHubResource(
  input: {
    hubResourceId: string;
    resourceType: RepositoryType;
  },
  clientOverride?: SupabaseClient<Database>
): Promise<BookmarkActionResult> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const hubResourceId = validateHubResourceId(input.hubResourceId);
  const resourceType = validateRepoType(input.resourceType);

  const { data: deletedRows, error: deleteErr } = await client
    .from('bookmarks')
    .delete()
    .eq('user_id', userId)
    .eq('resource_type', resourceType)
    .eq('hub_resource_id', hubResourceId)
    .select('id');

  if (deleteErr) {
    throw new Error(deleteErr.message || 'Unable to remove Hub resource bookmark.');
  }

  return {
    bookmarked: false,
    removed: (deletedRows || []).length > 0,
  };
}

export async function updateBookmarkNotes(
  bookmarkId: string,
  notes: string | null,
  clientOverride?: SupabaseClient<Database>
): Promise<BookmarkRow> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const id = assertValidUuid(bookmarkId, 'bookmarkId');
  const cleanNotes = validateBookmarkNotes(notes);

  const { data, error } = await client
    .from('bookmarks')
    .update({ notes: cleanNotes })
    .eq('id', id)
    .eq('user_id', userId)
    .select('*')
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Unable to update bookmark notes.');
  }
  if (!data) {
    throw new Error('Bookmark not found or you do not have permission to update it.');
  }

  return data;
}

export async function getUserBookmarks(
  options?: BookmarksQueryOptions,
  clientOverride?: SupabaseClient<Database>
): Promise<PaginatedBookmarksResult> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const { limit, offset } = normalizePagination(options, 24, 100);

  let query = client
    .from('bookmarks')
    .select('*', { count: 'exact' })
    .eq('user_id', userId);

  if (options?.resourceType !== undefined) {
    query = query.eq('resource_type', validateRepoType(options.resourceType));
  }
  if (options?.targetKind === 'repository') {
    query = query.not('repository_id', 'is', null);
  } else if (options?.targetKind === 'hub') {
    query = query.not('hub_resource_id', 'is', null);
  }

  const { data: rows, count, error } = await query
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) {
    throw new Error(error.message || 'Unable to load user bookmarks.');
  }

  const bookmarkRows = rows || [];
  const totalCount = count ?? bookmarkRows.length;
  if (bookmarkRows.length === 0) {
    return {
      bookmarks: [],
      totalCount,
      limit,
      offset,
      hasMore: false,
    };
  }

  const repoIds = Array.from(
    new Set(
      bookmarkRows.map((b) => b.repository_id).filter((id): id is string => Boolean(id))
    )
  );

  const repoMap = new Map<string, RepositoryRow>();
  let ownerMap = new Map<string, InteractionProfileSummary>();

  if (repoIds.length > 0) {
    const { data: repos, error: reposErr } = await client
      .from('repositories')
      .select('*')
      .in('id', repoIds);

    if (reposErr) {
      throw new Error(reposErr.message || 'Unable to load bookmarked repositories.');
    }

    for (const r of repos || []) {
      repoMap.set(r.id, r);
    }

    ownerMap = await fetchProfileSummariesMap(
      client,
      (repos || []).map((r) => r.owner_id)
    );
  }

  const hydrated: HydratedBookmarkItem[] = bookmarkRows.map((b) => {
    const repo = b.repository_id ? repoMap.get(b.repository_id) ?? null : null;
    return {
      ...b,
      repository: repo,
      owner: repo ? ownerMap.get(repo.owner_id) ?? null : null,
    };
  });

  return {
    bookmarks: hydrated,
    totalCount,
    limit,
    offset,
    hasMore: offset + bookmarkRows.length < totalCount,
  };
}
