import assert from 'node:assert/strict';
import http from 'node:http';
import { Socket } from 'node:net';
import handler from '../api/index.ts';
import { searchHubResources } from '../services/huggingface.ts';
import { queryUnifiedCatalog } from '../services/catalogService.ts';
import { redactPreflightSecrets } from '../server/supabaseConfig.ts';
import type { RepositoryRow } from '../types/database.ts';
import { redactHfSecrets } from '../utils/hfNormalizer.ts';
import { clearHubSearchClientCache, fetchHubSearch } from '../utils/hubClient.ts';

function captureLogs<T>(fn: () => Promise<T>): Promise<{ result: T; logs: string[] }> {
  const logs: string[] = [];
  const origWarn = console.warn;
  const origError = console.error;
  console.warn = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
  console.error = (...args: unknown[]) => {
    logs.push(args.map(String).join(' '));
  };
  return fn()
    .then((result) => ({ result, logs }))
    .finally(() => {
      console.warn = origWarn;
      console.error = origError;
    });
}

function makeNativeAuraCraftRepo(): RepositoryRow {
  const now = new Date().toISOString();
  return {
    id: '00000000-0000-4000-8000-0000000000aa',
    owner_id: '00000000-0000-4000-8000-000000000001',
    repo_type: 'model',
    name: 'aura-craft',
    slug: 'aura-craft',
    description: 'Native HuggingMind model repository for creative generation.',
    visibility: 'public',
    task: 'text-generation',
    library: 'transformers',
    sdk: null,
    license: 'mit',
    tags: ['text-generation', 'native'],
    likes_count: 1,
    downloads_count: 0,
    default_branch: 'main',
    created_at: now,
    updated_at: now,
  };
}

async function run() {
  console.log('=== Hugging Face Catalog Resilience Verification ===');

  // 1. Live public HF Hub search WITHOUT HF_API_TOKEN (models, datasets, spaces + query)
  {
    const liveModels = await searchHubResources(
      { type: 'models', query: 'qwen', limit: 3 },
      { tokenOverride: null, skipCache: true }
    );
    assert.equal(liveModels.mode, 'live');
    assert.equal(liveModels.source, 'huggingface-hub');
    assert.ok(liveModels.items.length > 0, 'Expected live external models without HF_API_TOKEN');

    const liveDatasets = await searchHubResources(
      { type: 'datasets', limit: 2 },
      { tokenOverride: null, skipCache: true }
    );
    assert.equal(liveDatasets.mode, 'live');
    assert.ok(liveDatasets.items.length > 0, 'Expected live external datasets without HF_API_TOKEN');

    const liveSpaces = await searchHubResources(
      { type: 'spaces', limit: 2 },
      { tokenOverride: null, skipCache: true }
    );
    assert.equal(liveSpaces.mode, 'live');
    assert.ok(liveSpaces.items.length > 0, 'Expected live external spaces without HF_API_TOKEN');
    console.log(
      `✓ 1. Tokenless public HF Hub live check passed (models=${liveModels.items.length}, datasets=${liveDatasets.items.length}, spaces=${liveSpaces.items.length})`
    );
  }

  // 2. Expired/invalid HF_API_TOKEN -> 401 -> automatic tokenless retry -> succeeds & never leaks secret
  {
    const fakeSecret = 'hf_SecretExpiredTokenValue12345';
    let calls = 0;
    const seenAuthHeaders: Array<string | null> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      calls += 1;
      const headers = new Headers(init?.headers);
      seenAuthHeaders.push(headers.get('authorization'));
      if (calls === 1) {
        return new Response(JSON.stringify({ error: 'Invalid credentials' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify([
          {
            id: 'Qwen/Qwen2.5-7B-Instruct',
            downloads: 50000,
            likes: 1200,
            pipeline_tag: 'text-generation',
            tags: ['text-generation', 'license:apache-2.0'],
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const { result, logs } = await captureLogs(() =>
      searchHubResources(
        { type: 'models', query: 'qwen', limit: 5 },
        { tokenOverride: fakeSecret, fetchFn: mockFetch, skipCache: true }
      )
    );
    assert.equal(calls, 2);
    assert.equal(seenAuthHeaders[0], `Bearer ${fakeSecret}`);
    assert.equal(seenAuthHeaders[1], null);
    assert.equal(result.mode, 'live');
    assert.equal(result.items[0].id, 'Qwen/Qwen2.5-7B-Instruct');
    assert.equal(logs.some((l) => l.includes(fakeSecret)), false);
    console.log('✓ 2. Expired HF_API_TOKEN (401) -> anonymous retry succeeded without leaking secret');
  }

  // 3. Upstream 429 Rate Limit, Timeout, and Network failure handling
  {
    const fakeSecret = 'hf_RateLimitSecret999';
    const rateLimitFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: 'Rate limit exceeded' }), {
        status: 429,
        headers: { 'retry-after': '42', 'content-type': 'application/json' },
      });

    const { result: rlRes, logs: rlLogs } = await captureLogs(() =>
      searchHubResources(
        { type: 'models', limit: 5 },
        { tokenOverride: fakeSecret, fetchFn: rateLimitFetch, skipCache: true }
      )
    );
    assert.equal(rlRes.mode, 'fallback');
    assert.equal(rlRes.errorCode, 'rate_limited');
    assert.equal(rlRes.upstreamStatus, 429);
    assert.equal(rlRes.retryAfterSeconds, 42);
    assert.ok(rlRes.error?.includes('429'));
    assert.equal(rlLogs.some((l) => l.includes(fakeSecret)), false);

    const timeoutFetch: typeof fetch = async () => {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    };
    const { result: toRes } = await captureLogs(() =>
      searchHubResources(
        { type: 'models', limit: 5 },
        { tokenOverride: null, fetchFn: timeoutFetch, skipCache: true }
      )
    );
    assert.equal(toRes.mode, 'fallback');
    assert.equal(toRes.errorCode, 'timeout');

    const networkFetch: typeof fetch = async () => {
      throw new Error(`connect ECONNREFUSED Bearer ${fakeSecret}`);
    };
    const { result: netRes, logs: netLogs } = await captureLogs(() =>
      searchHubResources(
        { type: 'models', limit: 5 },
        { tokenOverride: null, fetchFn: networkFetch, skipCache: true }
      )
    );
    assert.equal(netRes.mode, 'fallback');
    assert.equal(netRes.errorCode, 'network_error');
    assert.equal(netLogs.some((l) => l.includes(fakeSecret)), false);
    assert.ok(redactHfSecrets(`Bearer ${fakeSecret}`).includes('[REDACTED]'));
    assert.ok(redactPreflightSecrets(`token=${fakeSecret}`).includes('[REDACTED]'));
    console.log('✓ 3. Rate limit (429), timeout, network errors, and secret redaction passed');
  }

  // 4. Client fetchHubSearch resilience: Vercel 500 FUNCTION_INVOCATION_FAILED -> direct public HF Hub recovery
  {
    clearHubSearchClientCache();
    const proxy500ThenDirectLive: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('/api/hf/search')) {
        return new Response('A server error has occurred\n\nFUNCTION_INVOCATION_FAILED', {
          status: 500,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        });
      }
      assert.ok(url.startsWith('https://huggingface.co/api/models'));
      return new Response(
        JSON.stringify([
          {
            id: 'meta-llama/Llama-3.1-8B-Instruct',
            downloads: 90000,
            likes: 4300,
            pipeline_tag: 'text-generation',
            tags: ['text-generation', 'license:llama3'],
          },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const recovered = await fetchHubSearch(
      new URLSearchParams({ type: 'models', q: 'llama', limit: '10' }),
      { fetchFn: proxy500ThenDirectLive, skipCache: true }
    );
    assert.equal(recovered.mode, 'live');
    assert.equal(recovered.source, 'huggingface-hub');
    assert.equal(recovered.items.length, 1);
    assert.equal(recovered.items[0].id, 'meta-llama/Llama-3.1-8B-Instruct');
    console.log('✓ 4. Client fetchHubSearch recovered seamlessly from proxy HTTP 500 via direct public HF Hub');
  }

  // 5. Total outage (both proxy 500 and HF unreachable) -> native model mohamedmaqled/aura-craft remains intact
  {
    clearHubSearchClientCache();
    const bothDown: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('/api/hf/search')) {
        return new Response('FUNCTION_INVOCATION_FAILED', { status: 500 });
      }
      return new Response('Service Unavailable', { status: 503 });
    };

    const auraRepo = makeNativeAuraCraftRepo();
    const catalog = await queryUnifiedCatalog(
      { repoType: 'model', sourceFilter: 'all' },
      {
        fetchNative: async () => ({
          items: [
            {
              repository: auraRepo,
              owner: {
                id: auraRepo.owner_id,
                username: 'mohamedmaqled',
                full_name: 'Mohamed Maqled',
                avatar_url: null,
                is_verified: true,
              },
            },
          ],
          totalCount: 1,
          hasMore: false,
        }),
        fetchExternalHf: (params, opts) =>
          fetchHubSearch(params, { ...opts, fetchFn: bothDown, skipCache: true }),
        fetchAiModels: async () => null,
      }
    );

    assert.equal(catalog.nativeCount, 1);
    assert.equal(catalog.externalCount, 0);
    assert.equal(catalog.hfMode, 'fallback');
    assert.equal(catalog.items[0].id, 'mohamedmaqled/aura-craft');
    assert.equal(catalog.warnings.some((w) => w.includes('Request failed with status 500')), false);
    assert.ok(catalog.warnings.length > 0);
    console.log('✓ 5. Native mohamedmaqled/aura-craft remained visible and unblocked during simulated total HF outage');
  }

  // 6. Synthetic Vercel handler with null socket (req.ip guard) + rewritten /api?__vercel_path=hf/search
  {
    const runSynthetic = (socket: Socket | null, url: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = new http.IncomingMessage(socket as any);
        req.method = 'GET';
        req.url = url;
        req.headers = { host: 'hugging-mind-brown.vercel.app' };
        const res = new http.ServerResponse(req);
        const chunks: Buffer[] = [];
        const origWrite = res.write.bind(res);
        const origEnd = res.end.bind(res);
        res.write = ((chunk: any, ...rest: any[]) => {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          return origWrite(chunk, ...rest);
        }) as any;
        res.end = ((chunk?: any, ...rest: any[]) => {
          if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
          return origEnd(chunk, ...rest);
        }) as any;

        try {
          Promise.resolve(handler(req, res)).catch(reject);
        } catch (err) {
          reject(err);
        }
      });

    const nullSocketResp = await runSynthetic(
      null,
      '/api?__vercel_path=hf%2Fsearch&type=models&q=qwen&limit=2'
    );
    assert.equal(nullSocketResp.status, 200);
    const parsed = JSON.parse(nullSocketResp.body);
    assert.ok(parsed.mode === 'live' || parsed.mode === 'fallback');

    const badTypeResp = await runSynthetic(
      new Socket(),
      '/api?__vercel_path=hf%2Fsearch&type=invalid_type'
    );
    assert.equal(badTypeResp.status, 400);
    console.log('✓ 6. Serverless api/index.ts handler passed with null socket and __vercel_path rewrite');
  }

  console.log('ALL HUGGING FACE CATALOG RESILIENCE CHECKS PASSED.');
}

run().catch((err) => {
  console.error('Verification failed:', err);
  process.exit(1);
});
