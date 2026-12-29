-- Qué se ha escrito en el servidor nuevo desde el cambio: es lo que se perdería al volver a la nube.
--   psql -v corte="'2026-12-30 08:00+00'" -f escrito-desde.sql
-- Solo mira tablas con created_at o updated_at; las demás se comparan con ensayo/comparar.sql.
select n.nspname || '.' || c.relname as tabla, string_agg(a.attname, ', ') as mira,
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I where %s', n.nspname, c.relname,
         string_agg(format('%I > %L::timestamptz', a.attname, :corte), ' or ')), false, true, '')))[1]::text::int as filas
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  join pg_attribute a on a.attrelid = c.oid and a.attname in ('created_at', 'updated_at') and not a.attisdropped
 where c.relkind in ('r', 'p') and (n.nspname = 'public' or (n.nspname, c.relname) in (('auth', 'users'), ('storage', 'objects')))
 group by n.nspname, c.relname
 order by filas desc, tabla;
