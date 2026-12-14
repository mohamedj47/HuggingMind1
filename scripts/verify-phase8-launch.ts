import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { NextFunction, Request, Response } from 'express';
import { createApp } from '../server/app.ts';
import {
  downloadManager,
  loadPersistedDownloadPreferences,
} from '../services/downloadManager.ts';
import {
  ModerationServiceError,
  canModerateRole,
  validateModerationActionPayload,
  validateReportPayload,
  type ModerationStoreAdapter,
} from '../services/moderationService.ts';
import {
  fetchQuickSearchSuggestions,
  runGlobalSearch,
  type GlobalSearchAdapters,
} from '../services/searchService.ts';
import type { AuthenticatedRequest } from '../services/supabaseServer.ts';
import type {
  ContentReportRow,
  ModerationActionRow,
  ProfileRole,
} from '../types/database.ts';
import { isKnownAppPath, normalizeAppPath } from '../utils/routePaths.ts';
import { resolveRouteSeoMetadata } from '../utils/seo.ts';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

async function runTests() {
  console.log('--- Phase 8 Platform Completion & Launch Readiness Verification Starting ---');

  // 1. Global Search & Defense-in-Depth Visibility Filtering (DI Unit Tests)
  {
    const adapters: GlobalSearchAdapters = {
      searchPublicRepos: async ({ repoType }) => {
        const ownerSummary = {
          id: 'owner-1',
          username: 'alice',
          full_name: 'Alice',
          avatar_url: null,
          is_verified: true,
        };
        if (repoType && repoType !== 'model') {
          return { items: [], totalCount: 0, limit: 20, offset: 0, hasMore: false };
        }
        return {
          items: [
            {
              repository: {
                id: 'repo-public-1',
                owner_id: 'owner-1',
                name: 'Llama Micro',
                slug: 'llama-micro',
                repo_type: 'model',
                visibility: 'public',
                description: 'Compact public model',
                task: 'text-generation',
                library: 'transformers',
                sdk: null,
                tags: ['llama'],
                license: 'apache-2.0',
                likes_count: 15,
                downloads_count: 300,
                default_branch: 'main',
                created_at: '2026-12-01T00:00:00Z',
                updated_at: '2026-12-08T00:00:00Z',
              },
              owner: ownerSummary,
            },
            {
              // Should be dropped by searchService defense-in-depth check
              repository: {
                id: 'repo-private-leak',
                owner_id: 'owner-1',
                name: 'Secret Internal Weights',
                slug: 'secret-internal',
                repo_type: 'model',
                visibility: 'private',
                description: 'Private repository should never surface',
                task: 'text-generation',
                library: 'transformers',
                sdk: null,
                tags: [],
                license: null,
                likes_count: 999,
                downloads_count: 999,
                default_branch: 'main',
                created_at: '2026-12-01T00:00:00Z',
                updated_at: '2026-12-09T00:00:00Z',
              },
              owner: ownerSummary,
            },
          ],
          totalCount: 2,
          limit: 20,
          offset: 0,
          hasMore: false,
        };
      },
      searchUsers: async () => [
        {
          id: 'user-1',
          username: 'alice',
          fullName: 'Alice Builder',
          avatarUrl: null,
          bio: 'AI Systems',
          isVerified: true,
          detailPath: '/profile/alice',
        },
      ],
      searchCollections: async () => ({
        collections: [
          {
            id: 'col-1',
            owner_id: 'owner-1',
            title: 'Edge LLMs',
            slug: 'edge-llms',
            description: 'Small fast models',
            visibility: 'public',
            created_at: '2026-12-01T00:00:00Z',
            updated_at: '2026-12-05T00:00:00Z',
            owner: {
              id: 'owner-1',
              username: 'alice',
              full_name: 'Alice',
              avatar_url: null,
              cover_url: null,
              bio: null,
              location: null,
              website: null,
              social_links: {},
              is_verified: true,
              created_at: '2026-11-01T00:00:00Z',
              updated_at: '2026-11-01T00:00:00Z',
            },
            itemsCount: 4,
          },
          {
            // Private collection should also be filtered defensively
            id: 'col-private',
            owner_id: 'owner-1',
            title: 'Private Col',
            slug: 'private-col',
            description: null,
            visibility: 'private',
            created_at: '2026-12-01T00:00:00Z',
            updated_at: '2026-12-05T00:00:00Z',
            owner: null,
            itemsCount: 1,
          },
        ],
        totalCount: 2,
        limit: 12,
        offset: 0,
        hasMore: false,
      }),
      searchExternalHf: async () => ({
        mode: 'live',
        source: 'huggingface-hub',
        type: 'models',
        query: 'llama',
        sort: 'trendingScore',
        filter: '',
        items: [],
        nextCursor: null,
        hasMore: false,
        totalReturned: 0,
      }),
      fetchAiModels: async () => ({
        available: true,
        liveAvailable: true,
        previewOnly: false,
        defaultProvider: 'groq',
        defaultModel: 'llama-3.3-70b-versatile',
        providers: [],
        models: [
          {
            id: 'llama-3.3-70b-versatile',
            provider: 'groq',
            qualifiedId: 'groq/llama-3.3-70b-versatile',
            displayName: 'Llama 3.3 70B',
            ownedBy: 'Meta',
            source: 'groq-api',
            contextLength: 131072,
            inputModalities: ['text'],
            outputModalities: ['text'],
            taskLabel: 'Text Generation',
            chatCapable: true,
            streamingSupported: true,
            isLive: true,
            availabilityStatus: 'live',
            tier: 'free',
          },
        ],
      }),
    };

    const resAll = await runGlobalSearch(
      { query: 'llama', category: 'all', source: 'all', sort: 'popular' },
      adapters
    );
    assert.equal(resAll.models.some((m) => m.name.includes('Secret Internal')), false);
    assert.equal(resAll.models.some((m) => m.id === 'alice/llama-micro'), true);
    assert.equal(resAll.models.some((m) => m.source === 'groq'), true);
    assert.equal(resAll.collections.length, 1);
    assert.equal(resAll.collections[0].title, 'Edge LLMs');
    assert.equal(resAll.users.length, 1);

    const resNativeOnly = await runGlobalSearch(
      { query: 'llama', category: 'models', source: 'huggingmind' },
      adapters
    );
    assert.equal(resNativeOnly.models.every((m) => m.source === 'huggingmind'), true);

    const suggestions = await fetchQuickSearchSuggestions('llama', undefined, adapters);
    assert.ok(suggestions.length >= 2);
    assert.ok(suggestions.some((s) => s.kind === 'model'));
    assert.ok(suggestions.some((s) => s.kind === 'user'));
  }
  console.log('✓ Global Search filtering, privacy defense, source filters, and quick suggestions verified');

  // 2. DownloadManager Preferences Persistence
  {
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = { localStorage: new MemoryStorage() };
    try {
      downloadManager.setPreferences({ maxConcurrent: 9, verifySha256: false });
      const prefs = loadPersistedDownloadPreferences();
      assert.equal(prefs.maxConcurrent, 4); // clamped to max 4
      assert.equal(prefs.verifySha256, false);

      downloadManager.setPreferences({ maxConcurrent: 2, verifySha256: true });
      const resetPrefs = loadPersistedDownloadPreferences();
      assert.equal(resetPrefs.maxConcurrent, 2);
      assert.equal(resetPrefs.verifySha256, true);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
  console.log('✓ DownloadManager preferences persistence & bounds clamping verified');

  // 3. Moderation Validation + SQL Security Migration Audit
  {
    assert.equal(canModerateRole('user'), false);
    assert.equal(canModerateRole(null), false);
    assert.equal(canModerateRole('moderator'), true);
    assert.equal(canModerateRole('admin'), true);

    const validReport = validateReportPayload({
      targetType: 'repository',
      targetId: '11111111-2222-4333-8444-555555555555',
      targetLabel: 'alice/llama-micro',
      reason: 'malware_or_unsafe_weights',
      details: 'Suspicious pickle payload detected.',
    });
    assert.equal(validReport.targetType, 'repository');

    assert.throws(
      () =>
        validateReportPayload({
          targetType: 'repository',
          targetId: 'not-a-uuid',
          reason: 'spam',
        }),
      (err: unknown) => err instanceof ModerationServiceError && err.statusCode === 400
    );

    assert.throws(
      () =>
        validateModerationActionPayload({
          action: 'hide_repository',
          targetType: 'comment',
          targetId: '11111111-2222-4333-8444-555555555555',
        }),
      (err: unknown) => err instanceof ModerationServiceError && err.statusCode === 400
    );

    const migrationSql = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/202612090001_community_moderation.sql'),
      'utf8'
    );
    assert.ok(migrationSql.includes('guard_profile_role_mutation'));
    assert.ok(migrationSql.includes('is_moderator_or_admin()'));
    assert.ok(migrationSql.includes('REVOKE ALL ON FUNCTION public.is_moderator_or_admin() FROM PUBLIC'));
    assert.ok(migrationSql.includes('ENABLE ROW LEVEL SECURITY'));
    assert.ok(migrationSql.includes('content_reports'));
    assert.ok(migrationSql.includes('moderation_actions'));
    assert.ok(migrationSql.includes('repositories_guard_moderation_columns'));

    const commentsGuardSql = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/202612090002_comments_moderation_guard.sql'),
      'utf8'
    );
    assert.ok(commentsGuardSql.includes('guard_comment_moderation_columns'));
    assert.ok(commentsGuardSql.includes('comments_guard_moderation_columns'));
    assert.ok(commentsGuardSql.includes('NEW.is_hidden IS DISTINCT FROM OLD.is_hidden'));
    assert.ok(commentsGuardSql.includes("ERRCODE = '42501'"));
    assert.ok(commentsGuardSql.includes("auth.role() = 'service_role'"));
    assert.ok(commentsGuardSql.includes('public.is_moderator_or_admin()'));
    assert.ok(
      commentsGuardSql.includes(
        'REVOKE ALL ON FUNCTION public.guard_comment_moderation_columns() FROM PUBLIC, anon, authenticated'
      )
    );
    assert.ok(commentsGuardSql.includes('NEW.is_hidden := false'));
  }
  console.log('✓ Moderation payload validation & SQL anti-privilege-escalation migrations verified');

  // 4. Express HTTP Verification: Moderation RBAC, Health, Crawlers, Security Headers & CORS
  {
    const reportsState: ContentReportRow[] = [];
    const actionsState: ModerationActionRow[] = [];
    const commentsState = new Map<string, { id: string; author_id: string; is_hidden: boolean }>([
      [
        '22222222-3333-4444-8555-666666666666',
        {
          id: '22222222-3333-4444-8555-666666666666',
          author_id: 'user-regular',
          is_hidden: false,
        },
      ],
    ]);
    const userRoles = new Map<string, ProfileRole>([
      ['user-regular', 'user'],
      ['user-mod', 'moderator'],
    ]);

    const fakeModerationStore: ModerationStoreAdapter = {
      async getUserRole(userId) {
        return userRoles.get(userId) ?? 'user';
      },
      async createReport(reporterId, input) {
        const now = new Date().toISOString();
        const row: ContentReportRow = {
          id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          reporter_id: reporterId,
          target_type: input.targetType,
          target_id: input.targetId,
          target_label: input.targetLabel,
          reason: input.reason,
          details: input.details,
          status: 'open',
          resolved_by: null,
          resolution_note: null,
          resolved_at: null,
          created_at: now,
          updated_at: now,
        };
        reportsState.push(row);
        return row;
      },
      async listQueue(statusFilter) {
        const filtered =
          statusFilter && statusFilter !== 'all'
            ? reportsState.filter((r) => r.status === statusFilter)
            : reportsState;
        return {
          reports: filtered.map((r) => ({ ...r, reporter_username: 'alice' })),
          actions: actionsState.map((a) => ({ ...a, moderator_username: 'mod_team' })),
        };
      },
      async applyAction(moderatorId, input) {
        const now = new Date().toISOString();
        if (input.action === 'remove_comment') {
          const targetComment = commentsState.get(input.targetId);
          if (targetComment) targetComment.is_hidden = true;
        } else if (input.action === 'restore_comment') {
          const targetComment = commentsState.get(input.targetId);
          if (targetComment) targetComment.is_hidden = false;
        }
        const actionRecord: ModerationActionRow = {
          id: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
          report_id: input.reportId,
          moderator_id: moderatorId,
          action: input.action,
          target_type: input.targetType,
          target_id: input.targetId,
          reason: input.reason,
          created_at: now,
        };
        actionsState.push(actionRecord);
        let updatedReport: ContentReportRow | null = null;
        if (input.reportId) {
          const found = reportsState.find((r) => r.id === input.reportId);
          if (found) {
            found.status = input.nextStatus;
            found.resolved_by = moderatorId;
            found.resolved_at = now;
            found.resolution_note = input.reason;
            updatedReport = found;
          }
        }
        return { actionRecord, updatedReport };
      },
    };

    const testAuthMiddleware = (
      req: AuthenticatedRequest,
      res: Response,
      next: NextFunction
    ) => {
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
      if (!token) {
        return res.status(401).json({ error: 'Unauthorized: missing token.' });
      }
      if (token === 'token-regular') {
        req.authUser = { id: 'user-regular' } as AuthenticatedRequest['authUser'];
        return next();
      }
      if (token === 'token-mod') {
        req.authUser = { id: 'user-mod' } as AuthenticatedRequest['authUser'];
        return next();
      }
      return res.status(401).json({ error: 'Invalid test token.' });
    };

    const prevCors = process.env.CORS_ALLOWED_ORIGIN;
    process.env.CORS_ALLOWED_ORIGIN = 'https://app.huggingmind.test';

    const app = createApp({
      moderationStoreOverride: fakeModerationStore,
      authMiddlewareOverride: testAuthMiddleware as unknown as (
        req: Request,
        res: Response,
        next: NextFunction
      ) => void,
    });

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${addr.port}`;

      // 4a. Unauthenticated report submission -> 401
      const unauthReport = await fetch(`${base}/api/reports`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetType: 'repository',
          targetId: '11111111-2222-4333-8444-555555555555',
          reason: 'spam',
        }),
      });
      assert.equal(unauthReport.status, 401);

      // 4b. Authenticated regular user can submit valid report -> 201
      const createdReportRes = await fetch(`${base}/api/reports`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-regular',
        },
        body: JSON.stringify({
          targetType: 'repository',
          targetId: '11111111-2222-4333-8444-555555555555',
          targetLabel: 'alice/llama-micro',
          reason: 'spam',
          details: 'Spam test report',
        }),
      });
      assert.equal(createdReportRes.status, 201);
      const createdJson = (await createdReportRes.json()) as { report: ContentReportRow };
      assert.equal(createdJson.report.status, 'open');

      // 4c. Regular user attempting moderation queue or action -> 403 Forbidden
      const forbiddenQueue = await fetch(`${base}/api/moderation/reports`, {
        headers: { Authorization: 'Bearer token-regular' },
      });
      assert.equal(forbiddenQueue.status, 403);

      const forbiddenAction = await fetch(`${base}/api/moderation/actions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-regular',
        },
        body: JSON.stringify({
          reportId: createdJson.report.id,
          targetType: 'repository',
          targetId: '11111111-2222-4333-8444-555555555555',
          action: 'hide_repository',
        }),
      });
      assert.equal(forbiddenAction.status, 403);

      // 4d. Moderator user accesses queue (200) and executes audited action (201)
      const modQueue = await fetch(`${base}/api/moderation/reports?status=open`, {
        headers: { Authorization: 'Bearer token-mod' },
      });
      assert.equal(modQueue.status, 200);
      const modQueueJson = (await modQueue.json()) as {
        role: string;
        reports: ContentReportRow[];
      };
      assert.equal(modQueueJson.role, 'moderator');
      assert.equal(modQueueJson.reports.length, 1);

      const modAction = await fetch(`${base}/api/moderation/actions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-mod',
        },
        body: JSON.stringify({
          reportId: createdJson.report.id,
          targetType: 'repository',
          targetId: '11111111-2222-4333-8444-555555555555',
          action: 'hide_repository',
          reason: 'Confirmed unsafe payload',
          nextStatus: 'resolved',
        }),
      });
      assert.equal(modAction.status, 201);
      const modActionJson = (await modAction.json()) as {
        actionRecord: ModerationActionRow;
        updatedReport: ContentReportRow;
      };
      assert.equal(modActionJson.actionRecord.action, 'hide_repository');
      assert.equal(modActionJson.updatedReport.status, 'resolved');

      // 4d-2. Trusted comment moderation path vs regular comment author 403 block
      const targetCommentId = '22222222-3333-4444-8555-666666666666';
      const modRemoveCommentRes = await fetch(`${base}/api/moderation/actions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-mod',
        },
        body: JSON.stringify({
          targetType: 'comment',
          targetId: targetCommentId,
          action: 'remove_comment',
          reason: 'Abusive spam comment',
          nextStatus: 'resolved',
        }),
      });
      assert.equal(modRemoveCommentRes.status, 201);
      assert.equal(commentsState.get(targetCommentId)?.is_hidden, true);

      // Regular comment author cannot restore their own hidden comment via moderation endpoint -> 403
      const regularRestoreCommentRes = await fetch(`${base}/api/moderation/actions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-regular',
        },
        body: JSON.stringify({
          targetType: 'comment',
          targetId: targetCommentId,
          action: 'restore_comment',
          reason: 'Self-restore attempt',
          nextStatus: 'dismissed',
        }),
      });
      assert.equal(regularRestoreCommentRes.status, 403);
      assert.equal(commentsState.get(targetCommentId)?.is_hidden, true);

      // Moderator can restore the comment cleanly -> 201
      const modRestoreCommentRes = await fetch(`${base}/api/moderation/actions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-mod',
        },
        body: JSON.stringify({
          targetType: 'comment',
          targetId: targetCommentId,
          action: 'restore_comment',
          reason: 'Verified clean after edit',
          nextStatus: 'resolved',
        }),
      });
      assert.equal(modRestoreCommentRes.status, 201);
      assert.equal(commentsState.get(targetCommentId)?.is_hidden, false);

      // 4e. Safe /api/health & Security headers
      const healthRes = await fetch(`${base}/api/health`);
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(healthRes.headers.get('x-frame-options'), 'SAMEORIGIN');
      assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.ok(healthRes.headers.get('permissions-policy'));
      const healthBody = (await healthRes.json()) as {
        status: string;
        services: Record<string, boolean>;
      };
      assert.equal(healthBody.status, 'ok');
      assert.equal(typeof healthBody.services.supabaseConfigured, 'boolean');
      assert.equal(typeof healthBody.services.externalR2Configured, 'boolean');

      // 4f. CORS strictness: disallowed origin vs configured origin
      const evilCorsRes = await fetch(`${base}/api/health`, {
        headers: { Origin: 'https://evil.untrusted.example' },
      });
      assert.equal(evilCorsRes.headers.get('access-control-allow-origin'), null);

      const allowedCorsRes = await fetch(`${base}/api/health`, {
        headers: { Origin: 'https://app.huggingmind.test' },
      });
      assert.equal(
        allowedCorsRes.headers.get('access-control-allow-origin'),
        'https://app.huggingmind.test'
      );

      // 4g. Robots.txt and Sitemap.xml
      const robotsRes = await fetch(`${base}/robots.txt`);
      assert.equal(robotsRes.status, 200);
      const robotsText = await robotsRes.text();
      assert.ok(robotsText.includes('Disallow: /moderation'));
      assert.ok(robotsText.includes('Disallow: /settings/'));
      assert.ok(robotsText.includes('Sitemap:'));

      const sitemapRes = await fetch(`${base}/sitemap.xml`);
      assert.equal(sitemapRes.status, 200);
      const sitemapXml = await sitemapRes.text();
      assert.ok(sitemapXml.includes('<loc>'));
      assert.ok(sitemapXml.includes('/models</loc>'));
      assert.ok(sitemapXml.includes('/limits</loc>'));
    } finally {
      if (prevCors === undefined) {
        delete process.env.CORS_ALLOWED_ORIGIN;
      } else {
        process.env.CORS_ALLOWED_ORIGIN = prevCors;
      }
      server.close();
    }
  }
  console.log('✓ Express moderation RBAC, safe health, security headers, CORS, robots.txt & sitemap.xml verified');

  // 5. Route Preservation (404 fix), SEO Metadata & Static Deployment Assets
  {
    assert.equal(normalizeAppPath('/unknown-route-123'), '/unknown-route-123');
    assert.equal(isKnownAppPath('/unknown-route-123'), false);
    assert.equal(normalizeAppPath('/pages/unknown.html'), '/404');
    assert.equal(normalizeAppPath('/limits'), '/limits');
    assert.equal(normalizeAppPath('/moderation'), '/moderation');

    const homeSeo = resolveRouteSeoMetadata('/');
    assert.ok(homeSeo.title.includes('HuggingMind'));
    assert.equal(homeSeo.robots, undefined);

    const notFoundSeo = resolveRouteSeoMetadata('/non-existent-slug');
    assert.ok(notFoundSeo.title.includes('404') || notFoundSeo.title.includes('Not Found'));
    assert.equal(notFoundSeo.robots, 'noindex,nofollow');

    const footerSource = fs.readFileSync(
      path.join(process.cwd(), 'components/PlatformFooter.tsx'),
      'utf8'
    );
    assert.equal(footerSource.includes('powered by Hugging Face'), false);

    const indexHtml = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    assert.equal(indexHtml.includes('powered by Hugging Face'), false);
    assert.ok(indexHtml.includes('application/ld+json'));

    assert.equal(fs.existsSync(path.join(process.cwd(), 'public/robots.txt')), true);
    assert.equal(fs.existsSync(path.join(process.cwd(), 'public/sitemap.xml')), true);
    assert.equal(fs.existsSync(path.join(process.cwd(), 'api/index.ts')), true);
    assert.equal(fs.existsSync(path.join(process.cwd(), 'vercel.json')), true);
  }
  console.log('✓ 404 route preservation, dynamic SEO, footer/index branding, and Vercel deployment files verified');

  console.log('--- Phase 8 Launch Readiness Verification Passed (All Checks Green) ---');
}

runTests().catch((err) => {
  console.error('Phase 8 verification failed:', err);
  process.exit(1);
});
