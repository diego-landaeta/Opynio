-- La misma consulta en los dos lados; las dos salidas tienen que ser iguales. De los datos solo cuenta filas: que lo de
-- dentro sea lo mismo se mira antes, con huellas.sql.
-- El search_path fijo hace que los dos lados escriban igual las políticas.
SET search_path = pg_catalog;
SELECT 'filas' AS que, c.relname AS nombre,
       (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text AS valor
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r', 'p') AND (n.nspname = 'public' OR (n.nspname, c.relname) IN (('auth', 'users'), ('auth', 'identities'), ('storage', 'buckets'), ('storage', 'objects')))
UNION ALL
SELECT 'rls', relname, relrowsecurity::text FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')
UNION ALL
SELECT 'politica', schemaname || '.' || tablename || '.' || policyname, md5(concat_ws('|', cmd, permissive, roles::text, qual, with_check)) FROM pg_policies WHERE schemaname IN ('public', 'storage')
UNION ALL
SELECT 'permiso', c.relname || '.' || a.grantee::regrole::text, string_agg(a.privilege_type, ',' ORDER BY a.privilege_type) FROM pg_class c, aclexplode(c.relacl) a WHERE c.relnamespace = 'public'::regnamespace AND a.grantee <> 0 AND a.grantee::regrole::text IN ('anon', 'authenticated', 'service_role') GROUP BY 2
UNION ALL
SELECT 'funcion', p.oid::regprocedure::text, md5(p.prosrc || p.prosecdef::text || coalesce(p.proconfig::text, '')) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
UNION ALL
-- Quién puede ejecutar cada función. Si aquí sale alguien de más, la función ha quedado abierta.
SELECT 'ejecuta', p.oid::regprocedure::text, string_agg(coalesce(r.rolname, 'cualquiera'), ',' ORDER BY r.rolname) FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a LEFT JOIN pg_roles r ON r.oid = a.grantee WHERE p.pronamespace = 'public'::regnamespace AND coalesce(r.rolname, '') NOT IN ('postgres', 'supabase_admin') GROUP BY p.oid
UNION ALL
SELECT 'disparador', n.nspname || '.' || c.relname || '.' || t.tgname, md5(pg_get_triggerdef(t.oid)) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT t.tgisinternal AND (n.nspname = 'public' OR (n.nspname, c.relname) = ('auth', 'users'))
UNION ALL
SELECT 'indice', indexname, md5(indexdef) FROM pg_indexes WHERE schemaname = 'public'
ORDER BY 1, 2, 3;
