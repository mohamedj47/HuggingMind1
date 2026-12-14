import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  BookmarkRow,
  CollectionItemRow,
  CollectionRow,
  CommentRow,
  Database,
  LikeRow,
  NotificationRow,
  ProfileRow,
  RepositoryRow,
} from '../types/database';
import {
  addRepositoryToCollection,
  createCollection,
  deleteCollection,
  getCollectionByOwnerAndSlug,
  getPublicCollections,
  getUserCollections,
  getUserCollectionsForRepository,
  removeCollectionItem,
  updateCollection,
  updateCollectionItemNote,
} from '../services/collectionService';
import {
  bookmarkHubResource,
  bookmarkRepository,
  createComment,
  deleteComment,
  getCommentReplies,
  getRepositoryBookmarkStatus,
  getRepositoryCommentCount,
  getRepositoryComments,
  getRepositoryLikeStatus,
  getUserBookmarks,
  likeRepository,
  unbookmarkRepository,
  unlikeRepository,
  updateBookmarkNotes,
  updateComment,
} from '../services/interactionService';
import {
  createNotification,
  deleteNotification,
  getNotifications,
  getSafeNotificationLink,
  getUnreadNotificationsCount,
  markAllNotificationsRead,
  markNotificationRead,
  notifyCommentCreated,
  notifyRepositoryLiked,
  notifyUserFollowed,
} from '../services/notificationService';
import { getPublicRepositories } from '../services/repositoryService';
import { extractCollectionRoute, extractRepositoryRoute } from '../utils/repoRoutes';

let idCounter = 1;
function nextUuid(): string {
  const hex = (idCounter++).toString(16).padStart(12, '0');
  return `11111111-1111-4111-8111-${hex}`;
}

interface MockDbState {
  profiles: ProfileRow[];
  repositories: RepositoryRow[];
  likes: LikeRow[];
  comments: CommentRow[];
  bookmarks: BookmarkRow[];
  collections: CollectionRow[];
  collection_items: CollectionItemRow[];
  notifications: NotificationRow[];
}

function createStatefulMockClient(
  db: MockDbState,
  currentUserId: string | null,
  options?: { isServiceRole?: boolean; role?: 'user' | 'moderator' | 'admin' }
): SupabaseClient<Database> {
  type TableName = keyof MockDbState;
  const isServiceRole = Boolean(options?.isServiceRole);
  const currentRole = options?.role ?? 'user';
  const isModOrAdmin = currentRole === 'moderator' || currentRole === 'admin';

  class QueryBuilder {
    private table: TableName;
    private filters: Array<(row: Record<string, unknown>) => boolean> = [];
    private orderings: Array<{ col: string; ascending: boolean }> = [];
    private rangeBounds: { from: number; to: number } | null = null;
    private limitVal: number | null = null;
    private mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
    private payload: unknown = null;
    private wantSingle: 'single' | 'maybeSingle' | null = null;
    private countMode = false;
    private headOnly = false;

    constructor(table: TableName) {
      this.table = table;
    }

    select(_cols?: string, opts?: { count?: 'exact'; head?: boolean }) {
      if (opts?.count === 'exact') this.countMode = true;
      if (opts?.head) this.headOnly = true;
      return this;
    }

    insert(rows: unknown) {
      this.mode = 'insert';
      this.payload = Array.isArray(rows) ? rows : [rows];
      return this;
    }

    update(patch: Record<string, unknown>) {
      this.mode = 'update';
      this.payload = patch;
      return this;
    }

    delete() {
      this.mode = 'delete';
      return this;
    }

    eq(col: string, val: unknown) {
      this.filters.push((row) => row[col] === val);
      return this;
    }

    is(col: string, val: unknown) {
      this.filters.push((row) => row[col] === val);
      return this;
    }

    not(col: string, op: string, val: unknown) {
      if (op === 'is' && val === null) {
        this.filters.push((row) => row[col] !== null && row[col] !== undefined);
      }
      return this;
    }

    in(col: string, vals: unknown[]) {
      const set = new Set(vals);
      this.filters.push((row) => set.has(row[col]));
      return this;
    }

    ilike(col: string, pattern: string) {
      const clean = pattern.replace(/%/g, '').toLowerCase();
      this.filters.push((row) => String(row[col] ?? '').toLowerCase().includes(clean));
      return this;
    }

    or(expr: string) {
      const parts = expr.split(',');
      this.filters.push((row) =>
        parts.some((part) => {
          const [col, op, ...rest] = part.split('.');
          if (op === 'ilike') {
            const needle = rest.join('.').replace(/%/g, '').toLowerCase();
            return String(row[col] ?? '').toLowerCase().includes(needle);
          }
          return false;
        })
      );
      return this;
    }

    order(col: string, opts?: { ascending?: boolean }) {
      this.orderings.push({ col, ascending: opts?.ascending !== false });
      return this;
    }

    range(from: number, to: number) {
      this.rangeBounds = { from, to };
      return this;
    }

    limit(n: number) {
      this.limitVal = n;
      return this;
    }

    single() {
      this.wantSingle = 'single';
      return this.execute();
    }

    maybeSingle() {
      this.wantSingle = 'maybeSingle';
      return this.execute();
    }

    then<TResult1 = unknown, TResult2 = never>(
      onfulfilled?: ((value: unknown) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
    ) {
      return this.execute().then(onfulfilled, onrejected);
    }

    private canReadRow(row: Record<string, unknown>): boolean {
      if (this.table === 'repositories') {
        return row.visibility === 'public' || row.owner_id === currentUserId;
      }
      if (this.table === 'collections') {
        return row.visibility === 'public' || row.owner_id === currentUserId;
      }
      if (this.table === 'collection_items') {
        const col = db.collections.find((c) => c.id === row.collection_id);
        return Boolean(col && (col.visibility === 'public' || col.owner_id === currentUserId));
      }
      if (this.table === 'bookmarks') {
        return row.user_id === currentUserId;
      }
      if (this.table === 'notifications') {
        return row.recipient_id === currentUserId;
      }
      if (this.table === 'comments') {
        const repo = db.repositories.find((r) => r.id === row.repository_id);
        const repoVisible = Boolean(
          repo &&
            ((repo.visibility === 'public' && !repo.is_hidden) ||
              repo.owner_id === currentUserId ||
              isServiceRole ||
              isModOrAdmin)
        );
        if (!repoVisible) return false;
        return (
          !row.is_hidden ||
          row.author_id === currentUserId ||
          isServiceRole ||
          isModOrAdmin
        );
      }
      return true;
    }

    private async execute(): Promise<{
      data: unknown;
      count: number | null;
      error: { message: string; code?: string } | null;
    }> {
      const nowIso = new Date().toISOString();
      const rows = db[this.table] as unknown as Array<Record<string, unknown>>;

      if (this.mode === 'insert') {
        if (!currentUserId) {
          return { data: null, count: null, error: { message: 'RLS denied', code: '42501' } };
        }
        const inserted: Array<Record<string, unknown>> = [];
        for (const raw of this.payload as Array<Record<string, unknown>>) {
          if (this.table === 'likes') {
            const dupe = db.likes.find(
              (l) =>
                l.user_id === raw.user_id &&
                l.target_type === raw.target_type &&
                l.target_id === raw.target_id
            );
            if (dupe) {
              return { data: null, count: null, error: { message: 'duplicate', code: '23505' } };
            }
            const repo = db.repositories.find((r) => r.id === raw.repository_id);
            if (repo) repo.likes_count += 1;
          }

          if (this.table === 'bookmarks') {
            const dupe = db.bookmarks.find((b) =>
              raw.repository_id
                ? b.user_id === raw.user_id && b.repository_id === raw.repository_id
                : b.user_id === raw.user_id &&
                  b.resource_type === raw.resource_type &&
                  b.hub_resource_id === raw.hub_resource_id
            );
            if (dupe) {
              return { data: null, count: null, error: { message: 'duplicate', code: '23505' } };
            }
          }

          if (this.table === 'collections') {
            const dupe = db.collections.find(
              (c) => c.owner_id === raw.owner_id && c.slug === raw.slug
            );
            if (dupe) {
              return { data: null, count: null, error: { message: 'duplicate', code: '23505' } };
            }
          }

          if (this.table === 'collection_items') {
            const dupe = db.collection_items.find(
              (ci) =>
                ci.collection_id === raw.collection_id &&
                raw.repository_id &&
                ci.repository_id === raw.repository_id
            );
            if (dupe) {
              return { data: null, count: null, error: { message: 'duplicate', code: '23505' } };
            }
          }

          if (this.table === 'comments' && raw.parent_id) {
            // Simulate Postgres depth <= 3 trigger
            let depth = 0;
            let cursor: unknown = raw.parent_id;
            while (cursor) {
              depth += 1;
              if (depth > 3) {
                return {
                  data: null,
                  count: null,
                  error: {
                    message: 'Comment reply nesting exceeds maximum allowed depth (3 levels).',
                    code: '22023',
                  },
                };
              }
              const p = db.comments.find((c) => c.id === cursor);
              cursor = p ? p.parent_id : null;
            }
          }

          if (this.table === 'notifications') {
            if (raw.actor_id === raw.recipient_id) {
              return { data: null, count: null, error: { message: 'RLS denied', code: '42501' } };
            }
          }

          const effectiveRaw =
            this.table === 'comments' && !isServiceRole && !isModOrAdmin
              ? { ...raw, is_hidden: false }
              : raw;

          const record: Record<string, unknown> = {
            id: nextUuid(),
            created_at: nowIso,
            updated_at: nowIso,
            is_edited: false,
            ...(this.table === 'comments' ? { is_hidden: false } : {}),
            is_read: false,
            read_at: null,
            metadata: {},
            ...effectiveRaw,
          };
          rows.push(record);
          inserted.push(record);
        }

        const out =
          this.wantSingle === 'single' || this.wantSingle === 'maybeSingle'
            ? inserted[0] ?? null
            : inserted;
        return { data: out, count: null, error: null };
      }

      if (this.mode === 'update') {
        if (!currentUserId && !isServiceRole) {
          return { data: null, count: null, error: { message: 'RLS denied', code: '42501' } };
        }
        const patch = this.payload as Record<string, unknown>;
        const matched = rows.filter((row) => {
          if (!this.filters.every((fn) => fn(row))) return false;
          if (this.table === 'comments') {
            return isServiceRole || row.author_id === currentUserId;
          }
          if (this.table === 'bookmarks') return isServiceRole || row.user_id === currentUserId;
          if (this.table === 'collections') return isServiceRole || row.owner_id === currentUserId;
          if (this.table === 'notifications') return isServiceRole || row.recipient_id === currentUserId;
          return true;
        });

        for (const row of matched) {
          if (this.table === 'comments') {
            const nextHidden =
              patch.is_hidden !== undefined ? Boolean(patch.is_hidden) : Boolean(row.is_hidden);
            const prevHidden = Boolean(row.is_hidden);
            if (!isServiceRole && !isModOrAdmin && nextHidden !== prevHidden) {
              return {
                data: null,
                count: null,
                error: {
                  message: 'Only moderators may change comment moderation visibility.',
                  code: '42501',
                },
              };
            }
          }
          Object.assign(row, patch, { updated_at: nowIso });
        }

        const out =
          this.wantSingle === 'single' || this.wantSingle === 'maybeSingle'
            ? matched[0] ?? null
            : matched;
        return { data: out, count: null, error: null };
      }

      if (this.mode === 'delete') {
        if (!currentUserId) {
          return { data: null, count: null, error: { message: 'RLS denied', code: '42501' } };
        }
        const removed: Array<Record<string, unknown>> = [];
        for (let i = rows.length - 1; i >= 0; i--) {
          const row = rows[i];
          if (!this.filters.every((fn) => fn(row))) continue;

          let allowed = true;
          if (this.table === 'comments') {
            const repo = db.repositories.find((r) => r.id === row.repository_id);
            allowed = row.author_id === currentUserId || repo?.owner_id === currentUserId;
          } else if (this.table === 'likes' || this.table === 'bookmarks') {
            allowed = row.user_id === currentUserId;
          } else if (this.table === 'collections') {
            allowed = row.owner_id === currentUserId;
          } else if (this.table === 'collection_items') {
            const col = db.collections.find((c) => c.id === row.collection_id);
            allowed = col?.owner_id === currentUserId;
          } else if (this.table === 'notifications') {
            allowed = row.recipient_id === currentUserId;
          }
          if (!allowed) continue;

          rows.splice(i, 1);
          removed.push(row);

          if (this.table === 'likes' && row.repository_id) {
            const repo = db.repositories.find((r) => r.id === row.repository_id);
            if (repo) repo.likes_count = Math.max(0, repo.likes_count - 1);
          }
          if (this.table === 'collections') {
            for (let j = db.collection_items.length - 1; j >= 0; j--) {
              if (db.collection_items[j].collection_id === row.id) {
                db.collection_items.splice(j, 1);
              }
            }
          }
        }

        const out =
          this.wantSingle === 'single' || this.wantSingle === 'maybeSingle'
            ? removed[0] ?? null
            : removed;
        return { data: out, count: null, error: null };
      }

      // SELECT mode
      let result = rows.filter(
        (row) => this.canReadRow(row) && this.filters.every((fn) => fn(row))
      );

      if (this.orderings.length > 0) {
        result = [...result].sort((a, b) => {
          for (const ord of this.orderings) {
            const av = a[ord.col];
            const bv = b[ord.col];
            if (av === bv) continue;
            const cmp =
              typeof av === 'number' && typeof bv === 'number'
                ? av - bv
                : String(av ?? '').localeCompare(String(bv ?? ''));
            return ord.ascending ? cmp : -cmp;
          }
          return 0;
        });
      }

      const totalCount = result.length;
      if (this.rangeBounds) {
        result = result.slice(this.rangeBounds.from, this.rangeBounds.to + 1);
      } else if (this.limitVal !== null) {
        result = result.slice(0, this.limitVal);
      }

      if (this.headOnly) {
        return { data: null, count: totalCount, error: null };
      }
      if (this.wantSingle === 'single') {
        if (!result[0]) return { data: null, count: null, error: { message: 'Not found', code: 'PGRST116' } };
        return { data: result[0], count: this.countMode ? totalCount : null, error: null };
      }
      if (this.wantSingle === 'maybeSingle') {
        return { data: result[0] ?? null, count: this.countMode ? totalCount : null, error: null };
      }
      return { data: result, count: this.countMode ? totalCount : null, error: null };
    }
  }

  return {
    auth: {
      getUser: async () => ({
        data: { user: currentUserId ? { id: currentUserId } : null },
        error: null,
      }),
    },
    from: (table: string) => new QueryBuilder(table as TableName),
  } as unknown as SupabaseClient<Database>;
}

async function run() {
  const aliceId = nextUuid();
  const bobId = nextUuid();
  const carolId = nextUuid();

  const aliceModelId = nextUuid();
  const alicePrivateDatasetId = nextUuid();
  const bobSpaceId = nextUuid();

  const db: MockDbState = {
    profiles: [
      {
        id: aliceId,
        username: 'alice',
        full_name: 'Alice Researcher',
        avatar_url: null,
        cover_url: null,
        bio: 'AI Researcher',
        location: null,
        website: null,
        social_links: {},
        is_verified: true,
        created_at: '2026-11-01T00:00:00Z',
        updated_at: '2026-11-01T00:00:00Z',
      },
      {
        id: bobId,
        username: 'bob',
        full_name: 'Bob Builder',
        avatar_url: null,
        cover_url: null,
        bio: null,
        location: null,
        website: null,
        social_links: {},
        is_verified: false,
        created_at: '2026-11-02T00:00:00Z',
        updated_at: '2026-11-02T00:00:00Z',
      },
      {
        id: carolId,
        username: 'carol',
        full_name: 'Carol Reviewer',
        avatar_url: null,
        cover_url: null,
        bio: null,
        location: null,
        website: null,
        social_links: {},
        is_verified: false,
        created_at: '2026-11-03T00:00:00Z',
        updated_at: '2026-11-03T00:00:00Z',
      },
    ],
    repositories: [
      {
        id: aliceModelId,
        owner_id: aliceId,
        name: 'Arabic Llama 8B',
        slug: 'arabic-llama-8b',
        repo_type: 'model',
        visibility: 'public',
        description: 'Open Arabic instruction model',
        task: 'text-generation',
        library: 'transformers',
        sdk: null,
        tags: ['arabic', 'llm'],
        license: 'apache-2.0',
        likes_count: 5,
        downloads_count: 100,
        default_branch: 'main',
        created_at: '2026-11-10T00:00:00Z',
        updated_at: '2026-11-15T00:00:00Z',
      },
      {
        id: alicePrivateDatasetId,
        owner_id: aliceId,
        name: 'Private Internal Corpus',
        slug: 'private-corpus',
        repo_type: 'dataset',
        visibility: 'private',
        description: 'Internal dataset',
        task: null,
        library: 'parquet',
        sdk: null,
        tags: [],
        license: null,
        likes_count: 0,
        downloads_count: 0,
        default_branch: 'main',
        created_at: '2026-11-11T00:00:00Z',
        updated_at: '2026-11-12T00:00:00Z',
      },
      {
        id: bobSpaceId,
        owner_id: bobId,
        name: 'Prompt Arena Space',
        slug: 'prompt-arena',
        repo_type: 'space',
        visibility: 'public',
        description: 'Interactive evaluation demo',
        task: null,
        library: null,
        sdk: 'gradio',
        tags: ['arena'],
        license: 'mit',
        likes_count: 12,
        downloads_count: 40,
        default_branch: 'main',
        created_at: '2026-11-12T00:00:00Z',
        updated_at: '2026-11-20T00:00:00Z',
      },
    ],
    likes: [],
    comments: [],
    bookmarks: [],
    collections: [],
    collection_items: [],
    notifications: [],
  };

  const guestClient = createStatefulMockClient(db, null);
  const aliceClient = createStatefulMockClient(db, aliceId);
  const bobClient = createStatefulMockClient(db, bobId);
  const carolClient = createStatefulMockClient(db, carolId);

  // -------------------------------------------------------------------------
  // 1. Comments CRUD + Nesting Depth <= 3 + Reject 4th Level + Permissions + Pagination
  // -------------------------------------------------------------------------
  const topComment = await createComment(
    aliceModelId,
    '<script>alert("xss")</script> Great benchmark!',
    null,
    bobClient
  );
  assert.equal(topComment.author_id, bobId);
  assert.equal(topComment.body, '<script>alert("xss")</script> Great benchmark!');

  const replyL1 = await createComment(aliceModelId, 'Thanks Bob! (Level 1)', topComment.id, aliceClient);
  const replyL2 = await createComment(aliceModelId, 'Follow-up question (Level 2)', replyL1.id, bobClient);
  const replyL3 = await createComment(aliceModelId, 'Clarification answer (Level 3)', replyL2.id, carolClient);

  await assert.rejects(
    () => createComment(aliceModelId, 'Too deep! (Level 4)', replyL3.id, bobClient),
    /exceeds maximum allowed depth \(3 levels\)/i
  );

  // Guest cannot post comment, but can read
  await assert.rejects(() => createComment(aliceModelId, 'Anon', null, guestClient), /Authentication required/i);
  const guestRead = await getRepositoryComments(aliceModelId, { limit: 10 }, guestClient);
  assert.equal(guestRead.comments.length, 1);

  // Edit comment sets is_edited = true; non-author cannot edit
  await assert.rejects(() => updateComment(topComment.id, 'Hacked', carolClient), /permission/i);
  const edited = await updateComment(topComment.id, 'Updated benchmark review!', bobClient);
  assert.equal(edited.is_edited, true);
  assert.equal(edited.body, 'Updated benchmark review!');

  // Non-author & non-repo-owner cannot delete; repo owner CAN delete Bob's comment
  await assert.rejects(() => deleteComment(replyL2.id, carolClient), /permission/i);
  const delL3 = await deleteComment(replyL3.id, carolClient);
  assert.equal(delL3.deleted, true);
  const delByOwner = await deleteComment(replyL2.id, aliceClient); // Alice owns repository
  assert.equal(delByOwner.deleted, true);

  // Cross-repo parent comment rejection
  await assert.rejects(
    () => createComment(bobSpaceId, 'Wrong repo parent', topComment.id, bobClient),
    /different repository/i
  );

  // Pagination & count
  await createComment(aliceModelId, 'Second top comment', null, carolClient);
  const page1 = await getRepositoryComments(aliceModelId, { limit: 1, offset: 0 }, guestClient);
  assert.equal(page1.comments.length, 1);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.totalCount, 2);
  const totalCount = await getRepositoryCommentCount(aliceModelId, guestClient);
  assert.equal(totalCount, 3); // topComment, replyL1, secondTopComment
  const repliesRes = await getCommentReplies(topComment.id, { limit: 5 }, guestClient);
  assert.equal(repliesRes.comments.length, 1);

  // Comment moderation guard: normal user/author cannot alter is_hidden, while body edits & replies keep working
  const serviceClient = createStatefulMockClient(db, null, { isServiceRole: true, role: 'admin' });
  const modHideRes = await serviceClient
    .from('comments')
    .update({ is_hidden: true })
    .eq('id', topComment.id)
    .select('*')
    .single();
  assert.equal(modHideRes.error, null);
  assert.equal(modHideRes.data?.is_hidden, true);

  // Guest no longer sees hidden topComment
  const guestVisibleTop = await getRepositoryComments(aliceModelId, { limit: 10 }, guestClient);
  assert.equal(guestVisibleTop.comments.some((c) => c.id === topComment.id), false);

  // Author (Bob) cannot unhide his own hidden comment via PostgREST update
  const authorUnhideAttempt = await bobClient
    .from('comments')
    .update({ is_hidden: false })
    .eq('id', topComment.id)
    .select('*')
    .maybeSingle();
  assert.equal(authorUnhideAttempt.error?.code, '42501');
  assert.equal(db.comments.find((c) => c.id === topComment.id)?.is_hidden, true);

  // Other regular user (Carol) cannot unhide or hide Bob's comment (0 rows matched via RLS)
  const otherUserUnhideAttempt = await carolClient
    .from('comments')
    .update({ is_hidden: false })
    .eq('id', topComment.id)
    .select('*')
    .maybeSingle();
  assert.equal(otherUserUnhideAttempt.data, null);
  assert.equal(db.comments.find((c) => c.id === topComment.id)?.is_hidden, true);

  // Author (Bob) CAN still edit his comment text without altering is_hidden
  const bobEditWhileHidden = await updateComment(
    topComment.id,
    'Edited content while awaiting mod review',
    bobClient
  );
  assert.equal(bobEditWhileHidden.body, 'Edited content while awaiting mod review');
  assert.equal(bobEditWhileHidden.is_edited, true);
  assert.equal(db.comments.find((c) => c.id === topComment.id)?.is_hidden, true);

  // Trusted moderation path (service_role) restores comment visibility
  const modRestoreRes = await serviceClient
    .from('comments')
    .update({ is_hidden: false })
    .eq('id', topComment.id)
    .select('*')
    .single();
  assert.equal(modRestoreRes.error, null);
  assert.equal(modRestoreRes.data?.is_hidden, false);

  // Author can reply after moderation restore and edit visible comment normally
  const replyAfterRestore = await createComment(aliceModelId, 'Reply after restore', topComment.id, aliceClient);
  assert.equal(replyAfterRestore.is_hidden, false);
  const editedVisibleAgain = await updateComment(topComment.id, 'Updated benchmark review!', bobClient);
  assert.equal(editedVisibleAgain.body, 'Updated benchmark review!');
  // Clean up extra reply so downstream notification count assertions remain exact
  await deleteComment(replyAfterRestore.id, aliceClient);

  console.log('✓ Comments CRUD, 3-level nesting + 4th-level rejection, permissions, is_hidden guard, and pagination verified');

  // -------------------------------------------------------------------------
  // 2. Likes + Notifications (including no self-notify & no duplicates)
  // -------------------------------------------------------------------------
  const likeRes1 = await likeRepository(aliceModelId, bobClient);
  assert.equal(likeRes1.liked, true);
  assert.equal(likeRes1.alreadyLiked, false);
  assert.equal(likeRes1.likesCount, 6);

  // Double-click duplicate like is idempotent
  const likeRes2 = await likeRepository(aliceModelId, bobClient);
  assert.equal(likeRes2.alreadyLiked, true);
  assert.equal(likeRes2.likesCount, 6);

  // Fire like notification twice -> only 1 created (dedupeKey)
  await notifyRepositoryLiked({ repositoryId: aliceModelId, actorId: bobId }, bobClient);
  await notifyRepositoryLiked({ repositoryId: aliceModelId, actorId: bobId }, bobClient);

  // Self-like does NOT create notification
  await likeRepository(aliceModelId, aliceClient);
  await notifyRepositoryLiked({ repositoryId: aliceModelId, actorId: aliceId }, aliceClient);

  // Private repo cannot be liked by non-owner
  await assert.rejects(() => likeRepository(alicePrivateDatasetId, bobClient), /not found|permission/i);

  const unlikeRes = await unlikeRepository(aliceModelId, bobClient);
  assert.equal(unlikeRes.liked, false);
  assert.equal(unlikeRes.likesCount, 6); // Alice's like still counted

  const likeMap = await getRepositoryLikeStatus([aliceModelId, bobSpaceId], aliceClient);
  assert.equal(likeMap[aliceModelId].liked, true);
  console.log('✓ Likes, idempotency, privacy, and like notifications verified');

  // -------------------------------------------------------------------------
  // 3. Bookmarks + Notes + Categorization + Privacy Isolation
  // -------------------------------------------------------------------------
  const bm1 = await bookmarkRepository(aliceModelId, 'Compare latency on T4 GPU', bobClient);
  assert.equal(bm1.bookmarked, true);
  assert.equal(bm1.alreadyBookmarked, false);

  const bmDupe = await bookmarkRepository(aliceModelId, 'Ignored dupe', bobClient);
  assert.equal(bmDupe.alreadyBookmarked, true);

  const bmSpace = await bookmarkRepository(bobSpaceId, 'Gradio example', bobClient);
  assert.equal(bmSpace.bookmarked, true);

  const bmHub = await bookmarkHubResource(
    { hubResourceId: 'squad', resourceType: 'dataset', notes: 'QA benchmark' },
    bobClient
  );
  assert.equal(bmHub.bookmarked, true);

  const updatedBm = await updateBookmarkNotes(bm1.bookmark!.id, 'Updated T4 benchmark note', bobClient);
  assert.equal(updatedBm.notes, 'Updated T4 benchmark note');

  // Carol cannot edit Bob's bookmark note
  await assert.rejects(
    () => updateBookmarkNotes(bm1.bookmark!.id, 'Tamper', carolClient),
    /permission|not found/i
  );

  // Filter bookmarks by category
  const modelBookmarks = await getUserBookmarks({ resourceType: 'model' }, bobClient);
  assert.equal(modelBookmarks.totalCount, 1);
  assert.equal(modelBookmarks.bookmarks[0].repository?.id, aliceModelId);

  const datasetBookmarks = await getUserBookmarks({ resourceType: 'dataset' }, bobClient);
  assert.equal(datasetBookmarks.totalCount, 1);
  assert.equal(datasetBookmarks.bookmarks[0].hub_resource_id, 'squad');

  const bmStatus = await getRepositoryBookmarkStatus([aliceModelId, bobSpaceId], bobClient);
  assert.equal(bmStatus[aliceModelId], true);
  assert.equal(bmStatus[bobSpaceId], true);

  const unbm = await unbookmarkRepository(aliceModelId, bobClient);
  assert.equal(unbm.removed, true);
  console.log('✓ Bookmarks, notes, categories, duplicate protection, and isolation verified');

  // -------------------------------------------------------------------------
  // 4. Collections CRUD + Items + Privacy Isolation
  // -------------------------------------------------------------------------
  const pubCol = await createCollection(
    {
      title: 'Best Open LLMs',
      slug: 'best-open-llms',
      description: 'Curated models & demos',
      visibility: 'public',
    },
    aliceClient
  );
  const privCol = await createCollection(
    {
      title: 'Secret R&D',
      slug: 'secret-rd',
      visibility: 'private',
    },
    aliceClient
  );

  // Add public repos to public collection
  const add1 = await addRepositoryToCollection(
    { collectionId: pubCol.id, repositoryId: aliceModelId, note: 'Strong Arabic baseline' },
    aliceClient
  );
  assert.equal(add1.alreadyExists, false);

  // Duplicate item prevention
  const addDupe = await addRepositoryToCollection(
    { collectionId: pubCol.id, repositoryId: aliceModelId },
    aliceClient
  );
  assert.equal(addDupe.alreadyExists, true);

  await addRepositoryToCollection(
    { collectionId: pubCol.id, repositoryId: bobSpaceId, note: 'Interactive space' },
    aliceClient
  );

  // Reject adding private repository into a PUBLIC collection
  await assert.rejects(
    () =>
      addRepositoryToCollection(
        { collectionId: pubCol.id, repositoryId: alicePrivateDatasetId },
        aliceClient
      ),
    /Cannot add a private repository to a public collection/i
  );

  // Allow adding own private repo into OWN private collection
  await addRepositoryToCollection(
    { collectionId: privCol.id, repositoryId: alicePrivateDatasetId },
    aliceClient
  );

  // Bob cannot add items to Alice's collection or edit/delete it
  await assert.rejects(
    () => addRepositoryToCollection({ collectionId: pubCol.id, repositoryId: bobSpaceId }, bobClient),
    /permission/i
  );
  await assert.rejects(() => updateCollection(pubCol.id, { title: 'Hacked' }, bobClient), /permission/i);
  await assert.rejects(() => deleteCollection(pubCol.id, bobClient), /permission/i);

  // Privacy: Visitor only sees Alice's public collection
  const aliceColsForBob = await getUserCollections({ username: 'alice' }, bobClient);
  assert.equal(aliceColsForBob.collections.length, 1);
  assert.equal(aliceColsForBob.collections[0].id, pubCol.id);

  const aliceColsForAlice = await getUserCollections({ username: 'alice' }, aliceClient);
  assert.equal(aliceColsForAlice.collections.length, 2);

  // Private collection detail returns null to Bob & Guest, visible to Alice
  assert.equal(await getCollectionByOwnerAndSlug({ username: 'alice', slug: 'secret-rd' }, bobClient), null);
  assert.equal(await getCollectionByOwnerAndSlug({ username: 'alice', slug: 'secret-rd' }, guestClient), null);
  const privDetail = await getCollectionByOwnerAndSlug({ username: 'alice', slug: 'secret-rd' }, aliceClient);
  assert.equal(privDetail?.items.length, 1);

  const pubDetail = await getCollectionByOwnerAndSlug({ username: 'alice', slug: 'best-open-llms' }, guestClient);
  assert.equal(pubDetail?.items.length, 2);

  // Item note update & removal & membership helper
  await updateCollectionItemNote(add1.item.id, 'Updated note', aliceClient);
  const memberships = await getUserCollectionsForRepository(aliceModelId, aliceClient);
  assert.equal(memberships.filter((m) => m.itemId !== null).length, 1);

  await removeCollectionItem(add1.item.id, aliceClient);
  const pubAfterRemove = await getCollectionByOwnerAndSlug({ username: 'alice', slug: 'best-open-llms' }, guestClient);
  assert.equal(pubAfterRemove?.items.length, 1);

  const pubList = await getPublicCollections({ search: 'Open LLMs' }, guestClient);
  assert.equal(pubList.collections.length, 1);

  await deleteCollection(privCol.id, aliceClient);
  assert.equal(await getCollectionByOwnerAndSlug({ username: 'alice', slug: 'secret-rd' }, aliceClient), null);
  console.log('✓ Collections CRUD, item management, privacy isolation, and repo access checks verified');

  // -------------------------------------------------------------------------
  // 5. Notifications (Comment, Reply, Follow, Read State, Isolation, Safe URLs)
  // -------------------------------------------------------------------------
  await notifyCommentCreated(
    {
      repositoryId: aliceModelId,
      commentId: topComment.id,
      parentId: null,
      actorId: bobId,
      body: topComment.body,
    },
    bobClient
  );
  // Reply from Carol to Bob's topComment -> notifies BOTH Bob (reply) and Alice (comment)
  const carolReply = await createComment(aliceModelId, 'Nice work Bob!', topComment.id, carolClient);
  await notifyCommentCreated(
    {
      repositoryId: aliceModelId,
      commentId: carolReply.id,
      parentId: topComment.id,
      actorId: carolId,
      body: carolReply.body,
    },
    carolClient
  );
  // Follow notification Bob -> Alice (plus duplicate follow retry)
  await notifyUserFollowed({ targetUserId: aliceId, actorId: bobId }, bobClient);
  await notifyUserFollowed({ targetUserId: aliceId, actorId: bobId }, bobClient);
  // Self follow skipped
  const selfNotif = await createNotification(
    { recipientId: aliceId, actorId: aliceId, type: 'follow', title: 'Self' },
    aliceClient
  );
  assert.equal(selfNotif.created, false);
  assert.equal(selfNotif.skippedReason, 'self');

  const aliceUnread = await getUnreadNotificationsCount(aliceClient);
  // Alice has: 1 like (bob), 1 top comment (bob), 1 carol reply notification (repo owner != carol & != bob), 1 follow (bob) = 4
  assert.equal(aliceUnread, 4);

  const bobNotifs = await getNotifications({ limit: 10 }, bobClient);
  assert.equal(bobNotifs.unreadCount, 1); // Reply from Carol
  assert.equal(bobNotifs.notifications[0].type, 'reply');

  // Alice cannot mark Bob's notification read
  await assert.rejects(
    () => markNotificationRead(bobNotifs.notifications[0].id, aliceClient),
    /permission|not found/i
  );

  // Bob marks single read -> unreadCount becomes 0
  await markNotificationRead(bobNotifs.notifications[0].id, bobClient);
  assert.equal(await getUnreadNotificationsCount(bobClient), 0);

  // Alice marks all read & deletes one
  const aliceList = await getNotifications({ limit: 2, offset: 0 }, aliceClient);
  assert.equal(aliceList.hasMore, true);
  const markAllRes = await markAllNotificationsRead(aliceClient);
  assert.equal(markAllRes.updatedCount, 4);
  assert.equal(await getUnreadNotificationsCount(aliceClient), 0);
  await deleteNotification(aliceList.notifications[0].id, aliceClient);

  // XSS & Open-Redirect Safety on notification links
  assert.equal(getSafeNotificationLink('javascript:alert(1)'), null);
  assert.equal(getSafeNotificationLink('//evil.example.com'), null);
  assert.equal(getSafeNotificationLink('https://evil.example.com'), null);
  assert.equal(getSafeNotificationLink('/models/alice/arabic-llama-8b'), '/models/alice/arabic-llama-8b');
  console.log('✓ Notifications triggers, self-blocking, deduplication, read management, and safe links verified');

  // -------------------------------------------------------------------------
  // 6. Community Feed + Route Parsing
  // -------------------------------------------------------------------------
  const allPublic = await getPublicRepositories({ sortBy: 'likes' }, guestClient);
  assert.equal(allPublic.totalCount, 2); // private dataset hidden!
  assert.equal(allPublic.items[0].repository.id, bobSpaceId); // 12 likes > 6 likes

  const modelsOnly = await getPublicRepositories({ repoType: 'model', sortBy: 'recent' }, guestClient);
  assert.equal(modelsOnly.totalCount, 1);
  assert.equal(modelsOnly.items[0].repository.id, aliceModelId);

  assert.deepEqual(extractCollectionRoute('/collections/Alice/Best-Open-LLMs/'), {
    username: 'alice',
    slug: 'best-open-llms',
  });
  assert.equal(extractCollectionRoute('/collections'), null);
  assert.deepEqual(extractRepositoryRoute('/spaces/bob/prompt-arena'), {
    hubSegment: 'spaces',
    repoType: 'space',
    username: 'bob',
    slug: 'prompt-arena',
  });
  console.log('✓ Community public filtering/sorting/privacy and route parsers verified');
}

run().catch((err) => {
  console.error('Phase 5 verification failed:', err);
  process.exit(1);
});
