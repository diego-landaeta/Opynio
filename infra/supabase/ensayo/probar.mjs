// node ensayo/probar.mjs — usa la API como lo haría la web: anónimo, cuenta nueva, archivos, funciones y aviso en vivo.
// Solo contra el ensayo: crea una cuenta @example.com y la borra al acabar.
import { readFileSync } from 'node:fs'; import { join, dirname } from 'node:path'; import { fileURLToPath } from 'node:url'; import { randomBytes } from 'node:crypto';
const env = Object.fromEntries(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../.env'), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const base = process.env.API_BASE || `http://127.0.0.1:${env.API_PUERTO || 8300}`; let mal = 0;
const dice = (bien, que, extra = '') => { if (!bien) mal++; console.log(bien ? 'bien ' : 'FALLO', que, extra); };
const pide = async (ruta, { clave = env.ANON_KEY, token = clave, ...o } = {}) => { const r = await fetch(base + ruta, { ...o, headers: { apikey: clave, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...o.headers } }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { s: r.status, j }; };
const rpc = (n, b, o) => pide(`/rest/v1/rpc/${n}`, { method: 'POST', body: JSON.stringify(b ?? {}), ...o });

let r = await pide('/rest/v1/businesses?select=id,slug&limit=3'); dice(r.s === 200 && r.j.length === 3, 'un anónimo lee empresas', r.s);
r = await pide('/rest/v1/reviews?select=id&status=eq.approved&limit=3'); dice(r.s === 200 && r.j.length === 3, 'un anónimo lee reseñas aprobadas', r.s);
for (const f of ['cron_secret', 'auth_email_secrets', 'refresh_business_metrics', 'approve_old_pending_reviews', 'admin_platform_stats']) { r = await rpc(f); dice([401, 403, 404].includes(r.s), `un anónimo no ejecuta ${f}`, r.s); }
r = await pide('/rest/v1/subscriptions?select=*&limit=1'); dice(r.s !== 200 || r.j.length === 0, 'un anónimo no ve suscripciones', r.s);

const correo = `ensayo-${randomBytes(4).toString('hex')}@example.com`; const clave = randomBytes(12).toString('base64url'); const S = { clave: env.SERVICE_ROLE_KEY };
r = await pide('/auth/v1/admin/users', { ...S, method: 'POST', body: JSON.stringify({ email: correo, password: clave, email_confirm: true, user_metadata: { full_name: 'Prueba Ensayo' } }) }); const id = r.j.id; dice(r.s === 200 && id, 'alta de una cuenta', r.s);
try {
  r = await pide('/auth/v1/token?grant_type=password', { method: 'POST', body: JSON.stringify({ email: correo, password: clave }) }); const token = r.j.access_token; dice(r.s === 200 && token, 'entrar con ella', r.s);
  r = await pide(`/rest/v1/profiles?select=id,role&id=eq.${id}`, { token }); dice(r.j.length === 1, 'su perfil se crea solo', JSON.stringify(r.j[0]?.role ?? r.j));
  r = await rpc('admin_platform_stats', {}, { token }); dice(r.s >= 400, 'no ejecuta lo de administración', r.s);
  r = await pide(`/rest/v1/profiles?id=eq.${id}`, { token, method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ role: 'admin' }) }); const p = await pide(`/rest/v1/profiles?select=role&id=eq.${id}`, S); dice(p.j[0]?.role !== 'admin', 'no se puede hacer administrador', r.s);

  const aviso = await new Promise((ok) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/realtime/v1/websocket?apikey=${env.ANON_KEY}&vsn=1.0.0`); const fin = (v) => { try { ws.close(); } catch {} ok(v); }; setTimeout(() => fin('sin aviso en 20 s'), 20000);
    ws.onopen = () => ws.send(JSON.stringify({ topic: 'realtime:ensayo', event: 'phx_join', ref: '1', payload: { access_token: token, config: { postgres_changes: [{ event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${id}` }] } } }));
    ws.onmessage = async (m) => { const d = JSON.parse(m.data); if (d.event === 'system' && d.payload.status === 'ok') { const n = await pide('/rest/v1/notifications', { ...S, method: 'POST', body: JSON.stringify({ user_id: id, type: 'ensayo', message: 'Ensayo' }) }); if (n.s !== 201) fin(`no se pudo crear el aviso: ${n.s} ${JSON.stringify(n.j).slice(0, 200)}`); } if (d.event === 'postgres_changes') fin(true); };
    ws.onerror = () => fin('la conexión no abre'); });
  dice(aviso === true, 'llega un aviso en vivo', aviso === true ? '' : aviso);
} finally { if (id) { r = await pide(`/auth/v1/admin/users/${id}`, { ...S, method: 'DELETE' }); dice(r.s === 200, 'se borra la cuenta', r.s); } }

const o = await pide('/storage/v1/object/list/review_media', { ...S, method: 'POST', body: JSON.stringify({ prefix: '', limit: 5 }) }); dice(o.s === 200 && o.j.length > 0, 'los archivos se listan', o.s);
r = await fetch(`${base}/functions/v1/create-checkout-session`, { method: 'POST', body: '{}' }); dice(r.status === 401, 'una función con acceso no abre sin él', r.status);
r = await fetch(`${base}/functions/v1/stripe-webhook`, { method: 'POST', body: '{}' }); dice(r.status >= 400, 'el webhook de Stripe rechaza lo que no va firmado', r.status);
r = await fetch(`${base}/functions/v1/generate-sitemap`); const t = await r.text(); dice(r.status === 200 && t.includes('<urlset') || t.includes('<sitemapindex'), 'el sitemap sale de la base', r.status);
for (const x of ['/pg/', '/mcp', '/']) { r = await fetch(base + x); dice(r.status === 404, `${x} cerrado`, r.status); }
console.log(mal ? `${mal} fallos` : 'Todo bien'); process.exit(mal ? 1 : 0);
