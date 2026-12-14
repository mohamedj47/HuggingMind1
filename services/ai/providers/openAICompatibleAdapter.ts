import type {
  AIServerProvider,
  ModelCapabilityMetadata,
  ModelCompatibilityVerification,
  NormalizedAIError,
  ServerAIProviderId,
  UnifiedChatRequest,
  UnifiedChatResponse,
  UnifiedStreamEvent,
  UnifiedTokenUsage,
} from '../../../types/ai.ts';
import { combineAbortSignals, createTimeoutSignal } from '../abortUtils.ts';
import { normalizeExceptionError, normalizeUpstreamHttpError } from '../errorNormalizer.ts';
import { isValidModelIdentifier } from './hfCompatibility.ts';

export interface OpenAICompatibleAdapterConfig {
  id: Exclude<ServerAIProviderId, 'preview'>;
  label: string;
  priority: number;
  envKeyName: string;
  getApiKey: () => string | undefined;
  getModelsUrl: () => string;
  getCompletionsUrl: () => string;
  getExtraHeaders?: () => Record<string, string>;
  parseModelsPayload: (payload: unknown) => ModelCapabilityMetadata[];
  isExplicitlyNonChatModelId?: (modelId: string) => boolean;
  catalogSource: string;
  modelsCacheTtlMs?: number;
  modelsTimeoutMs?: number;
  nonStreamTimeoutMs?: number;
  streamTimeoutMs?: number;
}

const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const DEFAULT_MODELS_TIMEOUT_MS = 10_000;
const DEFAULT_NON_STREAM_TIMEOUT_MS = 30_000;
const DEFAULT_STREAM_TIMEOUT_MS = 45_000;

function extractUsage(rawUsage: any): UnifiedTokenUsage | undefined {
  if (!rawUsage || typeof rawUsage !== 'object') return undefined;
  const promptTokens = typeof rawUsage.prompt_tokens === 'number' ? rawUsage.prompt_tokens : undefined;
  const completionTokens =
    typeof rawUsage.completion_tokens === 'number' ? rawUsage.completion_tokens : undefined;
  const totalTokens = typeof rawUsage.total_tokens === 'number' ? rawUsage.total_tokens : undefined;
  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) {
    return undefined;
  }
  return { promptTokens, completionTokens, totalTokens };
}

function buildUpstreamRequestBody(
  model: string,
  request: UnifiedChatRequest,
  stream: boolean
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model,
    messages: request.messages,
    stream,
  };
  if (typeof request.temperature === 'number') {
    payload.temperature = request.temperature;
  }
  if (typeof request.topP === 'number') {
    payload.top_p = request.topP;
  }
  if (typeof request.maxTokens === 'number') {
    payload.max_tokens = request.maxTokens;
  }
  if (typeof request.maxCompletionTokens === 'number') {
    payload.max_completion_tokens = request.maxCompletionTokens;
  }
  if (request.stop !== undefined) {
    payload.stop = request.stop;
  }
  return payload;
}

/**
 * Shared OpenAI-compatible HTTP client, model catalog cache, SSE stream parser,
 * AbortController integration, and error normalizer for Groq, OpenRouter, etc.
 */
export class OpenAICompatibleAdapter implements AIServerProvider {
  public readonly id: Exclude<ServerAIProviderId, 'preview'>;
  public readonly label: string;
  public readonly runtime = 'server' as const;
  public readonly isLive = true;
  public readonly implemented = true;
  public readonly priority: number;

  private readonly config: OpenAICompatibleAdapterConfig;
  private cachedCatalog: { expiresAt: number; models: ModelCapabilityMetadata[]; fetchedOk: boolean } | null = null;
  private inFlightCatalog: Promise<ModelCapabilityMetadata[]> | null = null;
  private lastCatalogError: NormalizedAIError | null = null;

  constructor(config: OpenAICompatibleAdapterConfig) {
    this.id = config.id;
    this.label = config.label;
    this.priority = config.priority;
    this.config = config;
  }

  public isConfigured(): boolean {
    return Boolean(this.config.getApiKey());
  }

  public supportsStreaming(): boolean {
    return true;
  }

  public getCachedModelsCount(): number {
    if (!this.isConfigured() || !this.cachedCatalog) return 0;
    return this.cachedCatalog.models.length;
  }

  public getLastCatalogError(): NormalizedAIError | null {
    return this.lastCatalogError;
  }

  public async listChatModels(forceRefresh = false): Promise<ModelCapabilityMetadata[]> {
    const apiKey = this.config.getApiKey();
    if (!apiKey) {
      this.cachedCatalog = null;
      return [];
    }

    if (!forceRefresh && this.cachedCatalog && this.cachedCatalog.expiresAt > Date.now()) {
      return this.cachedCatalog.models;
    }
    if (!forceRefresh && this.inFlightCatalog) {
      return this.inFlightCatalog;
    }

    const ttlMs = this.config.modelsCacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    const timeoutMs = this.config.modelsTimeoutMs ?? DEFAULT_MODELS_TIMEOUT_MS;

    const runFetch = async (): Promise<ModelCapabilityMetadata[]> => {
      const timeout = createTimeoutSignal(timeoutMs);
      try {
        const res = await fetch(this.config.getModelsUrl(), {
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${apiKey}`,
            ...(this.config.getExtraHeaders?.() || {}),
          },
          signal: timeout.signal,
        });

        if (!res.ok) {
          const rawBody = await res.text().catch(() => '');
          this.lastCatalogError = normalizeUpstreamHttpError({
            provider: this.id,
            status: res.status,
            rawBody,
            retryAfterHeader: res.headers.get('retry-after'),
          });
          return this.cachedCatalog?.models || [];
        }

        const payload = await res.json();
        const models = this.config.parseModelsPayload(payload);
        this.lastCatalogError = null;
        this.cachedCatalog = {
          expiresAt: Date.now() + ttlMs,
          models,
          fetchedOk: true,
        };
        return models;
      } catch (err) {
        this.lastCatalogError = normalizeExceptionError({
          provider: this.id,
          error: err,
          clientAborted: false,
        });
        return this.cachedCatalog?.models || [];
      } finally {
        timeout.clear();
      }
    };

    this.inFlightCatalog = runFetch().finally(() => {
      this.inFlightCatalog = null;
    });
    return this.inFlightCatalog;
  }

  public async verifyModelCompatibility(modelId: string): Promise<ModelCompatibilityVerification> {
    const trimmed = modelId.trim();
    if (!trimmed || !isValidModelIdentifier(trimmed)) {
      return {
        status: 'incompatible',
        provider: this.id,
        reason: 'Invalid model identifier format.',
      };
    }

    if (this.config.isExplicitlyNonChatModelId?.(trimmed)) {
      return {
        status: 'incompatible',
        provider: this.id,
        source: this.config.catalogSource,
        task: 'non-chat',
        reason: `Model "${trimmed}" is not a chat-compatible model on "${this.id}".`,
      };
    }

    if (!this.isConfigured()) {
      return {
        status: 'unknown',
        provider: this.id,
      };
    }

    const models = await this.listChatModels();
    const matched = models.find((m) => m.id === trimmed);
    if (matched) {
      return {
        status: 'compatible',
        provider: this.id,
        source: matched.source,
        task: matched.inputModalities.includes('image') ? 'image-text-to-text' : 'text-generation',
        capability: matched,
      };
    }

    if (this.cachedCatalog?.fetchedOk && this.cachedCatalog.models.length > 0) {
      return {
        status: 'incompatible',
        provider: this.id,
        source: this.config.catalogSource,
        reason: `Model "${trimmed}" was not found among chat-compatible models offered by "${this.id}".`,
      };
    }

    return {
      status: 'unknown',
      provider: this.id,
    };
  }

  public async complete(request: UnifiedChatRequest): Promise<UnifiedChatResponse> {
    const apiKey = this.config.getApiKey();
    const model = request.model?.trim() || '';

    if (!apiKey) {
      const normalizedError: NormalizedAIError = {
        code: 'provider_not_configured',
        provider: this.id,
        model,
        retryable: false,
        failoverEligible: true,
        message: `Provider "${this.id}" is not configured on the server (missing ${this.config.envKeyName}).`,
      };
      return {
        mode: 'error',
        isLive: false,
        configured: false,
        provider: this.id,
        model,
        errorCode: normalizedError.code,
        error: normalizedError.message,
        normalizedError,
        message: { role: 'assistant', content: normalizedError.message },
      };
    }

    const timeout = createTimeoutSignal(
      this.config.nonStreamTimeoutMs ?? DEFAULT_NON_STREAM_TIMEOUT_MS
    );
    const combined = combineAbortSignals([request.signal, timeout.signal]);

    try {
      const response = await fetch(this.config.getCompletionsUrl(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...(this.config.getExtraHeaders?.() || {}),
        },
        body: JSON.stringify(buildUpstreamRequestBody(model, request, false)),
        signal: combined.signal,
      });

      if (!response.ok) {
        const rawBody = await response.text().catch(() => '');
        const normalizedError = normalizeUpstreamHttpError({
          provider: this.id,
          status: response.status,
          model,
          rawBody,
          retryAfterHeader: response.headers.get('retry-after'),
        });
        return {
          mode: 'error',
          isLive: false,
          configured: true,
          provider: this.id,
          model,
          upstreamStatus: response.status,
          errorCode: normalizedError.code,
          error: normalizedError.message,
          normalizedError,
          message: { role: 'assistant', content: normalizedError.message },
        };
      }

      const data: any = await response.json();
      const content = data?.choices?.[0]?.message?.content || '';
      const rawFinish = data?.choices?.[0]?.finish_reason;
      const finishReason =
        rawFinish === 'length' || rawFinish === 'content_filter' ? rawFinish : 'stop';
      const resolvedModel =
        typeof data?.model === 'string' && data.model.trim() ? data.model.trim() : model;

      return {
        mode: 'live',
        isLive: true,
        configured: true,
        provider: this.id,
        model: resolvedModel,
        requestedModel: model,
        finishReason,
        usage: extractUsage(data?.usage),
        message: { role: 'assistant', content },
      };
    } catch (err) {
      const normalizedError = normalizeExceptionError({
        provider: this.id,
        model,
        error: err,
        clientAborted: Boolean(request.signal?.aborted),
      });
      return {
        mode: 'error',
        isLive: false,
        configured: true,
        provider: this.id,
        model,
        errorCode: normalizedError.code,
        error: normalizedError.message,
        normalizedError,
        message: { role: 'assistant', content: normalizedError.message },
      };
    } finally {
      timeout.clear();
      combined.cleanup();
    }
  }

  public async *stream(request: UnifiedChatRequest): AsyncIterable<UnifiedStreamEvent> {
    const apiKey = this.config.getApiKey();
    const model = request.model?.trim() || '';

    if (!apiKey) {
      const normalizedError: NormalizedAIError = {
        code: 'provider_not_configured',
        provider: this.id,
        model,
        retryable: false,
        failoverEligible: true,
        message: `Provider "${this.id}" is not configured on the server (missing ${this.config.envKeyName}).`,
      };
      yield {
        type: 'error',
        mode: 'error',
        isLive: false,
        configured: false,
        provider: this.id,
        model,
        errorCode: normalizedError.code,
        error: normalizedError.message,
        normalizedError,
      };
      return;
    }

    const timeout = createTimeoutSignal(this.config.streamTimeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS);
    const combined = combineAbortSignals([request.signal, timeout.signal]);

    let upstream: globalThis.Response;
    try {
      upstream = await fetch(this.config.getCompletionsUrl(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...(this.config.getExtraHeaders?.() || {}),
        },
        body: JSON.stringify(buildUpstreamRequestBody(model, request, true)),
        signal: combined.signal,
      });
    } catch (err) {
      timeout.clear();
      combined.cleanup();
      const normalizedError = normalizeExceptionError({
        provider: this.id,
        model,
        error: err,
        clientAborted: Boolean(request.signal?.aborted),
      });
      if (normalizedError.code !== 'aborted') {
        yield {
          type: 'error',
          mode: 'error',
          isLive: false,
          configured: true,
          provider: this.id,
          model,
          errorCode: normalizedError.code,
          error: normalizedError.message,
          normalizedError,
        };
      }
      return;
    }

    if (!upstream.ok || !upstream.body) {
      const rawBody = await upstream.text().catch(() => '');
      timeout.clear();
      combined.cleanup();
      const normalizedError = normalizeUpstreamHttpError({
        provider: this.id,
        status: upstream.status || 502,
        model,
        rawBody,
        retryAfterHeader: upstream.headers.get('retry-after'),
      });
      yield {
        type: 'error',
        mode: 'error',
        isLive: false,
        configured: true,
        provider: this.id,
        model,
        upstreamStatus: normalizedError.upstreamStatus,
        errorCode: normalizedError.code,
        error: normalizedError.message,
        normalizedError,
      };
      return;
    }

    yield {
      type: 'meta',
      mode: 'live',
      isLive: true,
      configured: true,
      provider: this.id,
      model,
      requestedModel: model,
    };

    const reader = upstream.body.getReader();
    const onExternalAbort = () => {
      void reader.cancel().catch(() => {});
    };
    combined.signal.addEventListener('abort', onExternalAbort, { once: true });

    const decoder = new TextDecoder();
    let buffer = '';
    let finishReason: string | undefined;
    let resolvedModel = model;
    let usage: UnifiedTokenUsage | undefined;

    try {
      while (true) {
        if (combined.signal.aborted) break;
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === '[DONE]') continue;

          try {
            const parsed = JSON.parse(dataStr);
            if (typeof parsed?.model === 'string' && parsed.model.trim()) {
              resolvedModel = parsed.model.trim();
            }
            const parsedUsage = extractUsage(parsed?.usage);
            if (parsedUsage) {
              usage = parsedUsage;
            }
            const delta = parsed?.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta.length > 0) {
              yield { type: 'delta', content: delta };
            }
            const chunkFinish = parsed?.choices?.[0]?.finish_reason;
            if (typeof chunkFinish === 'string' && chunkFinish) {
              finishReason = chunkFinish;
            }
          } catch {
            // Ignore partial/malformed SSE chunk
          }
        }
      }

      if (request.signal?.aborted) {
        return;
      }

      if (timeout.signal.aborted) {
        const normalizedError = normalizeExceptionError({
          provider: this.id,
          model,
          error: timeout.signal.reason,
          clientAborted: false,
        });
        yield {
          type: 'error',
          mode: 'error',
          isLive: false,
          configured: true,
          provider: this.id,
          model,
          errorCode: normalizedError.code,
          error: normalizedError.message,
          normalizedError,
        };
        return;
      }

      yield {
        type: 'done',
        mode: 'live',
        isLive: true,
        configured: true,
        provider: this.id,
        model: resolvedModel,
        finishReason: finishReason || 'stop',
        ...(usage ? { usage } : {}),
      };
    } catch (err) {
      if (request.signal?.aborted) {
        return;
      }
      const normalizedError = normalizeExceptionError({
        provider: this.id,
        model,
        error: err,
        clientAborted: false,
      });
      yield {
        type: 'error',
        mode: 'error',
        isLive: false,
        configured: true,
        provider: this.id,
        model,
        errorCode: normalizedError.code,
        error: normalizedError.message,
        normalizedError,
      };
    } finally {
      combined.signal.removeEventListener('abort', onExternalAbort);
      await reader.cancel().catch(() => {});
      timeout.clear();
      combined.cleanup();
    }
  }
}
