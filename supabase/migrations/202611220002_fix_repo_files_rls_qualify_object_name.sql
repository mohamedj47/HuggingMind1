-- Phase 3.3A Migration 0006: Qualify objects.name in repo-files Storage RLS policies
-- Fixes column shadowing where unqualified `name` inside `FROM public.repositories r` resolved to `r.name`
-- instead of `storage.objects.name`.

DROP POLICY IF EXISTS "repo_files_read_public_or_owner" ON storage.objects;
CREATE POLICY "repo_files_read_public_or_owner"
  ON storage.objects FOR SELECT
  USING (
    bucket_id = 'repo-files'
    AND array_length(storage.foldername(objects.name), 1) >= 3
    AND EXISTS (
      SELECT 1
      FROM public.repositories r
      WHERE r.id::text = (storage.foldername(objects.name))[2]
        AND r.owner_id::text = (storage.foldername(objects.name))[1]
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
    AND array_length(storage.foldername(objects.name), 1) >= 3
    AND (storage.foldername(objects.name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1
      FROM public.repositories r
      JOIN public.repository_versions v ON v.repository_id = r.id
      WHERE r.id::text = (storage.foldername(objects.name))[2]
        AND r.owner_id = auth.uid()
        AND v.id::text = (storage.foldername(objects.name))[3]
    )
  );

DROP POLICY IF EXISTS "repo_files_owner_update" ON storage.objects;
CREATE POLICY "repo_files_owner_update"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'repo-files'
    AND array_length(storage.foldername(objects.name), 1) >= 3
    AND (storage.foldername(objects.name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1
      FROM public.repositories r
      WHERE r.id::text = (storage.foldername(objects.name))[2]
        AND r.owner_id = auth.uid()
    )
  )
  WITH CHECK (
    bucket_id = 'repo-files'
    AND array_length(storage.foldername(objects.name), 1) >= 3
    AND (storage.foldername(objects.name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1
      FROM public.repositories r
      JOIN public.repository_versions v ON v.repository_id = r.id
      WHERE r.id::text = (storage.foldername(objects.name))[2]
        AND r.owner_id = auth.uid()
        AND v.id::text = (storage.foldername(objects.name))[3]
    )
  );

DROP POLICY IF EXISTS "repo_files_owner_delete" ON storage.objects;
CREATE POLICY "repo_files_owner_delete"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'repo-files'
    AND array_length(storage.foldername(objects.name), 1) >= 3
    AND (storage.foldername(objects.name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1
      FROM public.repositories r
      WHERE r.id::text = (storage.foldername(objects.name))[2]
        AND r.owner_id = auth.uid()
    )
  );
