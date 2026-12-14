-- Phase 3.1 Migration 0001: Core HuggingMind Relational Schema
-- Tables: profiles, follows, repositories, repository_versions, repository_files,
--         likes, comments, bookmarks, collections, collection_items, notifications, user_settings

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Reusable trigger function for updating updated_at columns
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = timezone('utc', now());
  RETURN NEW;
END;
$$;

-- 1. profiles (1:1 with auth.users)
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  full_name TEXT,
  avatar_url TEXT,
  bio TEXT,
  website TEXT,
  social_links JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_verified BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT profiles_username_format_chk CHECK (
    username ~ '^[a-z0-9][a-z0-9_-]{2,38}$'
  ),
  CONSTRAINT profiles_bio_len_chk CHECK (
    bio IS NULL OR char_length(bio) <= 500
  ),
  CONSTRAINT profiles_website_len_chk CHECK (
    website IS NULL OR char_length(website) <= 300
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_lower_uidx
  ON public.profiles (LOWER(username));
CREATE INDEX IF NOT EXISTS profiles_created_at_idx
  ON public.profiles (created_at DESC);

DROP TRIGGER IF EXISTS profiles_set_updated_at ON public.profiles;
CREATE TRIGGER profiles_set_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2. follows
CREATE TABLE IF NOT EXISTS public.follows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  follower_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  following_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT follows_no_self_follow_chk CHECK (follower_id <> following_id),
  CONSTRAINT follows_unique_pair UNIQUE (follower_id, following_id)
);

CREATE INDEX IF NOT EXISTS follows_follower_idx ON public.follows (follower_id);
CREATE INDEX IF NOT EXISTS follows_following_idx ON public.follows (following_id);

-- 3. repositories (models, datasets, spaces hosted by users)
CREATE TABLE IF NOT EXISTS public.repositories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  repo_type TEXT NOT NULL CHECK (repo_type IN ('model', 'dataset', 'space')),
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  description TEXT,
  task TEXT,
  library TEXT,
  sdk TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}'::text[],
  license TEXT,
  likes_count INTEGER NOT NULL DEFAULT 0 CHECK (likes_count >= 0),
  downloads_count INTEGER NOT NULL DEFAULT 0 CHECK (downloads_count >= 0),
  default_branch TEXT NOT NULL DEFAULT 'main',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT repositories_slug_format_chk CHECK (
    slug ~ '^[a-z0-9][a-z0-9._-]{1,98}$'
  ),
  CONSTRAINT repositories_unique_owner_type_slug UNIQUE (owner_id, repo_type, slug)
);

CREATE INDEX IF NOT EXISTS repositories_owner_idx ON public.repositories (owner_id);
CREATE INDEX IF NOT EXISTS repositories_visibility_type_idx
  ON public.repositories (visibility, repo_type, updated_at DESC);
CREATE INDEX IF NOT EXISTS repositories_tags_gin_idx
  ON public.repositories USING GIN (tags);

DROP TRIGGER IF EXISTS repositories_set_updated_at ON public.repositories;
CREATE TRIGGER repositories_set_updated_at
  BEFORE UPDATE ON public.repositories
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4. repository_versions
CREATE TABLE IF NOT EXISTS public.repository_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id UUID NOT NULL REFERENCES public.repositories(id) ON DELETE CASCADE,
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  version_tag TEXT NOT NULL,
  commit_hash TEXT,
  commit_message TEXT,
  is_latest BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT repository_versions_unique_tag UNIQUE (repository_id, version_tag)
);

CREATE INDEX IF NOT EXISTS repository_versions_repo_idx
  ON public.repository_versions (repository_id, created_at DESC);

-- 5. repository_files
CREATE TABLE IF NOT EXISTS public.repository_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id UUID NOT NULL REFERENCES public.repositories(id) ON DELETE CASCADE,
  version_id UUID REFERENCES public.repository_versions(id) ON DELETE SET NULL,
  uploaded_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  mime_type TEXT,
  sha256 TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT repository_files_unique_version_path UNIQUE (repository_id, version_id, file_path)
);

CREATE INDEX IF NOT EXISTS repository_files_repo_idx ON public.repository_files (repository_id);
CREATE INDEX IF NOT EXISTS repository_files_version_idx ON public.repository_files (version_id);

-- 6. likes
CREATE TABLE IF NOT EXISTS public.likes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('repository', 'collection', 'comment')),
  target_id UUID NOT NULL,
  repository_id UUID REFERENCES public.repositories(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT likes_unique_user_target UNIQUE (user_id, target_type, target_id)
);

CREATE INDEX IF NOT EXISTS likes_target_idx ON public.likes (target_type, target_id);
CREATE INDEX IF NOT EXISTS likes_user_idx ON public.likes (user_id);

-- 7. comments
CREATE TABLE IF NOT EXISTS public.comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id UUID NOT NULL REFERENCES public.repositories(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES public.comments(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 4000),
  is_edited BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS comments_repo_created_idx
  ON public.comments (repository_id, created_at ASC);
CREATE INDEX IF NOT EXISTS comments_author_idx ON public.comments (author_id);

DROP TRIGGER IF EXISTS comments_set_updated_at ON public.comments;
CREATE TRIGGER comments_set_updated_at
  BEFORE UPDATE ON public.comments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 8. bookmarks (supports both user-hosted repositories and Hugging Face Hub resources)
CREATE TABLE IF NOT EXISTS public.bookmarks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  repository_id UUID REFERENCES public.repositories(id) ON DELETE CASCADE,
  hub_resource_id TEXT,
  resource_type TEXT NOT NULL CHECK (resource_type IN ('model', 'dataset', 'space')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT bookmarks_target_present_chk CHECK (
    (repository_id IS NOT NULL AND hub_resource_id IS NULL) OR
    (repository_id IS NULL AND hub_resource_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS bookmarks_user_repo_uidx
  ON public.bookmarks (user_id, repository_id) WHERE repository_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bookmarks_user_hub_uidx
  ON public.bookmarks (user_id, resource_type, hub_resource_id) WHERE hub_resource_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS bookmarks_user_idx ON public.bookmarks (user_id, created_at DESC);

-- 9. collections
CREATE TABLE IF NOT EXISTS public.collections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 120),
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9_-]{1,98}$'),
  description TEXT,
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT collections_unique_owner_slug UNIQUE (owner_id, slug)
);

CREATE INDEX IF NOT EXISTS collections_owner_idx ON public.collections (owner_id);
CREATE INDEX IF NOT EXISTS collections_visibility_idx ON public.collections (visibility, updated_at DESC);

DROP TRIGGER IF EXISTS collections_set_updated_at ON public.collections;
CREATE TRIGGER collections_set_updated_at
  BEFORE UPDATE ON public.collections
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 10. collection_items
CREATE TABLE IF NOT EXISTS public.collection_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  collection_id UUID NOT NULL REFERENCES public.collections(id) ON DELETE CASCADE,
  added_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  repository_id UUID REFERENCES public.repositories(id) ON DELETE CASCADE,
  hub_resource_id TEXT,
  item_type TEXT NOT NULL CHECK (item_type IN ('model', 'dataset', 'space')),
  note TEXT,
  position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT collection_items_target_present_chk CHECK (
    (repository_id IS NOT NULL AND hub_resource_id IS NULL) OR
    (repository_id IS NULL AND hub_resource_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS collection_items_collection_idx
  ON public.collection_items (collection_id, position ASC, created_at ASC);

-- 11. notifications
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link_url TEXT,
  is_read BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS notifications_recipient_unread_idx
  ON public.notifications (recipient_id, is_read, created_at DESC);

-- 12. user_settings
CREATE TABLE IF NOT EXISTS public.user_settings (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'dark', 'system')),
  email_notifications BOOLEAN NOT NULL DEFAULT true,
  product_updates BOOLEAN NOT NULL DEFAULT false,
  show_email_publicly BOOLEAN NOT NULL DEFAULT false,
  default_repo_visibility TEXT NOT NULL DEFAULT 'public' CHECK (default_repo_visibility IN ('public', 'private')),
  preferred_chat_model TEXT DEFAULT 'Qwen/Qwen2.5-72B-Instruct',
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

DROP TRIGGER IF EXISTS user_settings_set_updated_at ON public.user_settings;
CREATE TRIGGER user_settings_set_updated_at
  BEFORE UPDATE ON public.user_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
