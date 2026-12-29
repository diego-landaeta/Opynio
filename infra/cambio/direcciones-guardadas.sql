-- Direcciones de archivos guardadas con el dominio de la nube (el 29/12/2026, una: reviews.audio_url).
-- En el servidor nuevo, después de cargar la copia. Los archivos ya están allí, en la misma ruta.
begin;
update public.reviews
   set audio_url = replace(audio_url, 'https://hvtrrhxeqrsnjxhngdsj.supabase.co/', 'https://api.opynio.com/')
 where audio_url like 'https://hvtrrhxeqrsnjxhngdsj.supabase.co/%';
commit;
