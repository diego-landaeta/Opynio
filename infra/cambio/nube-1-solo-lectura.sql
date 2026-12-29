-- En la NUBE, al empezar el corte: se puede leer, no escribir. Ejecutar SOLO este fichero y esperar a que
-- acabe; después, nube-2-cortar.sql. Juntos no valdría: las conexiones volverían antes de guardarse el cambio.
--
-- Hacen falta las dos cosas:
--  · la base entera en solo lectura, para Auth, Storage y quien entre directo;
--  · la API de datos aparte: abre cada escritura pidiendo «lectura y escritura», y eso se salta lo anterior.
begin;
create schema if not exists corte;
create or replace function corte.solo_lectura() returns void language plpgsql set search_path = '' as $f$
begin
  perform set_config('transaction_read_only', 'on', true);
end $f$;
grant usage on schema corte to anon, authenticated, service_role;
grant execute on function corte.solo_lectura() to anon, authenticated, service_role;
alter role authenticator set pgrst.db_pre_request = 'corte.solo_lectura';
alter database postgres set default_transaction_read_only = on;
notify pgrst, 'reload config';
commit;
