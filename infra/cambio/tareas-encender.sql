-- Todas menos monthly_rescrape: llama a una función que ya no existe. Si está en la base, se queda como esté (parada).
select cron.alter_job(jobid, active := true) from cron.job where jobname is distinct from 'monthly_rescrape'; select jobname, active from cron.job order by 1;
