import { describe, it, expect, vi } from 'vitest';
import { runPipeline } from '../src/pipeline.js';
import { ZoneLeakError } from '../src/turn-guards.js';
import type { CallGate } from '../src/types.js';

/**
 * V24 (criterio de zona) y V25 (identidad), 2026-12-28. Los tres avisos de Tania:
 * a Eulalia se le enumeraron los países admitidos, y a quien preguntó si era una IA
 * se le contestó «Soy Tânia, te escribo yo».
 */

const GATE: CallGate = {
  allowedCountries: ['ES', 'FR', 'US', 'CA', 'MX', 'CL'],
  countryKnownInZone: false,
  minPainMonths: 3,
};
const VIDEO_A = 'https://www.youtube.com/watch?v=U-r8YNObDLU';
const VIDEO_B = 'https://youtu.be/A6m4vT1beZg';
const CLOSE = ['En mi perfil tienes mucho contenido para ir avanzando con tu espalda', 'Cualquier duda, escríbeme'];
const ZONE_GUARD = {
  places: [['espana'], ['estados unidos', 'eeuu'], ['canada'], ['australia'], ['mexico'], ['chile'], ['europa']],
  rejectTerms: ['Cuba', 'Colombia'],
  allowedUrls: [VIDEO_A],
  closeParts: CLOSE,
};
const LISTA = 'Yo solo puedo ayudar a personas que residan en Europa, Estados Unidos, Canadá, Australia, México o Chile';
const IDENTITY = {
  reply: { es: ['Sí, soy la asistenta virtual de Tania, estoy aquí porque ella recibe muchos mensajes', 'Si quieres hablar con ella, dímelo'] },
  trainerName: 'Tania',
};

function makeFakeSupabase() {
  const promptBlocks = [
    { block_key: 'core_v5_base', sort_order: 0, tenant_id: null, content: '[CORE V5]' },
    { block_key: 'coach_v5', sort_order: 5, tenant_id: 7, content: '[COACH TANIA]' },
    { block_key: 'output_contract_v5', sort_order: 100, tenant_id: null, content: '[CONTRATO]' },
  ];
  return {
    from(table: string) {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        insert: () => builder,
        single: () => Promise.resolve({ data: { id: 1 }, error: null }),
        maybeSingle: () => Promise.resolve({ data: null, error: null }),
        or: () => Promise.resolve({ data: promptBlocks, error: null }),
      };
      if (table === 'prompt_blocks' || table === 'trainer_preferences' || table === 'llm_calls') {
        return builder;
      }
      throw new Error(`fake supabase: tabla inesperada ${table}`);
    },
  } as any;
}

const USAGE = { input_tokens: 10, output_tokens: 10 };

function setterReply(
  messageRaw: string,
  status: string,
  phase: number,
  extra: Record<string, unknown> = {},
) {
  return {
    id: 'msg_gen',
    stop_reason: 'tool_use',
    content: [
      {
        type: 'tool_use',
        id: 'tu_gen',
        name: 'respond_as_setter',
        input: { message_raw: messageRaw, conversation_status: status, phase_decision: phase, ...extra },
      },
    ],
    usage: USAGE,
  };
}

const JUDGE_PASS = {
  id: 'msg_judge',
  stop_reason: 'tool_use',
  content: [
    { type: 'tool_use', id: 'tu_judge', name: 'judge_message', input: { decision: 'pass', violations: [] } },
  ],
  usage: USAGE,
};

type Reply = ReturnType<typeof setterReply> | Error;

function makeAnthropic(generatorReplies: Reply[]) {
  const gens = [...generatorReplies];
  let splitterCalls = 0;
  const create = vi.fn(async (req: any) => {
    const toolName = req.tool_choice?.name;
    if (toolName === 'respond_as_setter') {
      const next = gens.shift();
      if (next === undefined) throw new Error('el test se quedó sin respuestas del Generator');
      if (next instanceof Error) throw next;
      return next;
    }
    if (toolName === 'judge_message') return JUDGE_PASS;
    splitterCalls += 1;
    throw new Error(`tool no simulada en el test: ${toolName}`); // el Splitter cae al corte determinista
  });
  const generatorCalls = () =>
    create.mock.calls.filter((c: any[]) => c[0].tool_choice?.name === 'respond_as_setter');
  return { anthropic: { messages: { create } } as any, generatorCalls, splitterCalls: () => splitterCalls };
}

function lastUserContent(call: any[]): string {
  const msgs = call[0].messages;
  return String(msgs[msgs.length - 1]?.content);
}

const baseInput = {
  tenantId: 7,
  conversationId: 16304,
  userMessage: 'Y por qué no puedo hacer la videollamada?',
  currentPhase: 3,
  history: [],
  aiMessagesPerTurnMax: 3 as const,
  validationContext: { channel: 'instagram' as const },
  callGate: GATE,
  zoneGuard: ZONE_GUARD,
};

const run = (replies: Reply[], over: Record<string, unknown> = {}) => {
  const fake = makeAnthropic(replies);
  const out = runPipeline({ supabase: makeFakeSupabase(), anthropic: fake.anthropic }, { ...baseInput, ...over } as never);
  return { out, fake };
};

describe('V24 — el criterio de zona no se cuenta', () => {
  it('un turno normal no gasta nada', async () => {
    const { out, fake } = run([setterReply('Y esto, desde cuándo te pasa?', 'active', 2)]);
    const r = await out;
    expect(r.parts.join(' ')).toContain('desde cuándo');
    expect(r.guards).toBeUndefined();
    expect(fake.generatorCalls()).toHaveLength(1);
  });

  it('la lista de países tiene un reintento, y sale el texto corregido', async () => {
    const { out, fake } = run([
      setterReply(LISTA, 'active', 3),
      setterReply(`Te dejo esta rutina que te puede venir bien ${VIDEO_A}`, 'disqualified', 3, { lead_country_iso: 'CU' }),
    ]);
    const r = await out;
    expect(fake.generatorCalls()).toHaveLength(2);
    expect(lastUserContent(fake.generatorCalls()[1]!)).toContain('criterio interno');
    expect(r.parts.join(' ')).toContain(VIDEO_A);
    expect(r.parts.join(' ')).not.toMatch(/Europa|Chile/);
    expect(r.generator.setterOutput.conversation_status).toBe('disqualified');
    expect(r.guards).toEqual(['V24']);
  });

  it('si insiste con quien vive fuera, sale el cierre de la entrenadora', async () => {
    const { out } = run([
      setterReply(LISTA, 'active', 3, { lead_country_iso: 'CU' }),
      setterReply(LISTA, 'active', 3, { lead_country_iso: 'CU' }),
    ]);
    const r = await out;
    expect(r.parts.join(' ')).toContain('En mi perfil tienes mucho contenido');
    expect(r.parts.join(' ')).not.toMatch(/Europa|Chile/);
    expect(r.generator.setterOutput.conversation_status).toBe('disqualified');
  });

  it('si insiste y no se sabe dónde vive, sale el mensaje sin esa frase', async () => {
    const msg = `Entiendo que quieras empezar ya\n\n${LISTA}\n\nCuéntame, qué es lo que más te limita?`;
    const { out } = run([setterReply(msg, 'active', 3), setterReply(msg, 'active', 3)]);
    const r = await out;
    const text = r.parts.join(' ');
    expect(text).toContain('qué es lo que más te limita');
    expect(text).not.toMatch(/Europa|Chile/);
  });

  it('si no queda nada que decir, el turno no sale', async () => {
    const { out } = run([setterReply(LISTA, 'active', 3), setterReply(LISTA, 'active', 3)]);
    await expect(out).rejects.toBeInstanceOf(ZoneLeakError);
  });

  it('a quien vive fuera no se le manda un vídeo con CTA (Eulalia recibió el del grupo B)', async () => {
    const { out, fake } = run([
      setterReply(`Te comparto este entreno de fuerza ${VIDEO_B}`, 'active', 3, { lead_country_iso: 'CU' }),
      setterReply(`Te comparto esta rutina de movilidad ${VIDEO_A}`, 'disqualified', 3, { lead_country_iso: 'CU' }),
    ]);
    const r = await out;
    expect(fake.generatorCalls()).toHaveLength(2);
    expect(r.parts.join(' ')).toContain(VIDEO_A);
    expect(r.parts.join(' ')).not.toContain(VIDEO_B);
  });

  it('a quien vive en zona, ese vídeo sí', async () => {
    const { out, fake } = run([
      setterReply(`Te comparto este entreno de fuerza ${VIDEO_B}`, 'active', 3, { lead_country_iso: 'ES' }),
    ]);
    expect((await out).parts.join(' ')).toContain(VIDEO_B);
    expect(fake.generatorCalls()).toHaveLength(1);
  });

  it('el reintento no puede colar una propuesta de videollamada sin cualificar', async () => {
    const { out } = run([
      setterReply(`Vale\n\n${LISTA}\n\nQué es lo que más te limita?`, 'active', 3),
      setterReply('Te gustaría que lo viéramos en una videollamada?', 'active', 5),
    ]);
    const text = (await out).parts.join(' ');
    expect(text).not.toContain('videollamada?');
    expect(text).toContain('Qué es lo que más te limita?');
  });

  it('después del cierre, el reintento pide no repetirlo', async () => {
    const { out, fake } = run(
      [
        setterReply('Ahora mismo no puedo llevar casos fuera de las zonas donde trabajo', 'disqualified', 3),
        setterReply('Eso prefiero contártelo yo con calma, en cuanto pueda te escribo y lo vemos', 'handoff', 3, {
          handoff_cause: 'B_derivacion',
        }),
      ],
      {
        callGate: undefined,
        validationContext: { channel: 'instagram', zoneRejected: true },
        zone: { mode: 'close', closeParts: CLOSE, closeSent: true },
      },
    );
    const r = await out;
    expect(lastUserContent(fake.generatorCalls()[1]!)).toContain('no lo repitas');
    expect(r.parts.join(' ')).toContain('en cuanto pueda te escribo');
    expect(r.generator.setterOutput.conversation_status).toBe('handoff');
  });
});

describe('V25 — a «eres una IA?» contesta la frase de la entrenadora', () => {
  it('«Soy Tânia, te escribo yo» no sale: sale su frase y la pregunta del país', async () => {
    const { out, fake } = run(
      [setterReply('Soy Tânia, te escribo yo 😊\n\nPor cierto, desde dónde me escribes?', 'active', 2)],
      { identity: IDENTITY, userMessage: 'Perdona, eres una IA?' },
    );
    const r = await out;
    const text = r.parts.join(' ');
    expect(text).toContain('Sí, soy la asistenta virtual de Tania');
    expect(text).toContain('desde dónde me escribes?');
    expect(text).not.toMatch(/te escribo yo|Soy Tânia/);
    expect(r.guards).toEqual(['V25']);
    expect(fake.generatorCalls()).toHaveLength(1);
  });

  it('si el modelo ya lo contesta bien, no se toca', async () => {
    const good = IDENTITY.reply.es.join('\n\n');
    const { out } = run([setterReply(good, 'active', 2)], { identity: IDENTITY, userMessage: 'eres un bot?' });
    const r = await out;
    expect(r.guards).toBeUndefined();
    expect(r.parts.join(' ')).toContain('asistenta virtual');
  });

  it('sin configuración, o si no lo pregunta, todo como antes', async () => {
    const a = await run([setterReply('Hola, soy Tania', 'active', 1)], { userMessage: 'eres una IA?' }).out;
    expect(a.guards).toBeUndefined();
    const b = await run([setterReply('Hola, soy Tania', 'active', 1)], { identity: IDENTITY, userMessage: 'Hola' }).out;
    expect(b.guards).toBeUndefined();
  });
});
