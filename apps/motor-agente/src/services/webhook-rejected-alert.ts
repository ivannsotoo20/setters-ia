/**
 * Aviso de webhooks de GHL rechazados por la firma (2026-12-28).
 *
 * Del 21 al 28 de diciembre el motor contestó 401 a todo lo que mandaba GHL y
 * ningún correo lo dijo. La alerta de IA muda mira los mensajes guardados en la
 * base de datos, y estos no llegaban a guardarse.
 *
 * Aquí se cuentan los rechazos seguidos, sin ninguna firma válida en medio. Con
 * `MIN_REJECTED` o más se deja un `error_motor` con
 * `payload.kind = 'ghl_webhook_rejected'`, que `notify-trainer` manda a la
 * agencia (Iván). Como mucho uno por cliente cada `THROTTLE_MINUTES`.
 *
 * El cliente se saca del `locationId` de una petición sin verificar. Solo se
 * usa para saber a quién nombrar en el correo; nada de su contenido se guarda.
 *
 * Nunca lanza: se llama mientras se está contestando el 401.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export const WEBHOOK_REJECTED_EVENT_KIND = 'ghl_webhook_rejected';

export const MIN_REJECTED = 5;
const THROTTLE_MINUTES = 180;

export interface WebhookRejectedMonitorDeps {
  now?: () => number;
  log?: { warn: (obj: unknown, msg?: string) => void };
}

export interface WebhookRejectedArgs {
  /** Sin tipar a propósito, igual que en `no-credit-alert.ts`. */
  supabase: SupabaseClient;
  reason: string;
  /** Devuelve el tenant al que iba dirigido, o null si no es nuestro. */
  resolveTenantId: () => Promise<number | null>;
}

export type WebhookRejectedResult = 'counting' | 'sent' | 'throttled' | 'skipped';

export function createWebhookRejectedMonitor(deps: WebhookRejectedMonitorDeps = {}) {
  const now = deps.now ?? Date.now;
  let consecutive = 0;
  let firstRejectedAt: number | null = null;
  let lastAcceptedAt: number | null = null;
  /** Evita consultar la BD en cada rechazo cuando ya se ha avisado. */
  const lastSentAt = new Map<number, number>();

  function accepted(): void {
    consecutive = 0;
    firstRejectedAt = null;
    lastAcceptedAt = now();
  }

  async function rejected(args: WebhookRejectedArgs): Promise<WebhookRejectedResult> {
    consecutive++;
    firstRejectedAt ??= now();
    if (consecutive < MIN_REJECTED) return 'counting';

    // Foto del momento: mientras se consulta la BD pueden entrar más webhooks.
    const count = consecutive;
    const since = firstRejectedAt;
    try {
      const tenantId = await args.resolveTenantId();
      if (tenantId == null) return 'skipped';
      const throttleMs = THROTTLE_MINUTES * 60_000;
      const sentAt = lastSentAt.get(tenantId);
      if (sentAt != null && now() - sentAt < throttleMs) return 'throttled';
      // Se marca antes de esperar a la BD: dos rechazos a la vez, un solo correo.
      lastSentAt.set(tenantId, now());

      const { data: recent, error: recentErr } = await args.supabase
        .from('notification_events')
        .select('id, payload')
        .eq('tenant_id', tenantId)
        .eq('event_type', 'error_motor')
        .gte('created_at', new Date(now() - throttleMs).toISOString())
        .limit(200);
      if (recentErr) throw new Error(recentErr.message);
      const alreadySent = (recent ?? []).some(
        (r) => (r.payload as { kind?: unknown } | null)?.kind === WEBHOOK_REJECTED_EVENT_KIND,
      );
      if (alreadySent) return 'throttled';

      const { error: insErr } = await args.supabase.from('notification_events').insert({
        tenant_id: tenantId,
        event_type: 'error_motor',
        status: 'pending',
        payload: {
          kind: WEBHOOK_REJECTED_EVENT_KIND,
          reason: args.reason,
          rejected_in_a_row: count,
          rejected_since: new Date(since).toISOString(),
          last_accepted_at: lastAcceptedAt ? new Date(lastAcceptedAt).toISOString() : null,
          what_happened:
            `El motor está rechazando los mensajes que manda GoHighLevel porque no reconoce su firma ` +
            `(${count} seguidos, motivo: ${args.reason}). Mientras siga así, la IA no recibe nada de ` +
            `Instagram ni Facebook y no contesta a nadie por ahí. WhatsApp no pasa por GoHighLevel. ` +
            `Causa más probable: GoHighLevel ha cambiado la clave con la que firma y el motor no ha ` +
            `podido descargar la nueva. La clave vigente está en su Webhook Integration Guide y va en ` +
            `GHL_WEBHOOK_ED25519_PUBLIC_KEY_PEM, en el .env.local del VPS.`,
        },
      });
      if (insErr) throw new Error(insErr.message);
      return 'sent';
    } catch (err) {
      lastSentAt.clear();
      deps.log?.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'webhook-rejected: no se pudo avisar',
      );
      return 'skipped';
    }
  }

  return { accepted, rejected };
}

export type WebhookRejectedMonitor = ReturnType<typeof createWebhookRejectedMonitor>;
