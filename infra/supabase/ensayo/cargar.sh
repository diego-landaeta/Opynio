#!/usr/bin/env bash
# bash ensayo/cargar.sh <carpeta de la copia>   — mete la copia completa en una base RECIÉN creada.
# `auth` y `storage` los crean sus propios servicios: de ahí solo se cargan los datos. No se cargan ni las
# tareas programadas (llamarían a la producción actual) ni Vault (cifrado con la clave del otro proyecto).
set -euo pipefail
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")/.."
copia="${1:?falta la carpeta de la copia}"
sql() { docker compose exec -T db psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
restaura() { docker compose exec -T db sh -c "PGOPTIONS='${2:-}' pg_restore -U supabase_admin -d postgres --exit-on-error -L /tmp/copia/$1 /tmp/copia/base.dump"; }

# Storage crea aquí sus tablas. Con su tope de siempre (0,10) tarda más de un minuto: se le sube solo para esto.
docker compose up -d db auth storage
docker update --cpus 0.5 "$(docker compose ps -q storage)" >/dev/null
docker compose up -d --wait db auth storage
docker update --cpus 0.1 "$(docker compose ps -q storage)" >/dev/null
[ "$(sql -c "select count(*) from pg_class where relnamespace='public'::regnamespace and relkind='r'")" = 0 ] || { echo 'La base ya tiene tablas en public: esto solo se hace sobre una base nueva.'; exit 1; }
docker compose stop auth storage

trap 'docker compose exec -T db rm -rf /tmp/copia' EXIT
docker compose exec -T db mkdir -p /tmp/copia
docker compose cp "$copia/opynio-completa.dump" db:/tmp/copia/base.dump
docker compose exec -T db sh -s <<'DENTRO'
set -e; cd /tmp/copia; n='^[0-9]+; [0-9]+ [0-9]+'
pg_restore -l base.dump > todo
grep -E "$n EXTENSION - (pg_cron|pg_net|pgcrypto|uuid-ossp|pg_stat_statements) " todo > 1-extensiones
grep -E "$n (TABLE DATA (auth|storage buckets )|SEQUENCE SET auth )" todo | grep -vE ' auth schema_migrations ' > 2-accesos
{ grep -E "$n ([A-Z][A-Z ]* )(public|supabase_migrations) " todo
  grep -E "$n SCHEMA - supabase_migrations |$n ACL - SCHEMA public |$n PUBLICATION TABLE public supabase_realtime " todo
  grep -E "$n (TRIGGER auth users|POLICY storage objects) " todo; } | sort -u > quiero
grep -xF -f quiero todo > 3-opynio
DENTRO
restaura 1-extensiones
restaura 2-accesos '-c session_replication_role=replica'
# Lo que crea supabase_admin nace aquí con permisos para anon y authenticated, y pg_restore no se los quita:
# quedarían abiertas funciones como cron_secret(). Se vacían antes; los de la nube vienen en la copia y entran al final.
for que in tables sequences functions; do sql -c "alter default privileges for role supabase_admin in schema public revoke all on $que from anon, authenticated, service_role, postgres"; done
restaura 3-opynio
sql < ensayo/apagar.sql
sql -c 'analyze'
# Que lo de dentro sea lo mismo, no solo el número de filas. Aquí y no después: en cuanto arrancan los servicios o se
# cambian las direcciones guardadas, los dos lados dejan de ser idénticos.
sql < ensayo/huellas.sql | LC_ALL=C sort > "$copia/huellas-servidor.txt"
if [ -s "$copia/huellas-nube.txt" ]; then
  diff "$copia/huellas-nube.txt" "$copia/huellas-servidor.txt" || { echo 'ALTO: el contenido NO es igual (<, la nube; >, este servidor).'; exit 1; }
  echo "Contenido idéntico: $(wc -l < "$copia/huellas-servidor.txt") tablas y secuencias."
else
  echo "AVISO: contenido sin comparar, falta $copia/huellas-nube.txt (ver ensayo/huellas.sql)."
fi
echo 'Cargada. Faltan los archivos (ensayo/archivos.mjs), levantar todo y comparar.'
