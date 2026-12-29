#!/usr/bin/env bash
# Copia diaria del Supabase de Opynio: base completa y archivos. Guarda 14 días en /var/backups/opynio (solo root).
set -euo pipefail; umask 077
cd "$(dirname "$0")"; D=/var/backups/opynio; mkdir -p "$D"; chmod 700 "$D"; F="$D/opynio-$(date -u +%Y%m%d-%H%M)"
trap 'rm -f "$F".*.mal' EXIT
docker compose exec -T db pg_dump -U supabase_admin -d postgres -Fc -Z6 > "$F.dump.mal"
n=$(docker compose exec -T db pg_restore -l < "$F.dump.mal" | grep -c 'TABLE DATA')
[ "$n" -ge 50 ] || { echo "$(date -u +%FT%TZ) MAL: la copia solo trae $n tablas"; exit 1; }
docker compose exec -T storage tar -C /var/lib/storage -czf - . > "$F.archivos.tgz.mal"; gzip -t "$F.archivos.tgz.mal"
mv "$F.dump.mal" "$F.dump"; mv "$F.archivos.tgz.mal" "$F.archivos.tgz"
find "$D" -maxdepth 1 -name 'opynio-2*' -mtime +14 -delete
echo "$(date -u +%FT%TZ) bien: $n tablas, $(du -h "$F.dump" | cut -f1) de base y $(du -h "$F.archivos.tgz" | cut -f1) de archivos"
