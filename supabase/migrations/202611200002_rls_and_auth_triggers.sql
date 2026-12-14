-- Phase 3.1 Migration 0002: Row Level Security (RLS) Policies & Auth Provisioning Triggers

-- Enable RLS on all 12 exposed user-data tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.follows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repositories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repository_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repository_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.likes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bookmarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.collections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.collection_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;

-- 1. profiles policies
DROP POLICY IF EXISTS "profiles_public_select" ON public.profiles;
CREATE POLICY "profiles_public_select"
  ON public.profiles FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "profiles_owner_insert" ON public.profiles;
CREATE POLICY "profiles_owner_insert"
  ON public.profiles FOR INSERT
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_owner_update" ON public.profiles;
CREATE POLICY "profiles_owner_update"
  ON public.profiles FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_owner_delete" ON public.profiles;
CREATE POLICY "profiles_owner_delete"
  ON public.profiles FOR DELETE
  USING (auth.uid() = id);

-- 2. follows policies
DROP POLICY IF EXISTS "follows_public_select" ON public.follows;
CREATE POLICY "follows_public_select"
  ON public.follows FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "follows_owner_insert" ON public.follows;
CREATE POLICY "follows_owner_insert"
  ON public.follows FOR INSERT
  WITH CHECK (auth.uid() = follower_id AND follower_id <> following_id);

DROP POLICY IF EXISTS "follows_owner_delete" ON public.follows;
CREATE POLICY "follows_owner_delete"
  ON public.follows FOR DELETE
  USING (auth.uid() = follower_id);

-- 3. repositories policies
DROP POLICY IF EXISTS "repositories_public_or_owner_select" ON public.repositories;
CREATE POLICY "repositories_public_or_owner_select"
  ON public.repositories FOR SELECT
  USING (visibility = 'public' OR auth.uid() = owner_id);

DROP POLICY IF EXISTS "repositories_owner_insert" ON public.repositories;
CREATE POLICY "repositories_owner_insert"
  ON public.repositories FOR INSERT
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "repositories_owner_update" ON public.repositories;
CREATE POLICY "repositories_owner_update"
  ON public.repositories FOR UPDATE
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "repositories_owner_delete" ON public.repositories;
CREATE POLICY "repositories_owner_delete"
  ON public.repositories FOR DELETE
  USING (auth.uid() = owner_id);

-- 4. repository_versions policies (inherit parent repository visibility & ownership)
DROP POLICY IF EXISTS "repository_versions_select" ON public.repository_versions;
CREATE POLICY "repository_versions_select"
  ON public.repository_versions FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.id = repository_id
        AND (r.visibility = 'public' OR r.owner_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "repository_versions_owner_insert" ON public.repository_versions;
CREATE POLICY "repository_versions_owner_insert"
  ON public.repository_versions FOR INSERT
  WITH CHECK (
    auth.uid() = created_by
    AND EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.id = repository_id AND r.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "repository_versions_owner_update" ON public.repository_versions;
CREATE POLICY "repository_versions_owner_update"
  ON public.repository_versions FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.id = repository_id AND r.owner_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.id = repository_id AND r.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "repository_versions_owner_delete" ON public.repository_versions;
CREATE POLICY "repository_versions_owner_delete"
  ON public.repository_versions FOR DELETE
  USING (
    EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.id = repository_id AND r.owner_id = auth.uid()
    )
  );

-- 5. repository_files policies (inherit parent repository visibility & ownership)
DROP POLICY IF EXISTS "repository_files_select" ON public.repository_files;
CREATE POLICY "repository_files_select"
  ON public.repository_files FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.id = repository_id
        AND (r.visibility = 'public' OR r.owner_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "repository_files_owner_insert" ON public.repository_files;
CREATE POLICY "repository_files_owner_insert"
  ON public.repository_files FOR INSERT
  WITH CHECK (
    auth.uid() = uploaded_by
    AND EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.id = repository_id AND r.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "repository_files_owner_update" ON public.repository_files;
CREATE POLICY "repository_files_owner_update"
  ON public.repository_files FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.id = repository_id AND r.owner_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.id = repository_id AND r.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "repository_files_owner_delete" ON public.repository_files;
CREATE POLICY "repository_files_owner_delete"
  ON public.repository_files FOR DELETE
  USING (
    EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.id = repository_id AND r.owner_id = auth.uid()
    )
  );

-- 6. likes policies (strict visibility enforcement across repositories, collections, and comments)
DROP POLICY IF EXISTS "likes_public_or_owner_select" ON public.likes;
CREATE POLICY "likes_public_or_owner_select"
  ON public.likes FOR SELECT
  USING (
    auth.uid() = user_id
    OR (
      target_type = 'repository'
      AND EXISTS (
        SELECT 1 FROM public.repositories r
        WHERE r.id = target_id AND (r.visibility = 'public' OR r.owner_id = auth.uid())
      )
    )
    OR (
      target_type = 'collection'
      AND EXISTS (
        SELECT 1 FROM public.collections c
        WHERE c.id = target_id AND (c.visibility = 'public' OR c.owner_id = auth.uid())
      )
    )
    OR (
      target_type = 'comment'
      AND EXISTS (
        SELECT 1
        FROM public.comments cm
        JOIN public.repositories r ON r.id = cm.repository_id
        WHERE cm.id = target_id AND (r.visibility = 'public' OR r.owner_id = auth.uid())
      )
    )
  );

DROP POLICY IF EXISTS "likes_owner_insert" ON public.likes;
CREATE POLICY "likes_owner_insert"
  ON public.likes FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    AND (
      (
        target_type = 'repository'
        AND EXISTS (
          SELECT 1 FROM public.repositories r
          WHERE r.id = target_id AND (r.visibility = 'public' OR r.owner_id = auth.uid())
        )
      )
      OR (
        target_type = 'collection'
        AND EXISTS (
          SELECT 1 FROM public.collections c
          WHERE c.id = target_id AND (c.visibility = 'public' OR c.owner_id = auth.uid())
        )
      )
      OR (
        target_type = 'comment'
        AND EXISTS (
          SELECT 1
          FROM public.comments cm
          JOIN public.repositories r ON r.id = cm.repository_id
          WHERE cm.id = target_id AND (r.visibility = 'public' OR r.owner_id = auth.uid())
        )
      )
    )
  );

DROP POLICY IF EXISTS "likes_owner_delete" ON public.likes;
CREATE POLICY "likes_owner_delete"
  ON public.likes FOR DELETE
  USING (auth.uid() = user_id);

-- 7. comments policies
DROP POLICY IF EXISTS "comments_select_visible_repo" ON public.comments;
CREATE POLICY "comments_select_visible_repo"
  ON public.comments FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.id = repository_id
        AND (r.visibility = 'public' OR r.owner_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "comments_author_insert" ON public.comments;
CREATE POLICY "comments_author_insert"
  ON public.comments FOR INSERT
  WITH CHECK (
    auth.uid() = author_id
    AND EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.id = repository_id
        AND (r.visibility = 'public' OR r.owner_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "comments_author_update" ON public.comments;
CREATE POLICY "comments_author_update"
  ON public.comments FOR UPDATE
  USING (auth.uid() = author_id)
  WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "comments_author_or_repo_owner_delete" ON public.comments;
CREATE POLICY "comments_author_or_repo_owner_delete"
  ON public.comments FOR DELETE
  USING (
    auth.uid() = author_id
    OR EXISTS (
      SELECT 1 FROM public.repositories r
      WHERE r.id = repository_id AND r.owner_id = auth.uid()
    )
  );

-- 8. bookmarks policies (strictly private to owner)
DROP POLICY IF EXISTS "bookmarks_owner_select" ON public.bookmarks;
CREATE POLICY "bookmarks_owner_select"
  ON public.bookmarks FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "bookmarks_owner_insert" ON public.bookmarks;
CREATE POLICY "bookmarks_owner_insert"
  ON public.bookmarks FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "bookmarks_owner_update" ON public.bookmarks;
CREATE POLICY "bookmarks_owner_update"
  ON public.bookmarks FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "bookmarks_owner_delete" ON public.bookmarks;
CREATE POLICY "bookmarks_owner_delete"
  ON public.bookmarks FOR DELETE
  USING (auth.uid() = user_id);

-- 9. collections policies
DROP POLICY IF EXISTS "collections_public_or_owner_select" ON public.collections;
CREATE POLICY "collections_public_or_owner_select"
  ON public.collections FOR SELECT
  USING (visibility = 'public' OR auth.uid() = owner_id);

DROP POLICY IF EXISTS "collections_owner_insert" ON public.collections;
CREATE POLICY "collections_owner_insert"
  ON public.collections FOR INSERT
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "collections_owner_update" ON public.collections;
CREATE POLICY "collections_owner_update"
  ON public.collections FOR UPDATE
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "collections_owner_delete" ON public.collections;
CREATE POLICY "collections_owner_delete"
  ON public.collections FOR DELETE
  USING (auth.uid() = owner_id);

-- 10. collection_items policies
DROP POLICY IF EXISTS "collection_items_select" ON public.collection_items;
CREATE POLICY "collection_items_select"
  ON public.collection_items FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.collections c
      WHERE c.id = collection_id
        AND (c.visibility = 'public' OR c.owner_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "collection_items_owner_insert" ON public.collection_items;
CREATE POLICY "collection_items_owner_insert"
  ON public.collection_items FOR INSERT
  WITH CHECK (
    auth.uid() = added_by
    AND EXISTS (
      SELECT 1 FROM public.collections c
      WHERE c.id = collection_id AND c.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "collection_items_owner_update" ON public.collection_items;
CREATE POLICY "collection_items_owner_update"
  ON public.collection_items FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM public.collections c
      WHERE c.id = collection_id AND c.owner_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.collections c
      WHERE c.id = collection_id AND c.owner_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "collection_items_owner_delete" ON public.collection_items;
CREATE POLICY "collection_items_owner_delete"
  ON public.collection_items FOR DELETE
  USING (
    EXISTS (
      SELECT 1 FROM public.collections c
      WHERE c.id = collection_id AND c.owner_id = auth.uid()
    )
  );

-- 11. notifications policies (strictly recipient-scoped)
DROP POLICY IF EXISTS "notifications_recipient_select" ON public.notifications;
CREATE POLICY "notifications_recipient_select"
  ON public.notifications FOR SELECT
  USING (auth.uid() = recipient_id);

DROP POLICY IF EXISTS "notifications_actor_insert" ON public.notifications;
CREATE POLICY "notifications_actor_insert"
  ON public.notifications FOR INSERT
  WITH CHECK (auth.uid() = actor_id AND actor_id <> recipient_id);

DROP POLICY IF EXISTS "notifications_recipient_update" ON public.notifications;
CREATE POLICY "notifications_recipient_update"
  ON public.notifications FOR UPDATE
  USING (auth.uid() = recipient_id)
  WITH CHECK (auth.uid() = recipient_id);

DROP POLICY IF EXISTS "notifications_recipient_delete" ON public.notifications;
CREATE POLICY "notifications_recipient_delete"
  ON public.notifications FOR DELETE
  USING (auth.uid() = recipient_id);

-- 12. user_settings policies (strictly owner-scoped)
DROP POLICY IF EXISTS "user_settings_owner_select" ON public.user_settings;
CREATE POLICY "user_settings_owner_select"
  ON public.user_settings FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_settings_owner_insert" ON public.user_settings;
CREATE POLICY "user_settings_owner_insert"
  ON public.user_settings FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_settings_owner_update" ON public.user_settings;
CREATE POLICY "user_settings_owner_update"
  ON public.user_settings FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "user_settings_owner_delete" ON public.user_settings;
CREATE POLICY "user_settings_owner_delete"
  ON public.user_settings FOR DELETE
  USING (auth.uid() = user_id);

-- Automatic profile + settings creation on user registration
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  raw_candidate TEXT;
  base_username TEXT;
  final_username TEXT;
  suffix_counter INTEGER := 0;
  resolved_full_name TEXT;
  resolved_avatar TEXT;
BEGIN
  raw_candidate := COALESCE(
    NULLIF(trim(NEW.raw_user_meta_data ->> 'username'), ''),
    NULLIF(trim(NEW.raw_user_meta_data ->> 'preferred_username'), ''),
    NULLIF(split_part(COALESCE(NEW.email, ''), '@', 1), ''),
    'user'
  );

  -- Normalize to lowercase alphanumeric + underscore/hyphen, min length 3
  base_username := regexp_replace(lower(raw_candidate), '[^a-z0-9_-]+', '_', 'g');
  base_username := regexp_replace(base_username, '^[_-]+|[_-]+$', '', 'g');
  IF char_length(base_username) < 3 THEN
    base_username := 'user_' || substr(replace(NEW.id::text, '-', ''), 1, 6);
  END IF;
  base_username := left(base_username, 30);

  final_username := base_username;
  WHILE EXISTS (
    SELECT 1 FROM public.profiles WHERE LOWER(username) = LOWER(final_username)
  ) LOOP
    suffix_counter := suffix_counter + 1;
    final_username := left(base_username, 28) || '_' || suffix_counter::text;
    IF suffix_counter > 25 THEN
      final_username := left(base_username, 22) || '_' || substr(replace(NEW.id::text, '-', ''), 1, 6);
      EXIT;
    END IF;
  END LOOP;

  resolved_full_name := NULLIF(
    trim(
      COALESCE(
        NEW.raw_user_meta_data ->> 'full_name',
        NEW.raw_user_meta_data ->> 'name',
        ''
      )
    ),
    ''
  );

  resolved_avatar := NULLIF(
    trim(
      COALESCE(
        NEW.raw_user_meta_data ->> 'avatar_url',
        NEW.raw_user_meta_data ->> 'picture',
        ''
      )
    ),
    ''
  );

  INSERT INTO public.profiles (id, username, full_name, avatar_url)
  VALUES (NEW.id, final_username, resolved_full_name, resolved_avatar)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_settings (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Keep repositories.likes_count synchronized securely
CREATE OR REPLACE FUNCTION public.sync_repository_likes_count()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.target_type = 'repository' THEN
    UPDATE public.repositories
      SET likes_count = likes_count + 1
      WHERE id = NEW.target_id;
  ELSIF TG_OP = 'DELETE' AND OLD.target_type = 'repository' THEN
    UPDATE public.repositories
      SET likes_count = GREATEST(0, likes_count - 1)
      WHERE id = OLD.target_id;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS likes_sync_repo_count ON public.likes;
CREATE TRIGGER likes_sync_repo_count
  AFTER INSERT OR DELETE ON public.likes
  FOR EACH ROW EXECUTE FUNCTION public.sync_repository_likes_count();
