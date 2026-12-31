#!/usr/bin/env bash
# De dónde sacan los datos la web, el mapa del sitio y el widget de Opynio.
#   cambiar-origen.sh estado            qué hay puesto ahora (no toca nada)
#   cambiar-origen.sh vps               pasar al Supabase de este servidor
#   cambiar-origen.sh nube              volver al proyecto de la nube
# Si algo falla a medias, lo deja como estaba. No copia datos: eso va antes (ver README).
set -Eeuo pipefail

ORIGEN="${ORIGEN_DIR:-/etc/nginx/snippets/opynio-origen}"
DIST="${DIST_DIR:-/var/www/web.opynio.com/public/dist}"
VERSIONES="${VERSIONES_DIR:-/var/www/web.opynio.com/origenes}"
CERRADO="${CERRADO_FICHERO:-/var/www/api.opynio.com/CERRADO}"
WEB="${WEB_URL:-https://web.opynio.com}"
SALUD_VPS="${SALUD_VPS:-http://127.0.0.1:8300/functions/v1/generate-sitemap}"
FICHEROS="index.html widget.js"
# Se pregunta a este nginx, sin pasar por Cloudflare: guarda widget.js hasta 4 horas y daría el viejo.
DIRECTO="${DIRECTO---resolve web.opynio.com:443:127.0.0.1}"

fallo() { echo "ALTO: $*" >&2; exit 1; }
actual() { basename "$(readlink "$ORIGEN/actual" 2>/dev/null || echo ninguno)"; }
# Cada fichero entra de una vez (mv en el mismo disco): nadie recibe media página.
poner_web() {
  local f
  for f in widget.js index.html; do
    cp -p "$VERSIONES/$1/$f" "$DIST/.$f.nuevo"
    mv -f "$DIST/.$f.nuevo" "$DIST/$f"
  done
}
poner_enlace() { ln -sfn "$1" "$ORIGEN/.actual.nuevo" && mv -Tf "$ORIGEN/.actual.nuevo" "$ORIGEN/actual"; }
web_puesta() {
  local v f igual
  for v in nube vps; do
    igual=si
    for f in $FICHEROS; do cmp -s "$DIST/$f" "$VERSIONES/$v/$f" || igual=no; done
    [ "$igual" = si ] && { echo "$v"; return; }
  done
  echo otra
}

destino="${1:-estado}"
if [ "$destino" = estado ]; then
  echo "mapa del sitio y widget: $(actual)"
  echo "web: $(web_puesta)"
  [ -e "$CERRADO" ] && echo "api.opynio.com: cerrada desde fuera" || echo "api.opynio.com: abierta"
  exit 0
fi
case "$destino" in nube|vps) ;; *) fallo "uso: cambiar-origen.sh estado|nube|vps" ;; esac

antes="$(actual)"
[ "$antes" = nube ] || [ "$antes" = vps ] || fallo "falta el enlace $ORIGEN/actual"
for f in $FICHEROS; do [ -s "$VERSIONES/$destino/$f" ] || fallo "falta $VERSIONES/$destino/$f"; done
# Todo lo que pide la página nueva tiene que estar ya subido.
grep -oE '/?assets/[A-Za-z0-9_.-]+\.(js|css)' "$VERSIONES/$destino/index.html" | sort -u | while read -r a; do
  [ -s "$DIST/${a#/}" ] || fallo "la página de «$destino» pide $a y no está en $DIST"
done
# Si alguien ha publicado la web después de preparar esto, la vuelta atrás borraría su trabajo.
[ "$(web_puesta)" != otra ] || fallo "la web publicada no es ninguna de las dos preparadas: hay que prepararlas otra vez"
if [ "$destino" = vps ]; then
  curl -fsS -o /dev/null --max-time 20 "$SALUD_VPS" || fallo "el Supabase de este servidor no contesta"
else
  # El mapa de la nube tarda hasta 20 s la primera vez. Se pide ya, sin esperarlo: la vuelta no se retrasa por él.
  mapa="$(sed -nE 's/^proxy_pass +([^;]+);.*/\1/p' "$ORIGEN/nube/sitemap.conf" || true)"
  { curl -fsS -o /dev/null --max-time 60 "$mapa" >/dev/null 2>&1 || true; } &
fi

inicio=$(date +%s%N)
cerrada=no; [ -e "$CERRADO" ] && cerrada=si
deshacer() {
  trap - ERR
  echo "Algo ha fallado: se deja como estaba ($antes)." >&2
  poner_enlace "$antes"; poner_web "$antes"
  [ "$cerrada" = si ] && touch "$CERRADO"
  nginx -t 2>/dev/null && nginx -s reload && sleep 1
  exit 1
}
trap deshacer ERR

[ "$destino" = vps ] && rm -f "$CERRADO"
poner_enlace "$destino"
nginx -t 2>/dev/null
nginx -s reload
poner_web "$destino"
sleep 1
curl -fsS $DIRECTO --max-time 10 "$WEB/widget.js" | cmp -s - "$DIST/widget.js"
# grep -c y no -q: -q corta a la primera línea, curl falla al seguir escribiendo y con pipefail parecería una avería.
mapa_bien() { curl -fsS $DIRECTO --max-time 30 "$WEB/sitemap.xml" 2>/dev/null | grep -c '<loc>' >/dev/null; }
if [ "$destino" = vps ]; then
  mapa_bien
elif ! mapa_bien; then
  # Al volver, el mapa solo avisa: deshacer la vuelta dejaría la web en el servidor del que se quiere salir.
  echo "AVISO: la vuelta está hecha, pero el mapa del sitio no ha contestado en 30 s. Mirarlo en unos minutos: $WEB/sitemap.xml" >&2
fi
trap - ERR
echo "Hecho: de $antes a $destino en $(( ($(date +%s%N) - inicio) / 1000000 )) ms, comprobación incluida."
[ "$destino" = nube ] && echo "api.opynio.com sigue abierta: quien tenga la página nueva sin recargar aún la usa. Cerrar: touch $CERRADO"
exit 0
