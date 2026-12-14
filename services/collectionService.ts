import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../lib/supabase';
import type {
  CollectionItemRow,
  CollectionRow,
  Database,
  ProfileRow,
  RepositoryRow,
  RepositoryType,
  VisibilityType,
} from '../types/database';
import { normalizePagination } from './interactionService';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const COLLECTION_SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{1,98}$/;
export const MAX_COLLECTION_TITLE_LENGTH = 120;
export const MAX_COLLECTION_DESCRIPTION_LENGTH = 1000;
export const MAX_COLLECTION_ITEM_NOTE_LENGTH = 500;

const VALID_VISIBILITIES: ReadonlySet<VisibilityType> = new Set(['public', 'private']);
const VALID_ITEM_TYPES: ReadonlySet<RepositoryType> = new Set(['model', 'dataset', 'space']);

export type CollectionOwnerSummary = Pick<
  ProfileRow,
  'id' | 'username' | 'full_name' | 'avatar_url' | 'is_verified'
>;

export interface CollectionWithMeta extends CollectionRow {
  owner: CollectionOwnerSummary | null;
  itemsCount: number;
}

export interface CollectionItemHydrated extends CollectionItemRow {
  repository: RepositoryRow | null;
  repositoryOwner: CollectionOwnerSummary | null;
}

export interface CollectionDetailBundle {
  collection: CollectionRow;
  owner: CollectionOwnerSummary | null;
  items: CollectionItemHydrated[];
}

export interface PaginatedCollectionsResult {
  collections: CollectionWithMeta[];
  totalCount: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface CreateCollectionInput {
  title: string;
  slug?: string;
  description?: string | null;
  visibility?: VisibilityType;
}

export interface UpdateCollectionInput {
  title?: string;
  slug?: string;
  description?: string | null;
  visibility?: VisibilityType;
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

export function slugifyCollectionTitle(title: string): string {
  const ascii = (title || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 90);
  if (ascii.length >= 2 && COLLECTION_SLUG_REGEX.test(ascii)) {
    return ascii;
  }
  return `collection-${Math.random().toString(36).slice(2, 8)}`;
}

export function validateCollectionTitle(raw: string): string {
  if (typeof raw !== 'string') {
    throw new Error('Collection title must be text.');
  }
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_COLLECTION_TITLE_LENGTH) {
    throw new Error(`Collection title must be between 1 and ${MAX_COLLECTION_TITLE_LENGTH} characters.`);
  }
  return trimmed;
}

export function normalizeCollectionSlug(raw: string): string {
  const normalized = (raw || '').trim().toLowerCase();
  if (!COLLECTION_SLUG_REGEX.test(normalized)) {
    throw new Error(
      'Collection slug must be 2–99 characters, start with a lowercase letter or number, and contain only lowercase letters, numbers, underscores, or hyphens.'
    );
  }
  return normalized;
}

export function validateCollectionDescription(raw?: string | null): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new Error('Collection description must be text.');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_COLLECTION_DESCRIPTION_LENGTH) {
    throw new Error(
      `Collection description cannot exceed ${MAX_COLLECTION_DESCRIPTION_LENGTH} characters.`
    );
  }
  return trimmed;
}

export function validateCollectionVisibility(raw?: string): VisibilityType {
  const val = raw === undefined ? 'public' : raw;
  if (!VALID_VISIBILITIES.has(val as VisibilityType)) {
    throw new Error('Collection visibility must be either public or private.');
  }
  return val as VisibilityType;
}

export function validateCollectionItemNote(raw?: string | null): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new Error('Collection item note must be text.');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_COLLECTION_ITEM_NOTE_LENGTH) {
    throw new Error(
      `Collection item note cannot exceed ${MAX_COLLECTION_ITEM_NOTE_LENGTH} characters.`
    );
  }
  return trimmed;
}

function escapePostgrestLikePattern(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
    .replace(/[,()]/g, ' ')
    .trim();
}

async function fetchProfilesMap(
  client: SupabaseClient<Database>,
  userIds: string[]
): Promise<Map<string, CollectionOwnerSummary>> {
  const uniqueIds = Array.from(new Set(userIds.filter((id) => UUID_REGEX.test(id))));
  const map = new Map<string, CollectionOwnerSummary>();
  if (uniqueIds.length === 0) return map;

  const { data, error } = await client
    .from('profiles')
    .select('id, username, full_name, avatar_url, is_verified')
    .in('id', uniqueIds);

  if (error) {
    throw new Error(error.message || 'Unable to load collection owners.');
  }
  for (const row of data || []) {
    map.set(row.id, row);
  }
  return map;
}

async function fetchCollectionItemCountsMap(
  client: SupabaseClient<Database>,
  collectionIds: string[]
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (collectionIds.length === 0) return counts;

  const { data, error } = await client
    .from('collection_items')
    .select('collection_id')
    .in('collection_id', collectionIds);

  if (error) {
    throw new Error(error.message || 'Unable to count collection items.');
  }

  for (const row of data || []) {
    counts.set(row.collection_id, (counts.get(row.collection_id) ?? 0) + 1);
  }
  return counts;
}

export async function createCollection(
  input: CreateCollectionInput,
  clientOverride?: SupabaseClient<Database>
): Promise<CollectionWithMeta> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const title = validateCollectionTitle(input.title);
  const slug = input.slug?.trim()
    ? normalizeCollectionSlug(input.slug)
    : slugifyCollectionTitle(title);
  const description = validateCollectionDescription(input.description);
  const visibility = validateCollectionVisibility(input.visibility);

  const { data, error } = await client
    .from('collections')
    .insert({
      owner_id: userId,
      title,
      slug,
      description,
      visibility,
    })
    .select('*')
    .single();

  if (error) {
    if (error.code === '23505') {
      throw new Error(`You already have a collection with slug "${slug}".`);
    }
    if (error.code === '42501') {
      throw new Error('Authentication required to create a collection.');
    }
    throw new Error(error.message || 'Unable to create collection.');
  }

  const ownerMap = await fetchProfilesMap(client, [data.owner_id]);
  return {
    ...data,
    owner: ownerMap.get(data.owner_id) ?? null,
    itemsCount: 0,
  };
}

export async function updateCollection(
  collectionId: string,
  updates: UpdateCollectionInput,
  clientOverride?: SupabaseClient<Database>
): Promise<CollectionRow> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const id = assertValidUuid(collectionId, 'collectionId');

  const safePatch: Database['public']['Tables']['collections']['Update'] = {};
  if (updates.title !== undefined) {
    safePatch.title = validateCollectionTitle(updates.title);
  }
  if (updates.slug !== undefined) {
    safePatch.slug = normalizeCollectionSlug(updates.slug);
  }
  if (updates.description !== undefined) {
    safePatch.description = validateCollectionDescription(updates.description);
  }
  if (updates.visibility !== undefined) {
    safePatch.visibility = validateCollectionVisibility(updates.visibility);
  }

  if (Object.keys(safePatch).length === 0) {
    throw new Error('No collection fields provided to update.');
  }

  const { data, error } = await client
    .from('collections')
    .update(safePatch)
    .eq('id', id)
    .eq('owner_id', userId)
    .select('*')
    .maybeSingle();

  if (error) {
    if (error.code === '23505') {
      throw new Error('You already have another collection using this slug.');
    }
    if (error.code === '42501') {
      throw new Error('You do not have permission to edit this collection.');
    }
    throw new Error(error.message || 'Unable to update collection.');
  }
  if (!data) {
    throw new Error('Collection not found or you do not have permission to edit it.');
  }

  return data;
}

export async function deleteCollection(
  collectionId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<{ deleted: true; collectionId: string }> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const id = assertValidUuid(collectionId, 'collectionId');

  const { data, error } = await client
    .from('collections')
    .delete()
    .eq('id', id)
    .eq('owner_id', userId)
    .select('id')
    .maybeSingle();

  if (error) {
    if (error.code === '42501') {
      throw new Error('You do not have permission to delete this collection.');
    }
    throw new Error(error.message || 'Unable to delete collection.');
  }
  if (!data) {
    throw new Error('Collection not found or you do not have permission to delete it.');
  }

  return { deleted: true, collectionId: data.id };
}

export async function getPublicCollections(
  options?: { search?: string; limit?: number; offset?: number },
  clientOverride?: SupabaseClient<Database>
): Promise<PaginatedCollectionsResult> {
  const client = resolveClient(clientOverride);
  const { limit, offset } = normalizePagination(options, 12, 50);

  let query = client
    .from('collections')
    .select('*', { count: 'exact' })
    .eq('visibility', 'public');

  const cleanSearch = options?.search ? escapePostgrestLikePattern(options.search) : '';
  if (cleanSearch) {
    query = query.or(
      `title.ilike.%${cleanSearch}%,slug.ilike.%${cleanSearch}%,description.ilike.%${cleanSearch}%`
    );
  }

  const { data: rows, count, error } = await query
    .order('updated_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) {
    throw new Error(error.message || 'Unable to load public collections.');
  }

  const list = rows || [];
  const totalCount = count ?? list.length;
  if (list.length === 0) {
    return { collections: [], totalCount, limit, offset, hasMore: false };
  }

  const [ownerMap, itemCountsMap] = await Promise.all([
    fetchProfilesMap(
      client,
      list.map((c) => c.owner_id)
    ),
    fetchCollectionItemCountsMap(
      client,
      list.map((c) => c.id)
    ),
  ]);

  return {
    collections: list.map((c) => ({
      ...c,
      owner: ownerMap.get(c.owner_id) ?? null,
      itemsCount: itemCountsMap.get(c.id) ?? 0,
    })),
    totalCount,
    limit,
    offset,
    hasMore: offset + list.length < totalCount,
  };
}

export async function getUserCollections(
  options?: {
    ownerId?: string;
    username?: string;
    visibility?: VisibilityType;
    limit?: number;
    offset?: number;
  },
  clientOverride?: SupabaseClient<Database>
): Promise<PaginatedCollectionsResult> {
  const client = resolveClient(clientOverride);
  const viewerId = await getOptionalAuthenticatedUserId(client);
  const { limit, offset } = normalizePagination(options, 24, 50);

  let targetOwnerId = options?.ownerId ? assertValidUuid(options.ownerId, 'ownerId') : '';
  if (!targetOwnerId && options?.username) {
    const normalizedUsername = decodeURIComponent(options.username).trim().toLowerCase();
    if (!normalizedUsername) {
      return { collections: [], totalCount: 0, limit, offset, hasMore: false };
    }
    const { data: prof, error: profErr } = await client
      .from('profiles')
      .select('id')
      .eq('username', normalizedUsername)
      .maybeSingle();
    if (profErr) throw new Error(profErr.message || 'Unable to inspect user profile.');
    if (!prof) {
      return { collections: [], totalCount: 0, limit, offset, hasMore: false };
    }
    targetOwnerId = prof.id;
  }

  if (!targetOwnerId) {
    if (!viewerId) {
      throw new Error('Authentication required.');
    }
    targetOwnerId = viewerId;
  }

  const isOwner = Boolean(viewerId && viewerId === targetOwnerId);

  let query = client
    .from('collections')
    .select('*', { count: 'exact' })
    .eq('owner_id', targetOwnerId);

  // Enforce public-only filter defensively whenever viewer is not the owner
  if (!isOwner) {
    query = query.eq('visibility', 'public');
  } else if (options?.visibility !== undefined) {
    query = query.eq('visibility', validateCollectionVisibility(options.visibility));
  }

  const { data: rows, count, error } = await query
    .order('updated_at', { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) {
    throw new Error(error.message || 'Unable to load user collections.');
  }

  const list = rows || [];
  const totalCount = count ?? list.length;
  if (list.length === 0) {
    return { collections: [], totalCount, limit, offset, hasMore: false };
  }

  const [ownerMap, itemCountsMap] = await Promise.all([
    fetchProfilesMap(client, [targetOwnerId]),
    fetchCollectionItemCountsMap(
      client,
      list.map((c) => c.id)
    ),
  ]);

  return {
    collections: list.map((c) => ({
      ...c,
      owner: ownerMap.get(c.owner_id) ?? null,
      itemsCount: itemCountsMap.get(c.id) ?? 0,
    })),
    totalCount,
    limit,
    offset,
    hasMore: offset + list.length < totalCount,
  };
}

async function hydrateCollectionBundle(
  client: SupabaseClient<Database>,
  collection: CollectionRow,
  viewerId: string | null
): Promise<CollectionDetailBundle | null> {
  if (collection.visibility === 'private' && collection.owner_id !== viewerId) {
    return null;
  }

  const [ownerMap, { data: itemRows, error: itemsErr }] = await Promise.all([
    fetchProfilesMap(client, [collection.owner_id]),
    client
      .from('collection_items')
      .select('*')
      .eq('collection_id', collection.id)
      .order('position', { ascending: true })
      .order('created_at', { ascending: false }),
  ]);

  if (itemsErr) {
    throw new Error(itemsErr.message || 'Unable to load collection items.');
  }

  const items = itemRows || [];
  const repoIds = Array.from(
    new Set(items.map((item) => item.repository_id).filter((id): id is string => Boolean(id)))
  );

  const repoMap = new Map<string, RepositoryRow>();
  let repoOwnerMap = new Map<string, CollectionOwnerSummary>();

  if (repoIds.length > 0) {
    const { data: repos, error: reposErr } = await client
      .from('repositories')
      .select('*')
      .in('id', repoIds);

    if (reposErr) {
      throw new Error(reposErr.message || 'Unable to load repositories in collection.');
    }

    const accessibleRepos = (repos || []).filter(
      (r) => r.visibility === 'public' || (viewerId !== null && r.owner_id === viewerId)
    );
    for (const r of accessibleRepos) {
      repoMap.set(r.id, r);
    }

    repoOwnerMap = await fetchProfilesMap(
      client,
      accessibleRepos.map((r) => r.owner_id)
    );
  }

  const hydratedItems: CollectionItemHydrated[] = items.map((item) => {
    const repo = item.repository_id ? repoMap.get(item.repository_id) ?? null : null;
    return {
      ...item,
      repository: repo,
      repositoryOwner: repo ? repoOwnerMap.get(repo.owner_id) ?? null : null,
    };
  });

  return {
    collection,
    owner: ownerMap.get(collection.owner_id) ?? null,
    items: hydratedItems,
  };
}

export async function getCollectionByOwnerAndSlug(
  params: { username: string; slug: string },
  clientOverride?: SupabaseClient<Database>
): Promise<CollectionDetailBundle | null> {
  const client = resolveClient(clientOverride);
  const viewerId = await getOptionalAuthenticatedUserId(client);
  const normalizedUsername = decodeURIComponent(params.username || '').trim().toLowerCase();
  if (!normalizedUsername) return null;
  const normalizedSlug = normalizeCollectionSlug(params.slug);

  const { data: ownerProf, error: profErr } = await client
    .from('profiles')
    .select('id')
    .eq('username', normalizedUsername)
    .maybeSingle();

  if (profErr) throw new Error(profErr.message || 'Unable to verify collection owner.');
  if (!ownerProf) return null;

  const { data: collection, error: colErr } = await client
    .from('collections')
    .select('*')
    .eq('owner_id', ownerProf.id)
    .eq('slug', normalizedSlug)
    .maybeSingle();

  if (colErr) throw new Error(colErr.message || 'Unable to load collection.');
  if (!collection) return null;

  return hydrateCollectionBundle(client, collection, viewerId);
}

export async function getCollectionById(
  collectionId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<CollectionDetailBundle | null> {
  const client = resolveClient(clientOverride);
  const viewerId = await getOptionalAuthenticatedUserId(client);
  const id = assertValidUuid(collectionId, 'collectionId');

  const { data: collection, error } = await client
    .from('collections')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error) throw new Error(error.message || 'Unable to load collection.');
  if (!collection) return null;

  return hydrateCollectionBundle(client, collection, viewerId);
}

export async function addRepositoryToCollection(
  input: {
    collectionId: string;
    repositoryId: string;
    note?: string | null;
  },
  clientOverride?: SupabaseClient<Database>
): Promise<{ item: CollectionItemRow; alreadyExists: boolean }> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const collectionId = assertValidUuid(input.collectionId, 'collectionId');
  const repositoryId = assertValidUuid(input.repositoryId, 'repositoryId');
  const note = validateCollectionItemNote(input.note);

  const [{ data: collection, error: colErr }, { data: repo, error: repoErr }] = await Promise.all([
    client.from('collections').select('*').eq('id', collectionId).maybeSingle(),
    client.from('repositories').select('id, owner_id, repo_type, visibility').eq('id', repositoryId).maybeSingle(),
  ]);

  if (colErr) throw new Error(colErr.message || 'Unable to verify target collection.');
  if (!collection || collection.owner_id !== userId) {
    throw new Error('Collection not found or you do not have permission to add items to it.');
  }

  if (repoErr) throw new Error(repoErr.message || 'Unable to verify target repository.');
  if (!repo) {
    throw new Error('Repository not found or you do not have permission to access it.');
  }
  if (repo.visibility === 'private' && repo.owner_id !== userId) {
    throw new Error('You do not have permission to add another user’s private repository.');
  }
  if (collection.visibility === 'public' && repo.visibility === 'private') {
    throw new Error('Cannot add a private repository to a public collection.');
  }

  const { data: existingItems, error: listErr } = await client
    .from('collection_items')
    .select('*')
    .eq('collection_id', collectionId);

  if (listErr) {
    throw new Error(listErr.message || 'Unable to check existing collection items.');
  }

  const duplicate = (existingItems || []).find((item) => item.repository_id === repositoryId);
  if (duplicate) {
    return { item: duplicate, alreadyExists: true };
  }

  const maxPos = (existingItems || []).reduce((max, item) => Math.max(max, item.position), -1);

  const { data: inserted, error: insertErr } = await client
    .from('collection_items')
    .insert({
      collection_id: collectionId,
      added_by: userId,
      repository_id: repositoryId,
      hub_resource_id: null,
      item_type: VALID_ITEM_TYPES.has(repo.repo_type) ? repo.repo_type : 'model',
      note,
      position: maxPos + 1,
    })
    .select('*')
    .single();

  if (insertErr) {
    if (insertErr.code === '23505') {
      const { data: existing } = await client
        .from('collection_items')
        .select('*')
        .eq('collection_id', collectionId)
        .eq('repository_id', repositoryId)
        .maybeSingle();
      if (existing) {
        return { item: existing, alreadyExists: true };
      }
    }
    if (insertErr.code === '42501') {
      throw new Error('You do not have permission to modify this collection.');
    }
    throw new Error(insertErr.message || 'Unable to add repository to collection.');
  }

  return { item: inserted, alreadyExists: false };
}

export async function updateCollectionItemNote(
  itemId: string,
  note: string | null,
  clientOverride?: SupabaseClient<Database>
): Promise<CollectionItemRow> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const id = assertValidUuid(itemId, 'itemId');
  const cleanNote = validateCollectionItemNote(note);

  const { data: existingItem, error: fetchErr } = await client
    .from('collection_items')
    .select('id, collection_id')
    .eq('id', id)
    .maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message || 'Unable to verify collection item.');
  if (!existingItem) {
    throw new Error('Collection item not found or you do not have permission to edit it.');
  }

  const { data: collection } = await client
    .from('collections')
    .select('id, owner_id')
    .eq('id', existingItem.collection_id)
    .maybeSingle();

  if (!collection || collection.owner_id !== userId) {
    throw new Error('You do not have permission to edit items in this collection.');
  }

  const { data: updated, error: updateErr } = await client
    .from('collection_items')
    .update({ note: cleanNote })
    .eq('id', id)
    .select('*')
    .maybeSingle();

  if (updateErr) throw new Error(updateErr.message || 'Unable to update item note.');
  if (!updated) {
    throw new Error('Collection item not found.');
  }

  return updated;
}

export async function removeCollectionItem(
  itemId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<{ deleted: true; itemId: string }> {
  const client = resolveClient(clientOverride);
  const userId = await requireAuthenticatedUserId(client);
  const id = assertValidUuid(itemId, 'itemId');

  const { data: existingItem, error: fetchErr } = await client
    .from('collection_items')
    .select('id, collection_id')
    .eq('id', id)
    .maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message || 'Unable to verify collection item.');
  if (!existingItem) {
    throw new Error('Collection item not found or you do not have permission to remove it.');
  }

  const { data: collection } = await client
    .from('collections')
    .select('id, owner_id')
    .eq('id', existingItem.collection_id)
    .maybeSingle();

  if (!collection || collection.owner_id !== userId) {
    throw new Error('You do not have permission to remove items from this collection.');
  }

  const { data: deleted, error: deleteErr } = await client
    .from('collection_items')
    .delete()
    .eq('id', id)
    .select('id')
    .maybeSingle();

  if (deleteErr) throw new Error(deleteErr.message || 'Unable to remove collection item.');
  if (!deleted) {
    throw new Error('Collection item not found or could not be removed.');
  }

  return { deleted: true, itemId: deleted.id };
}

export async function getUserCollectionsForRepository(
  repositoryId: string,
  clientOverride?: SupabaseClient<Database>
): Promise<Array<{ collection: CollectionRow; itemId: string | null }>> {
  const client = resolveClient(clientOverride);
  const userId = await getOptionalAuthenticatedUserId(client);
  if (!userId) return [];
  const repoId = assertValidUuid(repositoryId, 'repositoryId');

  const { data: collections, error: colsErr } = await client
    .from('collections')
    .select('*')
    .eq('owner_id', userId)
    .order('updated_at', { ascending: false })
    .limit(50);

  if (colsErr) throw new Error(colsErr.message || 'Unable to load your collections.');
  const list = collections || [];
  if (list.length === 0) return [];

  const { data: items, error: itemsErr } = await client
    .from('collection_items')
    .select('id, collection_id')
    .eq('repository_id', repoId)
    .in(
      'collection_id',
      list.map((c) => c.id)
    );

  if (itemsErr) throw new Error(itemsErr.message || 'Unable to check collection memberships.');

  const itemByCol = new Map<string, string>();
  for (const item of items || []) {
    itemByCol.set(item.collection_id, item.id);
  }

  return list.map((collection) => ({
    collection,
    itemId: itemByCol.get(collection.id) ?? null,
  }));
}
