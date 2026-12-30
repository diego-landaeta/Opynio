// Prueba comprobar-corte.mjs y traer-archivos.mjs contra una nube de mentira, en este equipo: abierta, en solo lectura
// y cortada por cuota (402). No necesita Docker ni claves y tarda unos 15 s.   node infra/cambio/prueba/probar-cuota.mjs
import { createServer } from 'node:http'; import { spawn } from 'node:child_process'; import { dirname, join } from 'node:path'; import { fileURLToPath } from 'node:url';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os';
const C = join(dirname(fileURLToPath(import.meta.url)), '..'), T = mkdtempSync(join(tmpdir(), 'cuota-'));
const CUOTA = JSON.stringify({ message: 'Service for this project is restricted due to the following violations: exceed_egress_quota' });
const foto = Buffer.from('una foto'), fila = { bucket: 'reviews', nombre: 'a b/ñ.png', tipo: 'image/png', bytes: String(foto.length), cambiado: '1' };
// Lo que contesta cada nube. `n` es la vez que se pregunta: sirve para que cambie a mitad.
const nube = (o) => new Promise((ok) => { let n = 0; const s = createServer((q, r) => {
  const da = (e, t) => { r.writeHead(e); r.end(t); }; q.resume(); q.on('end', () => {
    if (q.url.startsWith('/v1/projects/')) { n++; const c = o.candados ?? 1; return q.headers.authorization === 'Bearer pat' ? da(201, JSON.stringify(o.archivos ?? [{ base: c, api: 1 }])) : da(401, 'sin permiso'); }
    if (o.cuota && !(o.hasta && n >= o.hasta)) return da(402, o.cuota);
    if (q.method === 'GET') return da(o.estado ?? 200, o.cuerpo ?? foto);
    if (o.cerrada) return q.url.startsWith('/auth/') ? da(500, '{"msg":"Database error saving new user"}') : da(400, 'cannot execute INSERT in a read-only transaction');
    return q.url.startsWith('/auth/') ? da(200, '{}') : da(403, 'row-level security'); }); });
  s.listen(0, '127.0.0.1', () => ok({ s, url: `http://127.0.0.1:${s.address().port}` })); });
const corre = async (guion, args, o, env = {}, tope = 0) => { const { s, url } = await nube(o); return new Promise((ok) => {
  const p = spawn(process.execPath, [join(C, guion), ...args], { env: { ...process.env, API_BASE: url, API_GESTION: url, ANON_KEY: 'x', SUPABASE_PAT: 'pat', SERVICE_ROLE_KEY: 'x', ...env } }); let t = '';
  p.stdout.on('data', (d) => { t += d; }); p.stderr.on('data', (d) => { t += d; }); const reloj = tope && setTimeout(() => p.kill(), tope);
  p.on('close', (c) => { clearTimeout(reloj); s.closeAllConnections(); s.close(); ok({ sale: c, t }); }); }); };
let mal = 0; const ver = (que, bien, r) => { console.log(`${bien ? 'bien ' : 'MAL  '} ${que}`); if (!bien) { mal++; console.log(r.t); } };
const corte = (o, env, tope) => corre('comprobar-corte.mjs', [], o, env, tope), cierra = (r) => r.sale === 0 && /Se puede copiar/.test(r.t), sigue = (r, dice) => r.sale !== 0 && !/Se puede copiar/.test(r.t) && dice.test(r.t);
await Promise.all([
  corte({ cuota: CUOTA }).then((r) => ver('402 y la base en solo lectura: se puede copiar', cierra(r) && /402/.test(r.t), r)),
  corte({ cerrada: true }, { SUPABASE_PAT: '' }).then((r) => ver('solo lectura sin 402: como siempre, sin pedir nada más', cierra(r) && !/402/.test(r.t), r)),
  corte({ cuota: CUOTA, candados: 0 }, {}, 14000).then((r) => ver('402 y la base sin cerrar: no', sigue(r, /en la base: NO/), r)),
  corte({ cuota: CUOTA }, { SUPABASE_PAT: 'otra' }, 14000).then((r) => ver('402 y no se puede mirar la base: no', sigue(r, /401/), r)),
  corte({ cuota: CUOTA }, { SUPABASE_PAT: '' }).then((r) => ver('402 sin SUPABASE_PAT: no, y lo dice', sigue(r, /Falta SUPABASE_PAT/), r)),
  corte({ cuota: 'Payment Required' }, {}, 14000).then((r) => ver('un 402 que no es de cuota: no', sigue(r, /Payment Required/), r)),
  corte({ cuota: CUOTA, hasta: 4 }, {}, 14000).then((r) => ver('el 402 se quita a mitad y se puede escribir: no', sigue(r, /cuenta: 200/), r)),
]);
const archivos = [fila], baja = (d, o) => corre('traer-archivos.mjs', [join(T, d)], { archivos, ...o }), mira = (d, o) => corre('traer-archivos.mjs', [join(T, d), 'comprobar'], { archivos, cuota: CUOTA, ...o });
const hay = (d) => existsSync(join(T, d, 'archivos.json')), una = join(T, 'buena/archivos/reviews/a b/ñ.png');
let r = await baja('buena'); ver('archivos: se bajan', r.sale === 0 && hay('buena') && readFileSync(una).equals(foto), r);
r = await baja('cuota', { cuota: CUOTA }); ver('archivos con 402: no se guarda nada', r.sale === 1 && !hay('cuota') && !existsSync(join(T, 'cuota')) && /cortada por cuota/.test(r.t), r);
r = await baja('error', { estado: 500 }); ver('archivos con error 500: no hay copia', r.sale === 1 && !hay('error') && /contesta 500/.test(r.t), r);
r = await baja('corta', { cuerpo: 'medio' }); ver('archivo con otro tamaño: no hay copia', r.sale === 1 && !hay('corta') && /llegan 5 bytes/.test(r.t), r);
r = await baja('buena'); ver('ya había una copia: no se pisa', r.sale === 1 && /no se pisa/.test(r.t), r);
r = await mira('buena'); ver('comprobar con 402: la copia vale', r.sale === 0 && /los mismos/.test(r.t), r);
r = await mira('buena', { archivos: [{ ...fila, cambiado: '2' }] }); ver('comprobar: cambió después de la copia', r.sale === 1 && /ha cambiado/.test(r.t), r);
r = await mira('buena', { archivos: [fila, { ...fila, nombre: 'otra.png' }] }); ver('comprobar: hay uno nuevo', r.sale === 1 && /no está en la copia/.test(r.t), r);
r = await mira('buena', { archivos: [] }); ver('comprobar: sobra uno', r.sale === 1 && /ya no está/.test(r.t), r);
writeFileSync(una, CUOTA); r = await mira('buena'); ver('comprobar: un 402 guardado como foto', r.sale === 1 && /no es el que se bajó/.test(r.t), r);
rmSync(T, { recursive: true }); console.log(mal ? `HAY FALLOS: ${mal}` : 'TODO BIEN'); process.exit(mal ? 1 : 0);
