#!/usr/bin/env bash
# Prueba el cambio y la vuelta atrás en un nginx 1.18 desechable, la versión del servidor.
#   docker run --rm -v "$PWD/infra/cambio:/cambio:ro" nginx:1.18 bash /cambio/prueba/probar.sh
set -uo pipefail
export WEB_URL=http://127.0.0.1
S=/etc/nginx/snippets/opynio-origen; D=/var/www/web.opynio.com/public/dist; V=/var/www/web.opynio.com/origenes; C=/var/www/api.opynio.com/CERRADO
mkdir -p /etc/nginx/snippets "$D/assets" "$V"/{nube,vps} /var/www/api.opynio.com /var/cache/nginx
cp -r /cambio/nginx/opynio-origen "$S"; ln -s nube "$S/actual"; touch "$C"
# La nube de mentira es otro puerto; lo demás del fichero queda igual.
sed -i 's#https://hvtrrhxeqrsnjxhngdsj.supabase.co/#http://127.0.0.1:8301/#; /proxy_ssl/d' "$S"/nube/*.conf
cp /cambio/nginx/opynio-widget-cache.conf /etc/nginx/conf.d/; rm -f /etc/nginx/conf.d/default.conf; cp /cambio/prueba/nginx.conf /etc/nginx/nginx.conf
for v in nube vps; do echo "<script src=\"/assets/index-$v.js\">" > "$V/$v/index.html"; echo "widget $v" > "$V/$v/widget.js"; echo x > "$D/assets/index-$v.js"; done
cp "$V"/nube/* "$D/"; nginx
mal=0
ver() { if [ "$2" = "$3" ]; then echo "bien  $1"; else echo "MAL   $1: «$2», se esperaba «$3»"; mal=1; fi; }
todo() { # todo <nube|vps> <host> <cuándo>
  ver "$3: mapa" "$(curl -s $WEB_URL/sitemap.xml)" "<loc>$1 $2</loc>"
  ver "$3: widget-api" "$(curl -s $WEB_URL/widget-api)" "$1 $2"
  ver "$3: página" "$(curl -s $WEB_URL/ | grep -oE 'nube|vps')" "$1"
  ver "$3: widget.js" "$(curl -s $WEB_URL/widget.js)" "widget $1"
}
N=hvtrrhxeqrsnjxhngdsj.supabase.co; A=api.opynio.com; X=/cambio/cambiar-origen.sh
todo nube $N "al empezar"
bash $X vps; ver "cambio" $? 0; todo vps $A "tras el cambio"; ver "api abierta" "$([ -e $C ] && echo no || echo si)" si
bash $X nube; ver "vuelta atrás" $? 0; todo nube $N "tras volver"; touch $C
touch /tmp/vps-caido; bash $X vps 2>/dev/null; ver "servidor caído: no cambia" $? 1; todo nube $N "servidor caído"; rm /tmp/vps-caido
mv "$D/assets/index-vps.js" /tmp/; bash $X vps 2>/dev/null; ver "falta un fichero: no cambia" $? 1; todo nube $N "falta un fichero"; mv /tmp/index-vps.js "$D/assets/"
echo "roto" >> "$S/vps/widget.conf"; bash $X vps 2>/dev/null; ver "nginx no valida: se deshace" $? 1; todo nube $N "nginx no valida"; ver "sigue cerrada" "$([ -e $C ] && echo si || echo no)" si; sed -i '$d' "$S/vps/widget.conf"
sed -i 's/generate-sitemap/no-existe/' "$S/vps/sitemap.conf"; bash $X vps 2>/dev/null; ver "el mapa falla: se deshace" $? 1; todo nube $N "el mapa falla"; sed -i 's/no-existe/generate-sitemap/' "$S/vps/sitemap.conf"
# El mapa de la nube tarda 40 s, más que los 30 s que esperan el guion y nginx: la vuelta se hace igual y solo avisa.
cat > /tmp/lento.pl <<'PERL'
use IO::Socket::INET; $SIG{CHLD} = 'IGNORE';
my $s = IO::Socket::INET->new(LocalAddr => '127.0.0.1', LocalPort => 8302, Listen => 5, ReuseAddr => 1) or die;
while (my $c = $s->accept) { next if fork; <$c>; sleep 40; print $c "HTTP/1.0 200 OK\r\n\r\n<loc>nube lenta</loc>"; exit; }
PERL
perl /tmp/lento.pl & lento=$!
bash $X vps >/dev/null; ver "antes del mapa lento" $? 0
sed -i 's#127.0.0.1:8301#127.0.0.1:8302#' "$S/nube/sitemap.conf"; bash $X nube 2>/tmp/aviso; ver "mapa lento al volver: vuelve igual" $? 0
ver "mapa lento: avisa" "$(grep -c '^AVISO' /tmp/aviso)" 1; ver "mapa lento: página" "$(curl -s $WEB_URL/ | grep -oE 'nube|vps')" nube; ver "mapa lento: widget-api" "$(curl -s $WEB_URL/widget-api)" "nube $N"; ver "mapa lento: widget.js" "$(curl -s $WEB_URL/widget.js)" "widget nube"
kill $lento; bash $X vps >/dev/null; bash $X nube 2>/tmp/aviso; ver "mapa caído al volver: vuelve igual" $? 0; ver "mapa caído: avisa" "$(grep -c '^AVISO' /tmp/aviso)" 1
sed -i 's#127.0.0.1:8302#127.0.0.1:8301#' "$S/nube/sitemap.conf"; nginx -s reload; sleep 1; todo nube $N "mapa recuperado"
echo "otra versión" > "$D/index.html"; bash $X vps 2>/dev/null; ver "web publicada después: no cambia" $? 1; ver "web publicada después: intacta" "$(cat $D/index.html)" "otra versión"
[ $mal = 0 ] && echo "TODO BIEN" || echo "HAY FALLOS"; exit $mal
