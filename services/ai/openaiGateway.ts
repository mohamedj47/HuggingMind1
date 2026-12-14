import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  validateApiKey,
  type ApiKeyAuthenticatedRequest,
  type ApiKeyStoreAdapter,
} from '../apiKeyService.ts';
import type { RateLimitStore } from '../../server/rateLimit.ts';
import { MemoryRateLimitStore } from '../../server/rateLimit.ts';
import type { ApiKeyInvalidReason, ApiKeyScope } from '../../types/apiKeys.ts';
import type {
  ModelCapabilityMetadata,
  NormalizedAIError,
  UnifiedChatMessage,
} from '../../types/ai.ts';
import type { ServerProviderRegistry } from './registry.ts';
import { isValidModelIdentifier } from './providers/hfCompatibility.ts';

export interface OpenAIErrorResponse {
  error: {
    message: string;
    type:
      | 'invalid_request_error'
      | 'authentication_error'
      | 'permission_error'
      | 'not_found_error'
      | 'rate_limit_error'
      | 'insufficient_quota'
      | 'api_error'
      | 'server_error';
    param: string | null;
    code: string | null;
  };
}

export function buildOpenAIError(params: {
  message: string;
  type: OpenAIErrorResponse['error']['type'];
  param?: string | null;
  code?: string | null;
}): OpenAIErrorResponse {
  return {
    error: {
      message: params.message,
      type: params.type,
      param: params.param ?? null,
      code: params.code ?? null,
    },
  };
}

export function mapApiKeyFailureToOpenAI(
  reason: ApiKeyInvalidReason | undefined,
  message?: string
): { status: number; body: OpenAIErrorResponse } {
  switch (reason) {
    case 'insufficient_scope':
      return {
        status: 403,
        body: buildOpenAIError({
          message:
            message ||
            'Your HuggingMind API token does not have the required permission scope for this endpoint.',
          type: 'permission_error',
          code: 'insufficient_scope',
        }),
      };
    case 'revoked':
      return {
        status: 401,
        body: buildOpenAIError({
          message: message || 'This HuggingMind API token has been revoked.',
          type: 'authentication_error',
          code: 'token_revoked',
        }),
      };
    case 'expired':
      return {
        status: 401,
        body: buildOpenAIError({
          message: message || 'This HuggingMind API token has expired.',
          type: 'authentication_error',
          code: 'token_expired',
        }),
      };
    case 'unavailable':
      return {
        status: 503,
        body: buildOpenAIError({
          message: message || 'HuggingMind API token verification service is unavailable.',
          type: 'server_error',
          code: 'auth_service_unavailable',
        }),
      };
    case 'missing':
    case 'malformed':
    case 'not_found':
    case 'hash_mismatch':
    default:
      return {
        status: 401,
        body: buildOpenAIError({
          message:
            reason === 'missing'
              ? 'Missing Authorization: Bearer hm_live_... API token.'
              : reason === 'malformed'
                ? 'Invalid API token format. This endpoint requires a native HuggingMind token (hm_live_...).'
                : message || 'Invalid HuggingMind API token.',
          type: 'authentication_error',
          code: 'invalid_api_key',
        }),
      };
  }
}

export function mapNormalizedErrorToOpenAI(err: NormalizedAIError): {
  status: number;
  body: OpenAIErrorResponse;
} {
  switch (err.code) {
    case 'credits_exhausted':
      return {
        status: 402,
        body: buildOpenAIError({
          message: err.message,
          type: 'insufficient_quota',
          code: 'credits_exhausted',
        }),
      };
    case 'rate_limited':
      return {
        status: 429,
        body: buildOpenAIError({
          message: err.message,
          type: 'rate_limit_error',
          code: 'rate_limit_exceeded',
        }),
      };
    case 'model_not_supported':
      return {
        status: err.upstreamStatus === 404 ? 404 : 400,
        body: buildOpenAIError({
          message: err.message,
          type: err.upstreamStatus === 404 ? 'not_found_error' : 'invalid_request_error',
          param: 'model',
          code: 'model_not_supported',
        }),
      };
    case 'context_too_long':
      return {
        status: 400,
        body: buildOpenAIError({
          message: err.message,
          type: 'invalid_request_error',
          param: 'messages',
          code: 'context_length_exceeded',
        }),
      };
    case 'invalid_request':
      return {
        status: 400,
        body: buildOpenAIError({
          message: err.message,
          type: 'invalid_request_error',
          code: 'invalid_request',
        }),
      };
    case 'auth_invalid':
      return {
        status: 502,
        body: buildOpenAIError({
          message: `Upstream provider authentication failed for "${err.provider}".`,
          type: 'api_error',
          code: 'upstream_auth_failed',
        }),
      };
    case 'provider_not_configured':
      return {
        status: 503,
        body: buildOpenAIError({
          message: err.message,
          type: 'server_error',
          code: 'provider_not_configured',
        }),
      };
    case 'timeout':
      return {
        status: 504,
        body: buildOpenAIError({
          message: err.message,
          type: 'server_error',
          code: 'upstream_timeout',
        }),
      };
    case 'provider_unavailable':
    case 'network_error':
    default:
      return {
        status: err.upstreamStatus && err.upstreamStatus >= 500 ? err.upstreamStatus : 503,
        body: buildOpenAIError({
          message: err.message,
          type: 'server_error',
          code: err.code || 'provider_unavailable',
        }),
      };
  }
}

export function createOpenAIApiKeyMiddleware(options: {
  acceptedScopeSets: readonly (readonly ApiKeyScope[])[];
  store?: ApiKeyStoreAdapter;
}) {
  return async (req: ApiKeyAuthenticatedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    const rawKey = match ? match[1].trim() : '';

    // First verify token validity without scope rejection so expired/revoked/malformed return 401
    const baseResult = await validateApiKey(rawKey, {
      store: options.store,
    });

    if (!baseResult.valid || !baseResult.key) {
      const mapped = mapApiKeyFailureToOpenAI(baseResult.reason, baseResult.message);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(mapped.status).json(mapped.body);
    }

    const granted = new Set(baseResult.key.scopes || []);
    const satisfied = options.acceptedScopeSets.some((requiredSet) =>
      requiredSet.every((scope) => granted.has(scope))
    );

    if (!satisfied) {
      const requiredLabels = options.acceptedScopeSets
        .map((set) => set.join('+'))
        .join(' or ');
      const mapped = mapApiKeyFailureToOpenAI(
        'insufficient_scope',
        `API token is missing required scope (${requiredLabels}).`
      );
      res.setHeader('Cache-Control', 'no-store');
      return res.status(mapped.status).json(mapped.body);
    }

    req.apiKeyAuth = baseResult.key;
    return next();
  };
}

function resolveClientIp(req: Request): string {
  const rawIp = (req.ip || req.socket?.remoteAddress || '').trim();
  if (!rawIp) return 'local';
  return rawIp.startsWith('::ffff:') ? rawIp.slice('::ffff:'.length) : rawIp;
}

export function createOpenAIRateLimiter(options: {
  windowMs: number;
  max: number;
  keyPrefix: string;
  store?: RateLimitStore;
}) {
  const store = options.store ?? new MemoryRateLimitStore();

  return async (req: ApiKeyAuthenticatedRequest, res: Response, next: NextFunction) => {
    // Key by authenticated token ID when available, otherwise fallback to IP
    const identity = req.apiKeyAuth?.id
      ? `key:${req.apiKeyAuth.id}`
      : `ip:${resolveClientIp(req)}`;
    const bucketKey = `${options.keyPrefix}:${identity}`;

    try {
      const decision = await store.consume(bucketKey, options.windowMs, options.max);
      res.setHeader('X-RateLimit-Limit', String(decision.limit));
      res.setHeader('X-RateLimit-Remaining', String(decision.remaining));
      res.setHeader('X-RateLimit-Scope', decision.scope);

      if (!decision.allowed) {
        res.setHeader('Retry-After', String(decision.retryAfterSeconds));
        return res.status(429).json(
          buildOpenAIError({
            message: `Rate limit exceeded. Retry after ${decision.retryAfterSeconds}s.`,
            type: 'rate_limit_error',
            code: 'rate_limit_exceeded',
          })
        );
      }

      return next();
    } catch {
      res.setHeader('X-RateLimit-Limit', String(options.max));
      res.setHeader('X-RateLimit-Scope', 'degraded-bypass');
      return next();
    }
  };
}

interface ValidatedOpenAIChatPayload {
  valid: boolean;
  param?: string;
  error?: string;
  model: string;
  messages: UnifiedChatMessage[];
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  maxCompletionTokens?: number;
  stop?: string | string[];
  stream: boolean;
  includeUsageInStream: boolean;
}

function normalizeMessageContent(rawContent: unknown): string | null {
  if (typeof rawContent === 'string') {
    return rawContent.trim() ? rawContent : null;
  }
  if (Array.isArray(rawContent)) {
    const parts: string[] = [];
    for (const part of rawContent) {
      if (typeof part === 'string') {
        parts.push(part);
      } else if (
        part &&
        typeof part === 'object' &&
        (part as { type?: unknown }).type === 'text' &&
        typeof (part as { text?: unknown }).text === 'string'
      ) {
        parts.push((part as { text: string }).text);
      }
    }
    const joined = parts.join('\n').trim();
    return joined || null;
  }
  return null;
}

export function validateOpenAIChatCompletionsPayload(
  body: unknown
): ValidatedOpenAIChatPayload {
  const empty: ValidatedOpenAIChatPayload = {
    valid: false,
    model: '',
    messages: [],
    stream: false,
    includeUsageInStream: false,
  };

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ...empty, error: 'Request body must be a JSON object.' };
  }

  const record = body as Record<string, unknown>;

  if (typeof record.model !== 'string' || !record.model.trim()) {
    return {
      ...empty,
      param: 'model',
      error: 'The "model" field is required and must be a non-empty string.',
    };
  }
  const model = record.model.trim();
  if (!isValidModelIdentifier(model)) {
    return {
      ...empty,
      param: 'model',
      error: `Invalid model identifier "${model}".`,
    };
  }

  if (!Array.isArray(record.messages) || record.messages.length === 0) {
    return {
      ...empty,
      param: 'messages',
      error: 'The "messages" field must be a non-empty array.',
    };
  }
  if (record.messages.length > 64) {
    return {
      ...empty,
      param: 'messages',
      error: 'Conversation history exceeds maximum of 64 messages.',
    };
  }

  const messages: UnifiedChatMessage[] = [];
  let totalLength = 0;

  for (let i = 0; i < record.messages.length; i += 1) {
    const entry = record.messages[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return {
        ...empty,
        param: 'messages',
        error: `messages[${i}] must be an object with "role" and "content".`,
      };
    }
    const msg = entry as Record<string, unknown>;
    const rawRole = msg.role;
    const mappedRole =
      rawRole === 'developer'
        ? 'system'
        : rawRole === 'system' || rawRole === 'user' || rawRole === 'assistant'
          ? rawRole
          : null;
    if (!mappedRole) {
      return {
        ...empty,
        param: 'messages',
        error: `messages[${i}].role must be one of: system, developer, user, assistant.`,
      };
    }

    const content = normalizeMessageContent(msg.content);
    if (!content) {
      return {
        ...empty,
        param: 'messages',
        error: `messages[${i}].content must contain non-empty text content.`,
      };
    }
    if (content.length > 32_000) {
      return {
        ...empty,
        param: 'messages',
        error: `messages[${i}].content exceeds 32,000 character limit.`,
      };
    }
    totalLength += content.length;
    messages.push({ role: mappedRole, content: content.trim() });
  }

  if (totalLength > 128_000) {
    return {
      ...empty,
      param: 'messages',
      error: 'Total conversation payload exceeds 128,000 character limit.',
    };
  }

  let temperature: number | undefined;
  if (record.temperature !== undefined && record.temperature !== null) {
    if (
      typeof record.temperature !== 'number' ||
      !Number.isFinite(record.temperature) ||
      record.temperature < 0 ||
      record.temperature > 2
    ) {
      return {
        ...empty,
        param: 'temperature',
        error: '"temperature" must be a finite number between 0 and 2.',
      };
    }
    temperature = record.temperature;
  }

  let topP: number | undefined;
  if (record.top_p !== undefined && record.top_p !== null) {
    if (
      typeof record.top_p !== 'number' ||
      !Number.isFinite(record.top_p) ||
      record.top_p <= 0 ||
      record.top_p > 1
    ) {
      return {
        ...empty,
        param: 'top_p',
        error: '"top_p" must be a finite number in (0, 1].',
      };
    }
    topP = record.top_p;
  }

  let maxTokens: number | undefined;
  if (record.max_tokens !== undefined && record.max_tokens !== null) {
    if (
      typeof record.max_tokens !== 'number' ||
      !Number.isInteger(record.max_tokens) ||
      record.max_tokens < 1 ||
      record.max_tokens > 32_768
    ) {
      return {
        ...empty,
        param: 'max_tokens',
        error: '"max_tokens" must be an integer between 1 and 32768.',
      };
    }
    maxTokens = record.max_tokens;
  }

  let maxCompletionTokens: number | undefined;
  if (record.max_completion_tokens !== undefined && record.max_completion_tokens !== null) {
    if (
      typeof record.max_completion_tokens !== 'number' ||
      !Number.isInteger(record.max_completion_tokens) ||
      record.max_completion_tokens < 1 ||
      record.max_completion_tokens > 32_768
    ) {
      return {
        ...empty,
        param: 'max_completion_tokens',
        error: '"max_completion_tokens" must be an integer between 1 and 32768.',
      };
    }
    maxCompletionTokens = record.max_completion_tokens;
  }

  let stop: string | string[] | undefined;
  if (record.stop !== undefined && record.stop !== null) {
    if (typeof record.stop === 'string') {
      if (!record.stop.length || record.stop.length > 256) {
        return {
          ...empty,
          param: 'stop',
          error: '"stop" string must be between 1 and 256 characters.',
        };
      }
      stop = record.stop;
    } else if (Array.isArray(record.stop)) {
      if (record.stop.length === 0 || record.stop.length > 4) {
        return {
          ...empty,
          param: 'stop',
          error: '"stop" array must contain between 1 and 4 stop sequences.',
        };
      }
      const stopSeqs: string[] = [];
      for (const s of record.stop) {
        if (typeof s !== 'string' || !s.length || s.length > 256) {
          return {
            ...empty,
            param: 'stop',
            error: 'Each entry in "stop" must be a non-empty string (max 256 chars).',
          };
        }
        stopSeqs.push(s);
      }
      stop = stopSeqs;
    } else {
      return {
        ...empty,
        param: 'stop',
        error: '"stop" must be a string or an array of up to 4 strings.',
      };
    }
  }

  let stream = false;
  if (record.stream !== undefined) {
    if (typeof record.stream !== 'boolean') {
      return {
        ...empty,
        param: 'stream',
        error: '"stream" must be a boolean.',
      };
    }
    stream = record.stream;
  }

  const includeUsageInStream = Boolean(
    record.stream_options &&
      typeof record.stream_options === 'object' &&
      (record.stream_options as { include_usage?: unknown }).include_usage === true
  );

  return {
    valid: true,
    model,
    messages,
    temperature,
    topP,
    maxTokens,
    maxCompletionTokens,
    stop,
    stream,
    includeUsageInStream,
  };
}

function toOpenAIModelObject(model: ModelCapabilityMetadata, createdEpoch: number) {
  return {
    id: `${model.provider}/${model.id}`,
    object: 'model' as const,
    created: createdEpoch,
    owned_by: model.ownedBy || model.provider,
    provider: model.provider,
    model_id: model.id,
    task: model.inputModalities.includes('image') ? 'image-text-to-text' : 'text-generation',
    task_label: model.taskLabel,
    tier: model.tier,
    pricing: model.pricing,
    streaming: model.streamingSupported,
    context_window: model.contextWindow ?? null,
    availability: 'available' as const,
  };
}

export async function handleOpenAIListModels(
  req: ApiKeyAuthenticatedRequest,
  res: Response,
  registry: ServerProviderRegistry
) {
  res.setHeader('Cache-Control', 'no-store');
  const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';

  try {
    const result = await registry.listLiveGatewayModels({ forceRefresh });
    const createdEpoch = Math.floor(Date.now() / 1000);
    return res.json({
      object: 'list',
      data: result.models.map((m) => toOpenAIModelObject(m, createdEpoch)),
    });
  } catch {
    return res.status(503).json(
      buildOpenAIError({
        message: 'Unable to list executable gateway models right now.',
        type: 'server_error',
        code: 'models_unavailable',
      })
    );
  }
}

function writeSseChunk(res: Response, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

export async function handleOpenAIChatCompletions(
  req: ApiKeyAuthenticatedRequest,
  res: Response,
  registry: ServerProviderRegistry
) {
  res.setHeader('Cache-Control', 'no-store');
  const parsed = validateOpenAIChatCompletionsPayload(req.body);
  if (!parsed.valid) {
    return res.status(400).json(
      buildOpenAIError({
        message: parsed.error || 'Invalid OpenAI chat completions request.',
        type: 'invalid_request_error',
        param: parsed.param ?? null,
        code: 'invalid_request',
      })
    );
  }

  const target = await registry.resolveGatewayTarget(parsed.model, {
    stream: parsed.stream,
  });

  if ('error' in target) {
    const mapped = mapNormalizedErrorToOpenAI(target.error);
    if (target.error.retryAfterSeconds) {
      res.setHeader('Retry-After', String(target.error.retryAfterSeconds));
    }
    return res.status(mapped.status).json(mapped.body);
  }

  const abortController = new AbortController();
  const handleDisconnect = () => {
    if (!abortController.signal.aborted) {
      abortController.abort(new Error('Client disconnected'));
    }
  };

  req.on('aborted', handleDisconnect);
  res.on('close', () => {
    if (!res.writableEnded) {
      handleDisconnect();
    }
  });

  const completionId = `chatcmpl-${crypto.randomBytes(12).toString('hex')}`;
  const createdEpoch = Math.floor(Date.now() / 1000);

  if (!parsed.stream) {
    try {
      const response = await target.provider.complete({
        provider: target.provider.id,
        model: target.model,
        messages: parsed.messages,
        temperature: parsed.temperature,
        topP: parsed.topP,
        maxTokens: parsed.maxTokens,
        maxCompletionTokens: parsed.maxCompletionTokens,
        stop: parsed.stop,
        stream: false,
        allowFailover: false,
        signal: abortController.signal,
      });

      if (abortController.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }

      if (response.mode === 'error') {
        if (response.normalizedError) {
          registry.recordProviderError(target.provider.id, response.normalizedError);
          const mapped = mapNormalizedErrorToOpenAI(response.normalizedError);
          if (response.normalizedError.retryAfterSeconds) {
            res.setHeader('Retry-After', String(response.normalizedError.retryAfterSeconds));
          }
          return res.status(mapped.status).json(mapped.body);
        }
        return res.status(502).json(
          buildOpenAIError({
            message: response.error || 'Upstream inference failed.',
            type: 'api_error',
            code: 'upstream_error',
          })
        );
      }

      registry.clearCooldown(target.provider.id);

      const promptTokens = response.usage?.promptTokens ?? 0;
      const completionTokens = response.usage?.completionTokens ?? 0;
      const totalTokens = response.usage?.totalTokens ?? promptTokens + completionTokens;

      return res.status(200).json({
        id: completionId,
        object: 'chat.completion',
        created: createdEpoch,
        model: target.gatewayModelId,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: response.message.content,
            },
            finish_reason: response.finishReason || 'stop',
          },
        ],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: totalTokens,
        },
        huggingmind: {
          provider: target.provider.id,
          resolved_model: response.model || target.model,
        },
      });
    } catch {
      if (abortController.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      return res.status(503).json(
        buildOpenAIError({
          message: 'Inference provider failed before completing the response.',
          type: 'server_error',
          code: 'provider_unavailable',
        })
      );
    }
  }

  // Streaming SSE path (OpenAI chat.completion.chunk format)
  let sseStarted = false;
  let sentRoleDelta = false;

  const ensureSseHeaders = () => {
    if (sseStarted) return;
    sseStarted = true;
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }
  };

  try {
    for await (const evt of target.provider.stream({
      provider: target.provider.id,
      model: target.model,
      messages: parsed.messages,
      temperature: parsed.temperature,
      topP: parsed.topP,
      maxTokens: parsed.maxTokens,
      maxCompletionTokens: parsed.maxCompletionTokens,
      stop: parsed.stop,
      stream: true,
      allowFailover: false,
      signal: abortController.signal,
    })) {
      if (abortController.signal.aborted || res.writableEnded) {
        break;
      }

      if (evt.type === 'meta') {
        registry.clearCooldown(target.provider.id);
        ensureSseHeaders();
        if (!sentRoleDelta) {
          sentRoleDelta = true;
          writeSseChunk(res, {
            id: completionId,
            object: 'chat.completion.chunk',
            created: createdEpoch,
            model: target.gatewayModelId,
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: '' },
                finish_reason: null,
              },
            ],
          });
        }
      } else if (evt.type === 'delta') {
        ensureSseHeaders();
        const deltaPayload: Record<string, string> = sentRoleDelta
          ? { content: evt.content }
          : { role: 'assistant', content: evt.content };
        sentRoleDelta = true;
        writeSseChunk(res, {
          id: completionId,
          object: 'chat.completion.chunk',
          created: createdEpoch,
          model: target.gatewayModelId,
          choices: [
            {
              index: 0,
              delta: deltaPayload,
              finish_reason: null,
            },
          ],
        });
      } else if (evt.type === 'done') {
        ensureSseHeaders();
        const usageObj = evt.usage
          ? {
              prompt_tokens: evt.usage.promptTokens ?? 0,
              completion_tokens: evt.usage.completionTokens ?? 0,
              total_tokens:
                evt.usage.totalTokens ??
                (evt.usage.promptTokens ?? 0) + (evt.usage.completionTokens ?? 0),
            }
          : undefined;

        writeSseChunk(res, {
          id: completionId,
          object: 'chat.completion.chunk',
          created: createdEpoch,
          model: target.gatewayModelId,
          choices: [
            {
              index: 0,
              delta: {},
              finish_reason: evt.finishReason || 'stop',
            },
          ],
          ...(parsed.includeUsageInStream && usageObj ? { usage: usageObj } : {}),
        });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      } else if (evt.type === 'error') {
        registry.recordProviderError(target.provider.id, evt.normalizedError);
        const mapped = mapNormalizedErrorToOpenAI(evt.normalizedError);
        if (!sseStarted) {
          if (evt.normalizedError.retryAfterSeconds) {
            res.setHeader('Retry-After', String(evt.normalizedError.retryAfterSeconds));
          }
          return res.status(mapped.status).json(mapped.body);
        }
        writeSseChunk(res, mapped.body);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
    }

    if (!abortController.signal.aborted && !res.writableEnded) {
      if (!sseStarted) {
        return res.status(503).json(
          buildOpenAIError({
            message: 'Upstream inference stream closed unexpectedly before emitting data.',
            type: 'server_error',
            code: 'provider_unavailable',
          })
        );
      }
      res.write('data: [DONE]\n\n');
      res.end();
    } else if (!res.writableEnded) {
      res.end();
    }
  } catch {
    if (abortController.signal.aborted || res.writableEnded) {
      if (!res.writableEnded) res.end();
      return;
    }
    if (!sseStarted) {
      return res.status(503).json(
        buildOpenAIError({
          message: 'Upstream inference stream failed.',
          type: 'server_error',
          code: 'provider_unavailable',
        })
      );
    }
    writeSseChunk(
      res,
      buildOpenAIError({
        message: 'Upstream inference stream failed.',
        type: 'server_error',
        code: 'provider_unavailable',
      })
    );
    res.write('data: [DONE]\n\n');
    res.end();
  }
}
