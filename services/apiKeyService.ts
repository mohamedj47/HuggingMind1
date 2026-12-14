import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  API_KEY_SCOPES,
  type ApiKeyScope,
  type ApiKeyValidationResult,
  type CreateApiKeyOutput,
  type PublicApiKeyRecord,
} from '../types/apiKeys.ts';
import type { ApiKeyRow, Database } from '../types/database.ts';
import { createServerAdminClient, getSupabaseServerStatus } from './supabaseServer.ts';

export const API_KEY_TOKEN_PREFIX = 'hm_live_';
const API_KEY_PREFIX_SAMPLE_LENGTH = 6;
const API_KEY_RANDOM_BYTES = 32; // 256 bits CSPRNG entropy
const API_KEY_MAX_NAME_LENGTH = 80;
const API_KEY_MIN_HASH_SECRET_BYTES = 32;
const API_KEY_RAW_REGEX = /^hm_live_[A-Za-z0-9_-]{32,128}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_SCOPES_SET = new Set<string>(API_KEY_SCOPES);

const PUBLIC_API_KEY_COLUMNS =
  'id, user_id, name, key_prefix, scopes, last_used_at, expires_at, revoked_at, created_at';

let envReadinessLogged = false;

export class ApiKeyServiceError extends Error {
  public readonly statusCode: number;
  public readonly code:
    | 'INVALID_INPUT'
    | 'NOT_FOUND'
    | 'ALREADY_REVOKED'
    | 'CONFLICT'
    | 'CONFIGURATION_ERROR'
    | 'SCHEMA_MISSING'
    | 'STORAGE_ERROR';

  constructor(
    code:
      | 'INVALID_INPUT'
      | 'NOT_FOUND'
      | 'ALREADY_REVOKED'
      | 'CONFLICT'
      | 'CONFIGURATION_ERROR'
      | 'SCHEMA_MISSING'
      | 'STORAGE_ERROR',
    message: string,
    statusCode: number
  ) {
    super(message);
    this.name = 'ApiKeyServiceError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ApiKeyHashSecretStatus {
  configured: boolean;
  reason: 'ok' | 'missing' | 'too_short' | 'weak_entropy' | 'reused_supabase_secret';
  message: string;
}

export interface ApiKeySubsystemCapabilities {
  hashSecretConfigured: boolean;
  hashSecretReason: ApiKeyHashSecretStatus['reason'];
  adminClientConfigured: boolean;
  issuanceEnabled: boolean;
  verificationEnabled: boolean;
}

function resolveValidatedHashSecret(overrideSecret?: string): {
  ok: true;
  secret: string;
} | {
  ok: false;
  reason: Exclude<ApiKeyHashSecretStatus['reason'], 'ok'>;
  message: string;
} {
  const candidate =
    overrideSecret !== undefined
      ? overrideSecret.trim()
      : (process.env.API_KEY_HASH_SECRET || '').trim();

  if (!candidate) {
    return {
      ok: false,
      reason: 'missing',
      message:
        'HuggingMind API Keys service is disabled until server-side API_KEY_HASH_SECRET is configured.',
    };
  }

  if (Buffer.byteLength(candidate, 'utf8') < API_KEY_MIN_HASH_SECRET_BYTES) {
    return {
      ok: false,
      reason: 'too_short',
      message: `HuggingMind API Keys service is disabled: API_KEY_HASH_SECRET must be at least ${API_KEY_MIN_HASH_SECRET_BYTES} bytes.`,
    };
  }

  if (new Set(candidate).size < 8) {
    return {
      ok: false,
      reason: 'weak_entropy',
      message:
        'HuggingMind API Keys service is disabled: API_KEY_HASH_SECRET does not meet minimum entropy requirements.',
    };
  }

  const supabaseSecret = (process.env.SUPABASE_SECRET_KEY || '').trim();
  if (supabaseSecret) {
    const candidateDigest = crypto.createHash('sha256').update(candidate, 'utf8').digest();
    const supabaseDigest = crypto.createHash('sha256').update(supabaseSecret, 'utf8').digest();
    if (crypto.timingSafeEqual(candidateDigest, supabaseDigest)) {
      return {
        ok: false,
        reason: 'reused_supabase_secret',
        message:
          'HuggingMind API Keys service is disabled: API_KEY_HASH_SECRET must be distinct from SUPABASE_SECRET_KEY.',
      };
    }
  }

  return { ok: true, secret: candidate };
}

export function getApiKeyHashSecretStatus(): ApiKeyHashSecretStatus {
  const check = resolveValidatedHashSecret();
  if ('secret' in check) {
    return {
      configured: true,
      reason: 'ok',
      message: 'API_KEY_HASH_SECRET is configured.',
    };
  }
  return {
    configured: false,
    reason: check.reason,
    message: check.message,
  };
}

export function getApiKeySubsystemCapabilities(): ApiKeySubsystemCapabilities {
  const hashStatus = getApiKeyHashSecretStatus();
  const supaStatus = getSupabaseServerStatus();
  const enabled = hashStatus.configured && supaStatus.adminConfigured;
  return {
    hashSecretConfigured: hashStatus.configured,
    hashSecretReason: hashStatus.reason,
    adminClientConfigured: supaStatus.adminConfigured,
    issuanceEnabled: enabled,
    verificationEnabled: enabled,
  };
}

export function logApiKeyEnvReadinessOnce(): void {
  if (envReadinessLogged) return;
  envReadinessLogged = true;
  const caps = getApiKeySubsystemCapabilities();
  if (!caps.issuanceEnabled || !caps.verificationEnabled) {
    console.warn(
      `[api-keys] Disabled (fail-closed): hashSecretConfigured=${caps.hashSecretConfigured} (${caps.hashSecretReason}), adminClientConfigured=${caps.adminClientConfigured}`
    );
  }
}

export function isMissingApiKeysSchemaError(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    code === 'PGRST202' ||
    (msg.includes('api_keys') && (msg.includes('schema cache') || msg.includes('does not exist'))) ||
    (msg.includes('verify_api_key_by_hash') &&
      (msg.includes('schema cache') || msg.includes('does not exist')))
  );
}

function toStorageError(
  error: { code?: string; message?: string } | null | undefined,
  fallbackMessage: string
): ApiKeyServiceError {
  if (error?.code === '23505') {
    return new ApiKeyServiceError('CONFLICT', 'Key hash collision detected; please retry.', 409);
  }
  if (isMissingApiKeysSchemaError(error)) {
    return new ApiKeyServiceError(
      'SCHEMA_MISSING',
      "Database table 'public.api_keys' has not been applied to Supabase yet. Apply migration supabase/migrations/202611250001_api_keys.sql first.",
      503
    );
  }
  return new ApiKeyServiceError('STORAGE_ERROR', error?.message || fallbackMessage, 500);
}

export interface ApiKeyLookupRecord {
  id: string;
  user_id: string;
  name: string;
  key_prefix: string;
  key_hash?: string;
  scopes: string[];
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
  is_valid?: boolean;
  invalid_reason?: string | null;
}

export interface ApiKeyStoreAdapter {
  insertKey(input: {
    user_id: string;
    name: string;
    key_prefix: string;
    key_hash: string;
    scopes: ApiKeyScope[];
    expires_at: string | null;
  }): Promise<Omit<ApiKeyRow, 'key_hash'>>;
  listKeysByUser(userId: string): Promise<Array<Omit<ApiKeyRow, 'key_hash'>>>;
  getKeyByIdForUser(userId: string, keyId: string): Promise<Omit<ApiKeyRow, 'key_hash'> | null>;
  updateKeyForUser(
    userId: string,
    keyId: string,
    patch: { name?: string; scopes?: ApiKeyScope[]; revoked_at?: string }
  ): Promise<Omit<ApiKeyRow, 'key_hash'> | null>;
  lookupByHashForValidation?(keyHash: string): Promise<ApiKeyLookupRecord | null>;
  touchLastUsed?(keyId: string, timestampIso: string): Promise<void>;
}

export function generatePlaintextApiKey(): {
  plaintextKey: string;
  keyPrefix: string;
} {
  const randomSecret = crypto.randomBytes(API_KEY_RANDOM_BYTES).toString('base64url');
  const plaintextKey = `${API_KEY_TOKEN_PREFIX}${randomSecret}`;
  const keyPrefix = `${API_KEY_TOKEN_PREFIX}${randomSecret.slice(0, API_KEY_PREFIX_SAMPLE_LENGTH)}`;
  return { plaintextKey, keyPrefix };
}

/**
 * Always computes HMAC-SHA-256 using the dedicated server-side API_KEY_HASH_SECRET.
 * Never falls back to unkeyed SHA-256 and never uses SUPABASE_SECRET_KEY or user passwords.
 */
export function hashApiKey(rawKey: string, overrideSecret?: string): string {
  logApiKeyEnvReadinessOnce();
  const check = resolveValidatedHashSecret(overrideSecret);
  if ('secret' in check) {
    return crypto.createHmac('sha256', check.secret).update(rawKey, 'utf8').digest('hex');
  }
  throw new ApiKeyServiceError('CONFIGURATION_ERROR', check.message, 503);
}

export function timingSafeHexEquals(a: string, b: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(a) || !/^[0-9a-f]{64}$/i.test(b)) {
    return false;
  }
  const bufA = Buffer.from(a.toLowerCase(), 'hex');
  const bufB = Buffer.from(b.toLowerCase(), 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function validateApiKeyName(rawName: unknown): string {
  if (typeof rawName !== 'string') {
    throw new ApiKeyServiceError('INVALID_INPUT', 'API key name is required.', 400);
  }
  const trimmed = rawName.trim();
  if (trimmed.length < 1 || trimmed.length > API_KEY_MAX_NAME_LENGTH) {
    throw new ApiKeyServiceError(
      'INVALID_INPUT',
      `API key name must be between 1 and ${API_KEY_MAX_NAME_LENGTH} characters.`,
      400
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new ApiKeyServiceError(
      'INVALID_INPUT',
      'API key name contains invalid control characters.',
      400
    );
  }
  return trimmed;
}

export function validateApiKeyScopes(rawScopes: unknown): ApiKeyScope[] {
  if (!Array.isArray(rawScopes) || rawScopes.length === 0) {
    throw new ApiKeyServiceError(
      'INVALID_INPUT',
      'Select at least one valid permission scope for this API key.',
      400
    );
  }

  const deduped: ApiKeyScope[] = [];
  const seen = new Set<string>();
  for (const item of rawScopes) {
    if (typeof item !== 'string') {
      throw new ApiKeyServiceError('INVALID_INPUT', 'Each scope must be a string.', 400);
    }
    const normalized = item.trim();
    if (!ALLOWED_SCOPES_SET.has(normalized)) {
      throw new ApiKeyServiceError(
        'INVALID_INPUT',
        `Unsupported scope "${normalized}". Allowed scopes: ${API_KEY_SCOPES.join(', ')}.`,
        400
      );
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      deduped.push(normalized as ApiKeyScope);
    }
  }

  return deduped;
}

export function validateOptionalExpiresAt(
  rawExpiresAt?: string | null,
  rawExpiresInDays?: number | null
): string | null {
  if (rawExpiresInDays !== undefined && rawExpiresInDays !== null) {
    if (
      typeof rawExpiresInDays !== 'number' ||
      !Number.isFinite(rawExpiresInDays) ||
      rawExpiresInDays <= 0 ||
      rawExpiresInDays > 3650
    ) {
      throw new ApiKeyServiceError(
        'INVALID_INPUT',
        'expiresInDays must be a positive number between 1 and 3650.',
        400
      );
    }
    return new Date(Date.now() + rawExpiresInDays * 24 * 60 * 60 * 1000).toISOString();
  }

  if (rawExpiresAt === undefined || rawExpiresAt === null || rawExpiresAt === '') {
    return null;
  }

  if (typeof rawExpiresAt !== 'string') {
    throw new ApiKeyServiceError('INVALID_INPUT', 'expiresAt must be an ISO timestamp string.', 400);
  }

  const parsed = new Date(rawExpiresAt);
  if (Number.isNaN(parsed.getTime())) {
    throw new ApiKeyServiceError('INVALID_INPUT', 'expiresAt is not a valid date.', 400);
  }

  if (parsed.getTime() <= Date.now()) {
    throw new ApiKeyServiceError(
      'INVALID_INPUT',
      'API key expiration timestamp must be in the future.',
      400
    );
  }

  return parsed.toISOString();
}

function assertValidUuid(value: string, label: string): string {
  const trimmed = value.trim();
  if (!UUID_REGEX.test(trimmed)) {
    throw new ApiKeyServiceError('INVALID_INPUT', `Invalid ${label} identifier.`, 400);
  }
  return trimmed;
}

function toPublicApiKeyRecord(row: Omit<ApiKeyRow, 'key_hash'>): PublicApiKeyRecord {
  const filteredScopes = (Array.isArray(row.scopes) ? row.scopes : []).filter((s): s is ApiKeyScope =>
    ALLOWED_SCOPES_SET.has(s)
  );
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    keyPrefix: row.key_prefix,
    scopes: filteredScopes,
    lastUsedAt: row.last_used_at ?? null,
    expiresAt: row.expires_at ?? null,
    revokedAt: row.revoked_at ?? null,
    createdAt: row.created_at,
  };
}

export function createSupabaseApiKeyStore(client: SupabaseClient<Database>): ApiKeyStoreAdapter {
  return {
    async insertKey(input) {
      const { data, error } = await client
        .from('api_keys')
        .insert({
          user_id: input.user_id,
          name: input.name,
          key_prefix: input.key_prefix,
          key_hash: input.key_hash,
          scopes: input.scopes,
          expires_at: input.expires_at,
        })
        .select(PUBLIC_API_KEY_COLUMNS)
        .single();

      if (error || !data) {
        throw toStorageError(error, 'Unable to create API key.');
      }

      return data as Omit<ApiKeyRow, 'key_hash'>;
    },

    async listKeysByUser(userId) {
      const { data, error } = await client
        .from('api_keys')
        .select(PUBLIC_API_KEY_COLUMNS)
        .eq('user_id', userId)
        .order('created_at', { ascending: false });

      if (error) {
        throw toStorageError(error, 'Unable to list API keys.');
      }
      return (data || []) as Array<Omit<ApiKeyRow, 'key_hash'>>;
    },

    async getKeyByIdForUser(userId, keyId) {
      const { data, error } = await client
        .from('api_keys')
        .select(PUBLIC_API_KEY_COLUMNS)
        .eq('id', keyId)
        .eq('user_id', userId)
        .maybeSingle();

      if (error) {
        throw toStorageError(error, 'Unable to load API key.');
      }
      return (data as Omit<ApiKeyRow, 'key_hash'> | null) ?? null;
    },

    async updateKeyForUser(userId, keyId, patch) {
      const { data, error } = await client
        .from('api_keys')
        .update(patch)
        .eq('id', keyId)
        .eq('user_id', userId)
        .is('revoked_at', null)
        .select(PUBLIC_API_KEY_COLUMNS)
        .maybeSingle();

      if (error) {
        throw toStorageError(error, 'Unable to update API key.');
      }
      return (data as Omit<ApiKeyRow, 'key_hash'> | null) ?? null;
    },

    async lookupByHashForValidation(keyHash) {
      // Strictly invoke the service_role-only verification RPC (no anon fallback)
      const { data: rpcRows, error: rpcError } = await client.rpc('verify_api_key_by_hash', {
        p_key_hash: keyHash,
      });

      if (rpcError) {
        throw toStorageError(rpcError, 'Unable to validate API key.');
      }

      if (!Array.isArray(rpcRows) || rpcRows.length === 0) {
        return null;
      }

      const first = rpcRows[0];
      return {
        id: first.id,
        user_id: first.user_id,
        name: first.name,
        key_prefix: first.key_prefix,
        scopes: first.scopes,
        expires_at: first.expires_at,
        revoked_at: first.revoked_at,
        last_used_at: first.last_used_at,
        created_at: first.created_at,
        is_valid: first.is_valid,
        invalid_reason: first.invalid_reason,
      };
    },

    async touchLastUsed(keyId, timestampIso) {
      await client
        .from('api_keys')
        .update({ last_used_at: timestampIso })
        .eq('id', keyId)
        .is('revoked_at', null);
    },
  };
}

function isApiKeyStoreAdapter(
  value: ApiKeyStoreAdapter | SupabaseClient<Database>
): value is ApiKeyStoreAdapter {
  return (
    typeof (value as ApiKeyStoreAdapter).insertKey === 'function' &&
    typeof (value as ApiKeyStoreAdapter).listKeysByUser === 'function'
  );
}

function resolveStore(storeOrClient: ApiKeyStoreAdapter | SupabaseClient<Database>): ApiKeyStoreAdapter {
  if (isApiKeyStoreAdapter(storeOrClient)) {
    return storeOrClient;
  }
  return createSupabaseApiKeyStore(storeOrClient);
}

export async function createApiKey(
  storeOrClient: ApiKeyStoreAdapter | SupabaseClient<Database>,
  input: {
    userId: string;
    name: string;
    scopes: string[];
    expiresAt?: string | null;
    expiresInDays?: number | null;
    hashSecretOverride?: string;
  }
): Promise<CreateApiKeyOutput> {
  const userId = assertValidUuid(input.userId, 'userId');
  const name = validateApiKeyName(input.name);
  const scopes = validateApiKeyScopes(input.scopes);
  const expiresAt = validateOptionalExpiresAt(input.expiresAt, input.expiresInDays);

  const { plaintextKey, keyPrefix } = generatePlaintextApiKey();
  const keyHash = hashApiKey(plaintextKey, input.hashSecretOverride);

  const store = resolveStore(storeOrClient);
  const row = await store.insertKey({
    user_id: userId,
    name,
    key_prefix: keyPrefix,
    key_hash: keyHash,
    scopes,
    expires_at: expiresAt,
  });

  return {
    apiKey: toPublicApiKeyRecord(row),
    plaintextKey,
  };
}

export async function listApiKeys(
  storeOrClient: ApiKeyStoreAdapter | SupabaseClient<Database>,
  userId: string
): Promise<PublicApiKeyRecord[]> {
  const cleanUserId = assertValidUuid(userId, 'userId');
  const store = resolveStore(storeOrClient);
  const rows = await store.listKeysByUser(cleanUserId);
  return rows.map(toPublicApiKeyRecord);
}

export async function revokeApiKey(
  storeOrClient: ApiKeyStoreAdapter | SupabaseClient<Database>,
  userId: string,
  keyId: string
): Promise<PublicApiKeyRecord> {
  const cleanUserId = assertValidUuid(userId, 'userId');
  const cleanKeyId = assertValidUuid(keyId, 'keyId');
  const store = resolveStore(storeOrClient);

  const existing = await store.getKeyByIdForUser(cleanUserId, cleanKeyId);
  if (!existing) {
    throw new ApiKeyServiceError('NOT_FOUND', 'API key not found.', 404);
  }
  if (existing.revoked_at) {
    throw new ApiKeyServiceError('ALREADY_REVOKED', 'This API key has already been revoked.', 409);
  }

  const updated = await store.updateKeyForUser(cleanUserId, cleanKeyId, {
    revoked_at: new Date().toISOString(),
  });
  if (!updated) {
    throw new ApiKeyServiceError('ALREADY_REVOKED', 'This API key has already been revoked.', 409);
  }

  return toPublicApiKeyRecord(updated);
}

export async function updateApiKeyName(
  storeOrClient: ApiKeyStoreAdapter | SupabaseClient<Database>,
  userId: string,
  keyId: string,
  newName: string
): Promise<PublicApiKeyRecord> {
  const cleanUserId = assertValidUuid(userId, 'userId');
  const cleanKeyId = assertValidUuid(keyId, 'keyId');
  const cleanName = validateApiKeyName(newName);
  const store = resolveStore(storeOrClient);

  const existing = await store.getKeyByIdForUser(cleanUserId, cleanKeyId);
  if (!existing) {
    throw new ApiKeyServiceError('NOT_FOUND', 'API key not found.', 404);
  }
  if (existing.revoked_at) {
    throw new ApiKeyServiceError(
      'ALREADY_REVOKED',
      'Revoked API keys cannot be renamed.',
      409
    );
  }

  const updated = await store.updateKeyForUser(cleanUserId, cleanKeyId, {
    name: cleanName,
  });
  if (!updated) {
    throw new ApiKeyServiceError('ALREADY_REVOKED', 'Revoked API keys cannot be renamed.', 409);
  }

  return toPublicApiKeyRecord(updated);
}

export async function updateApiKeyScopes(
  storeOrClient: ApiKeyStoreAdapter | SupabaseClient<Database>,
  userId: string,
  keyId: string,
  newScopes: string[]
): Promise<PublicApiKeyRecord> {
  const cleanUserId = assertValidUuid(userId, 'userId');
  const cleanKeyId = assertValidUuid(keyId, 'keyId');
  const cleanScopes = validateApiKeyScopes(newScopes);
  const store = resolveStore(storeOrClient);

  const existing = await store.getKeyByIdForUser(cleanUserId, cleanKeyId);
  if (!existing) {
    throw new ApiKeyServiceError('NOT_FOUND', 'API key not found.', 404);
  }
  if (existing.revoked_at) {
    throw new ApiKeyServiceError(
      'ALREADY_REVOKED',
      'Scopes cannot be updated on a revoked API key.',
      409
    );
  }

  const updated = await store.updateKeyForUser(cleanUserId, cleanKeyId, {
    scopes: cleanScopes,
  });
  if (!updated) {
    throw new ApiKeyServiceError(
      'ALREADY_REVOKED',
      'Scopes cannot be updated on a revoked API key.',
      409
    );
  }

  return toPublicApiKeyRecord(updated);
}

export async function validateApiKey(
  rawKey: string,
  options?: {
    requiredScopes?: readonly string[];
    store?: ApiKeyStoreAdapter | SupabaseClient<Database>;
    nowMs?: number;
    hashSecretOverride?: string;
  }
): Promise<ApiKeyValidationResult> {
  logApiKeyEnvReadinessOnce();

  const trimmed = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!trimmed) {
    return {
      valid: false,
      reason: 'missing',
      message: 'API key is missing.',
    };
  }

  if (!API_KEY_RAW_REGEX.test(trimmed)) {
    return {
      valid: false,
      reason: 'malformed',
      message: 'Invalid HuggingMind API key format.',
    };
  }

  let computedHash: string;
  try {
    computedHash = hashApiKey(trimmed, options?.hashSecretOverride);
  } catch (err) {
    return {
      valid: false,
      reason: 'unavailable',
      message:
        err instanceof ApiKeyServiceError
          ? err.message
          : 'HuggingMind API key hashing is not configured on the server.',
    };
  }

  let store: ApiKeyStoreAdapter | null = null;
  if (options?.store) {
    store = resolveStore(options.store);
  } else {
    // Strictly requires server-side SUPABASE_SECRET_KEY (never falls back to anon or user tokens)
    const adminClient = createServerAdminClient();
    if (!adminClient) {
      return {
        valid: false,
        reason: 'unavailable',
        message:
          'HuggingMind API key verification is disabled until server-side SUPABASE_SECRET_KEY is configured.',
      };
    }
    store = createSupabaseApiKeyStore(adminClient);
  }

  if (!store.lookupByHashForValidation) {
    return {
      valid: false,
      reason: 'unavailable',
      message: 'API key verification store is unavailable.',
    };
  }

  let record: ApiKeyLookupRecord | null = null;
  try {
    record = await store.lookupByHashForValidation(computedHash);
  } catch (err) {
    return {
      valid: false,
      reason: 'unavailable',
      message:
        err instanceof ApiKeyServiceError && err.code === 'SCHEMA_MISSING'
          ? err.message
          : 'Unable to verify API key right now.',
    };
  }

  if (!record) {
    return {
      valid: false,
      reason: 'not_found',
      message: 'API key is invalid or not recognized.',
    };
  }

  if (record.key_hash && !timingSafeHexEquals(record.key_hash, computedHash)) {
    return {
      valid: false,
      reason: 'hash_mismatch',
      message: 'API key verification failed.',
    };
  }

  if (record.revoked_at || record.invalid_reason === 'revoked') {
    return {
      valid: false,
      reason: 'revoked',
      message: 'This API key has been revoked.',
      key: toPublicApiKeyRecord(record),
    };
  }

  const nowMs = options?.nowMs ?? Date.now();
  if (
    record.invalid_reason === 'expired' ||
    (record.expires_at && new Date(record.expires_at).getTime() <= nowMs)
  ) {
    return {
      valid: false,
      reason: 'expired',
      message: 'This API key has expired.',
      key: toPublicApiKeyRecord(record),
    };
  }

  if (options?.requiredScopes && options.requiredScopes.length > 0) {
    const keyScopes = new Set(record.scopes || []);
    const missing = options.requiredScopes.filter((reqScope) => !keyScopes.has(reqScope));
    if (missing.length > 0) {
      return {
        valid: false,
        reason: 'insufficient_scope',
        message: `API key is missing required scope(s): ${missing.join(', ')}.`,
        key: toPublicApiKeyRecord(record),
      };
    }
  }

  const nowIso = new Date(nowMs).toISOString();
  if (store.touchLastUsed) {
    await store.touchLastUsed(record.id, nowIso).catch(() => {});
  }

  return {
    valid: true,
    key: toPublicApiKeyRecord({
      ...record,
      last_used_at: nowIso,
    }),
  };
}

export interface ApiKeyAuthenticatedRequest extends Request {
  apiKeyAuth?: PublicApiKeyRecord;
}

/**
 * Server-enforced Express middleware factory for future API endpoints protected by HuggingMind API Keys.
 * Required scopes are always fixed by the server route definition and never read from request parameters.
 */
export function createRequireApiKeyMiddleware(
  requiredScopes: readonly ApiKeyScope[],
  options?: { store?: ApiKeyStoreAdapter | SupabaseClient<Database> }
) {
  const fixedScopes = validateApiKeyScopes([...requiredScopes]);

  return async (req: ApiKeyAuthenticatedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    const rawKey = match ? match[1].trim() : '';

    const result = await validateApiKey(rawKey, {
      requiredScopes: fixedScopes,
      store: options?.store,
    });

    if (!result.valid || !result.key) {
      const status =
        result.reason === 'insufficient_scope'
          ? 403
          : result.reason === 'unavailable'
            ? 503
            : 401;
      return res.status(status).json({
        error: result.message || 'Invalid API key.',
        code: result.reason || 'invalid_api_key',
      });
    }

    req.apiKeyAuth = result.key;
    return next();
  };
}
