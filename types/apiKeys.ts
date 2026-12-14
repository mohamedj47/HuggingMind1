export const API_KEY_SCOPES = [
  'read:models',
  'read:datasets',
  'read:spaces',
  'read:inference',
  'write:repos',
  'read:account',
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export interface ApiKeyScopeDefinition {
  id: ApiKeyScope;
  label: string;
  description: string;
}

export const API_KEY_SCOPE_DEFINITIONS: readonly ApiKeyScopeDefinition[] = [
  {
    id: 'read:models',
    label: 'Read Models',
    description: 'List models, inspect metadata, and fetch file manifests.',
  },
  {
    id: 'read:datasets',
    label: 'Read Datasets',
    description: 'Query datasets catalog and download dataset files.',
  },
  {
    id: 'read:spaces',
    label: 'Read Spaces',
    description: 'Inspect Spaces metadata and repository files.',
  },
  {
    id: 'read:inference',
    label: 'AI Inference',
    description: 'Run completions and streaming inference through HuggingMind APIs.',
  },
  {
    id: 'write:repos',
    label: 'Manage Repositories',
    description: 'Create and update HuggingMind repositories and versions.',
  },
  {
    id: 'read:account',
    label: 'Read Account',
    description: 'Read basic authenticated account profile details.',
  },
];

export interface PublicApiKeyRecord {
  id: string;
  userId: string;
  name: string;
  keyPrefix: string;
  scopes: ApiKeyScope[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface CreateApiKeyOutput {
  apiKey: PublicApiKeyRecord;
  plaintextKey: string;
}

export type ApiKeyInvalidReason =
  | 'missing'
  | 'malformed'
  | 'not_found'
  | 'revoked'
  | 'expired'
  | 'insufficient_scope'
  | 'hash_mismatch'
  | 'unavailable';

export interface ApiKeyValidationResult {
  valid: boolean;
  reason?: ApiKeyInvalidReason;
  message?: string;
  key?: PublicApiKeyRecord;
}
