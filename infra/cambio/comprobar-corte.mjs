// Antes de copiar: que de verdad no se pueda escribir. Intenta una cuenta, un archivo y una reseña con la clave
// pública, y solo da el visto bueno cuando las tres puertas llevan 10 s seguidos contestando «solo lectura».
// (La API de datos tarda unos segundos en enterarse, y una petición suya puede durar 8 como mucho.)
//   API_BASE=https://… ANON_KEY=… node comprobar-corte.mjs        Sale con 1 si no se consigue en 90 s: NO se sigue.
// Con la base abierta, el archivo y la reseña los rechazan sus permisos, así que no dejan nada; la cuenta sí se
// crearía: si pasa, dice con qué correo, para borrarla.
// Si la nube está cortada por cuota contesta 402 antes de llegar a la base: por ahí tampoco se escribe. Pero el 402 se
// quita en cuanto se amplía el plan o empieza otro mes, y no para a quien entra directo a la base. Por eso, con 402,
// tiene que verse además que nube-1-solo-lectura.sql está puesto. Eso se lee con SUPABASE_PAT (ver nube.mjs).
import { porCuota, sqlNube } from './nube.mjs';
const { API_BASE: base, ANON_KEY: clave, SUPABASE_PAT: pat } = process.env;
if (!base || !clave) { console.error('Faltan API_BASE y ANON_KEY'); process.exit(1); }
const H = { apikey: clave, Authorization: `Bearer ${clave}` }, J = { ...H, 'Content-Type': 'application/json' };
const marca = `corte-${Date.now()}`; let n = 0;
const puertas = {
  cuenta: [/Database error/i, () => fetch(`${base}/auth/v1/signup`, { method: 'POST', headers: J, body: JSON.stringify({ email: `${marca}-${n}@example.com`, password: `${marca}Aa1!` }) })],
  archivo: [/read-only/i, () => fetch(`${base}/storage/v1/object/avatars/${marca}/${n}.png`, { method: 'POST', headers: { ...H, 'Content-Type': 'image/png' }, body: Buffer.from('iVBORw0KGgo=', 'base64') })],
  reseña: [/read-only/i, () => fetch(`${base}/rest/v1/reviews`, { method: 'POST', headers: J, body: JSON.stringify({ title: marca, rating: 5, status: 'pending', business_id: '00000000-0000-0000-0000-000000000000' }) })],
};
// Los dos candados de nube-1-solo-lectura.sql, tal como están guardados.
const candados = async () => {
  try {
    const [c] = await sqlNube(`select
      (select count(*) from pg_db_role_setting s join pg_database d on d.oid = s.setdatabase and s.setrole = 0 where d.datname = current_database() and 'default_transaction_read_only=on' = any(s.setconfig)) as base,
      (select count(*) from pg_db_role_setting s join pg_roles r on r.oid = s.setrole where r.rolname = 'authenticator' and 'pgrst.db_pre_request=corte.solo_lectura' = any(s.setconfig)) as api`);
    return ['candados', Number(c.base) > 0 && Number(c.api) > 0, `solo lectura en la base: ${Number(c.base) ? 'sí' : 'NO'}; en la API de datos: ${Number(c.api) ? 'sí' : 'NO'}`];
  } catch (e) { return ['candados', false, e.message]; }
};
const empieza = Date.now(); let cuota = false, bien = null, antes = '';
while (Date.now() - empieza < 90000) {
  n++;
  const r = await Promise.all(Object.entries(puertas).map(async ([que, [cerrada, pide]]) => {
    try { const x = await pide(), t = await x.text(); if (x.ok && que === 'cuenta') console.log(`OJO: ha entrado la cuenta ${marca}-${n}@example.com. Hay que borrarla.`); const sinCuota = porCuota(x.status, t); return [que, sinCuota || (!x.ok && cerrada.test(t)), `${x.status} ${t.slice(0, 110)}`, sinCuota]; } catch (e) { return [que, false, e.message]; }
  }));
  cuota = r.some(([, , , sinCuota]) => sinCuota);
  if (cuota && !pat) { console.error('La nube contesta 402 (sin cuota). Falta SUPABASE_PAT para ver si la base está en solo lectura: no se copia.'); process.exit(1); }
  if (cuota) r.push(await candados());
  const mal = r.filter(([, ok]) => !ok); const dice = mal.map(([q, , t]) => `${q}: ${t}`).join('\n  ');
  if (dice && dice !== antes) console.log(`${Math.round((Date.now() - empieza) / 1000)} s, todavía no:\n  ${dice}`);
  antes = dice; bien = mal.length ? null : bien ?? Date.now();
  if (bien && Date.now() - bien >= 10000) { console.log(`Cerrada${cuota ? ' (la nube contesta 402, sin cuota, y la base está en solo lectura)' : ''}: nadie escribe desde el segundo ${Math.round((bien - empieza) / 1000)}. Se puede copiar.`); process.exit(0); }
  await new Promise((o) => setTimeout(o, 1000));
}
console.error('NO está cerrada: no se copia.'); process.exit(1);
