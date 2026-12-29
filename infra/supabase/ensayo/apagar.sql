-- Justo después de cargar la copia, ANTES de levantar las funciones: ninguna tarea programada en el ensayo.
-- Sin esto, trial-ending-reminder y monthly_rescrape llamarían a la producción actual, que es la
-- dirección que llevan escrita.
SELECT cron.unschedule(jobid) FROM cron.job;
SELECT count(*) AS tareas_que_quedan FROM cron.job;
