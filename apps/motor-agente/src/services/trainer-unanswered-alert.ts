/**
 * Aviso a la entrenadora: chats sin respuesta (2026-12-28).
 *
 * La alarma de IA muda (`silent-ai-check.ts`) solo escribe a la agencia. Si Iván no
 * ve el correo, la entrenadora no sabe que alguien está esperando, y pasadas 24 h
 * Meta ya no deja contestar por la API. Esto le manda a ella la lista de personas
 * por contestar, en lenguaje llano y con la hora límite de cada una.
 *
 * Usa la misma detección con más margen (60 min por defecto frente a 15): a esa
 * hora ya han pasado cuatro de los cinco reintentos, así que lo que queda necesita
 * a una persona.
 *
 * Apagado por defecto. Se enciende por tenant con
 * `tenant_configs.lead_qualification.trainer_unanswered_alert_minutes`. El correo
 * sale por la vía del entrenador (`trainerEmail` + suscripción `handoff`): es un
 * evento `handoff` con `payload.kind = 'chat_unanswered'`, porque es el mismo aviso,
 * «este chat necesita a una persona», y no hace falta otro tipo de evento en la BD.
 *
 * El correo no lleva el texto de la persona: son datos de salud y se leen en el chat.
 * Sale uno por persona, con su `lead_id` para que el borrado RGPD del panel lo
 * encuentre. Si son más de `MAX_SINGLE_EMAILS` a la vez (una avería), va un solo
 * correo sin nombres.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@fyzon/db';
import { enqueueNotification } from './notify-trainer.js';
import { findSilentConversations, type SilentConversation } from './silent-ai-check.js';
import { CHAT_UNANSWERED_KIND } from '../lib/email-templates.js';

type SupabaseTyped = SupabaseClient<Database>;

const HOUR_MS = 3_600_000;
/** Ventana de Meta para contestar por la API. También hasta dónde se mira atrás. */
const REPLY_WINDOW_MS = 24 * HOUR_MS;
const MIN_THRESHOLD_MINUTES = 15;
const MAX_SINGLE_EMAILS = 3;

export interface TrainerUnansweredDeps {
  supabase: SupabaseTyped;
  now?: () => Date;
  log?: {
    warn: (obj: unknown, msg?: string) => void;
    error: (obj: unknown, msg?: string) => void;
  };
}

export interface TrainerUnansweredResult {
  enqueued: number;
  errors: number;
}

/** Minutos del tenant, o null si no tiene el aviso encendido. */
export function parseUnansweredMinutes(leadQualification: unknown): number | null {
  const raw = (leadQualification as Record<string, unknown> | null)?.trainer_unanswered_alert_minutes;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  return Math.max(MIN_THRESHOLD_MINUTES, raw);
}

/** Nunca lanza: un fallo se registra y cuenta en `errors`. */
export async function alertTrainerUnanswered(
  deps: TrainerUnansweredDeps,
): Promise<TrainerUnansweredResult> {
  const now = (deps.now ?? (() => new Date()))();
  const log = deps.log ?? {
    warn: (obj: unknown, msg?: string) => console.warn(msg ?? '', obj),
    error: (obj: unknown, msg?: string) => console.error(msg ?? '', obj),
  };
  const result: TrainerUnansweredResult = { enqueued: 0, errors: 0 };

  let tenants: Array<{ tenantId: number; minutes: number }>;
  try {
    const { data, error } = await deps.supabase
      .from('tenant_configs')
      .select('tenant_id, lead_qualification');
    if (error) throw new Error(error.message);
    tenants = (data ?? []).flatMap((r) => {
      const minutes = parseUnansweredMinutes(r.lead_qualification);
      return minutes == null ? [] : [{ tenantId: Number(r.tenant_id), minutes }];
    });
  } catch (err) {
    log.error({ err: (err as Error).message }, 'trainer-unanswered: config no leída');
    return { enqueued: 0, errors: 1 };
  }

  for (const { tenantId, minutes } of tenants) {
    try {
      const silent = await findSilentConversations({
        supabase: deps.supabase,
        now: () => now,
        thresholdMinutes: minutes,
        lookbackHours: REPLY_WINDOW_MS / HOUR_MS,
      });
      const mine = silent.filter((s) => s.tenantId === tenantId);
      if (mine.length === 0) continue;
      const alerted = await loadAlerted(deps.supabase, tenantId, now);
      const fresh = mine.filter((s) => !alerted.has(alertKey(s.conversationId, s.lastLeadMessageId)));
      if (fresh.length === 0) continue;

      const payloads =
        fresh.length > MAX_SINGLE_EMAILS
          ? [{ conversations: fresh.map(toItem) }]
          : (await loadLeads(deps.supabase, fresh)).map(({ silent: s, leadId, name }) => ({
              lead_id: leadId,
              conversation_id: s.conversationId,
              lead_first_name: name,
              conversations: [toItem(s)],
            }));
      for (const p of payloads) {
        const enq = await enqueueNotification({
          supabase: deps.supabase,
          tenantId,
          eventType: 'handoff',
          payload: { kind: CHAT_UNANSWERED_KIND, threshold_minutes: minutes, ...p },
        });
        if (!enq.ok) throw new Error(enq.error);
        result.enqueued++;
      }
      log.warn(
        { tenantId, conversationIds: fresh.map((s) => s.conversationId) },
        'trainer-unanswered: aviso encolado para la entrenadora',
      );
    } catch (err) {
      result.errors++;
      log.error({ tenantId, err: (err as Error).message }, 'trainer-unanswered: no se pudo avisar');
    }
  }
  return result;
}

const toItem = (s: SilentConversation) => ({
  conversation_id: s.conversationId,
  channel_type: s.channelType,
  last_lead_message_id: s.lastLeadMessageId,
  last_lead_at: s.lastLeadAt,
  reply_before: new Date(Date.parse(s.lastLeadAt) + REPLY_WINDOW_MS).toISOString(),
});

const alertKey = (conversationId: unknown, messageId: unknown): string =>
  `${Number(conversationId)}:${Number(messageId)}`;

/** Los mensajes de los que ya se avisó: cada uno, una sola vez. */
async function loadAlerted(supabase: SupabaseTyped, tenantId: number, now: Date): Promise<Set<string>> {
  const { data, error } = await supabase
    .from('notification_events')
    .select('payload')
    .eq('tenant_id', tenantId)
    .eq('event_type', 'handoff')
    .gte('created_at', new Date(now.getTime() - REPLY_WINDOW_MS - HOUR_MS).toISOString());
  if (error) throw new Error(error.message);
  const keys = new Set<string>();
  for (const e of data ?? []) {
    const p = e.payload as { kind?: unknown; conversations?: Array<Record<string, unknown>> } | null;
    if (p?.kind !== CHAT_UNANSWERED_KIND) continue;
    for (const c of p.conversations ?? []) keys.add(alertKey(c.conversation_id, c.last_lead_message_id));
  }
  return keys;
}

/** Cada persona con su nombre o, si no lo hay, el final de su teléfono. */
async function loadLeads(
  supabase: SupabaseTyped,
  silent: SilentConversation[],
): Promise<Array<{ silent: SilentConversation; leadId: number | null; name: string | null }>> {
  const { data: convs, error: convErr } = await supabase
    .from('conversations')
    .select('id, lead_id')
    .in('id', silent.map((s) => s.conversationId));
  if (convErr) throw new Error(convErr.message);
  const { data: leads, error: leadErr } = await supabase
    .from('leads')
    .select('id, first_name, last_name, phone')
    .in('id', (convs ?? []).map((c) => Number(c.lead_id)));
  if (leadErr) throw new Error(leadErr.message);
  const byLead = new Map((leads ?? []).map((l) => [Number(l.id), l] as const));
  const leadOf = new Map((convs ?? []).map((c) => [Number(c.id), Number(c.lead_id)] as const));
  return silent.map((s) => {
    const leadId = leadOf.get(s.conversationId) ?? null;
    const l = leadId == null ? undefined : byLead.get(leadId);
    const name = [l?.first_name, l?.last_name].filter((x) => x?.trim()).join(' ').trim();
    return {
      silent: s,
      leadId,
      name: name || (l?.phone ? `Teléfono terminado en ${l.phone.slice(-4)}` : null),
    };
  });
}
