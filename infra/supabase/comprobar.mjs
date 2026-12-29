// node infra/supabase/comprobar.mjs — lo que se rompe en silencio si alguien toca una parte y no la otra.
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const aqui = dirname(fileURLToPath(import.meta.url)); const raiz = join(aqui, '../..');
const lee = (...p) => readFileSync(join(...p), 'utf8').replace(/\r\n/g, '\n');
const fallos = [];

// 1. Las funciones sin JWT son las mismas en la nube y aquí.
const toml = [...lee(raiz, 'supabase/config.toml').matchAll(/^\[functions\.([\w-]+)\]\n(?:(?!\[)[^\n]*\n)*?verify_jwt = false/gm)].map((m) => m[1]).sort();
const compose = lee(aqui, 'docker-compose.yml');
const aqui2 = (/FUNCTIONS_PUBLIC: (.*)/.exec(compose)?.[1] ?? '').split(',').map((x) => x.trim()).filter(Boolean).sort();
if (toml.join() !== aqui2.join()) fallos.push(`Funciones sin JWT distintas.\n  config.toml: ${toml}\n  compose:     ${aqui2}`);

// 2. Cada variable que lee el código está en la plantilla, la pone el compose o tiene valor por defecto.
const usadas = new Set(); const mira = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) mira(p); else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) for (const m of readFileSync(p, 'utf8').matchAll(/Deno\.env\.get\(\s*['"]([A-Z0-9_]+)/g)) usadas.add(m[1]); } };
mira(join(raiz, 'supabase/functions'));
const puestas = new Set([...lee(aqui, 'funciones.env.example').matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1]));
const opcionales = new Set(['SITE_URL', 'BREVO_API_KEY', 'BREVO_SENDER_EMAIL', 'BREVO_SENDER_NAME', 'SEND_EMAIL_HOOK_SECRET', 'REFUND_AUTO_CANCEL', 'CONTACT_NOTIFY_EMAIL']);
for (const v of usadas) if (!puestas.has(v) && !opcionales.has(v) && !new RegExp(`^      ${v}:`, 'm').test(compose)) fallos.push(`El código lee ${v} y no está en funciones.env.example`);

// 3. Nada se publica fuera de 127.0.0.1.
for (const m of compose.matchAll(/^    ports:\n((?:      - .*\n)+)/gm)) for (const p of m[1].trim().split('\n')) if (!/- "127\.0\.0\.1:/.test(p)) fallos.push(`Puerto abierto a internet: ${p.trim()}`);

// 4. Cada servicio lleva tope de memoria y de procesador, y los que están siempre encendidos no pasan de 1,5.
const servicios = compose.split(/\nservices:\n/)[1].split(/\nvolumes:\n/)[0].split(/\n(?=  [\w-]+:\n)/);
let procesador = 0;
for (const s of servicios) {
  const nombre = /^\s*([\w-]+):/.exec(s)[1]; const cpus = Number(/^    cpus: ([\d.]+)$/m.exec(s)?.[1]);
  if (!cpus || !/^    mem_limit: /m.test(s)) fallos.push(`${nombre}: falta el tope de memoria o de procesador`);
  if (!/^    profiles: \[panel\]/m.test(s)) procesador += cpus || 0;
}
if (procesador > 1.501) fallos.push(`Los topes de procesador suman ${procesador.toFixed(2)}: el máximo es 1,5`);

// 5. Con --ensayo: nada que mande correos, cobre o avise a otros. Dice qué clave sobra, nunca su valor.
if (process.argv.includes('--ensayo')) {
  const valores = (f) => { try { return new Map([...lee(aqui, f).matchAll(/^([A-Z0-9_]+)=[ \t]*(.*)$/gm)].map((m) => [m[1], m[2].trim().replace(/^(['"])(.*)\1$/, '$2')])); } catch { fallos.push(`Falta ${f}`); return new Map(); } };
  for (const [k, v] of valores('funciones.env')) if (v && /^(STRIPE_|MAKE_|META_|CERTIFEX_|BREVO_)/.test(k)) fallos.push(`${k} tiene que ir vacía en el ensayo`);
  if ((valores('.env').get('GOOGLE_ACTIVO') ?? 'false') !== 'false') fallos.push('GOOGLE_ACTIVO tiene que ser false en el ensayo');
}

if (fallos.length) { console.error(fallos.join('\n')); process.exit(1); }
console.log(`Bien: ${toml.length} funciones sin JWT, ${usadas.size} variables y todos los puertos en 127.0.0.1.`);
