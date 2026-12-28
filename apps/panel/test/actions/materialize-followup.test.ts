import { beforeEach, describe, expect, it, vi } from 'vitest';

/** 2026-12-28 — abrir el chat de otra cuenta no le programa seguimientos con la config propia. */

const eff = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/effective-tenant', () => ({ getEffectiveTenant: () => eff() }));

const inserts: Array<Record<string, unknown>> = [];
const HOUR = 3_600_000;
const tables: Record<string, unknown> = {};
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from(table: string) {
      let inserted = false;
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'limit', 'order']) b[m] = () => b;
      b.insert = (row: Record<string, unknown>) => (inserts.push({ table, ...row }), (inserted = true), b);
      const res = () => (inserted ? { data: { id: 1 }, error: null } : { data: tables[table] ?? null, count: 0, error: null });
      b.maybeSingle = async () => res();
      b.single = async () => res();
      b.then = (ok: (v: unknown) => void) => ok(res());
      return b;
    },
  }),
}));

import { materializeFollowupSequenceForConv } from '../../lib/actions/materialize-followup';

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://x.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test';
  inserts.length = 0;
  tables.tenant_followup_config = {
    enabled: true, window_start_hour: 0, window_end_hour: 24, window_timezone: 'Europe/Madrid', max_followups_per_lead: 2,
    intervals_hours: [6, 12], auto_personalize: false, default_followup_text: 'Pudiste leer mi mensaje?', materialize_lookahead_hours: 24,
  };
  tables.conversations = {
    id: 16413, tenant_id: 7, channel_id: 8, last_message_at: new Date(Date.now() - 5 * HOUR).toISOString(),
    state: 'active', is_blocked: false, channels: { channel_type: 'instagram_dm' },
  };
  tables.integration_accounts = { id: 6 };
});

describe('materializeFollowupSequenceForConv', () => {
  it('un agency admin con otra cuenta activa no programa nada en el chat', async () => {
    eff.mockResolvedValue({ tenantId: 3, isAgencyAdmin: true, role: 'owner' });
    const r = await materializeFollowupSequenceForConv(16413);
    expect(r).toMatchObject({ ok: true, data: { materialized: 0 } });
    expect(inserts).toEqual([]);
  });

  it('en la cuenta del chat se siguen programando', async () => {
    eff.mockResolvedValue({ tenantId: 7, isAgencyAdmin: false, role: 'owner' });
    await materializeFollowupSequenceForConv(16413);
    expect(inserts.map((i) => i.table)).toEqual(['message_schedules', 'message_schedules']);
  });

  it('un usuario de otra cuenta sigue sin permiso', async () => {
    eff.mockResolvedValue({ tenantId: 3, isAgencyAdmin: false, role: 'owner' });
    expect(await materializeFollowupSequenceForConv(16413)).toMatchObject({ ok: false });
    expect(inserts).toEqual([]);
  });
});
