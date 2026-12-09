/**
 * Reintento de los turnos que cayeron por falta de saldo (2026-12-09).
 *
 * Cuando la clave de Anthropic se queda sin saldo, cada turno falla, se
 * reintenta con esperas crecientes (`debounce-failure.ts`) y, agotados los
 * intentos (~1,7 h), sale de la cola. Si el saldo vuelve después, nadie contesta
 * a esa persona hasta que escriba otra vez. Del 6 al 9-dic eso dejó a 13
 * personas de Tania sin respuesta.
 *
 * Esto vuelve a encolar esos turnos. Una conversación entra si:
 *   - tiene un `pipeline_runs` con `pipeline_error` por falta de saldo en las
 *     últimas `windowHours`;
 *   - está activa, sin handoff y con la IA sin pausar;
 *   - su último mensaje (sin contar los `system`) es de la persona y tiene menos
 *     de `windowHours`: dentro de la ventana de 24 h de Meta, fuera de ella el
 *     canal no deja contestar con texto libre;
 *   - no está ya en la cola, y no se ha reintentado en la última `throttleSeconds`.
 *
 * Por qué no cuesta dinero: Anthropic rechaza sin generar cuando no hay saldo,
 * así que mientras siga sin saldo cada reintento es gratis. En cuanto vuelve, el
 * turno se hace como cualquier otro. Solo se reintentan los fallos de saldo:
 * otro error puede repetirse pagando (conversación 15128, 12-nov).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isAnthropicNoCreditError } from '../lib/anthropic-errors.js';
import { isAiPausedFromDb } from '../lib/ai-pause.js';

const DEFAULT_WINDOW_HOURS = 23;
const DEFAULT_THROTTLE_SECONDS = 3_600;

/** La cola de turnos, inyectada para poder probarlo sin Redis. */
export interface TurnRecoveryQueue {
  isPending(conversationId: number): Promise<boolean>;
  /** true si este reintento se lo queda quien llama (SET NX con caducidad). */
  claim(conversationId: number, ttlSeconds: number): Promise<boolean>;
  /** Borra el contador de fallos y encola el turno. */
  requeue(conversationId: number): Promise<void>;
}

export interface TurnRecoveryDeps {
  supabase: SupabaseClient;
  queue: TurnRecoveryQueue;
  now?: () => Date;
  windowHours?: number;
  throttleSeconds?: number;
  log?: { info: (obj: unknown, msg?: string) => void; warn: (obj: unknown, msg?: string) => void };
}

export type TurnRecoverySkip =
  | 'not_active'
  | 'paused_or_handoff'
  | 'answered_or_old'
  | 'pending'
  | 'throttled';

export interface TurnRecoveryResult {
  candidates: number;
  requeued: number[];
  skipped: Partial<Record<TurnRecoverySkip, number>>;
}

export async function recoverNoCreditTurns(deps: TurnRecoveryDeps): Promise<TurnRecoveryResult> {
  const { supabase, queue } = deps;
  const nowMs = (deps.now ?? (() => new Date()))().getTime();
  const windowMs = (deps.windowHours ?? DEFAULT_WINDOW_HOURS) * 3_600_000;
  const throttleSeconds = deps.throttleSeconds ?? DEFAULT_THROTTLE_SECONDS;
  const sinceIso = new Date(nowMs - windowMs).toISOString();
  const result: TurnRecoveryResult = { candidates: 0, requeued: [], skipped: {} };
  const skip = (why: TurnRecoverySkip) => {
    result.skipped[why] = (result.skipped[why] ?? 0) + 1;
  };

  // 1. Turnos caídos por saldo dentro de la ventana.
  const { data: runs, error: runsErr } = await supabase
    .from('pipeline_runs')
    .select('conversation_id, error_message, created_at')
    .eq('outcome', 'pipeline_error')
    .gte('created_at', sinceIso)
    .order('created_at', { ascending: false })
    .limit(2000);
  if (runsErr) throw new Error(`turn-recovery: pipeline_runs: ${runsErr.message}`);

  const ids = [
    ...new Set(
      ((runs ?? []) as Array<{ conversation_id: unknown; error_message: unknown }>)
        .filter((r) => r.conversation_id != null && isAnthropicNoCreditError(String(r.error_message ?? '')))
        .map((r) => Number(r.conversation_id)),
    ),
  ];
  result.candidates = ids.length;
  if (ids.length === 0) return result;

  // 2. Solo conversaciones en las que la IA debería estar contestando.
  const { data: convs, error: convErr } = await supabase
    .from('conversations')
    .select('id, state, ai_paused_until, is_handoff_to_human')
    .in('id', ids);
  if (convErr) throw new Error(`turn-recovery: conversations: ${convErr.message}`);

  // 3. Último mensaje de cada una dentro de la ventana ('system' no cuenta).
  const { data: msgs, error: msgErr } = await supabase
    .from('conversation_messages')
    .select('conversation_id, source, sent_at')
    .in('conversation_id', ids)
    .in('source', ['lead', 'ai', 'human'])
    .gte('sent_at', sinceIso)
    .order('sent_at', { ascending: false })
    .limit(5000);
  if (msgErr) throw new Error(`turn-recovery: conversation_messages: ${msgErr.message}`);
  const lastSource = new Map<number, string>();
  for (const m of (msgs ?? []) as Array<{ conversation_id: unknown; source: unknown; sent_at: string }>) {
    const id = Number(m.conversation_id);
    if (!lastSource.has(id)) lastSource.set(id, String(m.source));
  }

  const convById = new Map(
    ((convs ?? []) as Array<{
      id: unknown;
      state: unknown;
      ai_paused_until: unknown;
      is_handoff_to_human: unknown;
    }>).map((c) => [Number(c.id), c] as const),
  );

  for (const id of ids) {
    const c = convById.get(id);
    if (!c || c.state !== 'active') {
      skip('not_active');
      continue;
    }
    if (c.is_handoff_to_human === true || isAiPausedFromDb(c.ai_paused_until as string | null, nowMs)) {
      skip('paused_or_handoff');
      continue;
    }
    // Sin mensajes en la ventana, o el último ya no es de la persona.
    if (lastSource.get(id) !== 'lead') {
      skip('answered_or_old');
      continue;
    }
    if (await queue.isPending(id)) {
      skip('pending');
      continue;
    }
    if (!(await queue.claim(id, throttleSeconds))) {
      skip('throttled');
      continue;
    }
    await queue.requeue(id);
    result.requeued.push(id);
  }

  if (result.requeued.length > 0) {
    deps.log?.info(
      { requeued: result.requeued, skipped: result.skipped },
      'turn-recovery: turnos caídos por saldo vueltos a encolar',
    );
  }
  return result;
}
