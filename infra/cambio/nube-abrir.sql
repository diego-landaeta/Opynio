-- En la NUBE, solo si se vuelve atrás: otra vez se puede escribir.
set transaction read write;
alter database postgres reset default_transaction_read_only;
select count(pg_terminate_backend(pid)) as conexiones_cortadas
  from pg_stat_activity where datname = 'postgres' and usename = 'authenticator' and pid <> pg_backend_pid();
