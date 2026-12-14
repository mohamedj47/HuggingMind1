-- Phase 9 Security Hardening Migration: Protect public.comments.is_hidden from non-moderator mutations
-- Standalone, idempotent, transaction-safe migration (no hardcoded BEGIN/COMMIT).
-- Preserves existing author comment editing (body / is_edited) and reply workflows while
-- blocking normal users (including comment authors) from setting or clearing comments.is_hidden.

-- 1. Pre-flight check: ensure base comments table and moderation helper exist
DO $preflight$
BEGIN
  IF to_regclass('public.comments') IS NULL THEN
    RAISE EXCEPTION 'Aborting safely: public.comments table does not exist. Apply initial schema migrations first.';
  END IF;

  IF to_regprocedure('public.is_moderator_or_admin()') IS NULL THEN
    RAISE EXCEPTION 'Aborting safely: public.is_moderator_or_admin() does not exist. Apply 202612090001_community_moderation.sql first.';
  END IF;
END;
$preflight$;

-- 2. Ensure comments.is_hidden column exists idempotently
ALTER TABLE public.comments
  ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT false;

-- 3. Guard trigger preventing non-moderators from modifying comments.is_hidden
--    while allowing authors to continue editing comment content (body / is_edited)
--    under existing RLS policies (comments_author_update) and validate_comment_parent_and_edit().
CREATE OR REPLACE FUNCTION public.guard_comment_moderation_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF auth.role() = 'service_role'
     OR current_user IN ('postgres', 'supabase_admin')
     OR public.is_moderator_or_admin() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.is_hidden := false;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.is_hidden IS DISTINCT FROM OLD.is_hidden THEN
    RAISE EXCEPTION 'Only moderators may change comment moderation visibility.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_comment_moderation_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS comments_guard_moderation_columns ON public.comments;
CREATE TRIGGER comments_guard_moderation_columns
  BEFORE INSERT OR UPDATE ON public.comments
  FOR EACH ROW EXECUTE FUNCTION public.guard_comment_moderation_columns();

-- 4. Refresh PostgREST schema cache
NOTIFY pgrst, 'reload schema';
