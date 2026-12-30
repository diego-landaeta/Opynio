-- En la NUBE, después de nube-1-solo-lectura.sql o de nube-abrir.sql: corta las conexiones abiertas para que
-- vuelvan con el ajuste nuevo. Lo que estuviera a medio escribir se deshace. Entran todos los usuarios
-- (supabase_auth_admin, supabase_storage_admin, postgres…) menos dos:
--  · authenticator, la API de datos: a ella la para corte.solo_lectura(), también en lo que ya tiene abierto.
--    Cortarla no hace falta y la deja sin leer hasta un minuto;
--  · supabase_admin: es superusuario, no se puede cortar. Es de la plataforma y no escribe datos de Opynio.
-- El fichero entero de una vez, en una sola transacción (en psql, con -1). El resultado son las conexiones de
-- antes que siguen vivas: tiene que salir VACÍO. Si no, repetir. Por la API de gestión, cuando la última consulta
-- sale vacía llega el resultado de una anterior: hay que preguntarla aparte, con la hora de antes de cortar en lugar
-- de now().
select count(pg_terminate_backend(a.pid, 5000))
  from pg_stat_activity a join pg_roles r on r.rolname = a.usename
 where a.backend_type = 'client backend' and a.datname = current_database()
   and not r.rolsuper and a.usename <> 'authenticator' and a.pid <> pg_backend_pid();
select pg_stat_clear_snapshot();
select a.usename as sigue_de_antes, count(*) as conexiones
  from pg_stat_activity a join pg_roles r on r.rolname = a.usename
 where a.backend_type = 'client backend' and a.datname = current_database() and a.backend_start < now()
   and not r.rolsuper and a.usename <> 'authenticator' and a.pid <> pg_backend_pid()
 group by a.usename;
