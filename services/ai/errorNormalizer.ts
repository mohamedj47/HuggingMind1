import type { AIProviderId, NormalizedAIError } from '../../types/ai.ts';
import { isAbortOrTimeoutError } from './abortUtils.ts';

function extractProviderErrorDetails(rawBody: string): {
  providerMessage: string;
  providerCode: string;
} {
  if (!rawBody) {
    return { providerMessage: '', providerCode: '' };
  }

  try {
    const parsed = JSON.parse(rawBody);
    const providerMessage =
      typeof parsed?.error?.message === 'string'
        ? parsed.error.message.trim()
        : typeof parsed?.error === 'string'
          ? parsed.error.trim()
          : typeof parsed?.message === 'string'
            ? parsed.message.trim()
            : '';

    const providerCode =
      typeof parsed?.error?.code === 'string'
        ? parsed.error.code.trim()
        : typeof parsed?.code === 'string'
          ? parsed.code.trim()
          : '';

    return {
      providerMessage: providerMessage.slice(0, 260),
      providerCode,
    };
  } catch {
    return {
      providerMessage: rawBody.trim().slice(0, 220),
      providerCode: '',
    };
  }
}

export function parseRetryAfterSeconds(headerValue?: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.ceil(numeric);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const deltaSec = Math.ceil((dateMs - Date.now()) / 1000);
    return deltaSec > 0 ? deltaSec : undefined;
  }
  return undefined;
}

export function normalizeUpstreamHttpError(params: {
  provider: AIProviderId;
  status: number;
  model?: string;
  rawBody?: string;
  retryAfterHeader?: string | null;
}): NormalizedAIError {
  const { provider, status, model, rawBody = '', retryAfterHeader } = params;
  const { providerMessage, providerCode } = extractProviderErrorDetails(rawBody);
  const retryAfterSeconds = parseRetryAfterSeconds(retryAfterHeader);

  if (status === 402) {
    const providerTitle =
      provider === 'huggingface'
        ? 'Hugging Face'
        : provider === 'groq'
          ? 'Groq'
          : provider === 'openrouter'
            ? 'OpenRouter'
            : provider;

    return {
      code: 'credits_exhausted',
      provider,
      model,
      upstreamStatus: status,
      retryable: false,
      failoverEligible: true,
      message: `${providerTitle} inference credits are exhausted or require billing (HTTP 402). Configure another provider or switch to Local Preview Mode.`,
    };
  }

  if (status === 429) {
    return {
      code: 'rate_limited',
      provider,
      model,
      upstreamStatus: status,
      retryable: true,
      failoverEligible: true,
      retryAfterSeconds,
      message: retryAfterSeconds
        ? `Provider "${provider}" rate limit reached (HTTP 429). Retry in ~${retryAfterSeconds}s.`
        : `Provider "${provider}" rate limit reached (HTTP 429). Please retry shortly.`,
    };
  }

  if (status === 401 || status === 403) {
    return {
      code: 'auth_invalid',
      provider,
      model,
      upstreamStatus: status,
      retryable: false,
      failoverEligible: true,
      message: `Authentication failed for provider "${provider}" (HTTP ${status}). Verify the server API token.`,
    };
  }

  if (
    (status === 400 || status === 404) &&
    (providerCode === 'model_not_supported' ||
      /not a chat model|not supported|model .* not found|does not exist/i.test(providerMessage))
  ) {
    return {
      code: 'model_not_supported',
      provider,
      model,
      upstreamStatus: status,
      retryable: false,
      failoverEligible: false,
      message: model
        ? `Model "${model}" does not support AI Chat on provider "${provider}". Please select a compatible chat model.`
        : `Selected model does not support AI Chat on provider "${provider}".`,
    };
  }

  if (status === 400 && /context length|maximum context|too many tokens/i.test(providerMessage)) {
    return {
      code: 'context_too_long',
      provider,
      model,
      upstreamStatus: status,
      retryable: false,
      failoverEligible: false,
      message: `Conversation exceeds the maximum context window supported by "${model || provider}".`,
    };
  }

  if (status >= 500) {
    return {
      code: 'provider_unavailable',
      provider,
      model,
      upstreamStatus: status,
      retryable: true,
      failoverEligible: true,
      message: providerMessage
        ? `Provider "${provider}" returned status ${status}: ${providerMessage}`
        : `Provider "${provider}" is temporarily unavailable (HTTP ${status}).`,
    };
  }

  return {
    code: status >= 400 && status < 500 ? 'invalid_request' : 'provider_unavailable',
    provider,
    model,
    upstreamStatus: status,
    retryable: false,
    failoverEligible: false,
    message: providerMessage
      ? `Provider "${provider}" returned status ${status}: ${providerMessage}`
      : `Provider "${provider}" returned status ${status}.`,
  };
}

export function normalizeExceptionError(params: {
  provider: AIProviderId;
  model?: string;
  error: unknown;
  clientAborted?: boolean;
}): NormalizedAIError {
  const { provider, model, error, clientAborted } = params;

  if (clientAborted) {
    return {
      code: 'aborted',
      provider,
      model,
      retryable: false,
      failoverEligible: false,
      message: 'Request cancelled by client.',
    };
  }

  const classified = isAbortOrTimeoutError(error);
  if (classified.isTimeout) {
    return {
      code: 'timeout',
      provider,
      model,
      retryable: true,
      failoverEligible: true,
      message: `Provider "${provider}" timed out before completing the response.`,
    };
  }

  if (classified.isAbort) {
    return {
      code: 'aborted',
      provider,
      model,
      retryable: false,
      failoverEligible: false,
      message: 'Request was cancelled.',
    };
  }

  return {
    code: 'network_error',
    provider,
    model,
    retryable: true,
    failoverEligible: true,
    message: `Unable to reach provider "${provider}": ${classified.message}`,
  };
}
