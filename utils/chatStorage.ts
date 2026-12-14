import type { AIProviderId, FallbackNotice } from '../types/ai.ts';

export const CHAT_STORAGE_KEY = 'huggingmind_chat_conversations_v1';
export const CHAT_BACKUP_STORAGE_KEY = 'huggingmind_chat_conversations_v1_backup_pre_phase3';
export const CURRENT_CHAT_SCHEMA_VERSION = 2;

export type ConversationProvider = AIProviderId | 'legacy-unknown';

export interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  mode?: 'live' | 'local-preview' | 'local-browser' | 'local-ollama' | 'error';
  provider?: ConversationProvider;
  modelUsed?: string;
  fallbackFrom?: FallbackNotice;
  errorCode?: string;
}

export interface Conversation {
  id: string;
  title: string;
  provider: ConversationProvider;
  model: string;
  qualifiedId?: string;
  updatedAt: number;
  messages: ChatMessageItem[];
  schemaVersion?: number;
}

const KNOWN_CONVERSATION_PROVIDERS = new Set<string>([
  'huggingface',
  'groq',
  'openrouter',
  'preview',
  'browser-local',
  'ollama',
  'legacy-unknown',
]);

const KNOWN_QUALIFIED_PREFIXES = new Set<string>([
  'huggingface',
  'groq',
  'openrouter',
  'preview',
  'browser-local',
  'ollama',
]);

/**
 * Infers provider ONLY when unambiguously encoded (explicit provider field,
 * `provider::model` prefix, or `preview/local-simulator`). Never guesses from `org/model`.
 */
export function inferProviderDeterministically(
  rawProvider: unknown,
  rawModel: unknown,
  rawQualifiedId?: unknown
): { provider: ConversationProvider; model: string; qualifiedId?: string } {
  const modelStr = typeof rawModel === 'string' ? rawModel.trim() : '';
  const qualifiedStr = typeof rawQualifiedId === 'string' ? rawQualifiedId.trim() : '';

  const checkPrefix = (input: string): { prefix?: AIProviderId; rest: string } => {
    const idx = input.indexOf('::');
    if (idx <= 0) return { rest: input };
    const prefix = input.slice(0, idx).toLowerCase();
    const rest = input.slice(idx + 2).trim();
    if (KNOWN_QUALIFIED_PREFIXES.has(prefix) && rest) {
      return { prefix: prefix as AIProviderId, rest };
    }
    return { rest: input };
  };

  const fromQualified = checkPrefix(qualifiedStr);
  const fromModel = checkPrefix(modelStr);

  const normalizedRawProvider =
    typeof rawProvider === 'string' && KNOWN_CONVERSATION_PROVIDERS.has(rawProvider.trim().toLowerCase())
      ? (rawProvider.trim().toLowerCase() as ConversationProvider)
      : undefined;

  if (fromModel.prefix) {
    return {
      provider: normalizedRawProvider && normalizedRawProvider !== 'legacy-unknown'
        ? normalizedRawProvider
        : fromModel.prefix,
      model: fromModel.rest,
      qualifiedId: `${fromModel.prefix}::${fromModel.rest}`,
    };
  }

  if (fromQualified.prefix) {
    const finalModel = modelStr || fromQualified.rest;
    return {
      provider: normalizedRawProvider && normalizedRawProvider !== 'legacy-unknown'
        ? normalizedRawProvider
        : fromQualified.prefix,
      model: finalModel,
      qualifiedId: `${fromQualified.prefix}::${finalModel}`,
    };
  }

  if (modelStr === 'preview/local-simulator') {
    return {
      provider: 'preview',
      model: modelStr,
      qualifiedId: 'preview::preview/local-simulator',
    };
  }

  if (normalizedRawProvider) {
    return {
      provider: normalizedRawProvider,
      model: modelStr,
      qualifiedId:
        normalizedRawProvider !== 'legacy-unknown' && modelStr
          ? `${normalizedRawProvider}::${modelStr}`
          : undefined,
    };
  }

  // Cannot prove legacy provider (do NOT guess from org/model slash!)
  return {
    provider: 'legacy-unknown',
    model: modelStr,
    qualifiedId: undefined,
  };
}

export function createConversation(
  provider: ConversationProvider,
  model: string,
  qualifiedId?: string
): Conversation {
  const trimmedModel = model.trim();
  const computedQualified =
    qualifiedId ||
    (provider !== 'legacy-unknown' && trimmedModel ? `${provider}::${trimmedModel}` : undefined);

  return {
    id: `conv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: 'New Conversation',
    provider,
    model: trimmedModel,
    qualifiedId: computedQualified,
    updatedAt: Date.now(),
    messages: [],
    schemaVersion: CURRENT_CHAT_SCHEMA_VERSION,
  };
}

function sanitizeMessage(raw: any): ChatMessageItem | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string') return null;
  if (raw.role !== 'user' && raw.role !== 'assistant') return null;
  if (typeof raw.content !== 'string') return null;

  const validMode =
    raw.mode === 'live' ||
    raw.mode === 'local-preview' ||
    raw.mode === 'local-browser' ||
    raw.mode === 'local-ollama' ||
    raw.mode === 'error'
      ? raw.mode
      : undefined;

  let provider: ConversationProvider | undefined;
  if (typeof raw.provider === 'string' && KNOWN_CONVERSATION_PROVIDERS.has(raw.provider)) {
    provider = raw.provider as ConversationProvider;
  } else if (raw.role === 'assistant' && validMode === 'local-preview') {
    provider = 'preview';
  }

  const fallbackFrom =
    raw.fallbackFrom &&
    typeof raw.fallbackFrom === 'object' &&
    typeof raw.fallbackFrom.provider === 'string' &&
    typeof raw.fallbackFrom.model === 'string'
      ? (raw.fallbackFrom as FallbackNotice)
      : undefined;

  return {
    id: raw.id,
    role: raw.role,
    content: raw.content,
    createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    ...(validMode ? { mode: validMode } : {}),
    ...(provider ? { provider } : {}),
    ...(typeof raw.modelUsed === 'string' && raw.modelUsed.trim()
      ? { modelUsed: raw.modelUsed.trim() }
      : {}),
    ...(fallbackFrom ? { fallbackFrom } : {}),
    ...(typeof raw.errorCode === 'string' ? { errorCode: raw.errorCode } : {}),
  };
}

export interface MigrationResult {
  conversations: Conversation[];
  didMigrate: boolean;
}

/**
 * Pure, idempotent migration from Phase 1/legacy conversations to Phase 3 schema.
 * Preserves all existing conversations and never replaces old model IDs.
 */
export function migrateConversationsPayload(rawParsed: unknown): MigrationResult {
  if (!Array.isArray(rawParsed)) {
    return { conversations: [], didMigrate: false };
  }

  let didMigrate = false;
  const migrated: Conversation[] = [];

  for (const item of rawParsed) {
    if (!item || typeof item !== 'object') {
      didMigrate = true;
      continue;
    }
    const obj = item as Record<string, unknown>;
    if (
      typeof obj.id !== 'string' ||
      typeof obj.title !== 'string' ||
      typeof obj.model !== 'string' ||
      !Array.isArray(obj.messages)
    ) {
      didMigrate = true;
      continue;
    }

    const inferred = inferProviderDeterministically(obj.provider, obj.model, obj.qualifiedId);
    const messages = obj.messages
      .map((m) => sanitizeMessage(m))
      .filter((m): m is ChatMessageItem => m !== null);

    if (
      obj.schemaVersion !== CURRENT_CHAT_SCHEMA_VERSION ||
      obj.provider !== inferred.provider ||
      obj.model !== inferred.model ||
      obj.qualifiedId !== inferred.qualifiedId ||
      messages.length !== obj.messages.length
    ) {
      didMigrate = true;
    }

    migrated.push({
      id: obj.id,
      title: obj.title,
      provider: inferred.provider,
      model: inferred.model,
      qualifiedId: inferred.qualifiedId,
      updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Date.now(),
      messages,
      schemaVersion: CURRENT_CHAT_SCHEMA_VERSION,
    });
  }

  return { conversations: migrated, didMigrate };
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function backupRawPayloadBeforeOverwrite(storage: StorageLike): void {
  try {
    const existingRaw = storage.getItem(CHAT_STORAGE_KEY);
    if (existingRaw && !storage.getItem(CHAT_BACKUP_STORAGE_KEY)) {
      storage.setItem(CHAT_BACKUP_STORAGE_KEY, existingRaw);
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function loadAndMigrateConversations(
  storage: StorageLike,
  fallbackSelection: { provider: ConversationProvider; model: string; qualifiedId?: string }
): { conversations: Conversation[]; migratedFromLegacy: boolean; corruptRecovery?: boolean } {
  try {
    const raw = storage.getItem(CHAT_STORAGE_KEY);
    if (!raw) {
      return {
        conversations: [
          createConversation(
            fallbackSelection.provider,
            fallbackSelection.model,
            fallbackSelection.qualifiedId
          ),
        ],
        migratedFromLegacy: false,
      };
    }

    const parsed = JSON.parse(raw);
    const { conversations, didMigrate } = migrateConversationsPayload(parsed);

    if (conversations.length === 0) {
      return {
        conversations: [
          createConversation(
            fallbackSelection.provider,
            fallbackSelection.model,
            fallbackSelection.qualifiedId
          ),
        ],
        migratedFromLegacy: false,
        corruptRecovery: raw.trim().length > 0,
      };
    }

    if (didMigrate) {
      // Preserve a one-time backup of the pre-Phase-3 raw payload before upgrading storage
      try {
        if (!storage.getItem(CHAT_BACKUP_STORAGE_KEY)) {
          storage.setItem(CHAT_BACKUP_STORAGE_KEY, raw);
        }
        storage.setItem(CHAT_STORAGE_KEY, JSON.stringify(conversations.slice(0, 25)));
      } catch {
        // Ignore storage quota errors safely; migrated in-memory state still works
      }
    }

    return {
      conversations,
      migratedFromLegacy: didMigrate,
    };
  } catch {
    return {
      conversations: [
        createConversation(
          fallbackSelection.provider,
          fallbackSelection.model,
          fallbackSelection.qualifiedId
        ),
      ],
      migratedFromLegacy: false,
      corruptRecovery: true,
    };
  }
}

export function saveConversations(storage: StorageLike, conversations: Conversation[]): void {
  try {
    storage.setItem(CHAT_STORAGE_KEY, JSON.stringify(conversations.slice(0, 25)));
  } catch {
    // Ignore storage quota errors
  }
}
