/**
 * Aviso de saldo agotado en Anthropic (2026-12-09).
 *
 * Del 6 al 9 de diciembre la IA de Tania (tenant 7) no contestó a 13 personas:
 * la clave de Anthropic que usa se quedó sin saldo. El motor lo veía en cada
 * turno ("Your credit balance is too low"), pero solo avisaba de los síntomas:
 * un correo de "turno abandonado" por conversación y la alerta de IA muda, sin
 * decir la causa. Este aviso dice la causa en cuanto falla la primera llamada,
 * una vez por tenant cada `throttleMinutes`.
 *
 * Es un `notification_events` con event_type `error_motor` y
 * `payload.kind = 'anthropic_no_credit'`: `notify-trainer` lo manda a los
 * agency admins (Iván), igual que el resto de avisos técnicos.
 *
 * Nunca lanza: lo llaman rutas de fallo que ya están gestionando otro error.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export const NO_CREDIT_EVENT_KIND = 'anthropic_no_credit';

const DEFAULT_THROTTLE_MINUTES = 180;

export interface NoCreditAlertDeps {
  /** Sin tipar a propósito: lo llaman servicios con cliente tipado y sin tipar. */
  supabase: SupabaseClient;
  now?: () => Date;
  throttleMinutes?: number;
  log?: { warn: (obj: unknown, msg?: string) => void };
}

export interface NoCreditAlertArgs {
  /** Si no llega, se busca por la conversación. */
  tenantId?: number | null;
  conversationId?: number | null;
  /** Dónde falló: un turno del setter o el clasificador del primer mensaje. */
  source: 'turn' | 'intent_gate';
  error: string;
}

export type NoCreditAlertResult = 'sent' | 'throttled' | 'skipped';

export async function notifyNoCredit(
  deps: NoCreditAlertDeps,
  args: NoCreditAlertArgs,
): Promise<NoCreditAlertResult> {
  const { supabase, log } = deps;
  const nowMs = (deps.now ?? (() => new Date()))().getTime();
  const throttleMs = (deps.throttleMinutes ?? DEFAULT_THROTTLE_MINUTES) * 60_000;

  try {
    let tenantId = args.tenantId ?? null;
    if (tenantId == null && args.conversationId != null) {
      const { data: conv } = await supabase
        .from('conversations')
        .select('tenant_id')
        .eq('id', args.conversationId)
        .maybeSingle();
      tenantId = conv?.tenant_id != null ? Number(conv.tenant_id) : null;
    }
    if (tenantId == null) return 'skipped';

    const { data: recent, error: recentErr } = await supabase
      .from('notification_events')
      .select('id, payload, created_at')
      .eq('tenant_id', tenantId)
      .eq('event_type', 'error_motor')
      .gte('created_at', new Date(nowMs - throttleMs).toISOString())
      .limit(200);
    if (recentErr) {
      log?.warn({ tenantId, err: recentErr.message }, 'no-credit: no se pudo mirar si ya se avisó');
      return 'skipped';
    }
    const alreadySent = (recent ?? []).some(
      (r) => (r.payload as { kind?: unknown } | null)?.kind === NO_CREDIT_EVENT_KIND,
    );
    if (alreadySent) return 'throttled';

    const { error: insErr } = await supabase.from('notification_events').insert({
      tenant_id: tenantId,
      event_type: 'error_motor',
      status: 'pending',
      payload: {
        kind: NO_CREDIT_EVENT_KIND,
        source: args.source,
        conversation_id: args.conversationId ?? null,
        error: args.error.slice(0, 300),
        what_happened:
          'La clave de Anthropic que usa este cliente se ha quedado sin saldo y la IA no puede ' +
          'contestar a nadie hasta que se recargue. Cuando vuelva a haber saldo, el motor reintenta ' +
          'solo los turnos que fallaron por esto, siempre que la persona escribiera hace menos de 23 h ' +
          '(la ventana de 24 h de Meta). Lo que quede fuera de esa ventana hay que contestarlo a mano.',
      },
    });
    if (insErr) {
      log?.warn({ tenantId, err: insErr.message }, 'no-credit: no se pudo encolar el aviso');
      return 'skipped';
    }
    return 'sent';
  } catch (err) {
    log?.warn({ err: (err as Error).message }, 'no-credit: fallo al avisar');
    return 'skipped';
  }
}
