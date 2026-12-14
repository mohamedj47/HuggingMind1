-- HuggingMind Native API Keys Management System
-- Hardened, idempotent, transaction-safe migration for public.api_keys:
-- - Strict pre-flight verification before any DDL/DML if public.api_keys already exists
-- - Column-level privileges (key_hash never readable by anon or authenticated)
-- - Owner SELECT-only RLS (all pre-existing policies swept; zero client write policies)
-- - Revocation-freeze trigger and service_role-only verification RPC
--
-- Transaction compatibility:
--   Every statement in this file is transaction-safe (no CONCURRENTLY or non-TX commands).
--   Supabase SQL Editor, Supabase CLI, Management API (/database/migrations), and
--   scripts/supabase-migrate.ts execute it atomically inside a transaction; when running
--   manually via psql, wrap execution with BEGIN / COMMIT (or pass psql --single-transaction).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Pre-flight strict schema guard BEFORE any CREATE TABLE or ALTER TABLE
--    If public.api_keys already exists, validate every column name, exact type, nullability,
--    PRIMARY KEY (id), FOREIGN KEY (user_id -> auth.users(id) ON DELETE CASCADE),
--    validated CHECK constraint definitions, and unique index api_keys_key_hash_uidx(key_hash).
--    Aborts immediately without modifying existing data or schema on any mismatch.
DO $preflight$
DECLARE
  v_table_oid REGCLASS := to_regclass('public.api_keys');
  v_relkind "char";
  v_col_issues TEXT;
  v_pk_cols TEXT[];
  v_has_valid_fk BOOLEAN := false;
  v_bad_fk_count INTEGER := 0;
  v_chk_issues TEXT;
  v_idx_ok BOOLEAN := false;
  v_orphan_idx_exists BOOLEAN := false;
BEGIN
  -- Ensure api_keys_key_hash_uidx does not already belong to a different relation
  SELECT EXISTS (
    SELECT 1
    FROM pg_class ic
    JOIN pg_namespace ins ON ins.oid = ic.relnamespace
    JOIN pg_index ix ON ix.indexrelid = ic.oid
    WHERE ins.nspname = 'public'
      AND ic.relname = 'api_keys_key_hash_uidx'
      AND (v_table_oid IS NULL OR ix.indrelid <> v_table_oid)
  ) INTO v_orphan_idx_exists;

  IF v_orphan_idx_exists THEN
    RAISE EXCEPTION 'Aborting safely: index public.api_keys_key_hash_uidx already exists on a different table.';
  END IF;

  IF v_table_oid IS NULL THEN
    RETURN;
  END IF;

  SELECT c.relkind
  INTO v_relkind
  FROM pg_class c
  WHERE c.oid = v_table_oid;

  IF v_relkind <> 'r' THEN
    RAISE EXCEPTION 'Aborting safely before any table modification: public.api_keys exists with relkind=%, expected ordinary table.', v_relkind;
  END IF;

  -- Verify exact column names, exact PostgreSQL udt_name types, and NULL/NOT NULL flags
  SELECT string_agg(
    CASE
      WHEN c.column_name IS NULL THEN req.col || ' (missing)'
      WHEN c.udt_name <> req.expected_udt THEN
        req.col || ' (type mismatch: expected ' || req.expected_udt || ', found ' || c.udt_name || ')'
      ELSE
        req.col || ' (nullability mismatch: expected is_nullable=' || req.expected_nullable || ', found ' || c.is_nullable || ')'
    END,
    '; ' ORDER BY req.col
  )
  INTO v_col_issues
  FROM (
    VALUES
      ('id', 'uuid', 'NO'),
      ('user_id', 'uuid', 'NO'),
      ('name', 'text', 'NO'),
      ('key_prefix', 'text', 'NO'),
      ('key_hash', 'text', 'NO'),
      ('scopes', '_text', 'NO'),
      ('last_used_at', 'timestamptz', 'YES'),
      ('expires_at', 'timestamptz', 'YES'),
      ('revoked_at', 'timestamptz', 'YES'),
      ('created_at', 'timestamptz', 'NO')
  ) AS req(col, expected_udt, expected_nullable)
  LEFT JOIN information_schema.columns c
    ON c.table_schema = 'public'
   AND c.table_name = 'api_keys'
   AND c.column_name = req.col
  WHERE c.column_name IS NULL
     OR c.udt_name <> req.expected_udt
     OR c.is_nullable <> req.expected_nullable;

  IF v_col_issues IS NOT NULL THEN
    RAISE EXCEPTION 'Aborting safely before any table modification: existing public.api_keys has incompatible column schema: %', v_col_issues;
  END IF;

  -- Verify PRIMARY KEY exists and covers strictly (id)
  SELECT (
    SELECT array_agg(att.attname::text ORDER BY k.ord)
    FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum
  )
  INTO v_pk_cols
  FROM pg_constraint con
  WHERE con.conrelid = v_table_oid
    AND con.contype = 'p'
  LIMIT 1;

  IF v_pk_cols IS DISTINCT FROM ARRAY['id']::text[] THEN
    RAISE EXCEPTION 'Aborting safely before any table modification: existing public.api_keys must have PRIMARY KEY strictly on (id). Found: %',
      COALESCE(array_to_string(v_pk_cols, ', '), 'none');
  END IF;

  -- Verify validated FOREIGN KEY on (user_id) -> auth.users(id) with ON DELETE CASCADE
  SELECT EXISTS (
    SELECT 1
    FROM pg_constraint con
    WHERE con.conrelid = v_table_oid
      AND con.contype = 'f'
      AND con.convalidated = true
      AND con.confrelid = 'auth.users'::regclass
      AND con.confdeltype = 'c'
      AND (
        SELECT array_agg(att.attname::text ORDER BY k.ord)
        FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum
      ) = ARRAY['user_id']::text[]
      AND (
        SELECT array_agg(att.attname::text ORDER BY k.ord)
        FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute att ON att.attrelid = con.confrelid AND att.attnum = k.attnum
      ) = ARRAY['id']::text[]
  ) INTO v_has_valid_fk;

  SELECT COUNT(*)::int
  INTO v_bad_fk_count
  FROM pg_constraint con
  WHERE con.conrelid = v_table_oid
    AND con.contype = 'f'
    AND (
      SELECT array_agg(att.attname::text ORDER BY k.ord)
      FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum
    ) = ARRAY['user_id']::text[]
    AND (
      con.confrelid <> 'auth.users'::regclass
      OR con.confdeltype <> 'c'
      OR NOT con.convalidated
      OR (
        SELECT array_agg(att.attname::text ORDER BY k.ord)
        FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute att ON att.attrelid = con.confrelid AND att.attnum = k.attnum
      ) <> ARRAY['id']::text[]
    );

  IF NOT v_has_valid_fk OR v_bad_fk_count > 0 THEN
    RAISE EXCEPTION 'Aborting safely before any table modification: existing public.api_keys.user_id must have a validated FOREIGN KEY referencing auth.users(id) ON DELETE CASCADE.';
  END IF;

  -- Verify all 7 CHECK constraints exist, are validated, and match required expressions
  SELECT string_agg(issue, '; ' ORDER BY chk_name)
  INTO v_chk_issues
  FROM (
    SELECT
      req.chk_name,
      CASE
        WHEN con.oid IS NULL THEN req.chk_name || ' (missing)'
        WHEN NOT con.convalidated THEN req.chk_name || ' (not validated)'
        WHEN NOT (
          CASE req.chk_name
            WHEN 'api_keys_name_len_chk' THEN
              regexp_replace(replace(replace(pg_get_constraintdef(con.oid), '::text[]', ''), '::text', ''), '[()\s]+', '', 'g')
                ~* '^CHECKchar_lengthb?trimname>=1ANDchar_lengthb?trimname<=80$'
              OR regexp_replace(replace(replace(pg_get_constraintdef(con.oid), '::text[]', ''), '::text', ''), '[()\s]+', '', 'g')
                ~* '^CHECKchar_lengthb?trimnameBETWEEN1AND80$'
            WHEN 'api_keys_prefix_format_chk' THEN
              regexp_replace(replace(replace(pg_get_constraintdef(con.oid), '::text[]', ''), '::text', ''), '[()\s]+', '', 'g')
                = 'CHECKkey_prefix~''^hm_live_[A-Za-z0-9_-]{6,12}$'''
            WHEN 'api_keys_hash_format_chk' THEN
              regexp_replace(replace(replace(pg_get_constraintdef(con.oid), '::text[]', ''), '::text', ''), '[()\s]+', '', 'g')
                = 'CHECKkey_hash~''^[0-9a-f]{64}$'''
            WHEN 'api_keys_scopes_non_empty_chk' THEN
              regexp_replace(replace(replace(pg_get_constraintdef(con.oid), '::text[]', ''), '::text', ''), '[()\s]+', '', 'g')
                IN (
                  'CHECKcardinalityscopes>=1ANDcardinalityscopes<=10',
                  'CHECKcardinalityscopesBETWEEN1AND10'
                )
            WHEN 'api_keys_scopes_allowed_chk' THEN
              regexp_replace(replace(replace(pg_get_constraintdef(con.oid), '::text[]', ''), '::text', ''), '[()\s]+', '', 'g')
                = $chk$CHECKscopes<@ARRAY['read:models','read:datasets','read:spaces','read:inference','write:repos','read:account']$chk$
            WHEN 'api_keys_expires_after_created_chk' THEN
              regexp_replace(replace(replace(pg_get_constraintdef(con.oid), '::text[]', ''), '::text', ''), '[()\s]+', '', 'g')
                = 'CHECKexpires_atISNULLORexpires_at>created_at'
            WHEN 'api_keys_revoked_after_created_chk' THEN
              regexp_replace(replace(replace(pg_get_constraintdef(con.oid), '::text[]', ''), '::text', ''), '[()\s]+', '', 'g')
                = 'CHECKrevoked_atISNULLORrevoked_at>=created_at'
            ELSE false
          END
        ) THEN req.chk_name || ' (incompatible definition: ' || pg_get_constraintdef(con.oid) || ')'
        ELSE NULL
      END AS issue
    FROM (
      VALUES
        ('api_keys_name_len_chk'),
        ('api_keys_prefix_format_chk'),
        ('api_keys_hash_format_chk'),
        ('api_keys_scopes_non_empty_chk'),
        ('api_keys_scopes_allowed_chk'),
        ('api_keys_expires_after_created_chk'),
        ('api_keys_revoked_after_created_chk')
    ) AS req(chk_name)
    LEFT JOIN pg_constraint con
      ON con.conrelid = v_table_oid
     AND con.contype = 'c'
     AND con.conname = req.chk_name
  ) checks
  WHERE issue IS NOT NULL;

  IF v_chk_issues IS NOT NULL THEN
    RAISE EXCEPTION 'Aborting safely before any table modification: existing public.api_keys has missing or incompatible CHECK constraint(s): %', v_chk_issues;
  END IF;

  -- Verify api_keys_key_hash_uidx is unique, valid, non-partial, non-expression, strictly on (key_hash)
  SELECT EXISTS (
    SELECT 1
    FROM pg_class ic
    JOIN pg_namespace ins ON ins.oid = ic.relnamespace
    JOIN pg_index ix ON ix.indexrelid = ic.oid
    WHERE ins.nspname = 'public'
      AND ic.relname = 'api_keys_key_hash_uidx'
      AND ix.indrelid = v_table_oid
      AND ix.indisunique = true
      AND ix.indisvalid = true
      AND ix.indpred IS NULL
      AND ix.indexprs IS NULL
      AND (
        SELECT array_agg(att.attname::text ORDER BY k.ord)
        FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute att ON att.attrelid = ix.indrelid AND att.attnum = k.attnum
      ) = ARRAY['key_hash']::text[]
  ) INTO v_idx_ok;

  IF NOT v_idx_ok THEN
    RAISE EXCEPTION 'Aborting safely before any table modification: existing public.api_keys requires unique, valid, non-partial index public.api_keys_key_hash_uidx strictly on (key_hash).';
  END IF;
END;
$preflight$;

-- 2. Core api_keys table (stores ONLY non-sensitive prefix and HMAC-SHA-256 digest; NEVER raw keys)
CREATE TABLE IF NOT EXISTS public.api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['read:models']::text[],
  last_used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT api_keys_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  CONSTRAINT api_keys_name_len_chk CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  CONSTRAINT api_keys_prefix_format_chk CHECK (key_prefix ~ '^hm_live_[A-Za-z0-9_-]{6,12}$'),
  CONSTRAINT api_keys_hash_format_chk CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT api_keys_scopes_non_empty_chk CHECK (cardinality(scopes) >= 1 AND cardinality(scopes) <= 10),
  CONSTRAINT api_keys_scopes_allowed_chk CHECK (
    scopes <@ ARRAY[
      'read:models',
      'read:datasets',
      'read:spaces',
      'read:inference',
      'write:repos',
      'read:account'
    ]::text[]
  ),
  CONSTRAINT api_keys_expires_after_created_chk CHECK (expires_at IS NULL OR expires_at > created_at),
  CONSTRAINT api_keys_revoked_after_created_chk CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

-- 3. Unique index on key_hash + lookup indexes
CREATE UNIQUE INDEX IF NOT EXISTS api_keys_key_hash_uidx
  ON public.api_keys (key_hash);

CREATE INDEX IF NOT EXISTS api_keys_user_created_idx
  ON public.api_keys (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS api_keys_user_active_idx
  ON public.api_keys (user_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS api_keys_prefix_idx
  ON public.api_keys (key_prefix);

-- 4. Row Level Security: strict owner SELECT-only policy; sweep ALL pre-existing policies
ALTER TABLE public.api_keys ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  v_pol RECORD;
BEGIN
  FOR v_pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'api_keys'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.api_keys;', v_pol.policyname);
  END LOOP;
END;
$$;

CREATE POLICY "api_keys_owner_select"
  ON public.api_keys FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DO $rls_verify$
DECLARE
  v_total_policies INTEGER;
  v_valid_select_policies INTEGER;
BEGIN
  SELECT
    COUNT(*)::int,
    COUNT(*) FILTER (
      WHERE policyname = 'api_keys_owner_select'
        AND cmd = 'SELECT'
        AND roles = ARRAY['authenticated']::name[]
    )::int
  INTO v_total_policies, v_valid_select_policies
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'api_keys';

  IF v_total_policies <> 1 OR v_valid_select_policies <> 1 THEN
    RAISE EXCEPTION 'RLS policy verification failed on public.api_keys: expected strictly 1 owner SELECT policy, found total=% valid_select=%.',
      v_total_policies, v_valid_select_policies;
  END IF;
END;
$rls_verify$;

-- 5. Column-level privileges:
--    - Never allow anon or authenticated to read key_hash (even for their own rows)
--    - Never allow direct PostgREST INSERT/UPDATE/DELETE from browser clients; all mutations flow through Backend (service_role)
REVOKE ALL ON TABLE public.api_keys FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  user_id,
  name,
  key_prefix,
  scopes,
  last_used_at,
  expires_at,
  revoked_at,
  created_at
) ON TABLE public.api_keys TO authenticated;
GRANT ALL ON TABLE public.api_keys TO service_role;

-- 6. Guard immutable columns and freeze ALL updates once revoked
CREATE OR REPLACE FUNCTION public.guard_api_keys_mutations()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.name := trim(NEW.name);

  IF TG_OP = 'UPDATE' THEN
    IF OLD.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'A revoked API key cannot be modified, reactivated, or un-revoked.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.key_hash IS DISTINCT FROM OLD.key_hash
       OR NEW.key_prefix IS DISTINCT FROM OLD.key_prefix
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Cannot modify id, user_id, key_hash, key_prefix, or created_at on an existing API key.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_api_keys_mutations() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS api_keys_guard_mutations ON public.api_keys;
CREATE TRIGGER api_keys_guard_mutations
  BEFORE INSERT OR UPDATE ON public.api_keys
  FOR EACH ROW EXECUTE FUNCTION public.guard_api_keys_mutations();

-- 7. Server-only hash verification RPC (service_role ONLY; never exposed to anon or authenticated)
DROP FUNCTION IF EXISTS public.verify_api_key_by_hash(TEXT);
CREATE OR REPLACE FUNCTION public.verify_api_key_by_hash(p_key_hash TEXT)
RETURNS TABLE (
  id UUID,
  user_id UUID,
  name TEXT,
  key_prefix TEXT,
  scopes TEXT[],
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  is_valid BOOLEAN,
  invalid_reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_row public.api_keys%ROWTYPE;
  v_now TIMESTAMPTZ := timezone('utc', now());
BEGIN
  IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;

  SELECT *
  INTO v_row
  FROM public.api_keys k
  WHERE k.key_hash = p_key_hash
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_row.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT
      v_row.id,
      v_row.user_id,
      v_row.name,
      v_row.key_prefix,
      v_row.scopes,
      v_row.expires_at,
      v_row.revoked_at,
      v_row.last_used_at,
      v_row.created_at,
      false,
      'revoked'::TEXT;
    RETURN;
  END IF;

  IF v_row.expires_at IS NOT NULL AND v_row.expires_at <= v_now THEN
    RETURN QUERY SELECT
      v_row.id,
      v_row.user_id,
      v_row.name,
      v_row.key_prefix,
      v_row.scopes,
      v_row.expires_at,
      v_row.revoked_at,
      v_row.last_used_at,
      v_row.created_at,
      false,
      'expired'::TEXT;
    RETURN;
  END IF;

  RETURN QUERY SELECT
    v_row.id,
    v_row.user_id,
    v_row.name,
    v_row.key_prefix,
    v_row.scopes,
    v_row.expires_at,
    v_row.revoked_at,
    v_row.last_used_at,
    v_row.created_at,
    true,
    NULL::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_api_key_by_hash(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_api_key_by_hash(TEXT) TO service_role;

-- Refresh PostgREST schema cache immediately after applying this migration
NOTIFY pgrst, 'reload schema';
