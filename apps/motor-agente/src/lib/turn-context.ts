/**
 * Datos de contexto que el motor le da al modelo por turno (2026-11-19, Tania:
 * "necesitamos que conserve el contexto, responda a lo que la persona pregunta y
 * evite repetir tanto mensajes como preguntas").
 *
 *  - Apertura repetida: la automatización de la entrenadora (ManyChat / GHL) le
 *    vuelve a mandar el mensaje de apertura dentro de una conversación ya
 *    abierta. Lo que contesta la persona responde a ESA apertura, pero el modelo
 *    lo leía como respuesta a su última pregunta (raquel28el, 18-nov: «Todo el
 *    día» a «¿en qué movimientos notas molestias?» se entendió como la duración
 *    del dolor). 15 de 273 aperturas del 1 al 19-nov cayeron así.
 *  - País ya contestado y en zona: a «desde dónde me escribes?» contestó un sitio
 *    de la zona («desde Ceuta») y el modelo seguía dudando y preguntando
 *    (gmma.1971: «Ceuta es parte de España o te mueves entre dos países?»).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { countryNameEs, findCountryNames, zoneOfIso, type ZoneAllowlist } from './zone-config.js';

export interface ReopenerInfo {
  /** Días entre el último mensaje de la IA y la apertura repetida. */
  daysSinceLastAi: number;
}

/**
 * ¿Lo último que recibió la persona (antes de lo que acaba de escribir) es una
 * apertura de la automatización, en una conversación donde la IA ya había
 * hablado? null si no, o si la consulta falla (nunca lanza).
 */
export async function detectRepeatedOpener(
  supabase: SupabaseClient,
  conversationId: number,
): Promise<ReopenerInfo | null> {
  try {
    const { data: lastOut } = await supabase
      .from('conversation_messages')
      .select('source, sent_at')
      .eq('conversation_id', conversationId)
      .neq('source', 'lead')
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!lastOut || lastOut.source !== 'system') return null;
    const { data: prevAi } = await supabase
      .from('conversation_messages')
      .select('sent_at')
      .eq('conversation_id', conversationId)
      .eq('source', 'ai')
      .lt('sent_at', String(lastOut.sent_at))
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!prevAi) return null;
    const days = (Date.parse(String(lastOut.sent_at)) - Date.parse(String(prevAi.sent_at))) / 86_400_000;
    return { daysSinceLastAi: Math.max(0, Math.round(days)) };
  } catch {
    return null;
  }
}

export function buildRepeatedOpenerDirective(info: ReopenerInfo | null): string | null {
  if (!info) return null;
  const when =
    info.daysSinceLastAi >= 2
      ? `hace unos ${info.daysSinceLastAi} días`
      : info.daysSinceLastAi === 1
        ? 'ayer'
        : 'hace poco';
  return (
    '## Apertura repetida (dato del motor)\n\n' +
    'La automatización de la entrenadora le ha vuelto a mandar el mensaje de apertura dentro de ' +
    `esta conversación, que ya estaba abierta (la última vez que le escribiste fue ${when}). Lo que ` +
    'acaba de escribir contesta a ESA apertura, no a la última pregunta que le hiciste tú antes. ' +
    'Retoma con todo lo que ya sabes de ella: no le repitas preguntas que ya te contestó y sigue ' +
    'desde lo que le falta por contarte.'
  );
}

/**
 * Si a nuestra pregunta del país contestó con un país de la zona «siempre» de la
 * lista blanca (no los de filtro, que siguen su camino), el ISO; si no, null.
 */
export function countryAnsweredInZone(
  countryAnswers: ReadonlyArray<string>,
  allowlist: ZoneAllowlist | null | undefined,
): { iso: string; answer: string } | null {
  if (!allowlist) return null;
  for (let i = countryAnswers.length - 1; i >= 0; i--) {
    const answer = countryAnswers[i]!;
    const isos = findCountryNames(answer);
    if (isos.length === 0) continue;
    if (isos.some((iso) => zoneOfIso(iso, allowlist) !== 'always')) return null;
    return { iso: isos[0]!, answer };
  }
  return null;
}

export function buildCountryInZoneDirective(found: { iso: string; answer: string } | null): string | null {
  if (!found) return null;
  const excerpt = found.answer.length > 60 ? `${found.answer.slice(0, 60)}…` : found.answer;
  return (
    '## Dónde vive (dato del motor)\n\n' +
    `A tu pregunta de desde dónde escribe contestó «${excerpt}», que es ${countryNameEs(found.iso)}: ` +
    'vive en la zona de la entrenadora y está resuelto. No le vuelvas a preguntar dónde vive ni le ' +
    `comentes nada sobre su país ni sobre la zona; declara lead_country_iso=${found.iso}.`
  );
}

/**
 * «No te entiendo» / «no lo sé» (2026-12-06, Tania): a esas respuestas el coach
 * pide dejar la pregunta y seguir con otra cosa, y el modelo la reformulaba en
 * todas las tandas de la batería («Perdona, me refiero a…»). La regla del bloque
 * no basta; esta directiva va al final del prompt, en el turno en que pasa.
 * Opt-in por tenant: `lead_qualification.confusion_moves_on === true`.
 */
export function parseConfusionMovesOn(leadQualification: unknown): boolean {
  return (
    typeof leadQualification === 'object' &&
    leadQualification !== null &&
    (leadQualification as Record<string, unknown>).confusion_moves_on === true
  );
}

export type ConfusionKind = 'no_entiende' | 'no_sabe';

// Límites de palabra con \p{L}: \b no ve la «í» final de «entendí».
const NOT_UNDERSTOOD_RE =
  /(?<!\p{L})(?:no\s+(?:te\s+)?(?:entiendo|entend[ií]|comprendo)|no\s+s[eé]\s+(?:a\s+qu[eé]|qu[eé]|lo\s+que)\s+(?:te\s+refieres|quieres\s+decir|me\s+(?:dices|preguntas))|a\s+qu[eé]\s+te\s+refieres|qu[eé]\s+quieres\s+decir)(?!\p{L})/iu;
const DONT_KNOW_ONLY_RE =
  /^\s*(?:pues\s+|la\s+verdad\s+(?:es\s+que\s+)?|uff?\s+)?no\s+(?:lo\s+)?s[eé](?:\s+(?:muy\s+)?bien)?(?:\s+la\s+verdad)?[\s.,!?…\p{Extended_Pictographic}‍️]*$/iu;

/** Lo que acaba de escribir es «no te entiendo» o, solo eso, «no lo sé». */
export function detectConfusion(message: string): ConfusionKind | null {
  const t = message.trim();
  if (t.length === 0 || t.length > 120) return null;
  if (NOT_UNDERSTOOD_RE.test(t)) return 'no_entiende';
  if (DONT_KNOW_ONLY_RE.test(t)) return 'no_sabe';
  return null;
}

/**
 * La directiva del turno. null si no hay confusión o si la pregunta que no
 * entiende es la del país (esa sí se vuelve a hacer: filtro 3 del coach).
 */
export function buildConfusionDirective(
  kind: ConfusionKind | null,
  lastAiMessage: string | null,
  asksForCountry: (text: string) => boolean,
): string | null {
  if (!kind) return null;
  if (lastAiMessage && asksForCountry(lastAiMessage)) return null;
  const what =
    kind === 'no_entiende'
      ? 'te acaba de decir que no entiende tu última pregunta'
      : 'a tu última pregunta te acaba de contestar que no lo sabe';
  return (
    '## No te entiende o no lo sabe (dato del motor)\n\n' +
    `La persona ${what}. No se la repitas ni se la expliques con otras palabras ` +
    '(nada de "me refiero a…", "te preguntaba…" ni "lo que quería saber es…"): esa pregunta se ' +
    'deja sin anunciarlo (nada de "te lo dejo" ni "olvídalo") y sigues con otra cosa de la ' +
    'conversación, con una pregunta distinta. Si lo que no ' +
    'entiende es qué le ofreces, contesta con la respuesta breve de tu bloque coach.'
  );
}

/**
 * Burbuja repetida (2026-12-06, Tania: «evite repetir tanto mensajes como
 * preguntas»). En la batería del 4-dic la apertura «Ya estoy por aquí 😊» volvía
 * a salir sola en el segundo turno. Se quita del turno la burbuja sin pregunta
 * ni enlace que ya salió (sola o dentro de otra) en un mensaje anterior de la IA,
 * siempre que quede al menos otra. Opt-in por tenant:
 * `lead_qualification.drop_repeated_bubbles === true`.
 */
export function parseDropRepeatedBubbles(leadQualification: unknown): boolean {
  return (
    typeof leadQualification === 'object' &&
    leadQualification !== null &&
    (leadQualification as Record<string, unknown>).drop_repeated_bubbles === true
  );
}

function normalizeBubble(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const MIN_REPEATED_CHARS = 8;

export function dropRepeatedBubbles(
  parts: ReadonlyArray<string>,
  previousAiMessages: ReadonlyArray<string>,
): { parts: string[]; dropped: string[] } {
  const previous = previousAiMessages
    .map((m) => normalizeBubble(m))
    .filter((m) => m.length > 0)
    .map((m) => ` ${m} `);
  const kept: string[] = [];
  const dropped: string[] = [];
  parts.forEach((part, i) => {
    const norm = normalizeBubble(part);
    const repeated =
      !part.includes('?') &&
      !/https?:\/\//i.test(part) &&
      norm.length >= MIN_REPEATED_CHARS &&
      previous.some((m) => m.includes(` ${norm} `));
    const othersLeft = kept.length > 0 || i < parts.length - 1;
    if (repeated && othersLeft) dropped.push(part);
    else kept.push(part);
  });
  return { parts: kept, dropped };
}

/**
 * ¿Lo que acaba de mandar es solo el cierre de una despedida (🙏, «gracias», un
 * sticker)? Homero (conv 16408, 28-dic): «Muchas gracias buen descanso», la IA se
 * despidió y él mandó una imagen y un 🙏🏻. El modelo no contestó, con razón, y el
 * motor lo trató como un fallo: seis reintentos y un correo de turno abandonado.
 * Solo vale si nuestro último mensaje no preguntaba nada. No obliga a callar:
 * permite que el modelo lo decida.
 */
export function isFarewellAcknowledgement(leadMessages: readonly string[], lastAiMessage: string | null): boolean {
  if (!lastAiMessage || lastAiMessage.includes('?')) return false;
  const texts = leadMessages.map((m) => m.trim()).filter((m) => m.length > 0);
  if (texts.length === 0) return false;
  let acknowledged = false;
  for (const text of texts) {
    if (/^\[media\]$/i.test(text)) continue;
    const words = text
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s?]/gu, ' ')
      .trim();
    if (words.includes('?')) return false;
    if (words !== '' && !FAREWELL_RE.test(words.replace(/\s+/g, ' '))) return false;
    acknowledged = true;
  }
  return acknowledged;
}

const FAREWELL_RE =
  /^(?:(?:muchas|muchisimas|mil|ok|vale|perfecto|genial|igualmente|gracias|de nada|a ti|por todo|buenas|buen|noches|tardes|dia|descanso|hasta|luego|manana|pronto|un|abrazo|saludo|saludos|adios|chao|obrigad[oa]|thanks|thank you|merci)(?:\s+|$))+$/;
