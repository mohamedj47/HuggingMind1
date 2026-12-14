-- Phase 3.2 Migration 0004: Profile Location, Cover Image URL, and Covers Storage Bucket
-- Additive & idempotent only — preserves all existing tables, data, triggers, and RLS policies.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS location TEXT,
  ADD COLUMN IF NOT EXISTS cover_url TEXT;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_location_len_chk;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_location_len_chk CHECK (
    location IS NULL OR char_length(location) <= 120
  );

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_cover_url_len_chk;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_cover_url_len_chk CHECK (
    cover_url IS NULL OR char_length(cover_url) <= 500
  );

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'covers',
  'covers',
  true,
  4194304, -- 4 MB
  ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Public read access for profile cover images
DROP POLICY IF EXISTS "covers_public_read" ON storage.objects;
CREATE POLICY "covers_public_read"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'covers');

-- Users can only upload cover files inside their own <auth.uid()>/ folder
DROP POLICY IF EXISTS "covers_owner_insert" ON storage.objects;
CREATE POLICY "covers_owner_insert"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'covers'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- Users can only update cover files inside their own <auth.uid()>/ folder
DROP POLICY IF EXISTS "covers_owner_update" ON storage.objects;
CREATE POLICY "covers_owner_update"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'covers'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'covers'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- Users can only delete cover files inside their own <auth.uid()>/ folder
DROP POLICY IF EXISTS "covers_owner_delete" ON storage.objects;
CREATE POLICY "covers_owner_delete"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'covers'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
