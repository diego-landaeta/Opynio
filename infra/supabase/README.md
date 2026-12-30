# Opynio: Supabase en nuestro servidor

Sustituye al proyecto de Supabase en la nube. Sale del montaje oficial (`self-hosted/v0.8.7`) y lleva solo lo que Opynio usa.

**Estado: en producción desde el 29/12/2026.** El ensayo de abajo borra la base: nunca en la carpeta que está en marcha.

| Servicio | Para qué | Memoria | Procesador |
| --- | --- | --- | --- |
| db | Postgres 17 | 900 MB | 0,45 |
| auth | Registro, acceso y Google | 128 MB | 0,15 |
| rest | La API de datos | 192 MB | 0,15 |
| realtime | Los avisos en vivo (`notifications`) | 384 MB | 0,25 |
| storage | Logos, avatares y fotos de reseñas | 320 MB | 0,10 |
| functions | Las Edge Functions de `supabase/functions` | 448 MB | 0,30 |
| api-gw | La puerta de entrada | 128 MB | 0,10 |
| **Total** | | **2,5 GB** | **1,5** |

El servidor tiene 2 núcleos y es compartido: siempre queda medio libre, y `cpu_shares: 256` hace que, si hay cola, pase antes lo que ya estaba.

El panel (`studio` y `meta`) no está encendido. Ocupa hasta 960 MB más: se levanta para mirar algo y se apaga.

## Qué cambia respecto al montaje oficial

- La base no publica puertos. La puerta de entrada escucha solo en `127.0.0.1:8300`; nginx pone el HTTPS delante.
- La puerta de entrada no lleva al panel ni a `postgres-meta`: esas rutas contestan 404.
- `FUNCTIONS_PUBLIC`: el montaje oficial pide JWT a todas las funciones o a ninguna. Aquí, como en la nube, las siete de `verify_jwt = false` van sin él.
- Sin analítica, pooler ni transformación de imágenes.
- No se carga `privileges.sql`: en la nube, las tablas nuevas de `public` nacen con permisos para la API y el código cuenta con ello.

## Arrancar

```bash
cd infra/supabase
cp .env.example .env && cp funciones.env.example funciones.env   # y rellenarlos
chmod 600 .env funciones.env
node comprobar.mjs
docker compose up -d
docker compose ps        # todos «healthy»
```

El panel, por túnel: `docker compose --profile panel up -d` en el servidor y `ssh -L 8301:127.0.0.1:8301 …` en el equipo. Al acabar, `docker compose --profile panel stop studio meta`.

## HTTPS

`nginx/api.opynio.com.conf` va a `/etc/nginx/sites-available/`. La primera vez, solo con el bloque del puerto 80, para poder pedir el certificado:

```bash
mkdir -p /var/www/api.opynio.com/.well-known/acme-challenge
certbot certonly --webroot -w /var/www/api.opynio.com -d api.opynio.com --deploy-hook "nginx -t && nginx -s reload"
```

Después, el fichero entero. Siempre `nginx -t` antes de recargar: el nginx es de todas las webs del servidor.

Entre prueba y prueba se cierra desde fuera, sin parar nada ni recargar nginx: `touch /var/www/api.opynio.com/CERRADO`. Para abrirla, se borra. Cerrada, tampoco salen los correos de acceso: Auth llama a su función por la dirección pública.

Para pasar las pruebas por la dirección pública: `API_BASE=https://api.opynio.com node ensayo/probar.mjs` (con Node 20, `node --experimental-websocket`).

## El ensayo

La copia es una carpeta con `opynio-completa.dump` (`pg_dump -Fc` de toda la base), `archivos.json` y `archivos/` (los dos, de `../cambio/traer-archivos.mjs`) y `huellas-nube.txt` (la salida de `ensayo/huellas.sql` en la nube, sacada a la vez que la copia). Lleva datos personales: nunca en GitHub.

1. `funciones.env` con **vacías** todas las que sacan algo fuera: las `STRIPE_*` (cobros), `MAKE_WEBHOOK_URL` (manda correos), `META_CAPI_TOKEN` (conversiones a Meta) y `CERTIFEX_REGISTRO_CLAVE` (altas desde Certifex). En `.env`, `GOOGLE_ACTIVO=false`. Se comprueba con `node comprobar.mjs --ensayo`, que lee los ficheros sin enseñar ningún valor.
2. `bash ensayo/cargar.sh <copia>`: sobre una base nueva, carga accesos, esquema y datos. No carga las tareas programadas (llaman a la producción actual) ni Vault (cifrado con la clave del otro proyecto). Al final compara el contenido de cada tabla con `huellas-nube.txt` y se para si algo no es igual; sin ese fichero, avisa de que no se ha comparado.
3. `docker compose up -d --wait` y `node ensayo/archivos.mjs <copia>`.
4. `ensayo/comparar.sql` en los dos lados: la salida tiene que ser idéntica. Cuenta filas y compara permisos, políticas y funciones; del contenido responde el paso 2. **Mirar sobre todo las líneas `ejecuta`**: una base nueva abre por defecto a cualquiera las funciones que se cargan en ella, y ahí se ve. `cargar.sh` ya lo evita.
5. `node ensayo/probar.mjs` (en el servidor, que lleva Node 20: `node --experimental-websocket ensayo/probar.mjs`): lectura anónima, alta y acceso, permisos, aviso en vivo, archivos, funciones y rutas cerradas.
6. Al acabar, `docker compose down -v` borra los datos.

Hecho en local y en el servidor el 29/12/2026, con la copia de ese día: carga sin errores en menos de un minuto, comparación idéntica en sus 593 líneas y las 22 pruebas bien.

Google, el pago y los correos van apagados en el ensayo: se probaron el día del cambio.

## El día del cambio y la vuelta atrás

Pasos, tiempos medidos y el comando para cambiar y volver: [`../cambio/README.md`](../cambio/README.md).
