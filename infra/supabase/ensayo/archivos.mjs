// node ensayo/archivos.mjs <carpeta de la copia> — sube los archivos por la API de Storage, que además los da de alta en la base.
import { readFileSync } from 'node:fs'; import { join, dirname } from 'node:path'; import { fileURLToPath } from 'node:url';
const copia = process.argv[2]; const env = Object.fromEntries(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const base = `http://127.0.0.1:${env.API_PUERTO || 8300}/storage/v1/object`; let mal = 0;
const lista = JSON.parse(readFileSync(join(copia, 'archivos.json'), 'utf8'));
for (const a of lista) {
  const r = await fetch(`${base}/${a.bucket}/${a.nombre.split('/').map(encodeURIComponent).join('/')}`, { method: 'POST', headers: { Authorization: `Bearer ${env.SERVICE_ROLE_KEY}`, apikey: env.SERVICE_ROLE_KEY, 'Content-Type': a.tipo || 'application/octet-stream', 'x-upsert': 'true' }, body: readFileSync(join(copia, 'archivos', a.bucket, a.nombre)) });
  if (!r.ok) { mal++; console.error(a.bucket, r.status, (await r.text()).slice(0, 200)); }
}
console.log(`${lista.length - mal} de ${lista.length} archivos subidos`); process.exit(mal ? 1 : 0);
