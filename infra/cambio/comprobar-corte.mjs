// Antes de copiar: que de verdad no se pueda escribir. Intenta una cuenta, un archivo y una reseña con la clave
// pública, y solo da el visto bueno cuando las tres puertas llevan 10 s seguidos contestando «solo lectura».
// (La API de datos tarda unos segundos en enterarse, y una petición suya puede durar 8 como mucho.)
//   API_BASE=https://… ANON_KEY=… node comprobar-corte.mjs        Sale con 1 si no se consigue en 90 s: NO se sigue.
// Con la base abierta, el archivo y la reseña los rechazan sus permisos, así que no dejan nada; la cuenta sí se
// crearía: si pasa, dice con qué correo, para borrarla.
const { API_BASE: base, ANON_KEY: clave } = process.env;
if (!base || !clave) { console.error('Faltan API_BASE y ANON_KEY'); process.exit(1); }
const H = { apikey: clave, Authorization: `Bearer ${clave}` }, J = { ...H, 'Content-Type': 'application/json' };
const marca = `corte-${Date.now()}`; let n = 0;
const puertas = {
  cuenta: [/Database error/i, () => fetch(`${base}/auth/v1/signup`, { method: 'POST', headers: J, body: JSON.stringify({ email: `${marca}-${n}@example.com`, password: `${marca}Aa1!` }) })],
  archivo: [/read-only/i, () => fetch(`${base}/storage/v1/object/avatars/${marca}/${n}.png`, { method: 'POST', headers: { ...H, 'Content-Type': 'image/png' }, body: Buffer.from('iVBORw0KGgo=', 'base64') })],
  reseña: [/read-only/i, () => fetch(`${base}/rest/v1/reviews`, { method: 'POST', headers: J, body: JSON.stringify({ title: marca, rating: 5, status: 'pending', business_id: '00000000-0000-0000-0000-000000000000' }) })],
};
const empieza = Date.now(); let bien = null, antes = '';
while (Date.now() - empieza < 90000) {
  n++;
  const r = await Promise.all(Object.entries(puertas).map(async ([que, [cerrada, pide]]) => {
    try { const x = await pide(), t = await x.text(); if (x.ok && que === 'cuenta') console.log(`OJO: ha entrado la cuenta ${marca}-${n}@example.com. Hay que borrarla.`); return [que, !x.ok && cerrada.test(t), `${x.status} ${t.slice(0, 110)}`]; } catch (e) { return [que, false, e.message]; }
  }));
  const mal = r.filter(([, ok]) => !ok); const dice = mal.map(([q, , t]) => `${q}: ${t}`).join('\n  ');
  if (dice && dice !== antes) console.log(`${Math.round((Date.now() - empieza) / 1000)} s, todavía no:\n  ${dice}`);
  antes = dice; bien = mal.length ? null : bien ?? Date.now();
  if (bien && Date.now() - bien >= 10000) { console.log(`Cerrada: nadie escribe desde el segundo ${Math.round((bien - empieza) / 1000)}. Se puede copiar.`); process.exit(0); }
  await new Promise((o) => setTimeout(o, 1000));
}
console.error('NO está cerrada: no se copia.'); process.exit(1);
