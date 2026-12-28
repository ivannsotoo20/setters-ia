/**
 * Parte diario del setter (2026-12-09).
 *
 * Iván, tras la caída del 6 al 9-dic (saldo agotado por las baterías de
 * pruebas, 13 personas sin respuesta): una revisión diaria de que todo funciona
 * y de que no se va dinero en errores. Esto la hace el motor, sin llamar a
 * ningún modelo: solo consultas a la base de datos.
 *
 * Una vez al día, a partir de `DAILY_HEALTH_REPORT_HOUR` (hora de Madrid), por
 * cada cliente con actividad en las últimas 24 h, encola un `error_motor` con
 * `payload.kind = 'daily_health'` que `notify-trainer` manda a los agency
 * admins. El asunto dice "todo en orden" o cuántas cosas hay que revisar.
 *
 * Qué mira (últimas 24 h): turnos y cuántos fallaron (y si fue por saldo),
 * llamadas rechazadas por saldo, turnos abandonados, personas esperando ahora
 * mismo, gasto real contra la media de los 7 días anteriores, gasto de las
 * simulaciones, y si hubo alguna llamada buena con gente escribiendo.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { isAnthropicNoCreditError } from '../lib/anthropic-errors.js';
import { findSilentConversations } from './silent-ai-check.js';

export const DAILY_HEALTH_EVENT_KIND = 'daily_health';

const DAY_MS = 24 * 60 * 60 * 1_000;
const PAGE = 1_000;
const MAX_PAGES = 30;

export interface DailyHealthMetrics {
  tenantId: number;
  turns: number;
  failedTurns: number;
  noCreditTurns: number;
  /** Llamadas al modelo rechazadas por saldo (turnos y clasificador). */
  noCreditCalls: number;
  otherErrorSample: string | null;
  abandoned: number;
  waitingNow: number;
  leadMessages: number;
  okCalls: number;
  realUsd: number;
  simUsd: number;
  /**
   * 2026-12-28 — Canales que recibían mensajes cada día y llevan 24 h sin ninguno.
   * Del 21 al 28-dic GoHighLevel cambió su clave de firma, el motor rechazó todo
   * Instagram y Facebook, y el parte dijo «todo en orden» (o no salió).
   */
  muteChannels?: MuteChannel[];
  /** Media diaria de gasto real de los 7 días anteriores; null sin historia. */
  avgRealUsd7d: number | null;
  /**
   * Si el tenant trajo su clave y está aparcada (`blob_disabled`), desde cuándo:
   * su tráfico lo paga la clave de la plataforma. null en el caso normal.
   */
  platformKeySince?: string | null;
}

export interface MuteChannel {
  channelId: number;
  label: string;
  /** Mensajes de personas al día, media de los 7 días anteriores. */
  avgPerDay: number;
}

/** Por debajo de esto, un día a cero es normal (el WhatsApp de Tania ronda los 5). */
const MUTE_MIN_AVG_PER_DAY = 10;
const MUTE_MIN_ACTIVE_DAYS = 5;

const CHANNEL_LABELS: Record<string, string> = {
  instagram_dm: 'Instagram',
  facebook_messenger: 'Facebook',
  whatsapp: 'WhatsApp',
};

/**
 * Canales mudos: cero mensajes de personas en 24 h cuando la semana anterior
 * tuvieron al menos 10 al día de media y movimiento 5 días o más.
 */
export function findMuteChannels(
  messages: ReadonlyArray<{ tenantId: number; channelId: number; sentAtMs: number }>,
  nowMs: number,
  labelOf: (channelId: number) => string,
): Map<number, MuteChannel[]> {
  const stats = new Map<string, { tenantId: number; channelId: number; today: number; prev: number; days: Set<number> }>();
  for (const m of messages) {
    const age = nowMs - m.sentAtMs;
    if (age < 0 || age >= 8 * DAY_MS) continue;
    const key = `${m.tenantId}:${m.channelId}`;
    let s = stats.get(key);
    if (!s) stats.set(key, (s = { tenantId: m.tenantId, channelId: m.channelId, today: 0, prev: 0, days: new Set() }));
    if (age < DAY_MS) s.today++;
    else {
      s.prev++;
      s.days.add(Math.floor(age / DAY_MS));
    }
  }
  const out = new Map<number, MuteChannel[]>();
  for (const s of stats.values()) {
    const avg = s.prev / 7;
    if (s.today > 0 || avg < MUTE_MIN_AVG_PER_DAY || s.days.size < MUTE_MIN_ACTIVE_DAYS) continue;
    const list = out.get(s.tenantId) ?? [];
    list.push({ channelId: s.channelId, label: labelOf(s.channelId), avgPerDay: Math.round(avg) });
    out.set(s.tenantId, list);
  }
  return out;
}

export interface DailyHealthVerdict {
  status: 'ok' | 'attention';
  findings: string[];
}

const usd = (n: number) => `${n.toFixed(2)} $`;

/**
 * Lo que conviene saber sin que sea un fallo: el parte sigue «en orden». Hoy,
 * solo una: la clave propia del tenant está aparcada y su gasto lo paga Fyzon
 * (Tania, desde el 9-dic-2026). Que se vea cada día para no olvidar devolverla.
 */
export function dailyHealthNotes(m: DailyHealthMetrics): string[] {
  const notes: string[] = [];
  if (m.platformKeySince) {
    const since = m.platformKeySince.slice(0, 10);
    notes.push(
      `Usa la clave de Anthropic de Fyzon desde el ${since}: su gasto real de las últimas 24 h (${usd(m.realUsd)}) lo paga Fyzon. Cuando recargue su cuenta, hay que devolverle su clave.`,
    );
  }
  return notes;
}

/** Lo que hay que revisar. Sin hallazgos, todo en orden. */
export function evaluateDailyHealth(m: DailyHealthMetrics): DailyHealthVerdict {
  const findings: string[] = [];
  for (const c of m.muteChannels ?? []) {
    findings.push(
      `${c.label} lleva 24 h sin recibir ningún mensaje, cuando la semana anterior entraban unos ${c.avgPerDay} al día. Puede que no estén llegando al motor: revisa la conexión y los avisos de mensajes rechazados.`,
    );
  }
  if (m.noCreditCalls > 0) {
    findings.push(
      `La clave de Anthropic se quedó sin saldo: ${m.noCreditCalls} llamadas rechazadas. Hay que recargar.`,
    );
  }
  // Solo si la IA lo intentó o alguien espera: en un tenant con la IA apagada a
  // propósito (tenant 2) escribir sin turnos no es una caída.
  if (m.leadMessages > 0 && m.okCalls === 0 && (m.failedTurns > 0 || m.waitingNow > 0)) {
    findings.push(
      `Ninguna llamada a la IA salió bien en 24 h, y escribieron ${m.leadMessages} mensajes. La IA está caída.`,
    );
  }
  if (m.waitingNow > 0) {
    findings.push(`${m.waitingNow} ${m.waitingNow === 1 ? 'persona lleva' : 'personas llevan'} más de 15 min sin respuesta ahora mismo.`);
  }
  if (m.abandoned > 0) {
    findings.push(`${m.abandoned} turnos se abandonaron tras agotar los reintentos.`);
  }
  const otherFailed = m.failedTurns - m.noCreditTurns;
  if (otherFailed >= 3 || (m.turns > 0 && otherFailed / m.turns > 0.05 && otherFailed > 0)) {
    const pct = m.turns > 0 ? Math.round((otherFailed / m.turns) * 100) : 0;
    findings.push(
      `${otherFailed} turnos fallaron por otros motivos (${pct} % de ${m.turns}).` +
        (m.otherErrorSample ? ` Ejemplo: ${m.otherErrorSample}` : ''),
    );
  }
  if (m.avgRealUsd7d != null && m.realUsd > Math.max(2 * m.avgRealUsd7d, m.avgRealUsd7d + 3)) {
    findings.push(
      `El gasto real (${usd(m.realUsd)}) duplica la media de los 7 días anteriores (${usd(m.avgRealUsd7d)} al día).`,
    );
  }
  if (m.simUsd >= 1) {
    findings.push(`Las simulaciones gastaron ${usd(m.simUsd)} (pruebas, con la clave de la plataforma).`);
  }
  return { status: findings.length > 0 ? 'attention' : 'ok', findings };
}

async function paged<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  label: string,
): Promise<T[]> {
  const out: T[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await fetchPage(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw new Error(`daily-health: ${label}: ${error.message}`);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

async function parkedKeys(supabase: SupabaseClient): Promise<Array<{ tenant_id: unknown; parked_at: unknown }>> {
  const { data, error } = await supabase
    .from('tenant_configs')
    .select('tenant_id, parked_at:anthropic_api_key_encrypted->>disabled_at');
  if (error || !Array.isArray(data)) return [];
  return data as Array<{ tenant_id: unknown; parked_at: unknown }>;
}

async function muteChannels(supabase: SupabaseClient, nowMs: number): Promise<Map<number, MuteChannel[]>> {
  const msgs = await paged<{ tenant_id: unknown; conversation_id: unknown; sent_at: string }>(
    (from, to) =>
      supabase
        .from('conversation_messages')
        .select('tenant_id, conversation_id, sent_at')
        .eq('source', 'lead')
        .gte('sent_at', new Date(nowMs - 8 * DAY_MS).toISOString())
        .order('id', { ascending: true })
        .range(from, to),
    'mensajes por canal',
  );
  if (msgs.length === 0) return new Map();
  const convIds = [...new Set(msgs.map((m) => Number(m.conversation_id)))];
  const channelOf = new Map<number, number>();
  // De 200 en 200: la lista de ids va en la URL.
  for (let i = 0; i < convIds.length; i += 200) {
    const { data, error } = await supabase
      .from('conversations')
      .select('id, channel_id')
      .in('id', convIds.slice(i, i + 200));
    if (error) throw new Error(`daily-health: canales: ${error.message}`);
    for (const c of (data ?? []) as Array<{ id: unknown; channel_id: unknown }>) {
      channelOf.set(Number(c.id), Number(c.channel_id));
    }
  }
  const { data: channels, error: chErr } = await supabase
    .from('channels')
    .select('id, channel_type')
    .in('id', [...new Set(channelOf.values())]);
  if (chErr) throw new Error(`daily-health: canales: ${chErr.message}`);
  const labels = new Map(
    ((channels ?? []) as Array<{ id: unknown; channel_type: unknown }>).map((c) => [
      Number(c.id),
      CHANNEL_LABELS[String(c.channel_type)] ?? String(c.channel_type),
    ]),
  );
  return findMuteChannels(
    msgs
      .filter((m) => channelOf.has(Number(m.conversation_id)))
      .map((m) => ({
        tenantId: Number(m.tenant_id),
        channelId: channelOf.get(Number(m.conversation_id))!,
        sentAtMs: Date.parse(m.sent_at),
      })),
    nowMs,
    (id) => labels.get(id) ?? `El canal ${id}`,
  );
}

export async function collectDailyHealth(
  supabase: SupabaseClient,
  now: Date = new Date(),
): Promise<DailyHealthMetrics[]> {
  const nowMs = now.getTime();
  const dayAgo = new Date(nowMs - DAY_MS).toISOString();
  const weekAgo = new Date(nowMs - 8 * DAY_MS).toISOString();

  const [runs, calls, leadMsgs, events, silent, parked, mute] = await Promise.all([
    paged<{ tenant_id: unknown; outcome: unknown; error_message: unknown }>(
      (from, to) =>
        supabase
          .from('pipeline_runs')
          .select('tenant_id, outcome, error_message')
          .gte('created_at', dayAgo)
          .not('conversation_id', 'is', null)
          .order('id', { ascending: true })
          .range(from, to),
      'pipeline_runs',
    ),
    paged<{ tenant_id: unknown; conversation_id: unknown; cost: unknown; status: unknown; role: unknown; error_message: unknown; created_at: string }>(
      (from, to) =>
        supabase
          .from('llm_calls')
          .select('tenant_id, conversation_id, cost, status, role, error_message, created_at')
          .gte('created_at', weekAgo)
          .order('id', { ascending: true })
          .range(from, to),
      'llm_calls',
    ),
    paged<{ tenant_id: unknown }>(
      (from, to) =>
        supabase
          .from('conversation_messages')
          .select('tenant_id')
          .eq('source', 'lead')
          .gte('sent_at', dayAgo)
          .order('id', { ascending: true })
          .range(from, to),
      'conversation_messages',
    ),
    paged<{ tenant_id: unknown; payload: unknown }>(
      (from, to) =>
        supabase
          .from('notification_events')
          .select('tenant_id, payload')
          .eq('event_type', 'error_motor')
          .gte('created_at', dayAgo)
          .order('id', { ascending: true })
          .range(from, to),
      'notification_events',
    ),
    findSilentConversations({ supabase: supabase as never, now: () => now, lookbackHours: 24 }),
    // Solo la fecha de aparcado: el blob cifrado no sale de la BD.
    parkedKeys(supabase),
    muteChannels(supabase, nowMs),
  ]);

  const byTenant = new Map<number, DailyHealthMetrics>();
  const get = (tenantId: number) => {
    let m = byTenant.get(tenantId);
    if (!m) {
      m = {
        tenantId,
        turns: 0,
        failedTurns: 0,
        noCreditTurns: 0,
        noCreditCalls: 0,
        otherErrorSample: null,
        abandoned: 0,
        waitingNow: 0,
        leadMessages: 0,
        okCalls: 0,
        realUsd: 0,
        simUsd: 0,
        avgRealUsd7d: null,
      };
      byTenant.set(tenantId, m);
    }
    return m;
  };

  for (const r of runs) {
    const m = get(Number(r.tenant_id));
    m.turns++;
    if (r.outcome !== 'success') {
      m.failedTurns++;
      const msg = String(r.error_message ?? '');
      if (isAnthropicNoCreditError(msg)) m.noCreditTurns++;
      else if (r.outcome === 'pipeline_error' && !m.otherErrorSample && msg) m.otherErrorSample = msg.slice(0, 160);
    }
  }

  const realPrevByTenant = new Map<number, number>();
  const tenantsWithHistory = new Set<number>();
  for (const c of calls) {
    const tenantId = Number(c.tenant_id);
    const cost = Number(c.cost ?? 0);
    const createdMs = Date.parse(c.created_at);
    const inLastDay = createdMs >= nowMs - DAY_MS;
    const isReal = c.conversation_id != null;
    if (inLastDay) {
      const m = get(tenantId);
      if (c.status === 'error') {
        if (isAnthropicNoCreditError(String(c.error_message ?? ''))) m.noCreditCalls++;
      } else {
        m.okCalls++;
      }
      if (Number.isFinite(cost)) {
        if (isReal) m.realUsd += cost;
        else if (c.role !== 'qualifier') m.simUsd += cost;
      }
    } else if (isReal && Number.isFinite(cost)) {
      tenantsWithHistory.add(tenantId);
      realPrevByTenant.set(tenantId, (realPrevByTenant.get(tenantId) ?? 0) + cost);
    }
  }

  for (const l of leadMsgs) get(Number(l.tenant_id)).leadMessages++;
  for (const e of events) {
    if ((e.payload as { kind?: unknown } | null)?.kind === 'ai_turn_abandoned') get(Number(e.tenant_id)).abandoned++;
  }
  for (const s of silent) get(Number(s.tenantId)).waitingNow++;

  for (const [tenantId, m] of byTenant) {
    if (tenantsWithHistory.has(tenantId)) m.avgRealUsd7d = (realPrevByTenant.get(tenantId) ?? 0) / 7;
  }
  for (const p of parked) {
    const m = byTenant.get(Number(p.tenant_id));
    if (m && typeof p.parked_at === 'string' && p.parked_at) m.platformKeySince = p.parked_at;
  }

  for (const [tenantId, channels] of mute) get(tenantId).muteChannels = channels;

  return [...byTenant.values()].filter(
    // Mensajes sin turnos no cuentan como actividad: es un tenant con la IA
    // apagada o sin integración, y no hay nada que vigilar.
    (m) => (m.muteChannels?.length ?? 0) > 0 || m.turns > 0 || m.okCalls > 0 || m.noCreditCalls > 0 || m.simUsd > 0 || m.waitingNow > 0,
  );
}

/** "2026-12-09" y la hora (0-23) en Madrid. */
export function madridDayAndHour(now: Date): { day: string; hour: number } {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', hourCycle: 'h23' }).format(now),
  );
  return { day, hour };
}

export interface DailyHealthDeps {
  supabase: SupabaseClient;
  /** true si a este proceso le toca mandar el parte de ese día (SET NX). */
  claimDay: (day: string) => Promise<boolean>;
  hourLocal: number;
  now?: () => Date;
  log?: { info: (obj: unknown, msg?: string) => void; warn: (obj: unknown, msg?: string) => void };
}

export async function runDailyHealthReport(
  deps: DailyHealthDeps,
): Promise<{ sent: number; skipped: 'too_early' | 'already_sent' | null }> {
  const now = (deps.now ?? (() => new Date()))();
  const { day, hour } = madridDayAndHour(now);
  if (hour < deps.hourLocal) return { sent: 0, skipped: 'too_early' };

  // Primero se recogen los datos: si falla, el parte de hoy se reintenta en el
  // siguiente tick en vez de perderse.
  const metrics = await collectDailyHealth(deps.supabase, now);
  if (!(await deps.claimDay(day))) return { sent: 0, skipped: 'already_sent' };

  let sent = 0;
  for (const m of metrics) {
    const verdict = evaluateDailyHealth(m);
    const { error } = await deps.supabase.from('notification_events').insert({
      tenant_id: m.tenantId,
      event_type: 'error_motor',
      status: 'pending',
      payload: {
        kind: DAILY_HEALTH_EVENT_KIND,
        day,
        status: verdict.status,
        findings: verdict.findings,
        notes: dailyHealthNotes(m),
        metrics: {
          turns: m.turns,
          failed_turns: m.failedTurns,
          lead_messages: m.leadMessages,
          waiting_now: m.waitingNow,
          real_usd: Number(m.realUsd.toFixed(2)),
          avg_real_usd_7d: m.avgRealUsd7d == null ? null : Number(m.avgRealUsd7d.toFixed(2)),
          sim_usd: Number(m.simUsd.toFixed(2)),
          no_credit_calls: m.noCreditCalls,
        },
      },
    });
    if (error) {
      deps.log?.warn({ tenantId: m.tenantId, err: error.message }, 'daily-health: no se pudo encolar el parte');
      continue;
    }
    sent++;
  }
  deps.log?.info({ day, sent, tenants: metrics.length }, 'daily-health: parte diario encolado');
  return { sent, skipped: null };
}
