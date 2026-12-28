import { describe, expect, it, vi } from 'vitest';
import RedisMock from 'ioredis-mock';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isAnthropicNoCreditError } from '../src/lib/anthropic-errors.js';
import { notifyNoCredit, NO_CREDIT_EVENT_KIND } from '../src/services/no-credit-alert.js';
import { handleDebounceFailure } from '../src/services/debounce-failure.js';
import { recoverNoCreditTurns, type TurnRecoveryQueue } from '../src/services/turn-recovery.js';
import {
  evaluateDailyHealth,
  madridDayAndHour,
  runDailyHealthReport,
  dailyHealthNotes,
  type DailyHealthMetrics,
} from '../src/services/daily-health-report.js';
import { renderAgencyEmailTemplate } from '../src/lib/email-templates.js';

/**
 * 2026-12-09 — Del 6 al 9-dic la clave de Anthropic de Tania se quedó sin saldo
 * (las baterías de pruebas la gastaron) y su IA no contestó a 13 personas. El
 * motor solo avisaba del síntoma. Aquí: el aviso con la causa, el reintento de
 * los turnos caídos cuando vuelve el saldo y el parte diario.
 */

const NO_CREDIT_MSG =
  '400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}';

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

const NOW = Date.parse('2026-12-09T09:00:00Z');
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

/** Supabase en memoria con lo que usan estos servicios. */
function makeDb(tables: Tables) {
  let nextId = 50_000;
  const client = {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let orderBy: { col: string; asc: boolean } | null = null;
      let limitN: number | null = null;
      let rangeFrom: number | null = null;
      let rangeTo: number | null = null;
      let single = false;
      let insertRow: Row | null = null;

      const rows = () => (tables[table] ??= []);
      const run = () => {
        if (insertRow) {
          const rec = { id: nextId++, created_at: new Date(NOW).toISOString(), ...insertRow };
          rows().push(rec);
          return { data: rec, error: null };
        }
        let out = rows().filter((r) => filters.every((f) => f(r)));
        if (orderBy) {
          const { col, asc } = orderBy;
          out = [...out].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1));
        }
        if (rangeFrom != null && rangeTo != null) out = out.slice(rangeFrom, rangeTo + 1);
        if (limitN != null) out = out.slice(0, limitN);
        return { data: single ? (out[0] ?? null) : out, error: null };
      };

      const b: Record<string, unknown> = {
        select: () => b,
        eq: (col: string, val: unknown) => (filters.push((r) => r[col] === val), b),
        in: (col: string, vals: unknown[]) => (filters.push((r) => vals.includes(r[col])), b),
        gte: (col: string, val: string) => (filters.push((r) => String(r[col]) >= val), b),
        lte: (col: string, val: string) => (filters.push((r) => String(r[col]) <= val), b),
        is: (col: string, val: unknown) => (filters.push((r) => (r[col] ?? null) === val), b),
        not: (col: string, _op: string, _val: unknown) => (filters.push((r) => r[col] != null), b),
        order: (col: string, opts?: { ascending?: boolean }) => ((orderBy = { col, asc: opts?.ascending !== false }), b),
        limit: (n: number) => ((limitN = n), b),
        range: (from: number, to: number) => ((rangeFrom = from), (rangeTo = to), b),
        maybeSingle: () => ((single = true), b),
        insert: (row: Row) => ((insertRow = row), b),
        then: (resolve: (v: unknown) => void) => resolve(run()),
      };
      return b;
    },
  };
  return client as unknown as SupabaseClient;
}

const kinds = (tables: Tables) =>
  (tables.notification_events ?? []).map((e) => (e.payload as { kind?: string }).kind);

describe('isAnthropicNoCreditError', () => {
  it('reconoce el error real de saldo agotado', () => {
    expect(isAnthropicNoCreditError(NO_CREDIT_MSG)).toBe(true);
    expect(isAnthropicNoCreditError(new Error(NO_CREDIT_MSG))).toBe(true);
    expect(isAnthropicNoCreditError({ message: NO_CREDIT_MSG })).toBe(true);
  });
  it('no confunde otros errores', () => {
    expect(isAnthropicNoCreditError('529 overloaded_error')).toBe(false);
    expect(isAnthropicNoCreditError('V19: marcador sin resolver')).toBe(false);
    expect(isAnthropicNoCreditError(null)).toBe(false);
    expect(isAnthropicNoCreditError(undefined)).toBe(false);
  });
});

describe('notifyNoCredit', () => {
  it('avisa una vez por tenant y no repite dentro de la ventana', async () => {
    const tables: Tables = { conversations: [{ id: 16000, tenant_id: 7 }], notification_events: [] };
    const db = makeDb(tables);
    const now = () => new Date(NOW);
    expect(await notifyNoCredit({ supabase: db, now }, { conversationId: 16000, source: 'turn', error: NO_CREDIT_MSG })).toBe('sent');
    expect(await notifyNoCredit({ supabase: db, now }, { tenantId: 7, source: 'intent_gate', error: NO_CREDIT_MSG })).toBe('throttled');
    expect(kinds(tables)).toEqual([NO_CREDIT_EVENT_KIND]);
    expect(tables.notification_events![0]!.tenant_id).toBe(7);
    expect(tables.notification_events![0]!.event_type).toBe('error_motor');
  });
  it('vuelve a avisar pasada la ventana', async () => {
    const tables: Tables = {
      notification_events: [
        { id: 1, tenant_id: 7, event_type: 'error_motor', created_at: hoursAgo(4), payload: { kind: NO_CREDIT_EVENT_KIND } },
      ],
    };
    const res = await notifyNoCredit(
      { supabase: makeDb(tables), now: () => new Date(NOW) },
      { tenantId: 7, source: 'turn', error: NO_CREDIT_MSG },
    );
    expect(res).toBe('sent');
  });
  it('sin tenant no avisa ni lanza', async () => {
    const res = await notifyNoCredit({ supabase: makeDb({ conversations: [] }) }, { conversationId: 1, source: 'turn', error: 'x' });
    expect(res).toBe('skipped');
  });
});

describe('handleDebounceFailure sin saldo', () => {
  const makeRedis = () => new (RedisMock as unknown as new () => import('ioredis').Redis)();
  const log = { error: vi.fn(), warn: vi.fn() };

  it('avisa de la causa una vez y no manda un "turno abandonado" por conversación', async () => {
    const tables: Tables = { conversations: [{ id: 16000, tenant_id: 7 }], notification_events: [] };
    const deps = { redis: makeRedis(), supabase: makeDb(tables) as never, log };
    const outcomes = [];
    // La BD de prueba fecha los avisos en NOW: el reloj va con ella. Con el reloj
    // real, el test empezó a fallar solo al día siguiente de escribirlo.
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    try {
      for (let i = 0; i < 6; i++) outcomes.push(await handleDebounceFailure(deps, 16000, new Error(NO_CREDIT_MSG)));
    } finally {
      vi.useRealTimers();
    }
    expect(outcomes.at(-1)!.action).toBe('abandoned');
    expect(kinds(tables)).toEqual([NO_CREDIT_EVENT_KIND]);
  });

  it('con otro error sigue avisando del turno abandonado y no habla de saldo', async () => {
    const tables: Tables = { conversations: [{ id: 15128, tenant_id: 7 }], notification_events: [] };
    const deps = { redis: makeRedis(), supabase: makeDb(tables) as never, log };
    for (let i = 0; i < 6; i++) await handleDebounceFailure(deps, 15128, new Error('V21: zona sin cierre'));
    expect(kinds(tables)).toEqual(['ai_turn_abandoned']);
  });
});

describe('recoverNoCreditTurns', () => {
  function tables(): Tables {
    const run = (conversation_id: number, h: number, error_message = NO_CREDIT_MSG) => ({
      conversation_id,
      outcome: 'pipeline_error',
      error_message,
      created_at: hoursAgo(h),
    });
    const conv = (id: number, extra: Row = {}) => ({
      id,
      state: 'active',
      ai_paused_until: null,
      is_handoff_to_human: false,
      ...extra,
    });
    const msg = (conversation_id: number, source: string, h: number) => ({ conversation_id, source, sent_at: hoursAgo(h) });
    return {
      pipeline_runs: [
        run(1, 2),
        run(1, 1.5),
        run(2, 3),
        run(3, 5),
        run(4, 20),
        run(5, 2, 'V21: zona sin cierre'),
        run(6, 1),
        run(7, 1),
        run(8, 1),
        run(9, 30), // fuera de la ventana de 23 h
      ],
      conversations: [
        conv(1),
        conv(2, { ai_paused_until: 'infinity' }),
        conv(3),
        conv(4),
        conv(5),
        conv(6),
        conv(7),
        conv(8, { state: 'stopped' }),
        conv(9),
      ],
      conversation_messages: [
        msg(1, 'ai', 6),
        msg(1, 'lead', 2.1),
        msg(1, 'system', 2), // la automatización del proveedor no cuenta como respuesta
        msg(2, 'lead', 3.1),
        msg(3, 'lead', 5.1),
        msg(3, 'human', 4), // Tania contestó a mano
        msg(4, 'lead', 30), // la persona escribió hace 30 h: fuera de la ventana de Meta
        msg(5, 'lead', 2.1),
        msg(6, 'lead', 1.1),
        msg(7, 'lead', 1.1),
        msg(8, 'lead', 1.1),
        msg(9, 'lead', 30.1),
      ],
    };
  }

  it('vuelve a encolar solo las conversaciones que siguen esperando dentro de la ventana', async () => {
    const requeued: number[] = [];
    const queue: TurnRecoveryQueue = {
      isPending: async (id) => id === 6,
      claim: async (id) => id !== 7,
      requeue: async (id) => void requeued.push(id),
    };
    const res = await recoverNoCreditTurns({ supabase: makeDb(tables()), queue, now: () => new Date(NOW) });
    expect(requeued).toEqual([1]);
    expect(res.requeued).toEqual([1]);
    // 5 no entra (otro error); 9 tampoco (su fallo es de hace 30 h).
    expect(res.candidates).toBe(7);
    expect(res.skipped).toEqual({
      paused_or_handoff: 1,
      answered_or_old: 2,
      pending: 1,
      throttled: 1,
      not_active: 1,
    });
  });

  it('sin turnos caídos por saldo no toca nada', async () => {
    const queue: TurnRecoveryQueue = {
      isPending: vi.fn(),
      claim: vi.fn(),
      requeue: vi.fn(),
    };
    const res = await recoverNoCreditTurns({
      supabase: makeDb({ pipeline_runs: [] }),
      queue,
      now: () => new Date(NOW),
    });
    expect(res.candidates).toBe(0);
    expect(queue.requeue).not.toHaveBeenCalled();
  });
});

describe('parte diario', () => {
  const base: DailyHealthMetrics = {
    tenantId: 7,
    turns: 40,
    failedTurns: 0,
    noCreditTurns: 0,
    noCreditCalls: 0,
    otherErrorSample: null,
    abandoned: 0,
    waitingNow: 0,
    leadMessages: 35,
    okCalls: 120,
    realUsd: 2.1,
    simUsd: 0,
    avgRealUsd7d: 2.4,
  };

  it('un día normal está en orden', () => {
    expect(evaluateDailyHealth(base)).toEqual({ status: 'ok', findings: [] });
  });

  it('el 7-dic de Tania habría salido en rojo y con la causa', () => {
    const v = evaluateDailyHealth({
      ...base,
      turns: 32,
      failedTurns: 32,
      noCreditTurns: 32,
      noCreditCalls: 32,
      okCalls: 0,
      leadMessages: 30,
      waitingNow: 6,
      realUsd: 0,
    });
    expect(v.status).toBe('attention');
    expect(v.findings.join(' ')).toMatch(/sin saldo/);
    expect(v.findings.join(' ')).toMatch(/Ninguna llamada a la IA salió bien/);
    expect(v.findings.join(' ')).toMatch(/6 personas llevan/);
  });

  it('un tenant con la IA apagada a propósito no sale como caído (tenant 2, 9-dic)', () => {
    expect(
      evaluateDailyHealth({ ...base, turns: 0, okCalls: 0, leadMessages: 6, realUsd: 0, avgRealUsd7d: null }),
    ).toEqual({ status: 'ok', findings: [] });
  });

  it('marca el gasto que duplica la media y las simulaciones caras', () => {
    const v = evaluateDailyHealth({ ...base, realUsd: 9, simUsd: 11.5 });
    expect(v.findings).toHaveLength(2);
    expect(v.findings[0]).toMatch(/duplica la media/);
    expect(v.findings[1]).toMatch(/simulaciones gastaron 11.50/);
  });

  it('cuenta los fallos que no son de saldo', () => {
    const v = evaluateDailyHealth({ ...base, failedTurns: 4, otherErrorSample: 'V21: zona sin cierre' });
    expect(v.findings[0]).toMatch(/4 turnos fallaron por otros motivos .*V21/);
  });

  it('con la clave aparcada sigue en orden, pero dice quién paga (Tania, 9-dic)', () => {
    const m = { ...base, platformKeySince: '2026-12-09T07:44:00.000Z' };
    expect(evaluateDailyHealth(m)).toEqual({ status: 'ok', findings: [] });
    expect(dailyHealthNotes(m)).toEqual([
      'Usa la clave de Anthropic de Fyzon desde el 2026-12-09: su gasto real de las últimas 24 h (2.10 $) lo paga Fyzon. Cuando recargue su cuenta, hay que devolverle su clave.',
    ]);
    expect(dailyHealthNotes(base)).toEqual([]);
  });

  it('la hora y el día son los de Madrid', () => {
    expect(madridDayAndHour(new Date('2026-12-09T07:30:00Z'))).toEqual({ day: '2026-12-09', hour: 8 });
    expect(madridDayAndHour(new Date('2026-12-09T23:30:00Z'))).toEqual({ day: '2026-12-10', hour: 0 });
  });

  it('se manda una vez al día, a partir de la hora fijada', async () => {
    const tables: Tables = {
      pipeline_runs: [
        { id: 1, tenant_id: 7, conversation_id: 1, outcome: 'success', error_message: null, created_at: hoursAgo(2) },
      ],
      llm_calls: [
        { id: 1, tenant_id: 7, conversation_id: 1, cost: 0.03, status: 'success', role: 'generator', error_message: null, created_at: hoursAgo(2) },
        { id: 2, tenant_id: 7, conversation_id: 1, cost: 2, status: 'success', role: 'generator', error_message: null, created_at: hoursAgo(50) },
      ],
      conversation_messages: [{ id: 1, tenant_id: 7, conversation_id: 1, source: 'lead', sent_at: hoursAgo(2.1) }],
      notification_events: [],
      conversations: [],
      tenant_configs: [{ tenant_id: 7, parked_at: '2026-12-09T07:44:00.000Z' }],
    };
    const claimed = new Set<string>();
    const deps = {
      supabase: makeDb(tables),
      hourLocal: 8,
      claimDay: async (day: string) => (claimed.has(day) ? false : (claimed.add(day), true)),
    };
    // 06:00 UTC = 07:00 en Madrid: todavía no.
    expect(await runDailyHealthReport({ ...deps, now: () => new Date('2026-12-09T06:00:00Z') })).toEqual({
      sent: 0,
      skipped: 'too_early',
    });
    const first = await runDailyHealthReport({ ...deps, now: () => new Date(NOW) });
    expect(first).toEqual({ sent: 1, skipped: null });
    const second = await runDailyHealthReport({ ...deps, now: () => new Date(NOW + 15 * 60_000) });
    expect(second).toEqual({ sent: 0, skipped: 'already_sent' });

    const ev = tables.notification_events!.find((e) => (e.payload as { kind?: string }).kind === 'daily_health')!;
    const payload = ev.payload as { status: string; notes: string[]; metrics: { real_usd: number; turns: number } };
    expect(payload.status).toBe('ok');
    expect(payload.notes[0]).toMatch(/lo paga Fyzon/);
    expect(payload.metrics.turns).toBe(1);
    expect(payload.metrics.real_usd).toBe(0.03);
  });
});

describe('correos de los avisos nuevos', () => {
  it('sin saldo', () => {
    const mail = renderAgencyEmailTemplate('error_motor' as never, {
      tenantName: 'Tania',
      payload: { kind: 'anthropic_no_credit', what_happened: 'Sin saldo.', error: NO_CREDIT_MSG },
    });
    expect(mail.subject).toBe('[Fyzon] Sin saldo en Anthropic: la IA no está contestando · Tania');
  });
  it('parte diario', () => {
    const ok = renderAgencyEmailTemplate('error_motor' as never, {
      tenantName: 'Tania',
      payload: { kind: 'daily_health', findings: [], metrics: { turns: 40, real_usd: 2.1 } },
    });
    expect(ok.subject).toBe('[Fyzon] Parte diario del setter: todo en orden · Tania');
    const bad = renderAgencyEmailTemplate('error_motor' as never, {
      tenantName: 'Tania',
      payload: { kind: 'daily_health', findings: ['a', 'b'], metrics: {} },
    });
    expect(bad.subject).toBe('[Fyzon] Parte diario del setter: 2 cosas a revisar · Tania');
    expect(bad.html).toContain('<li');
    const noted = renderAgencyEmailTemplate('error_motor' as never, {
      tenantName: 'Tania',
      payload: { kind: 'daily_health', findings: [], notes: ['Usa la clave de Anthropic de Fyzon'], metrics: {} },
    });
    expect(noted.subject).toBe('[Fyzon] Parte diario del setter: todo en orden · Tania');
    expect(noted.html).toContain('Usa la clave de Anthropic de Fyzon');
  });
});
