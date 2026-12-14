import { supabase } from '../lib/supabase';
import type { CollectionRow, ProfileRow, RepositoryRow } from '../types/database';

export type ProfileSummary = Pick<
  ProfileRow,
  'id' | 'username' | 'full_name' | 'avatar_url' | 'bio' | 'is_verified'
>;

export interface LoadedProfileBundle {
  profile: ProfileRow;
  repositories: RepositoryRow[];
  collections: CollectionRow[];
  publicReposCount: number;
  publicLikesCount: number;
  followersCount: number;
  followingCount: number;
  isFollowing: boolean;
}

export interface FollowListItem {
  profile: ProfileSummary;
  followedAt: string;
  isFollowedByViewer: boolean;
}

export async function fetchProfileBundleByUsername(
  username: string,
  viewerUserId?: string | null
): Promise<LoadedProfileBundle | null> {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }

  const normalized = decodeURIComponent(username).trim().toLowerCase();
  if (!normalized) return null;

  const { data: prof, error: profErr } = await supabase
    .from('profiles')
    .select('*')
    .eq('username', normalized)
    .maybeSingle();

  if (profErr) throw new Error(profErr.message);
  if (!prof) return null;

  const isOwnProfile = Boolean(viewerUserId && viewerUserId === prof.id);

  let collectionsQuery = supabase
    .from('collections')
    .select('*')
    .eq('owner_id', prof.id);

  if (!isOwnProfile) {
    collectionsQuery = collectionsQuery.eq('visibility', 'public');
  }

  const [
    { data: repos, error: reposErr },
    { data: cols, error: colsErr },
    { data: publicLikeRows, count: publicReposCount, error: pubCountErr },
    { count: followersCount, error: followersErr },
    { count: followingCount, error: followingErr },
  ] = await Promise.all([
    supabase
      .from('repositories')
      .select('*')
      .eq('owner_id', prof.id)
      .order('updated_at', { ascending: false })
      .limit(24),
    collectionsQuery.order('updated_at', { ascending: false }).limit(24),
    supabase
      .from('repositories')
      .select('likes_count', { count: 'exact' })
      .eq('owner_id', prof.id)
      .eq('visibility', 'public'),
    supabase
      .from('follows')
      .select('*', { count: 'exact', head: true })
      .eq('following_id', prof.id),
    supabase
      .from('follows')
      .select('*', { count: 'exact', head: true })
      .eq('follower_id', prof.id),
  ]);

  if (reposErr) throw new Error(reposErr.message);
  if (colsErr) throw new Error(colsErr.message);
  if (pubCountErr) throw new Error(pubCountErr.message);
  if (followersErr) throw new Error(followersErr.message);
  if (followingErr) throw new Error(followingErr.message);

  let isFollowing = false;
  if (viewerUserId && viewerUserId !== prof.id) {
    const { data: followRow, error: followErr } = await supabase
      .from('follows')
      .select('id')
      .eq('follower_id', viewerUserId)
      .eq('following_id', prof.id)
      .maybeSingle();

    if (followErr) throw new Error(followErr.message);
    isFollowing = Boolean(followRow);
  }

  const publicLikesCount = (publicLikeRows || []).reduce(
    (sum, row) => sum + (typeof row.likes_count === 'number' ? Math.max(0, row.likes_count) : 0),
    0
  );

  return {
    profile: prof,
    repositories: repos || [],
    collections: cols || [],
    publicReposCount: publicReposCount ?? 0,
    publicLikesCount,
    followersCount: followersCount ?? 0,
    followingCount: followingCount ?? 0,
    isFollowing,
  };
}

export async function followProfileUser(
  followerId: string,
  followingId: string
): Promise<{ alreadyFollowing: boolean }> {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  if (!followerId || !followingId) {
    throw new Error('Invalid user identifiers for follow action.');
  }
  if (followerId === followingId) {
    throw new Error('You cannot follow your own account.');
  }

  const { error } = await supabase.from('follows').insert({
    follower_id: followerId,
    following_id: followingId,
  });

  if (error) {
    if (error.code === '23505') {
      return { alreadyFollowing: true };
    }
    throw new Error(error.message);
  }

  return { alreadyFollowing: false };
}

export async function unfollowProfileUser(followerId: string, followingId: string): Promise<void> {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  if (!followerId || !followingId) {
    throw new Error('Invalid user identifiers for unfollow action.');
  }

  const { error } = await supabase
    .from('follows')
    .delete()
    .eq('follower_id', followerId)
    .eq('following_id', followingId);

  if (error) {
    throw new Error(error.message);
  }
}

export async function fetchFollowConnections(
  targetUserId: string,
  kind: 'followers' | 'following',
  viewerUserId?: string | null
): Promise<FollowListItem[]> {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }

  const isFollowers = kind === 'followers';
  const { data: rows, error: rowsErr } = await supabase
    .from('follows')
    .select('follower_id, following_id, created_at')
    .eq(isFollowers ? 'following_id' : 'follower_id', targetUserId)
    .order('created_at', { ascending: false })
    .limit(100);

  if (rowsErr) throw new Error(rowsErr.message);
  if (!rows || rows.length === 0) return [];

  const targetIds = Array.from(
    new Set(rows.map((row) => (isFollowers ? row.follower_id : row.following_id)))
  );

  const { data: profiles, error: profErr } = await supabase
    .from('profiles')
    .select('id, username, full_name, avatar_url, bio, is_verified')
    .in('id', targetIds);

  if (profErr) throw new Error(profErr.message);

  const profileMap = new Map<string, ProfileSummary>();
  for (const prof of profiles || []) {
    profileMap.set(prof.id, prof);
  }

  let viewerFollowingSet = new Set<string>();
  if (viewerUserId && targetIds.length > 0) {
    const { data: viewerFollows, error: viewerErr } = await supabase
      .from('follows')
      .select('following_id')
      .eq('follower_id', viewerUserId)
      .in('following_id', targetIds);

    if (!viewerErr && viewerFollows) {
      viewerFollowingSet = new Set(viewerFollows.map((f) => f.following_id));
    }
  }

  const items: FollowListItem[] = [];
  for (const row of rows) {
    const relatedId = isFollowers ? row.follower_id : row.following_id;
    const summary = profileMap.get(relatedId);
    if (!summary) continue;
    items.push({
      profile: summary,
      followedAt: row.created_at,
      isFollowedByViewer: viewerFollowingSet.has(summary.id),
    });
  }

  return items;
}
