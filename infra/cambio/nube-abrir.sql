-- En la NUBE, solo si se vuelve atrás: otra vez se puede escribir. Después, nube-2-cortar.sql.
begin read write;
alter role authenticator reset pgrst.db_pre_request;
alter database postgres reset default_transaction_read_only;
notify pgrst, 'reload config';
commit;
-- El esquema «corte» se borra aparte, cuando ya se escriba bien (si se borra antes, la API de datos da error un
-- momento):  drop schema corte cascade;
