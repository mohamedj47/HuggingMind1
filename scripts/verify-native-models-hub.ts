import assert from 'node:assert/strict';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  Database,
  ProfileRow,
  RepositoryFileRow,
  RepositoryRow,
  RepositoryVersionRow,
} from '../types/database';
import {
  createRepository,
  getPublicRepositories,
  getRepositoryBySlug,
  getRepositoryFiles,
  getRepositoryVersions,
  uploadRepositoryTextFile,
} from '../services/repositoryService';
import {
  mapGatewayModelToCatalogItem,
  mapHfItemToCatalogItem,
  mapNativeRepositoryToCatalogItem,
  queryUnifiedCatalog,
} from '../services/catalogService';
import { runGlobalSearch } from '../services/searchService';

interface StatefulHubDb {
  profiles: ProfileRow[];
  repositories: Array<RepositoryRow & { is_hidden?: boolean }>;
  repository_versions: RepositoryVersionRow[];
  repository_files: RepositoryFileRow[];
  storageObjects: Map<string, { content: string; mimeType: string }>;
}

let seq = 1;
function nextUuid(): string {
  const suffix = (seq++).toString(16).padStart(12, '0');
  return `99999999-9999-4999-8999-${suffix}`;
}

function createHubMockClient(
  db: StatefulHubDb,
  currentUserId: string | null
): SupabaseClient<Database> {
  type TableName = 'profiles' | 'repositories' | 'repository_versions' | 'repository_files';

  function canReadRepo(row: RepositoryRow & { is_hidden?: boolean }): boolean {
    if (row.owner_id === currentUserId) return true;
    return row.visibility === 'public' && row.is_hidden !== true;
  }

  function matchSingleFilterExpr(part: string, row: Record<string, unknown>): boolean {
    const trimmed = part.trim();
    if (!trimmed) return false;

    if (trimmed.startsWith('and(') && trimmed.endsWith(')')) {
      const inner = trimmed.slice(4, -1);
      return inner.split(',').every((sub) => matchSingleFilterExpr(sub, row));
    }

    const eqIdx = trimmed.indexOf('.eq.');
    if (eqIdx !== -1) {
      const col = trimmed.slice(0, eqIdx);
      const rawVal = trimmed.slice(eqIdx + 4);
      const val: unknown =
        rawVal === 'true' ? true : rawVal === 'false' ? false : rawVal === 'null' ? null : rawVal;
      return row[col] === val;
    }

    const ilikeIdx = trimmed.indexOf('.ilike.');
    if (ilikeIdx !== -1) {
      const col = trimmed.slice(0, ilikeIdx);
      const needle = trimmed
        .slice(ilikeIdx + 7)
        .replace(/%/g, '')
        .replace(/\\([_%\\])/g, '$1')
        .toLowerCase();
      return String(row[col] ?? '').toLowerCase().includes(needle);
    }

    const csIdx = trimmed.indexOf('.cs.');
    if (csIdx !== -1) {
      const col = trimmed.slice(0, csIdx);
      const rawSet = trimmed.slice(csIdx + 4).replace(/^\{|\}$/g, '');
      const required = rawSet
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const arr = Array.isArray(row[col]) ? (row[col] as unknown[]).map((v) => String(v).toLowerCase()) : [];
      return required.every((tag) => arr.includes(tag));
    }

    const inIdx = trimmed.indexOf('.in.(');
    if (inIdx !== -1 && trimmed.endsWith(')')) {
      const col = trimmed.slice(0, inIdx);
      const vals = trimmed
        .slice(inIdx + 5, -1)
        .split(',')
        .map((v) => v.trim());
      return vals.includes(String(row[col] ?? ''));
    }

    return false;
  }

  function splitTopLevelOr(expr: string): string[] {
    const parts: string[] = [];
    let depthParen = 0;
    let depthBrace = 0;
    let start = 0;
    for (let i = 0; i < expr.length; i++) {
      const ch = expr[i];
      if (ch === '(') depthParen++;
      else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
      else if (ch === '{') depthBrace++;
      else if (ch === '}') depthBrace = Math.max(0, depthBrace - 1);
      else if (ch === ',' && depthParen === 0 && depthBrace === 0) {
        parts.push(expr.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(expr.slice(start));
    return parts;
  }

  class QueryBuilder {
    private table: TableName;
    private filters: Array<(row: Record<string, unknown>) => boolean> = [];
    private orderings: Array<{ col: string; ascending: boolean }> = [];
    private rangeBounds: { from: number; to: number } | null = null;
    private limitVal: number | null = null;
    private mode: 'select' | 'insert' | 'upsert' = 'select';
    private payload: unknown = null;
    private wantSingle: 'single' | 'maybeSingle' | null = null;

    constructor(table: TableName) {
      this.table = table;
    }

    select() {
      return this;
    }

    insert(rows: unknown) {
      this.mode = 'insert';
      this.payload = Array.isArray(rows) ? rows : [rows];
      return this;
    }

    upsert(row: unknown) {
      this.mode = 'upsert';
      this.payload = row;
      return this;
    }

    eq(col: string, val: unknown) {
      this.filters.push((row) => row[col] === val);
      return this;
    }

    in(col: string, vals: unknown[]) {
      const set = new Set(vals);
      this.filters.push((row) => set.has(row[col]));
      return this;
    }

    ilike(col: string, pattern: string) {
      const needle = pattern.replace(/%/g, '').toLowerCase();
      this.filters.push((row) => String(row[col] ?? '').toLowerCase().includes(needle));
      return this;
    }

    or(expr: string) {
      const parts = splitTopLevelOr(expr);
      this.filters.push((row) => parts.some((p) => matchSingleFilterExpr(p, row)));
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
        return canReadRepo(row as unknown as RepositoryRow & { is_hidden?: boolean });
      }
      if (this.table === 'repository_versions' || this.table === 'repository_files') {
        const repo = db.repositories.find((r) => r.id === row.repository_id);
        return Boolean(repo && canReadRepo(repo));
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

      if (this.mode === 'upsert') {
        const item = this.payload as Record<string, unknown>;
        if (!currentUserId) {
          return { data: null, count: null, error: { message: 'RLS denied', code: '42501' } };
        }
        const existingIdx = rows.findIndex(
          (r) =>
            r.repository_id === item.repository_id &&
            r.version_id === item.version_id &&
            r.file_path === item.file_path
        );
        const saved: Record<string, unknown> = {
          id: existingIdx !== -1 ? rows[existingIdx].id : nextUuid(),
          created_at: existingIdx !== -1 ? rows[existingIdx].created_at : nowIso,
          ...item,
        };
        if (existingIdx !== -1) rows[existingIdx] = saved;
        else rows.push(saved);
        return { data: saved, count: null, error: null };
      }

      const matched = rows.filter(
        (row) => this.canReadRow(row) && this.filters.every((fn) => fn(row))
      );

      for (let i = this.orderings.length - 1; i >= 0; i--) {
        const { col, ascending } = this.orderings[i];
        matched.sort((a, b) => {
          const av = a[col];
          const bv = b[col];
          if (av === bv) return 0;
          if (av === undefined || av === null) return 1;
          if (bv === undefined || bv === null) return -1;
          return (av < bv ? -1 : 1) * (ascending ? 1 : -1);
        });
      }

      const totalCount = matched.length;
      let sliced = matched;
      if (this.rangeBounds) {
        sliced = sliced.slice(this.rangeBounds.from, this.rangeBounds.to + 1);
      }
      if (this.limitVal !== null) {
        sliced = sliced.slice(0, this.limitVal);
      }

      if (this.wantSingle === 'single') {
        if (sliced.length === 0) {
          return { data: null, count: totalCount, error: { message: 'No rows found', code: 'PGRST116' } };
        }
        return { data: sliced[0], count: totalCount, error: null };
      }
      if (this.wantSingle === 'maybeSingle') {
        return { data: sliced[0] ?? null, count: totalCount, error: null };
      }
      return { data: sliced, count: totalCount, error: null };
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
    storage: {
      from: (_bucket: string) => ({
        upload: async (storagePath: string, file: Blob, opts?: { contentType?: string }) => {
          if (!currentUserId || !storagePath.startsWith(`${currentUserId}/`)) {
            return { error: { message: 'Storage RLS denied' } };
          }
          const text = await file.text();
          db.storageObjects.set(storagePath, {
            content: text,
            mimeType: opts?.contentType || 'application/octet-stream',
          });
          return { error: null };
        },
        remove: async (paths: string[]) => {
          for (const p of paths) db.storageObjects.delete(p);
          return { error: null };
        },
      }),
    },
    rpc: async (fnName: string, args: Record<string, unknown>) => {
      if (fnName !== 'create_repository_with_initial_version') {
        return { data: null, error: { message: `Unsupported RPC: ${fnName}` } };
      }
      if (!currentUserId) {
        return { data: null, error: { message: 'Authentication required', code: '42501' } };
      }
      const slug = String(args.p_slug);
      const repoType = String(args.p_repo_type) as RepositoryRow['repo_type'];
      const duplicate = db.repositories.some(
        (r) => r.owner_id === currentUserId && r.repo_type === repoType && r.slug === slug
      );
      if (duplicate) {
        return { data: null, error: { message: 'Duplicate repo', code: '23505' } };
      }
      const nowIso = new Date().toISOString();
      const repoId = nextUuid();
      const repo: RepositoryRow & { is_hidden?: boolean } = {
        id: repoId,
        owner_id: currentUserId,
        name: String(args.p_name),
        slug,
        repo_type: repoType,
        visibility: String(args.p_visibility || 'public') as RepositoryRow['visibility'],
        description: (args.p_description as string | null) ?? null,
        task: (args.p_task as string | null) ?? null,
        library: (args.p_library as string | null) ?? null,
        sdk: (args.p_sdk as string | null) ?? null,
        tags: Array.isArray(args.p_tags) ? (args.p_tags as string[]) : [],
        license: (args.p_license as string | null) ?? null,
        default_branch: String(args.p_default_branch || 'main'),
        likes_count: 0,
        downloads_count: 0,
        created_at: nowIso,
        updated_at: nowIso,
        is_hidden: false,
      };
      const initialVersion: RepositoryVersionRow = {
        id: nextUuid(),
        repository_id: repoId,
        created_by: currentUserId,
        version_tag: 'v1.0.0',
        commit_hash: null,
        commit_message: String(args.p_initial_commit_message || 'Initial version'),
        is_latest: true,
        created_at: nowIso,
      };
      db.repositories.push(repo);
      db.repository_versions.push(initialVersion);
      return { data: { repository: repo, initial_version: initialVersion }, error: null };
    },
  } as unknown as SupabaseClient<Database>;
}

async function runVerification() {
  console.log('--- Native Models Hub E2E & RLS Verification Starting ---');

  const creatorId = nextUuid();
  const otherUserId = nextUuid();
  const db: StatefulHubDb = {
    profiles: [
      {
        id: creatorId,
        username: 'atlas_creator',
        full_name: 'Atlas Creator',
        avatar_url: null,
        cover_url: null,
        bio: 'Native model author',
        location: null,
        website: null,
        social_links: {},
        is_verified: true,
        role: 'user',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: otherUserId,
        username: 'visitor_bob',
        full_name: 'Visitor Bob',
        avatar_url: null,
        cover_url: null,
        bio: 'Hub user',
        location: null,
        website: null,
        social_links: {},
        is_verified: false,
        role: 'user',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ],
    repositories: [],
    repository_versions: [],
    repository_files: [],
    storageObjects: new Map(),
  };

  const creatorClient = createHubMockClient(db, creatorId);
  const otherClient = createHubMockClient(db, otherUserId);
  const anonClient = createHubMockClient(db, null);

  // 1. Create a genuine Native HuggingMind Model via New Model service flow + README.md
  const createdPublic = await createRepository(
    {
      name: 'Atlas-Arabic-7B',
      slug: 'atlas-arabic-7b',
      repoType: 'model',
      visibility: 'public',
      description: 'Native Arabic-English reasoning foundation model on HuggingMind.',
      task: 'text-generation',
      library: 'transformers',
      tags: ['arabic', 'safetensors', 'reasoning'],
      license: 'apache-2.0',
      defaultBranch: 'main',
    },
    creatorClient
  );
  assert.equal(createdPublic.repository.owner_id, creatorId);
  assert.equal(createdPublic.repository.repo_type, 'model');
  assert.equal(createdPublic.initialVersion.version_tag, 'v1.0.0');
  assert.equal(createdPublic.initialVersion.is_latest, true);

  const readmeRow = await uploadRepositoryTextFile(
    {
      repositoryId: createdPublic.repository.id,
      versionId: createdPublic.initialVersion.id,
      filePath: 'README.md',
      content: '---\nlicense: apache-2.0\npipeline_tag: text-generation\n---\n# Atlas-Arabic-7B\nNative card.',
      mimeType: 'text/markdown; charset=utf-8',
    },
    creatorClient
  );
  assert.equal(readmeRow.file_path, 'README.md');
  assert.equal(db.storageObjects.has(readmeRow.storage_path), true);

  // Create a second private native model and a third hidden public model for RLS tests
  const createdPrivate = await createRepository(
    {
      name: 'Atlas-Internal-Draft',
      slug: 'atlas-internal-draft',
      repoType: 'model',
      visibility: 'private',
      description: 'Private research weights.',
      task: 'text-generation',
      library: 'gguf',
      tags: ['private-eval', 'gguf'],
      license: 'mit',
    },
    creatorClient
  );

  const createdHidden = await createRepository(
    {
      name: 'Moderated-Hidden-Model',
      slug: 'moderated-hidden-model',
      repoType: 'model',
      visibility: 'public',
      description: 'Hidden by moderation.',
      task: 'text-generation',
      library: 'onnx',
      tags: ['hidden'],
      license: 'mit',
    },
    creatorClient
  );
  // Mark third model hidden as moderation would
  const hiddenRow = db.repositories.find((r) => r.id === createdHidden.repository.id)!;
  hiddenRow.is_hidden = true;

  // Give public model downloads/likes to verify sort options
  createdPublic.repository.downloads_count = 420;
  createdPublic.repository.likes_count = 35;

  console.log('✓ 1. Native model creation, v1.0.0 version, metadata, and README upload verified');

  // 2. Ownership metadata checks: ownershipKind = 'native', provider = 'huggingmind', sourceLabel = 'HuggingMind (Native)'
  const mappedNative = mapNativeRepositoryToCatalogItem(createdPublic.repository, db.profiles[0]);
  assert.equal(mappedNative.ownershipKind, 'native');
  assert.equal(mappedNative.provider, 'huggingmind');
  assert.equal(mappedNative.source, 'huggingmind');
  assert.equal(mappedNative.sourceLabel, 'HuggingMind (Native)');
  assert.equal(mappedNative.detailPath, '/models/atlas_creator/atlas-arabic-7b');

  const mappedHf = mapHfItemToCatalogItem(
    {
      id: 'Qwen/Qwen2.5-7B-Instruct',
      name: 'Qwen2.5-7B-Instruct',
      author: 'Qwen',
      type: 'models',
      downloads: 500000,
      likes: 1200,
      tags: ['text-generation', 'transformers', 'license:apache-2.0'],
      url: 'https://huggingface.co/Qwen/Qwen2.5-7B-Instruct',
      private: false,
      task: 'text-generation',
      library: 'transformers',
    },
    'model'
  );
  assert.equal(mappedHf.ownershipKind, 'external');
  assert.equal(mappedHf.provider, 'huggingface');

  const mappedGroq = mapGatewayModelToCatalogItem({
    id: 'llama-3.3-70b-versatile',
    qualifiedId: 'groq:llama-3.3-70b-versatile',
    displayName: 'Llama 3.3 70B',
    provider: 'groq',
    source: 'groq',
    ownedBy: 'Meta',
    streamingSupported: true,
    inputModalities: ['text'],
    outputModalities: ['text'],
    tier: 'free',
    chatCapable: true,
    isLive: true,
    taskLabel: 'text-generation',
    tags: ['license:llama3'],
  });
  assert.ok(mappedGroq);
  assert.equal(mappedGroq.ownershipKind, 'external');
  assert.equal(mappedGroq.provider, 'groq');
  console.log('✓ 2. ownershipKind & provider metadata checks passed');

  // 3. RLS & Visibility Isolation across Creator, Other User, and Anonymous Visitor
  const creatorCatalog = await queryUnifiedCatalog(
    {
      repoType: 'model',
      sourceFilter: 'all',
      includeOwnPrivate: true,
      viewerUserId: creatorId,
    },
    {
      fetchNative: (p) => getPublicRepositories(p, creatorClient),
      fetchExternalHf: async () => ({
        source: 'huggingface-hub',
        type: 'models',
        query: '',
        sort: 'trendingScore',
        filter: '',
        items: [
          {
            id: 'Qwen/Qwen2.5-7B-Instruct',
            name: 'Qwen2.5-7B-Instruct',
            author: 'Qwen',
            type: 'models',
            downloads: 500000,
            likes: 1200,
            tags: ['text-generation', 'transformers', 'license:apache-2.0'],
            url: 'https://huggingface.co/Qwen/Qwen2.5-7B-Instruct',
            private: false,
            task: 'text-generation',
            library: 'transformers',
            lastModified: '2026-12-01T00:00:00Z',
          },
        ],
        mode: 'live',
        nextCursor: null,
        hasMore: false,
      }),
      fetchAiModels: async () => null,
    }
  );
  // Creator sees own public + own private + own hidden = 3 native + 1 external = 4
  assert.equal(creatorCatalog.nativeCount, 3);
  assert.equal(creatorCatalog.externalCount, 1);
  assert.equal(creatorCatalog.items.length, 4);

  // Other logged-in user B with includeOwnPrivate: true sees ONLY public non-hidden (1 native) + 1 external
  const otherUserCatalog = await queryUnifiedCatalog(
    {
      repoType: 'model',
      sourceFilter: 'all',
      includeOwnPrivate: true,
      viewerUserId: otherUserId,
    },
    {
      fetchNative: (p) => getPublicRepositories(p, otherClient),
      fetchExternalHf: async () => ({
        source: 'huggingface-hub',
        type: 'models',
        query: '',
        sort: 'trendingScore',
        filter: '',
        items: [
          {
            id: 'Qwen/Qwen2.5-7B-Instruct',
            name: 'Qwen2.5-7B-Instruct',
            author: 'Qwen',
            type: 'models',
            downloads: 500000,
            likes: 1200,
            tags: ['text-generation', 'transformers', 'license:apache-2.0'],
            url: 'https://huggingface.co/Qwen/Qwen2.5-7B-Instruct',
            private: false,
            task: 'text-generation',
            library: 'transformers',
          },
        ],
        mode: 'live',
        nextCursor: null,
        hasMore: false,
      }),
      fetchAiModels: async () => null,
    }
  );
  assert.equal(otherUserCatalog.nativeCount, 1);
  assert.equal(otherUserCatalog.externalCount, 1);
  assert.equal(otherUserCatalog.items[0].id, 'atlas_creator/atlas-arabic-7b');
  assert.equal(
    otherUserCatalog.items.some((i) => i.id.includes('atlas-internal-draft') || i.id.includes('moderated-hidden')),
    false
  );

  // Anonymous guest sees ONLY public non-hidden (1 native)
  const anonCatalog = await queryUnifiedCatalog(
    {
      repoType: 'model',
      sourceFilter: 'huggingmind',
      includeOwnPrivate: false,
      viewerUserId: null,
    },
    {
      fetchNative: (p) => getPublicRepositories(p, anonClient),
      fetchExternalHf: async () => {
        throw new Error('Should not fetch HF when sourceFilter=huggingmind');
      },
      fetchAiModels: async () => null,
    }
  );
  assert.equal(anonCatalog.nativeCount, 1);
  assert.equal(anonCatalog.externalCount, 0);
  assert.equal(anonCatalog.items[0].id, 'atlas_creator/atlas-arabic-7b');
  console.log('✓ 3. Creator private visibility and multi-user/anonymous RLS isolation verified');

  // 4. Search, Filters (Source, Task, Library/Tags, License, Owner), and Sorting across Native + External
  const byTagLibrary = await queryUnifiedCatalog(
    {
      repoType: 'model',
      sourceFilter: 'all',
      library: 'safetensors',
    },
    {
      fetchNative: (p) => getPublicRepositories(p, anonClient),
      fetchExternalHf: async () => ({
        source: 'huggingface-hub',
        type: 'models',
        query: '',
        sort: 'trendingScore',
        filter: 'safetensors',
        items: [],
        mode: 'live',
        nextCursor: null,
        hasMore: false,
      }),
      fetchAiModels: async () => null,
    }
  );
  assert.equal(byTagLibrary.nativeCount, 1);
  assert.equal(byTagLibrary.items[0].id, 'atlas_creator/atlas-arabic-7b');

  const byOwnerSearch = await queryUnifiedCatalog(
    {
      repoType: 'model',
      sourceFilter: 'all',
      search: 'atlas_creator',
    },
    {
      fetchNative: (p) => getPublicRepositories(p, anonClient),
      fetchExternalHf: async () => ({
        source: 'huggingface-hub',
        type: 'models',
        query: 'atlas_creator',
        sort: 'trendingScore',
        filter: '',
        items: [],
        mode: 'live',
        nextCursor: null,
        hasMore: false,
      }),
      fetchAiModels: async () => null,
    }
  );
  assert.equal(byOwnerSearch.nativeCount, 1);

  const byDownloadsSort = await queryUnifiedCatalog(
    {
      repoType: 'model',
      sourceFilter: 'all',
      sortBy: 'downloads',
    },
    {
      fetchNative: (p) => getPublicRepositories(p, anonClient),
      fetchExternalHf: async () => ({
        source: 'huggingface-hub',
        type: 'models',
        query: '',
        sort: 'downloads',
        filter: '',
        items: [
          {
            id: 'Qwen/Qwen2.5-7B-Instruct',
            name: 'Qwen2.5-7B-Instruct',
            author: 'Qwen',
            type: 'models',
            downloads: 500000,
            likes: 1200,
            tags: ['text-generation'],
            url: 'https://huggingface.co/Qwen/Qwen2.5-7B-Instruct',
            private: false,
          },
        ],
        mode: 'live',
        nextCursor: null,
        hasMore: false,
      }),
      fetchAiModels: async () => null,
    }
  );
  assert.equal(byDownloadsSort.items[0].downloads, 500000);
  assert.equal(byDownloadsSort.items[1].downloads, 420);

  // Global search includes public native and blocks private
  const globalSearchRes = await runGlobalSearch(
    { query: 'atlas', category: 'models', source: 'all', sort: 'relevance' },
    {
      searchPublicRepos: (p) => getPublicRepositories(p, anonClient),
      searchExternalHf: async () => ({
        source: 'huggingface-hub',
        type: 'models',
        query: 'atlas',
        sort: 'trendingScore',
        filter: '',
        items: [],
        mode: 'live',
        nextCursor: null,
        hasMore: false,
      }),
      fetchAiModels: async () => null,
      searchUsers: async () => [],
      searchCollections: async () => ({ collections: [], totalCount: 0, limit: 6, offset: 0, hasMore: false }),
    }
  );
  assert.equal(globalSearchRes.models.length, 1);
  assert.equal(globalSearchRes.models[0].ownershipKind, 'native');
  assert.equal(globalSearchRes.models[0].sourceLabel, 'HuggingMind (Native)');
  console.log('✓ 4. Unified search, filters, sorting, and global search checks passed');

  // 5. Open repository detail (/models/<owner>/<slug>) for public & private isolation
  const pubBundle = await getRepositoryBySlug(
    { username: 'atlas_creator', slug: 'atlas-arabic-7b', repoType: 'model' },
    anonClient
  );
  assert.ok(pubBundle);
  assert.equal(pubBundle.repository.license, 'apache-2.0');
  assert.equal(pubBundle.latestVersion?.version_tag, 'v1.0.0');

  const files = await getRepositoryFiles(pubBundle.repository.id, pubBundle.latestVersion?.id, anonClient);
  assert.equal(files.length, 1);
  assert.equal(files[0].file_path, 'README.md');

  const versions = await getRepositoryVersions(pubBundle.repository.id, anonClient);
  assert.equal(versions.length, 1);

  const privForCreator = await getRepositoryBySlug(
    { username: 'atlas_creator', slug: createdPrivate.repository.slug, repoType: 'model' },
    creatorClient
  );
  assert.ok(privForCreator);

  const privForAnon = await getRepositoryBySlug(
    { username: 'atlas_creator', slug: createdPrivate.repository.slug, repoType: 'model' },
    anonClient
  );
  assert.equal(privForAnon, null);

  const privForOther = await getRepositoryBySlug(
    { username: 'atlas_creator', slug: createdPrivate.repository.slug, repoType: 'model' },
    otherClient
  );
  assert.equal(privForOther, null);
  console.log('✓ 5. Detail page bundle, version/file retrieval, and private route isolation verified');

  // 6. Live Read-Only Supabase Check against HuggingMind project kkjsacxhdliizgxqovks
  const cfgRes = await fetch('http://127.0.0.1:3000/api/supabase/config');
  if (cfgRes.ok) {
    const cfg = (await cfgRes.json()) as {
      configured?: boolean;
      url?: string;
      publishableKey?: string;
    };
    if (cfg.configured && cfg.url && cfg.publishableKey) {
      const liveAnon = createClient<Database>(cfg.url, cfg.publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const livePublic = await getPublicRepositories(
        { repoType: 'model', sortBy: 'trending', limit: 20, offset: 0 },
        liveAnon
      );
      console.log(
        `✓ 6. Live Supabase kkjsacxhdliizgxqovks public models query succeeded: totalCount=${livePublic.totalCount}, returned=${livePublic.items.length}`
      );
    }
  }

  console.log('ALL NATIVE MODELS HUB E2E & RLS VERIFICATIONS PASSED');
}

runVerification().catch((err) => {
  console.error('Verification failed:', err);
  process.exit(1);
});
