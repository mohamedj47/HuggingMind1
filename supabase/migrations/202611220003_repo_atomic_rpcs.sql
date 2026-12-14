-- Phase 3.3B Migration 0007: Atomic PostgreSQL RPCs for Repository Creation & Latest Version Switching
-- Uses SECURITY INVOKER so existing RLS policies remain fully enforced for the calling user.

CREATE OR REPLACE FUNCTION public.create_repository_with_initial_version(
  p_name TEXT,
  p_slug TEXT,
  p_repo_type TEXT,
  p_visibility TEXT DEFAULT 'public',
  p_description TEXT DEFAULT NULL,
  p_task TEXT DEFAULT NULL,
  p_library TEXT DEFAULT NULL,
  p_sdk TEXT DEFAULT NULL,
  p_tags TEXT[] DEFAULT '{}'::text[],
  p_license TEXT DEFAULT NULL,
  p_default_branch TEXT DEFAULT 'main',
  p_initial_commit_message TEXT DEFAULT 'Initial version'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_name TEXT;
  v_slug TEXT;
  v_visibility TEXT;
  v_branch TEXT;
  v_commit_msg TEXT;
  v_repo public.repositories;
  v_version public.repository_versions;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to create a repository.'
      USING ERRCODE = '42501';
  END IF;

  v_name := trim(COALESCE(p_name, ''));
  IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'Repository name must be between 1 and 120 characters.'
      USING ERRCODE = '22023';
  END IF;

  v_slug := lower(trim(COALESCE(p_slug, '')));
  IF v_slug !~ '^[a-z0-9][a-z0-9._-]{1,98}$' THEN
    RAISE EXCEPTION 'Invalid repository slug format.'
      USING ERRCODE = '22023';
  END IF;

  IF p_repo_type NOT IN ('model', 'dataset', 'space') THEN
    RAISE EXCEPTION 'Invalid repository type.'
      USING ERRCODE = '22023';
  END IF;

  v_visibility := COALESCE(NULLIF(trim(p_visibility), ''), 'public');
  IF v_visibility NOT IN ('public', 'private') THEN
    RAISE EXCEPTION 'Invalid repository visibility.'
      USING ERRCODE = '22023';
  END IF;

  v_branch := COALESCE(NULLIF(trim(p_default_branch), ''), 'main');
  IF v_branch !~ '^[a-zA-Z0-9._/-]{1,64}$' THEN
    RAISE EXCEPTION 'Invalid default branch name.'
      USING ERRCODE = '22023';
  END IF;

  v_commit_msg := COALESCE(NULLIF(trim(p_initial_commit_message), ''), 'Initial version');

  INSERT INTO public.repositories (
    owner_id,
    name,
    slug,
    repo_type,
    visibility,
    description,
    task,
    library,
    sdk,
    tags,
    license,
    default_branch
  )
  VALUES (
    v_uid,
    v_name,
    v_slug,
    p_repo_type,
    v_visibility,
    NULLIF(trim(COALESCE(p_description, '')), ''),
    NULLIF(trim(COALESCE(p_task, '')), ''),
    NULLIF(trim(COALESCE(p_library, '')), ''),
    NULLIF(trim(COALESCE(p_sdk, '')), ''),
    COALESCE(p_tags, '{}'::text[]),
    NULLIF(trim(COALESCE(p_license, '')), ''),
    v_branch
  )
  RETURNING * INTO v_repo;

  INSERT INTO public.repository_versions (
    repository_id,
    created_by,
    version_tag,
    commit_message,
    is_latest
  )
  VALUES (
    v_repo.id,
    v_uid,
    'v1.0.0',
    v_commit_msg,
    true
  )
  RETURNING * INTO v_version;

  RETURN jsonb_build_object(
    'repository', to_jsonb(v_repo),
    'initial_version', to_jsonb(v_version)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_repository_with_initial_version(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, TEXT
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_repository_with_initial_version(
  TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], TEXT, TEXT, TEXT
) TO authenticated;

CREATE OR REPLACE FUNCTION public.switch_repository_latest_version(
  p_repository_id UUID,
  p_version_id UUID
)
RETURNS public.repository_versions
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_uid UUID;
  v_owner_id UUID;
  v_target public.repository_versions;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to switch repository version.'
      USING ERRCODE = '42501';
  END IF;

  -- Lock parent repository row to serialize concurrent switches on the same repo
  SELECT owner_id
  INTO v_owner_id
  FROM public.repositories
  WHERE id = p_repository_id
  FOR UPDATE;

  IF NOT FOUND OR v_owner_id <> v_uid THEN
    RAISE EXCEPTION 'Repository not found or access denied.'
      USING ERRCODE = '42501';
  END IF;

  -- Verify target version belongs strictly to the same repository
  SELECT *
  INTO v_target
  FROM public.repository_versions
  WHERE id = p_version_id
    AND repository_id = p_repository_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target version does not belong to this repository.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_target.is_latest THEN
    RETURN v_target;
  END IF;

  -- Clear current latest first so partial unique index repository_versions_single_latest_uidx holds
  UPDATE public.repository_versions
  SET is_latest = false
  WHERE repository_id = p_repository_id
    AND is_latest = true
    AND id <> p_version_id;

  UPDATE public.repository_versions
  SET is_latest = true
  WHERE id = p_version_id
    AND repository_id = p_repository_id
  RETURNING * INTO v_target;

  RETURN v_target;
END;
$$;

REVOKE ALL ON FUNCTION public.switch_repository_latest_version(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.switch_repository_latest_version(UUID, UUID) TO authenticated;
