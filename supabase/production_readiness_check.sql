-- ============================================================================
-- HuggingMind — Supabase Production Readiness Check (READ-ONLY)
-- ============================================================================
-- الغرض:
--   فحص حالة قاعدة بيانات HuggingMind الحالية في Supabase (قراءة فقط) قبل تطبيق
--   أي ملفات Migration ناقصة.
--
-- تحذير وإرشادات التشغيل:
--   - هذا الملف يحتوي على استعلامات SELECT فقط (لا ينشئ ولا يعدّل ولا يحذف شيئًا).
--   - افتحه في Supabase Dashboard -> SQL Editor.
--   - يمكنك تشغيل الاستعلام (1) أولًا كملخص موحّد في جدول واحد، أو تشغيل كل قسم
--     بشكل مستقل بتحديده والضغط على Run.
--   - أرسل نتائج الاستعلامات (1) و(4) و(5) لتحديد الترحيلات الناقصة بدقة.
-- ============================================================================


-- ============================================================================
-- الاستعلام (1): التقرير الموحّد الشامل (يعتمد على pg_catalog و information_schema فقط)
-- لا يتوقف أبدًا حتى لو كانت القاعدة فارغة أو بها جداول/دوال ناقصة.
-- الأعمدة الناتجة:
--   section : تصنيف الفحص (table / column / function / trigger / index / storage_policy / meta)
--   item    : اسم العنصر المفحوص
--   status  : OK أو MISSING أو RLS_OFF أو UNSAFE
--   detail  : تفاصيل الحالة (عدد السياسات، نوع العمود، الصلاحيات، إلخ)
-- ============================================================================
WITH expected_tables(table_name) AS (
  VALUES
    ('profiles'),
    ('follows'),
    ('repositories'),
    ('repository_versions'),
    ('repository_files'),
    ('likes'),
    ('comments'),
    ('bookmarks'),
    ('collections'),
    ('collection_items'),
    ('notifications'),
    ('user_settings'),
    ('api_keys'),
    ('content_reports'),
    ('moderation_actions')
),
table_checks AS (
  SELECT
    1 AS sort_group,
    'table'::text AS section,
    e.table_name AS item,
    CASE
      WHEN t.tablename IS NULL THEN 'MISSING'
      WHEN NOT t.rowsecurity THEN 'RLS_OFF'
      ELSE 'OK'
    END AS status,
    CASE
      WHEN t.tablename IS NULL THEN 'الجدول غير موجود'
      ELSE 'rls_enabled=' || t.rowsecurity::text || ', policies=' || (
        SELECT COUNT(*)::text
        FROM pg_policies p
        WHERE p.schemaname = 'public' AND p.tablename = e.table_name
      )
    END AS detail
  FROM expected_tables e
  LEFT JOIN pg_tables t
    ON t.schemaname = 'public' AND t.tablename = e.table_name
),
expected_columns(table_name, column_name) AS (
  VALUES
    ('profiles', 'location'),
    ('profiles', 'cover_url'),
    ('profiles', 'role'),
    ('repositories', 'is_hidden'),
    ('repositories', 'moderation_note'),
    ('comments', 'is_hidden'),
    ('api_keys', 'key_hash')
),
column_checks AS (
  SELECT
    2 AS sort_group,
    'column'::text AS section,
    e.table_name || '.' || e.column_name AS item,
    CASE
      WHEN c.column_name IS NULL THEN 'MISSING'
      WHEN e.table_name = 'api_keys' AND e.column_name = 'key_hash' AND EXISTS (
        SELECT 1
        FROM information_schema.column_privileges cp
        WHERE cp.table_schema = 'public'
          AND cp.table_name = 'api_keys'
          AND cp.column_name = 'key_hash'
          AND cp.grantee IN ('PUBLIC', 'anon', 'authenticated')
      ) THEN 'UNSAFE'
      ELSE 'OK'
    END AS status,
    CASE
      WHEN c.column_name IS NULL THEN 'العمود غير موجود'
      WHEN e.table_name = 'api_keys' AND e.column_name = 'key_hash' THEN
        'type=' || c.udt_name || ', nullable=' || c.is_nullable || ', client_grantees=' || COALESCE((
          SELECT string_agg(DISTINCT cp.grantee || ':' || cp.privilege_type, ', ')
          FROM information_schema.column_privileges cp
          WHERE cp.table_schema = 'public'
            AND cp.table_name = 'api_keys'
            AND cp.column_name = 'key_hash'
            AND cp.grantee IN ('PUBLIC', 'anon', 'authenticated')
        ), 'none (safe)')
      ELSE 'type=' || c.udt_name || ', nullable=' || c.is_nullable
    END AS detail
  FROM expected_columns e
  LEFT JOIN information_schema.columns c
    ON c.table_schema = 'public'
   AND c.table_name = e.table_name
   AND c.column_name = e.column_name
),
expected_functions(fn_name, expect_no_public_exec) AS (
  VALUES
    ('set_updated_at', false),
    ('handle_new_user', false),
    ('sync_repository_likes_count', false),
    ('create_repository_with_initial_version', false),
    ('switch_repository_latest_version', false),
    ('normalize_repository_like_row', false),
    ('validate_comment_parent_and_edit', false),
    ('guard_api_keys_mutations', true),
    ('verify_api_key_by_hash', true),
    ('guard_profile_role_mutation', false),
    ('is_moderator_or_admin', true),
    ('guard_repository_moderation_columns', false),
    ('guard_comment_moderation_columns', true)
),
function_checks AS (
  SELECT
    3 AS sort_group,
    'function'::text AS section,
    e.fn_name AS item,
    CASE
      WHEN p.oid IS NULL THEN 'MISSING'
      WHEN e.expect_no_public_exec AND EXISTS (
        SELECT 1
        FROM information_schema.routine_privileges rp
        WHERE rp.routine_schema = 'public'
          AND rp.routine_name = e.fn_name
          AND (
            (e.fn_name IN ('verify_api_key_by_hash', 'guard_api_keys_mutations', 'guard_comment_moderation_columns')
              AND rp.grantee IN ('PUBLIC', 'anon', 'authenticated'))
            OR
            (e.fn_name = 'is_moderator_or_admin' AND rp.grantee IN ('PUBLIC', 'anon'))
          )
      ) THEN 'UNSAFE'
      ELSE 'OK'
    END AS status,
    CASE
      WHEN p.oid IS NULL THEN 'الدالة غير موجودة'
      ELSE 'secdef=' || p.prosecdef::text || ', grantees=' || COALESCE((
        SELECT string_agg(DISTINCT rp.grantee, ', ' ORDER BY rp.grantee)
        FROM information_schema.routine_privileges rp
        WHERE rp.routine_schema = 'public'
          AND rp.routine_name = e.fn_name
          AND rp.privilege_type = 'EXECUTE'
      ), 'none')
    END AS detail
  FROM expected_functions e
  LEFT JOIN pg_namespace ns ON ns.nspname = 'public'
  LEFT JOIN pg_proc p ON p.pronamespace = ns.oid AND p.proname = e.fn_name
),
expected_triggers(schema_name, table_name, trigger_name) AS (
  VALUES
    ('auth', 'users', 'on_auth_user_created'),
    ('public', 'likes', 'likes_sync_repo_count'),
    ('public', 'likes', 'likes_normalize_repo_row'),
    ('public', 'comments', 'comments_validate_parent_and_edit'),
    ('public', 'api_keys', 'api_keys_guard_mutations'),
    ('public', 'profiles', 'profiles_guard_role_mutation'),
    ('public', 'repositories', 'repositories_guard_moderation_columns'),
    ('public', 'comments', 'comments_guard_moderation_columns'),
    ('public', 'content_reports', 'content_reports_set_updated_at')
),
trigger_checks AS (
  SELECT
    4 AS sort_group,
    'trigger'::text AS section,
    e.schema_name || '.' || e.table_name || ' -> ' || e.trigger_name AS item,
    CASE WHEN tr.tgname IS NULL THEN 'MISSING' ELSE 'OK' END AS status,
    CASE
      WHEN tr.tgname IS NULL THEN 'الـ Trigger غير موجود'
      ELSE 'enabled_mode=' || tr.tgenabled::text
    END AS detail
  FROM expected_triggers e
  LEFT JOIN pg_namespace ns ON ns.nspname = e.schema_name
  LEFT JOIN pg_class cls ON cls.relnamespace = ns.oid AND cls.relname = e.table_name
  LEFT JOIN pg_trigger tr
    ON tr.tgrelid = cls.oid
   AND tr.tgname = e.trigger_name
   AND NOT tr.tgisinternal
),
expected_indexes(table_name, index_name) AS (
  VALUES
    ('repository_versions', 'repository_versions_single_latest_uidx'),
    ('api_keys', 'api_keys_key_hash_uidx'),
    ('content_reports', 'content_reports_open_reporter_target_uidx')
),
index_checks AS (
  SELECT
    5 AS sort_group,
    'index'::text AS section,
    e.table_name || '.' || e.index_name AS item,
    CASE WHEN ix.indexname IS NULL THEN 'MISSING' ELSE 'OK' END AS status,
    COALESCE(ix.indexdef, 'الفهرس غير موجود') AS detail
  FROM expected_indexes e
  LEFT JOIN pg_indexes ix
    ON ix.schemaname = 'public'
   AND ix.tablename = e.table_name
   AND ix.indexname = e.index_name
),
storage_policy_checks AS (
  SELECT
    6 AS sort_group,
    'storage_policy'::text AS section,
    grp.prefix || '* policies on storage.objects' AS item,
    CASE
      WHEN COUNT(p.policyname) >= 4 THEN 'OK'
      WHEN COUNT(p.policyname) = 0 THEN 'MISSING'
      ELSE 'PARTIAL'
    END AS status,
    'count=' || COUNT(p.policyname)::text || COALESCE(' (' || string_agg(p.policyname, ', ' ORDER BY p.policyname) || ')', '') AS detail
  FROM (VALUES ('avatars_'), ('covers_'), ('repo_files_')) AS grp(prefix)
  LEFT JOIN pg_policies p
    ON p.schemaname = 'storage'
   AND p.tablename = 'objects'
   AND p.policyname LIKE grp.prefix || '%'
  GROUP BY grp.prefix
),
meta_checks AS (
  SELECT
    7 AS sort_group,
    'meta'::text AS section,
    m.label AS item,
    CASE WHEN to_regclass(m.reg_name) IS NOT NULL THEN 'EXISTS' ELSE 'NOT_EXISTS' END AS status,
    CASE WHEN to_regclass(m.reg_name) IS NOT NULL THEN 'متاح للاستعلام' ELSE 'غير منشأ في القاعدة' END AS detail
  FROM (
    VALUES
      ('storage.buckets', 'storage.buckets'),
      ('supabase_migrations.schema_migrations', 'supabase_migrations.schema_migrations'),
      ('public._huggingmind_migrations', 'public._huggingmind_migrations')
  ) AS m(label, reg_name)
)
SELECT section, item, status, detail
FROM (
  SELECT * FROM table_checks
  UNION ALL
  SELECT * FROM column_checks
  UNION ALL
  SELECT * FROM function_checks
  UNION ALL
  SELECT * FROM trigger_checks
  UNION ALL
  SELECT * FROM index_checks
  UNION ALL
  SELECT * FROM storage_policy_checks
  UNION ALL
  SELECT * FROM meta_checks
) all_checks
ORDER BY sort_group, item;


-- ============================================================================
-- الاستعلام (2): تفاصيل سياسات RLS الحالية على الجداول الحرجة و Storage
-- يعرض جميع السياسات الموجودة حاليًا للتأكد من عدم وجود سياسات قديمة زائدة أو ثغرات.
-- ============================================================================
SELECT
  schemaname,
  tablename,
  policyname,
  cmd,
  roles,
  qual,
  with_check
FROM pg_policies
WHERE (schemaname = 'public' AND tablename IN (
    'profiles',
    'repositories',
    'comments',
    'api_keys',
    'content_reports',
    'moderation_actions'
  ))
  OR (schemaname = 'storage' AND tablename = 'objects')
ORDER BY schemaname, tablename, policyname;


-- ============================================================================
-- الاستعلام (3): فحص صلاحيات الجدول والأعمدة لـ public.api_keys
-- يتأكد من أن anon و authenticated لا يملكان حق قراءة عمود key_hash أو الكتابة على الجدول.
-- (يعيد صفوفًا فارغة بأمان إذا لم يكن الجدول موجودًا بعد)
-- ============================================================================
SELECT
  grantee,
  table_name,
  column_name,
  privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name = 'api_keys'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
ORDER BY grantee, privilege_type, column_name;


-- ============================================================================
-- الاستعلام (4): فحص Storage Buckets المطلوبة (avatars, covers, repo-files)
-- يتحقق من: public=true لـ avatars و covers، و public=false لـ repo-files، وحد الحجم.
-- ملاحظة: يتطلب وجود schema "storage" الافتراضي في Supabase.
-- ============================================================================
SELECT
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
FROM storage.buckets
WHERE id IN ('avatars', 'covers', 'repo-files')
ORDER BY id;


-- ============================================================================
-- الاستعلام (5): سجل Supabase Migrations الرسمي (إن كان متاحًا)
-- يعرض آخر الترحيلات المسجلة في supabase_migrations.schema_migrations.
-- ملاحظة: إذا ظهر في الاستعلام (1) أن supabase_migrations.schema_migrations = NOT_EXISTS
--        فتجاوز هذا الاستعلام.
-- ============================================================================
SELECT
  version,
  name
FROM supabase_migrations.schema_migrations
ORDER BY version;


-- ============================================================================
-- استعلام اختياري (معلّق): شغّله يدويًا فقط إذا أظهر الاستعلام (1) أن
-- public._huggingmind_migrations = EXISTS
-- ============================================================================
-- SELECT filename, version, applied_at
-- FROM public._huggingmind_migrations
-- ORDER BY filename;
