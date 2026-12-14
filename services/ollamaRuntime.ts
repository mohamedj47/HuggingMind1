import type {
  ModelCapabilityMetadata,
  UnifiedChatMessage,
  UnifiedStreamEvent,
} from '../types/ai';

export const OLLAMA_SETTINGS_STORAGE_KEY = 'huggingmind_ollama_settings_v1';
export const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434';

export interface OllamaSettings {
  baseUrl: string;
  lastSelectedModel: string | null;
}

export interface OllamaDiscoveredModelRaw {
  name: string;
  model?: string;
  size?: number;
  modified_at?: string;
  details?: {
    format?: string;
    family?: string;
    parameter_size?: string;
    quantization_level?: string;
  };
}

export interface OllamaConnectionResult {
  connected: boolean;
  baseUrl: string;
  models: ModelCapabilityMetadata[];
  rawModels: OllamaDiscoveredModelRaw[];
  error: string | null;
  corsLikelyBlocked: boolean;
  checkedAt: number;
}

const METADATA_IP_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  '100.100.100.200',
]);

/**
 * Validates and normalizes a client-side Ollama endpoint URL.
 * Runs strictly from the user's browser (never proxied through HuggingMind servers).
 */
export function validateOllamaBaseUrl(rawUrl: string): {
  valid: boolean;
  normalizedUrl: string;
  reason?: string;
} {
  const input = (rawUrl || '').trim() || DEFAULT_OLLAMA_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return {
      valid: false,
      normalizedUrl: DEFAULT_OLLAMA_BASE_URL,
      reason: 'Invalid Ollama URL. Use e.g. http://localhost:11434 or http://127.0.0.1:11434.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      normalizedUrl: DEFAULT_OLLAMA_BASE_URL,
      reason: 'Only http:// and https:// protocols are permitted for local Ollama connections.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalizedUrl: DEFAULT_OLLAMA_BASE_URL,
      reason: 'Embedded URL credentials are not allowed in Ollama base URLs.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || METADATA_IP_HOSTS.has(host)) {
    return {
      valid: false,
      normalizedUrl: DEFAULT_OLLAMA_BASE_URL,
      reason: 'Target host is blocked.',
    };
  }

  return {
    valid: true,
    normalizedUrl: `${parsed.protocol}//${parsed.host}`,
  };
}

export function loadPersistedOllamaSettings(): OllamaSettings {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { baseUrl: DEFAULT_OLLAMA_BASE_URL, lastSelectedModel: null };
  }
  try {
    const raw = window.localStorage.getItem(OLLAMA_SETTINGS_STORAGE_KEY);
    if (!raw) return { baseUrl: DEFAULT_OLLAMA_BASE_URL, lastSelectedModel: null };
    const parsed = JSON.parse(raw) as Partial<OllamaSettings>;
    const checked = validateOllamaBaseUrl(parsed.baseUrl || DEFAULT_OLLAMA_BASE_URL);
    return {
      baseUrl: checked.valid ? checked.normalizedUrl : DEFAULT_OLLAMA_BASE_URL,
      lastSelectedModel:
        typeof parsed.lastSelectedModel === 'string' && parsed.lastSelectedModel.trim()
          ? parsed.lastSelectedModel.trim()
          : null,
    };
  } catch {
    return { baseUrl: DEFAULT_OLLAMA_BASE_URL, lastSelectedModel: null };
  }
}

export function savePersistedOllamaSettings(settings: OllamaSettings): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const checked = validateOllamaBaseUrl(settings.baseUrl);
    window.localStorage.setItem(
      OLLAMA_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        baseUrl: checked.valid ? checked.normalizedUrl : DEFAULT_OLLAMA_BASE_URL,
        lastSelectedModel: settings.lastSelectedModel || null,
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function toOllamaCapabilityMetadata(
  raw: OllamaDiscoveredModelRaw
): ModelCapabilityMetadata {
  const details = raw.details || {};
  const sizeGb =
    typeof raw.size === 'number' && raw.size > 0
      ? `${(raw.size / (1024 * 1024 * 1024)).toFixed(1)} GiB`
      : null;
  const specBits = [
    details.parameter_size,
    details.quantization_level,
    sizeGb,
  ].filter(Boolean);

  return {
    id: raw.name,
    qualifiedId: `ollama::${raw.name}`,
    provider: 'ollama',
    source: 'local-ollama',
    displayName: raw.name,
    ownedBy: details.family || 'ollama-local',
    chatCapable: true,
    streamingSupported: true,
    inputModalities: ['text'],
    outputModalities: ['text'],
    taskLabel:
      specBits.length > 0 ? `Local Ollama (${specBits.join(' · ')})` : 'Local Ollama Model',
    tier: 'local',
    pricing: {
      tier: 'local',
      note: 'Executed directly on your local Ollama instance (never sent to HuggingMind server).',
    },
    isLive: true,
    tags: ['ollama', ...(details.format ? [details.format] : []), ...(details.family ? [details.family] : [])],
  };
}

export function getOllamaSetupGuidance(currentOrigin?: string): {
  corsOrigin: string;
  macCommand: string;
  linuxCommand: string;
  windowsPowershellCommand: string;
} {
  const origin =
    currentOrigin ||
    (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000');
  return {
    corsOrigin: origin,
    macCommand: `launchctl setenv OLLAMA_ORIGINS "${origin}" && ollama serve`,
    linuxCommand: `OLLAMA_ORIGINS="${origin}" ollama serve`,
    windowsPowershellCommand: `$env:OLLAMA_ORIGINS="${origin}"; ollama serve`,
  };
}

function isLikelyCorsOrNetworkBlock(err: unknown, baseUrl: string): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  const isMixedContent =
    typeof window !== 'undefined' &&
    window.location?.protocol === 'https:' &&
    baseUrl.startsWith('http://') &&
    !baseUrl.includes('localhost') &&
    !baseUrl.includes('127.0.0.1');

  return (
    isMixedContent ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('cors') ||
    msg.includes('load failed')
  );
}

export async function discoverOllamaModels(
  rawBaseUrl: string,
  options?: { signal?: AbortSignal; fetchImpl?: typeof fetch; timeoutMs?: number }
): Promise<OllamaConnectionResult> {
  const urlCheck = validateOllamaBaseUrl(rawBaseUrl);
  if (!urlCheck.valid) {
    return {
      connected: false,
      baseUrl: urlCheck.normalizedUrl,
      models: [],
      rawModels: [],
      error: urlCheck.reason || 'Invalid Ollama URL.',
      corsLikelyBlocked: false,
      checkedAt: Date.now(),
    };
  }

  const baseUrl = urlCheck.normalizedUrl;
  const fetchFn = options?.fetchImpl || globalThis.fetch;
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? 4500;
  const timeoutId = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  const forwardAbort = () => controller.abort();
  options?.signal?.addEventListener('abort', forwardAbort, { once: true });

  try {
    const response = await fetchFn(`${baseUrl}/api/tags`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        connected: false,
        baseUrl,
        models: [],
        rawModels: [],
        error: `Ollama responded with HTTP ${response.status} from ${baseUrl}/api/tags.`,
        corsLikelyBlocked: response.status === 403,
        checkedAt: Date.now(),
      };
    }

    const payload = (await response.json().catch(() => null)) as {
      models?: OllamaDiscoveredModelRaw[];
    } | null;

    const rawModels = Array.isArray(payload?.models)
      ? payload!.models.filter((m) => Boolean(m?.name))
      : [];
    const models = rawModels.map(toOllamaCapabilityMetadata);

    return {
      connected: true,
      baseUrl,
      models,
      rawModels,
      error: null,
      corsLikelyBlocked: false,
      checkedAt: Date.now(),
    };
  } catch (err) {
    if (options?.signal?.aborted) {
      return {
        connected: false,
        baseUrl,
        models: [],
        rawModels: [],
        error: 'Ollama check aborted.',
        corsLikelyBlocked: false,
        checkedAt: Date.now(),
      };
    }

    const timedOut = err instanceof Error && err.name === 'AbortError';
    const corsLikelyBlocked = !timedOut && isLikelyCorsOrNetworkBlock(err, baseUrl);
    const error = timedOut
      ? `Timed out connecting to local Ollama at ${baseUrl}. Ensure "ollama serve" is running.`
      : corsLikelyBlocked
        ? `Could not reach Ollama at ${baseUrl}. Either Ollama is not running, or browser CORS blocked the request (configure OLLAMA_ORIGINS).`
        : err instanceof Error
          ? err.message
          : `Unable to connect to Ollama at ${baseUrl}.`;

    return {
      connected: false,
      baseUrl,
      models: [],
      rawModels: [],
      error,
      corsLikelyBlocked,
      checkedAt: Date.now(),
    };
  } finally {
    globalThis.clearTimeout(timeoutId);
    options?.signal?.removeEventListener('abort', forwardAbort);
  }
}

export async function *streamOllamaChat(params: {
  baseUrl: string;
  model: string;
  messages: UnifiedChatMessage[];
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): AsyncIterable<UnifiedStreamEvent> {
  const urlCheck = validateOllamaBaseUrl(params.baseUrl);
  if (!urlCheck.valid) {
    throw new Error(urlCheck.reason || 'Invalid Ollama base URL.');
  }

  const modelName = params.model.replace(/^ollama::/i, '').trim();
  if (!modelName) {
    throw new Error('Ollama model name is required.');
  }

  const fetchFn = params.fetchImpl || globalThis.fetch;
  const response = await fetchFn(`${urlCheck.normalizedUrl}/api/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: modelName,
      messages: params.messages,
      stream: true,
    }),
    signal: params.signal,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    let parsedMsg = errText;
    try {
      const jsonErr = JSON.parse(errText) as { error?: string };
      if (jsonErr?.error) parsedMsg = jsonErr.error;
    } catch {
      // keep raw text
    }
    throw new Error(
      parsedMsg || `Ollama /api/chat failed with HTTP ${response.status}.`
    );
  }

  yield {
    type: 'meta',
    mode: 'live',
    isLive: true,
    configured: true,
    provider: 'ollama',
    model: modelName,
  };

  if (!response.body) {
    const data = (await response.json().catch(() => null)) as {
      message?: { content?: string };
    } | null;
    if (data?.message?.content) {
      yield { type: 'delta', content: data.message.content };
    }
    yield {
      type: 'done',
      mode: 'live',
      isLive: true,
      configured: true,
      provider: 'ollama',
      model: modelName,
      finishReason: 'stop',
    };
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        let parsed: {
          message?: { content?: string };
          done?: boolean;
          done_reason?: string;
          error?: string;
          prompt_eval_count?: number;
          eval_count?: number;
        };
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          continue;
        }

        if (parsed.error) {
          throw new Error(parsed.error);
        }
        if (parsed.message?.content) {
          yield { type: 'delta', content: parsed.message.content };
        }
        if (parsed.done) {
          yield {
            type: 'done',
            mode: 'live',
            isLive: true,
            configured: true,
            provider: 'ollama',
            model: modelName,
            finishReason: parsed.done_reason || 'stop',
            usage:
              typeof parsed.eval_count === 'number' ||
              typeof parsed.prompt_eval_count === 'number'
                ? {
                    promptTokens: parsed.prompt_eval_count,
                    completionTokens: parsed.eval_count,
                    totalTokens:
                      (parsed.prompt_eval_count ?? 0) + (parsed.eval_count ?? 0),
                  }
                : undefined,
          };
          return;
        }
      }
    }

    // Flush trailing NDJSON line if server closed cleanly without trailing newline
    if (buffer.trim()) {
      try {
        const trailing = JSON.parse(buffer.trim()) as {
          message?: { content?: string };
          done?: boolean;
          error?: string;
        };
        if (trailing.error) throw new Error(trailing.error);
        if (trailing.message?.content) {
          yield { type: 'delta', content: trailing.message.content };
        }
      } catch {
        // Ignore incomplete trailing buffer
      }
    }

    yield {
      type: 'done',
      mode: 'live',
      isLive: true,
      configured: true,
      provider: 'ollama',
      model: modelName,
      finishReason: 'stop',
    };
  } finally {
    reader.releaseLock();
  }
}
