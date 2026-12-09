/**
 * Tope de gasto del simulador (2026-12-09).
 *
 * Del 4 al 6-dic las baterías de pruebas gastaron 26,45 $ con la clave de
 * Anthropic de Tania (tenant 7): cuatro veces su gasto real de esos días. Le
 * agotaron el saldo y su IA dejó de contestar a leads reales. El freno de gasto
 * por cliente (`spend-guard.ts`) no lo vio porque, a propósito, no cuenta las
 * simulaciones.
 *
 * Desde ahora las simulaciones pagan con la clave de la plataforma (ver
 * `routes/internal-simulate.ts`), y entre todas no pueden pasar de
 * `SIMULATE_DAILY_USD_CAP` en 24 h: pasado el tope, el simulador contesta 429
 * hasta que el gasto de las últimas 24 h baje.
 *
 * Una simulación es una `llm_calls` sin conversación. Se excluye el rol
 * `qualifier`, que también puede ir sin conversación (formularios) y no es una
 * prueba.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

const DAY_MS = 24 * 60 * 60 * 1_000;
const PAGE = 1_000;
const MAX_PAGES = 30;

export async function simulatorSpendLast24h(supabase: SupabaseClient, now: Date = new Date()): Promise<number> {
  const since = new Date(now.getTime() - DAY_MS).toISOString();
  let total = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await supabase
      .from('llm_calls')
      .select('cost, role')
      .is('conversation_id', null)
      .gte('created_at', since)
      .order('id', { ascending: true })
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw new Error(`simulate-budget: llm_calls: ${error.message}`);
    const rows = (data ?? []) as Array<{ cost: unknown; role: unknown }>;
    for (const r of rows) {
      if (r.role === 'qualifier') continue;
      const cost = Number(r.cost ?? 0);
      if (Number.isFinite(cost)) total += cost;
    }
    if (rows.length < PAGE) break;
  }
  return total;
}
