export type AIProviderRuntime = 'server' | 'browser' | 'ollama';

export type ServerAIProviderId = 'huggingface' | 'groq' | 'openrouter' | 'preview';
export type BrowserAIProviderId = 'browser-local' | 'ollama';
export type AIProviderId = ServerAIProviderId | BrowserAIProviderId;

export type RuntimeModeId =
  | 'browser'
  | 'ollama'
  | 'huggingmind-api'
  | 'external-api';

export type PricingTier = 'free' | 'paid' | 'credits' | 'local' | 'preview' | 'unknown';

export interface ModelPricingInfo {
  tier: PricingTier;
  promptPerMillionUsd?: number;
  completionPerMillionUsd?: number;
  currency?: 'USD';
  rateLimitedFreeTier?: boolean;
  note?: string;
}

export interface ModelCapabilityMetadata {
  id: string;
  qualifiedId: string;
  provider: AIProviderId;
  source: string;
  displayName: string;
  ownedBy: string;
  chatCapable: boolean;
  streamingSupported: boolean;
  inputModalities: string[];
  outputModalities: string[];
  contextWindow?: number;
  taskLabel: string;
  tier: PricingTier;
  pricing?: ModelPricingInfo;
  isLive: boolean;
  providersCount?: number;
  tags?: string[];
}

export interface UnifiedChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ExplicitFallbackTarget {
  provider: ServerAIProviderId;
  model: string;
}

export interface UnifiedChatRequest {
  provider?: AIProviderId | 'auto';
  model?: string;
  messages: UnifiedChatMessage[];
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  maxCompletionTokens?: number;
  stop?: string | string[];
  stream?: boolean;
  forcePreview?: boolean;
  allowFailover?: boolean;
  fallbackTargets?: ExplicitFallbackTarget[];
  signal?: AbortSignal;
}

export type NormalizedAIErrorCode =
  | 'credits_exhausted'
  | 'rate_limited'
  | 'model_not_supported'
  | 'auth_invalid'
  | 'timeout'
  | 'provider_unavailable'
  | 'provider_not_configured'
  | 'context_too_long'
  | 'network_error'
  | 'aborted'
  | 'invalid_request';

export interface NormalizedAIError {
  code: NormalizedAIErrorCode;
  message: string;
  provider: AIProviderId;
  model?: string;
  upstreamStatus?: number;
  retryable: boolean;
  failoverEligible: boolean;
  retryAfterSeconds?: number;
}

export interface UnifiedTokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface FallbackNotice {
  provider: AIProviderId;
  model: string;
  reason: string;
  errorCode: NormalizedAIErrorCode;
}

export interface UnifiedChatResponse {
  mode: 'live' | 'local-preview' | 'error';
  isLive: boolean;
  simulated?: boolean;
  configured: boolean;
  provider: AIProviderId;
  model: string;
  requestedProvider?: AIProviderId | 'auto';
  requestedModel?: string;
  fallbackFrom?: FallbackNotice;
  message: {
    role: 'assistant';
    content: string;
  };
  finishReason?: 'stop' | 'length' | 'content_filter' | 'error';
  usage?: UnifiedTokenUsage;
  upstreamStatus?: number;
  errorCode?: NormalizedAIErrorCode | string;
  error?: string;
  normalizedError?: NormalizedAIError;
}

export type UnifiedStreamEvent =
  | {
      type: 'meta';
      mode: 'live' | 'local-preview';
      isLive: boolean;
      simulated?: boolean;
      configured: boolean;
      provider: AIProviderId;
      model: string;
      requestedModel?: string;
      fallbackFrom?: FallbackNotice;
    }
  | {
      type: 'delta';
      content: string;
    }
  | {
      type: 'done';
      mode: 'live' | 'local-preview';
      isLive: boolean;
      simulated?: boolean;
      configured: boolean;
      provider: AIProviderId;
      model: string;
      finishReason?: string;
      usage?: UnifiedTokenUsage;
    }
  | {
      type: 'error';
      mode: 'error';
      isLive: false;
      configured: boolean;
      provider: AIProviderId;
      model?: string;
      upstreamStatus?: number;
      errorCode?: NormalizedAIErrorCode | string;
      error: string;
      normalizedError: NormalizedAIError;
    };

export interface ProviderHealthSnapshot {
  id: AIProviderId;
  label: string;
  runtime: AIProviderRuntime;
  isLive: boolean;
  implemented: boolean;
  configured: boolean;
  available: boolean;
  coolingDown: boolean;
  cooldownUntil?: number;
  modelsCount: number;
  hasPricingMetadata: boolean;
  lastErrorCode?: NormalizedAIErrorCode;
  supportsStreaming: boolean;
}

export interface ModelCompatibilityVerification {
  status: 'compatible' | 'incompatible' | 'unknown';
  provider: AIProviderId;
  source?: string;
  task?: string;
  reason?: string;
  capability?: ModelCapabilityMetadata;
}

export interface AIServerProvider {
  readonly id: ServerAIProviderId;
  readonly label: string;
  readonly runtime: 'server';
  readonly isLive: boolean;
  readonly implemented: boolean;
  readonly priority: number;

  isConfigured(): boolean;
  supportsStreaming(): boolean;
  getCachedModelsCount?(): number;
  listChatModels(forceRefresh?: boolean): Promise<ModelCapabilityMetadata[]>;
  verifyModelCompatibility(modelId: string): Promise<ModelCompatibilityVerification>;
  complete(request: UnifiedChatRequest): Promise<UnifiedChatResponse>;
  stream(request: UnifiedChatRequest): AsyncIterable<UnifiedStreamEvent>;
}

/**
 * Contract for client-side Browser/Local AI providers (e.g., WebGPU/WebLLM).
 * Intentionally separated from ServerProviderRegistry so server code never bundles browser runtimes.
 */
export interface AIBrowserProvider {
  readonly id: BrowserAIProviderId;
  readonly label: string;
  readonly runtime: 'browser';
  readonly isLive: boolean;

  isSupportedInBrowser(): Promise<boolean>;
  listChatModels(): Promise<ModelCapabilityMetadata[]>;
  complete(request: UnifiedChatRequest): Promise<UnifiedChatResponse>;
  stream(request: UnifiedChatRequest): AsyncIterable<UnifiedStreamEvent>;
}

export interface AIStatusResponse {
  mode: 'live-ready' | 'preview-only' | 'credits-exhausted';
  liveAvailable: boolean;
  isPreview: boolean;
  configuredLiveProviders: ServerAIProviderId[];
  availableLiveProviders: ServerAIProviderId[];
  defaultProvider: ServerAIProviderId | null;
  preview: {
    id: 'preview';
    label: string;
    isLive: false;
    available: boolean;
  };
  providers: ProviderHealthSnapshot[];
}

export interface AIModelsResponse {
  available: boolean;
  liveAvailable: boolean;
  previewOnly: boolean;
  defaultProvider: ServerAIProviderId | null;
  defaultModel: string | null;
  providers: ProviderHealthSnapshot[];
  models: ModelCapabilityMetadata[];
  error?: string;
}
