-- La misma consulta en los dos lados; las dos salidas tienen que ser iguales.
SELECT 'filas' AS que, c.relname AS nombre,
       (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text AS valor
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r', 'p') AND (n.nspname = 'public' OR (n.nspname, c.relname) IN (('auth', 'users'), ('auth', 'identities'), ('storage', 'buckets'), ('storage', 'objects')))
UNION ALL
SELECT 'rls', relname, relrowsecurity::text FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')
UNION ALL
SELECT 'politica', schemaname || '.' || tablename || '.' || policyname, md5(concat_ws('|', cmd, permissive, roles::text, qual, with_check)) FROM pg_policies WHERE schemaname IN ('public', 'storage')
UNION ALL
SELECT 'permiso', table_name || '.' || grantee, string_agg(privilege_type, ',' ORDER BY privilege_type) FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated', 'service_role') GROUP BY 2
UNION ALL
SELECT 'funcion', p.oid::regprocedure::text, md5(p.prosrc || p.prosecdef::text || coalesce(p.proconfig::text, '') || coalesce(p.proacl::text, '')) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
UNION ALL
SELECT 'disparador', tgrelid::regclass::text || '.' || tgname, md5(pg_get_triggerdef(oid)) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text !~ '^(cron|net|realtime|_realtime|vault|supabase_functions)\.'
UNION ALL
SELECT 'indice', indexname, md5(indexdef) FROM pg_indexes WHERE schemaname = 'public'
ORDER BY 1, 2, 3;
