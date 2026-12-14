import type {
  ExplicitFallbackTarget,
  ServerAIProviderId,
  UnifiedChatMessage,
} from '../../types/ai.ts';
import { isValidModelIdentifier, parseQualifiedModelId } from './providers/hfCompatibility.ts';

const ALLOWED_PROVIDER_INPUTS = new Set<string>([
  'auto',
  'huggingface',
  'groq',
  'openrouter',
  'preview',
  'browser-local',
]);

const ALLOWED_FALLBACK_PROVIDERS = new Set<ServerAIProviderId>([
  'huggingface',
  'groq',
  'openrouter',
]);

export interface ValidatedChatPayload {
  valid: boolean;
  error?: string;
  errorCode?: string;
  provider?: ServerAIProviderId | 'auto';
  model?: string;
  messages: UnifiedChatMessage[];
  allowFailover?: boolean;
  fallbackTargets?: ExplicitFallbackTarget[];
}

export function validateChatPayload(body: unknown): ValidatedChatPayload {
  if (!body || typeof body !== 'object') {
    return { valid: false, error: 'Request body must be a JSON object.', messages: [] };
  }

  const record = body as Record<string, unknown>;

  let provider: ServerAIProviderId | 'auto' | undefined;
  if (record.provider !== undefined && record.provider !== null && record.provider !== '') {
    if (typeof record.provider !== 'string') {
      return { valid: false, error: 'Provider field must be a string.', messages: [] };
    }
    const normalizedProvider = record.provider.trim().toLowerCase();
    if (!ALLOWED_PROVIDER_INPUTS.has(normalizedProvider)) {
      return {
        valid: false,
        error: `Unsupported provider "${record.provider.trim()}".`,
        errorCode: 'invalid_provider',
        messages: [],
      };
    }
    if (normalizedProvider === 'browser-local') {
      return {
        valid: false,
        error:
          'Provider "browser-local" is a client-side Browser AI runtime and is separated from the server API.',
        errorCode: 'browser_provider_rejected',
        messages: [],
      };
    }
    provider = normalizedProvider as ServerAIProviderId | 'auto';
  }

  const rawModelInput = typeof record.model === 'string' ? record.model.trim() : '';
  let resolvedModel = rawModelInput;
  if (rawModelInput) {
    const parsedQualified = parseQualifiedModelId(rawModelInput);
    if (parsedQualified.provider) {
      if (provider && provider !== 'auto' && provider !== parsedQualified.provider) {
        return {
          valid: false,
          error: `Model "${rawModelInput}" belongs to provider "${parsedQualified.provider}", not "${provider}".`,
          errorCode: 'invalid_request',
          messages: [],
        };
      }
      provider = parsedQualified.provider;
      resolvedModel = parsedQualified.model;
    }
    if (!isValidModelIdentifier(resolvedModel)) {
      return { valid: false, error: 'Invalid model identifier format.', messages: [] };
    }
  }

  let allowFailover = false;
  if (record.allowFailover !== undefined) {
    if (typeof record.allowFailover !== 'boolean') {
      return { valid: false, error: 'allowFailover must be a boolean.', messages: [] };
    }
    allowFailover = record.allowFailover;
  }

  let fallbackTargets: ExplicitFallbackTarget[] | undefined;
  if (record.fallbackTargets !== undefined) {
    if (!Array.isArray(record.fallbackTargets) || record.fallbackTargets.length > 4) {
      return {
        valid: false,
        error: 'fallbackTargets must be an array of at most 4 { provider, model } entries.',
        messages: [],
      };
    }
    fallbackTargets = [];
    for (const item of record.fallbackTargets) {
      if (!item || typeof item !== 'object') {
        return { valid: false, error: 'Each fallbackTarget must be an object.', messages: [] };
      }
      const targetObj = item as Record<string, unknown>;
      const targetProvider =
        typeof targetObj.provider === 'string' ? targetObj.provider.trim().toLowerCase() : '';
      const rawTargetModel = typeof targetObj.model === 'string' ? targetObj.model.trim() : '';
      const parsedTarget = parseQualifiedModelId(rawTargetModel);
      if (parsedTarget.provider && parsedTarget.provider !== targetProvider) {
        return {
          valid: false,
          error: `fallbackTarget model "${rawTargetModel}" does not match provider "${targetProvider}".`,
          messages: [],
        };
      }
      const targetModel = parsedTarget.model;
      if (
        !ALLOWED_FALLBACK_PROVIDERS.has(targetProvider as ServerAIProviderId) ||
        !isValidModelIdentifier(targetModel)
      ) {
        return {
          valid: false,
          error: 'Each fallbackTarget requires a valid live server provider and model ID.',
          messages: [],
        };
      }
      fallbackTargets.push({
        provider: targetProvider as ServerAIProviderId,
        model: targetModel,
      });
    }
  }

  if (!Array.isArray(record.messages) || record.messages.length === 0) {
    return {
      valid: false,
      error: 'Request body must include a non-empty messages array.',
      messages: [],
    };
  }
  if (record.messages.length > 50) {
    return {
      valid: false,
      error: 'Conversation history exceeds maximum of 50 messages.',
      messages: [],
    };
  }

  const validated: UnifiedChatMessage[] = [];
  let totalLength = 0;

  for (const entry of record.messages) {
    if (!entry || typeof entry !== 'object') {
      return {
        valid: false,
        error: 'Each message must be an object with role and content.',
        messages: [],
      };
    }
    const msg = entry as Record<string, unknown>;
    const role = msg.role;
    const content = msg.content;
    if (role !== 'system' && role !== 'user' && role !== 'assistant') {
      return {
        valid: false,
        error: 'Message role must be system, user, or assistant.',
        messages: [],
      };
    }
    if (typeof content !== 'string' || !content.trim()) {
      return {
        valid: false,
        error: 'Each message must contain non-empty text content.',
        messages: [],
      };
    }
    if (content.length > 16_000) {
      return {
        valid: false,
        error: 'Message content exceeds 16,000 character limit.',
        messages: [],
      };
    }
    totalLength += content.length;
    validated.push({ role, content: content.trim() });
  }

  if (totalLength > 64_000) {
    return {
      valid: false,
      error: 'Total conversation payload exceeds 64,000 character limit.',
      messages: [],
    };
  }

  return {
    valid: true,
    provider,
    model: resolvedModel || undefined,
    messages: validated,
    allowFailover,
    fallbackTargets,
  };
}
