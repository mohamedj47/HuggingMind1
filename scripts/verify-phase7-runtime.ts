import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { NextFunction, Request, Response } from 'express';
import {
  SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES,
  assertValidRepoFileSize,
} from '../lib/repoStorageConfig.ts';
import { createApp } from '../server/app.ts';
import {
  createPresignedR2Url,
  getServerStorageCapabilities,
  readR2Config,
} from '../server/r2Storage.ts';
import { PreviewProvider } from '../services/ai/providers/previewProvider.ts';
import { ServerProviderRegistry } from '../services/ai/registry.ts';
import {
  browserAiRuntime,
  detectBrowserDeviceCapabilities,
  validateBrowserModelSource,
} from '../services/browserAiRuntime.ts';
import {
  discoverOllamaModels,
  getOllamaSetupGuidance,
  streamOllamaChat,
  validateOllamaBaseUrl,
} from '../services/ollamaRuntime.ts';
import { isOwnedRepoStoragePath } from '../services/repositoryService.ts';
import {
  getFreeFirstStorageCapabilities,
  isR2StoragePath,
  stripR2StoragePrefix,
} from '../services/storageAdapter.ts';
import type { AuthenticatedRequest } from '../services/supabaseServer.ts';
import type { AIProviderId, ModelCapabilityMetadata } from '../types/ai.ts';
import {
  createConversation,
  loadAndMigrateConversations,
  saveConversations,
} from '../utils/chatStorage.ts';
import {
  getCompatibleFailoverCandidates,
  resolveInitialModelSelection,
} from '../utils/chatUiHelpers.ts';
import { evaluateModelCompatibility } from '../utils/modelCompatibility.ts';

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
  console.log('--- Phase 7 Native AI Runtime & Local Execution Verification Starting ---');

  // 1. Browser Device Capabilities & Model Source Validation
  {
    const caps = await detectBrowserDeviceCapabilities();
    assert.equal(caps.webgpuSupported, false);
    assert.equal(caps.deviceMemoryHintGb, null);
    assert.ok(caps.limitationsNote.includes('VRAM'));

    const validCurated = validateBrowserModelSource('browser-local::HuggingFaceTB/SmolLM2-135M-Instruct');
    assert.equal(validCurated.valid, true);
    assert.equal(validCurated.isVerifiedCurated, true);
    assert.equal(validCurated.cleanedModelId, 'HuggingFaceTB/SmolLM2-135M-Instruct');

    const validCustomHf = validateBrowserModelSource('onnx-community/Phi-3.5-mini-instruct-onnx');
    assert.equal(validCustomHf.valid, true);
    assert.equal(validCustomHf.isVerifiedCurated, false);

    assert.equal(validateBrowserModelSource('javascript:alert(1)').valid, false);
    assert.equal(validateBrowserModelSource('https://evil.example/model.onnx').valid, false);
    assert.equal(validateBrowserModelSource('file:///etc/passwd').valid, false);
    assert.equal(validateBrowserModelSource('owner/../escape').valid, false);

    const listed = browserAiRuntime.listVerifiedModels();
    assert.ok(listed.length >= 3);
    assert.ok(listed.every((m) => m.provider === 'browser-local' && m.streamingSupported));

    await assert.rejects(
      browserAiRuntime.loadModel({ modelId: 'javascript:alert(1)' }),
      /verified Hugging Face ONNX/i
    );
  }
  console.log('✓ 1. Browser runtime device probe & ONNX source validation passed');

  // 2. Model Compatibility Registry
  {
    const curatedCompat = evaluateModelCompatibility({
      modelId: 'HuggingFaceTB/SmolLM2-135M-Instruct',
    });
    assert.equal(curatedCompat.browser.status, 'compatible');
    assert.equal(curatedCompat.browser.webgpuCompatible, 'compatible');
    assert.equal(curatedCompat.ollama.status, 'incompatible');
    assert.deepEqual(curatedCompat.formats, ['onnx']);

    const customOnnxCompat = evaluateModelCompatibility({
      modelId: 'custom-org/tiny-chat-onnx',
      task: 'text-generation',
      files: [
        { path: 'onnx/model_q4f16.onnx', sizeBytes: 120 * 1024 * 1024 },
        { path: 'config.json', sizeBytes: 1024 },
        { path: 'tokenizer.json', sizeBytes: 256 * 1024 },
      ],
      configSummary: { modelType: 'qwen2', maxPositionEmbeddings: 4096 },
    });
    assert.equal(customOnnxCompat.browser.status, 'compatible');
    assert.equal(customOnnxCompat.architecture, 'qwen2');
    assert.equal(customOnnxCompat.contextLength, 4096);
    assert.equal(customOnnxCompat.quantization, 'q4f16');

    const safetensorsCompat = evaluateModelCompatibility({
      modelId: 'meta-llama/Llama-3.1-8B-Instruct',
      files: [
        { path: 'model-00001-of-00004.safetensors', sizeBytes: 4_000_000_000 },
        { path: 'config.json', sizeBytes: 1024 },
      ],
    });
    assert.equal(safetensorsCompat.browser.status, 'incompatible');
    assert.ok(safetensorsCompat.browser.reason.includes('SafeTensors'));

    const ggufCompat = evaluateModelCompatibility({
      modelId: 'bartowski/Qwen2.5-7B-Instruct-GGUF',
      files: [{ path: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf', sizeBytes: 4_500_000_000 }],
    });
    assert.equal(ggufCompat.browser.status, 'incompatible');
    assert.equal(ggufCompat.ollama.status, 'compatible');
    assert.ok(ggufCompat.ollama.suggestedCommand?.includes('ollama create'));

    // Strictly return 'unknown' instead of guessing from misleading model name
    const ambiguousCompat = evaluateModelCompatibility({
      modelId: 'random-user/gpt-4-turbo-clone',
      files: [{ path: 'README.md', sizeBytes: 512 }],
    });
    assert.equal(ambiguousCompat.browser.status, 'unknown');
    assert.equal(ambiguousCompat.ollama.status, 'unknown');
    assert.equal(ambiguousCompat.apiProviders.status, 'unknown');

    const apiMatchModel: ModelCapabilityMetadata = {
      id: 'llama-3.3-70b-versatile',
      qualifiedId: 'groq::llama-3.3-70b-versatile',
      provider: 'groq',
      source: 'groq',
      displayName: 'Llama 3.3 70B',
      ownedBy: 'Meta',
      chatCapable: true,
      streamingSupported: true,
      inputModalities: ['text'],
      outputModalities: ['text'],
      taskLabel: 'Chat',
      tier: 'free',
      isLive: true,
    };
    const apiCompat = evaluateModelCompatibility({
      modelId: 'llama-3.3-70b-versatile',
      gatewayMatches: [apiMatchModel],
      ollamaAvailableModels: ['llama3.2:latest'],
    });
    assert.equal(apiCompat.apiProviders.status, 'compatible');
    assert.deepEqual(apiCompat.apiProviders.providers, ['groq']);
  }
  console.log('✓ 2. Model Compatibility Registry rules (no name guessing) passed');

  // 3. Local Ollama Client Runtime (URL validation, discovery mock, CORS handling, NDJSON stream & Abort)
  {
    assert.equal(validateOllamaBaseUrl('http://localhost:11434').valid, true);
    assert.equal(validateOllamaBaseUrl('http://127.0.0.1:11434/').normalizedUrl, 'http://127.0.0.1:11434');
    assert.equal(validateOllamaBaseUrl('javascript:alert(1)').valid, false);
    assert.equal(validateOllamaBaseUrl('http://user:pass@localhost:11434').valid, false);
    assert.equal(validateOllamaBaseUrl('http://169.254.169.254').valid, false);

    const guidance = getOllamaSetupGuidance('https://huggingmind.example');
    assert.ok(guidance.linuxCommand.includes('OLLAMA_ORIGINS="https://huggingmind.example"'));

    const discovered = await discoverOllamaModels('http://localhost:11434', {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            models: [
              {
                name: 'llama3.2:3b',
                size: 2_147_483_648,
                details: { format: 'gguf', family: 'llama', parameter_size: '3.2B', quantization_level: 'Q4_K_M' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    assert.equal(discovered.connected, true);
    assert.equal(discovered.models.length, 1);
    assert.equal(discovered.models[0].provider, 'ollama');
    assert.equal(discovered.models[0].qualifiedId, 'ollama::llama3.2:3b');

    const corsBlocked = await discoverOllamaModels('http://localhost:11434', {
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    assert.equal(corsBlocked.connected, false);
    assert.equal(corsBlocked.corsLikelyBlocked, true);
    assert.ok(corsBlocked.error?.includes('OLLAMA_ORIGINS'));

    // NDJSON streaming split across chunk boundary
    const encoder = new TextEncoder();
    const ndjsonParts = [
      '{"message":{"role":"assistant","content":"Hello "},"done":false}\n{"mess',
      'age":{"role":"assistant","content":"world!"},"done":false}\n',
      '{"message":{"role":"assistant","content":""},"done":true,"done_reason":"stop","prompt_eval_count":12,"eval_count":5}\n',
    ];
    let idx = 0;
    const streamRes = new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (idx < ndjsonParts.length) {
            controller.enqueue(encoder.encode(ndjsonParts[idx++]));
          } else {
            controller.close();
          }
        },
      }),
      { status: 200 }
    );

    const deltas: string[] = [];
    let usageOut: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | undefined;
    for await (const ev of streamOllamaChat({
      baseUrl: 'http://localhost:11434',
      model: 'ollama::llama3.2:3b',
      messages: [{ role: 'user', content: 'Hi' }],
      fetchImpl: async () => streamRes,
    })) {
      if (ev.type === 'delta') deltas.push(ev.content);
      if (ev.type === 'done') usageOut = ev.usage;
    }
    assert.equal(deltas.join(''), 'Hello world!');
    assert.deepEqual(usageOut, { promptTokens: 12, completionTokens: 5, totalTokens: 17 });
  }
  console.log('✓ 3. Local Ollama validation, /api/tags discovery, CORS hint & NDJSON streaming passed');

  // 4. ChatHub Multi-Runtime Persistence & Seamless Switching
  {
    const memStorage = new MemoryStorage();
    let conv = createConversation('groq', 'llama-3.3-70b-versatile', 'groq::llama-3.3-70b-versatile');
    conv = {
      ...conv,
      messages: [
        { id: 'u1', role: 'user', content: 'Explain transformers', createdAt: 1000 },
        {
          id: 'a1',
          role: 'assistant',
          content: 'Attention mechanisms...',
          createdAt: 1001,
          mode: 'live',
          provider: 'groq',
          modelUsed: 'llama-3.3-70b-versatile',
        },
        // Switch runtime mid-conversation to browser-local
        {
          id: 'a2',
          role: 'assistant',
          content: 'Continuing in browser WebGPU!',
          createdAt: 1002,
          mode: 'local-browser',
          provider: 'browser-local',
          modelUsed: 'HuggingFaceTB/SmolLM2-135M-Instruct',
        },
        // Switch runtime again to local Ollama
        {
          id: 'a3',
          role: 'assistant',
          content: 'Continuing on local Ollama!',
          createdAt: 1003,
          mode: 'local-ollama',
          provider: 'ollama',
          modelUsed: 'qwen2.5:7b',
        },
      ],
      provider: 'ollama',
      model: 'qwen2.5:7b',
      qualifiedId: 'ollama::qwen2.5:7b',
    };

    saveConversations(memStorage, [conv]);
    const reloaded = loadAndMigrateConversations(memStorage, {
      provider: 'legacy-unknown',
      model: '',
    });
    assert.equal(Boolean(reloaded.corruptRecovery), false);
    assert.equal(reloaded.conversations.length, 1);
    assert.equal(reloaded.conversations[0].provider, 'ollama');
    assert.equal(reloaded.conversations[0].messages.length, 4);
    assert.equal(reloaded.conversations[0].messages[1].mode, 'live');
    assert.equal(reloaded.conversations[0].messages[2].mode, 'local-browser');
    assert.equal(reloaded.conversations[0].messages[3].mode, 'local-ollama');

    const resolvedBrowser = resolveInitialModelSelection(
      'browser-local::HuggingFaceTB/SmolLM2-135M-Instruct',
      [],
      []
    );
    assert.equal(resolvedBrowser.provider, 'browser-local');
    assert.equal(resolvedBrowser.model, 'HuggingFaceTB/SmolLM2-135M-Instruct');

    const resolvedOllama = resolveInitialModelSelection('ollama::llama3.2:latest', [], []);
    assert.equal(resolvedOllama.provider, 'ollama');
    assert.equal(resolvedOllama.model, 'llama3.2:latest');

    const failoverCands = getCompatibleFailoverCandidates(
      'groq',
      [
        ...browserAiRuntime.listVerifiedModels(),
        {
          id: 'meta-llama/llama-3.1-8b-instruct:free',
          qualifiedId: 'openrouter::meta-llama/llama-3.1-8b-instruct:free',
          provider: 'openrouter',
          source: 'openrouter',
          displayName: 'Llama 3.1 8B',
          ownedBy: 'Meta',
          chatCapable: true,
          streamingSupported: true,
          inputModalities: ['text'],
          outputModalities: ['text'],
          taskLabel: 'Chat',
          tier: 'free',
          isLive: true,
        },
      ],
      [
        {
          id: 'groq',
          label: 'Groq',
          runtime: 'server',
          implemented: true,
          hasPricingMetadata: true,
          supportsStreaming: true,
          isLive: true,
          configured: true,
          available: true,
          coolingDown: false,
          modelsCount: 1,
        },
        {
          id: 'openrouter',
          label: 'OpenRouter',
          runtime: 'server',
          implemented: true,
          hasPricingMetadata: true,
          supportsStreaming: true,
          isLive: true,
          configured: true,
          available: true,
          coolingDown: false,
          modelsCount: 1,
        },
      ]
    );
    assert.equal(failoverCands.some((c) => c.provider === 'browser-local'), false);
    assert.equal(failoverCands.some((c) => c.provider === 'ollama'), false);
    assert.equal(failoverCands.some((c) => c.provider === 'openrouter'), true);
  }
  console.log('✓ 4. ChatHub multi-runtime history preservation & failover exclusion passed');

  // 5. Server Storage Adapter, AWS SigV4 Presigning & Express Route Security Boundaries
  {
    // Unconfigured R2 preserves 50 MiB Free-First Supabase cap
    const capsFree = getFreeFirstStorageCapabilities();
    assert.equal(capsFree.activeProvider, 'supabase-free');
    assert.equal(capsFree.maxFileSizeBytes, SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES);
    assert.throws(() => assertValidRepoFileSize(SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES + 1));

    const serverCapsUnset = getServerStorageCapabilities({});
    assert.equal(serverCapsUnset.activeProvider, 'supabase-free');
    assert.equal(serverCapsUnset.externalStorageConfigured, false);
    assert.equal(serverCapsUnset.maxFileSizeBytes, SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES);

    // Ownership checks support canonical r2:// paths and block cross-owner / traversal
    const ownerId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
    const otherOwnerId = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002';
    const repoId = 'cccccccc-cccc-4ccc-8ccc-000000000003';
    const versionId = 'dddddddd-dddd-4ddd-8ddd-000000000004';

    const validR2Path = `r2://${ownerId}/${repoId}/${versionId}/weights/model.safetensors`;
    assert.equal(isR2StoragePath(validR2Path), true);
    assert.equal(stripR2StoragePrefix(validR2Path), `${ownerId}/${repoId}/${versionId}/weights/model.safetensors`);
    assert.equal(isOwnedRepoStoragePath(validR2Path, ownerId, repoId), true);
    assert.equal(isOwnedRepoStoragePath(`r2://${otherOwnerId}/${repoId}/${versionId}/model.safetensors`, ownerId, repoId), false);
    assert.equal(isOwnedRepoStoragePath(`r2://${ownerId}/${repoId}/${versionId}/../secret.bin`, ownerId, repoId), false);

    // Mock R2 configuration SigV4 presigner checks
    const testR2Secret = 'TEST_ONLY_SECRET_DO_NOT_LEAK_IN_URL';
    const testR2KeyId = 'TEST_R2_ACCESS_KEY_ID_123';
    const mockR2Config = readR2Config({
      R2_ACCOUNT_ID: 'acc123456',
      R2_BUCKET_NAME: 'huggingmind-weights',
      R2_ACCESS_KEY_ID: testR2KeyId,
      R2_SECRET_ACCESS_KEY: testR2Secret,
      R2_MAX_FILE_SIZE_BYTES: String(2 * 1024 * 1024 * 1024),
    });
    assert.equal(mockR2Config.configured, true);
    assert.equal(mockR2Config.endpoint, 'https://acc123456.r2.cloudflarestorage.com');
    assert.equal(mockR2Config.maxFileSizeBytes, 2 * 1024 * 1024 * 1024);

    const signedPut = createPresignedR2Url(mockR2Config, {
      method: 'PUT',
      objectKey: validR2Path,
      expiresInSeconds: 600,
      contentType: 'application/octet-stream',
      now: new Date('2026-12-09T10:00:00.000Z'),
    });
    assert.ok(signedPut.signedUrl.startsWith('https://acc123456.r2.cloudflarestorage.com/huggingmind-weights/'));
    assert.ok(signedPut.signedUrl.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'));
    assert.ok(signedPut.signedUrl.includes('X-Amz-SignedHeaders=content-type%3Bhost'));
    assert.ok(signedPut.signedUrl.includes('X-Amz-Signature='));
    assert.equal(signedPut.signedUrl.includes(testR2Secret), false);

    assert.throws(() =>
      createPresignedR2Url(mockR2Config, {
        method: 'GET',
        objectKey: `${ownerId}/${repoId}/../escape.gguf`,
      })
    );

    // Express HTTP tests for /api/ai/models separation & R2 endpoints
    const registry = new ServerProviderRegistry();
    registry.register(new PreviewProvider());
    const fakeAuth = (req: Request, _res: Response, next: NextFunction) => {
      (req as AuthenticatedRequest).authUser = { id: ownerId } as never;
      (req as AuthenticatedRequest).accessToken = 'fake-jwt-for-test';
      next();
    };
    const testApp = createApp({
      aiRegistryOverride: registry,
      authMiddlewareOverride: fakeAuth,
      attachErrorHandlers: false,
    });
    const server = await new Promise<ReturnType<typeof testApp.listen>>((resolve) => {
      const s = testApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Server refuses browser-local and ollama queries on /api/ai/models
      for (const localProv of ['browser-local', 'ollama'] as AIProviderId[]) {
        const res = await fetch(`${baseUrl}/api/ai/models?provider=${localProv}`);
        assert.equal(res.status, 400);
      }

      // Unconfigured R2 capabilities & 503 gate
      const prevEnv = { ...process.env };
      delete process.env.R2_ACCOUNT_ID;
      delete process.env.S3_ENDPOINT;
      delete process.env.R2_ACCESS_KEY_ID;
      delete process.env.R2_SECRET_ACCESS_KEY;
      delete process.env.R2_BUCKET_NAME;

      try {
        const capRes = await fetch(`${baseUrl}/api/storage/capabilities`);
        assert.equal(capRes.status, 200);
        const capJson = (await capRes.json()) as {
          activeProvider: string;
          maxFileSizeBytes: number;
          externalStorageConfigured: boolean;
        };
        assert.equal(capJson.activeProvider, 'supabase-free');
        assert.equal(capJson.maxFileSizeBytes, SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES);
        assert.equal(capJson.externalStorageConfigured, false);

        const presignUnconfigured = await fetch(`${baseUrl}/api/storage/r2/presign-upload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ repositoryId: repoId, versionId, filePath: 'm.gguf', sizeBytes: 100 }),
        });
        assert.equal(presignUnconfigured.status, 503);

        // Configured R2: capabilities exposes no secrets & cross-owner delete returns 403
        process.env.R2_ACCOUNT_ID = 'acc123456';
        process.env.R2_BUCKET_NAME = 'huggingmind-weights';
        process.env.R2_ACCESS_KEY_ID = testR2KeyId;
        process.env.R2_SECRET_ACCESS_KEY = testR2Secret;

        const r2CapRes = await fetch(`${baseUrl}/api/storage/capabilities`);
        assert.equal(r2CapRes.status, 200);
        const r2CapText = await r2CapRes.text();
        assert.equal(r2CapText.includes(testR2Secret), false);
        assert.equal(r2CapText.includes(testR2KeyId), false);
        const r2CapJson = JSON.parse(r2CapText) as { activeProvider: string; externalStorageConfigured: boolean };
        assert.equal(r2CapJson.activeProvider, 'cloudflare-r2');
        assert.equal(r2CapJson.externalStorageConfigured, true);

        const crossOwnerDelete = await fetch(`${baseUrl}/api/storage/r2/delete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            storagePaths: [`r2://${otherOwnerId}/${repoId}/${versionId}/weights.gguf`],
          }),
        });
        assert.equal(crossOwnerDelete.status, 403);
      } finally {
        process.env = prevEnv;
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  }
  console.log('✓ 5. R2/S3 SigV4 presigner, 50 MiB gate, zero-secret exposure & auth boundaries passed');

  console.log('ALL PHASE 7 NATIVE AI RUNTIME VERIFICATION TESTS PASSED');
}

runTests().catch((err) => {
  console.error('Phase 7 verification failed:', err);
  process.exit(1);
});
