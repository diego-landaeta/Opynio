#!/usr/bin/env bash
# Solo en el ENSAYO, desde infra/supabase: escribe sin parar por las tres puertas, congela, comprueba y abre.
#   bash ../cambio/prueba/probar-corte.sh            deja el ensayo como estaba
set -uo pipefail
C="$(cd "$(dirname "$0")/.." && pwd)"; T=$(mktemp -d); M=cortedeprueba$RANDOM
val() { grep -E "^$1=" .env | cut -d= -f2-; }; export API_BASE="http://127.0.0.1:$(val API_PUERTO)"; [ "$API_BASE" = "http://127.0.0.1:" ] && API_BASE=http://127.0.0.1:8300
export ANON_KEY="$(val ANON_KEY)"
q() { docker compose exec -T db psql -U postgres -d postgres -qAt "$@"; }; s() { docker compose exec -T db psql -U supabase_admin -d postgres -qAt "$@"; }
cuenta() { s -c "select 'cuentas '||(select count(*) from auth.users where email like '$M%')||', archivos '||(select count(*) from storage.objects where name like '$M%')||', datos '||(select count(*) from public.contact_messages where name='$M')"; }
ms() { date +%s%3N; }
s < ensayo/comparar.sql > "$T/antes"
node "$C/prueba/escribir.mjs" .env 45 $M > "$T/log" & P=$!
sleep 5; echo "conexiones abiertas: $(s -c "select string_agg(usename||' '||n,', ') from (select usename,count(*) n from pg_stat_activity where backend_type='client backend' group by 1) x")"
a=$(ms); q < "$C/nube-1-solo-lectura.sql"; b=$(ms); echo "siguen de antes: [$(q -1 < "$C/nube-2-cortar.sql" | tail -n +3)]"; c=$(ms)
node "$C/comprobar-corte.mjs"; echo "comprobar-corte sale con $?"; d=$(ms)
x=$(cuenta); sleep 3; y=$(cuenta); echo "ha entrado: $x"; [ "$x" = "$y" ] && echo "bien: 3 s después, lo mismo" || echo "MAL: $y"
e=$(ms); q < "$C/nube-abrir.sql"; q -1 < "$C/nube-2-cortar.sql" >/dev/null; f=$(ms)
echo "tiempos: solo lectura $((b-a)) ms · cortar $((c-b)) ms · comprobar $((d-c)) ms · abrir $((f-e)) ms"
wait $P; echo "al final: $(cuenta)"
node -e '
const [f,...h]=process.argv.slice(1);const n=["1 antes","2 congelando","3 cerrada","4 abriendo o abierta"];const r={};
for(const l of require("fs").readFileSync(f,"utf8").trim().split("\n")){const [t,p,s,x]=JSON.parse(l);const k=p.padEnd(9)+n[h.filter(v=>t>=+v).length];const m=/"(?:msg|message)":"([^"]*)/.exec(x);const e=s+(m?" "+m[1].slice(0,48):"");(r[k]??={})[e]=(r[k][e]||0)+1}
for(const k of Object.keys(r).sort())console.log(k,JSON.stringify(r[k]))' "$T/log" $a $d $e
for i in $(s -c "select id from auth.users where email like '$M%' or email like 'corte-%@example.com'"); do s -c "delete from auth.users where id='$i'"; done
node -e '
const n=process.argv.slice(2),k=process.argv[1];(async()=>{for(let i=0;i<n.length;i+=100){const r=await fetch(process.env.API_BASE+"/storage/v1/object/avatars",{method:"DELETE",headers:{Authorization:"Bearer "+k,apikey:k,"Content-Type":"application/json"},body:JSON.stringify({prefixes:n.slice(i,i+100)})});if(!r.ok)console.log("borrar",r.status)}})()' "$(val SERVICE_ROLE_KEY)" $(s -c "select name from storage.objects where name like '$M%'")
s -c "delete from public.contact_messages where name='$M'"
s -c "drop schema if exists corte cascade" 2>/dev/null
s < ensayo/comparar.sql > "$T/despues"; diff "$T/antes" "$T/despues" && echo "bien: el ensayo queda como estaba"
[ "$(s -c "select count(*) from pg_db_role_setting where setconfig::text ~ 'read_only=on|pre_request' and setrole::regrole::text<>'supabase_read_only_user'")" = 0 ] && echo "bien: no queda ningún ajuste puesto"
rm -r "$T"
