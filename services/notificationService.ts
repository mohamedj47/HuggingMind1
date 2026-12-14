import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../lib/supabase';
import type { Database, Json, NotificationRow, ProfileRow } from '../types/database';
import { getRepositoryDetailPath } from '../utils/repoRoutes';
import { normalizePagination } from './interactionService';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const NOTIFICATIONS_UPDATED_EVENT = 'huggingmind:notifications-updated';

export type NotificationType = 'like' | 'comment' | 'reply' | 'follow';

export type NotificationActorSummary = Pick<
  ProfileRow,
  'id' | 'username' | 'full_name' | 'avatar_url' | 'is_verified'
>;

export interface HydratedNotification extends NotificationRow {
  actor: NotificationActorSummary | null;
}

export interface PaginatedNotificationsResult {
  notifications: HydratedNotification[];
  totalCount: number;
  unreadCount: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface CreateNotificationInput {
  recipientId: string;
  actorId?: string | null;
  type: NotificationType | string;
  title: string;
  body?: string | null;
  linkUrl?: string | null;
  dedupeKey?: string | null;
  metadata?: Record<string, Json | undefined>;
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

export function getSafeNotificationLink(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function emitNotificationsUpdated(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event(NOTIFICATIONS_UPDATED_EVENT));
  }
}

function formatCommentExcerpt(rawBody: string, maxLen = 120): string {
  const normalized = (rawBody || '').replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

export async function createNotification(
  input: CreateNotificationInput,
  clientOverride?: SupabaseClient<Database>
): Promise<{ created: boolean; skippedReason?: 'self' | 'duplicate' | 'unauthenticated'; notification: NotificationRow | null }> {
  const client = resolveClient(clientOverride);
  const currentUserId = await getOptionalAuthenticatedUserId(client);
  if (!currentUserId) {
    return { created: false, skippedReason: 'unauthenticated', notification: null };
  }

  const recipientId = assertValidUuid(input.recipientId, 'recipientId');
  const actorId = input.actorId ? assertValidUuid(input.actorId, 'actorId') : currentUserId;

  // Enforce authenticated actor matches session and never notify self
  if (actorId !== currentUserId) {
    throw new Error('Actor mismatch while creating notification.');
  }
  if (actorId === recipientId) {
    return { created: false, skippedReason: 'self', notification: null };
  }

  const title = (input.title || '').trim().slice(0, 180);
  if (!title) {
    throw new Error('Notification title cannot be empty.');
  }
  const body = input.body ? input.body.trim().slice(0, 400) || null : null;
  const linkUrl = getSafeNotificationLink(input.linkUrl);
  const dedupeKey = input.dedupeKey ? input.dedupeKey.trim().slice(0, 160) : null;

  // Best-effort dedupe check to prevent duplicate notifications on retries or double-clicks
  // Note: because RLS restricts SELECT on notifications to recipient_id = auth.uid(),
  // a sender cannot SELECT the recipient's existing notification rows directly in client RLS,
  // EXCEPT in mocked/server contexts or when querying own rows; still, we check gracefully
  // without failing if RLS returns 0 rows.
  if (dedupeKey) {
    try {
      const { data: existingDupes } = await client
        .from('notifications')
        .select('id, metadata')
        .eq('recipient_id', recipientId)
        .eq('actor_id', actorId)
        .eq('type', input.type)
        .order('created_at', { ascending: false })
        .limit(25);

      const alreadyExists = (existingDupes || []).some((row) => {
        if (!row.metadata || typeof row.metadata !== 'object' || Array.isArray(row.metadata)) {
          return false;
        }
        return (row.metadata as Record<string, unknown>).dedupe_key === dedupeKey;
      });
      if (alreadyExists) {
        return { created: false, skippedReason: 'duplicate', notification: null };
      }
    } catch {
      // Ignore dedupe precheck read failure
    }
  }

  const metadataPayload: Record<string, Json> = {};
  if (input.metadata) {
    for (const [key, val] of Object.entries(input.metadata)) {
      if (val !== undefined) {
        metadataPayload[key] = val;
      }
    }
  }
  if (dedupeKey) {
    metadataPayload.dedupe_key = dedupeKey;
  }

  const { data: inserted, error } = await client
    .from('notifications')
    .insert({
      recipient_id: recipientId,
      actor_id: actorId,
      type: input.type,
      title,
      body,
      link_url: linkUrl,
      metadata: metadataPayload,
    })
    .select('*')
    .maybeSingle();

  if (error) {
    if (error.code === '23505') {
      return { created: false, skippedReason: 'duplicate', notification: null };
    }
    throw new Error(error.message || 'Unable to create notification.');
  }

  emitNotificationsUpdated();
  return { created: true, notification: inserted ?? null };
}

export async function getNotifications(
  options?: { limit?: number; offset?: number; unreadOnly?: boolean },
  clientOverride?: SupabaseClient<Database>
): Promise<PaginatedNotificationsResult> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const { limit, offset } = normalizePagination(options, 15, 50);

  let listQuery = client
    .from('notifications')
    .select('*', { count: 'exact' })
    .eq('recipient_id', userId);

  if (options?.unreadOnly) {
    listQuery = listQuery.eq('is_read', false);
  }

  const [listRes, unreadRes] = await Promise.all([
    listQuery.order('created_at', { ascending: false }).range(offset, offset + limit - 1),
    client
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('recipient_id', userId)
      .eq('is_read', false),
  ]);

  if (listRes.error) {
    throw new Error(listRes.error.message || 'Unable to load notifications.');
  }
  if (unreadRes.error) {
    throw new Error(unreadRes.error.message || 'Unable to count unread notifications.');
  }

  const rows = listRes.data || [];
  const totalCount = listRes.count ?? rows.length;
  const unreadCount = unreadRes.count ?? 0;

  const actorIds = Array.from(
    new Set(rows.map((r) => r.actor_id).filter((id): id is string => Boolean(id) && UUID_REGEX.test(id)))
  );

  const actorMap = new Map<string, NotificationActorSummary>();
  if (actorIds.length > 0) {
    const { data: profiles } = await client
      .from('profiles')
      .select('id, username, full_name, avatar_url, is_verified')
      .in('id', actorIds);

    for (const p of profiles || []) {
      actorMap.set(p.id, p);
    }
  }

  return {
    notifications: rows.map((row) => ({
      ...row,
      actor: row.actor_id ? actorMap.get(row.actor_id) ?? null : null,
    })),
    totalCount,
    unreadCount,
    limit,
    offset,
    hasMore: offset + rows.length < totalCount,
  };
}

export async function getUnreadNotificationsCount(
  clientOverride?: SupabaseClient<Database>
): Promise<number> {
  const client = resolveClient(clientOverride);
  const userId = await getOptionalAuthenticatedUserId(client);
  if (!userId) return 0;

  const { count, error } = await client
    .from('notifications')
    .select('id', { count: 'exact', head: true })
    .eq('recipient_id', userId)
    .eq('is_read', false);

  if (error) {
    throw new Error(error.message || 'Unable to fetch unread notification count.');
  }

  return count ?? 0;
}

export async function markNotificationRead(
  notificationId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<NotificationRow> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const id = assertValidUuid(notificationId, 'notificationId');

  const { data, error } = await client
    .from('notifications')
    .update({
      is_read: true,
      read_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('recipient_id', userId)
    .select('*')
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Unable to mark notification as read.');
  }
  if (!data) {
    throw new Error('Notification not found or you do not have permission to update it.');
  }

  emitNotificationsUpdated();
  return data;
}

export async function markAllNotificationsRead(
  clientOverride?: SupabaseClient<Database>
): Promise<{ updatedCount: number }> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);

  const { data, error } = await client
    .from('notifications')
    .update({
      is_read: true,
      read_at: new Date().toISOString(),
    })
    .eq('recipient_id', userId)
    .eq('is_read', false)
    .select('id');

  if (error) {
    throw new Error(error.message || 'Unable to mark all notifications as read.');
  }

  emitNotificationsUpdated();
  return { updatedCount: (data || []).length };
}

export async function deleteNotification(
  notificationId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<{ deleted: true; notificationId: string }> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const id = assertValidUuid(notificationId, 'notificationId');

  const { data, error } = await client
    .from('notifications')
    .delete()
    .eq('id', id)
    .eq('recipient_id', userId)
    .select('id')
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Unable to delete notification.');
  }
  if (!data) {
    throw new Error('Notification not found or you do not have permission to delete it.');
  }

  emitNotificationsUpdated();
  return { deleted: true, notificationId: data.id };
}

// ============================================================================
// High-Level Best-Effort Domain Notification Dispatchers
// ============================================================================

const recentSessionDedupeKeys = new Set<string>();

async function loadActorDisplayHandle(
  client: SupabaseClient<Database>,
  actorId: string
): Promise<{ username: string | null; label: string }> {
  const { data } = await client
    .from('profiles')
    .select('username, full_name')
    .eq('id', actorId)
    .maybeSingle();

  const username = data?.username || null;
  const label = username ? `@${username}` : data?.full_name || 'Someone';
  return { username, label };
}

export async function notifyRepositoryLiked(
  params: {
    repositoryId: string;
    actorId: string;
  },
  clientOverride?: SupabaseClient<Database>
): Promise<void> {
  try {
    const client = resolveClient(clientOverride);
    const repoId = assertValidUuid(params.repositoryId, 'repositoryId');
    const actorId = assertValidUuid(params.actorId, 'actorId');
    const dedupeKey = `like:${actorId}:repo:${repoId}`;
    if (recentSessionDedupeKeys.has(dedupeKey)) return;

    const { data: repo } = await client
      .from('repositories')
      .select('id, owner_id, name, slug, repo_type')
      .eq('id', repoId)
      .maybeSingle();

    if (!repo || repo.owner_id === actorId) return;

    const [{ data: ownerProf }, actor] = await Promise.all([
      client.from('profiles').select('username').eq('id', repo.owner_id).maybeSingle(),
      loadActorDisplayHandle(client, actorId),
    ]);

    const linkUrl = ownerProf?.username
      ? getRepositoryDetailPath(repo.repo_type, ownerProf.username, repo.slug)
      : null;

    recentSessionDedupeKeys.add(dedupeKey);
    await createNotification(
      {
        recipientId: repo.owner_id,
        actorId,
        type: 'like',
        title: `${actor.label} liked your ${repo.repo_type} ${repo.name}`,
        body: `Your repository ${repo.slug} received a new like.`,
        linkUrl,
        dedupeKey,
        metadata: {
          repository_id: repo.id,
          repo_type: repo.repo_type,
        },
      },
      client
    );
  } catch {
    // Notifications must never break primary Like action
  }
}

export async function notifyCommentCreated(
  params: {
    repositoryId: string;
    commentId: string;
    parentId?: string | null;
    actorId: string;
    body: string;
  },
  clientOverride?: SupabaseClient<Database>
): Promise<void> {
  try {
    const client = resolveClient(clientOverride);
    const repoId = assertValidUuid(params.repositoryId, 'repositoryId');
    const commentId = assertValidUuid(params.commentId, 'commentId');
    const actorId = assertValidUuid(params.actorId, 'actorId');
    const parentId = params.parentId ? assertValidUuid(params.parentId, 'parentId') : null;

    const [{ data: repo }, actor] = await Promise.all([
      client
        .from('repositories')
        .select('id, owner_id, name, slug, repo_type')
        .eq('id', repoId)
        .maybeSingle(),
      loadActorDisplayHandle(client, actorId),
    ]);

    if (!repo) return;

    const { data: ownerProf } = await client
      .from('profiles')
      .select('username')
      .eq('id', repo.owner_id)
      .maybeSingle();

    const basePath = ownerProf?.username
      ? getRepositoryDetailPath(repo.repo_type, ownerProf.username, repo.slug)
      : null;
    const excerpt = formatCommentExcerpt(params.body);
    let parentAuthorId: string | null = null;

    if (parentId) {
      const { data: parentComment } = await client
        .from('comments')
        .select('id, author_id')
        .eq('id', parentId)
        .maybeSingle();

      if (parentComment && parentComment.author_id !== actorId) {
        parentAuthorId = parentComment.author_id;
        const replyDedupe = `reply:${commentId}:to:${parentAuthorId}`;
        if (!recentSessionDedupeKeys.has(replyDedupe)) {
          recentSessionDedupeKeys.add(replyDedupe);
          await createNotification(
            {
              recipientId: parentAuthorId,
              actorId,
              type: 'reply',
              title: `${actor.label} replied to your comment on ${repo.name}`,
              body: excerpt || null,
              linkUrl: basePath,
              dedupeKey: replyDedupe,
              metadata: {
                repository_id: repo.id,
                comment_id: commentId,
                parent_id: parentId,
              },
            },
            client
          );
        }
      }
    }

    if (repo.owner_id !== actorId && repo.owner_id !== parentAuthorId) {
      const commentDedupe = `comment:${commentId}:to:${repo.owner_id}`;
      if (!recentSessionDedupeKeys.has(commentDedupe)) {
        recentSessionDedupeKeys.add(commentDedupe);
        await createNotification(
          {
            recipientId: repo.owner_id,
            actorId,
            type: 'comment',
            title: `${actor.label} commented on ${repo.name}`,
            body: excerpt || null,
            linkUrl: basePath,
            dedupeKey: commentDedupe,
            metadata: {
              repository_id: repo.id,
              comment_id: commentId,
            },
          },
          client
        );
      }
    }
  } catch {
    // Notifications must never break primary Comment action
  }
}

export async function notifyUserFollowed(
  params: {
    targetUserId: string;
    actorId: string;
  },
  clientOverride?: SupabaseClient<Database>
): Promise<void> {
  try {
    const client = resolveClient(clientOverride);
    const targetUserId = assertValidUuid(params.targetUserId, 'targetUserId');
    const actorId = assertValidUuid(params.actorId, 'actorId');
    if (targetUserId === actorId) return;

    const dedupeKey = `follow:${actorId}:user:${targetUserId}`;
    if (recentSessionDedupeKeys.has(dedupeKey)) return;

    const actor = await loadActorDisplayHandle(client, actorId);
    const linkUrl = actor.username ? `/profile/${encodeURIComponent(actor.username)}` : null;

    recentSessionDedupeKeys.add(dedupeKey);
    await createNotification(
      {
        recipientId: targetUserId,
        actorId,
        type: 'follow',
        title: `${actor.label} started following you`,
        body: actor.username ? `View @${actor.username}'s profile and public repositories.` : null,
        linkUrl,
        dedupeKey,
        metadata: {
          follower_id: actorId,
        },
      },
      client
    );
  } catch {
    // Notifications must never break primary Follow action
  }
}
