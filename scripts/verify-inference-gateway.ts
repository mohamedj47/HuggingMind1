import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NextFunction, Request, Response } from 'express';
import { createApp } from '../server/app.ts';
import type { RateLimitStore } from '../server/rateLimit.ts';
import { createApiKey, type ApiKeyLookupRecord, type ApiKeyStoreAdapter } from '../services/apiKeyService.ts';
import { PreviewProvider } from '../services/ai/providers/previewProvider.ts';
import { ServerProviderRegistry } from '../services/ai/registry.ts';
import type { AuthenticatedRequest } from '../services/supabaseServer.ts';
import type {
  AIServerProvider,
  ModelCapabilityMetadata,
  ModelCompatibilityVerification,
  UnifiedChatRequest,
  UnifiedChatResponse,
  UnifiedStreamEvent,
} from '../types/ai.ts';
import type { ApiKeyScope } from '../types/apiKeys.ts';
import type { ApiKeyRow } from '../types/database.ts';

class InMemoryApiKeyStore implements ApiKeyStoreAdapter {
  public readonly rows = new Map<string, ApiKeyRow>();

  async insertKey(input: {
    user_id: string;
    name: string;
    key_prefix: string;
    key_hash: string;
    scopes: ApiKeyScope[];
    expires_at: string | null;
  }): Promise<Omit<ApiKeyRow, 'key_hash'>> {
    const row: ApiKeyRow = {
      id: crypto.randomUUID(),
      user_id: input.user_id,
      name: input.name,
      key_prefix: input.key_prefix,
      key_hash: input.key_hash,
      scopes: [...input.scopes],
      last_used_at: null,
      expires_at: input.expires_at,
      revoked_at: null,
      created_at: new Date().toISOString(),
    };
    this.rows.set(row.id, row);
    const { key_hash: _h, ...safe } = row;
    return { ...safe, scopes: [...safe.scopes] };
  }

  async listKeysByUser(userId: string): Promise<Array<Omit<ApiKeyRow, 'key_hash'>>> {
    return [...this.rows.values()]
      .filter((r) => r.user_id === userId)
      .map(({ key_hash: _h, ...safe }) => ({ ...safe, scopes: [...safe.scopes] }));
  }

  async getKeyByIdForUser(userId: string, keyId: string): Promise<Omit<ApiKeyRow, 'key_hash'> | null> {
    const row = this.rows.get(keyId);
    if (!row || row.user_id !== userId) return null;
    const { key_hash: _h, ...safe } = row;
    return { ...safe, scopes: [...safe.scopes] };
  }

  async updateKeyForUser(
    userId: string,
    keyId: string,
    patch: { name?: string; scopes?: ApiKeyScope[]; revoked_at?: string }
  ): Promise<Omit<ApiKeyRow, 'key_hash'> | null> {
    const row = this.rows.get(keyId);
    if (!row || row.user_id !== userId || row.revoked_at !== null) return null;
    const updated: ApiKeyRow = {
      ...row,
      name: patch.name ?? row.name,
      scopes: patch.scopes ? [...patch.scopes] : [...row.scopes],
      revoked_at: patch.revoked_at ?? row.revoked_at,
    };
    this.rows.set(keyId, updated);
    const { key_hash: _h, ...safe } = updated;
    return { ...safe, scopes: [...safe.scopes] };
  }

  async lookupByHashForValidation(keyHash: string): Promise<ApiKeyLookupRecord | null> {
    for (const row of this.rows.values()) {
      if (row.key_hash === keyHash) {
        return { ...row, scopes: [...row.scopes] };
      }
    }
    return null;
  }

  async touchLastUsed(keyId: string, timestampIso: string): Promise<void> {
    const row = this.rows.get(keyId);
    if (row && row.revoked_at === null) {
      this.rows.set(keyId, { ...row, last_used_at: timestampIso });
    }
  }
}

interface MockCallLog {
  provider: string;
  request: UnifiedChatRequest;
}

function makeModelMeta(
  provider: 'groq' | 'openrouter' | 'huggingface',
  id: string,
  opts?: Partial<ModelCapabilityMetadata>
): ModelCapabilityMetadata {
  return {
    id,
    qualifiedId: `${provider}::${id}`,
    provider,
    source: `${provider}-test`,
    displayName: id,
    ownedBy: provider,
    chatCapable: true,
    streamingSupported: true,
    inputModalities: ['text'],
    outputModalities: ['text'],
    contextWindow: 32768,
    taskLabel: 'Text Generation',
    tier: provider === 'openrouter' && id.endsWith(':free') ? 'free' : 'paid',
    isLive: true,
    ...opts,
  };
}

class MockLiveProvider implements AIServerProvider {
  public readonly runtime = 'server' as const;
  public readonly isLive = true;
  public readonly implemented = true;
  public lastAbortedObserved = false;

  constructor(
    public readonly id: 'groq' | 'openrouter' | 'huggingface',
    public readonly label: string,
    public readonly priority: number,
    private configured: boolean,
    private readonly models: ModelCapabilityMetadata[],
    private readonly callLogs: MockCallLog[],
    private readonly nonChatIds: Set<string> = new Set()
  ) {}

  isConfigured(): boolean {
    return this.configured;
  }

  setConfigured(value: boolean): void {
    this.configured = value;
  }

  supportsStreaming(): boolean {
    return true;
  }

  getCachedModelsCount(): number {
    return this.configured ? this.models.length : 0;
  }

  async listChatModels(): Promise<ModelCapabilityMetadata[]> {
    return this.configured ? this.models : [];
  }

  async verifyModelCompatibility(modelId: string): Promise<ModelCompatibilityVerification> {
    if (!this.configured) {
      return { status: 'unknown', provider: this.id };
    }
    if (this.nonChatIds.has(modelId)) {
      return {
        status: 'incompatible',
        provider: this.id,
        reason: `Model "${modelId}" does not support chat completions.`,
      };
    }
    if (modelId === 'credit-exhausted-model') {
      return {
        status: 'compatible',
        provider: this.id,
        capability: makeModelMeta(this.id, modelId),
      };
    }
    const found = this.models.find((m) => m.id === modelId);
    if (!found) {
      return {
        status: 'incompatible',
        provider: this.id,
        reason: `Model "${modelId}" is not available on "${this.id}".`,
      };
    }
    return { status: 'compatible', provider: this.id, capability: found };
  }

  async complete(request: UnifiedChatRequest): Promise<UnifiedChatResponse> {
    this.callLogs.push({ provider: this.id, request });

    if (request.model === 'credit-exhausted-model') {
      return {
        mode: 'error',
        isLive: false,
        configured: true,
        provider: this.id,
        model: request.model,
        upstreamStatus: 402,
        errorCode: 'credits_exhausted',
        error: 'Provider credits exhausted.',
        normalizedError: {
          code: 'credits_exhausted',
          message: 'Provider credits exhausted.',
          provider: this.id,
          model: request.model,
          upstreamStatus: 402,
          retryable: false,
          failoverEligible: false,
        },
        message: { role: 'assistant', content: 'Provider credits exhausted.' },
      };
    }

    return {
      mode: 'live',
      isLive: true,
      configured: true,
      provider: this.id,
      model: request.model || this.models[0].id,
      message: {
        role: 'assistant',
        content: `reply-from-${this.id}:${request.model}`,
      },
      finishReason: 'stop',
      usage: {
        promptTokens: 12,
        completionTokens: 8,
        totalTokens: 20,
      },
    };
  }

  async *stream(request: UnifiedChatRequest): AsyncIterable<UnifiedStreamEvent> {
    this.callLogs.push({ provider: this.id, request });

    if (request.model === 'slow-abort-model') {
      yield {
        type: 'meta',
        mode: 'live',
        isLive: true,
        configured: true,
        provider: this.id,
        model: request.model,
      };
      yield { type: 'delta', content: 'part-1 ' };

      await new Promise<void>((resolve) => {
        if (request.signal?.aborted) {
          this.lastAbortedObserved = true;
          resolve();
          return;
        }
        const timer = setTimeout(resolve, 4000);
        request.signal?.addEventListener(
          'abort',
          () => {
            this.lastAbortedObserved = true;
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      });
      return;
    }

    yield {
      type: 'meta',
      mode: 'live',
      isLive: true,
      configured: true,
      provider: this.id,
      model: request.model || this.models[0].id,
    };
    yield { type: 'delta', content: 'Hello ' };
    yield { type: 'delta', content: 'Gateway!' };
    yield {
      type: 'done',
      mode: 'live',
      isLive: true,
      configured: true,
      provider: this.id,
      model: request.model || this.models[0].id,
      finishReason: 'stop',
      usage: {
        promptTokens: 9,
        completionTokens: 5,
        totalTokens: 14,
      },
    };
  }
}

async function runGatewayVerification() {
  const prevSecret = process.env.API_KEY_HASH_SECRET;
  const testSecret = 'gateway-verification-hmac-secret-at-least-32-bytes-0123456789';
  process.env.API_KEY_HASH_SECRET = testSecret;

  const store = new InMemoryApiKeyStore();
  const callLogs: MockCallLog[] = [];

  const groqProvider = new MockLiveProvider(
    'groq',
    'Groq',
    1,
    true,
    [
      makeModelMeta('groq', 'llama-3.1-8b-instant'),
      makeModelMeta('groq', 'slow-abort-model'),
    ],
    callLogs,
    new Set(['whisper-large-v3'])
  );

  const openRouterProvider = new MockLiveProvider(
    'openrouter',
    'OpenRouter',
    2,
    true,
    [makeModelMeta('openrouter', 'meta-llama/llama-3.1-8b-instruct:free')],
    callLogs
  );

  // Explicitly unconfigured to verify no silent failover & 503 provider_not_configured
  const hfProvider = new MockLiveProvider(
    'huggingface',
    'Hugging Face Inference Providers',
    3,
    false,
    [makeModelMeta('huggingface', 'Qwen/Qwen2.5-7B-Instruct')],
    callLogs
  );

  const registry = new ServerProviderRegistry();
  registry.register(groqProvider);
  registry.register(openRouterProvider);
  registry.register(hfProvider);
  registry.register(new PreviewProvider());

  let inferenceCallCount = 0;
  let enforceRateLimitAt = 999;
  const inferenceLimitStore: RateLimitStore = {
    isDistributed: false,
    scopeName: 'local-memory',
    consume() {
      inferenceCallCount += 1;
      if (inferenceCallCount > enforceRateLimitAt) {
        return {
          allowed: false,
          limit: enforceRateLimitAt,
          remaining: 0,
          retryAfterSeconds: 42,
          scope: 'local-memory',
        };
      }
      return {
        allowed: true,
        limit: enforceRateLimitAt,
        remaining: Math.max(0, enforceRateLimitAt - inferenceCallCount),
        retryAfterSeconds: 0,
        scope: 'local-memory',
      };
    },
  };

  const userId = '11111111-1111-4111-8111-111111111111';
  const fullInferenceToken = await createApiKey(store, {
    userId,
    name: 'Gateway Inference Key',
    scopes: ['read:inference'],
    expiresInDays: 30,
  });
  const modelsOnlyToken = await createApiKey(store, {
    userId,
    name: 'Models Only Key',
    scopes: ['read:models'],
    expiresInDays: 30,
  });
  const datasetsOnlyToken = await createApiKey(store, {
    userId,
    name: 'Datasets Only Key',
    scopes: ['read:datasets'],
    expiresInDays: 30,
  });
  const revokedToken = await createApiKey(store, {
    userId,
    name: 'Revoked Token',
    scopes: ['read:inference'],
    expiresInDays: 30,
  });
  await store.updateKeyForUser(userId, revokedToken.apiKey.id, {
    revoked_at: new Date().toISOString(),
  });

  // Insert an already-expired token record directly
  const expiredPlaintext = 'hm_live_expiredtokenvalue000000000000000000000000000000';
  const expiredHash = crypto.createHmac('sha256', testSecret).update(expiredPlaintext, 'utf8').digest('hex');
  await store.insertKey({
    user_id: userId,
    name: 'Expired Key',
    key_prefix: expiredPlaintext.slice(0, 14),
    key_hash: expiredHash,
    scopes: ['read:inference'],
    expires_at: new Date(Date.now() - 60_000).toISOString(),
  });

  const app = createApp({
    apiKeyStoreOverride: store,
    aiRegistryOverride: registry,
    v1InferenceRateLimitStore: inferenceLimitStore,
    authMiddlewareOverride: (req: Request, _res: Response, next: NextFunction) => {
      (req as AuthenticatedRequest).authUser = {
        id: userId,
      } as AuthenticatedRequest['authUser'];
      (req as AuthenticatedRequest).accessToken = 'test-access-token';
      return next();
    },
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.on('error', reject);
  });
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Auth rejections (missing, external keys, unknown, revoked, expired)
    const noAuth = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'groq/llama-3.1-8b-instant', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(noAuth.status, 401);
    assert.equal((await noAuth.json()).error.code, 'invalid_api_key');

    for (const externalKey of [
      'hf_mockExternalHuggingFaceToken123456',
      'gsk_mockExternalGroqSecretKey1234567890',
      'sk-or-v1-mockOpenRouterSecret1234567890',
    ]) {
      const extRes = await fetch(`${base}/api/v1/models`, {
        headers: { Authorization: `Bearer ${externalKey}` },
      });
      assert.equal(extRes.status, 401, `External key must be rejected: ${externalKey.slice(0, 6)}`);
      assert.equal((await extRes.json()).error.code, 'invalid_api_key');
    }

    const revokedRes = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${revokedToken.plaintextKey}`,
      },
      body: JSON.stringify({ model: 'groq/llama-3.1-8b-instant', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(revokedRes.status, 401);
    assert.equal((await revokedRes.json()).error.code, 'token_revoked');

    const expiredRes = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${expiredPlaintext}`,
      },
      body: JSON.stringify({ model: 'groq/llama-3.1-8b-instant', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(expiredRes.status, 401);
    assert.equal((await expiredRes.json()).error.code, 'token_expired');

    // 2. Scope enforcement (read:datasets rejected on models/chat; read:models allowed on /models, 403 on /chat/completions)
    const datasetsModels = await fetch(`${base}/api/v1/models`, {
      headers: { Authorization: `Bearer ${datasetsOnlyToken.plaintextKey}` },
    });
    assert.equal(datasetsModels.status, 403);
    assert.equal((await datasetsModels.json()).error.code, 'insufficient_scope');

    const modelsOnlyList = await fetch(`${base}/api/v1/models`, {
      headers: { Authorization: `Bearer ${modelsOnlyToken.plaintextKey}` },
    });
    assert.equal(modelsOnlyList.status, 200);

    const modelsOnlyChat = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${modelsOnlyToken.plaintextKey}`,
      },
      body: JSON.stringify({
        model: 'groq/llama-3.1-8b-instant',
        messages: [{ role: 'user', content: 'hi' }],
        scopes: ['read:inference'], // client spoofing attempt must be ignored
      }),
    });
    assert.equal(modelsOnlyChat.status, 403);
    assert.equal((await modelsOnlyChat.json()).error.code, 'insufficient_scope');

    // 3. GET /api/v1/models returns ONLY live runnable models (no preview, no unconfigured HF)
    const modelsRes = await fetch(`${base}/api/v1/models`, {
      headers: { Authorization: `Bearer ${fullInferenceToken.plaintextKey}` },
    });
    assert.equal(modelsRes.status, 200);
    const modelsJson = (await modelsRes.json()) as {
      object: string;
      data: Array<{ id: string; provider: string; availability: string }>;
    };
    assert.equal(modelsJson.object, 'list');
    const returnedIds = modelsJson.data.map((m) => m.id);
    assert.ok(returnedIds.includes('groq/llama-3.1-8b-instant'));
    assert.ok(returnedIds.includes('openrouter/meta-llama/llama-3.1-8b-instruct:free'));
    assert.ok(!returnedIds.some((id) => id.startsWith('preview')));
    assert.ok(!returnedIds.some((id) => id.startsWith('huggingface/')));

    // 4. Reject Preview model, non-chat model, and unconfigured provider WITHOUT silent failover
    const previewAttempt = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullInferenceToken.plaintextKey}`,
      },
      body: JSON.stringify({
        model: 'preview/huggingmind-preview-simulator',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    });
    assert.equal(previewAttempt.status, 400);
    assert.equal((await previewAttempt.json()).error.code, 'model_not_supported');

    const unconfiguredHfAttempt = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullInferenceToken.plaintextKey}`,
      },
      body: JSON.stringify({
        model: 'huggingface/Qwen/Qwen2.5-7B-Instruct',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    });
    assert.equal(unconfiguredHfAttempt.status, 503);
    assert.equal((await unconfiguredHfAttempt.json()).error.code, 'provider_not_configured');

    const nonChatAttempt = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullInferenceToken.plaintextKey}`,
      },
      body: JSON.stringify({
        model: 'groq/whisper-large-v3',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    });
    assert.equal(nonChatAttempt.status, 400);
    assert.equal((await nonChatAttempt.json()).error.code, 'model_not_supported');

    // 5. Non-streaming OpenAI completions (qualified, legacy ::, unqualified + generation params)
    const beforeCalls = callLogs.length;
    const chatRes = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullInferenceToken.plaintextKey}`,
      },
      body: JSON.stringify({
        model: 'groq/llama-3.1-8b-instant',
        messages: [
          { role: 'developer', content: 'System rule.' },
          { role: 'user', content: [{ type: 'text', text: 'Ping gateway' }] },
        ],
        temperature: 0.35,
        top_p: 0.9,
        max_tokens: 128,
        max_completion_tokens: 100,
        stop: ['END'],
        stream: false,
      }),
    });
    assert.equal(chatRes.status, 200);
    const chatText = await chatRes.text();
    assert.ok(!chatText.includes(testSecret), 'Response must never leak hash secret');
    assert.ok(!chatText.includes(fullInferenceToken.plaintextKey), 'Response must never leak bearer key');
    const chatJson = JSON.parse(chatText) as {
      id: string;
      object: string;
      model: string;
      choices: Array<{ index: number; message: { role: string; content: string }; finish_reason: string }>;
      usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
      huggingmind: { provider: string; resolved_model: string };
    };
    assert.ok(chatJson.id.startsWith('chatcmpl-'));
    assert.equal(chatJson.object, 'chat.completion');
    assert.equal(chatJson.model, 'groq/llama-3.1-8b-instant');
    assert.equal(chatJson.choices[0].message.role, 'assistant');
    assert.equal(chatJson.choices[0].message.content, 'reply-from-groq:llama-3.1-8b-instant');
    assert.equal(chatJson.choices[0].finish_reason, 'stop');
    assert.equal(chatJson.usage.total_tokens, 20);
    assert.equal(chatJson.huggingmind.provider, 'groq');

    assert.equal(callLogs.length, beforeCalls + 1);
    const logged = callLogs[callLogs.length - 1];
    assert.equal(logged.provider, 'groq');
    assert.equal(logged.request.messages[0].role, 'system');
    assert.equal(logged.request.messages[1].content, 'Ping gateway');
    assert.equal(logged.request.temperature, 0.35);
    assert.equal(logged.request.topP, 0.9);
    assert.equal(logged.request.maxTokens, 128);
    assert.equal(logged.request.maxCompletionTokens, 100);
    assert.deepEqual(logged.request.stop, ['END']);

    // Route unqualified model ID to matching live provider (OpenRouter)
    const unqualifiedRes = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullInferenceToken.plaintextKey}`,
      },
      body: JSON.stringify({
        model: 'meta-llama/llama-3.1-8b-instruct:free',
        messages: [{ role: 'user', content: 'Route unqualified' }],
      }),
    });
    assert.equal(unqualifiedRes.status, 200);
    const unqualifiedJson = (await unqualifiedRes.json()) as {
      model: string;
      huggingmind: { provider: string };
    };
    assert.equal(unqualifiedJson.model, 'openrouter/meta-llama/llama-3.1-8b-instruct:free');
    assert.equal(unqualifiedJson.huggingmind.provider, 'openrouter');

    // Upstream credits_exhausted -> 402
    const creditsRes = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullInferenceToken.plaintextKey}`,
      },
      body: JSON.stringify({
        model: 'openrouter/credit-exhausted-model',
        messages: [{ role: 'user', content: 'Test 402' }],
      }),
    });
    assert.equal(creditsRes.status, 402);
    assert.equal((await creditsRes.json()).error.code, 'credits_exhausted');

    // Clear cooldown set by credit-exhausted-model test for openrouter
    registry.clearCooldown('openrouter');

    // 6. SSE Streaming
    const streamRes = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullInferenceToken.plaintextKey}`,
      },
      body: JSON.stringify({
        model: 'groq/llama-3.1-8b-instant',
        messages: [{ role: 'user', content: 'Stream please' }],
        stream: true,
        stream_options: { include_usage: true },
      }),
    });
    assert.equal(streamRes.status, 200);
    assert.match(streamRes.headers.get('content-type') || '', /^text\/event-stream/i);
    const sseRaw = await streamRes.text();
    const lines = sseRaw
      .split('\n\n')
      .map((s) => s.trim())
      .filter(Boolean);
    assert.equal(lines[lines.length - 1], 'data: [DONE]');
    const parsedChunks = lines
      .slice(0, -1)
      .map((line) => JSON.parse(line.replace(/^data:\s*/, '')) as {
        object: string;
        choices: Array<{ delta: { role?: string; content?: string }; finish_reason: string | null }>;
        usage?: { total_tokens: number };
      });
    assert.ok(parsedChunks.every((c) => c.object === 'chat.completion.chunk'));
    const combinedText = parsedChunks.map((c) => c.choices[0]?.delta?.content || '').join('');
    assert.equal(combinedText, 'Hello Gateway!');
    const lastChunk = parsedChunks[parsedChunks.length - 1];
    assert.equal(lastChunk.choices[0].finish_reason, 'stop');
    assert.equal(lastChunk.usage?.total_tokens, 14);

    // 7. Client Disconnect -> Upstream AbortSignal propagation
    groqProvider.lastAbortedObserved = false;
    const abortCtrl = new AbortController();
    const abortFetch = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      signal: abortCtrl.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullInferenceToken.plaintextKey}`,
      },
      body: JSON.stringify({
        model: 'groq/slow-abort-model',
        messages: [{ role: 'user', content: 'Cancel mid stream' }],
        stream: true,
      }),
    });
    assert.equal(abortFetch.status, 200);
    const reader = abortFetch.body!.getReader();
    await reader.read(); // read first SSE chunk
    abortCtrl.abort();
    await reader.cancel().catch(() => {});
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(groqProvider.lastAbortedObserved, true, 'Upstream stream signal must abort when client disconnects');

    // 8. Malformed JSON on /api/v1/* returns OpenAI error JSON
    const malformedJsonRes = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullInferenceToken.plaintextKey}`,
      },
      body: '{invalid json',
    });
    assert.equal(malformedJsonRes.status, 400);
    assert.equal((await malformedJsonRes.json()).error.code, 'invalid_json');

    // 9. When 0 live providers configured: GET /api/v1/models empty + POST returns 503 (NO Preview)
    groqProvider.setConfigured(false);
    openRouterProvider.setConfigured(false);

    const zeroModelsRes = await fetch(`${base}/api/v1/models`, {
      headers: { Authorization: `Bearer ${fullInferenceToken.plaintextKey}` },
    });
    assert.equal(zeroModelsRes.status, 200);
    const zeroModelsJson = (await zeroModelsRes.json()) as { data: unknown[] };
    assert.equal(zeroModelsJson.data.length, 0);

    const zeroChatRes = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullInferenceToken.plaintextKey}`,
      },
      body: JSON.stringify({
        model: 'groq/llama-3.1-8b-instant',
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    });
    assert.equal(zeroChatRes.status, 503);
    assert.equal((await zeroChatRes.json()).error.code, 'provider_not_configured');

    // Restore live providers for rate limit + regression checks
    groqProvider.setConfigured(true);
    openRouterProvider.setConfigured(true);

    // 10. Per-token Rate Limiting (429 + Retry-After)
    enforceRateLimitAt = inferenceCallCount;
    const rateLimitedRes = await fetch(`${base}/api/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fullInferenceToken.plaintextKey}`,
      },
      body: JSON.stringify({
        model: 'groq/llama-3.1-8b-instant',
        messages: [{ role: 'user', content: 'Rate limited' }],
      }),
    });
    assert.equal(rateLimitedRes.status, 429);
    assert.equal(rateLimitedRes.headers.get('retry-after'), '42');
    const rateLimitedJson = (await rateLimitedRes.json()) as {
      error: { type: string; code: string };
    };
    assert.equal(rateLimitedJson.error.type, 'rate_limit_error');
    assert.equal(rateLimitedJson.error.code, 'rate_limit_exceeded');

    // 11. Fail-closed when API_KEY_HASH_SECRET vanishes
    delete process.env.API_KEY_HASH_SECRET;
    const noSecretRes = await fetch(`${base}/api/v1/models`, {
      headers: { Authorization: `Bearer ${fullInferenceToken.plaintextKey}` },
    });
    assert.equal(noSecretRes.status, 503);
    assert.equal((await noSecretRes.json()).error.code, 'auth_service_unavailable');
    process.env.API_KEY_HASH_SECRET = testSecret;

    // 12. Regressions on existing platform routes (/api/ai/*, /api/hf/*, /api/keys)
    const aiStatusRes = await fetch(`${base}/api/ai/status`);
    assert.equal(aiStatusRes.status, 200);
    assert.equal((await aiStatusRes.json()).mode, 'live-ready');

    const aiModelsRes = await fetch(`${base}/api/ai/models`);
    assert.equal(aiModelsRes.status, 200);
    assert.equal((await aiModelsRes.json()).liveAvailable, true);

    const aiChatRes = await fetch(`${base}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'groq',
        model: 'llama-3.1-8b-instant',
        messages: [{ role: 'user', content: 'Regression test' }],
      }),
    });
    assert.equal(aiChatRes.status, 200);
    assert.equal((await aiChatRes.json()).mode, 'live');

    const hfStatusRes = await fetch(`${base}/api/hf/status`);
    assert.equal(hfStatusRes.status, 200);

    const keysListRes = await fetch(`${base}/api/keys`);
    assert.equal(keysListRes.status, 200);
    const keysListJson = (await keysListRes.json()) as { keys: Array<Record<string, unknown>> };
    assert.ok(keysListJson.keys.length >= 4);
    assert.ok(keysListJson.keys.every((k) => k.key_hash === undefined && k.plaintextKey === undefined));

    console.log(
      '✓ Universal Inference Gateway verification passed (auth, scopes, live-only /models, completions, SSE, disconnect abort, rate limit, fail-closed, regressions)'
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevSecret === undefined) delete process.env.API_KEY_HASH_SECRET;
    else process.env.API_KEY_HASH_SECRET = prevSecret;
  }
}

runGatewayVerification().catch((err) => {
  console.error('✗ Universal Inference Gateway verification failed:', err);
  process.exit(1);
});
