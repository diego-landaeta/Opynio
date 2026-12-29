-- Las cuatro tareas programadas, en el servidor nuevo. Se crean PARADAS: en el ensayo no deben correr,
-- y el día del cambio se encienden cuando las de la nube ya están paradas (tareas-encender.sql).
-- Las dos que llaman a funciones van por la red interna: no dependen de internet ni del dominio.
-- Antes: el secreto «cron_secret» en Vault (lo crea 20261027120000_pg_net_tareas_programadas.sql).
begin;
select cron.schedule('approve_pending_reviews_hourly', '0 * * * *', 'select public.approve_old_pending_reviews();');
select cron.schedule('monthly_ai_credit_reset', '0 3 * * *', 'select public.reset_monthly_ai_credits();');
select cron.schedule(nombre, cuando, format($cmd$
  select net.http_post(
    url := 'http://api-gw:8000/functions/v1/%s',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret' limit 1)),
    body := '{}'::jsonb, timeout_milliseconds := %s);
$cmd$, funcion, espera))
from (values
  ('monthly_rescrape', '0 0 1 * *', 'monthly-rescrape-job', 540000),
  ('trial-ending-reminder-daily', '0 9 * * *', 'trial-ending-reminder', 300000)
) t(nombre, cuando, funcion, espera);
select cron.alter_job(jobid, active := false) from cron.job;
commit;
select jobname, schedule, active from cron.job order by 1;
