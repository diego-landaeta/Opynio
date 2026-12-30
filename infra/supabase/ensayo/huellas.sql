-- El contenido de cada tabla, resumido en «filas:huella», y por dónde va cada secuencia. Dos bases con las mismas
-- filas pero un solo dato distinto dan huellas distintas; comparar.sql, que cuenta filas, no lo vería.
-- En la nube, con la clave temporal de la copia y ya en solo lectura, justo después de pg_dump:
--   psql … -qAt -c 'set role supabase_read_only_user' -f - < ensayo/huellas.sql | LC_ALL=C sort > <copia>/huellas-nube.txt
-- En el servidor lo pasa y lo compara cargar.sh, recién cargada la copia.
-- Hora, fechas y search_path fijos: si no, cada lado escribe lo mismo de otra manera. Fuera queda storage.objects: sus
-- filas las crea ensayo/archivos.mjs al subir los archivos, con otras fechas. De ellos responde traer-archivos.mjs.
SET search_path = pg_catalog;
SET timezone = 'UTC';
SET datestyle = 'ISO';
SELECT 'huella' AS que, n.nspname || '.' || c.relname AS nombre,
       (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) || '':'' || md5(coalesce(string_agg(h, '''' ORDER BY h COLLATE "C"), '''')) AS c FROM (SELECT md5(t::text) AS h FROM %I.%I t) x', n.nspname, c.relname), false, true, '')))[1]::text AS valor
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind = 'r' AND (n.nspname = 'public' OR (n.nspname, c.relname) IN (('auth', 'users'), ('auth', 'identities'), ('auth', 'sessions'), ('auth', 'refresh_tokens'), ('auth', 'mfa_factors'), ('storage', 'buckets')))
UNION ALL
SELECT 'secuencia', schemaname || '.' || sequencename, coalesce(last_value, 0)::text FROM pg_sequences WHERE schemaname IN ('public', 'auth')
ORDER BY 1, 2;
