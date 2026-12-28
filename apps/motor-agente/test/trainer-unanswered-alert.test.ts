import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { alertTrainerUnanswered, parseUnansweredMinutes } from '../src/services/trainer-unanswered-alert.js';
import { processNotificationQueue } from '../src/services/notify-trainer.js';

/** 2026-12-28 — aviso a la entrenadora cuando un chat se queda sin respuesta. */

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

const NOW = Date.parse('2026-12-28T16:30:00Z');
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const now = () => new Date(NOW);
const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };

/** Supabase en memoria: eq/in/gte/lte/order/limit/maybeSingle, insert y update. */
function makeDb(tables: Tables) {
  let nextId = 10_000;
  const client = {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let orderBy: { col: string; asc: boolean } | null = null;
      let limitN: number | null = null;
      let single = false;
      let insertRow: Row | null = null;
      let updatePatch: Row | null = null;

      const rows = () => (tables[table] ??= []);
      const run = () => {
        if (insertRow) {
          const rec = { id: nextId++, created_at: new Date(NOW).toISOString(), ...insertRow };
          rows().push(rec);
          return { data: rec, error: null };
        }
        let out = rows().filter((r) => filters.every((f) => f(r)));
        if (updatePatch) {
          for (const r of out) Object.assign(r, updatePatch);
          return { data: null, error: null };
        }
        if (orderBy) {
          const { col, asc } = orderBy;
          out = [...out].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1));
        }
        if (limitN != null) out = out.slice(0, limitN);
        return { data: single ? (out[0] ?? null) : out, error: null };
      };

      const b: Record<string, unknown> = {
        select: () => b,
        eq: (col: string, val: unknown) => (filters.push((r) => r[col] === val), b),
        in: (col: string, vals: unknown[]) => (filters.push((r) => vals.includes(r[col])), b),
        gte: (col: string, val: string) => (filters.push((r) => String(r[col]) >= val), b),
        lte: (col: string, val: string) => (filters.push((r) => String(r[col]) <= val), b),
        order: (col: string, opts?: { ascending?: boolean }) => (
          (orderBy = { col, asc: opts?.ascending !== false }), b
        ),
        limit: (n: number) => ((limitN = n), b),
        maybeSingle: () => ((single = true), b),
        insert: (row: Row) => ((insertRow = row), b),
        update: (patch: Row) => ((updatePatch = patch), b),
        then: (resolve: (v: unknown) => void) => resolve(run()),
      };
      return b;
    },
  };
  return client as unknown as SupabaseClient;
}

/** Una persona de Instagram que escribió hace `ages[i]` minutos en la conversación 100+i. */
function tables(ages: number[], minutes: number | null = 60): Tables {
  const ids = ages.map((_, i) => 100 + i);
  return {
    conversation_messages: ages.map((m, i) => ({
      id: 1000 + i, conversation_id: ids[i], tenant_id: 7, source: 'lead', sent_at: minutesAgo(m), content: 'Me duele la espalda',
    })),
    conversations: ids.map((id) => ({
      id, tenant_id: 7, channel_id: 8, lead_id: id + 500, state: 'active', ai_paused_until: null, is_handoff_to_human: false,
    })),
    leads: ids.map((id, i) => ({ id: id + 500, first_name: i === 1 ? null : `Persona${i}`, last_name: null, phone: i === 1 ? '+34600004916' : null })),
    tenant_configs: [
      { tenant_id: 7, ai_enabled: true, lead_qualification: minutes == null ? {} : { trainer_unanswered_alert_minutes: minutes } },
    ],
    integration_accounts: [{ tenant_id: 7, channel_id: 8, is_active: true }],
    channels: [{ id: 8, channel_type: 'instagram_dm' }],
    pipeline_runs: [],
    notification_events: [],
    tenants: [{ id: 7, name: 'Tania' }],
    trainer_preferences: [{ tenant_id: 7, preferences: { trainerEmail: 'coach@example.test', notificationSubscriptions: ['handoff'] } }],
  };
}
const run = (t: Tables) => alertTrainerUnanswered({ supabase: makeDb(t) as never, now, log });
const events = (t: Tables) => t.notification_events as Array<{ event_type: string; payload: Record<string, any> }>;

describe('alertTrainerUnanswered', () => {
  it('avisa de quien lleva más de 60 minutos, una sola vez por mensaje', async () => {
    const t = tables([75, 20]);
    expect(await run(t)).toEqual({ enqueued: 1, errors: 0 });
    expect(events(t)[0]!.event_type).toBe('handoff');
    // lead_id y conversation_id arriba: es lo que busca el borrado RGPD del panel.
    expect(events(t)[0]!.payload).toMatchObject({ kind: 'chat_unanswered', lead_id: 600, conversation_id: 100, lead_first_name: 'Persona0' });
    expect(await run(t)).toEqual({ enqueued: 0, errors: 0 });
    // Si vuelve a escribir y tampoco se le contesta, sí.
    t.conversation_messages!.push({ id: 2000, conversation_id: 100, tenant_id: 7, source: 'lead', sent_at: minutesAgo(65) });
    expect((await run(t)).enqueued).toBe(1);
  });

  it('no avisa si ya se le contestó, si la IA está en pausa o si el tenant no lo tiene encendido', async () => {
    const answered = tables([75]);
    answered.conversation_messages!.push({ id: 3000, conversation_id: 100, tenant_id: 7, source: 'human', sent_at: minutesAgo(10) });
    const paused = tables([75]);
    paused.conversations![0]!.ai_paused_until = 'infinity';
    for (const t of [answered, paused, tables([75], null)]) {
      expect(await run(t)).toEqual({ enqueued: 0, errors: 0 });
      expect(events(t)).toEqual([]);
    }
  });

  it('una avería con más de tres personas va en un solo correo y sin nombres', async () => {
    const t = tables([70, 80, 90, 100, 110]);
    expect((await run(t)).enqueued).toBe(1);
    expect(events(t)[0]!.payload.conversations).toHaveLength(5);
    expect(JSON.stringify(events(t)[0]!.payload)).not.toMatch(/Persona|4916|espalda/);
    expect((await run(t)).enqueued).toBe(0);
  });

  it('un fallo de la BD se cuenta y no lanza', async () => {
    const broken = { from: () => { throw new Error('caída'); } };
    expect(await alertTrainerUnanswered({ supabase: broken as never, now, log })).toEqual({ enqueued: 0, errors: 1 });
  });

  it('parseUnansweredMinutes', () => {
    expect([60, 5, 0, -1, '60', undefined].map((v) => parseUnansweredMinutes({ trainer_unanswered_alert_minutes: v }))).toEqual([60, 15, null, null, null, null]);
    expect(parseUnansweredMinutes(null)).toBeNull();
  });
});

describe('el correo que recibe la entrenadora', () => {
  beforeEach(() => {
    process.env.RESEND_API_KEY = 'test-key';
  });
  const send = async (ages: number[]) => {
    const t = tables(ages);
    await run(t);
    for (const e of t.notification_events!) Object.assign(e, { attempts: 0, next_attempt_at: minutesAgo(1) });
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 'r1' }), text: async () => '' }) as Response);
    const res = await processNotificationQueue({ supabase: makeDb(t) as never, now, fetchImpl: fetchImpl as never, log });
    return { res, mails: (fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>).map((c) => JSON.parse(String(c[1].body))) };
  };

  it('uno por persona: va a ella, con el nombre, el límite y el enlace, sin lo que escribió', async () => {
    const { res, mails } = await send([75, 90]);
    expect(res.sent).toBe(2);
    expect(mails.map((m) => m.to)).toEqual([['coach@example.test'], ['coach@example.test']]);
    expect(mails.map((m) => m.subject).sort()).toEqual(['Persona0 está esperando respuesta', 'Teléfono terminado en 4916 está esperando respuesta']);
    const mail = mails.find((m) => m.subject.startsWith('Persona0'))!;
    expect(mail.html).toContain('/conversations/100');
    expect(mail.html).toContain('29/12/26, 16:15');
    expect(mail.html).not.toContain('Me duele');
  });

  it('varias a la vez: un solo correo con todas', async () => {
    const { mails } = await send([70, 80, 90, 100]);
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toBe('4 personas están esperando respuesta');
    for (const id of [100, 101, 102, 103]) expect(mails[0].html).toContain(`/conversations/${id}`);
  });
});
