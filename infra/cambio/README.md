# Opynio: pasar la web al Supabase de nuestro servidor

**Hecho el 29/12/2026**: Opynio ya va con nuestro servidor. Esto queda para volver atrás o repetirlo, con lo que se corrigió esa noche. Cada paso que toca la web, el widget o el proyecto actual necesita el sí de Diego.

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

La comprobación pregunta a este nginx (`--resolve`), no a Cloudflare, que guarda `widget.js` hasta 4 horas y daría el viejo. Por lo mismo, quien visite una web con el widget puede recibir el de antes durante ese rato. No importa: los datos los pide a `web.opynio.com/widget-api`, que sí cambia al momento; solo su respaldo sigue siendo la nube.

## Antes del día (sin corte)

1. **Google**: añadir `https://api.opynio.com/auth/v1/callback` sin quitar la actual. En el servidor, `.env`: `GOOGLE_ACTIVO=true`, `GOOGLE_CLIENT_ID` y `GOOGLE_SECRET`.
2. **Stripe**: webhook nuevo a `https://api.opynio.com/functions/v1/stripe-webhook`, versión de API `2025-09-30.clover` (la misma que el actual), sin quitar el actual, con estos diez eventos:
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
5. **Claves**: `funciones.env` con los valores de producción y `node comprobar.mjs`. `SEND_EMAIL_HOOK_SECRET` va también ahí, con el mismo valor que en `.env`: sin ella no sale ningún correo de acceso. Los tres secretos de Vault (`cron_secret`, `brevo_api_key`, `send_email_hook_secret`) se crean después de cargar los datos.
6. **Quien llama desde fuera**: Certifex apunta las invitaciones a reseñar en la función `registrar-invitacion-externa`. Usa su propia dirección (`OPYNIO_REGISTRO_URL`): se cambia en el corte y se reinicia solo Certifex. `CERTIFEX_REGISTRO_CLAVE` es la misma.
7. **Copias de seguridad**: la nube las hacía sola. `copia-diaria.sh` guarda base y archivos en el servidor durante 14 días; se programa al abrir. Queda pendiente llevar una copia fuera del servidor.
8. **Avisar** de la hora. Mejor de madrugada en España y nunca entre el minuto 55 y el 5: a las en punto corre una tarea que aprueba reseñas.

## El corte

| # | Paso | Tiempo |
| --- | --- | --- |
| 1 | `touch /var/www/web.opynio.com/mantenimiento/ON`: la web enseña el aviso; el widget sigue con su copia | 1 s |
| 2 | En la nube, `tareas-parar.sql`, `nube-1-solo-lectura.sql` y `nube-2-cortar.sql`, de uno en uno | **4 s** |
| 3 | `comprobar-corte.mjs` contra la nube: una cuenta, un archivo y una reseña tienen que dar error 10 s seguidos. **Si no sale «Se puede copiar», no se sigue**. Si la nube contesta 402, ver [más abajo](#si-la-nube-está-cortada-por-cuota-402) | **16 s** |
| 4 | Copia de la base desde el servidor, con `pg_dump -Fc`, y enseguida `ensayo/huellas.sql` en la nube, guardado como `huellas-nube.txt` junto a la copia. La clave temporal de la nube dura 5 minutos: da para la copia y para comparar (paso 9), pero si algo se alarga hay que pedir otra | **61 s** |
| 5 | Copia de los archivos (son 6) con `traer-archivos.mjs`: si uno no llega entero, no hay copia | **14 s** |
| 6 | Base nueva y `ensayo/cargar.sh`. Al acabar compara el contenido con `huellas-nube.txt`: **si una tabla no es igual, se para** | **47 s** |
| 7 | Secretos de Vault, `direcciones-guardadas.sql` y `tareas-programadas.sql` (nacen paradas) | unos segundos |
| 8 | `docker compose up -d --wait` y `ensayo/archivos.mjs` | **1 min 2 s** |
| 9 | `ensayo/comparar.sql` en los dos lados: idénticos | **4 s** |
| 10 | `node --experimental-websocket ensayo/probar.mjs` (el servidor lleva Node 20) | **8 s** |
| 11 | Apuntar la hora del corte y `cambiar-origen.sh vps` | **1,6 s** |
| 12 | En Stripe, activar el webhook nuevo y desactivar el viejo. En Certifex, la dirección nueva | unos segundos |
| 13 | Con la web aún en mantenimiento, el equipo prueba entrar, Google, una reseña, un correo y un pago | 10 min |
| 14 | `tareas-encender.sql` en el servidor, programar la copia diaria, quitar `mantenimiento/ON` y hacer la primera copia (9 s) | 10 s |

Las máquinas suman unos **4 minutos**. Con lo que se hace a mano y las pruebas, contar con **30 minutos** de aviso en la web.

`comparar.sql` va antes que `probar.mjs`, que crea y borra una cuenta de prueba. Mira filas, permisos, políticas y funciones; el contenido lo mira `huellas.sql`, y solo puede ser justo después de cargar: el paso 7 cambia direcciones y al arrancar los servicios ya se escribe.

### Si la nube está cortada por cuota (402)

Pasó el día del cambio: sin cuota, la nube contesta 402 en datos, acceso, archivos y funciones. La base sigue leyéndose, por conexión directa y por la API de gestión, así que el corte se puede hacer igual:

- **Paso 2**: el mismo. El 402 no lo sustituye: se quita al ampliar el plan o al cambiar de mes, y no para a quien entra directo a la base.
- **Paso 3**: `comprobar-corte.mjs` acepta el 402 de cuota como «por aquí no se escribe», pero pide además `SUPABASE_PAT` para ver en la base que los dos candados están puestos. Sin eso no da el visto bueno.
- **Paso 5**: los archivos no se pueden bajar; lo que llega es el error. Vale una copia anterior si `traer-archivos.mjs <carpeta> comprobar` dice que tiene los mismos. Por eso conviene hacer esa copia unos días antes.
- **Volver atrás no sirve** mientras siga cortada: la web leería el 402. Antes habría que ampliar el plan.

### Por qué la nube se cierra con dos candados

- La base en solo lectura vale para Auth, Storage y quien entre directo, pero solo en conexiones nuevas: por eso `nube-2-cortar.sql` corta las abiertas. `postgres` tiene permiso para cortar todas menos las de `supabase_admin`, que son de la plataforma.
- La API de datos (PostgREST) abre cada escritura pidiendo «lectura y escritura», y eso se salta el solo lectura de la base. Va aparte, con una función que se ejecuta antes de cada petición y la deja en solo lectura. Tarda unos segundos en hacer efecto, y de ahí la comprobación.
- Leer funciona todo el rato: ni la web ni los widgets se quedan sin datos.

## Vuelta atrás

| # | Paso | Tiempo |
| --- | --- | --- |
| 1 | `cambiar-origen.sh nube` | **1,1 s** |
| 2 | En la nube, `nube-abrir.sql`, `nube-2-cortar.sql` y `tareas-encender.sql`; en el servidor, `tareas-parar.sql` | **3 s** |
| 3 | En Stripe, activar el webhook viejo y desactivar el nuevo. En Certifex, la dirección de antes | unos segundos |
| 4 | `touch /var/www/api.opynio.com/CERRADO` | 1 s |

- **Antes del paso 14 no se pierde nada**: la web estaba en mantenimiento. Es el momento de decidir.
- **Después, lo escrito en el servidor no pasa solo a la nube.** `escrito-desde.sql` dice cuántas filas hay de cada tabla desde la hora del corte. Si hay reseñas, altas o pagos, se pasan a mano antes de volver.
- Los avisos que Stripe no pudo entregar se reenvían desde su panel.
- Quien tenga la sesión abierta sigue dentro al cambiar: se conserva el nombre con el que el navegador la guarda y el servidor firma con la misma clave. Al volver atrás, a quien haya entrado o renovado la sesión en el servidor nuevo le tocará entrar otra vez.
- El proyecto de la nube no se apaga. Los widgets guardados en caché en webs de clientes lo pueden usar unos días como respaldo, y leer sigue pudiendo. Una página abierta desde antes del corte no podrá guardar hasta que se recargue.

## Cómo se ha probado

- El cambio de verdad, el 29/12/2026, con la nube cortada por cuota: cierre, copia, contenido idéntico, cambio, y después entrar, Google, correos, una reseña, el pago hasta la pantalla de Stripe y una suscripción de prueba.
- `prueba/probar-cuota.mjs`, sin Docker, contra una nube de mentira: abierta, en solo lectura y con 402. No da el visto bueno si la base no está cerrada, y ningún error se guarda como archivo.
- `prueba/probar.sh`, en un nginx 1.18 desechable (la versión del servidor): cambio, vuelta y cinco averías (servidor caído, fichero que falta, nginx que no valida, mapa que falla y web publicada después). En las cinco se queda todo como estaba. Y dos al volver: el mapa de la nube tarda 40 s o no contesta. La vuelta se hace igual y sale un aviso, porque deshacerla dejaría la web en el servidor del que se quiere salir.
- La web compilada con `api.opynio.com`, contra los datos del ensayo, a 1280 y 375 px: portada, buscador, empresas y acceso. Ninguna petición a la nube y ningún error.
- El mapa del sitio, igual en los dos lados: 1.386 direcciones. La nube tardó 6,2 s y el servidor 0,5 s.
- Los SQL del servidor nuevo, en el ensayo, dentro de una transacción que se deshace.
- El cierre de la nube, en el ensayo, con `prueba/probar-corte.sh`: 15 clientes creando cuentas, subiendo archivos y guardando datos sin parar mientras se congela y se abre. Desde el visto bueno de la comprobación no entró nada, las lecturas no fallaron ni una vez y el ensayo quedó como estaba.

**Sin probar:** abrir otra vez la nube de verdad con `nube-abrir.sql` (solo en el ensayo).
