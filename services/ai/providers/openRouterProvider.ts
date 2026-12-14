import type { ModelCapabilityMetadata, ModelPricingInfo, PricingTier } from '../../../types/ai.ts';
import { isValidModelIdentifier } from './hfCompatibility.ts';
import { OpenAICompatibleAdapter } from './openAICompatibleAdapter.ts';

const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

const NON_CHAT_OPENROUTER_PATTERNS: RegExp[] = [
  /whisper/i,
  /\btts\b/i,
  /embed/i,
  /rerank/i,
  /dall-e/i,
  /stable-diffusion/i,
  /\bflux\b/i,
  /midjourney/i,
  /moderation/i,
  /speech-to-text/i,
  /text-to-image/i,
  /text-to-audio/i,
];

function getOpenRouterBaseUrl(): string {
  return (process.env.OPENROUTER_API_BASE_URL || DEFAULT_OPENROUTER_BASE_URL).replace(/\/+$/, '');
}

function getOpenRouterApiKey(): string | undefined {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  return key ? key : undefined;
}

function getOpenRouterHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};

  const configuredSite = (
    process.env.OPENROUTER_SITE_URL ||
    process.env.APP_URL ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '')
  ).trim();

  if (configuredSite) {
    try {
      const parsed = new URL(configuredSite);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        headers['HTTP-Referer'] = parsed.origin;
      }
    } catch {
      // Omit invalid HTTP-Referer
    }
  }

  const title = (process.env.OPENROUTER_APP_NAME || 'HuggingMind').trim();
  if (title) {
    headers['X-Title'] = title.slice(0, 80);
  }

  return headers;
}

export function isNonChatOpenRouterModelId(modelId: string): boolean {
  return NON_CHAT_OPENROUTER_PATTERNS.some((pattern) => pattern.test(modelId));
}

function parseOpenRouterPricing(rawPricing: any): { tier: PricingTier; pricing: ModelPricingInfo } {
  if (!rawPricing || typeof rawPricing !== 'object') {
    return {
      tier: 'unknown',
      pricing: {
        tier: 'unknown',
        note: 'Pricing metadata unavailable from OpenRouter',
      },
    };
  }

  const promptPerToken = Number(rawPricing.prompt);
  const completionPerToken = Number(rawPricing.completion);

  if (!Number.isFinite(promptPerToken) || !Number.isFinite(completionPerToken)) {
    return {
      tier: 'unknown',
      pricing: {
        tier: 'unknown',
        note: 'Pricing metadata unavailable from OpenRouter',
      },
    };
  }

  if (promptPerToken < 0 || completionPerToken < 0) {
    return {
      tier: 'unknown',
      pricing: {
        tier: 'unknown',
        note: 'Dynamic or variable OpenRouter routing pricing',
      },
    };
  }

  if (promptPerToken === 0 && completionPerToken === 0) {
    return {
      tier: 'free',
      pricing: {
        tier: 'free',
        promptPerMillionUsd: 0,
        completionPerMillionUsd: 0,
        currency: 'USD',
        rateLimitedFreeTier: true,
        note: 'Zero-cost model on OpenRouter (rate-limited; availability not guaranteed)',
      },
    };
  }

  const promptPerMillionUsd = Number((promptPerToken * 1_000_000).toFixed(4));
  const completionPerMillionUsd = Number((completionPerToken * 1_000_000).toFixed(4));

  return {
    tier: 'paid',
    pricing: {
      tier: 'paid',
      promptPerMillionUsd,
      completionPerMillionUsd,
      currency: 'USD',
      note: `$${promptPerMillionUsd}/1M prompt · $${completionPerMillionUsd}/1M completion`,
    },
  };
}

function parseOpenRouterModalities(item: any): {
  inputModalities: string[];
  outputModalities: string[];
  chatCompatible: boolean;
} {
  const arch = item?.architecture && typeof item.architecture === 'object' ? item.architecture : {};

  let inputModalities: string[] = Array.isArray(arch.input_modalities)
    ? arch.input_modalities.map((m: unknown) => String(m).toLowerCase().trim()).filter(Boolean)
    : [];
  let outputModalities: string[] = Array.isArray(arch.output_modalities)
    ? arch.output_modalities.map((m: unknown) => String(m).toLowerCase().trim()).filter(Boolean)
    : [];

  if ((inputModalities.length === 0 || outputModalities.length === 0) && typeof arch.modality === 'string') {
    const [inPart, outPart] = arch.modality.toLowerCase().split('->');
    if (inPart && inputModalities.length === 0) {
      inputModalities = inPart.split('+').map((s: string) => s.trim()).filter(Boolean);
    }
    if (outPart && outputModalities.length === 0) {
      outputModalities = outPart.split('+').map((s: string) => s.trim()).filter(Boolean);
    }
  }

  if (inputModalities.length === 0) inputModalities = ['text'];
  if (outputModalities.length === 0) outputModalities = ['text'];

  const supportsTextIn = inputModalities.includes('text');
  const supportsTextOut = outputModalities.includes('text');
  const isImageGenOnly =
    outputModalities.includes('image') && !outputModalities.includes('text');
  const isAudioOnly =
    (outputModalities.includes('audio') || inputModalities.includes('audio')) &&
    (!supportsTextIn || !supportsTextOut);

  return {
    inputModalities,
    outputModalities,
    chatCompatible: supportsTextIn && supportsTextOut && !isImageGenOnly && !isAudioOnly,
  };
}

export function parseOpenRouterModelsPayload(payload: unknown): ModelCapabilityMetadata[] {
  const rawList =
    payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: unknown[] }).data as any[])
      : [];

  const models: ModelCapabilityMetadata[] = [];

  for (const item of rawList) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    if (!id || !isValidModelIdentifier(id)) continue;
    if (isNonChatOpenRouterModelId(id)) continue;

    const { inputModalities, outputModalities, chatCompatible } = parseOpenRouterModalities(item);
    if (!chatCompatible) continue;

    const { tier, pricing } = parseOpenRouterPricing(item?.pricing);
    const contextWindow =
      typeof item?.context_length === 'number' && Number.isFinite(item.context_length)
        ? item.context_length
        : typeof item?.top_provider?.context_length === 'number' &&
            Number.isFinite(item.top_provider.context_length)
          ? item.top_provider.context_length
          : undefined;

    const displayName =
      typeof item?.name === 'string' && item.name.trim() ? item.name.trim() : id;
    const ownedBy = id.includes('/') ? id.split('/')[0] : 'openrouter';
    const hasImageInput = inputModalities.includes('image');
    const isReasoning = /\br1\b|thinking|reasoning|\bo1\b|\bo3\b|\bqwq\b/i.test(id);

    models.push({
      id,
      qualifiedId: `openrouter::${id}`,
      provider: 'openrouter',
      source: 'openrouter-api',
      displayName,
      ownedBy,
      chatCapable: true,
      streamingSupported: true,
      inputModalities,
      outputModalities,
      contextWindow,
      taskLabel: hasImageInput ? 'Multimodal Chat' : isReasoning ? 'Reasoning Chat' : 'Text Chat',
      tier,
      pricing,
      isLive: true,
    });
  }

  return models;
}

export function createOpenRouterProvider(): OpenAICompatibleAdapter {
  return new OpenAICompatibleAdapter({
    id: 'openrouter',
    label: 'OpenRouter',
    priority: 20,
    envKeyName: 'OPENROUTER_API_KEY',
    getApiKey: getOpenRouterApiKey,
    getModelsUrl: () => `${getOpenRouterBaseUrl()}/models`,
    getCompletionsUrl: () => `${getOpenRouterBaseUrl()}/chat/completions`,
    getExtraHeaders: getOpenRouterHeaders,
    parseModelsPayload: parseOpenRouterModelsPayload,
    isExplicitlyNonChatModelId: isNonChatOpenRouterModelId,
    catalogSource: 'openrouter-api',
  });
}
