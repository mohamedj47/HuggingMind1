import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  REPO_FILES_BUCKET,
  SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES,
  assertValidRepoFileSize,
  resolveRepoFileSizeLimitBytes,
} from '../lib/repoStorageConfig';
import {
  deduplicateCatalogItems,
  mapHfItemToCatalogItem,
  mapNativeRepositoryToCatalogItem,
  queryUnifiedCatalog,
} from '../services/catalogService';
import { SmartDownloadManager, type DownloadTask } from '../services/downloadManager';
import {
  assertSafeRelativePathInput,
  composeRepoTargetFilePath,
  executeSafeFileUpload,
  getPublicRepositories,
} from '../services/repositoryService';
import {
  SupabaseRepoStorageAdapter,
  getFreeFirstStorageCapabilities,
} from '../services/storageAdapter';
import type { RepositoryFileRow, RepositoryRow } from '../types/database';
import {
  inferColumnsFromRows,
  inspectParquetBinaryHeader,
  parseCsvOrTsvText,
  parseDatasetTextContent,
} from '../utils/datasetParser';
import { validateRepoFileHeader, validateRepoUploadBlob } from '../utils/fileValidation';
import {
  extractYamlFrontmatter,
  parseSafeMarkdown,
  sanitizeMarkdownUrl,
} from '../utils/safeMarkdown';
import {
  STARTER_SPACE_TEMPLATES,
  analyzeSpaceRuntime,
  buildSandboxedSpaceSrcDoc,
  sanitizeSafeExternalSpaceUrl,
} from '../utils/spaceRuntime';

function utf8Bytes(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

function sha256HexSync(data: Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

async function waitForTaskCondition(
  manager: SmartDownloadManager,
  id: string,
  predicate: (task: DownloadTask) => boolean,
  timeoutMs = 3000
): Promise<DownloadTask> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const t = manager.getTask(id);
    if (t && predicate(t)) return t;
    await new Promise((r) => setTimeout(r, 15));
  }
  const last = manager.getTask(id);
  throw new Error(`Timed out waiting for download task condition; last status=${last?.status}, error=${last?.error}`);
}

function makeMockRepository(overrides: Partial<RepositoryRow> = {}): RepositoryRow {
  const now = new Date().toISOString();
  return {
    id: overrides.id ?? '11111111-1111-4111-8111-000000000001',
    owner_id: overrides.owner_id ?? '22222222-2222-4222-8222-000000000001',
    name: overrides.name ?? 'Test Repo',
    slug: overrides.slug ?? 'test-repo',
    repo_type: overrides.repo_type ?? 'model',
    visibility: overrides.visibility ?? 'public',
    description: overrides.description ?? 'Native HuggingMind repository',
    task: overrides.task ?? 'text-generation',
    library: overrides.library ?? 'transformers',
    sdk: overrides.sdk ?? null,
    tags: overrides.tags ?? ['llm', 'native'],
    license: overrides.license ?? 'apache-2.0',
    default_branch: overrides.default_branch ?? 'main',
    likes_count: overrides.likes_count ?? 12,
    downloads_count: overrides.downloads_count ?? 45,
    created_at: overrides.created_at ?? now,
    updated_at: overrides.updated_at ?? now,
  };
}

function makeMockFile(filePath: string, sizeBytes = 128): RepositoryFileRow {
  return {
    id: `33333333-3333-4333-8333-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`,
    repository_id: '11111111-1111-4111-8111-000000000001',
    version_id: '44444444-4444-4444-8444-000000000001',
    uploaded_by: '22222222-2222-4222-8222-000000000001',
    file_path: filePath,
    storage_path: `22222222-2222-4222-8222-000000000001/11111111-1111-4111-8111-000000000001/44444444-4444-4444-8444-000000000001/${filePath}`,
    size_bytes: sizeBytes,
    mime_type: 'text/plain; charset=utf-8',
    sha256: null,
    created_at: new Date().toISOString(),
  };
}

async function runTests() {
  console.log('--- Phase 6 Hub Verification Starting ---');

  // 1. File validation tests
  {
    const csvOk = validateRepoFileHeader({
      fileName: 'train.csv',
      sizeBytes: 64,
      headerBytes: utf8Bytes('prompt,label\n"hello, world",1\n'),
    });
    assert.equal(csvOk.valid, true);
    assert.equal(csvOk.detectedKind, 'csv');
    assert.equal(csvOk.normalizedMimeType, 'text/csv; charset=utf-8');

    const jsonOk = validateRepoFileHeader({
      fileName: 'config.json',
      sizeBytes: 42,
      headerBytes: utf8Bytes('{"model_type":"llama","hidden_size":4096}'),
    });
    assert.equal(jsonOk.valid, true);
    assert.equal(jsonOk.detectedKind, 'json');

    const jsonlOk = validateRepoFileHeader({
      fileName: 'samples.jsonl',
      sizeBytes: 30,
      headerBytes: utf8Bytes('{"text":"hi"}\n{"text":"bye"}\n'),
    });
    assert.equal(jsonlOk.valid, true);
    assert.equal(jsonlOk.detectedKind, 'jsonl');

    const parquetOk = validateRepoFileHeader({
      fileName: 'data.parquet',
      sizeBytes: 128,
      headerBytes: utf8Bytes('PAR1xxxx'),
    });
    assert.equal(parquetOk.valid, true);
    assert.equal(parquetOk.detectedKind, 'parquet');

    const parquetBad = validateRepoFileHeader({
      fileName: 'fake.parquet',
      sizeBytes: 128,
      headerBytes: utf8Bytes('NOTPARQUET'),
    });
    assert.equal(parquetBad.valid, false);

    const ggufOk = validateRepoFileHeader({
      fileName: 'model-q4.gguf',
      sizeBytes: 256,
      headerBytes: utf8Bytes('GGUF\x03\x00\x00\x00'),
    });
    assert.equal(ggufOk.valid, true);
    assert.equal(ggufOk.detectedKind, 'gguf');

    const safetensorsHeader = new Uint8Array(16);
    safetensorsHeader[0] = 8;
    safetensorsHeader[8] = 0x7b; // '{'
    const stOk = validateRepoFileHeader({
      fileName: 'model.safetensors',
      sizeBytes: 256,
      headerBytes: safetensorsHeader,
    });
    assert.equal(stOk.valid, true);
    assert.equal(stOk.detectedKind, 'safetensors');

    const exeRejected = validateRepoFileHeader({
      fileName: 'payload.exe',
      sizeBytes: 100,
      headerBytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]),
    });
    assert.equal(exeRejected.valid, false);

    const mzDisguisedAsCsv = validateRepoFileHeader({
      fileName: 'harmless.csv',
      sizeBytes: 100,
      headerBytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]),
    });
    assert.equal(mzDisguisedAsCsv.valid, false);

    const elfDisguisedAsTxt = validateRepoFileHeader({
      fileName: 'notes.txt',
      sizeBytes: 100,
      headerBytes: new Uint8Array([0x7f, 0x45, 0x4c, 0x46]),
    });
    assert.equal(elfDisguisedAsTxt.valid, false);

    const htmlInCsv = validateRepoFileHeader({
      fileName: 'bad.csv',
      sizeBytes: 64,
      headerBytes: utf8Bytes('<script>alert(1)</script>'),
    });
    assert.equal(htmlInCsv.valid, false);

    const htmlInJson = validateRepoFileHeader({
      fileName: 'bad.json',
      sizeBytes: 64,
      headerBytes: utf8Bytes('<!DOCTYPE html><html></html>'),
    });
    assert.equal(htmlInJson.valid, false);

    const nulInMd = validateRepoFileHeader({
      fileName: 'README.md',
      sizeBytes: 12,
      headerBytes: new Uint8Array([0x23, 0x20, 0x48, 0x00, 0x69]),
    });
    assert.equal(nulInMd.valid, false);

    const oversized = validateRepoFileHeader({
      fileName: 'weights.safetensors',
      sizeBytes: SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES + 1,
      headerBytes: safetensorsHeader,
    });
    assert.equal(oversized.valid, false);

    const blobCheck = await validateRepoUploadBlob(
      'dataset.csv',
      new Blob(['a,b\n1,2\n'], { type: 'text/html' })
    );
    assert.equal(blobCheck.valid, true);
    assert.equal(blobCheck.normalizedMimeType, 'text/csv; charset=utf-8');
  }
  console.log('✓ 1. File validation checks passed');

  // 2. Safe Markdown & YAML frontmatter tests
  {
    const mdRaw = `---
license: apache-2.0
language:
  - en
  - ar
tags: [llm, quantized]
---
# Model Card

Safe [link](https://huggingface.co) and [bad](javascript:alert(1)) and ![pic](data:text/html,<script>alert(1)</script>).

| Metric | Score |
| --- | --- |
| MMLU | 74.2 |

- First item
- Second item

\`\`\`ts
const x = 1;
\`\`\`
`;
    const fm = extractYamlFrontmatter(mdRaw);
    assert.equal(fm.metadata.license, 'apache-2.0');
    assert.deepEqual(fm.metadata.language, ['en', 'ar']);
    assert.deepEqual(fm.metadata.tags, ['llm', 'quantized']);

    const blocks = parseSafeMarkdown(fm.body);
    assert.equal(blocks[0].type, 'heading');
    assert.ok(blocks.some((b) => b.type === 'table'));
    assert.ok(blocks.some((b) => b.type === 'list'));
    assert.ok(blocks.some((b) => b.type === 'code' && b.lang === 'ts'));

    const para = blocks.find((b) => b.type === 'paragraph');
    assert.ok(para && para.type === 'paragraph');
    const serialized = JSON.stringify(para);
    assert.ok(serialized.includes('https://huggingface.co'));
    assert.equal(serialized.includes('javascript:'), false);
    assert.equal(serialized.includes('data:text/html'), false);

    assert.equal(sanitizeMarkdownUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeMarkdownUrl('data:text/html;base64,abc'), null);
    assert.equal(sanitizeMarkdownUrl('//evil.example.com/x'), null);
    assert.equal(sanitizeMarkdownUrl('https://example.com/docs'), 'https://example.com/docs');
    assert.equal(sanitizeMarkdownUrl('/models/org/repo'), '/models/org/repo');
    assert.equal(sanitizeMarkdownUrl('#benchmark'), '#benchmark');
  }
  console.log('✓ 2. Safe Markdown & YAML frontmatter checks passed');

  // 3. Dataset Parser & Honest Parquet Header Inspection tests
  {
    const csvSample = `id,prompt,score,active,created,meta
1,"Hello, ""world""",0.95,true,2026-01-10,"{""k"":1}"
2,"Line 1
Line 2",0.5,false,2026-01-11,"{""k"":2}"
`;
    const parsedCsv = parseDatasetTextContent({ fileName: 'sample.csv', text: csvSample });
    assert.equal(parsedCsv.format, 'csv');
    assert.equal(parsedCsv.rows.length, 2);
    assert.equal(parsedCsv.rows[0].prompt, 'Hello, "world"');
    assert.equal(parsedCsv.rows[1].prompt, 'Line 1\nLine 2');
    assert.deepEqual(
      parsedCsv.columns.map((c) => [c.name, c.inferredType]),
      [
        ['id', 'integer'],
        ['prompt', 'string'],
        ['score', 'number'],
        ['active', 'boolean'],
        ['created', 'date'],
        ['meta', 'json'],
      ]
    );

    const tsvParsed = parseCsvOrTsvText('col1\tcol2\n10\tok\n', '\t');
    assert.equal(tsvParsed.rows.length, 1);
    assert.equal(tsvParsed.rows[0].col1, '10');

    const jsonWrapped = parseDatasetTextContent({
      fileName: 'wrapped.json',
      text: JSON.stringify({ records: [{ a: 1, b: 'x' }, { a: 2.5, b: 'y' }] }),
    });
    assert.equal(jsonWrapped.format, 'json');
    assert.equal(jsonWrapped.rows.length, 2);
    const colA = jsonWrapped.columns.find((c) => c.name === 'a');
    assert.equal(colA?.inferredType, 'number'); // integer + number widens cleanly to number

    const jsonlRes = parseDatasetTextContent({
      fileName: 'train.jsonl',
      text: '{"text":"ok"}\n{broken json\n{"text":"second"}\n',
    });
    assert.equal(jsonlRes.format, 'jsonl');
    assert.equal(jsonlRes.rows.length, 2);
    assert.ok(jsonlRes.previewNote?.includes('Skipped 1 malformed line'));

    // Build honest PAR1 ... <4-byte footer len> PAR1 buffer
    const pqBuf = new Uint8Array(24);
    pqBuf.set(utf8Bytes('PAR1'), 0);
    const footerLenOffset = 16;
    pqBuf[footerLenOffset] = 42;
    pqBuf.set(utf8Bytes('PAR1'), 20);
    const pqRes = inspectParquetBinaryHeader(pqBuf, pqBuf.length);
    assert.equal(pqRes.format, 'parquet');
    assert.equal(pqRes.rows.length, 0);
    assert.equal(pqRes.parquetInfo?.magicValid, true);
    assert.equal(pqRes.parquetInfo?.footerMetadataBytes, 42);
  }
  console.log('✓ 3. Dataset parser & Parquet inspection checks passed');

  // 4. Space Runtime & Sandboxing tests
  {
    assert.equal(sanitizeSafeExternalSpaceUrl('http://insecure.example.com'), null);
    assert.equal(sanitizeSafeExternalSpaceUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeSafeExternalSpaceUrl('https://localhost:7860'), null);
    assert.equal(sanitizeSafeExternalSpaceUrl('https://127.0.0.1/app'), null);
    assert.equal(
      sanitizeSafeExternalSpaceUrl('https://demo.huggingmind.ai/space'),
      'https://demo.huggingmind.ai/space'
    );

    const staticAnalysis = analyzeSpaceRuntime({
      sdk: 'static',
      files: [makeMockFile('index.html', 400)],
      indexHtmlText: STARTER_SPACE_TEMPLATES.static[0].content,
    });
    assert.equal(staticAnalysis.canRunInBrowser, true);
    assert.equal(staticAnalysis.engine, 'static-html');
    assert.equal(staticAnalysis.sandboxPolicy.includes('no allow-same-origin'), true);

    const gradioLiteAnalysis = analyzeSpaceRuntime({
      sdk: 'gradio-lite',
      files: [makeMockFile('app.py', 300)],
      appPyText: STARTER_SPACE_TEMPLATES['gradio-lite'][0].content,
    });
    assert.equal(gradioLiteAnalysis.canRunInBrowser, true);
    assert.equal(gradioLiteAnalysis.engine, 'gradio-lite');
    const gradioHtml = buildSandboxedSpaceSrcDoc({
      engine: 'gradio-lite',
      appPyText: STARTER_SPACE_TEMPLATES['gradio-lite'][0].content,
      title: 'Test <Space>',
    });
    assert.ok(gradioHtml.includes('<gradio-lite>'));

    const pyodideAnalysis = analyzeSpaceRuntime({
      sdk: 'pyodide',
      files: [makeMockFile('app.py', 200)],
      appPyText: STARTER_SPACE_TEMPLATES.pyodide[0].content,
    });
    assert.equal(pyodideAnalysis.canRunInBrowser, true);
    assert.equal(pyodideAnalysis.engine, 'pyodide');

    const dockerAnalysis = analyzeSpaceRuntime({
      sdk: 'docker',
      files: [makeMockFile('Dockerfile', 180)],
    });
    assert.equal(dockerAnalysis.canRunInBrowser, false);
    assert.equal(dockerAnalysis.category, 'external-runtime');
    assert.equal(dockerAnalysis.sandboxPolicy, 'server-execution-disabled');
  }
  console.log('✓ 4. Space runtime classification & sandbox policy checks passed');

  // 5. Unified Catalog Service tests
  {
    const nativeRepo = makeMockRepository({
      id: '11111111-1111-4111-8111-000000000099',
      name: 'Mind-7B-Instruct',
      slug: 'mind-7b-instruct',
      license: 'mit',
      task: 'text-generation',
      library: 'transformers',
    });
    const nativeOwner = {
      id: nativeRepo.owner_id,
      username: 'alice',
      full_name: 'Alice Dev',
      avatar_url: null,
      is_verified: true,
    };

    // Deduplication preserves different origins cleanly & strips exact duplicates
    const nItem = mapNativeRepositoryToCatalogItem(nativeRepo, nativeOwner);
    const hfSameName = mapHfItemToCatalogItem(
      {
        id: 'alice/mind-7b-instruct',
        name: 'mind-7b-instruct',
        author: 'alice',
        type: 'models',
        downloads: 1000,
        likes: 50,
        tags: ['license:mit', 'text-generation'],
        url: 'https://huggingface.co/alice/mind-7b-instruct',
        private: false,
        task: 'text-generation',
        library: 'transformers',
      },
      'model'
    );
    const deduped = deduplicateCatalogItems([nItem, nItem, hfSameName]);
    assert.equal(deduped.length, 2);

    // Filter sourceFilter = 'huggingmind' skips HF and succeeds cleanly
    let hfCalled = false;
    const nativeOnly = await queryUnifiedCatalog(
      { repoType: 'model', sourceFilter: 'huggingmind' },
      {
        fetchNative: async () => ({
          items: [{ repository: nativeRepo, owner: nativeOwner }],
          totalCount: 1,
          hasMore: false,
        }),
        fetchExternalHf: async () => {
          hfCalled = true;
          return {
            source: 'huggingface-hub',
            type: 'models',
            query: '',
            sort: 'trendingScore',
            filter: '',
            items: [],
            mode: 'live',
            nextCursor: null,
            hasMore: false,
          };
        },
        fetchAiModels: async () => null,
      }
    );
    assert.equal(hfCalled, false);
    assert.equal(nativeOnly.nativeCount, 1);
    assert.equal(nativeOnly.externalCount, 0);
    assert.equal(nativeOnly.hfMode, 'skipped');

    // Resilience: when external HF rejects, native HuggingMind models still render cleanly
    const resilient = await queryUnifiedCatalog(
      { repoType: 'model', sourceFilter: 'all' },
      {
        fetchNative: async () => ({
          items: [{ repository: nativeRepo, owner: nativeOwner }],
          totalCount: 1,
          hasMore: false,
        }),
        fetchExternalHf: async () => {
          throw new Error('Upstream 503');
        },
        fetchAiModels: async () => ({
          available: true,
          liveAvailable: true,
          previewOnly: false,
          defaultProvider: 'groq',
          defaultModel: 'llama-3.3-70b-versatile',
          models: [
            {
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
            },
          ],
          providers: [],
        }),
      }
    );
    assert.equal(resilient.nativeCount, 1);
    assert.equal(resilient.items.some((i) => i.source === 'groq'), true);
    assert.ok(resilient.warnings.some((w) => w.includes('Upstream 503')));
  }
  console.log('✓ 5. Unified catalog merge, deduplication, and resilience checks passed');

  // 6. Smart Download Manager tests (stream progress, SHA-256 verification/mismatch, cancel, 206 resume vs honest 200 reject, CORS detection)
  {
    const payload = utf8Bytes('HuggingMind-Model-Weights-Payload-Chunk-1234567890');
    const validSha = sha256HexSync(payload);
    const savedFiles: Array<{ fileName: string; size: number }> = [];

    const manager = new SmartDownloadManager({
      maxConcurrent: 2,
      onSaveFile: (blob, fileName) => {
        savedFiles.push({ fileName, size: blob.size });
      },
      fetchFn: async (_input, init) => {
        const rangeHeader = (init?.headers as Record<string, string> | undefined)?.Range;
        if (String(_input).includes('sha-ok')) {
          const half = Math.floor(payload.length / 2);
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(payload.slice(0, half));
              controller.enqueue(payload.slice(half));
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: {
              'content-length': String(payload.length),
              'accept-ranges': 'bytes',
              'content-type': 'application/octet-stream',
            },
          });
        }
        if (String(_input).includes('sha-bad')) {
          return new Response(payload, {
            status: 200,
            headers: { 'content-length': String(payload.length) },
          });
        }
        if (String(_input).includes('cors-fail')) {
          throw new TypeError('Failed to fetch');
        }
        if (String(_input).includes('resume-206')) {
          if (!rangeHeader) {
            let chunkSent = false;
            const stream = new ReadableStream<Uint8Array>({
              pull(controller) {
                if (!chunkSent) {
                  chunkSent = true;
                  controller.enqueue(payload.slice(0, 12));
                  return;
                }
                // Wait indefinitely until aborted by pause()
                return new Promise((_resolve, reject) => {
                  init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                });
              },
            });
            return new Response(stream, {
              status: 200,
              headers: {
                'content-length': String(payload.length),
                'accept-ranges': 'bytes',
              },
            });
          }
          const start = Number(rangeHeader.replace('bytes=', '').replace('-', ''));
          return new Response(payload.slice(start), {
            status: 206,
            headers: {
              'content-range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
              'content-length': String(payload.length - start),
            },
          });
        }
        if (String(_input).includes('resume-200-broken')) {
          if (!rangeHeader) {
            let chunkSent = false;
            const stream = new ReadableStream<Uint8Array>({
              pull(controller) {
                if (!chunkSent) {
                  chunkSent = true;
                  controller.enqueue(payload.slice(0, 10));
                  return;
                }
                return new Promise((_resolve, reject) => {
                  init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                });
              },
            });
            return new Response(stream, {
              status: 200,
              headers: { 'content-length': String(payload.length) },
            });
          }
          // Server ignores Range and replies 200
          return new Response(payload, {
            status: 200,
            headers: { 'content-length': String(payload.length) },
          });
        }
        if (String(_input).includes('cancel-me')) {
          const stream = new ReadableStream<Uint8Array>({
            pull() {
              return new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
              });
            },
          });
          return new Response(stream, { status: 200 });
        }
        return new Response('not found', { status: 404 });
      },
    });

    // 6a. SHA verified
    const idOk = manager.enqueue({
      fileName: 'weights.safetensors',
      url: 'https://cdn.example.com/sha-ok',
      expectedBytes: payload.length,
      sha256Expected: validSha,
    });
    const doneOk = await waitForTaskCondition(manager, idOk, (t) => t.status === 'completed');
    assert.equal(doneOk.sha256Status, 'verified');
    assert.equal(doneOk.sha256Actual, validSha);
    assert.equal(savedFiles.some((f) => f.fileName === 'weights.safetensors' && f.size === payload.length), true);

    // 6b. SHA mismatch blocks save
    const countBeforeMismatch = savedFiles.length;
    const idBad = manager.enqueue({
      fileName: 'tampered.safetensors',
      url: 'https://cdn.example.com/sha-bad',
      sha256Expected: '0'.repeat(64),
    });
    const doneBad = await waitForTaskCondition(manager, idBad, (t) => t.status === 'failed');
    assert.equal(doneBad.sha256Status, 'mismatch');
    assert.equal(savedFiles.length, countBeforeMismatch);

    // 6c. CORS error
    const idCors = manager.enqueue({
      fileName: 'cors.bin',
      url: 'https://cdn.example.com/cors-fail',
    });
    const doneCors = await waitForTaskCondition(manager, idCors, (t) => t.status === 'failed');
    assert.equal(doneCors.corsBlocked, true);

    // 6d. Pause + HTTP 206 Resume
    const idResume = manager.enqueue({
      fileName: 'resumable.gguf',
      url: 'https://cdn.example.com/resume-206',
      expectedBytes: payload.length,
      sha256Expected: validSha,
    });
    await waitForTaskCondition(manager, idResume, (t) => t.status === 'downloading' && t.bytesReceived >= 12);
    manager.pause(idResume);
    const paused = await waitForTaskCondition(manager, idResume, (t) => t.status === 'paused');
    assert.ok(paused.bytesReceived >= 12);
    manager.resume(idResume);
    const resumedDone = await waitForTaskCondition(manager, idResume, (t) => t.status === 'completed');
    assert.equal(resumedDone.supportsRange, true);
    assert.equal(resumedDone.sha256Status, 'verified');

    // 6e. Pause + HTTP 200 on Range fails honestly
    const idBrokenResume = manager.enqueue({
      fileName: 'broken-resume.gguf',
      url: 'https://cdn.example.com/resume-200-broken',
      expectedBytes: payload.length,
    });
    await waitForTaskCondition(manager, idBrokenResume, (t) => t.status === 'downloading' && t.bytesReceived >= 10);
    manager.pause(idBrokenResume);
    await waitForTaskCondition(manager, idBrokenResume, (t) => t.status === 'paused');
    manager.resume(idBrokenResume);
    const failedResume = await waitForTaskCondition(manager, idBrokenResume, (t) => t.status === 'failed');
    assert.equal(failedResume.supportsRange, false);
    assert.ok(failedResume.error?.includes('HTTP 200'));

    // 6f. Cancel cleans up cleanly
    const idCancel = manager.enqueue({
      fileName: 'cancel.bin',
      url: 'https://cdn.example.com/cancel-me',
    });
    await waitForTaskCondition(manager, idCancel, (t) => t.status === 'downloading');
    manager.cancel(idCancel);
    const cancelled = await waitForTaskCondition(manager, idCancel, (t) => t.status === 'cancelled');
    assert.equal(cancelled.status, 'cancelled');
  }
  console.log('✓ 6. SmartDownloadManager stream, checksum, range-resume, cancel, & CORS checks passed');

  // 7. Repository Security & Free-First Storage Adapter checks
  {
    assert.throws(() => assertSafeRelativePathInput('../etc/passwd'), /traversal/i);
    assert.throws(() => assertSafeRelativePathInput('/root/secret.txt'), /absolute/i);
    assert.throws(() => composeRepoTargetFilePath({ destinationFolder: 'weights/../bad', fileName: 'a.bin' }));
    assert.equal(
      composeRepoTargetFilePath({ destinationFolder: 'weights/fp16', fileName: 'model.safetensors' }),
      'weights/fp16/model.safetensors'
    );

    const caps = getFreeFirstStorageCapabilities();
    assert.equal(caps.activeProvider, 'supabase-free');
    assert.equal(caps.maxFileSizeBytes, SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES);
    assert.equal(resolveRepoFileSizeLimitBytes(), SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES);
    assert.throws(() => assertValidRepoFileSize(SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES + 1));

    // executeSafeFileUpload rolls back Storage object if DB upsert fails for new file
    let rollbackPath: string | null = null;
    await assert.rejects(
      executeSafeFileUpload({
        ownerId: '22222222-2222-4222-8222-000000000001',
        repositoryId: '11111111-1111-4111-8111-000000000001',
        versionId: '44444444-4444-4444-8444-000000000001',
        filePath: 'README.md',
        sizeBytes: 64,
        checkExistingFileRecord: async () => false,
        uploadStorageObject: async () => ({ error: null }),
        upsertFileRecord: async () => ({ data: null, error: { message: 'DB failure' } }),
        removeStorageObject: async (storagePath) => {
          rollbackPath = storagePath;
          return { error: null };
        },
      }),
      /DB failure/
    );
    assert.equal(
      rollbackPath,
      '22222222-2222-4222-8222-000000000001/11111111-1111-4111-8111-000000000001/44444444-4444-4444-8444-000000000001/README.md'
    );

    const dummyAdapter = new SupabaseRepoStorageAdapter({} as never);
    assert.equal(dummyAdapter.providerId, 'supabase-free');
    assert.equal(dummyAdapter.maxFileSizeBytes, SUPABASE_VERIFIED_MAX_FILE_SIZE_BYTES);
    assert.equal(REPO_FILES_BUCKET, 'repo-files');

    // Sanity check inferColumnsFromRows export
    const inferred = inferColumnsFromRows(['count', 'ratio'], [{ count: '42', ratio: '3.14' }]);
    assert.equal(inferred[0].inferredType, 'integer');
    assert.equal(inferred[1].inferredType, 'number');

    // Ensure getPublicRepositories is exported cleanly
    assert.equal(typeof getPublicRepositories, 'function');
  }
  console.log('✓ 7. Repository path security & Free-First storage adapter checks passed');

  console.log('ALL PHASE 6 HUB VERIFICATION TESTS PASSED');
}

runTests().catch((err) => {
  console.error('Phase 6 verification failed:', err);
  process.exit(1);
});
