import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isFarewellAcknowledgement } from '../src/lib/turn-context.js';
import { buildZoneGuard, parseIdentityReply } from '../src/lib/turn-guards-config.js';
import { evaluateZone, parseZonePolicy } from '../src/lib/zone-policy.js';
import { evaluateDailyHealth, findMuteChannels, type DailyHealthMetrics } from '../src/services/daily-health-report.js';
import { findSilentConversations } from '../src/services/silent-ai-check.js';
import { zoneLeakFailureRule } from '../src/services/process-debounced.js';
import { classifyPipelineError } from '../src/services/pipeline-runs.js';
import { zoneCriteriaLeak, ZoneLeakError } from '@fyzon/agent-pipeline';

/** 2026-12-28 — la caída de Instagram y los tres errores que mandó Tania. */

const TANIA = {
  zone_allowlist: { always: ['ES', 'FR', 'PT', 'US', 'CA', 'AU', 'NZ'], filtered: ['MX', 'CL'] },
  country_reject_terms: ['Cuba', 'cubana', 'La Habana', 'Colombia', 'colombiana', 'Panamá', 'Uruguay', 'Lima', 'Santo Domingo'],
  zone_close_message: ['En mi perfil tienes mucho contenido', 'Cualquier duda, escríbeme'],
  zone_close_resources: [['Te la comparto: https://www.youtube.com/shorts/gb2Ts6AoLUc', 'Pruébala']],
};
const policy = parseZonePolicy(TANIA)!;
const verdict = (leadMessages: string[], countryAnswers: string[] = []) =>
  evaluateZone({ phone: null, leadMessages, countryAnswers, policy });

describe('zona — Eulalia (conv 16304)', () => {
  const CUBA = 'Te esccrubi desde una provincia de cuba es como decir una isla dibidida en areas';

  it('su respuesta larga y con errata a nuestra pregunta cierra', () => {
    expect(verdict(['Me duele', CUBA], [CUBA])).toMatchObject({ kind: 'reject_by_declaration', term: 'cuba' });
  });
  it('y «en la provincia de las tunas» después no la desmiente', () => {
    const v = verdict(['Me duele', CUBA, 'Estoy viviendo en la provincia de las tunas'], [CUBA]);
    expect(v).toMatchObject({ kind: 'reject_by_declaration', term: 'cuba' });
  });
  it('«radico en la ciudad de Panamá», «vivo en el norte de Colombia» son residencia', () => {
    expect(verdict(['Soy colombiana pero radico en la ciudad de panama'])).toMatchObject({ kind: 'reject_by_declaration', term: 'panama' });
    expect(verdict(['Vivo en el norte de Colombia'])).toMatchObject({ kind: 'reject_by_declaration', term: 'colombia' });
  });
  it('quien vive en zona no se cierra', () => {
    for (const [msgs, answers] of [
      [['Soy de Cuba', 'Pero vivo en la provincia de Málaga'], []],
      [['Vine desde Cuba hace cinco años y ahora estoy viviendo en Barcelona con mi familia'], ['Vine desde Cuba hace cinco años y ahora estoy viviendo en Barcelona con mi familia']],
      [['Te escribo desde España aunque mi familia sigue escribiendo desde Cuba todos los días'], ['Te escribo desde España aunque mi familia sigue escribiendo desde Cuba todos los días']],
      [['Llegué desde Colombia el año pasado y me quedé por aquí en Murcia trabajando'], ['Llegué desde Colombia el año pasado y me quedé por aquí en Murcia trabajando']],
      [['Vivo en la provincia de Santo Domingo de la Calzada'], []],
    ] as Array<[string[], string[]]>) {
      expect(verdict(msgs, answers).kind, msgs.join(' / ')).not.toBe('reject_by_declaration');
    }
  });
  it('una provincia sin país, sin nada de fuera antes, no decide', () => {
    expect(verdict(['Vivo en la provincia de las tunas']).kind).toBe('clear');
  });
});

describe('configuración de V24 y V25', () => {
  it('la lista blanca de Tania da la guarda completa, con los vídeos que sí puede recibir', () => {
    const guard = buildZoneGuard(policy)!;
    expect(zoneCriteriaLeak('Solo con personas de Europa, EEUU, Canadá o Chile', guard)).toBe('lists_places');
    expect(guard.allowedUrls).toContain('https://www.youtube.com/shorts/gb2Ts6AoLUc');
    expect(guard.closeParts).toEqual(TANIA.zone_close_message);
  });
  it('sin lista blanca no hay guarda', () => {
    expect(buildZoneGuard(null)).toBeUndefined();
    expect(buildZoneGuard(parseZonePolicy({ no_contact_countries: ['VE'] }))).toBeUndefined();
  });
  it('identity_reply: necesita el castellano y decir lo que es', () => {
    const es = ['Sí, soy la asistenta virtual de Tania', 'Si quieres hablar con ella, dímelo'];
    expect(parseIdentityReply({ identity_reply: { trainer_name: 'Tania', es, en: ["Yes, I'm her virtual assistant"] } })).toEqual({
      reply: { es, en: ["Yes, I'm her virtual assistant"] },
      trainerName: 'Tania',
    });
    for (const bad of [null, {}, { identity_reply: { es: [] } }, { identity_reply: { es: ['Soy Tania'] } }, { identity_reply: 'x' }]) {
      expect(parseIdentityReply(bad)).toBeUndefined();
    }
  });
  it('un V24 que tumba el turno no se reencola y cuenta como error del validador', () => {
    const err = new ZoneLeakError('lists_places');
    expect(zoneLeakFailureRule(err)).toBe('V24');
    expect(zoneLeakFailureRule(new Error(err.message))).toBe('V24');
    expect(zoneLeakFailureRule(new Error('otra cosa'))).toBeNull();
    expect(classifyPipelineError(err)).toBe('validator_error');
  });
});

describe('isFarewellAcknowledgement — Homero (conv 16408)', () => {
  const BYE = 'Igualmente, descansa Homero. Cualquier cosa, aquí estoy';
  it('un 🙏, un gracias o una despedida tras la nuestra', () => {
    for (const msgs of [['🙏🏻'], ['Gracias!'], ['[media]', '🙏🏻'], ['Muchas gracias, buen descanso'], ['ok', 'hasta mañana']]) {
      expect(isFarewellAcknowledgement(msgs, BYE), msgs.join('|')).toBe(true);
    }
  });
  it('cualquier otra cosa se contesta', () => {
    for (const msgs of [['Gracias, y cuánto cuesta?'], ['Me duele más'], ['gracias', 'no puedo andar'], ['?'], ['[media]'], []]) {
      expect(isFarewellAcknowledgement(msgs, BYE), msgs.join('|')).toBe(false);
    }
  });
  it('si nuestro último mensaje preguntaba algo, un 🙏 es su respuesta', () => {
    expect(isFarewellAcknowledgement(['🙏🏻'], 'Te lo ha visto ya el médico?')).toBe(false);
    expect(isFarewellAcknowledgement(['🙏🏻'], null)).toBe(false);
  });
});

describe('canal mudo en el parte diario', () => {
  const NOW = Date.parse('2026-12-23T07:13:00Z');
  const DAY = 86_400_000;
  /** `perDay[i]` mensajes hace i días (0 = las últimas 24 h). */
  const msgs = (channelId: number, perDay: number[]) =>
    perDay.flatMap((n, d) => Array.from({ length: n }, (_, k) => ({ tenantId: 7, channelId, sentAtMs: NOW - d * DAY - (k + 1) * 60_000 })));
  const label = (id: number) => ({ 8: 'Instagram', 9: 'WhatsApp', 10: 'Facebook' })[id] ?? String(id);

  it('el 23-dic Instagram y Facebook a cero; el WhatsApp a rachas no avisa', () => {
    const mute = findMuteChannels(
      [...msgs(8, [0, 5, 21, 36, 12, 47, 41, 18]), ...msgs(10, [0, 3, 27, 38, 34, 3, 16, 15]), ...msgs(9, [0, 14, 6, 0, 0, 3, 2, 5])],
      NOW,
      label,
    );
    expect(mute.get(7)!.map((c) => c.label)).toEqual(['Instagram', 'Facebook']);
  });
  it('con un solo mensaje en el día ya no está mudo', () => {
    expect(findMuteChannels(msgs(8, [1, 20, 20, 20, 20, 20, 20, 20]), NOW, label).size).toBe(0);
  });
  it('sale el primero en el correo y el parte deja de decir «todo en orden»', () => {
    const v = evaluateDailyHealth({
      tenantId: 7, turns: 0, failedTurns: 0, noCreditTurns: 0, noCreditCalls: 0, otherErrorSample: null, abandoned: 0,
      waitingNow: 0, leadMessages: 0, okCalls: 0, realUsd: 0, simUsd: 0, avgRealUsd7d: null,
      muteChannels: [{ channelId: 8, label: 'Instagram', avgPerDay: 26 }],
    } satisfies DailyHealthMetrics);
    expect(v.status).toBe('attention');
    expect(v.findings[0]).toMatch(/^Instagram lleva 24 h sin recibir/);
  });
});

describe('la alarma de IA muda no salta por un «gracias» sin respuesta', () => {
  const NOW = Date.parse('2026-12-28T04:00:00Z');
  const db = (tables: Record<string, Array<Record<string, unknown>>>) =>
    ({
      from(table: string) {
        const f: Array<(r: Record<string, unknown>) => boolean> = [];
        const b: Record<string, unknown> = {
          select: () => b, order: () => b, limit: () => b,
          eq: (c: string, v: unknown) => (f.push((r) => r[c] === v), b),
          in: (c: string, v: unknown[]) => (f.push((r) => v.includes(r[c])), b),
          gte: (c: string, v: string) => (f.push((r) => String(r[c]) >= v), b),
          lte: (c: string, v: string) => (f.push((r) => String(r[c]) <= v), b),
          then: (res: (v: unknown) => void) => res({ data: (tables[table] ?? []).filter((r) => f.every((x) => x(r))), error: null }),
        };
        return b;
      },
    }) as unknown as SupabaseClient;
  const tables = (runs: Array<Record<string, unknown>>) => ({
    conversation_messages: [{ id: 1, conversation_id: 16408, tenant_id: 7, source: 'lead', sent_at: '2026-12-28T03:25:00.000Z' }],
    conversations: [{ id: 16408, tenant_id: 7, channel_id: 9, state: 'active', ai_paused_until: null, is_handoff_to_human: false }],
    tenant_configs: [{ tenant_id: 7, ai_enabled: true }],
    integration_accounts: [{ tenant_id: 7, channel_id: 9, is_active: true }],
    channels: [{ id: 9, channel_type: 'whatsapp' }],
    pipeline_runs: runs,
  });
  const run = (over: Record<string, unknown>) => ({ conversation_id: 16408, outcome: 'success', splitter_parts: 0, started_at: '2026-12-28T03:26:00.000Z', ...over });
  const find = (runs: Array<Record<string, unknown>>) => findSilentConversations({ supabase: db(tables(runs)) as never, now: () => new Date(NOW) });

  it('turno terminado sin mensaje después del suyo: no es una IA muda', async () => {
    expect(await find([run({})])).toEqual([]);
  });
  it('si el turno falló, o es anterior a su mensaje, sí', async () => {
    expect(await find([run({ outcome: 'pipeline_error', splitter_parts: null })])).toHaveLength(1);
    expect(await find([run({ started_at: '2026-12-28T03:20:00.000Z' })])).toHaveLength(1);
  });
});
