// Lo que comparten comprobar-corte.mjs y traer-archivos.mjs para hablar con la nube.
// Sin cuota, la nube contesta 402 a todo (datos, acceso, archivos y funciones), pero la base sigue viva: se lee
// por la API de gestión, en modo de solo lectura.
//   API_BASE=https://<proyecto>.supabase.co   SUPABASE_PAT=…        (API_GESTION, solo para prueba/probar-cuota.mjs)
export const porCuota = (estado, texto) => estado === 402 && /exceed_\w+_quota/.test(texto);
export async function sqlNube(query) {
  const { API_BASE, SUPABASE_PAT, API_GESTION = 'https://api.supabase.com' } = process.env;
  const proyecto = new URL(API_BASE).hostname.split('.')[0];
  const r = await fetch(`${API_GESTION}/v1/projects/${proyecto}/database/query/read-only`, { method: 'POST', headers: { Authorization: `Bearer ${SUPABASE_PAT}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) });
  const t = await r.text(); if (!r.ok) throw Error(`API de gestión: ${r.status} ${t.slice(0, 200)}`);
  return JSON.parse(t);
}
