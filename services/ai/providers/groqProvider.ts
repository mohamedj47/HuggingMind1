import type { ModelCapabilityMetadata } from '../../../types/ai.ts';
import { isValidModelIdentifier } from './hfCompatibility.ts';
import { OpenAICompatibleAdapter } from './openAICompatibleAdapter.ts';

const DEFAULT_GROQ_BASE_URL = 'https://api.groq.com/openai/v1';

const NON_CHAT_GROQ_PATTERNS: RegExp[] = [
  /whisper/i,
  /playai-tts/i,
  /\btts\b/i,
  /orpheus/i,
  /kokoro/i,
  /llama-guard/i,
  /prompt-guard/i,
  /\bguard\b/i,
  /safeguard/i,
  /embed/i,
  /rerank/i,
  /speech/i,
  /audio/i,
  /dall-e/i,
  /stable-diffusion/i,
  /\bflux\b/i,
];

function getGroqBaseUrl(): string {
  return (process.env.GROQ_API_BASE_URL || DEFAULT_GROQ_BASE_URL).replace(/\/+$/, '');
}

function getGroqApiKey(): string | undefined {
  const key = process.env.GROQ_API_KEY?.trim();
  return key ? key : undefined;
}

export function isNonChatGroqModelId(modelId: string): boolean {
  return NON_CHAT_GROQ_PATTERNS.some((pattern) => pattern.test(modelId));
}

function isMultimodalGroqModel(modelId: string): boolean {
  return /vision|llama-4-scout|llama-4-maverick/i.test(modelId);
}

function isReasoningGroqModel(modelId: string): boolean {
  return /deepseek-r1|\bqwq\b|qwen3|gpt-oss/i.test(modelId);
}

export function parseGroqModelsPayload(payload: unknown): ModelCapabilityMetadata[] {
  const rawList =
    payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: unknown[] }).data as any[])
      : [];

  const models: ModelCapabilityMetadata[] = [];

  for (const item of rawList) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    if (!id || !isValidModelIdentifier(id)) continue;

    // Groq /models exposes `active: boolean`; skip inactive models
    if (item?.active === false) continue;

    // Exclude audio (whisper), TTS (playai-tts/orpheus), safety guards, embeddings, etc.
    if (isNonChatGroqModelId(id)) continue;

    const multimodal = isMultimodalGroqModel(id);
    const reasoning = isReasoningGroqModel(id);
    const inputModalities = multimodal ? ['text', 'image'] : ['text'];
    const contextWindow =
      typeof item?.context_window === 'number' && Number.isFinite(item.context_window)
        ? item.context_window
        : undefined;
    const ownedBy =
      typeof item?.owned_by === 'string' && item.owned_by.trim()
        ? item.owned_by.trim()
        : 'groq';

    models.push({
      id,
      qualifiedId: `groq::${id}`,
      provider: 'groq',
      source: 'groq-api',
      displayName: id,
      ownedBy,
      chatCapable: true,
      streamingSupported: true,
      inputModalities,
      outputModalities: ['text'],
      contextWindow,
      taskLabel: multimodal ? 'Multimodal Chat' : reasoning ? 'Reasoning Chat' : 'Text Chat',
      tier: 'unknown',
      pricing: {
        tier: 'unknown',
        note: 'Groq developer free & paid rate-limited tiers (per-token pricing not exposed by /models)',
      },
      isLive: true,
    });
  }

  models.sort((a, b) => (b.contextWindow || 0) - (a.contextWindow || 0));
  return models;
}

export function createGroqProvider(): OpenAICompatibleAdapter {
  return new OpenAICompatibleAdapter({
    id: 'groq',
    label: 'Groq',
    priority: 10,
    envKeyName: 'GROQ_API_KEY',
    getApiKey: getGroqApiKey,
    getModelsUrl: () => `${getGroqBaseUrl()}/models`,
    getCompletionsUrl: () => `${getGroqBaseUrl()}/chat/completions`,
    parseModelsPayload: parseGroqModelsPayload,
    isExplicitlyNonChatModelId: isNonChatGroqModelId,
    catalogSource: 'groq-api',
  });
}
