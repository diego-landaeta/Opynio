# Opynio: pasar la web al Supabase de nuestro servidor

Nada de esto está publicado. Cada paso que toca la web, el widget o el proyecto actual necesita el sí de Diego.

La web, el mapa del sitio, el prerender y el widget se cambian con **un solo comando**, y con el mismo se vuelve:

```bash
cambiar-origen.sh estado    # qué hay puesto
cambiar-origen.sh vps       # pasar a api.opynio.com
cambiar-origen.sh nube      # volver
```

| Pieza | Cómo sabe a dónde ir |
| --- | --- |
| Web | `VITE_SUPABASE_URL` al compilar. Es la única variable: `vite.config.ts` la lleva también a `index.html` y a `widget.js` |
| Prerender | Abre la propia web: cambia con ella |
| Mapa del sitio y datos del widget | nginx, enlace `opynio-origen/actual` → `nube` o `vps` |
| Widget sin caché (respaldo) | La dirección de `widget.js`, puesta al compilar. No cambia de versión |

Si falta un fichero, si el servidor no contesta o si nginx no valida, el comando no cambia nada. Si falla a medias, se deshace solo.

## Antes del día (sin corte)

1. **Google**: añadir `https://api.opynio.com/auth/v1/callback` sin quitar la actual. En el servidor, `.env`: `GOOGLE_ACTIVO=true`, `GOOGLE_CLIENT_ID` y `GOOGLE_SECRET`.
2. **Stripe**: webhook nuevo a `https://api.opynio.com/functions/v1/stripe-webhook`, versión de API `2024-06-20`, sin quitar el actual, con estos diez eventos:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `charge.refunded`, `charge.dispute.created`.
   Tiene su propio secreto de firma: va en `STRIPE_WEBHOOK_SIGNING_SECRET` de `funciones.env`. Primero en modo test. El de verdad se crea **desactivado** y se activa en el corte.
3. **Web**: compilar el mismo código que esté publicado, más esta rama, con `VITE_SUPABASE_URL=https://api.opynio.com` y el resto de variables de producción. Subir `assets/` a `public/dist/assets` (los nombres no chocan con los actuales) y dejar las dos versiones preparadas:
   ```bash
   cd /var/www/web.opynio.com && mkdir -p origenes/nube origenes/vps
   cp -p public/dist/index.html public/dist/widget.js origenes/nube/     # lo que hay ahora, tal cual
   # en origenes/vps/ van index.html y widget.js de la compilación nueva
   ```
   Si después alguien publica la web, hay que repetirlo; el comando lo detecta y se para.
4. **nginx**: copiar `nginx/opynio-origen` a `/etc/nginx/snippets/`, `ln -s nube /etc/nginx/snippets/opynio-origen/actual`, cambiar `conf.d/opynio-widget-cache.conf` por el de aquí y, en `web.opynio.com`, poner `include /etc/nginx/snippets/opynio-origen/actual/sitemap.conf;` en lugar de las tres líneas que llevan la dirección (`proxy_pass`, `proxy_ssl_server_name` y `Host`). Con copia de los dos ficheros, `nginx -t` y recarga. El resultado es el mismo que ahora: sigue yendo a la nube.
5. **Claves**: `funciones.env` con los valores de producción y `node comprobar.mjs`. Los tres secretos de Vault (`cron_secret`, `brevo_api_key`, `send_email_hook_secret`) se crean después de cargar los datos.
6. **Avisar** de la hora. Mejor de madrugada en España y nunca entre el minuto 55 y el 5: a las en punto corre una tarea que aprueba reseñas.

## El corte

| # | Paso | Tiempo |
| --- | --- | --- |
| 1 | `touch /var/www/web.opynio.com/mantenimiento/ON`: la web enseña el aviso; el widget sigue con su copia | 1 s |
| 2 | En la nube, `tareas-parar.sql` y después `nube-solo-lectura.sql` | sin medir |
| 3 | Copia de la base desde el servidor, con `pg_dump -Fc` | **57 s** |
| 4 | Copia de los archivos (son 6) | unos segundos |
| 5 | Base nueva y `ensayo/cargar.sh` | **1 min 43 s** |
| 6 | Secretos de Vault, `direcciones-guardadas.sql` y `tareas-programadas.sql` (nacen paradas) | unos segundos |
| 7 | `docker compose up -d --wait` y `ensayo/archivos.mjs` | **1 min 2 s** |
| 8 | `ensayo/comparar.sql` en los dos lados: idénticos | **10 s** |
| 9 | `ensayo/probar.mjs` | **12 s** |
| 10 | Apuntar la hora del corte y `cambiar-origen.sh vps` | **1,3 s** |
| 11 | En Stripe, activar el webhook nuevo y desactivar el viejo | a mano |
| 12 | Con la web aún en mantenimiento, el equipo prueba entrar, Google, una reseña, un correo y un pago | 10 min |
| 13 | `tareas-encender.sql` en el servidor y quitar `mantenimiento/ON` | 1 s |

Las máquinas suman unos **5 minutos y medio**. Con lo que se hace a mano y las pruebas, contar con **30 minutos** de aviso en la web.

`comparar.sql` va antes que `probar.mjs`, que crea y borra una cuenta de prueba.

## Vuelta atrás

| # | Paso | Tiempo |
| --- | --- | --- |
| 1 | `cambiar-origen.sh nube` | **1,1 s** |
| 2 | En la nube, `nube-abrir.sql` y `tareas-encender.sql`; en el servidor, `tareas-parar.sql` | sin medir |
| 3 | En Stripe, activar el webhook viejo y desactivar el nuevo | a mano |
| 4 | `touch /var/www/api.opynio.com/CERRADO` | 1 s |

- **Antes del paso 13 no se pierde nada**: la web estaba en mantenimiento. Es el momento de decidir.
- **Después, lo escrito en el servidor no pasa solo a la nube.** `escrito-desde.sql` dice cuántas filas hay de cada tabla desde la hora del corte. Si hay reseñas, altas o pagos, se pasan a mano antes de volver.
- Los avisos que Stripe no pudo entregar se reenvían desde su panel.
- Quien tenga la sesión abierta sigue dentro al cambiar: se conserva el nombre con el que el navegador la guarda y el servidor firma con la misma clave. Al volver atrás, a quien haya entrado o renovado la sesión en el servidor nuevo le tocará entrar otra vez.
- El proyecto de la nube no se apaga. Los widgets guardados en caché en webs de clientes lo pueden usar unos días como respaldo, y leer sigue pudiendo. Una página abierta desde antes del corte no podrá guardar hasta que se recargue.

## Cómo se ha probado

- `prueba/probar.sh`, en un nginx 1.18 desechable (la versión del servidor): cambio, vuelta y cinco averías (servidor caído, fichero que falta, nginx que no valida, mapa que falla y web publicada después). En las cinco se queda todo como estaba.
- La web compilada con `api.opynio.com`, contra los datos del ensayo, a 1280 y 375 px: portada, buscador, empresas y acceso. Ninguna petición a la nube y ningún error.
- El mapa del sitio, igual en los dos lados: 1.386 direcciones. La nube tardó 6,2 s y el servidor 0,5 s.
- Los SQL del servidor nuevo, en el ensayo, dentro de una transacción que se deshace.

**Sin probar:** los dos SQL que se ejecutan en la nube, entrar con Google, un correo y un pago.
