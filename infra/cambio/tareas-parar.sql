select cron.alter_job(jobid, active := false) from cron.job; select jobname, active from cron.job order by 1;
