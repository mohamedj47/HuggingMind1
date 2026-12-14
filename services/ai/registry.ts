import type {
  AIModelsResponse,
  AIProviderId,
  AIServerProvider,
  AIStatusResponse,
  FallbackNotice,
  ModelCapabilityMetadata,
  ModelCompatibilityVerification,
  NormalizedAIError,
  NormalizedAIErrorCode,
  ProviderHealthSnapshot,
  ServerAIProviderId,
  UnifiedChatRequest,
  UnifiedChatResponse,
  UnifiedStreamEvent,
} from '../../types/ai.ts';
import { createGroqProvider } from './providers/groqProvider.ts';
import { isValidModelIdentifier, parseQualifiedModelId } from './providers/hfCompatibility.ts';
import { HuggingFaceProvider } from './providers/huggingFaceProvider.ts';
import { createOpenRouterProvider } from './providers/openRouterProvider.ts';
import { PREVIEW_MODEL_ID, PreviewProvider } from './providers/previewProvider.ts';

interface CooldownEntry {
  until: number;
  errorCode: NormalizedAIErrorCode;
  message: string;
}

const CREDITS_COOLDOWN_MS = 10 * 60_000;
const RATE_LIMIT_DEFAULT_COOLDOWN_MS = 60_000;

export class ServerProviderRegistry {
  private readonly providers = new Map<ServerAIProviderId, AIServerProvider>();
  private readonly cooldowns = new Map<ServerAIProviderId, CooldownEntry>();
  private readonly lastErrorCodes = new Map<ServerAIProviderId, NormalizedAIErrorCode>();

  public register(provider: AIServerProvider): void {
    if (provider.runtime !== 'server') {
      throw new Error(
        `Refusing to register non-server provider "${provider.id}" in ServerProviderRegistry.`
      );
    }
    this.providers.set(provider.id, provider);
  }

  public getProvider(id: ServerAIProviderId): AIServerProvider | undefined {
    return this.providers.get(id);
  }

  private getActiveCooldown(id: ServerAIProviderId): CooldownEntry | null {
    const entry = this.cooldowns.get(id);
    if (!entry) return null;
    if (entry.until <= Date.now()) {
      this.cooldowns.delete(id);
      return null;
    }
    return entry;
  }

  public recordProviderError(id: ServerAIProviderId, error: NormalizedAIError): void {
    if (id === 'preview') return;
    this.lastErrorCodes.set(id, error.code);
    this.markCooldown(id, error);
  }

  public markCooldown(id: ServerAIProviderId, error: NormalizedAIError): void {
    if (id === 'preview') return;
    this.lastErrorCodes.set(id, error.code);

    if (error.code === 'credits_exhausted') {
      this.cooldowns.set(id, {
        until: Date.now() + CREDITS_COOLDOWN_MS,
        errorCode: error.code,
        message: error.message,
      });
    } else if (error.code === 'rate_limited') {
      const waitMs = error.retryAfterSeconds
        ? Math.min(Math.max(error.retryAfterSeconds * 1000, 5_000), 5 * 60_000)
        : RATE_LIMIT_DEFAULT_COOLDOWN_MS;
      this.cooldowns.set(id, {
        until: Date.now() + waitMs,
        errorCode: error.code,
        message: error.message,
      });
    }
  }

  public clearCooldown(id: ServerAIProviderId): void {
    this.cooldowns.delete(id);
    this.lastErrorCodes.delete(id);
  }

  private getSortedProviders(): AIServerProvider[] {
    return [...this.providers.values()].sort((a, b) => a.priority - b.priority);
  }

  public getProviderSnapshots(): ProviderHealthSnapshot[] {
    return this.getSortedProviders()
      .filter((p) => p.id !== 'preview')
      .map((p) => {
        const configured = p.isConfigured();
        const cooldown = this.getActiveCooldown(p.id);
        const coolingDown = Boolean(configured && cooldown);
        const modelsCount = configured ? (p.getCachedModelsCount?.() ?? 0) : 0;
        const catalogErr = (
          p as { getLastCatalogError?: () => NormalizedAIError | null }
        ).getLastCatalogError?.();
        const lastErrorCode = configured
          ? cooldown?.errorCode || this.lastErrorCodes.get(p.id) || catalogErr?.code
          : undefined;
        return {
          id: p.id,
          label: p.label,
          runtime: p.runtime,
          isLive: p.isLive,
          implemented: p.implemented,
          configured,
          available: configured && !coolingDown,
          coolingDown,
          cooldownUntil: coolingDown ? cooldown?.until : undefined,
          modelsCount,
          hasPricingMetadata: p.id === 'openrouter' || p.id === 'huggingface',
          lastErrorCode,
          supportsStreaming: p.supportsStreaming(),
        };
      });
  }

  public getStatus(): AIStatusResponse {
    const snapshots = this.getProviderSnapshots();
    const configuredLiveProviders = snapshots
      .filter((p) => p.configured && p.isLive)
      .map((p) => p.id as ServerAIProviderId);
    const availableLiveProviders = snapshots
      .filter((p) => p.available && p.isLive)
      .map((p) => p.id as ServerAIProviderId);

    const preview = this.providers.get('preview');
    const defaultProvider = availableLiveProviders[0] ?? null;
    const liveAvailable = availableLiveProviders.length > 0;
    const allConfiguredCreditsExhausted =
      configuredLiveProviders.length > 0 &&
      !liveAvailable &&
      snapshots
        .filter((p) => p.configured)
        .some((p) => p.lastErrorCode === 'credits_exhausted');

    return {
      mode: liveAvailable
        ? 'live-ready'
        : allConfiguredCreditsExhausted
          ? 'credits-exhausted'
          : 'preview-only',
      liveAvailable,
      isPreview: !liveAvailable,
      configuredLiveProviders,
      availableLiveProviders,
      defaultProvider,
      preview: {
        id: 'preview',
        label: preview?.label || 'Local Preview Mode (Simulated)',
        isLive: false,
        available: Boolean(preview?.isConfigured()),
      },
      providers: snapshots,
    };
  }

  public async listModels(options?: {
    provider?: AIProviderId;
    forceRefresh?: boolean;
  }): Promise<AIModelsResponse> {
    const forceRefresh = Boolean(options?.forceRefresh);
    const providers = this.getProviderSnapshots();

    if (options?.provider === 'browser-local' || options?.provider === 'ollama') {
      return {
        available: false,
        liveAvailable: false,
        previewOnly: false,
        defaultProvider: null,
        defaultModel: null,
        providers,
        models: [],
        error: 'Browser/Local AI and Ollama models run client-side and are not served by the server registry.',
      };
    }

    if (options?.provider === 'preview') {
      const previewProvider = this.providers.get('preview');
      const models = previewProvider ? await previewProvider.listChatModels(forceRefresh) : [];
      return {
        available: models.length > 0,
        liveAvailable: false,
        previewOnly: true,
        defaultProvider: models.length > 0 ? 'preview' : null,
        defaultModel: models[0]?.id ?? null,
        providers,
        models,
      };
    }

    if (options?.provider) {
      const target = this.providers.get(options.provider);
      if (!target) {
        return {
          available: false,
          liveAvailable: false,
          previewOnly: false,
          defaultProvider: null,
          defaultModel: null,
          providers,
          models: [],
          error: `Unknown AI provider "${options.provider}".`,
        };
      }
      if (!target.isConfigured()) {
        return {
          available: false,
          liveAvailable: false,
          previewOnly: false,
          defaultProvider: null,
          defaultModel: null,
          providers,
          models: [],
          error: `Provider "${options.provider}" is not configured on the server.`,
        };
      }

      const models = await target.listChatModels(forceRefresh);
      const updatedSnapshots = this.getProviderSnapshots();
      return {
        available: models.length > 0,
        liveAvailable: models.length > 0,
        previewOnly: false,
        defaultProvider: models.length > 0 ? target.id : null,
        defaultModel: models[0]?.id ?? null,
        providers: updatedSnapshots,
        models,
        error:
          models.length === 0
            ? `No compatible chat models are currently available from "${target.id}".`
            : undefined,
      };
    }

    // Dynamic discovery across actually configured live providers (no hardcoded default)
    const configuredLive = this.getSortedProviders().filter(
      (p) => p.isLive && p.isConfigured()
    );

    if (configuredLive.length === 0) {
      const previewProvider = this.providers.get('preview');
      const previewModels = previewProvider ? await previewProvider.listChatModels(forceRefresh) : [];
      return {
        available: previewModels.length > 0,
        liveAvailable: false,
        previewOnly: true,
        defaultProvider: previewModels.length > 0 ? 'preview' : null,
        defaultModel: previewModels[0]?.id ?? null,
        providers,
        models: previewModels,
      };
    }

    const catalogEntries = await Promise.all(
      configuredLive.map(async (provider) => ({
        provider,
        models: await provider.listChatModels(forceRefresh).catch(() => [] as ModelCapabilityMetadata[]),
      }))
    );

    const allModels = catalogEntries.flatMap((entry) => entry.models);
    const firstWithModels = catalogEntries.find((entry) => entry.models.length > 0);
    const updatedSnapshots = this.getProviderSnapshots();

    return {
      available: allModels.length > 0,
      liveAvailable: allModels.length > 0,
      previewOnly: false,
      defaultProvider: firstWithModels ? firstWithModels.provider.id : null,
      defaultModel: firstWithModels?.models[0]?.id ?? null,
      providers: updatedSnapshots,
      models: allModels,
      error:
        allModels.length === 0
          ? 'Configured inference providers did not return any compatible chat models.'
          : undefined,
    };
  }

  /**
   * Lists ONLY live, actually executable chat-capable models from configured live providers.
   * Explicitly excludes Preview Simulator and unconfigured providers.
   */
  public async listLiveGatewayModels(options?: {
    forceRefresh?: boolean;
  }): Promise<{
    models: ModelCapabilityMetadata[];
    providers: ProviderHealthSnapshot[];
    configuredLiveCount: number;
  }> {
    const forceRefresh = Boolean(options?.forceRefresh);
    const configuredLive = this.getSortedProviders().filter(
      (p) => p.isLive && p.isConfigured()
    );

    if (configuredLive.length === 0) {
      return {
        models: [],
        providers: this.getProviderSnapshots(),
        configuredLiveCount: 0,
      };
    }

    const catalogEntries = await Promise.all(
      configuredLive.map(async (provider) => {
        const models = await provider
          .listChatModels(forceRefresh)
          .catch(() => [] as ModelCapabilityMetadata[]);
        return models.filter((m) => m.isLive && m.chatCapable);
      })
    );

    return {
      models: catalogEntries.flat(),
      providers: this.getProviderSnapshots(),
      configuredLiveCount: configuredLive.length,
    };
  }

  /**
   * Resolves a target live provider & model strictly for the Universal Inference Gateway (/api/v1/*).
   * - Never routes to Preview mode.
   * - Never silently fails over across providers.
   * - Verifies that the model is chat-capable and available on the resolved configured provider.
   */
  public async resolveGatewayTarget(
    rawModel: string,
    options?: { stream?: boolean }
  ): Promise<
    | {
        ok: true;
        provider: AIServerProvider;
        model: string;
        gatewayModelId: string;
        capability?: ModelCapabilityMetadata;
      }
    | {
        ok: false;
        statusCode: number;
        error: NormalizedAIError;
      }
  > {
    const trimmed = rawModel.trim();
    if (!trimmed) {
      return {
        ok: false,
        statusCode: 400,
        error: {
          code: 'invalid_request',
          provider: 'huggingface',
          retryable: false,
          failoverEligible: false,
          message: 'The "model" field is required and must be a non-empty string.',
        },
      };
    }

    const parsed = parseQualifiedModelId(trimmed);
    if (!parsed.model || !isValidModelIdentifier(parsed.model)) {
      return {
        ok: false,
        statusCode: 400,
        error: {
          code: 'invalid_request',
          provider: parsed.provider || 'huggingface',
          model: trimmed,
          retryable: false,
          failoverEligible: false,
          message: `Invalid model identifier format "${trimmed}".`,
        },
      };
    }

    if (parsed.provider === 'preview') {
      return {
        ok: false,
        statusCode: 400,
        error: {
          code: 'model_not_supported',
          provider: 'preview',
          model: trimmed,
          retryable: false,
          failoverEligible: false,
          message:
            'Local Preview simulator models cannot be invoked through the live Inference Gateway (/api/v1/chat/completions). Select a live model from GET /api/v1/models.',
        },
      };
    }

    const configuredLive = this.getSortedProviders().filter(
      (p) => p.isLive && p.isConfigured()
    );

    if (configuredLive.length === 0) {
      return {
        ok: false,
        statusCode: 503,
        error: {
          code: 'provider_not_configured',
          provider: parsed.provider || 'groq',
          model: trimmed,
          retryable: false,
          failoverEligible: false,
          message:
            'No live inference providers are currently configured on the server. Configure GROQ_API_KEY, OPENROUTER_API_KEY, or HF_API_TOKEN.',
        },
      };
    }

    const cooldownErrorFor = (
      provider: AIServerProvider,
      cooldown: CooldownEntry,
      model: string
    ) => ({
      ok: false as const,
      statusCode:
        cooldown.errorCode === 'credits_exhausted'
          ? 402
          : cooldown.errorCode === 'rate_limited'
            ? 429
            : 503,
      error: {
        code: cooldown.errorCode,
        provider: provider.id,
        model,
        retryable: cooldown.errorCode === 'rate_limited',
        failoverEligible: false,
        retryAfterSeconds: Math.max(1, Math.ceil((cooldown.until - Date.now()) / 1000)),
        message: cooldown.message,
      },
    });

    if (parsed.provider) {
      const targetProvider = this.providers.get(parsed.provider);
      if (!targetProvider || !targetProvider.isLive || !targetProvider.isConfigured()) {
        return {
          ok: false,
          statusCode: 503,
          error: {
            code: 'provider_not_configured',
            provider: parsed.provider,
            model: parsed.model,
            retryable: false,
            failoverEligible: false,
            message: `Provider "${parsed.provider}" is not configured on the server.`,
          },
        };
      }

      const cooldown = this.getActiveCooldown(targetProvider.id);
      if (cooldown) {
        return cooldownErrorFor(targetProvider, cooldown, parsed.model);
      }

      const compat = await targetProvider.verifyModelCompatibility(parsed.model);
      if (compat.status === 'incompatible') {
        return {
          ok: false,
          statusCode: 400,
          error: {
            code: 'model_not_supported',
            provider: targetProvider.id,
            model: parsed.model,
            retryable: false,
            failoverEligible: false,
            message:
              compat.reason ||
              `Model "${parsed.model}" is not supported for chat completions on provider "${targetProvider.id}".`,
          },
        };
      }

      if (compat.capability && !compat.capability.chatCapable) {
        return {
          ok: false,
          statusCode: 400,
          error: {
            code: 'model_not_supported',
            provider: targetProvider.id,
            model: parsed.model,
            retryable: false,
            failoverEligible: false,
            message: `Model "${parsed.model}" does not support chat completions.`,
          },
        };
      }

      if (
        options?.stream &&
        (compat.capability ? !compat.capability.streamingSupported : !targetProvider.supportsStreaming())
      ) {
        return {
          ok: false,
          statusCode: 400,
          error: {
            code: 'model_not_supported',
            provider: targetProvider.id,
            model: parsed.model,
            retryable: false,
            failoverEligible: false,
            message: `Model "${parsed.model}" on provider "${targetProvider.id}" does not support SSE streaming.`,
          },
        };
      }

      return {
        ok: true,
        provider: targetProvider,
        model: parsed.model,
        gatewayModelId: `${targetProvider.id}/${parsed.model}`,
        capability: compat.capability,
      };
    }

    // Unqualified model ID: match authoritatively across configured live providers
    const catalogs = await Promise.all(
      configuredLive.map(async (provider) => {
        const models = await provider
          .listChatModels()
          .catch(() => [] as ModelCapabilityMetadata[]);
        return { provider, models };
      })
    );

    const exactMatches: Array<{ provider: AIServerProvider; capability: ModelCapabilityMetadata }> = [];
    for (const entry of catalogs) {
      const match = entry.models.find((m) => m.id === parsed.model);
      if (match) {
        exactMatches.push({ provider: entry.provider, capability: match });
      }
    }

    if (exactMatches.length > 0) {
      for (const candidate of exactMatches) {
        const cooldown = this.getActiveCooldown(candidate.provider.id);
        if (cooldown) continue;
        if (!candidate.capability.chatCapable) {
          return {
            ok: false,
            statusCode: 400,
            error: {
              code: 'model_not_supported',
              provider: candidate.provider.id,
              model: parsed.model,
              retryable: false,
              failoverEligible: false,
              message: `Model "${parsed.model}" does not support chat completions.`,
            },
          };
        }
        if (options?.stream && !candidate.capability.streamingSupported) {
          return {
            ok: false,
            statusCode: 400,
            error: {
              code: 'model_not_supported',
              provider: candidate.provider.id,
              model: parsed.model,
              retryable: false,
              failoverEligible: false,
              message: `Model "${parsed.model}" does not support SSE streaming.`,
            },
          };
        }
        return {
          ok: true,
          provider: candidate.provider,
          model: parsed.model,
          gatewayModelId: `${candidate.provider.id}/${parsed.model}`,
          capability: candidate.capability,
        };
      }

      // All matching providers are currently cooling down
      const firstMatch = exactMatches[0].provider;
      const firstCooldown = this.getActiveCooldown(firstMatch.id)!;
      return cooldownErrorFor(firstMatch, firstCooldown, parsed.model);
    }

    // Fallback check: ask configured live providers individually (handles HF Hub models not in trending cache)
    const verifications = await Promise.all(
      configuredLive.map(async (provider) => ({
        provider,
        compat: await provider.verifyModelCompatibility(parsed.model).catch(
          (): ModelCompatibilityVerification => ({
            status: 'unknown',
            provider: provider.id,
          })
        ),
      }))
    );

    const compatibleEntry = verifications.find((v) => v.compat.status === 'compatible');
    if (compatibleEntry) {
      const cooldown = this.getActiveCooldown(compatibleEntry.provider.id);
      if (cooldown) {
        return cooldownErrorFor(compatibleEntry.provider, cooldown, parsed.model);
      }
      if (
        options?.stream &&
        (compatibleEntry.compat.capability
          ? !compatibleEntry.compat.capability.streamingSupported
          : !compatibleEntry.provider.supportsStreaming())
      ) {
        return {
          ok: false,
          statusCode: 400,
          error: {
            code: 'model_not_supported',
            provider: compatibleEntry.provider.id,
            model: parsed.model,
            retryable: false,
            failoverEligible: false,
            message: `Model "${parsed.model}" does not support SSE streaming.`,
          },
        };
      }
      return {
        ok: true,
        provider: compatibleEntry.provider,
        model: parsed.model,
        gatewayModelId: `${compatibleEntry.provider.id}/${parsed.model}`,
        capability: compatibleEntry.compat.capability,
      };
    }

    const incompatibilityReasons = verifications
      .filter((v) => v.compat.status === 'incompatible' && v.compat.reason)
      .map((v) => v.compat.reason as string);

    const anyCatalogLoaded = catalogs.some((c) => c.models.length > 0);
    if (incompatibilityReasons.length > 0 || anyCatalogLoaded) {
      return {
        ok: false,
        statusCode: 400,
        error: {
          code: 'model_not_supported',
          provider: configuredLive[0].id,
          model: parsed.model,
          retryable: false,
          failoverEligible: false,
          message:
            incompatibilityReasons[0] ||
            `Model "${parsed.model}" is not available or does not support chat completions on configured live providers. Call GET /api/v1/models to list runnable models.`,
        },
      };
    }

    return {
      ok: false,
      statusCode: 503,
      error: {
        code: 'provider_unavailable',
        provider: configuredLive[0].id,
        model: parsed.model,
        retryable: true,
        failoverEligible: false,
        message: `Unable to verify availability of "${parsed.model}" because live provider catalogs are temporarily unavailable.`,
      },
    };
  }

  public async verifyCompatibility(
    modelId: string,
    providerId?: AIProviderId | 'auto'
  ): Promise<ModelCompatibilityVerification> {
    if (providerId === 'browser-local' || providerId === 'ollama') {
      return {
        status: 'incompatible',
        provider: providerId,
        reason: 'Browser/Local AI and Ollama models run client-side and cannot be executed by the server.',
      };
    }

    if (providerId === 'preview') {
      const preview = this.providers.get('preview');
      return preview
        ? preview.verifyModelCompatibility(modelId)
        : { status: 'incompatible', provider: 'preview', reason: 'Preview provider unavailable.' };
    }

    if (providerId && providerId !== 'auto') {
      const provider = this.providers.get(providerId);
      if (!provider) {
        return {
          status: 'incompatible',
          provider: providerId,
          reason: `Unknown AI provider "${providerId}".`,
        };
      }
      return provider.verifyModelCompatibility(modelId);
    }

    const status = this.getStatus();
    const targetId =
      status.availableLiveProviders[0] || status.configuredLiveProviders[0] || 'preview';
    const provider = this.providers.get(targetId);
    if (!provider) {
      return {
        status: 'unknown',
        provider: 'huggingface',
      };
    }
    return provider.verifyModelCompatibility(modelId);
  }

  private async resolvePrimaryTarget(request: UnifiedChatRequest): Promise<
    | {
        ok: true;
        provider: AIServerProvider;
        model: string;
      }
    | {
        ok: false;
        statusCode: number;
        error: NormalizedAIError;
      }
  > {
    if (request.provider === 'browser-local' || request.provider === 'ollama') {
      return {
        ok: false,
        statusCode: 400,
        error: {
          code: 'invalid_request',
          provider: request.provider,
          model: request.model,
          retryable: false,
          failoverEligible: false,
          message: `Provider "${request.provider}" is a client-side local runtime and cannot run on the server API.`,
        },
      };
    }

    if (request.forcePreview || request.provider === 'preview') {
      const preview = this.providers.get('preview');
      if (!preview) {
        return {
          ok: false,
          statusCode: 503,
          error: {
            code: 'provider_unavailable',
            provider: 'preview',
            retryable: false,
            failoverEligible: false,
            message: 'Preview provider is unavailable.',
          },
        };
      }
      return {
        ok: true,
        provider: preview,
        model: request.model?.trim() || PREVIEW_MODEL_ID,
      };
    }

    const explicitProviderId =
      request.provider && request.provider !== 'auto' ? request.provider : undefined;

    if (explicitProviderId) {
      const targetProvider = this.providers.get(explicitProviderId);
      if (!targetProvider) {
        return {
          ok: false,
          statusCode: 400,
          error: {
            code: 'invalid_request',
            provider: explicitProviderId,
            model: request.model,
            retryable: false,
            failoverEligible: false,
            message: `Unknown AI provider "${explicitProviderId}".`,
          },
        };
      }
      if (!targetProvider.isConfigured()) {
        return {
          ok: false,
          statusCode: 503,
          error: {
            code: 'provider_not_configured',
            provider: explicitProviderId,
            model: request.model,
            retryable: false,
            failoverEligible: true,
            message: `Provider "${explicitProviderId}" is not configured on the server.`,
          },
        };
      }

      const resolvedModel =
        request.model?.trim() || (await targetProvider.listChatModels())[0]?.id || '';
      if (!resolvedModel) {
        return {
          ok: false,
          statusCode: 503,
          error: {
            code: 'provider_unavailable',
            provider: explicitProviderId,
            retryable: true,
            failoverEligible: true,
            message: `No compatible chat models are currently available from "${explicitProviderId}".`,
          },
        };
      }

      const compatibility = await targetProvider.verifyModelCompatibility(resolvedModel);
      if (compatibility.status === 'incompatible') {
        return {
          ok: false,
          statusCode: 400,
          error: {
            code: 'model_not_supported',
            provider: explicitProviderId,
            model: resolvedModel,
            retryable: false,
            failoverEligible: false,
            message:
              compatibility.reason ||
              `Model "${resolvedModel}" is not compatible with AI Chat on "${explicitProviderId}".`,
          },
        };
      }

      return {
        ok: true,
        provider: targetProvider,
        model: resolvedModel,
      };
    }

    // Auto selection from actually configured providers (no fixed default provider)
    const status = this.getStatus();
    if (status.configuredLiveProviders.length === 0) {
      const preview = this.providers.get('preview')!;
      return {
        ok: true,
        provider: preview,
        model: request.model?.trim() || PREVIEW_MODEL_ID,
      };
    }

    const candidateProviderId =
      status.availableLiveProviders[0] || status.configuredLiveProviders[0];
    const provider = this.providers.get(candidateProviderId)!;
    const resolvedModel =
      request.model?.trim() || (await provider.listChatModels())[0]?.id || '';

    if (!resolvedModel) {
      return {
        ok: false,
        statusCode: 503,
        error: {
          code: 'provider_unavailable',
          provider: candidateProviderId,
          retryable: true,
          failoverEligible: true,
          message: `No compatible chat models are currently available from "${candidateProviderId}".`,
        },
      };
    }

    const compatibility = await provider.verifyModelCompatibility(resolvedModel);
    if (compatibility.status === 'incompatible') {
      return {
        ok: false,
        statusCode: 400,
        error: {
          code: 'model_not_supported',
          provider: candidateProviderId,
          model: resolvedModel,
          retryable: false,
          failoverEligible: false,
          message:
            compatibility.reason || `Model "${resolvedModel}" is not compatible with AI Chat.`,
        },
      };
    }

    return {
      ok: true,
      provider,
      model: resolvedModel,
    };
  }

  private async resolveExplicitFailoverCandidates(
    failedProviderId: ServerAIProviderId,
    request: UnifiedChatRequest
  ): Promise<Array<{ provider: AIServerProvider; model: string }>> {
    const fallbackTargets = request.fallbackTargets;
    if (!Array.isArray(fallbackTargets) || fallbackTargets.length === 0) {
      return [];
    }

    const resolved: Array<{ provider: AIServerProvider; model: string }> = [];
    for (const candidate of fallbackTargets) {
      if (candidate.provider === failedProviderId || candidate.provider === 'preview') {
        continue;
      }
      const provider = this.providers.get(candidate.provider);
      if (!provider || !provider.isConfigured()) continue;
      if (this.getActiveCooldown(candidate.provider)) continue;

      const model = candidate.model.trim();
      if (!model) continue;

      const compat = await provider.verifyModelCompatibility(model);
      if (compat.status !== 'compatible') continue;
      if (compat.capability && !compat.capability.chatCapable) continue;
      if (request.stream && compat.capability && !compat.capability.streamingSupported) continue;

      resolved.push({ provider, model });
    }
    return resolved;
  }

  public async executeCompletion(request: UnifiedChatRequest): Promise<{
    httpStatus: number;
    body: UnifiedChatResponse;
  }> {
    const primary = await this.resolvePrimaryTarget(request);
    if ('error' in primary) {
      return {
        httpStatus: primary.statusCode,
        body: {
          mode: 'error',
          isLive: false,
          configured: primary.error.code !== 'provider_not_configured',
          provider: primary.error.provider,
          model: primary.error.model || '',
          upstreamStatus: primary.error.upstreamStatus,
          errorCode: primary.error.code,
          error: primary.error.message,
          normalizedError: primary.error,
          message: { role: 'assistant', content: primary.error.message },
        },
      };
    }

    const primaryRes = await primary.provider.complete({
      ...request,
      provider: primary.provider.id,
      model: primary.model,
    });

    if (primaryRes.mode !== 'error') {
      if (primary.provider.isLive) {
        this.clearCooldown(primary.provider.id);
      }
      return { httpStatus: 200, body: primaryRes };
    }

    const primaryError = primaryRes.normalizedError;
    if (primaryError) {
      this.markCooldown(primary.provider.id, primaryError);
    }

    if (
      request.allowFailover &&
      primaryError?.failoverEligible &&
      !request.signal?.aborted
    ) {
      const candidates = await this.resolveExplicitFailoverCandidates(
        primary.provider.id,
        request
      );
      for (const candidate of candidates) {
        if (request.signal?.aborted) break;
        const fallbackFrom: FallbackNotice = {
          provider: primary.provider.id,
          model: primary.model,
          reason: primaryError.message,
          errorCode: primaryError.code,
        };
        console.warn(
          `[AI Failover] ${primary.provider.id}/${primary.model} -> ${candidate.provider.id}/${candidate.model} (${primaryError.code})`
        );

        const nextRes = await candidate.provider.complete({
          ...request,
          provider: candidate.provider.id,
          model: candidate.model,
        });

        if (nextRes.mode !== 'error') {
          this.clearCooldown(candidate.provider.id);
          return {
            httpStatus: 200,
            body: {
              ...nextRes,
              fallbackFrom,
            },
          };
        }

        if (nextRes.normalizedError) {
          this.markCooldown(candidate.provider.id, nextRes.normalizedError);
        }
      }
    }

    return {
      httpStatus: 200,
      body: primaryRes,
    };
  }

  public async *executeStream(request: UnifiedChatRequest): AsyncIterable<UnifiedStreamEvent> {
    const primary = await this.resolvePrimaryTarget(request);
    if ('error' in primary) {
      yield {
        type: 'error',
        mode: 'error',
        isLive: false,
        configured: primary.error.code !== 'provider_not_configured',
        provider: primary.error.provider,
        model: primary.error.model,
        upstreamStatus: primary.error.upstreamStatus ?? primary.statusCode,
        errorCode: primary.error.code,
        error: primary.error.message,
        normalizedError: primary.error,
      };
      return;
    }

    let emittedContent = false;
    let firstError: NormalizedAIError | null = null;

    for await (const evt of primary.provider.stream({
      ...request,
      provider: primary.provider.id,
      model: primary.model,
    })) {
      if (request.signal?.aborted) return;

      if (evt.type === 'delta') {
        emittedContent = true;
        yield evt;
      } else if (evt.type === 'meta') {
        if (primary.provider.isLive) {
          this.clearCooldown(primary.provider.id);
        }
        yield evt;
      } else if (evt.type === 'done') {
        yield evt;
        return;
      } else if (evt.type === 'error') {
        this.markCooldown(primary.provider.id, evt.normalizedError);
        firstError = evt.normalizedError;
        break;
      }
    }

    if (request.signal?.aborted) return;

    if (
      !emittedContent &&
      request.allowFailover &&
      firstError?.failoverEligible
    ) {
      const candidates = await this.resolveExplicitFailoverCandidates(
        primary.provider.id,
        request
      );

      for (const candidate of candidates) {
        if (request.signal?.aborted) return;
        const fallbackFrom: FallbackNotice = {
          provider: primary.provider.id,
          model: primary.model,
          reason: firstError.message,
          errorCode: firstError.code,
        };
        console.warn(
          `[AI Failover Stream] ${primary.provider.id}/${primary.model} -> ${candidate.provider.id}/${candidate.model} (${firstError.code})`
        );

        let candidateEmittedDelta = false;
        let candidateFailed = false;

        for await (const evt of candidate.provider.stream({
          ...request,
          provider: candidate.provider.id,
          model: candidate.model,
        })) {
          if (request.signal?.aborted) return;

          if (evt.type === 'meta') {
            this.clearCooldown(candidate.provider.id);
            yield { ...evt, fallbackFrom };
          } else if (evt.type === 'delta') {
            candidateEmittedDelta = true;
            yield evt;
          } else if (evt.type === 'done') {
            yield evt;
            return;
          } else if (evt.type === 'error') {
            this.markCooldown(candidate.provider.id, evt.normalizedError);
            candidateFailed = true;
            firstError = evt.normalizedError;
            break;
          }
        }

        if (candidateEmittedDelta || !candidateFailed) {
          return;
        }
      }
    }

    if (firstError) {
      yield {
        type: 'error',
        mode: 'error',
        isLive: false,
        configured: firstError.code !== 'provider_not_configured',
        provider: firstError.provider,
        model: firstError.model,
        upstreamStatus: firstError.upstreamStatus,
        errorCode: firstError.code,
        error: firstError.message,
        normalizedError: firstError,
      };
    }
  }
}

export function createDefaultServerProviderRegistry(): ServerProviderRegistry {
  const registry = new ServerProviderRegistry();
  registry.register(createGroqProvider());
  registry.register(createOpenRouterProvider());
  registry.register(new HuggingFaceProvider());
  registry.register(new PreviewProvider());
  return registry;
}

export const serverProviderRegistry = createDefaultServerProviderRegistry();
