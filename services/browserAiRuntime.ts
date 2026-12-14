import type {
  ModelCapabilityMetadata,
  UnifiedChatMessage,
  UnifiedStreamEvent,
} from '../types/ai';
import {
  getVerifiedBrowserChatCapabilities,
  getVerifiedBrowserModelSpec,
  type BrowserExecutionBackend,
} from '../utils/modelCompatibility';

export const BROWSER_AI_SETTINGS_STORAGE_KEY = 'huggingmind_browser_ai_settings_v1';

export interface BrowserDeviceCapabilities {
  webgpuSupported: boolean;
  shaderF16Supported: boolean;
  wasmSupported: boolean;
  workerSupported: boolean;
  adapterVendor: string | null;
  adapterArchitecture: string | null;
  adapterDescription: string | null;
  maxStorageBufferBindingSizeMb: number | null;
  deviceMemoryHintGb: number | null;
  hardwareConcurrency: number | null;
  recommendedBackend: BrowserExecutionBackend | null;
  weakDeviceWarning: string | null;
  limitationsNote: string;
}

export type BrowserRuntimeStatus = 'idle' | 'loading' | 'ready' | 'generating' | 'error';

export interface BrowserDownloadProgress {
  file: string | null;
  progressPercent: number | null;
  loadedBytes: number | null;
  totalBytes: number | null;
  statusText: string;
}

export interface BrowserRuntimeSnapshot {
  status: BrowserRuntimeStatus;
  loadedModelId: string | null;
  selectedModelId: string | null;
  activeBackend: BrowserExecutionBackend | null;
  dtype: string | null;
  progress: BrowserDownloadProgress | null;
  error: string | null;
}

export interface PersistedBrowserAISettings {
  preferredBackend: 'auto' | BrowserExecutionBackend;
  lastSelectedModelId: string | null;
  maxNewTokens: number;
}

const DEFAULT_BROWSER_AI_SETTINGS: PersistedBrowserAISettings = {
  preferredBackend: 'auto',
  lastSelectedModelId: 'HuggingFaceTB/SmolLM2-135M-Instruct',
  maxNewTokens: 512,
};

const VALID_HF_REPO_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/;

/**
 * Validates that a model source requested for Browser AI is either in the curated verified ONNX registry
 * or is a syntactically valid owner/repo Hugging Face Hub identifier (blocking arbitrary local paths/XSS URLs).
 */
export function validateBrowserModelSource(modelId: string): {
  valid: boolean;
  cleanedModelId: string;
  isVerifiedCurated: boolean;
  reason?: string;
} {
  const cleaned = (modelId || '').trim().replace(/^browser-local::/i, '');
  if (!cleaned) {
    return {
      valid: false,
      cleanedModelId: '',
      isVerifiedCurated: false,
      reason: 'Model ID cannot be empty.',
    };
  }
  if (/^(javascript|data|file|ftp|blob):/i.test(cleaned) || cleaned.includes('..') || /^https?:\/\//i.test(cleaned)) {
    return {
      valid: false,
      cleanedModelId: cleaned,
      isVerifiedCurated: false,
      reason: 'Browser runtime accepts verified Hugging Face ONNX repository IDs (owner/model), not arbitrary URLs or local paths.',
    };
  }

  const curated = getVerifiedBrowserModelSpec(cleaned);
  if (curated) {
    return {
      valid: true,
      cleanedModelId: curated.id,
      isVerifiedCurated: true,
    };
  }

  if (!VALID_HF_REPO_ID_REGEX.test(cleaned)) {
    return {
      valid: false,
      cleanedModelId: cleaned,
      isVerifiedCurated: false,
      reason: `Invalid repository ID "${cleaned}". Expected Hugging Face format "owner/model-name".`,
    };
  }

  return {
    valid: true,
    cleanedModelId: cleaned,
    isVerifiedCurated: false,
  };
}

export function loadPersistedBrowserAISettings(): PersistedBrowserAISettings {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_BROWSER_AI_SETTINGS };
  }
  try {
    const raw = window.localStorage.getItem(BROWSER_AI_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_BROWSER_AI_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<PersistedBrowserAISettings>;
    const preferredBackend =
      parsed.preferredBackend === 'webgpu' ||
      parsed.preferredBackend === 'wasm' ||
      parsed.preferredBackend === 'auto'
        ? parsed.preferredBackend
        : 'auto';
    const maxNewTokens =
      typeof parsed.maxNewTokens === 'number' && Number.isFinite(parsed.maxNewTokens)
        ? Math.max(64, Math.min(2048, Math.floor(parsed.maxNewTokens)))
        : 512;
    return {
      preferredBackend,
      lastSelectedModelId:
        typeof parsed.lastSelectedModelId === 'string' && parsed.lastSelectedModelId.trim()
          ? parsed.lastSelectedModelId.trim()
          : DEFAULT_BROWSER_AI_SETTINGS.lastSelectedModelId,
      maxNewTokens,
    };
  } catch {
    return { ...DEFAULT_BROWSER_AI_SETTINGS };
  }
}

export function savePersistedBrowserAISettings(settings: PersistedBrowserAISettings): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(BROWSER_AI_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Probes actual browser hardware/runtime APIs without fabricating unavailable VRAM or specs.
 */
export async function detectBrowserDeviceCapabilities(): Promise<BrowserDeviceCapabilities> {
  const workerSupported = typeof Worker !== 'undefined';
  const wasmSupported = typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function';

  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & {
    deviceMemory?: number;
    gpu?: {
      requestAdapter?: (opts?: { powerPreference?: string }) => Promise<{
        features?: { has?: (feat: string) => boolean };
        limits?: { maxStorageBufferBindingSize?: number };
        info?: { vendor?: string; architecture?: string; description?: string };
        requestAdapterInfo?: () => Promise<{ vendor?: string; architecture?: string; description?: string }>;
      } | null>;
    };
  }) : undefined;

  const deviceMemoryHintGb =
    typeof nav?.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory)
      ? nav.deviceMemory
      : null;
  const hardwareConcurrency =
    typeof nav?.hardwareConcurrency === 'number' && Number.isFinite(nav.hardwareConcurrency)
      ? nav.hardwareConcurrency
      : null;

  let webgpuSupported = false;
  let shaderF16Supported = false;
  let adapterVendor: string | null = null;
  let adapterArchitecture: string | null = null;
  let adapterDescription: string | null = null;
  let maxStorageBufferBindingSizeMb: number | null = null;

  if (nav?.gpu && typeof nav.gpu.requestAdapter === 'function') {
    try {
      const adapter = await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (adapter) {
        webgpuSupported = true;
        shaderF16Supported = Boolean(adapter.features?.has?.('shader-f16'));
        const maxStorage = adapter.limits?.maxStorageBufferBindingSize;
        if (typeof maxStorage === 'number' && Number.isFinite(maxStorage)) {
          maxStorageBufferBindingSizeMb = Math.round(maxStorage / (1024 * 1024));
        }

        const info =
          adapter.info ||
          (typeof adapter.requestAdapterInfo === 'function'
            ? await adapter.requestAdapterInfo().catch(() => null)
            : null);

        if (info) {
          adapterVendor = info.vendor || null;
          adapterArchitecture = info.architecture || null;
          adapterDescription = info.description || null;
        }
      }
    } catch {
      webgpuSupported = false;
    }
  }

  const recommendedBackend: BrowserExecutionBackend | null = webgpuSupported
    ? 'webgpu'
    : wasmSupported
      ? 'wasm'
      : null;

  let weakDeviceWarning: string | null = null;
  if (!webgpuSupported && !wasmSupported) {
    weakDeviceWarning = 'Neither WebGPU nor WebAssembly is available in this environment.';
  } else if (!webgpuSupported) {
    weakDeviceWarning =
      'WebGPU is unavailable in this browser. Running via CPU WASM fallback is limited to small models (<= 0.5B).';
  } else if (deviceMemoryHintGb !== null && deviceMemoryHintGb <= 4) {
    weakDeviceWarning = `Browser reports ~${deviceMemoryHintGb} GiB device memory hint. Avoid >0.5B models to prevent tab out-of-memory crashes.`;
  }

  return {
    webgpuSupported,
    shaderF16Supported,
    wasmSupported,
    workerSupported,
    adapterVendor,
    adapterArchitecture,
    adapterDescription,
    maxStorageBufferBindingSizeMb,
    deviceMemoryHintGb,
    hardwareConcurrency,
    recommendedBackend,
    weakDeviceWarning,
    limitationsNote:
      'Browsers restrict direct VRAM inspection for privacy; WebGPU max buffer size and deviceMemory are approximate hints only.',
  };
}

class BrowserAIRuntimeManager {
  private worker: Worker | null = null;
  private listeners = new Set<(snapshot: BrowserRuntimeSnapshot) => void>();
  private activeGenerateResolve: (() => void) | null = null;
  private activeGenerateReject: ((err: Error) => void) | null = null;
  private activeGenerateDeltaCallback: ((delta: string) => void) | null = null;
  private activeRequestId: string | null = null;

  private snapshot: BrowserRuntimeSnapshot = {
    status: 'idle',
    loadedModelId: null,
    selectedModelId: loadPersistedBrowserAISettings().lastSelectedModelId,
    activeBackend: null,
    dtype: null,
    progress: null,
    error: null,
  };

  public getSnapshot(): BrowserRuntimeSnapshot {
    return { ...this.snapshot };
  }

  public subscribe(listener: (snapshot: BrowserRuntimeSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<BrowserRuntimeSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    const copy = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(copy);
    }
  }

  public listVerifiedModels(): ModelCapabilityMetadata[] {
    return getVerifiedBrowserChatCapabilities();
  }

  private ensureWorker(): Worker {
    if (typeof Worker === 'undefined') {
      throw new Error('Web Workers are not supported in this browser or headless environment.');
    }
    if (!this.worker) {
      this.worker = new Worker(new URL('./browserAiWorker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.addEventListener('message', this.handleWorkerMessage);
      this.worker.addEventListener('error', (errEvent) => {
        const msg = errEvent.message || 'Browser AI worker crashed unexpectedly.';
        this.emit({ status: 'error', error: msg, progress: null });
        this.activeGenerateReject?.(new Error(msg));
        this.clearPendingGenerate();
      });
    }
    return this.worker;
  }

  private clearPendingGenerate(): void {
    this.activeGenerateResolve = null;
    this.activeGenerateReject = null;
    this.activeGenerateDeltaCallback = null;
    this.activeRequestId = null;
  }

  private handleWorkerMessage = (event: MessageEvent<Record<string, unknown>>): void => {
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'progress' && data.info && typeof data.info === 'object') {
      const info = data.info as Record<string, unknown>;
      const file = typeof info.file === 'string' ? info.file : null;
      const loaded = typeof info.loaded === 'number' ? info.loaded : null;
      const total = typeof info.total === 'number' ? info.total : null;
      const progressNum =
        typeof info.progress === 'number'
          ? Math.round(info.progress)
          : loaded !== null && total && total > 0
            ? Math.round((loaded / total) * 100)
            : this.snapshot.progress?.progressPercent ?? null;
      const statusText =
        typeof info.status === 'string'
          ? info.status === 'progress'
            ? 'Downloading weights...'
            : info.status === 'done'
              ? 'File cached locally'
              : info.status === 'ready'
                ? 'Initializing model runtime...'
                : info.status
          : 'Loading model...';

      this.emit({
        progress: {
          file,
          progressPercent: progressNum,
          loadedBytes: loaded,
          totalBytes: total,
          statusText,
        },
      });
      return;
    }

    if (data.type === 'delta' && typeof data.content === 'string') {
      if (data.requestId === this.activeRequestId) {
        this.activeGenerateDeltaCallback?.(data.content);
      }
      return;
    }

    if (data.type === 'done') {
      if (data.requestId === this.activeRequestId) {
        this.emit({ status: 'ready', progress: null, error: null });
        this.activeGenerateResolve?.();
        this.clearPendingGenerate();
      }
      return;
    }

    if (data.type === 'error' && data.requestId === this.activeRequestId) {
      const errMsg = typeof data.error === 'string' ? data.error : 'Browser AI runtime error.';
      this.emit({ status: 'error', error: errMsg, progress: null });
      this.activeGenerateReject?.(new Error(errMsg));
      this.clearPendingGenerate();
    }
  };

  public async loadModel(params: {
    modelId: string;
    preferredBackend?: 'auto' | BrowserExecutionBackend;
  }): Promise<{ modelId: string; backend: BrowserExecutionBackend; dtype: string }> {
    const check = validateBrowserModelSource(params.modelId);
    if (!check.valid) {
      this.emit({ status: 'error', error: check.reason || 'Invalid model source.' });
      throw new Error(check.reason || 'Invalid model source.');
    }

    const caps = await detectBrowserDeviceCapabilities();
    if (!caps.recommendedBackend) {
      const msg = 'This browser supports neither WebGPU nor WebAssembly.';
      this.emit({ status: 'error', error: msg });
      throw new Error(msg);
    }

    const chosenBackend: BrowserExecutionBackend =
      params.preferredBackend === 'webgpu' && caps.webgpuSupported
        ? 'webgpu'
        : params.preferredBackend === 'wasm' && caps.wasmSupported
          ? 'wasm'
          : caps.recommendedBackend;

    const spec = getVerifiedBrowserModelSpec(check.cleanedModelId);
    if (spec && !spec.supportedBackends.includes(chosenBackend)) {
      const msg = `${spec.displayName} requires ${spec.supportedBackends.join(' or ')} and is not supported on ${chosenBackend}.`;
      this.emit({ status: 'error', error: msg });
      throw new Error(msg);
    }

    const dtype =
      chosenBackend === 'webgpu'
        ? caps.shaderF16Supported
          ? spec?.recommendedDtypeWebGPU ?? 'q4f16'
          : 'q4'
        : spec?.recommendedDtypeWasm ?? 'q4';

    const worker = this.ensureWorker();
    const requestId = `load-${Date.now()}`;

    this.emit({
      status: 'loading',
      selectedModelId: check.cleanedModelId,
      activeBackend: chosenBackend,
      dtype,
      error: null,
      progress: {
        file: null,
        progressPercent: 0,
        loadedBytes: null,
        totalBytes: spec?.estimatedDownloadBytes ?? null,
        statusText: `Preparing ${chosenBackend.toUpperCase()} runtime (${dtype})...`,
      },
    });

    await new Promise<void>((resolve, reject) => {
      const onMessage = (event: MessageEvent<Record<string, unknown>>) => {
        const d = event.data;
        if (!d || d.requestId !== requestId) return;
        if (d.type === 'loaded') {
          worker.removeEventListener('message', onMessage);
          resolve();
        } else if (d.type === 'error') {
          worker.removeEventListener('message', onMessage);
          reject(new Error(typeof d.error === 'string' ? d.error : 'Model load failed.'));
        }
      };
      worker.addEventListener('message', onMessage);
      worker.postMessage({
        type: 'load',
        requestId,
        modelId: check.cleanedModelId,
        device: chosenBackend,
        dtype,
      });
    }).catch((err) => {
      const message = err instanceof Error ? err.message : 'Failed to load browser model.';
      this.emit({ status: 'error', error: message, progress: null, loadedModelId: null });
      throw err;
    });

    const settings = loadPersistedBrowserAISettings();
    savePersistedBrowserAISettings({
      ...settings,
      lastSelectedModelId: check.cleanedModelId,
    });

    this.emit({
      status: 'ready',
      loadedModelId: check.cleanedModelId,
      selectedModelId: check.cleanedModelId,
      activeBackend: chosenBackend,
      dtype,
      progress: null,
      error: null,
    });

    return { modelId: check.cleanedModelId, backend: chosenBackend, dtype };
  }

  public abortGeneration(): void {
    if (this.worker && this.snapshot.status === 'generating') {
      this.worker.postMessage({ type: 'abort' });
    }
  }

  public async unloadModel(): Promise<void> {
    if (!this.worker) {
      this.emit({
        status: 'idle',
        loadedModelId: null,
        activeBackend: null,
        dtype: null,
        progress: null,
        error: null,
      });
      return;
    }

    const worker = this.worker;
    const requestId = `dispose-${Date.now()}`;
    await new Promise<void>((resolve) => {
      const timeout = globalThis.setTimeout(resolve, 1500);
      const onMsg = (ev: MessageEvent<Record<string, unknown>>) => {
        if (ev.data?.requestId === requestId && ev.data?.type === 'disposed') {
          globalThis.clearTimeout(timeout);
          worker.removeEventListener('message', onMsg);
          resolve();
        }
      };
      worker.addEventListener('message', onMsg);
      worker.postMessage({ type: 'dispose', requestId });
    });

    this.emit({
      status: 'idle',
      loadedModelId: null,
      activeBackend: null,
      dtype: null,
      progress: null,
      error: null,
    });
  }

  public async *streamChat(params: {
    modelId: string;
    messages: UnifiedChatMessage[];
    preferredBackend?: 'auto' | BrowserExecutionBackend;
    maxNewTokens?: number;
    temperature?: number;
    signal?: AbortSignal;
  }): AsyncIterable<UnifiedStreamEvent> {
    if (params.signal?.aborted) {
      const abortErr = new Error('Generation aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    const cleanedId = params.modelId.replace(/^browser-local::/i, '').trim();
    if (this.snapshot.loadedModelId !== cleanedId || this.snapshot.status === 'idle' || this.snapshot.status === 'error') {
      await this.loadModel({
        modelId: cleanedId,
        preferredBackend: params.preferredBackend,
      });
    }

    const worker = this.ensureWorker();
    const requestId = `gen-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    this.activeRequestId = requestId;
    this.emit({ status: 'generating', error: null });

    yield {
      type: 'meta',
      mode: 'live',
      isLive: true,
      configured: true,
      provider: 'browser-local',
      model: cleanedId,
    };

    const queue: string[] = [];
    let notifyNext: (() => void) | null = null;
    let finished = false;
    let failure: Error | null = null;

    const onAbort = () => {
      this.abortGeneration();
    };
    params.signal?.addEventListener('abort', onAbort, { once: true });

    this.activeGenerateDeltaCallback = (delta: string) => {
      queue.push(delta);
      notifyNext?.();
      notifyNext = null;
    };

    this.activeGenerateResolve = () => {
      finished = true;
      notifyNext?.();
      notifyNext = null;
    };

    this.activeGenerateReject = (err: Error) => {
      failure = err;
      finished = true;
      notifyNext?.();
      notifyNext = null;
    };

    worker.postMessage({
      type: 'generate',
      requestId,
      messages: params.messages,
      maxNewTokens: params.maxNewTokens ?? 512,
      temperature: params.temperature ?? 0.6,
    });

    try {
      while (!finished || queue.length > 0) {
        if (queue.length > 0) {
          const chunk = queue.shift()!;
          yield { type: 'delta', content: chunk };
          continue;
        }
        await new Promise<void>((resolve) => {
          notifyNext = resolve;
        });
      }

      if (params.signal?.aborted) {
        const abortErr = new Error('Generation aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      if (failure) {
        throw failure;
      }

      yield {
        type: 'done',
        mode: 'live',
        isLive: true,
        configured: true,
        provider: 'browser-local',
        model: cleanedId,
        finishReason: 'stop',
      };
    } finally {
      params.signal?.removeEventListener('abort', onAbort);
      if (this.snapshot.status === 'generating') {
        this.emit({ status: 'ready' });
      }
    }
  }
}

export const browserAiRuntime = new BrowserAIRuntimeManager();
