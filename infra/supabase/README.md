# Opynio: Supabase en nuestro servidor

Sustituye al proyecto de Supabase en la nube. Sale del montaje oficial (`self-hosted/v0.8.7`) y lleva solo lo que Opynio usa.

**Estado: preparado para el ensayo. No está instalado en ningún servidor y no toca producción.**

| Servicio | Para qué | Tope |
| --- | --- | --- |
| db | Postgres 17 | 900 MB |
| auth | Registro, acceso y Google | 128 MB |
| rest | La API de datos | 192 MB |
| realtime | Los avisos en vivo (`notifications`) | 384 MB |
| storage | Logos, avatares y fotos de reseñas | 320 MB |
| functions | Las Edge Functions de `supabase/functions` | 448 MB |
| api-gw | La puerta de entrada | 128 MB |
| **Total** | | **2,5 GB** |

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

## El ensayo

1. `funciones.env` con las claves de correo y cobro **vacías**, y `GOOGLE_ACTIVO=false`.
2. Levantar solo la base: `docker compose up -d db`.
3. Cargar la copia: roles, esquema y datos, con el `supabase db dump` del proyecto actual.
4. `ensayo/apagar.sql`: borra las tareas programadas. Las que hay llaman a la producción actual.
5. Crear en Vault `cron_secret`, `brevo_api_key` y `send_email_hook_secret` con valores de prueba. Los de la copia no se pueden leer: están cifrados con la clave del proyecto actual.
6. Subir los 6 archivos por la API de Storage, no copiándolos al disco.
7. `docker compose up -d` y `ensayo/comparar.sql` en los dos lados: la salida tiene que ser idéntica.
8. Probar entrar con una cuenta de prueba, leer una ficha, publicar una reseña, el widget y un aviso en vivo.

## El día del cambio

- Google: añadir `https://api.opynio.com/auth/v1/callback` antes de cambiar nada.
- Stripe: webhook nuevo hacia `https://api.opynio.com/functions/v1/stripe-webhook`, con su propio secreto de firma.
- Tareas programadas: volver a crearlas. `monthly_rescrape` y `trial-ending-reminder-daily` llevan escrita la dirección antigua.
- La web: `VITE_SUPABASE_URL`, el valor de reserva de `constants.ts` y los `preconnect` de `index.html`.
- El widget: `API_URL` de `public/widget.js`, subiendo su versión.
- Parar las escrituras, repetir la copia y comparar antes de abrir.
- El proyecto antiguo sigue encendido unos días, por las webs con el widget guardado en caché.

## Vuelta atrás

Mientras el proyecto antiguo siga encendido, basta con volver a publicar la web y el widget anteriores. Lo escrito en el servidor nuevo desde el cambio no pasa solo al antiguo: decidirlo pronto.
