-- Phase 3.5A Migration 0008: Social Interaction Hardening (Likes, Nested Comments, Bookmarks)
-- Additive & idempotent only — preserves all existing tables, rows, triggers, Auth, and RLS policies.

-- 1. Performance indexes for nested comment replies and repository-scoped likes
CREATE INDEX IF NOT EXISTS comments_parent_created_idx
  ON public.comments (parent_id, created_at ASC)
  WHERE parent_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS likes_repo_target_idx
  ON public.likes (repository_id)
  WHERE repository_id IS NOT NULL;

-- 2. Normalize repository_id on repository likes so FK & cascade always hold
CREATE OR REPLACE FUNCTION public.normalize_repository_like_row()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.target_type = 'repository' THEN
    IF NEW.repository_id IS NOT NULL AND NEW.repository_id <> NEW.target_id THEN
      RAISE EXCEPTION 'likes.repository_id must match likes.target_id for repository likes.'
        USING ERRCODE = '22023';
    END IF;
    NEW.repository_id := NEW.target_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS likes_normalize_repo_row ON public.likes;
CREATE TRIGGER likes_normalize_repo_row
  BEFORE INSERT ON public.likes
  FOR EACH ROW EXECUTE FUNCTION public.normalize_repository_like_row();

-- 3. Guard nested comment parent_id integrity (same repository, no self-parent/cycles, bounded depth)
--    and protect immutable columns + mark is_edited automatically on body updates
CREATE OR REPLACE FUNCTION public.validate_comment_parent_and_edit()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_parent_repo UUID;
  v_cursor UUID;
  v_depth INTEGER := 0;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.repository_id IS DISTINCT FROM OLD.repository_id
       OR NEW.author_id IS DISTINCT FROM OLD.author_id
       OR NEW.parent_id IS DISTINCT FROM OLD.parent_id THEN
      RAISE EXCEPTION 'Cannot change repository_id, author_id, or parent_id of an existing comment.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.body IS DISTINCT FROM OLD.body THEN
      NEW.is_edited := true;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.parent_id IS NOT NULL THEN
    IF NEW.parent_id = NEW.id THEN
      RAISE EXCEPTION 'A comment cannot be its own parent.'
        USING ERRCODE = '22023';
    END IF;

    v_cursor := NEW.parent_id;
    WHILE v_cursor IS NOT NULL LOOP
      v_depth := v_depth + 1;
      IF v_depth > 3 THEN
        RAISE EXCEPTION 'Comment reply nesting exceeds maximum allowed depth (3 levels).'
          USING ERRCODE = '22023';
      END IF;

      SELECT repository_id, parent_id
      INTO v_parent_repo, v_cursor
      FROM public.comments
      WHERE id = v_cursor;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Parent comment does not exist.'
          USING ERRCODE = '23503';
      END IF;

      IF v_parent_repo <> NEW.repository_id THEN
        RAISE EXCEPTION 'Parent comment must belong to the same repository.'
          USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS comments_validate_parent_and_edit ON public.comments;
CREATE TRIGGER comments_validate_parent_and_edit
  BEFORE INSERT OR UPDATE ON public.comments
  FOR EACH ROW EXECUTE FUNCTION public.validate_comment_parent_and_edit();

-- 4. Harden bookmarks INSERT RLS so user-hosted repository bookmarks verify repo existence,
--    matching resource_type, and visibility (public or owned), while preserving Hub bookmarks.
DROP POLICY IF EXISTS "bookmarks_owner_insert" ON public.bookmarks;
CREATE POLICY "bookmarks_owner_insert"
  ON public.bookmarks FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND (
      hub_resource_id IS NOT NULL
      OR EXISTS (
        SELECT 1
        FROM public.repositories r
        WHERE r.id = repository_id
          AND r.repo_type = resource_type
          AND (r.visibility = 'public' OR r.owner_id = auth.uid())
      )
    )
  );
