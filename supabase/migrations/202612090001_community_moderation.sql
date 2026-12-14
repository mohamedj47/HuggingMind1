-- Phase 8 Migration: Community Safety, Content Reporting & Moderation Audit Log
-- Idempotent & additive: preserves existing profiles, repositories, comments, and policies.

-- 1. Role column on public.profiles + anti-privilege-escalation trigger
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'profiles_role_chk'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_role_chk CHECK (role IN ('user', 'moderator', 'admin'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.guard_profile_role_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() = 'service_role' OR current_user IN ('postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.role := 'user';
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'Only server administrators may modify user moderation roles.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_guard_role_mutation ON public.profiles;
CREATE TRIGGER profiles_guard_role_mutation
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_role_mutation();

-- 2. Moderation visibility flags on repositories and comments
ALTER TABLE public.repositories
  ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS moderation_note TEXT;

ALTER TABLE public.comments
  ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT false;

-- 3. Authoritative DB-side moderator helper function
CREATE OR REPLACE FUNCTION public.is_moderator_or_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.role IN ('moderator', 'admin')
  );
$$;

REVOKE ALL ON FUNCTION public.is_moderator_or_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_moderator_or_admin() TO authenticated, service_role;

-- Prevent repository owners from clearing moderator-applied is_hidden/moderation_note
CREATE OR REPLACE FUNCTION public.guard_repository_moderation_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() = 'service_role'
     OR current_user IN ('postgres', 'supabase_admin')
     OR public.is_moderator_or_admin() THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.is_hidden := false;
    NEW.moderation_note := NULL;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND (
    NEW.is_hidden IS DISTINCT FROM OLD.is_hidden
    OR NEW.moderation_note IS DISTINCT FROM OLD.moderation_note
  ) THEN
    RAISE EXCEPTION 'Only moderators may change repository moderation flags.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS repositories_guard_moderation_columns ON public.repositories;
CREATE TRIGGER repositories_guard_moderation_columns
  BEFORE INSERT OR UPDATE ON public.repositories
  FOR EACH ROW EXECUTE FUNCTION public.guard_repository_moderation_columns();

-- 4. content_reports table
CREATE TABLE IF NOT EXISTS public.content_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('repository', 'comment', 'profile')),
  target_id UUID NOT NULL,
  target_label TEXT CHECK (target_label IS NULL OR char_length(target_label) <= 240),
  reason TEXT NOT NULL CHECK (
    reason IN (
      'spam',
      'harassment',
      'malware_or_unsafe_weights',
      'copyright',
      'misinformation',
      'other'
    )
  ),
  details TEXT CHECK (details IS NULL OR char_length(details) <= 1000),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  resolved_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  resolution_note TEXT CHECK (resolution_note IS NULL OR char_length(resolution_note) <= 1000),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS content_reports_status_created_idx
  ON public.content_reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS content_reports_target_idx
  ON public.content_reports (target_type, target_id);
CREATE INDEX IF NOT EXISTS content_reports_reporter_idx
  ON public.content_reports (reporter_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS content_reports_open_reporter_target_uidx
  ON public.content_reports (reporter_id, target_type, target_id)
  WHERE status IN ('open', 'reviewing');

DROP TRIGGER IF EXISTS content_reports_set_updated_at ON public.content_reports;
CREATE TRIGGER content_reports_set_updated_at
  BEFORE UPDATE ON public.content_reports
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.content_reports ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.content_reports FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.content_reports TO authenticated;
GRANT ALL ON TABLE public.content_reports TO service_role;

DROP POLICY IF EXISTS "content_reports_select_own_or_mod" ON public.content_reports;
CREATE POLICY "content_reports_select_own_or_mod"
  ON public.content_reports FOR SELECT
  TO authenticated
  USING (auth.uid() = reporter_id OR public.is_moderator_or_admin());

DROP POLICY IF EXISTS "content_reports_insert_self" ON public.content_reports;
CREATE POLICY "content_reports_insert_self"
  ON public.content_reports FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = reporter_id
    AND status = 'open'
    AND resolved_by IS NULL
    AND resolved_at IS NULL
  );

DROP POLICY IF EXISTS "content_reports_update_mod" ON public.content_reports;
CREATE POLICY "content_reports_update_mod"
  ON public.content_reports FOR UPDATE
  TO authenticated
  USING (public.is_moderator_or_admin())
  WITH CHECK (public.is_moderator_or_admin());

-- 5. moderation_actions audit table
CREATE TABLE IF NOT EXISTS public.moderation_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id UUID REFERENCES public.content_reports(id) ON DELETE SET NULL,
  moderator_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (
    action IN (
      'dismiss',
      'warn',
      'hide_repository',
      'unhide_repository',
      'remove_comment',
      'restore_comment',
      'note'
    )
  ),
  target_type TEXT NOT NULL CHECK (target_type IN ('repository', 'comment', 'profile')),
  target_id UUID NOT NULL,
  reason TEXT CHECK (reason IS NULL OR char_length(reason) <= 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS moderation_actions_created_idx
  ON public.moderation_actions (created_at DESC);
CREATE INDEX IF NOT EXISTS moderation_actions_report_idx
  ON public.moderation_actions (report_id);

ALTER TABLE public.moderation_actions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.moderation_actions FROM PUBLIC, anon;
GRANT SELECT, INSERT ON TABLE public.moderation_actions TO authenticated;
GRANT ALL ON TABLE public.moderation_actions TO service_role;

DROP POLICY IF EXISTS "moderation_actions_select_mod" ON public.moderation_actions;
CREATE POLICY "moderation_actions_select_mod"
  ON public.moderation_actions FOR SELECT
  TO authenticated
  USING (public.is_moderator_or_admin());

DROP POLICY IF EXISTS "moderation_actions_insert_mod" ON public.moderation_actions;
CREATE POLICY "moderation_actions_insert_mod"
  ON public.moderation_actions FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = moderator_id AND public.is_moderator_or_admin());

-- 6. Filter hidden repositories and comments at RLS layer for public readers
DROP POLICY IF EXISTS "repositories_public_or_owner_select" ON public.repositories;
CREATE POLICY "repositories_public_or_owner_select"
  ON public.repositories FOR SELECT
  USING (
    (visibility = 'public' AND COALESCE(is_hidden, false) = false)
    OR auth.uid() = owner_id
    OR public.is_moderator_or_admin()
  );

DROP POLICY IF EXISTS "comments_select_visible_repo" ON public.comments;
CREATE POLICY "comments_select_visible_repo"
  ON public.comments FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM public.repositories r
      WHERE r.id = repository_id
        AND (
          (r.visibility = 'public' AND COALESCE(r.is_hidden, false) = false)
          OR r.owner_id = auth.uid()
          OR public.is_moderator_or_admin()
        )
    )
    AND (
      COALESCE(is_hidden, false) = false
      OR auth.uid() = author_id
      OR public.is_moderator_or_admin()
    )
  );
