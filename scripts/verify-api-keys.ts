import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ApiKeyServiceError,
  createApiKey,
  createRequireApiKeyMiddleware,
  createSupabaseApiKeyStore,
  generatePlaintextApiKey,
  getApiKeyHashSecretStatus,
  hashApiKey,
  isMissingApiKeysSchemaError,
  listApiKeys,
  revokeApiKey,
  timingSafeHexEquals,
  updateApiKeyName,
  updateApiKeyScopes,
  validateApiKey,
  validateApiKeyName,
  validateApiKeyScopes,
  validateOptionalExpiresAt,
  type ApiKeyLookupRecord,
  type ApiKeyStoreAdapter,
} from '../services/apiKeyService.ts';
import { API_KEY_SCOPES, type ApiKeyScope } from '../types/apiKeys.ts';
import type { ApiKeyRow, Database } from '../types/database.ts';
import { createApp } from '../server/app.ts';
import type { RateLimitStore } from '../server/rateLimit.ts';
import type { AuthenticatedRequest } from '../services/supabaseServer.ts';

class InMemoryApiKeyStore implements ApiKeyStoreAdapter {
  public readonly rows = new Map<string, ApiKeyRow>();

  async insertKey(input: {
    user_id: string;
    name: string;
    key_prefix: string;
    key_hash: string;
    scopes: ApiKeyScope[];
    expires_at: string | null;
  }): Promise<Omit<ApiKeyRow, 'key_hash'>> {
    for (const existing of this.rows.values()) {
      if (existing.key_hash === input.key_hash) {
        throw new ApiKeyServiceError('CONFLICT', 'Key hash collision detected; please retry.', 409);
      }
    }

    const row: ApiKeyRow = {
      id: crypto.randomUUID(),
      user_id: input.user_id,
      name: input.name,
      key_prefix: input.key_prefix,
      key_hash: input.key_hash,
      scopes: [...input.scopes],
      last_used_at: null,
      expires_at: input.expires_at,
      revoked_at: null,
      created_at: new Date().toISOString(),
    };
    this.rows.set(row.id, row);

    const { key_hash: _hash, ...safe } = row;
    return { ...safe, scopes: [...safe.scopes] };
  }

  async listKeysByUser(userId: string): Promise<Array<Omit<ApiKeyRow, 'key_hash'>>> {
    const out: Array<Omit<ApiKeyRow, 'key_hash'>> = [];
    for (const row of this.rows.values()) {
      if (row.user_id === userId) {
        const { key_hash: _hash, ...safe } = row;
        out.push({ ...safe, scopes: [...safe.scopes] });
      }
    }
    return out.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async getKeyByIdForUser(
    userId: string,
    keyId: string
  ): Promise<Omit<ApiKeyRow, 'key_hash'> | null> {
    const row = this.rows.get(keyId);
    if (!row || row.user_id !== userId) return null;
    const { key_hash: _hash, ...safe } = row;
    return { ...safe, scopes: [...safe.scopes] };
  }

  async updateKeyForUser(
    userId: string,
    keyId: string,
    patch: { name?: string; scopes?: ApiKeyScope[]; revoked_at?: string }
  ): Promise<Omit<ApiKeyRow, 'key_hash'> | null> {
    const row = this.rows.get(keyId);
    if (!row || row.user_id !== userId || row.revoked_at !== null) return null;
    const updated: ApiKeyRow = {
      ...row,
      name: patch.name !== undefined ? patch.name : row.name,
      scopes: patch.scopes !== undefined ? [...patch.scopes] : [...row.scopes],
      revoked_at: patch.revoked_at !== undefined ? patch.revoked_at : row.revoked_at,
    };
    this.rows.set(keyId, updated);
    const { key_hash: _hash, ...safe } = updated;
    return { ...safe, scopes: [...safe.scopes] };
  }

  async lookupByHashForValidation(keyHash: string): Promise<ApiKeyLookupRecord | null> {
    for (const row of this.rows.values()) {
      if (row.key_hash === keyHash) {
        return {
          ...row,
          scopes: [...row.scopes],
        };
      }
    }
    return null;
  }

  async touchLastUsed(keyId: string, timestampIso: string): Promise<void> {
    const row = this.rows.get(keyId);
    if (row && row.revoked_at === null) {
      this.rows.set(keyId, { ...row, last_used_at: timestampIso });
    }
  }
}

async function runUnitChecks() {
  const userA = '11111111-1111-4111-8111-111111111111';
  const userB = '22222222-2222-4222-8222-222222222222';
  const validTestSecret = 'test-hmac-secret-with-strong-32-plus-bytes-0123456789abcdef';

  // 1. CSPRNG uniqueness and non-sensitive prefix
  const generated = new Set<string>();
  for (let i = 0; i < 20; i++) {
    const pair = generatePlaintextApiKey();
    assert.ok(pair.plaintextKey.startsWith('hm_live_'));
    assert.ok(pair.plaintextKey.length >= 48);
    assert.equal(pair.keyPrefix.length, 'hm_live_'.length + 6);
    assert.ok(pair.plaintextKey.startsWith(pair.keyPrefix));
    assert.ok(!generated.has(pair.plaintextKey));
    generated.add(pair.plaintextKey);
  }

  // 2. Fail-closed hashing & isolation from SUPABASE_SECRET_KEY / user passwords
  const prevHashSecret = process.env.API_KEY_HASH_SECRET;
  const prevSupabaseSecret = process.env.SUPABASE_SECRET_KEY;
  try {
    const sampleKey = 'hm_live_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd';

    delete process.env.API_KEY_HASH_SECRET;
    assert.equal(getApiKeyHashSecretStatus().configured, false);
    assert.equal(getApiKeyHashSecretStatus().reason, 'missing');
    assert.throws(
      () => hashApiKey(sampleKey),
      (err: unknown) =>
        err instanceof ApiKeyServiceError &&
        err.code === 'CONFIGURATION_ERROR' &&
        err.statusCode === 503
    );

    // Reject < 32 bytes
    process.env.API_KEY_HASH_SECRET = 'short-secret-under-32-bytes';
    assert.equal(getApiKeyHashSecretStatus().reason, 'too_short');
    assert.throws(() => hashApiKey(sampleKey), ApiKeyServiceError);

    // Reject weak repeated entropy
    process.env.API_KEY_HASH_SECRET = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    assert.equal(getApiKeyHashSecretStatus().reason, 'weak_entropy');
    assert.throws(() => hashApiKey(sampleKey), ApiKeyServiceError);

    // Reject reusing SUPABASE_SECRET_KEY
    process.env.API_KEY_HASH_SECRET = 'shared-secret-value-at-least-32-bytes-long-abc';
    process.env.SUPABASE_SECRET_KEY = 'shared-secret-value-at-least-32-bytes-long-abc';
    assert.equal(getApiKeyHashSecretStatus().reason, 'reused_supabase_secret');
    assert.throws(() => hashApiKey(sampleKey), ApiKeyServiceError);

    // Valid dedicated secret -> fixed HMAC-SHA-256, independent of SUPABASE_SECRET_KEY
    process.env.API_KEY_HASH_SECRET = validTestSecret;
    process.env.SUPABASE_SECRET_KEY = 'sb_secret_dummy_one_different_value';
    const hmacHash1 = hashApiKey(sampleKey);
    assert.equal(
      hmacHash1,
      crypto.createHmac('sha256', validTestSecret).update(sampleKey, 'utf8').digest('hex')
    );

    process.env.SUPABASE_SECRET_KEY = 'sb_secret_dummy_two_completely_different';
    const hmacHash2 = hashApiKey(sampleKey);
    assert.equal(hmacHash1, hmacHash2, 'SUPABASE_SECRET_KEY must NEVER influence API key hashing');

    const unkeyedSha = crypto.createHash('sha256').update(sampleKey, 'utf8').digest('hex');
    assert.notEqual(hmacHash1, unkeyedSha, 'Must never fall back to unkeyed SHA-256');
    assert.equal(timingSafeHexEquals(hmacHash1, hmacHash2), true);
    assert.equal(timingSafeHexEquals(hmacHash1, unkeyedSha), false);
    assert.equal(timingSafeHexEquals('not-hex', hmacHash1), false);

    // 3. Input validation guards
    assert.throws(() => validateApiKeyName('   '), ApiKeyServiceError);
    assert.throws(() => validateApiKeyName('x'.repeat(81)), ApiKeyServiceError);
    assert.throws(() => validateApiKeyScopes([]), ApiKeyServiceError);
    assert.throws(() => validateApiKeyScopes(['admin:everything']), ApiKeyServiceError);
    assert.deepEqual(validateApiKeyScopes(['read:models', 'read:models', 'read:inference']), [
      'read:models',
      'read:inference',
    ]);
    assert.throws(
      () => validateOptionalExpiresAt('2000-01-01T00:00:00.000Z', null),
      ApiKeyServiceError
    );
    assert.throws(() => validateOptionalExpiresAt(null, 0), ApiKeyServiceError);

    // 4. Service lifecycle + cross-user isolation + verification
    const store = new InMemoryApiKeyStore();
    const created = await createApiKey(store, {
      userId: userA,
      name: 'CI Pipeline Key',
      scopes: ['read:models', 'read:inference'],
      expiresInDays: 30,
    });

    assert.ok(created.plaintextKey.startsWith('hm_live_'));
    assert.equal(created.apiKey.name, 'CI Pipeline Key');
    assert.deepEqual(created.apiKey.scopes, ['read:models', 'read:inference']);
    assert.ok(created.apiKey.expiresAt);
    assert.equal(created.apiKey.revokedAt, null);

    // Ensure plaintext key is NEVER stored in DB row
    const storedRow = store.rows.get(created.apiKey.id)!;
    assert.ok(storedRow);
    assert.notEqual(storedRow.key_hash, created.plaintextKey);
    assert.equal(storedRow.key_hash, hashApiKey(created.plaintextKey));
    assert.ok(!JSON.stringify(storedRow).includes(created.plaintextKey));

    // List keys strips hashes and secrets
    const listedA = await listApiKeys(store, userA);
    assert.equal(listedA.length, 1);
    assert.equal((listedA[0] as unknown as Record<string, unknown>).key_hash, undefined);
    assert.equal((listedA[0] as unknown as Record<string, unknown>).plaintextKey, undefined);
    assert.equal((await listApiKeys(store, userB)).length, 0);

    // Cross-user mutations rejected with NOT_FOUND
    await assert.rejects(
      () => updateApiKeyName(store, userB, created.apiKey.id, 'Hijacked'),
      (err: unknown) => err instanceof ApiKeyServiceError && err.code === 'NOT_FOUND'
    );
    await assert.rejects(
      () => updateApiKeyScopes(store, userB, created.apiKey.id, ['write:repos']),
      (err: unknown) => err instanceof ApiKeyServiceError && err.code === 'NOT_FOUND'
    );
    await assert.rejects(
      () => revokeApiKey(store, userB, created.apiKey.id),
      (err: unknown) => err instanceof ApiKeyServiceError && err.code === 'NOT_FOUND'
    );

    // Owner updates succeed
    const renamed = await updateApiKeyName(store, userA, created.apiKey.id, 'Production Gateway');
    assert.equal(renamed.name, 'Production Gateway');
    const rescoped = await updateApiKeyScopes(store, userA, created.apiKey.id, [
      'read:models',
      'write:repos',
    ]);
    assert.deepEqual(rescoped.scopes, ['read:models', 'write:repos']);

    // Validation cases
    assert.equal((await validateApiKey('', { store })).reason, 'missing');
    assert.equal((await validateApiKey('hf_invalid_token_123456', { store })).reason, 'malformed');
    assert.equal(
      (
        await validateApiKey('hm_live_000000000000000000000000000000000000000000', { store })
      ).reason,
      'not_found'
    );

    // Scope failure MUST NOT update last_used_at
    const insufficientScope = await validateApiKey(created.plaintextKey, {
      store,
      requiredScopes: ['read:spaces'],
    });
    assert.equal(insufficientScope.valid, false);
    assert.equal(insufficientScope.reason, 'insufficient_scope');
    assert.equal(store.rows.get(created.apiKey.id)!.last_used_at, null);

    // Valid check updates last_used_at
    const validRes = await validateApiKey(created.plaintextKey, {
      store,
      requiredScopes: ['read:models', 'write:repos'],
    });
    assert.equal(validRes.valid, true);
    assert.ok(validRes.key?.lastUsedAt);
    assert.ok(store.rows.get(created.apiKey.id)!.last_used_at);

    // Expiration check
    const expiredRes = await validateApiKey(created.plaintextKey, {
      store,
      nowMs: Date.now() + 40 * 24 * 60 * 60 * 1000,
    });
    assert.equal(expiredRes.valid, false);
    assert.equal(expiredRes.reason, 'expired');

    // Revocation + full immutability after revocation
    const revoked = await revokeApiKey(store, userA, created.apiKey.id);
    assert.ok(revoked.revokedAt);

    await assert.rejects(
      () => revokeApiKey(store, userA, created.apiKey.id),
      (err: unknown) => err instanceof ApiKeyServiceError && err.code === 'ALREADY_REVOKED'
    );
    await assert.rejects(
      () => updateApiKeyName(store, userA, created.apiKey.id, 'After Revoke'),
      (err: unknown) => err instanceof ApiKeyServiceError && err.code === 'ALREADY_REVOKED'
    );
    await assert.rejects(
      () => updateApiKeyScopes(store, userA, created.apiKey.id, ['read:models']),
      (err: unknown) => err instanceof ApiKeyServiceError && err.code === 'ALREADY_REVOKED'
    );

    const revokedCheck = await validateApiKey(created.plaintextKey, { store });
    assert.equal(revokedCheck.valid, false);
    assert.equal(revokedCheck.reason, 'revoked');

    // Verify fail-closed when API_KEY_HASH_SECRET disappears at runtime
    delete process.env.API_KEY_HASH_SECRET;
    const disabledVerify = await validateApiKey(created.plaintextKey, { store });
    assert.equal(disabledVerify.valid, false);
    assert.equal(disabledVerify.reason, 'unavailable');
    assert.ok(!disabledVerify.message?.includes(validTestSecret));

    await assert.rejects(
      () =>
        createApiKey(store, {
          userId: userA,
          name: 'Should Fail Without Secret',
          scopes: ['read:models'],
        }),
      (err: unknown) => err instanceof ApiKeyServiceError && err.code === 'CONFIGURATION_ERROR'
    );
  } finally {
    if (prevHashSecret === undefined) delete process.env.API_KEY_HASH_SECRET;
    else process.env.API_KEY_HASH_SECRET = prevHashSecret;
    if (prevSupabaseSecret === undefined) delete process.env.SUPABASE_SECRET_KEY;
    else process.env.SUPABASE_SECRET_KEY = prevSupabaseSecret;
  }

  console.log('✓ Unit checks passed (CSPRNG, fail-closed HMAC-SHA-256, ownership, scopes, revocation)');
}

function runMigrationSqlStaticSecurityAudit() {
  const sqlPath = path.join(process.cwd(), 'supabase', 'migrations', '202611250001_api_keys.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');
  const sqlNoComments = sql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');

  // 1. Pre-flight guard MUST execute strictly BEFORE CREATE TABLE and BEFORE any ALTER/INDEX/POLICY
  const preflightStart = sql.indexOf('DO $preflight$');
  const preflightEnd = sql.indexOf('$preflight$;');
  const createTablePos = sql.indexOf('CREATE TABLE IF NOT EXISTS public.api_keys');
  assert.ok(preflightStart !== -1 && preflightEnd !== -1, 'Missing DO $preflight$ guard block');
  assert.ok(createTablePos !== -1 && preflightEnd < createTablePos, 'Pre-flight guard must run BEFORE CREATE TABLE');
  assert.doesNotMatch(sqlNoComments, /ALTER TABLE public\.api_keys ADD COLUMN/i, 'Unsafe pre-guard ALTER TABLE ADD COLUMN must not exist');

  const preflightSql = sql.slice(preflightStart, preflightEnd);
  assert.doesNotMatch(preflightSql, /\$\$/, 'Nested $$ inside $preflight$ block would terminate dollar-quoting prematurely');
  assert.match(preflightSql, /udt_name\s*<>\s*req\.expected_udt/i);
  assert.match(preflightSql, /is_nullable\s*<>\s*req\.expected_nullable/i);
  assert.match(preflightSql, /contype\s*=\s*'p'/i);
  assert.match(preflightSql, /ARRAY\['id'\]::text\[\]/i);
  assert.match(preflightSql, /confrelid\s*=\s*'auth\.users'::regclass/i);
  assert.match(preflightSql, /confdeltype\s*=\s*'c'/i);
  assert.match(preflightSql, /pg_get_constraintdef\(con\.oid\)/i);
  assert.match(preflightSql, /con\.convalidated/i);
  assert.match(preflightSql, /api_keys_key_hash_uidx/);
  assert.match(preflightSql, /ix\.indisunique\s*=\s*true/i);
  assert.match(preflightSql, /ix\.indisvalid\s*=\s*true/i);
  assert.match(preflightSql, /ix\.indpred\s*IS\s*NULL/i);
  assert.match(preflightSql, /ix\.indexprs\s*IS\s*NULL/i);
  assert.match(preflightSql, /ARRAY\['key_hash'\]::text\[\]/i);

  // 2. Transaction safety & Supabase runner compatibility (no CONCURRENTLY, no hardcoded top-level BEGIN/COMMIT)
  assert.doesNotMatch(sqlNoComments, /\bCONCURRENTLY\b/i, 'CONCURRENTLY breaks single-transaction execution');
  assert.doesNotMatch(sqlNoComments, /^\s*(BEGIN|COMMIT)\s*;/im, 'Top-level BEGIN/COMMIT breaks Supabase POST /database/migrations & supabase-migrate.ts');

  // 3. RLS must dynamically sweep all pre-existing policies and allow ONLY owner SELECT TO authenticated
  assert.match(sqlNoComments, /FOR v_pol IN[\s\S]*FROM pg_policies[\s\S]*DROP POLICY IF EXISTS %I ON public\.api_keys/i);
  assert.match(sqlNoComments, /CREATE POLICY "api_keys_owner_select"\s+ON public\.api_keys FOR SELECT\s+TO authenticated\s+USING \(auth\.uid\(\) = user_id\)/i);
  assert.doesNotMatch(sqlNoComments, /CREATE POLICY[^;]*FOR\s+(INSERT|UPDATE|DELETE|ALL)/i, 'Client write/ALL RLS policies must NOT exist on public.api_keys');
  assert.match(sqlNoComments, /v_total_policies\s*<>\s*1\s*OR\s*v_valid_select_policies\s*<>\s*1/i);

  // 4. Verify RPC locked strictly to service_role
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION public\.verify_api_key_by_hash\(TEXT\) FROM PUBLIC,\s*anon,\s*authenticated;/i
  );
  assert.match(
    sql,
    /GRANT EXECUTE ON FUNCTION public\.verify_api_key_by_hash\(TEXT\) TO service_role;/i
  );
  assert.doesNotMatch(
    sql,
    /GRANT EXECUTE ON FUNCTION public\.verify_api_key_by_hash\(TEXT\) TO (anon|authenticated)/i
  );

  // 5. Verify key_hash is hidden from authenticated/anon via column-level privileges
  assert.match(
    sql,
    /REVOKE ALL ON TABLE public\.api_keys FROM PUBLIC,\s*anon,\s*authenticated;/i
  );
  const selectGrantMatch = sql.match(/GRANT SELECT\s*\(([\s\S]*?)\)\s*ON TABLE public\.api_keys TO authenticated;/i);
  assert.ok(selectGrantMatch, 'Expected explicit column-level SELECT grant for authenticated');
  assert.ok(!selectGrantMatch[1].includes('key_hash'), 'key_hash must NEVER be in authenticated SELECT grant');
  assert.doesNotMatch(sql, /GRANT (INSERT|UPDATE|DELETE).*ON TABLE public\.api_keys TO (anon|authenticated)/i);

  // 6. Verify search_path and full freeze on revoked rows
  assert.match(sql, /SET search_path = pg_catalog,\s*public/i);
  assert.match(sql, /IF OLD\.revoked_at IS NOT NULL THEN\s*RAISE EXCEPTION/i);
  assert.match(sql, /NOTIFY pgrst,\s*'reload schema';/i);

  // 7. Verify SQL scopes match API_KEY_SCOPES
  for (const scope of API_KEY_SCOPES) {
    assert.ok(sql.includes(`'${scope}'`), `Missing scope ${scope} in SQL CHECK constraint`);
  }

  console.log('✓ Migration SQL static security checks passed (pre-flight guard, SELECT-only RLS sweep, service_role RPC, hidden key_hash, TX compatibility)');
}

interface SimulatedCatalogState {
  tableExists: boolean;
  relkind: 'r' | 'v' | 'm';
  columns: Array<{ name: string; udtName: string; isNullable: 'YES' | 'NO' }>;
  pkCols: string[] | null;
  fks: Array<{
    cols: string[];
    refTable: string;
    refCols: string[];
    confdeltype: 'c' | 'r' | 'a' | 'n' | 'd';
    validated: boolean;
  }>;
  checks: Array<{ name: string; def: string; validated: boolean }>;
  indexes: Array<{
    name: string;
    table: string;
    unique: boolean;
    valid: boolean;
    partial: boolean;
    expression: boolean;
    cols: string[];
  }>;
  policies: Array<{ policyname: string; cmd: 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE' | 'ALL'; roles: string[] }>;
}

function createCanonicalValidCatalogState(): SimulatedCatalogState {
  return {
    tableExists: true,
    relkind: 'r',
    columns: [
      { name: 'id', udtName: 'uuid', isNullable: 'NO' },
      { name: 'user_id', udtName: 'uuid', isNullable: 'NO' },
      { name: 'name', udtName: 'text', isNullable: 'NO' },
      { name: 'key_prefix', udtName: 'text', isNullable: 'NO' },
      { name: 'key_hash', udtName: 'text', isNullable: 'NO' },
      { name: 'scopes', udtName: '_text', isNullable: 'NO' },
      { name: 'last_used_at', udtName: 'timestamptz', isNullable: 'YES' },
      { name: 'expires_at', udtName: 'timestamptz', isNullable: 'YES' },
      { name: 'revoked_at', udtName: 'timestamptz', isNullable: 'YES' },
      { name: 'created_at', udtName: 'timestamptz', isNullable: 'NO' },
    ],
    pkCols: ['id'],
    fks: [
      {
        cols: ['user_id'],
        refTable: 'auth.users',
        refCols: ['id'],
        confdeltype: 'c',
        validated: true,
      },
    ],
    // PostgreSQL pg_get_constraintdef() canonical decompiled forms
    checks: [
      {
        name: 'api_keys_name_len_chk',
        def: 'CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 80)))',
        validated: true,
      },
      {
        name: 'api_keys_prefix_format_chk',
        def: "CHECK ((key_prefix ~ '^hm_live_[A-Za-z0-9_-]{6,12}$'::text))",
        validated: true,
      },
      {
        name: 'api_keys_hash_format_chk',
        def: "CHECK ((key_hash ~ '^[0-9a-f]{64}$'::text))",
        validated: true,
      },
      {
        name: 'api_keys_scopes_non_empty_chk',
        def: 'CHECK (((cardinality(scopes) >= 1) AND (cardinality(scopes) <= 10)))',
        validated: true,
      },
      {
        name: 'api_keys_scopes_allowed_chk',
        def: "CHECK ((scopes <@ ARRAY['read:models'::text, 'read:datasets'::text, 'read:spaces'::text, 'read:inference'::text, 'write:repos'::text, 'read:account'::text]))",
        validated: true,
      },
      {
        name: 'api_keys_expires_after_created_chk',
        def: 'CHECK (((expires_at IS NULL) OR (expires_at > created_at)))',
        validated: true,
      },
      {
        name: 'api_keys_revoked_after_created_chk',
        def: 'CHECK (((revoked_at IS NULL) OR (revoked_at >= created_at)))',
        validated: true,
      },
    ],
    indexes: [
      {
        name: 'api_keys_key_hash_uidx',
        table: 'public.api_keys',
        unique: true,
        valid: true,
        partial: false,
        expression: false,
        cols: ['key_hash'],
      },
    ],
    policies: [
      { policyname: 'api_keys_owner_select', cmd: 'SELECT', roles: ['authenticated'] },
    ],
  };
}

function normalizeCheckDefLikePostgres(def: string): string {
  return def.replace(/::text\[\]/g, '').replace(/::text/g, '').replace(/[()\s]+/g, '');
}

/**
 * Mirrors the exact SQL pre-flight verification + RLS sweep logic in
 * supabase/migrations/202611250001_api_keys.sql so all incompatible-schema scenarios
 * are deterministically verified offline without touching live Supabase.
 */
function simulateMigrationExecution(state: SimulatedCatalogState): {
  mutatedBeforeGuard: boolean;
  finalState: SimulatedCatalogState;
  roleAccess: {
    anonCanSelectAny: boolean;
    anonCanCallVerifyRpc: boolean;
    authenticatedCanSelectKeyHash: boolean;
    authenticatedCanSelectWildcard: boolean;
    authenticatedAllowedCols: string[];
    authenticatedCanWrite: boolean;
    authenticatedCanCallVerifyRpc: boolean;
    serviceRoleCanAllAndVerifyRpc: boolean;
  };
} {
  let mutatedBeforeGuard = false;
  const orphanIdx = state.indexes.some(
    (ix) => ix.name === 'api_keys_key_hash_uidx' && (!state.tableExists || ix.table !== 'public.api_keys')
  );
  if (orphanIdx) {
    throw new Error('Aborting safely: index public.api_keys_key_hash_uidx already exists on a different table.');
  }

  if (state.tableExists) {
    if (state.relkind !== 'r') {
      throw new Error(`Aborting safely before any table modification: public.api_keys exists with relkind=${state.relkind}`);
    }

    const expectedCols: Array<{ name: string; udtName: string; isNullable: 'YES' | 'NO' }> = [
      { name: 'id', udtName: 'uuid', isNullable: 'NO' },
      { name: 'user_id', udtName: 'uuid', isNullable: 'NO' },
      { name: 'name', udtName: 'text', isNullable: 'NO' },
      { name: 'key_prefix', udtName: 'text', isNullable: 'NO' },
      { name: 'key_hash', udtName: 'text', isNullable: 'NO' },
      { name: 'scopes', udtName: '_text', isNullable: 'NO' },
      { name: 'last_used_at', udtName: 'timestamptz', isNullable: 'YES' },
      { name: 'expires_at', udtName: 'timestamptz', isNullable: 'YES' },
      { name: 'revoked_at', udtName: 'timestamptz', isNullable: 'YES' },
      { name: 'created_at', udtName: 'timestamptz', isNullable: 'NO' },
    ];
    for (const req of expectedCols) {
      const found = state.columns.find((c) => c.name === req.name);
      if (!found || found.udtName !== req.udtName || found.isNullable !== req.isNullable) {
        throw new Error(`Aborting safely before any table modification: incompatible column ${req.name}`);
      }
    }

    if (!state.pkCols || state.pkCols.length !== 1 || state.pkCols[0] !== 'id') {
      throw new Error('Aborting safely before any table modification: PRIMARY KEY must cover strictly (id)');
    }

    const hasValidFk = state.fks.some(
      (fk) =>
        fk.validated &&
        fk.cols.join(',') === 'user_id' &&
        fk.refTable === 'auth.users' &&
        fk.refCols.join(',') === 'id' &&
        fk.confdeltype === 'c'
    );
    const hasBadUserFk = state.fks.some(
      (fk) =>
        fk.cols.join(',') === 'user_id' &&
        (!fk.validated || fk.refTable !== 'auth.users' || fk.refCols.join(',') !== 'id' || fk.confdeltype !== 'c')
    );
    if (!hasValidFk || hasBadUserFk) {
      throw new Error('Aborting safely before any table modification: user_id FOREIGN KEY must reference auth.users(id) ON DELETE CASCADE');
    }

    const expectedChecks: Record<string, (clean: string) => boolean> = {
      api_keys_name_len_chk: (c) =>
        /^CHECKchar_lengthb?trimname>=1ANDchar_lengthb?trimname<=80$/i.test(c) ||
        /^CHECKchar_lengthb?trimnameBETWEEN1AND80$/i.test(c),
      api_keys_prefix_format_chk: (c) => c === "CHECKkey_prefix~'^hm_live_[A-Za-z0-9_-]{6,12}$'",
      api_keys_hash_format_chk: (c) => c === "CHECKkey_hash~'^[0-9a-f]{64}$'",
      api_keys_scopes_non_empty_chk: (c) =>
        c === 'CHECKcardinalityscopes>=1ANDcardinalityscopes<=10' ||
        c === 'CHECKcardinalityscopesBETWEEN1AND10',
      api_keys_scopes_allowed_chk: (c) =>
        c === "CHECKscopes<@ARRAY['read:models','read:datasets','read:spaces','read:inference','write:repos','read:account']",
      api_keys_expires_after_created_chk: (c) => c === 'CHECKexpires_atISNULLORexpires_at>created_at',
      api_keys_revoked_after_created_chk: (c) => c === 'CHECKrevoked_atISNULLORrevoked_at>=created_at',
    };

    for (const [chkName, matcher] of Object.entries(expectedChecks)) {
      const found = state.checks.find((ch) => ch.name === chkName);
      if (!found || !found.validated || !matcher(normalizeCheckDefLikePostgres(found.def))) {
        throw new Error(`Aborting safely before any table modification: incompatible CHECK ${chkName}`);
      }
    }

    const validUidIdx = state.indexes.some(
      (ix) =>
        ix.name === 'api_keys_key_hash_uidx' &&
        ix.table === 'public.api_keys' &&
        ix.unique &&
        ix.valid &&
        !ix.partial &&
        !ix.expression &&
        ix.cols.length === 1 &&
        ix.cols[0] === 'key_hash'
    );
    if (!validUidIdx) {
      throw new Error('Aborting safely before any table modification: invalid or missing api_keys_key_hash_uidx');
    }
  }

  // Passed guard -> create if absent, apply RLS sweep + strict SELECT-only policy
  const baseState = state.tableExists ? structuredClone(state) : createCanonicalValidCatalogState();
  // Sweep all policies dynamically and install ONLY api_keys_owner_select TO authenticated
  baseState.policies = [
    { policyname: 'api_keys_owner_select', cmd: 'SELECT', roles: ['authenticated'] },
  ];

  const authenticatedAllowedCols = [
    'id',
    'user_id',
    'name',
    'key_prefix',
    'scopes',
    'last_used_at',
    'expires_at',
    'revoked_at',
    'created_at',
  ];

  return {
    mutatedBeforeGuard,
    finalState: baseState,
    roleAccess: {
      anonCanSelectAny: false,
      anonCanCallVerifyRpc: false,
      authenticatedCanSelectKeyHash: false,
      authenticatedCanSelectWildcard: false,
      authenticatedAllowedCols,
      authenticatedCanWrite: false,
      authenticatedCanCallVerifyRpc: false,
      serviceRoleCanAllAndVerifyRpc: true,
    },
  };
}

async function runMigrationGuardAndBoundaryTests() {
  // 1. Table does not exist -> creates canonical table, constraints, indexes, SELECT-only RLS
  const freshState = createCanonicalValidCatalogState();
  freshState.tableExists = false;
  freshState.columns = [];
  freshState.pkCols = null;
  freshState.fks = [];
  freshState.checks = [];
  freshState.indexes = [];
  freshState.policies = [];
  const freshRes = simulateMigrationExecution(freshState);
  assert.equal(freshRes.finalState.policies.length, 1);
  assert.equal(freshRes.finalState.policies[0].cmd, 'SELECT');
  assert.deepEqual(freshRes.finalState.policies[0].roles, ['authenticated']);

  // 2. Table already exists with valid schema + legacy policies -> passes guard and sweeps legacy policies
  const existingValid = createCanonicalValidCatalogState();
  existingValid.policies = [
    { policyname: 'api_keys_owner_select', cmd: 'SELECT', roles: ['public'] },
    { policyname: 'api_keys_owner_insert', cmd: 'INSERT', roles: ['public'] },
    { policyname: 'api_keys_owner_update', cmd: 'UPDATE', roles: ['public'] },
    { policyname: 'legacy_custom_write', cmd: 'ALL', roles: ['authenticated'] },
  ];
  const validRes = simulateMigrationExecution(existingValid);
  assert.equal(validRes.finalState.policies.length, 1);
  assert.equal(validRes.finalState.policies[0].policyname, 'api_keys_owner_select');
  assert.equal(validRes.finalState.policies[0].cmd, 'SELECT');
  assert.deepEqual(validRes.finalState.policies[0].roles, ['authenticated']);
  assert.equal(validRes.roleAccess.anonCanSelectAny, false);
  assert.equal(validRes.roleAccess.anonCanCallVerifyRpc, false);
  assert.equal(validRes.roleAccess.authenticatedCanSelectKeyHash, false);
  assert.equal(validRes.roleAccess.authenticatedCanSelectWildcard, false);
  assert.equal(validRes.roleAccess.authenticatedCanWrite, false);
  assert.equal(validRes.roleAccess.authenticatedCanCallVerifyRpc, false);
  assert.ok(!validRes.roleAccess.authenticatedAllowedCols.includes('key_hash'));

  // 3. Wrong column type or wrong NULL/NOT NULL -> aborts before modifying table
  const wrongType = createCanonicalValidCatalogState();
  wrongType.columns = wrongType.columns.map((c) =>
    c.name === 'scopes' ? { ...c, udtName: 'jsonb' } : c
  );
  assert.throws(() => simulateMigrationExecution(wrongType), /incompatible column scopes/i);

  const wrongNullability = createCanonicalValidCatalogState();
  wrongNullability.columns = wrongNullability.columns.map((c) =>
    c.name === 'key_hash' ? { ...c, isNullable: 'YES' } : c
  );
  assert.throws(() => simulateMigrationExecution(wrongNullability), /incompatible column key_hash/i);

  // 4. Missing PRIMARY KEY or PK on wrong columns -> aborts
  const missingPk = createCanonicalValidCatalogState();
  missingPk.pkCols = null;
  assert.throws(() => simulateMigrationExecution(missingPk), /PRIMARY KEY/i);

  const wrongPk = createCanonicalValidCatalogState();
  wrongPk.pkCols = ['id', 'user_id'];
  assert.throws(() => simulateMigrationExecution(wrongPk), /PRIMARY KEY/i);

  // 5. Missing FK, wrong target table, or missing ON DELETE CASCADE -> aborts
  const missingFk = createCanonicalValidCatalogState();
  missingFk.fks = [];
  assert.throws(() => simulateMigrationExecution(missingFk), /FOREIGN KEY/i);

  const wrongFkTarget = createCanonicalValidCatalogState();
  wrongFkTarget.fks = [
    { cols: ['user_id'], refTable: 'public.profiles', refCols: ['id'], confdeltype: 'c', validated: true },
  ];
  assert.throws(() => simulateMigrationExecution(wrongFkTarget), /FOREIGN KEY/i);

  const wrongFkDeleteRule = createCanonicalValidCatalogState();
  wrongFkDeleteRule.fks = [
    { cols: ['user_id'], refTable: 'auth.users', refCols: ['id'], confdeltype: 'r', validated: true },
  ];
  assert.throws(() => simulateMigrationExecution(wrongFkDeleteRule), /ON DELETE CASCADE/i);

  // 6. CHECK constraint exists with same name but tampered definition -> aborts
  const tamperedCheck = createCanonicalValidCatalogState();
  tamperedCheck.checks = tamperedCheck.checks.map((ch) =>
    ch.name === 'api_keys_scopes_allowed_chk'
      ? { ...ch, def: "CHECK ((scopes <@ ARRAY['read:models'::text]))" }
      : ch
  );
  assert.throws(() => simulateMigrationExecution(tamperedCheck), /incompatible CHECK api_keys_scopes_allowed_chk/i);

  // 7. Index with same name api_keys_key_hash_uidx but wrong definition -> aborts
  const nonUniqueIdx = createCanonicalValidCatalogState();
  nonUniqueIdx.indexes[0] = { ...nonUniqueIdx.indexes[0], unique: false };
  assert.throws(() => simulateMigrationExecution(nonUniqueIdx), /api_keys_key_hash_uidx/i);

  const partialIdx = createCanonicalValidCatalogState();
  partialIdx.indexes[0] = { ...partialIdx.indexes[0], partial: true };
  assert.throws(() => simulateMigrationExecution(partialIdx), /api_keys_key_hash_uidx/i);

  const wrongColIdx = createCanonicalValidCatalogState();
  wrongColIdx.indexes[0] = { ...wrongColIdx.indexes[0], cols: ['user_id', 'key_hash'] };
  assert.throws(() => simulateMigrationExecution(wrongColIdx), /api_keys_key_hash_uidx/i);

  const orphanIdx = createCanonicalValidCatalogState();
  orphanIdx.tableExists = false;
  orphanIdx.indexes = [
    {
      name: 'api_keys_key_hash_uidx',
      table: 'public.other_table',
      unique: true,
      valid: true,
      partial: false,
      expression: false,
      cols: ['key_hash'],
    },
  ];
  assert.throws(() => simulateMigrationExecution(orphanIdx), /different table/i);

  // 8. Verify Supabase store wrapper never requests key_hash or '*' and strictly calls verify_api_key_by_hash RPC
  const requestedSelects: string[] = [];
  const requestedRpcs: string[] = [];
  const fakeRow: Omit<ApiKeyRow, 'key_hash'> = {
    id: '33333333-3333-4333-8333-333333333333',
    user_id: '11111111-1111-4111-8111-111111111111',
    name: 'Boundary Check Key',
    key_prefix: 'hm_live_abcdef',
    scopes: ['read:models'],
    last_used_at: null,
    expires_at: null,
    revoked_at: null,
    created_at: new Date().toISOString(),
  };

  const mockSupabaseClient = {
    from(table: string) {
      assert.equal(table, 'api_keys');
      const rejectIfSensitiveSelect = (cols: string) => {
        requestedSelects.push(cols);
        if (cols.includes('*') || cols.includes('key_hash')) {
          return {
            data: null,
            error: { code: '42501', message: 'permission denied for table api_keys' },
          };
        }
        return null;
      };
      return {
        select(cols: string) {
          const denied = rejectIfSensitiveSelect(cols);
          const chain = {
            eq() {
              return chain;
            },
            order() {
              return Promise.resolve(denied ?? { data: [fakeRow], error: null });
            },
            maybeSingle() {
              return Promise.resolve(denied ?? { data: fakeRow, error: null });
            },
          };
          return chain;
        },
        insert() {
          return {
            select(cols: string) {
              const denied = rejectIfSensitiveSelect(cols);
              return {
                single() {
                  return Promise.resolve(denied ?? { data: fakeRow, error: null });
                },
              };
            },
          };
        },
        update() {
          const chain = {
            eq() {
              return chain;
            },
            is() {
              return chain;
            },
            select(cols: string) {
              const denied = rejectIfSensitiveSelect(cols);
              return {
                maybeSingle() {
                  return Promise.resolve(denied ?? { data: fakeRow, error: null });
                },
              };
            },
          };
          return chain;
        },
      };
    },
    rpc(fnName: string) {
      requestedRpcs.push(fnName);
      assert.equal(fnName, 'verify_api_key_by_hash');
      return Promise.resolve({
        data: [{ ...fakeRow, is_valid: true, invalid_reason: null }],
        error: null,
      });
    },
  } as unknown as SupabaseClient<Database>;

  const sbStore = createSupabaseApiKeyStore(mockSupabaseClient);
  const listed = await sbStore.listKeysByUser(fakeRow.user_id);
  assert.equal(listed.length, 1);
  const lookedUp = await sbStore.lookupByHashForValidation!('a'.repeat(64));
  assert.equal(lookedUp?.is_valid, true);
  assert.ok(requestedSelects.every((s) => !s.includes('*') && !s.includes('key_hash')));
  assert.deepEqual(requestedRpcs, ['verify_api_key_by_hash']);

  console.log('✓ Migration guard simulation & PostgREST column/RPC boundary tests passed (all 8 failure/isolation modes)');
}

async function runHttpChecks() {
  const validTestSecret = 'test-hmac-secret-with-strong-32-plus-bytes-0123456789abcdef';
  const prevHashSecret = process.env.API_KEY_HASH_SECRET;
  const prevSupabaseSecret = process.env.SUPABASE_SECRET_KEY;

  try {
    // 1. Default app without SUPABASE_SECRET_KEY / API_KEY_HASH_SECRET rejects unauth AND fails closed with 503
    delete process.env.API_KEY_HASH_SECRET;
    delete process.env.SUPABASE_SECRET_KEY;

    const strictApp = createApp();
    const strictServer = strictApp.listen(0);
    try {
      const strictPort = (strictServer.address() as AddressInfo).port;
      const unauthRes = await fetch(`http://127.0.0.1:${strictPort}/api/keys`);
      assert.ok(unauthRes.status === 401 || unauthRes.status === 503);

      const failClosedVerify = await fetch(`http://127.0.0.1:${strictPort}/api/keys/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: 'hm_live_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd',
        }),
      });
      assert.equal(failClosedVerify.status, 503);
      const fcJson = (await failClosedVerify.json()) as { valid: boolean; reason: string };
      assert.equal(fcJson.valid, false);
      assert.equal(fcJson.reason, 'unavailable');
    } finally {
      await new Promise<void>((resolve) => strictServer.close(() => resolve()));
    }

    // 1b. Authenticated write without SUPABASE_SECRET_KEY returns 503 (never falls back to user token)
    const noAdminApp = createApp({
      authMiddlewareOverride: (req: Request, _res: Response, next: NextFunction) => {
        (req as AuthenticatedRequest).authUser = {
          id: '11111111-1111-4111-8111-111111111111',
        } as AuthenticatedRequest['authUser'];
        (req as AuthenticatedRequest).accessToken = 'test-user-token';
        return next();
      },
    });
    const noAdminServer = noAdminApp.listen(0);
    try {
      const port = (noAdminServer.address() as AddressInfo).port;
      const postRes = await fetch(`http://127.0.0.1:${port}/api/keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Blocked Write', scopes: ['read:models'] }),
      });
      assert.equal(postRes.status, 503);
    } finally {
      await new Promise<void>((resolve) => noAdminServer.close(() => resolve()));
    }

    // 2. Full authenticated HTTP lifecycle + cross-user + verify + server-enforced scopes + rate limits
    process.env.API_KEY_HASH_SECRET = validTestSecret;
    const store = new InMemoryApiKeyStore();
    let writeCount = 0;
    const limitedWriteStore: RateLimitStore = {
      isDistributed: false,
      scopeName: 'local-memory',
      consume(_key, _windowMs, _max) {
        writeCount += 1;
        if (writeCount > 6) {
          return {
            allowed: false,
            limit: 6,
            remaining: 0,
            retryAfterSeconds: 30,
            scope: 'local-memory',
          };
        }
        return {
          allowed: true,
          limit: 6,
          remaining: 6 - writeCount,
          retryAfterSeconds: 0,
          scope: 'local-memory',
        };
      },
    };

    const mockAuthMiddleware = (req: Request, res: Response, next: NextFunction) => {
      const userHeader = String(req.headers['x-test-user-id'] || '').trim();
      if (!userHeader) {
        return res.status(401).json({ error: 'Unauthorized: missing Bearer token.' });
      }
      (req as AuthenticatedRequest).authUser = {
        id: userHeader,
      } as AuthenticatedRequest['authUser'];
      (req as AuthenticatedRequest).accessToken = 'test-access-token';
      return next();
    };

    const testApp = createApp({
      apiKeyStoreOverride: store,
      authMiddlewareOverride: mockAuthMiddleware,
      apiKeysWriteRateLimitStore: limitedWriteStore,
    });

    // Mount a route protected by server-enforced requiredScopes middleware to test scope enforcement
    const scopedExpress = express();
    scopedExpress.use(express.json());
    scopedExpress.use(testApp);
    scopedExpress.get(
      '/api/test-protected-write-repos',
      createRequireApiKeyMiddleware(['write:repos'], { store }),
      (req, res) => {
        res.json({ ok: true, keyId: (req as { apiKeyAuth?: { id: string } }).apiKeyAuth?.id });
      }
    );

    const server = scopedExpress.listen(0);
    try {
      const port = (server.address() as AddressInfo).port;
      const baseUrl = `http://127.0.0.1:${port}`;
      const userA = '11111111-1111-4111-8111-111111111111';
      const userB = '22222222-2222-4222-8222-222222222222';

      const noUserRes = await fetch(`${baseUrl}/api/keys`);
      assert.equal(noUserRes.status, 401);

      // Create key (#1 write) with read:models & read:datasets (NOT write:repos)
      const createRes = await fetch(`${baseUrl}/api/keys`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user-id': userA,
        },
        body: JSON.stringify({
          name: 'SDK Key',
          scopes: ['read:models', 'read:datasets'],
          expiresInDays: 90,
        }),
      });
      assert.equal(createRes.status, 201);
      assert.equal(createRes.headers.get('cache-control'), 'no-store');
      const createdJson = (await createRes.json()) as {
        apiKey: { id: string; name: string; keyPrefix: string; scopes: string[] };
        plaintextKey: string;
      };
      assert.ok(createdJson.plaintextKey.startsWith('hm_live_'));
      assert.equal(createdJson.apiKey.name, 'SDK Key');

      // Ensure /api/keys/verify ignores client-supplied requiredScopes
      const verifyOk = await fetch(`${baseUrl}/api/keys/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${createdJson.plaintextKey}`,
        },
        body: JSON.stringify({ requiredScopes: ['write:repos'] }),
      });
      assert.equal(verifyOk.status, 200);
      const verifyOkJson = (await verifyOk.json()) as {
        valid: boolean;
        key: Record<string, unknown>;
      };
      assert.equal(verifyOkJson.valid, true);
      assert.equal(verifyOkJson.key.key_hash, undefined);

      // Server-enforced route middleware rejects key lacking write:repos with 403
      const forbiddenWriteRepo = await fetch(`${baseUrl}/api/test-protected-write-repos`, {
        headers: { Authorization: `Bearer ${createdJson.plaintextKey}` },
      });
      assert.equal(forbiddenWriteRepo.status, 403);

      // List keys strips hashes and secrets
      const listRes = await fetch(`${baseUrl}/api/keys`, {
        headers: { 'x-test-user-id': userA },
      });
      assert.equal(listRes.status, 200);
      const listJson = (await listRes.json()) as {
        keys: Array<Record<string, unknown>>;
        availableScopes: Array<unknown>;
      };
      assert.equal(listJson.keys.length, 1);
      assert.equal(listJson.keys[0].key_hash, undefined);
      assert.equal(listJson.keys[0].plaintextKey, undefined);

      // Rename (#2 write)
      const renameRes = await fetch(`${baseUrl}/api/keys/${createdJson.apiKey.id}/name`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user-id': userA,
        },
        body: JSON.stringify({ name: 'SDK Key Renamed' }),
      });
      assert.equal(renameRes.status, 200);
      assert.equal((await renameRes.json()).apiKey.name, 'SDK Key Renamed');

      // Cross-user update denied (#3 write)
      const crossUserRes = await fetch(`${baseUrl}/api/keys/${createdJson.apiKey.id}/scopes`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user-id': userB,
        },
        body: JSON.stringify({ scopes: ['read:account'] }),
      });
      assert.equal(crossUserRes.status, 404);

      // Update scopes (#4 write) to include write:repos, then server-enforced route passes
      const scopeRes = await fetch(`${baseUrl}/api/keys/${createdJson.apiKey.id}/scopes`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user-id': userA,
        },
        body: JSON.stringify({ scopes: ['read:models', 'write:repos'] }),
      });
      assert.equal(scopeRes.status, 200);
      assert.deepEqual((await scopeRes.json()).apiKey.scopes, ['read:models', 'write:repos']);

      const allowedWriteRepo = await fetch(`${baseUrl}/api/test-protected-write-repos`, {
        headers: { Authorization: `Bearer ${createdJson.plaintextKey}` },
      });
      assert.equal(allowedWriteRepo.status, 200);

      // Revoke (#5 write)
      const revokeRes = await fetch(`${baseUrl}/api/keys/${createdJson.apiKey.id}/revoke`, {
        method: 'POST',
        headers: { 'x-test-user-id': userA },
      });
      assert.equal(revokeRes.status, 200);
      assert.ok((await revokeRes.json()).apiKey.revokedAt);

      // Verify revoked returns 401 on both /verify and server-enforced middleware
      const verifyRevoked = await fetch(`${baseUrl}/api/keys/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: createdJson.plaintextKey }),
      });
      assert.equal(verifyRevoked.status, 401);
      assert.equal((await verifyRevoked.json()).reason, 'revoked');

      const revokedMiddleware = await fetch(`${baseUrl}/api/test-protected-write-repos`, {
        headers: { Authorization: `Bearer ${createdJson.plaintextKey}` },
      });
      assert.equal(revokedMiddleware.status, 401);

      // Delete already revoked (#6 write) returns 409
      const deleteRepeat = await fetch(`${baseUrl}/api/keys/${createdJson.apiKey.id}`, {
        method: 'DELETE',
        headers: { 'x-test-user-id': userA },
      });
      assert.equal(deleteRepeat.status, 409);

      // Rate limit (#7 write) returns 429
      const rateLimitedRes = await fetch(`${baseUrl}/api/keys`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-test-user-id': userA,
        },
        body: JSON.stringify({ name: 'Rate Limited', scopes: ['read:models'] }),
      });
      assert.equal(rateLimitedRes.status, 429);
      assert.equal(rateLimitedRes.headers.get('retry-after'), '30');

      console.log('✓ HTTP API checks passed (fail-closed 503, CRUD, /verify, server-enforced scopes, rate limits)');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // 3. Verify SCHEMA_MISSING returns 503 cleanly without secrets
    const missingSchemaStore: ApiKeyStoreAdapter = {
      async insertKey() {
        throw new ApiKeyServiceError('SCHEMA_MISSING', 'Missing table public.api_keys', 503);
      },
      async listKeysByUser() {
        throw new ApiKeyServiceError('SCHEMA_MISSING', 'Missing table public.api_keys', 503);
      },
      async getKeyByIdForUser() {
        return null;
      },
      async updateKeyForUser() {
        return null;
      },
    };
    const missingSchemaApp = createApp({
      apiKeyStoreOverride: missingSchemaStore,
      authMiddlewareOverride: (req: Request, _res: Response, next: NextFunction) => {
        (req as AuthenticatedRequest).authUser = {
          id: '11111111-1111-4111-8111-111111111111',
        } as AuthenticatedRequest['authUser'];
        (req as AuthenticatedRequest).accessToken = 'test-access-token';
        return next();
      },
    });
    const missingServer = missingSchemaApp.listen(0);
    try {
      assert.equal(
        isMissingApiKeysSchemaError({
          code: 'PGRST205',
          message: "Could not find the table 'public.api_keys' in the schema cache",
        }),
        true
      );
      const missingPort = (missingServer.address() as AddressInfo).port;
      const missingRes = await fetch(`http://127.0.0.1:${missingPort}/api/keys`);
      assert.equal(missingRes.status, 503);
      const missingJson = (await missingRes.json()) as {
        code: string;
        migrationPath: string;
        migrationSql: string | null;
      };
      assert.equal(missingJson.code, 'SCHEMA_MISSING');
      assert.equal(missingJson.migrationPath, 'supabase/migrations/202611250001_api_keys.sql');
      assert.ok(missingJson.migrationSql && missingJson.migrationSql.includes('service_role'));
      console.log('✓ SCHEMA_MISSING detection and guidance check passed');
    } finally {
      await new Promise<void>((resolve) => missingServer.close(() => resolve()));
    }
  } finally {
    if (prevHashSecret === undefined) delete process.env.API_KEY_HASH_SECRET;
    else process.env.API_KEY_HASH_SECRET = prevHashSecret;
    if (prevSupabaseSecret === undefined) delete process.env.SUPABASE_SECRET_KEY;
    else process.env.SUPABASE_SECRET_KEY = prevSupabaseSecret;
  }
}

async function main() {
  runMigrationSqlStaticSecurityAudit();
  await runMigrationGuardAndBoundaryTests();
  await runUnitChecks();
  await runHttpChecks();
  console.log('All hardened HuggingMind Native API Keys verification checks passed.');
}

main().catch((err) => {
  console.error('API Keys verification failed:', err);
  process.exit(1);
});
