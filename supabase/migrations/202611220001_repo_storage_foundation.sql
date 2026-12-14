-- Phase 3.3A Migration 0005: Repository Storage Foundation & Single-Latest Version Guard
-- Additive & idempotent only — preserves all existing tables, rows, triggers, Auth, and RLS policies.
-- Verified live Supabase project Storage global fileSizeLimit = 52428800 bytes (50 MiB).

-- 1. Create private bucket 'repo-files' (never public: private repos must never expose /object/public URLs)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'repo-files',
  'repo-files',
  false,
  52428800, -- 50 MiB (matches verified Supabase project storage fileSizeLimit; updatable via ON CONFLICT)
  NULL      -- Arbitrary repository artifacts (weights, code, JSON, Markdown, datasets, etc.)
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 2. Storage RLS on storage.objects for 'repo-files'
-- Expected object path format: <owner_id>/<repository_id>/<version_id>/<file_path>
-- Every policy verifies BOTH folder ownership/structure AND parent repository ownership/visibility in DB.

DROP POLICY IF EXISTS "repo_files_read_public_or_owner" ON storage.objects;
CREATE POLICY "repo_files_read_public_or_owner"
  ON storage.objects FOR SELECT
  USING (
    bucket_id = 'repo-files'
    AND array_length(storage.foldername(name), 1) >= 3
    AND EXISTS (
      SELECT 1
      FROM public.repositories r
      WHERE r.id::text = (storage.foldername(name))[2]
        AND r.owner_id::text = (storage.foldername(name))[1]
        AND (
          r.visibility = 'public'
          OR r.owner_id = auth.uid()
        )
    )
  );

DROP POLICY IF EXISTS "repo_files_owner_insert" ON storage.objects;
CREATE POLICY "repo_files_owner_insert"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'repo-files'
    AND array_length(storage.foldername(name), 1) >= 3
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1
      FROM public.repositories r
      JOIN public.repository_versions v ON v.repository_id = r.id
      WHERE r.id::text = (storage.foldername(name))[2]
        AND r.owner_id = auth.uid()
        AND v.id::text = (storage.foldername(name))[3]
    )
  );

DROP POLICY IF EXISTS "repo_files_owner_update" ON storage.objects;
CREATE POLICY "repo_files_owner_update"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'repo-files'
    AND array_length(storage.foldername(name), 1) >= 3
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1
      FROM public.repositories r
      WHERE r.id::text = (storage.foldername(name))[2]
        AND r.owner_id = auth.uid()
    )
  )
  WITH CHECK (
    bucket_id = 'repo-files'
    AND array_length(storage.foldername(name), 1) >= 3
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1
      FROM public.repositories r
      JOIN public.repository_versions v ON v.repository_id = r.id
      WHERE r.id::text = (storage.foldername(name))[2]
        AND r.owner_id = auth.uid()
        AND v.id::text = (storage.foldername(name))[3]
    )
  );

DROP POLICY IF EXISTS "repo_files_owner_delete" ON storage.objects;
CREATE POLICY "repo_files_owner_delete"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'repo-files'
    AND array_length(storage.foldername(name), 1) >= 3
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1
      FROM public.repositories r
      WHERE r.id::text = (storage.foldername(name))[2]
        AND r.owner_id = auth.uid()
    )
  );

-- 3. Guarded Partial Unique Index ensuring at most one is_latest = true version per repository
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.repository_versions
    WHERE is_latest = true
    GROUP BY repository_id
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot create repository_versions_single_latest_uidx: duplicate is_latest = true rows detected.';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS repository_versions_single_latest_uidx
  ON public.repository_versions (repository_id)
  WHERE is_latest = true;
