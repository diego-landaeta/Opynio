// Solo contra el ENSAYO. Escribe sin parar por las tres puertas (cuentas, archivos y datos) mientras se congela
// y se abre la base, y dice qué entró en cada momento. Uso: node escribir.mjs <.env> <segundos> <marca>
import { readFileSync } from 'node:fs';
const [, , fichero, segundos, marca] = process.argv;
const env = Object.fromEntries(readFileSync(fichero, 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const base = `http://127.0.0.1:${env.API_PUERTO || 8300}`, K = env.SERVICE_ROLE_KEY, H = { apikey: K, Authorization: `Bearer ${K}` };
const J = { ...H, 'Content-Type': 'application/json' }, fin = Date.now() + segundos * 1000; let n = 0;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const puertas = {
  cuentas: (i) => fetch(`${base}/auth/v1/admin/users`, { method: 'POST', headers: J, body: JSON.stringify({ email: `${marca}-${i}@example.com`, password: `x${marca}${i}Aa1!`, email_confirm: true }) }),
  archivos: (i) => fetch(`${base}/storage/v1/object/avatars/${marca}/${i}.png`, { method: 'POST', headers: { ...H, 'Content-Type': 'image/png' }, body: png }),
  datos: (i) => fetch(`${base}/rest/v1/contact_messages`, { method: 'POST', headers: { ...J, Prefer: 'return=minimal' }, body: JSON.stringify({ name: marca, email: `${marca}-${i}@example.com`, message: marca }) }),
  lectura: () => fetch(`${base}/rest/v1/businesses?select=id&limit=1`, { headers: H }),
};
const obrero = async (p) => { while (Date.now() < fin) { let s, t = ''; try { const r = await puertas[p](++n); s = r.status; t = r.ok ? '' : (await r.text()).slice(0, 140); } catch (e) { s = 'corte'; } console.log(JSON.stringify([Date.now(), p, s, t])); await new Promise((o) => setTimeout(o, 60)); } };
await Promise.all(Object.keys(puertas).flatMap((p) => Array.from({ length: p === 'lectura' ? 2 : 5 }, () => obrero(p))));
