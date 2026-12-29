-- En la NUBE, al empezar el corte: se puede leer, no escribir. Así la copia no pierde nada y las páginas
-- abiertas de antes no guardan datos en el sitio viejo. Las conexiones abiertas se cortan para que lo cojan.
alter database postgres set default_transaction_read_only = on;
select count(pg_terminate_backend(pid)) as conexiones_cortadas
  from pg_stat_activity where datname = 'postgres' and usename = 'authenticator' and pid <> pg_backend_pid();
