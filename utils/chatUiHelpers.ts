import type {
  AIStatusResponse,
  ExplicitFallbackTarget,
  ModelCapabilityMetadata,
  NormalizedAIError,
  ProviderHealthSnapshot,
  ServerAIProviderId,
} from '../types/ai.ts';
import {
  inferProviderDeterministically,
  type ConversationProvider,
} from './chatStorage.ts';

export const PROVIDER_DISPLAY_ORDER: readonly ServerAIProviderId[] = [
  'huggingface',
  'groq',
  'openrouter',
  'preview',
];

export const PROVIDER_SHORT_LABELS: Record<ConversationProvider, string> = {
  huggingface: 'Hugging Face',
  groq: 'Groq',
  openrouter: 'OpenRouter',
  preview: 'Preview',
  'browser-local': 'Browser AI (WebGPU/WASM)',
  ollama: 'Local Ollama',
  'legacy-unknown': 'Unknown Provider',
};

export function formatProviderLabel(provider: ConversationProvider | string | undefined): string {
  if (!provider) return 'Unknown Provider';
  if (provider in PROVIDER_SHORT_LABELS) {
    return PROVIDER_SHORT_LABELS[provider as ConversationProvider];
  }
  return provider;
}

function formatUsdValue(usd: number): string {
  if (usd === 0) return '$0';
  if (usd < 0.01) return `$${Number(usd.toFixed(4))}`;
  if (usd < 1) return `$${Number(usd.toFixed(3))}`;
  return `$${Number(usd.toFixed(2))}`;
}

export function formatModelPricing(
  model: Pick<ModelCapabilityMetadata, 'provider' | 'tier' | 'pricing'>
): string {
  if (
    model.provider === 'preview' ||
    model.tier === 'preview' ||
    model.pricing?.tier === 'preview'
  ) {
    return 'Simulated Preview';
  }
  if (
    model.pricing?.tier === 'free' ||
    model.tier === 'free' ||
    model.pricing?.rateLimitedFreeTier
  ) {
    return 'Free (Rate-limited)';
  }
  if (
    typeof model.pricing?.promptPerMillionUsd === 'number' &&
    typeof model.pricing?.completionPerMillionUsd === 'number'
  ) {
    return `${formatUsdValue(model.pricing.promptPerMillionUsd)} / ${formatUsdValue(
      model.pricing.completionPerMillionUsd
    )} per 1M`;
  }
  if (
    model.provider === 'browser-local' ||
    model.provider === 'ollama' ||
    model.pricing?.tier === 'local' ||
    model.tier === 'local'
  ) {
    return 'Free (Runs Locally)';
  }
  if (model.pricing?.tier === 'credits' || model.tier === 'credits') {
    return 'HF Credits';
  }
  return 'Pricing Unknown';
}

export function formatContextWindow(contextWindow?: number): string | null {
  if (typeof contextWindow !== 'number' || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return null;
  }
  if (contextWindow >= 1_000_000) {
    return `${Number((contextWindow / 1_000_000).toFixed(1))}M ctx`;
  }
  if (contextWindow >= 1_000) {
    return `${Math.round(contextWindow / 1_000)}K ctx`;
  }
  return `${contextWindow} ctx`;
}

export function formatModalities(
  inputModalities?: string[],
  outputModalities?: string[]
): string | null {
  const inputs = (inputModalities || []).filter(Boolean);
  const outputs = (outputModalities || []).filter(Boolean);
  if (inputs.length === 0 && outputs.length === 0) return null;
  const inStr = inputs.join(', ') || 'text';
  const outStr = outputs.join(', ') || 'text';
  return `${inStr} -> ${outStr}`;
}

export function formatCooldownRemaining(cooldownUntil?: number, nowMs = Date.now()): string | null {
  if (typeof cooldownUntil !== 'number' || cooldownUntil <= nowMs) {
    return null;
  }
  const seconds = Math.max(1, Math.ceil((cooldownUntil - nowMs) / 1000));
  if (seconds >= 60) {
    return `${Math.ceil(seconds / 60)}m`;
  }
  return `${seconds}s`;
}

export function formatNormalizedErrorMessage(
  err?: Partial<NormalizedAIError> | null,
  fallbackMessage?: string
): string {
  const rawMessage = err?.message || fallbackMessage || 'Inference request failed.';
  const providerName = err?.provider ? formatProviderLabel(err.provider) : 'Selected provider';

  switch (err?.code) {
    case 'auth_invalid':
      return `${providerName} authentication failed (401). Verify the server API key configuration.`;
    case 'credits_exhausted':
      return `${providerName} credits exhausted (402). ${rawMessage}`;
    case 'rate_limited': {
      const retryPart =
        typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
          ? ` Retry after ${err.retryAfterSeconds}s.`
          : '';
      return `${providerName} rate limit reached (429).${retryPart} ${rawMessage}`.trim();
    }
    case 'timeout':
      return `${providerName} request timed out before completing. ${rawMessage}`;
    case 'provider_unavailable':
      return `${providerName} is temporarily unavailable. ${rawMessage}`;
    case 'provider_not_configured':
      return `${providerName} is not configured on the server.`;
    case 'model_not_supported':
      return `${rawMessage}`;
    case 'context_too_long':
      return `${providerName} context limit exceeded. Shorten the conversation or select a larger context window.`;
    default:
      return rawMessage;
  }
}

export interface ResolvedModelSelection {
  provider: ConversationProvider;
  model: string;
  qualifiedId?: string;
  matchedModel?: ModelCapabilityMetadata;
}

export function resolveInitialModelSelection(
  rawId: string,
  catalog: ModelCapabilityMetadata[],
  configuredLiveProviders: ServerAIProviderId[]
): ResolvedModelSelection {
  const trimmed = rawId.trim();
  if (!trimmed) {
    return { provider: 'legacy-unknown', model: '' };
  }

  const inferred = inferProviderDeterministically(undefined, trimmed);
  if (inferred.provider !== 'legacy-unknown' && inferred.qualifiedId) {
    const matched = catalog.find((m) => m.qualifiedId === inferred.qualifiedId);
    return {
      provider: inferred.provider,
      model: inferred.model,
      qualifiedId: inferred.qualifiedId,
      matchedModel: matched,
    };
  }

  // Raw model ID (e.g. from ModelsHub "Open in AI Chat" or user account setting)
  if (configuredLiveProviders.includes('huggingface')) {
    const hfMatch = catalog.find(
      (m) => m.provider === 'huggingface' && m.id === trimmed
    );
    if (hfMatch) {
      return {
        provider: 'huggingface',
        model: hfMatch.id,
        qualifiedId: hfMatch.qualifiedId,
        matchedModel: hfMatch,
      };
    }
  }

  const exactMatches = catalog.filter(
    (m) => m.provider !== 'preview' && m.id === trimmed
  );
  if (exactMatches.length === 1) {
    const onlyMatch = exactMatches[0];
    return {
      provider: onlyMatch.provider,
      model: onlyMatch.id,
      qualifiedId: onlyMatch.qualifiedId,
      matchedModel: onlyMatch,
    };
  }

  // Deterministic policy: never guess a provider when unverified
  return {
    provider: 'legacy-unknown',
    model: trimmed,
    qualifiedId: undefined,
  };
}

export interface ProviderGroupViewModel {
  id: ServerAIProviderId;
  label: string;
  isLive: boolean;
  configured: boolean;
  available: boolean;
  coolingDown: boolean;
  cooldownUntil?: number;
  modelsCount: number;
  lastErrorCode?: string;
  models: ModelCapabilityMetadata[];
}

export function buildProviderGroups(
  snapshots: ProviderHealthSnapshot[],
  previewInfo: AIStatusResponse['preview'] | null,
  allModels: ModelCapabilityMetadata[],
  searchQuery: string
): ProviderGroupViewModel[] {
  const normalizedSearch = searchQuery.trim().toLowerCase();

  return PROVIDER_DISPLAY_ORDER.map((providerId) => {
    const providerModelsAll = allModels.filter((m) => m.provider === providerId);
    const filteredModels = normalizedSearch
      ? providerModelsAll.filter(
          (m) =>
            m.id.toLowerCase().includes(normalizedSearch) ||
            m.displayName.toLowerCase().includes(normalizedSearch) ||
            m.taskLabel.toLowerCase().includes(normalizedSearch)
        )
      : providerModelsAll;

    if (providerId === 'preview') {
      return {
        id: 'preview',
        label: previewInfo?.label || 'Preview (Simulated)',
        isLive: false,
        configured: true,
        available: previewInfo?.available ?? true,
        coolingDown: false,
        modelsCount: providerModelsAll.length,
        models: filteredModels,
      };
    }

    const snap = snapshots.find((s) => s.id === providerId);
    const configured = snap?.configured ?? false;
    return {
      id: providerId,
      label: snap?.label || PROVIDER_SHORT_LABELS[providerId],
      isLive: true,
      configured,
      available: configured ? Boolean(snap?.available) : false,
      coolingDown: Boolean(configured && snap?.coolingDown),
      cooldownUntil: snap?.cooldownUntil,
      modelsCount: configured
        ? Math.max(providerModelsAll.length, snap?.modelsCount ?? 0)
        : 0,
      lastErrorCode: configured ? snap?.lastErrorCode : undefined,
      models: configured ? filteredModels : [],
    };
  });
}

export function getCompatibleFailoverCandidates(
  activeProvider: ConversationProvider,
  allModels: ModelCapabilityMetadata[],
  snapshots: ProviderHealthSnapshot[]
): ModelCapabilityMetadata[] {
  const configuredLiveSet = new Set(
    snapshots.filter((s) => s.isLive && s.configured).map((s) => s.id)
  );

  return allModels.filter(
    (m) =>
      m.provider !== 'preview' &&
      m.provider !== 'browser-local' &&
      m.provider !== 'ollama' &&
      m.provider !== activeProvider &&
      m.isLive &&
      m.chatCapable &&
      m.streamingSupported &&
      configuredLiveSet.has(m.provider)
  );
}

export function serializeFallbackTargetKey(target: ExplicitFallbackTarget): string {
  return `${target.provider}::${target.model}`;
}
