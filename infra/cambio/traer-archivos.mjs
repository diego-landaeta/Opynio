// Los archivos de la nube, para la copia: deja en la carpeta archivos/ y archivos.json, que es lo que lee ensayo/archivos.mjs.
//   API_BASE=https://… SUPABASE_PAT=… SERVICE_ROLE_KEY=… node traer-archivos.mjs <carpeta>
//   API_BASE=https://… SUPABASE_PAT=… node traer-archivos.mjs <carpeta> comprobar      ¿sigue valiendo una copia ya hecha?
// La lista sale de la base. Un archivo solo vale si llega con 200 y con el tamaño que dice la base: un error también
// trae contenido, y guardado como si fuera la foto no se nota hasta que alguien la abre. Si falla uno no se escribe
// archivos.json, y sin él no se puede cargar. Con la nube cortada por cuota (402) no baja nada: ahí vale una copia
// anterior, si «comprobar» dice que tiene lo mismo. Las dos cosas salen con 1 si algo no cuadra.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'; import { dirname, join, resolve, sep } from 'node:path'; import { createHash } from 'node:crypto';
import { porCuota, sqlNube } from './nube.mjs';
const [carpeta, modo = 'bajar'] = process.argv.slice(2); const { API_BASE: base, SUPABASE_PAT: pat, SERVICE_ROLE_KEY: clave } = process.env;
const alto = (m) => { console.error(`ALTO: ${m}`); process.exit(1); };
if (!carpeta || !['bajar', 'comprobar'].includes(modo)) alto('uso: node traer-archivos.mjs <carpeta> [comprobar]');
if (!base || !pat || (modo === 'bajar' && !clave)) alto(`faltan API_BASE, SUPABASE_PAT${modo === 'bajar' ? ' o SERVICE_ROLE_KEY' : ''}`);
const raiz = resolve(carpeta, 'archivos'), indice = join(carpeta, 'archivos.json'); const huella = (b) => createHash('sha256').update(b).digest('hex');
const sitio = (a) => { const p = resolve(raiz, a.bucket, a.nombre); if (!p.startsWith(raiz + sep)) alto('hay un archivo con una ruta que se sale de la carpeta'); return p; };
const nube = (await sqlNube(`select bucket_id as bucket, name as nombre, metadata->>'mimetype' as tipo, (metadata->>'size')::bigint as bytes,
  extract(epoch from updated_at)::text as cambiado from storage.objects order by 1, 2`)).map((a) => ({ ...a, bytes: Number(a.bytes) }));
let mal = 0; const falla = (a, que) => { mal++; console.error(`MAL ${a.bucket}/${a.nombre}: ${que}`); };

if (modo === 'comprobar') {
  if (!existsSync(indice)) alto(`no hay copia en ${carpeta}`);
  const copia = new Map(JSON.parse(readFileSync(indice, 'utf8')).map((a) => [`${a.bucket}/${a.nombre}`, a]));
  for (const a of nube) {
    const c = copia.get(`${a.bucket}/${a.nombre}`); copia.delete(`${a.bucket}/${a.nombre}`);
    if (!c) falla(a, 'no está en la copia');
    else if (!c.cambiado) falla(a, 'la copia no dice de cuándo es el archivo: no la hizo este guion');
    else if (c.bytes !== a.bytes || c.cambiado !== a.cambiado) falla(a, 'ha cambiado en la nube después de la copia');
    else if (!existsSync(sitio(a)) || huella(readFileSync(sitio(a))) !== c.sha256) falla(a, 'el fichero de la copia no es el que se bajó');
  }
  for (const c of copia.values()) falla(c, 'ya no está en la nube');
  if (mal) alto('la copia no vale');
  console.log(`${nube.length} archivos: la copia tiene los mismos que la nube.`);
} else {
  if (existsSync(indice)) alto(`ya hay una copia en ${carpeta}: no se pisa, puede ser la única buena`);
  for (const a of nube) {
    const r = await fetch(`${base}/storage/v1/object/authenticated/${a.bucket}/${a.nombre.split('/').map(encodeURIComponent).join('/')}`, { headers: { Authorization: `Bearer ${clave}`, apikey: clave } });
    const b = Buffer.from(await r.arrayBuffer());
    if (porCuota(r.status, String(b))) alto('la nube está cortada por cuota (402) y no da los archivos. Usar una copia anterior y pasarle «comprobar»');
    if (r.status !== 200) { falla(a, `contesta ${r.status}`); continue; }
    if (b.length !== a.bytes) { falla(a, `llegan ${b.length} bytes y son ${a.bytes}`); continue; }
    mkdirSync(dirname(sitio(a)), { recursive: true }); writeFileSync(sitio(a), b); a.sha256 = huella(b);
  }
  if (mal) alto(`${mal} de ${nube.length} archivos no se han podido bajar`);
  writeFileSync(indice, JSON.stringify(nube, null, 1)); console.log(`${nube.length} archivos bajados.`);
}
