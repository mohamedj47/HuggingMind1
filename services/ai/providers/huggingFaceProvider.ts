import type {
  AIServerProvider,
  ModelCapabilityMetadata,
  ModelCompatibilityVerification,
  UnifiedChatRequest,
  UnifiedChatResponse,
  UnifiedStreamEvent,
  UnifiedTokenUsage,
} from '../../../types/ai.ts';
import { combineAbortSignals, createTimeoutSignal } from '../abortUtils.ts';
import { normalizeExceptionError, normalizeUpstreamHttpError } from '../errorNormalizer.ts';
import {
  isChatCompatibleHubMetadata,
  isValidModelIdentifier,
  NON_CHAT_PIPELINE_TAGS,
} from './hfCompatibility.ts';

const DEFAULT_HUB_API_URL = 'https://huggingface.co/api';
const DEFAULT_INFERENCE_API_URL = 'https://router.huggingface.co/v1/chat/completions';
const DEFAULT_ROUTER_MODELS_URL = 'https://router.huggingface.co/v1/models';
const CHAT_MODELS_CACHE_TTL_MS = 5 * 60_000;
const NON_STREAM_TIMEOUT_MS = 30_000;
const STREAM_TIMEOUT_MS = 45_000;

export function getHuggingFaceEndpoints() {
  return {
    hubApiUrl: (process.env.HF_HUB_API_URL || DEFAULT_HUB_API_URL).replace(/\/+$/, ''),
    inferenceApiUrl: (process.env.HF_INFERENCE_API_URL || DEFAULT_INFERENCE_API_URL).replace(
      /\/+$/,
      ''
    ),
    routerModelsUrl: (process.env.HF_ROUTER_MODELS_URL || DEFAULT_ROUTER_MODELS_URL).replace(
      /\/+$/,
      ''
    ),
  };
}

function getHfToken(): string | undefined {
  const token = process.env.HF_API_TOKEN?.trim();
  return token ? token : undefined;
}

function extractHfUsage(rawUsage: any): UnifiedTokenUsage | undefined {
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

function buildHfChatPayload(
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
  } else if (typeof request.maxCompletionTokens === 'number') {
    payload.max_tokens = request.maxCompletionTokens;
  }
  if (request.stop !== undefined) {
    payload.stop = request.stop;
  }
  return payload;
}

export class HuggingFaceProvider implements AIServerProvider {
  public readonly id = 'huggingface' as const;
  public readonly label = 'Hugging Face Inference';
  public readonly runtime = 'server' as const;
  public readonly isLive = true;
  public readonly implemented = true;
  public readonly priority = 30;

  private cachedModels: { expiresAt: number; source: 'hf-router' | 'hf-hub'; models: ModelCapabilityMetadata[] } | null = null;
  private inFlightModels: Promise<ModelCapabilityMetadata[]> | null = null;
  private readonly compatibilityCache = new Map<
    string,
    { expiresAt: number; value: ModelCompatibilityVerification }
  >();

  public isConfigured(): boolean {
    return Boolean(getHfToken());
  }

  public supportsStreaming(): boolean {
    return true;
  }

  public getCachedModelsCount(): number {
    if (!this.isConfigured() || !this.cachedModels) return 0;
    return this.cachedModels.models.length;
  }

  public getLastCatalogSource(): 'hf-router' | 'hf-hub' | 'unavailable' {
    if (!this.isConfigured() || !this.cachedModels) {
      return 'unavailable';
    }
    return this.cachedModels.source;
  }

  public async listChatModels(forceRefresh = false): Promise<ModelCapabilityMetadata[]> {
    // Strictly never expose an unconfigured provider's catalog as available
    const token = getHfToken();
    if (!token) {
      return [];
    }

    if (!forceRefresh && this.cachedModels && this.cachedModels.expiresAt > Date.now()) {
      return this.cachedModels.models;
    }
    if (!forceRefresh && this.inFlightModels) {
      return this.inFlightModels;
    }

    const runDiscovery = async (): Promise<ModelCapabilityMetadata[]> => {
      const { hubApiUrl, routerModelsUrl } = getHuggingFaceEndpoints();
      const headers: Record<string, string> = {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      };

      // 1. Primary authoritative catalog: HF Inference Router /v1/models
      try {
        const timeout = createTimeoutSignal(8_000);
        try {
          const routerRes = await fetch(routerModelsUrl, {
            headers,
            signal: timeout.signal,
          });

          if (routerRes.ok) {
            const payload: any = await routerRes.json();
            const rawList = Array.isArray(payload?.data) ? payload.data : [];
            const filtered: ModelCapabilityMetadata[] = [];

            for (const item of rawList) {
              const id = typeof item?.id === 'string' ? item.id.trim() : '';
              if (!id || !isValidModelIdentifier(id)) continue;

              const inputModalities: string[] = Array.isArray(item?.architecture?.input_modalities)
                ? item.architecture.input_modalities.map((m: unknown) => String(m).toLowerCase())
                : ['text'];
              const outputModalities: string[] = Array.isArray(item?.architecture?.output_modalities)
                ? item.architecture.output_modalities.map((m: unknown) => String(m).toLowerCase())
                : [];

              if (!inputModalities.includes('text') || !outputModalities.includes('text')) {
                continue;
              }

              const rawTask = typeof item?.task === 'string' ? item.task.trim().toLowerCase() : '';
              if (rawTask && NON_CHAT_PIPELINE_TAGS.has(rawTask)) {
                continue;
              }

              const providers = Array.isArray(item?.providers) ? item.providers : [];
              const liveProviders = providers.filter(
                (p: any) => !p?.status || p.status === 'live'
              );
              if (providers.length > 0 && liveProviders.length === 0) {
                continue;
              }

              const hasImageInput = inputModalities.includes('image');
              const ownedBy =
                typeof item?.owned_by === 'string' && item.owned_by.trim()
                  ? item.owned_by.trim()
                  : id.split('/')[0] || 'huggingface';

              filtered.push({
                id,
                qualifiedId: `huggingface::${id}`,
                provider: this.id,
                source: 'hf-router',
                displayName: id,
                ownedBy,
                chatCapable: true,
                streamingSupported: true,
                inputModalities,
                outputModalities,
                contextWindow:
                  typeof item?.context_length === 'number' ? item.context_length : undefined,
                taskLabel: hasImageInput ? 'Multimodal Chat' : 'Text Chat',
                tier: 'credits',
                pricing: {
                  tier: 'credits',
                  note: 'Hugging Face Inference Providers (requires HF credits or PRO subscription)',
                },
                isLive: true,
                providersCount: liveProviders.length || 1,
              });
            }

            if (filtered.length > 0) {
              filtered.sort((a, b) => (b.providersCount || 0) - (a.providersCount || 0));
              this.cachedModels = {
                expiresAt: Date.now() + CHAT_MODELS_CACHE_TTL_MS,
                source: 'hf-router',
                models: filtered,
              };
              return filtered;
            }
          }
        } finally {
          timeout.clear();
        }
      } catch {
        // Fall through to secondary Hub metadata discovery
      }

      // 2. Secondary fallback: HF Hub models filtered strictly by warm conversational text-generation
      try {
        const url = new URL(`${hubApiUrl}/models`);
        url.searchParams.set('pipeline_tag', 'text-generation');
        url.searchParams.set('filter', 'conversational');
        url.searchParams.set('inference', 'warm');
        url.searchParams.set('sort', 'trendingScore');
        url.searchParams.set('direction', '-1');
        url.searchParams.set('limit', '24');
        url.searchParams.set('full', 'true');

        const timeout = createTimeoutSignal(8_000);
        try {
          const hubRes = await fetch(url.toString(), {
            headers,
            signal: timeout.signal,
          });

          if (hubRes.ok) {
            const rawItems = await hubRes.json();
            const filtered: ModelCapabilityMetadata[] = [];

            if (Array.isArray(rawItems)) {
              for (const raw of rawItems) {
                const id = typeof raw?.id === 'string' ? raw.id.trim() : '';
                if (!id || !isValidModelIdentifier(id)) continue;
                const pipelineTag =
                  typeof raw?.pipeline_tag === 'string' ? raw.pipeline_tag : undefined;
                const tags: string[] = Array.isArray(raw?.tags) ? raw.tags.map(String) : [];
                if (!isChatCompatibleHubMetadata(pipelineTag, tags)) continue;
                if (!tags.some((t) => t === 'conversational' || t === 'chat')) continue;

                const isMultimodal = pipelineTag === 'image-text-to-text';
                filtered.push({
                  id,
                  qualifiedId: `huggingface::${id}`,
                  provider: this.id,
                  source: 'hf-hub',
                  displayName: id,
                  ownedBy: id.split('/')[0] || 'huggingface',
                  chatCapable: true,
                  streamingSupported: true,
                  inputModalities: isMultimodal ? ['text', 'image'] : ['text'],
                  outputModalities: ['text'],
                  taskLabel: isMultimodal ? 'Multimodal Chat' : 'Text Chat',
                  tier: 'credits',
                  pricing: {
                    tier: 'credits',
                    note: 'Hugging Face Inference Providers (requires HF credits or PRO subscription)',
                  },
                  isLive: true,
                  providersCount: 1,
                });
              }
            }

            if (filtered.length > 0) {
              this.cachedModels = {
                expiresAt: Date.now() + CHAT_MODELS_CACHE_TTL_MS,
                source: 'hf-hub',
                models: filtered,
              };
              return filtered;
            }
          }
        } finally {
          timeout.clear();
        }
      } catch {
        // Handled below
      }

      return [];
    };

    this.inFlightModels = runDiscovery().finally(() => {
      this.inFlightModels = null;
    });
    return this.inFlightModels;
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

    const cached = this.compatibilityCache.get(trimmed);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    if (this.isConfigured()) {
      const catalog = await this.listChatModels();
      const matched = catalog.find((m) => m.id === trimmed);
      if (matched) {
        const ok: ModelCompatibilityVerification = {
          status: 'compatible',
          provider: this.id,
          source: this.cachedModels?.source || 'hf-router',
          task: matched.inputModalities.includes('image') ? 'image-text-to-text' : 'text-generation',
          capability: matched,
        };
        this.compatibilityCache.set(trimmed, {
          expiresAt: Date.now() + CHAT_MODELS_CACHE_TTL_MS,
          value: ok,
        });
        return ok;
      }
    }

    try {
      const { hubApiUrl } = getHuggingFaceEndpoints();
      const token = getHfToken();
      const encodedPath = trimmed
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');

      const headers: Record<string, string> = { Accept: 'application/json' };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const timeout = createTimeoutSignal(6_000);
      try {
        const res = await fetch(`${hubApiUrl}/models/${encodedPath}`, {
          headers,
          signal: timeout.signal,
        });

        if (res.status === 404) {
          const notFound: ModelCompatibilityVerification = {
            status: 'incompatible',
            provider: this.id,
            reason: `Model "${trimmed}" was not found on Hugging Face Hub or is not available for AI Chat.`,
          };
          this.compatibilityCache.set(trimmed, {
            expiresAt: Date.now() + CHAT_MODELS_CACHE_TTL_MS,
            value: notFound,
          });
          return notFound;
        }

        if (!res.ok) {
          return { status: 'unknown', provider: this.id };
        }

        const data: any = await res.json();
        const pipelineTag =
          typeof data?.pipeline_tag === 'string' ? data.pipeline_tag.trim().toLowerCase() : undefined;
        const tags: string[] = Array.isArray(data?.tags) ? data.tags.map(String) : [];

        if (pipelineTag && NON_CHAT_PIPELINE_TAGS.has(pipelineTag)) {
          const rejected: ModelCompatibilityVerification = {
            status: 'incompatible',
            provider: this.id,
            task: pipelineTag,
            reason: `Model "${trimmed}" is built for "${pipelineTag}" and is not a chat model.`,
          };
          this.compatibilityCache.set(trimmed, {
            expiresAt: Date.now() + CHAT_MODELS_CACHE_TTL_MS,
            value: rejected,
          });
          return rejected;
        }

        if (!isChatCompatibleHubMetadata(pipelineTag, tags)) {
          const rejected: ModelCompatibilityVerification = {
            status: 'incompatible',
            provider: this.id,
            task: pipelineTag || 'non-chat',
            reason: `Model "${trimmed}" (${pipelineTag ? `task: ${pipelineTag}` : 'non-chat model'}) does not support AI Chat.`,
          };
          this.compatibilityCache.set(trimmed, {
            expiresAt: Date.now() + CHAT_MODELS_CACHE_TTL_MS,
            value: rejected,
          });
          return rejected;
        }

        const lowerTags = tags.map((t) => t.toLowerCase());
        const hasConversationalSignal =
          pipelineTag === 'conversational' ||
          lowerTags.includes('conversational') ||
          lowerTags.includes('chat') ||
          Boolean(data?.config?.tokenizer_config?.chat_template) ||
          Boolean(data?.gguf?.chat_template);

        if (!hasConversationalSignal) {
          const rejected: ModelCompatibilityVerification = {
            status: 'incompatible',
            provider: this.id,
            task: pipelineTag,
            reason: `Model "${trimmed}" (${pipelineTag}) does not expose conversational chat template support.`,
          };
          this.compatibilityCache.set(trimmed, {
            expiresAt: Date.now() + CHAT_MODELS_CACHE_TTL_MS,
            value: rejected,
          });
          return rejected;
        }

        const compatible: ModelCompatibilityVerification = {
          status: 'compatible',
          provider: this.id,
          source: 'hf-hub',
          task: pipelineTag,
        };
        this.compatibilityCache.set(trimmed, {
          expiresAt: Date.now() + CHAT_MODELS_CACHE_TTL_MS,
          value: compatible,
        });
        return compatible;
      } finally {
        timeout.clear();
      }
    } catch {
      return { status: 'unknown', provider: this.id };
    }
  }

  public async complete(request: UnifiedChatRequest): Promise<UnifiedChatResponse> {
    const token = getHfToken();
    const model = request.model?.trim() || '';
    if (!token) {
      const err = {
        code: 'provider_not_configured' as const,
        provider: this.id,
        model,
        retryable: false,
        failoverEligible: true,
        message: 'Hugging Face provider is not configured (missing HF_API_TOKEN).',
      };
      return {
        mode: 'error',
        isLive: false,
        configured: false,
        provider: this.id,
        model,
        errorCode: err.code,
        error: err.message,
        normalizedError: err,
        message: { role: 'assistant', content: err.message },
      };
    }

    const { inferenceApiUrl } = getHuggingFaceEndpoints();
    const timeout = createTimeoutSignal(NON_STREAM_TIMEOUT_MS);
    const combined = combineAbortSignals([request.signal, timeout.signal]);

    try {
      const response = await fetch(inferenceApiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(buildHfChatPayload(model, request, false)),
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

      return {
        mode: 'live',
        isLive: true,
        configured: true,
        provider: this.id,
        model: typeof data?.model === 'string' && data.model.trim() ? data.model.trim() : model,
        requestedModel: model,
        finishReason,
        usage: data?.usage
          ? {
              promptTokens: data.usage.prompt_tokens,
              completionTokens: data.usage.completion_tokens,
              totalTokens: data.usage.total_tokens,
            }
          : undefined,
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
    const token = getHfToken();
    const model = request.model?.trim() || '';
    if (!token) {
      const normalizedError = {
        code: 'provider_not_configured' as const,
        provider: this.id,
        model,
        retryable: false,
        failoverEligible: true,
        message: 'Hugging Face provider is not configured (missing HF_API_TOKEN).',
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

    const { inferenceApiUrl } = getHuggingFaceEndpoints();
    const timeout = createTimeoutSignal(STREAM_TIMEOUT_MS);
    const combined = combineAbortSignals([request.signal, timeout.signal]);

    let upstream: globalThis.Response;
    try {
      upstream = await fetch(inferenceApiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(buildHfChatPayload(model, request, true)),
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
    let usage: UnifiedTokenUsage | undefined;

    try {
      while (true) {
        if (combined.signal.aborted) {
          break;
        }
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
            const parsedUsage = extractHfUsage(parsed?.usage);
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
        model,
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
