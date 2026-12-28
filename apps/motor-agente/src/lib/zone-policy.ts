/**
 * Política de zona geográfica de la entrenadora, evaluada por el MOTOR.
 *
 * QUÉ RESUELVE (2026-09-12, Tania)
 *   El setter seguía llevando a videollamada a personas de países a los que la
 *   entrenadora no lleva (El Salvador, Guatemala, Venezuela, Colombia…). La regla
 *   vivía solo en el bloque del coach como criterio "reactivo": se evaluaba si la
 *   persona soltaba una pista. Dos fugas medidas en producción:
 *     - WhatsApp: el prefijo (+502, +503…) ya decía el país desde el primer
 *       mensaje y nadie lo miraba. Iván: "con el simple hecho de ver el prefijo
 *       ya tiene que ser más que suficiente".
 *     - Instagram: la persona escribió "Colombia" o "aquí en Venezuela" y el
 *       modelo siguió hasta mandar el enlace.
 *
 * QUÉ HACE
 *   Dos señales deterministas, calculadas por turno y declaradas al setter como
 *   HECHOS en la directiva runtime (lead-origin.ts). El cómo cerrar sigue siendo
 *   voz y vive en el bloque del coach:
 *     1. Prefijo telefónico → país. Si está en `no_contact_countries` de la
 *        política del tenant, la persona NO cualifica por residencia. Decide por
 *        sí solo; el validador V20 además impide que salga cualquier enlace.
 *     2. Menciones en el chat: cualquier término de `country_reject_terms`
 *        (países, gentilicios, ciudades inequívocas — la misma lista que usa el
 *        cualificador del formulario) escrito por la persona. Nombrar un país no
 *        es residir en él, así que esto NO cierra: obliga a confirmar residencia
 *        antes de proponer nada.
 *
 * 2026-09-26 — LISTA BLANCA (zone-config.ts)
 *   Con la lista negra, todo prefijo reconocido que no estuviera en
 *   `no_contact_countries` salía "en zona", y el setter leía "a efectos de zona
 *   cualifica". Perú no estaba en la lista y un +51 (conv 12145) llegó al enlace
 *   de agenda. Iván decidió lista blanca: se contacta Europa, EEUU, Canadá,
 *   Australia y Nueva Zelanda siempre, México y Chile con filtro de trabajo, y
 *   nada más. Con `zone_allowlist` configurada, el prefijo se evalúa contra ella:
 *     - país en 'always'   → in_zone_by_prefix (tier 'always').
 *     - país en 'filtered' → in_zone_by_prefix (tier 'filtered'): la directiva le
 *       recuerda al setter la condición de trabajo.
 *     - cualquier otro país → reject_by_prefix. Solo con
 *       `residence_overrides_prefix: true`, si su formulario declara residencia
 *       en zona → prefix_out_residence_in (ver el tipo; apagado desde 2026-10-07).
 *     - número completo con un prefijo que el mapa no conoce → reject_by_prefix
 *       con país 'ZZ'. Con lista blanca, lo desconocido no es zona: un número de
 *       Camerún no puede colarse por no estar en el mapa.
 *   Sin `zone_allowlist`, el prefijo se evalúa exactamente como antes (lista
 *   negra).
 *
 *   Y la residencia DICHA en el chat ("vivo en Managua", "acá en Montevideo",
 *   "te escribo desde Lima") ya no es una mención que obliga a preguntar: es
 *   reject_by_declaration y cierra como el prefijo. Una mención suelta
 *   ("Colombia", "me operaron en Cuba", "soy peruana") sigue siendo pista.
 *
 * DÓNDE VIVE LA CONFIGURACIÓN
 *   `tenant_configs.lead_qualification` (JSONB), las claves `no_contact_countries`
 *   (ISO-2, p. ej. ["VE","CU","DO","CO","BO","EC","GT","SV","AR"]),
 *   `country_reject_terms` (ya existía para el formulario) y, desde 2026-09-26,
 *   `zone_allowlist` ({ always: [ISO], filtered: [ISO] }) y `zone_close_message`
 *   (el literal del cierre, burbuja a burbuja). Un tenant sin ninguna de ellas
 *   no tiene política: `loadZonePolicy` devuelve null y el turno sigue
 *   exactamente igual que antes.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { inferCountryFromPhone, normalizePhoneDigits, type PhoneCountry } from './phone-country.js';
import { escapeRegex, findWholeWordTerm, normalizeText } from './text-match.js';
import {
  countryNameEs,
  findCountryNames,
  isoFromCountryName,
  parseZoneAllowlist,
  zoneOfIso,
  type ZoneAllowlist,
} from './zone-config.js';
import { extractUrls } from '@fyzon/shared-validator';

export interface ZonePolicy {
  /** ISO 3166-1 alpha-2 en mayúsculas. Lista negra: solo manda si no hay `allowlist`. */
  noContactCountries: Set<string>;
  /** Términos (país / gentilicio / ciudad) que, escritos por la persona, obligan a confirmar residencia. */
  countryRejectTerms: string[];
  /**
   * Lista blanca de zona (`lead_qualification.zone_allowlist`). Si existe, el
   * prefijo se evalúa contra ella y `noContactCountries` deja de mirarse.
   */
  allowlist?: ZoneAllowlist;
  /**
   * El cierre de residencia fuera de zona, burbuja a burbuja, tal y como lo
   * escribió la entrenadora (`lead_qualification.zone_close_message`). Con él,
   * el motor manda ESE texto cuando cierra por zona en vez de fiarse de que el
   * modelo lo copie: en la batería del 26-09 el cierre a un +57 salió con
   * "Ahora mismo no puedo llevar tu caso directamente…" delante, y el motivo es
   * justo lo que no se dice. Tiene que coincidir con el literal del bloque del
   * coach (para Tania, el literal 8 de coach_qualification_doesnt): el bloque
   * lo sigue necesitando para los cierres que decide el modelo.
   */
  closeParts?: string[];
  /**
   * Cierre con recurso (2026-10-21, decisión D1 de Iván para Tania): variantes del
   * cierre, cada una con el vídeo que encaja con lo que contó la persona
   * (`lead_qualification.zone_close_resources`, array de cierres burbuja a
   * burbuja, cada uno con su URL). El modelo escribe el cierre que toca y el
   * motor manda la variante cuya URL aparece en él, tal cual; sin URL o con
   * otra, sale `closeParts`. Así el texto sigue siendo siempre de la entrenadora.
   */
  closeVariants?: string[][];
  /**
   * Excepción D1 (`lead_qualification.residence_overrides_prefix`): un prefijo de
   * fuera con residencia en zona declarada en el formulario no cierra, pasa a la
   * entrenadora. Apagada salvo `true` explícito desde 2026-10-07 (ver el tipo
   * `prefix_out_residence_in`).
   */
  residenceOverridesPrefix?: boolean;
  /**
   * Turnos que la IA puede usar, cuando la persona ha DICHO que vive fuera de
   * zona, para entender qué le pasa antes del cierre con recurso
   * (`lead_qualification.zone_explore_turns`, 1-3). Tania, 21-oct: "no quiero
   * que salte directamente a «en mi perfil tienes contenido…»; puede continuar
   * un poco para entender lo que necesita y ofrecerle el recurso que encaje".
   * Sin la clave, el cierre va en el mismo turno, como hasta ahora. El prefijo
   * de WhatsApp no lo usa: ese sigue descalificando directamente (Iván, 03-oct).
   */
  exploreTurns?: number;
  /**
   * D5 (2026-11-04, Iván): `lead_qualification.zone_close_mode`. Con 'free', el
   * cierre lo redacta el modelo con 1 o 2 vídeos sin CTA de su bloque y el motor
   * solo valida (ver `validateFreeZoneClose` en el pipeline); si falla dos veces,
   * cae a la variante literal. Sin la clave o con 'literal', el cierre es la
   * variante literal de siempre (D1). Solo con `closeParts`.
   */
  closeMode?: 'literal' | 'free';
  /** Con 'free': vídeos como máximo en el cierre (`zone_close_max_urls`, 1-3; default 2). */
  closeMaxUrls?: number;
  /**
   * Con 'free': URLs permitidas además de las de `closeVariants`
   * (`zone_close_allowed_urls`, hasta 12). Cuando exista la biblioteca de
   * recursos (Fase 3), la lista saldrá de ahí.
   */
  closeAllowedUrls?: string[];
}

/** Tramo de zona de un prefijo que cualifica. Solo existe con lista blanca. */
export type InZoneTier = 'always' | 'filtered';

export type ZoneVerdict =
  /**
   * El prefijo del teléfono es de un país al que la entrenadora no lleva: no
   * cualifica por residencia. Con lista blanca, `country.iso === 'ZZ'` es un
   * número completo cuyo prefijo no está en el mapa.
   */
  | { kind: 'reject_by_prefix'; country: PhoneCountry }
  /**
   * El prefijo es de fuera, pero su FORMULARIO declara residencia en un país de
   * la zona (+502 con "En Canadá"). Decisión D1 de Iván (2026-09-26): el
   * formulario se aprueba (manda la residencia declarada) y en el chat NO se la
   * cierra: se pasa a la entrenadora (handoff B_derivacion) para que lo
   * confirme. Antes dependía de que el modelo leyera el formulario, y en la
   * batería del 26-09 la cerró con el literal. Solo con lista blanca.
   *
   * Desde 2026-10-07 solo con `residence_overrides_prefix: true` en la config.
   * Iván (2026-10-03): "en WhatsApp […] el prefijo es de un país que Tania no
   * quiere. En cuanto veas eso, directamente descalificas". Y un +598 de Uruguay
   * pasó el formulario con esta puerta abierta y recibió la bienvenida.
   */
  | {
      kind: 'prefix_out_residence_in';
      country: PhoneCountry;
      declaredIso: string;
      declaredName: string;
    }
  /**
   * El prefijo es de un país al que la entrenadora lleva. `tier` solo viene con
   * lista blanca: 'filtered' es zona con condición de trabajo (México y Chile
   * para Tania). Sin `tier`, es el veredicto de la lista negra de siempre.
   */
  | { kind: 'in_zone_by_prefix'; country: PhoneCountry; tier?: InZoneTier }
  /**
   * Sin teléfono utilizable, y ella ha DICHO que vive en un sitio de la lista de
   * términos ("vivo en Managua", "acá en Montevideo", "te escribo desde Lima").
   * Es residencia declarada, no una pista: cierra igual que el prefijo. En la
   * batería del 26-09 el modelo recibió "vivo en Managua" como mención y siguió
   * con "entonces pasas bastantes horas sentada??".
   */
  | { kind: 'reject_by_declaration'; term: string; excerpt: string }
  /** Sin teléfono utilizable, pero la persona ha nombrado un término de la lista en el chat. */
  | { kind: 'mention'; term: string; excerpt: string }
  /** Nada que declarar. */
  | { kind: 'clear' };

/** El turno tiene que CERRAR por zona (V20 + V21, focal de cierre). */
export function isZoneRejectVerdict(v: ZoneVerdict): boolean {
  return v.kind === 'reject_by_prefix' || v.kind === 'reject_by_declaration';
}

const MAX_EXCERPT_CHARS = 90;

/**
 * Dígitos mínimos (prefijo incluido, tras quitar "+" y "00") para tratar como
 * número completo uno cuyo prefijo no se reconoce. Por debajo es un número
 * truncado o basura, y un dato roto no cierra a nadie: se sigue sin veredicto
 * de prefijo. Los 62 teléfonos con dato en BD (2026-09-26) van en E.164 con "+"
 * y tienen entre 11 y 13 dígitos.
 */
export const UNKNOWN_PREFIX_MIN_DIGITS = 8;

/** Lo que se le enseña al setter cuando el prefijo no está en el mapa. */
export const UNKNOWN_COUNTRY_ISO = 'ZZ';
const UNKNOWN_COUNTRY_NAME = 'un país fuera de su zona de contacto';

const MAX_CLOSE_PARTS = 4;
const MAX_CLOSE_PART_CHARS = 300;

export function parseZonePolicy(raw: unknown): ZonePolicy | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const cfg = raw as Record<string, unknown>;

  const countries = new Set<string>();
  if (Array.isArray(cfg.no_contact_countries)) {
    for (const c of cfg.no_contact_countries) {
      if (typeof c !== 'string') continue;
      const iso = c.trim().toUpperCase();
      if (/^[A-Z]{2}$/.test(iso)) countries.add(iso);
    }
  }

  const terms: string[] = [];
  if (Array.isArray(cfg.country_reject_terms)) {
    for (const t of cfg.country_reject_terms) {
      if (typeof t !== 'string') continue;
      const clean = t.trim();
      if (clean.length > 0 && clean.length <= 60) terms.push(clean);
    }
  }

  // La lista blanca vive en la misma columna; su parser (zone-config.ts)
  // devuelve null si no está o si no trae ningún país en zona.
  const allowlist = parseZoneAllowlist(cfg);

  if (countries.size === 0 && terms.length === 0 && !allowlist) return null;
  const policy: ZonePolicy = { noContactCountries: countries, countryRejectTerms: terms };
  if (allowlist) policy.allowlist = allowlist;
  const closeParts = parseCloseParts(cfg.zone_close_message);
  if (closeParts) policy.closeParts = closeParts;
  const closeVariants = parseCloseVariants(cfg.zone_close_resources);
  if (closeParts && closeVariants) policy.closeVariants = closeVariants;
  if (cfg.residence_overrides_prefix === true) policy.residenceOverridesPrefix = true;
  // Sin cierre literal no hay nada que garantice el final: el margen no se da.
  const explore = cfg.zone_explore_turns;
  if (closeParts && typeof explore === 'number' && Number.isInteger(explore) && explore > 0) {
    policy.exploreTurns = Math.min(explore, MAX_EXPLORE_TURNS);
  }
  // D5 (2026-11-04): cierre en texto libre, solo con el literal de respaldo.
  if (closeParts && cfg.zone_close_mode === 'free') {
    policy.closeMode = 'free';
    const maxUrls = cfg.zone_close_max_urls;
    policy.closeMaxUrls =
      typeof maxUrls === 'number' && Number.isInteger(maxUrls) && maxUrls >= 1
        ? Math.min(maxUrls, MAX_CLOSE_URLS)
        : DEFAULT_CLOSE_URLS;
    const allowed: string[] = [];
    if (Array.isArray(cfg.zone_close_allowed_urls)) {
      for (const u of cfg.zone_close_allowed_urls) {
        if (typeof u !== 'string') continue;
        const clean = u.trim();
        if (/^https?:\/\/\S+$/i.test(clean) && allowed.length < MAX_ALLOWED_URLS) allowed.push(clean);
      }
    }
    if (allowed.length > 0) policy.closeAllowedUrls = allowed;
  } else if (closeParts && cfg.zone_close_mode === 'literal') {
    policy.closeMode = 'literal';
  }
  return policy;
}

const MAX_EXPLORE_TURNS = 3;
const MAX_CLOSE_URLS = 3;
const DEFAULT_CLOSE_URLS = 2;
const MAX_ALLOWED_URLS = 12;

/**
 * D5: los vídeos que pueden salir en un cierre de fuera de zona en texto libre:
 * los de las variantes literales (`zone_close_resources`) más los de
 * `zone_close_allowed_urls`, sin repetir. Vacío si no hay ninguno.
 */
export function zoneCloseAllowedUrls(policy: ZonePolicy | null | undefined): string[] {
  if (!policy) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (u: string) => {
    const key = u.trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(u.trim());
  };
  for (const variant of policy.closeVariants ?? []) {
    for (const part of variant) for (const u of extractUrls(part)) push(u);
  }
  for (const u of policy.closeAllowedUrls ?? []) push(u);
  return out;
}

/**
 * Cuántos turnos de margen le quedan a la IA antes del cierre de zona, contando
 * el que se va a generar (0 = este turno cierra). Solo con `exploreTurns` y con
 * la residencia de fuera DICHA por ella (`reject_by_declaration`): el margen
 * empieza en el primer mensaje suyo a partir del cual el veredicto ya era ese, y
 * cada tanda de mensajes nuestros posterior gasta uno.
 *
 * Se recalcula con el historial en vez de guardarse: `verdictAt` evalúa la zona
 * sobre el historial hasta cada mensaje suyo, con la misma regla que el turno.
 */
export function zoneExploreTurnsLeft(args: {
  policy: ZonePolicy | null;
  verdict: ZoneVerdict;
  /** Historial completo, con los mensajes suyos que este turno contesta al final. */
  history: ReadonlyArray<{ role: string; content: string }>;
  verdictAt: (prefix: ReadonlyArray<{ role: string; content: string }>) => ZoneVerdict;
}): number {
  const max = args.policy?.exploreTurns ?? 0;
  if (max <= 0 || args.verdict.kind !== 'reject_by_declaration') return 0;
  const h = args.history;
  for (let i = 0; i < h.length; i++) {
    if (h[i]!.role !== 'user') continue;
    if (args.verdictAt(h.slice(0, i + 1)).kind !== 'reject_by_declaration') continue;
    let used = 0;
    for (let j = i + 1; j < h.length; j++) {
      if (h[j]!.role === 'assistant' && h[j - 1]!.role !== 'assistant') used += 1;
    }
    return Math.max(0, max - used);
  }
  return max;
}

const MAX_CLOSE_VARIANTS = 6;
const URL_RE = /https?:\/\/\S+/i;

/**
 * `zone_close_resources`: array de cierres, cada uno como `zone_close_message`
 * (burbujas) y con una URL en alguna burbuja, que es lo que lo distingue. Solo
 * cuenta si hay también `zone_close_message`, que es el cierre por defecto.
 */
function parseCloseVariants(raw: unknown): string[][] | null {
  if (!Array.isArray(raw)) return null;
  const variants = raw
    .map((v) => parseCloseParts(v))
    .filter((v): v is string[] => v !== null && v.some((p) => URL_RE.test(p)))
    .slice(0, MAX_CLOSE_VARIANTS);
  return variants.length > 0 ? variants : null;
}

/**
 * `zone_close_message`: array de 1-4 burbujas no vacías (o un string, que es
 * una burbuja). Cualquier otra cosa se ignora y el cierre lo escribe el modelo.
 */
function parseCloseParts(raw: unknown): string[] | null {
  const list = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : null;
  if (!list) return null;
  const parts = list
    .filter((p): p is string => typeof p === 'string')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p.length <= MAX_CLOSE_PART_CHARS);
  if (parts.length === 0 || parts.length > MAX_CLOSE_PARTS) return null;
  return parts;
}

/**
 * Lee la política del tenant. Best-effort: cualquier fallo devuelve null y el
 * turno sigue sin señal de zona (mejor un turno sin dato que un turno caído).
 */
export async function loadZonePolicy(
  supabase: SupabaseClient,
  tenantId: number,
): Promise<ZonePolicy | null> {
  return parseZonePolicy(await loadLeadQualification(supabase, tenantId));
}

/**
 * `tenant_configs.lead_qualification` tal cual (zona, cerrojo de la videollamada…).
 * Best-effort: cualquier fallo devuelve null.
 */
export async function loadLeadQualification(
  supabase: SupabaseClient,
  tenantId: number,
): Promise<unknown> {
  try {
    const { data, error } = await supabase
      .from('tenant_configs')
      .select('lead_qualification')
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (error || !data) return null;
    return data.lead_qualification ?? null;
  } catch {
    return null;
  }
}

export function evaluateZone(input: {
  phone: string | null | undefined;
  /** Mensajes escritos por la PERSONA (nunca los del setter ni los del sistema). */
  leadMessages: string[];
  policy: ZonePolicy | null;
  /**
   * La residencia que declaró en su formulario (la respuesta a "¿Dónde vives?"),
   * si vino por formulario. Solo se usa con lista blanca y prefijo de fuera,
   * para la excepción D1.
   */
  declaredResidence?: string | null;
  /**
   * Lo que contestó a NUESTRA pregunta del país (el mensaje de la persona que va
   * justo después de un turno del setter que la hizo). Ver `countryAnswersOf`.
   */
  countryAnswers?: string[];
}): ZoneVerdict {
  const { phone, leadMessages, policy } = input;
  if (!policy) return { kind: 'clear' };

  if (policy.allowlist) {
    const byPrefix = evaluatePrefixAgainstAllowlist(phone, policy.allowlist);
    if (byPrefix?.kind === 'reject_by_prefix' && policy.residenceOverridesPrefix === true) {
      const declaredIn = declaredResidenceInZone(input.declaredResidence, policy);
      if (declaredIn) {
        return {
          kind: 'prefix_out_residence_in',
          country: byPrefix.country,
          declaredIso: declaredIn,
          declaredName: countryNameEs(declaredIn),
        };
      }
    }
    if (byPrefix) return byPrefix;
  } else {
    // Lista negra (comportamiento previo a 2026-09-26, intacto para los tenants
    // sin `zone_allowlist`).
    const country = inferCountryFromPhone(phone);
    if (country && policy.noContactCountries.size > 0) {
      if (policy.noContactCountries.has(country.iso)) {
        return { kind: 'reject_by_prefix', country };
      }
      return { kind: 'in_zone_by_prefix', country };
    }
  }

  if (policy.countryRejectTerms.length > 0) {
    // 1. La residencia DICHA manda, y manda la más reciente: se recorre del último
    //    mensaje al primero y el primero que declara dónde vive decide. Si declara
    //    un sitio de fuera sin ambigüedad, cierra; si declara otra cosa ("ahora vivo
    //    en Madrid") o es ambiguo, las declaraciones anteriores ya no cuentan.
    let declaredOtherPlace = false;
    for (let i = leadMessages.length - 1; i >= 0; i--) {
      const message = leadMessages[i];
      if (typeof message !== 'string' || message.trim() === '') continue;
      const statement = classifyResidenceStatement(message, policy.countryRejectTerms);
      if (statement?.kind === 'out') {
        return { kind: 'reject_by_declaration', term: statement.term, excerpt: excerptAround(message) };
      }
      if (statement?.kind === 'other') {
        declaredOtherPlace = true;
        // 2026-12-28 — «Estoy viviendo en la provincia de las tunas» no desmiente
        // el «desde una provincia de cuba» de antes: lo concreta (Eulalia, conv
        // 16304). Una provincia o un municipio sin país se deja atrás y decide lo
        // que dijera antes; si no dijo nada de fuera, cuenta como otro sitio.
        if (namesOnlyASubdivision(message, policy)) continue;
        break;
      }
    }
    if (declaredOtherPlace) {
      const earlier = (input.countryAnswers ?? []).map((a) => longCountryAnswerTerm(a, policy)).find(Boolean);
      const lastWithLead = [...leadMessages]
        .reverse()
        .find((m) => typeof m === 'string' && classifyResidenceStatement(m, policy.countryRejectTerms) !== null);
      if (earlier && lastWithLead && namesOnlyASubdivision(lastWithLead, policy)) {
        return { kind: 'reject_by_declaration', term: earlier, excerpt: excerptAround(lastWithLead) };
      }
    }
    // 1b. 2026-10-21 — la respuesta corta a NUESTRA pregunta del país es su
    //     residencia (Iván, 03-oct: en Instagram "su respuesta decide, cierre 8
    //     directo"). Antes contaba como mención y el cierre lo escribía el modelo:
    //     en la batería del v30 de Tania, a «Soy de Cuba» contestó "Cuba está fuera
    //     de las zonas donde puedo llevar casos", justo lo que no se dice, y a «De
    //     Perú» siguió preguntando. Solo respuestas cortas y sin matices; si después
    //     dijo que vive en otro sitio, manda eso.
    if (!declaredOtherPlace) {
      const answers = input.countryAnswers ?? [];
      // 2026-11-19 — Antes de cerrar por una respuesta corta, se lee todo lo que
      // ha escrito (Tania, tato_flp: «🇨🇺 Cuba», «Desde Miami», «Soy cubano» en
      // la misma tanda, y se le cerró por zona viviendo en EEUU). Si en algún
      // mensaje nombra otro sitio, la respuesta corta deja de bastar: queda en
      // mención y el modelo, con todo leído, confirma dónde vive.
      const namesAnotherPlace = [...answers, ...leadMessages].some(
        (m) => typeof m === 'string' && statesAnotherPlace(m, policy),
      );
      for (let i = answers.length - 1; i >= 0; i--) {
        const answer = answers[i]!;
        const term = shortCountryAnswerTerm(answer, policy) ?? longCountryAnswerTerm(answer, policy);
        if (!term) continue;
        if (namesAnotherPlace) return { kind: 'mention', term, excerpt: excerptAround(answer) };
        return { kind: 'reject_by_declaration', term, excerpt: excerptAround(answer) };
      }
      // 1c. 2026-11-04 — un mensaje que es SOLO el país («De Colombia», «Soy de
      //     Cuba», «Colombia»), aunque no lo hayamos preguntado, es su residencia:
      //     el bloque de Tania ya lo decía ("«Colombia» a secas es vivir en
      //     Colombia") pero el motor lo dejaba en mención y, en la batería del v32,
      //     un «De Colombia» tras «Hola, me duele la espalda» siguió cuatro turnos
      //     sin cerrar. Un gentilicio suelto («soy colombiana») sigue siendo mención:
      //     es origen, no residencia.
      for (let i = leadMessages.length - 1; i >= 0; i--) {
        const message = leadMessages[i];
        if (typeof message !== 'string') continue;
        const term = bareCountryStatementTerm(message, policy);
        if (!term) continue;
        if (namesAnotherPlace) return { kind: 'mention', term, excerpt: excerptAround(message) };
        return { kind: 'reject_by_declaration', term, excerpt: excerptAround(message) };
      }
    }
    // 2. Si no, la primera mención suelta obliga a preguntar.
    for (const message of leadMessages) {
      if (typeof message !== 'string' || message.trim() === '') continue;
      const term = findWholeWordTerm(normalizeText(message), policy.countryRejectTerms);
      if (term) return { kind: 'mention', term, excerpt: excerptAround(message) };
    }
  }

  return { kind: 'clear' };
}

const MAX_COUNTRY_ANSWER_WORDS = 8;
const NUANCE_RE = /(?<![a-z0-9])(?:pero|aunque)(?![a-z0-9])/;

/**
 * El término de fuera de zona de una respuesta corta a la pregunta del país
 * («De Perú», «Soy de Cuba», «Desde Lima»), o null si no lo es: más de 8
 * palabras, matices ("pero", "aunque"), una frase de residencia (eso lo decide
 * el paso 1), un homónimo de un sitio de España o un país de zona en el mismo
 * mensaje. En la duda, null: decide el modelo, como antes.
 */
function shortCountryAnswerTerm(message: string, policy: ZonePolicy): string | null {
  const text = normalizeText(message);
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  if (words.length === 0 || words.length > MAX_COUNTRY_ANSWER_WORDS) return null;
  if (NUANCE_RE.test(text)) return null;
  if (classifyResidenceStatement(message, policy.countryRejectTerms) !== null) return null;
  const term = findWholeWordTerm(text, policy.countryRejectTerms);
  if (!term || HOMONYMS_IN_ZONE.has(normalizeText(term))) return null;
  // 2026-11-19 — Un gentilicio es nacionalidad, no residencia (Tania: «Soy
  // cubano» de alguien que vive en Miami). Queda en mención y se confirma.
  if (DEMONYMS.has(normalizeText(term))) return null;
  if (policy.allowlist && findCountryNames(message).some((iso) => zoneOfIso(iso, policy.allowlist!) !== 'out')) {
    return null;
  }
  return term;
}

/** Una parte de un país, delante del sitio: «una provincia de Cuba», «el norte de Colombia». */
const SUBDIVISION =
  String.raw`(?:(?:el|la|una|un|the|a)\s+)?(?:provincia|ciudad|pueblo|isla|departamento|estado|region|capital|municipio|interior|norte|sur|este|oeste|oriente|occidente|centro|costa|afueras)\s+(?:de|del)\s+`;

const MAX_LONG_ANSWER_WORDS = 40;
/** Lo que dice que ese país es de antes, de otra persona o de paso, no donde vive. */
const NOT_LIVING_THERE_RE =
  /(?<![a-z0-9])(?:vine|vinimos|llegue|llegamos|emigre|mude|mudamos|naci|nacida|nacido|vivia|viviamos|antes|familia|hij[oa]s?|herman[oa]s?|madre|padre|viaje|viajar|vacaciones|visita|visitando|oper[a-z]*|estuve|ya\s+no|no\s+vivo|llevo|aqui|ahora)(?![a-z0-9])/;

/**
 * 2026-12-28 — La respuesta LARGA a nuestra pregunta del país que lo dice con todas
 * las letras: «Te esccrubi desde una provincia de cuba es como decir una isla
 * dibidida en areas» (Eulalia, conv 16304: con más de 8 palabras y la errata en
 * «escribí» no la veía nadie, y la IA siguió 45 minutos). Solo «desde» + el sitio,
 * sin matices, sin palabras de mudanza o de otra persona y sin otro sitio.
 */
function longCountryAnswerTerm(message: string, policy: ZonePolicy): string | null {
  const text = normalizeText(message).replace(/¿[^?]*\?/g, ' ');
  const words = text.split(/\s+/).filter((w) => w.length > 0);
  if (words.length <= MAX_COUNTRY_ANSWER_WORDS || words.length > MAX_LONG_ANSWER_WORDS) return null;
  if (NUANCE_RE.test(text) || NOT_LIVING_THERE_RE.test(text)) return null;
  if (policy.allowlist && findCountryNames(message).some((iso) => zoneOfIso(iso, policy.allowlist!) !== 'out')) {
    return null;
  }
  for (const raw of policy.countryRejectTerms) {
    const t = normalizeText(raw);
    if (!t || HOMONYMS_IN_ZONE.has(t) || DEMONYMS.has(t)) continue;
    const re = new RegExp(`(?<![a-z0-9])desde\\s+(?:${SUBDIVISION})?(?:el\\s+|la\\s+)?${escapeRegex(t)}(?![a-z0-9])(?!\\s+de\\s)`);
    if (re.test(text)) return t;
  }
  return null;
}

/** Provincias de España: «vivo en la provincia de Málaga» sí dice otro sitio. */
const SPANISH_PROVINCES = [
  'alava', 'albacete', 'alicante', 'almeria', 'asturias', 'avila', 'badajoz', 'barcelona', 'burgos', 'caceres',
  'cadiz', 'cantabria', 'castellon', 'ciudad real', 'cordoba', 'coruna', 'cuenca', 'girona', 'gerona', 'granada',
  'guadalajara', 'guipuzcoa', 'gipuzkoa', 'huelva', 'huesca', 'baleares', 'jaen', 'leon', 'lleida', 'lerida', 'lugo',
  'madrid', 'malaga', 'murcia', 'navarra', 'ourense', 'orense', 'palencia', 'las palmas', 'pontevedra', 'rioja',
  'salamanca', 'segovia', 'sevilla', 'soria', 'tarragona', 'tenerife', 'teruel', 'toledo', 'valencia', 'valladolid',
  'vizcaya', 'bizkaia', 'zamora', 'zaragoza',
];

/** ¿La frase de residencia solo concreta una provincia, un municipio… sin país ni provincia española? */
function namesOnlyASubdivision(message: string, policy: ZonePolicy): boolean {
  const text = normalizeText(message);
  if (findCountryNames(message).length > 0) return false;
  if (findWholeWordTerm(text, SPANISH_PROVINCES)) return false;
  if (policy.countryRejectTerms.length === 0) return false;
  return RESIDENCE_LEADS.some((lead) =>
    new RegExp(`${lead}\\s+(?:el\\s+|la\\s+|una?\\s+)?(?:provincia|municipio|departamento|pueblo|reparto)\\s+(?:de|del|llamad[oa])\\s`).test(text),
  );
}

/**
 * Gentilicios de los países de fuera de zona que suelen ir en la lista de
 * términos. Son ORIGEN: «soy cubano» no dice dónde vive. Los que coinciden con
 * el nombre del país («argentina») no van: ahí manda el país.
 */
const DEMONYMS = new Set(
  [
    'venezolano', 'venezolana', 'cubano', 'cubana', 'dominicano', 'dominicana',
    'colombiano', 'colombiana', 'boliviano', 'boliviana', 'ecuatoriano', 'ecuatoriana',
    'guatemalteco', 'guatemalteca', 'salvadoreño', 'salvadoreña', 'argentino', 'peruano',
    'peruana', 'paraguayo', 'paraguaya', 'uruguayo', 'uruguaya', 'hondureño', 'hondureña',
    'nicaragüense', 'costarricense', 'panameño', 'panameña', 'brasileño', 'brasileña',
    'brasilero', 'brasilera', 'puertorriqueño', 'puertorriqueña', 'mexicano', 'mexicana',
    'chileno', 'chilena',
  ].flatMap((d) => [normalizeText(d), `${normalizeText(d)}s`]),
);

/** Lo que va delante del sitio en un mensaje corto de dónde está: «Desde Miami», «en Miami», «vivo en Miami». */
const SHORT_PLACE_RE =
  /^(?:(?:yo|ahora|actualmente|pues|bueno)\s+)*(?:(?:vivo|resido|radico|estoy|vivimos|i\s+live|i\s+am|i'm|moro|estou)\s+)?(?:desde|en|from|in|em)\s+(.+)$/;
/** Lo que, detrás de «desde / en», no es un sitio: «desde hace», «en casa», «en el trabajo», «desde enero». */
const NOT_A_PLACE = new Set([
  'hace', 'siempre', 'el', 'la', 'los', 'las', 'lo', 'un', 'una', 'mi', 'mis', 'tu', 'su', 'sus',
  'casa', 'que', 'cuando', 'donde', 'ese', 'esa', 'eso', 'este', 'esta', 'esto', 'entonces',
  'ayer', 'hoy', 'manana', 'pequeno', 'pequena', 'nino', 'nina', 'joven', 'general', 'serio',
  'realidad', 'verdad', 'principio', 'teoria', 'todo', 'toda', 'nada', 'parte', 'cama', 'trabajo',
  'reposo', 'tratamiento', 'espera', 'pie', 'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'setiembre', 'octubre', 'noviembre', 'diciembre', 'the', 'my',
  'a', 'bed', 'pain', 'work', 'baja', 'medio', 'fin', 'luego', 'cuanto', 'breve', 'ocasiones',
  'veces', 'momento', 'persona', 'linea', 'online', 'directo', 'algun', 'alguna', 'ningun',
  'ninguna', 'varios', 'varias', 'otro', 'otra', 'ello', 'eso',
]);
const MAX_SHORT_PLACE_WORDS = 5;

/**
 * 2026-11-19 — ¿Este mensaje dice que está en un sitio que NO es de fuera? Dos
 * formas: nombra un país de zona («Estados Unidos», «España»), o es un mensaje
 * corto de dónde está con un sitio que no es de la lista («Desde Miami», «en
 * Houston»). Una ciudad no se resuelve aquí (no hay callejero): basta con que no
 * sea un término de fuera para que la respuesta corta deje de cerrar en seco y
 * decida el modelo con todo delante.
 */
export function statesAnotherPlace(message: string, policy: ZonePolicy): boolean {
  if (typeof message !== 'string' || message.trim() === '') return false;
  // Un mensaje con saltos de línea («Cuba» y «Desde Miami» en dos líneas) se lee línea a línea.
  const lines = message.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length > 1) return lines.some((l) => statesAnotherPlace(l, policy));
  const isos = findCountryNames(message);
  if (policy.allowlist) {
    if (isos.some((iso) => zoneOfIso(iso, policy.allowlist!) !== 'out')) return true;
  } else if (policy.noContactCountries.size > 0) {
    if (isos.some((iso) => !policy.noContactCountries.has(iso))) return true;
  }
  const text = normalizeText(message)
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || /\d/.test(text)) return false;
  if (text.split(' ').length > MAX_SHORT_PLACE_WORDS) return false;
  const m = SHORT_PLACE_RE.exec(text);
  if (!m) return false;
  const place = m[1]!.trim();
  const first = place.split(' ')[0]!;
  if (NOT_A_PLACE.has(first)) return false;
  if (findWholeWordTerm(place, policy.countryRejectTerms)) return false;
  if (DEMONYMS.has(place)) return false;
  return true;
}

/** Lo que puede ir delante de un país en un mensaje que es solo el país. */
const BARE_COUNTRY_LEAD_RE =
  /^(?:(?:hola|buenas|buenos dias|pues|yo|soy|vivo|estoy|resido|desde|de|del|en|aqui|aca|sou|moro|estou|eu|i am|i'm|im|from|in|je suis|j'habite|a|au|en|the|el|la)\s+)+/;
const MAX_BARE_COUNTRY_WORDS = 4;

/**
 * 2026-11-04 — El término de un mensaje que es SOLO un país de fuera, con un
 * arranque corto como mucho («De Colombia», «Soy de Cuba», «Colombia», «vivo en
 * Perú»), o null. No cuenta un gentilicio solo («soy colombiana» es origen), ni
 * un mensaje con matices, ni más de 4 palabras, ni un país de zona.
 */
export function bareCountryStatementTerm(message: string, policy: ZonePolicy): string | null {
  if (policy.countryRejectTerms.length === 0) return null;
  const text = normalizeText(message)
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  const words = text.split(' ');
  if (words.length > MAX_BARE_COUNTRY_WORDS) return null;
  if (NUANCE_RE.test(text)) return null;
  const rest = text.replace(BARE_COUNTRY_LEAD_RE, '').trim();
  if (!rest) return null;
  const countryIso = isoFromCountryName(rest);
  if (!countryIso) return null;
  if (policy.allowlist) {
    if (zoneOfIso(countryIso, policy.allowlist) !== 'out') return null;
  } else if (policy.noContactCountries.size > 0 && !policy.noContactCountries.has(countryIso)) {
    return null;
  }
  const term = findWholeWordTerm(rest, policy.countryRejectTerms);
  if (!term || HOMONYMS_IN_ZONE.has(term)) return null;
  return term;
}

/**
 * Los mensajes de la persona que contestan a una pregunta del país del setter:
 * los que van detrás de un turno suyo que la hizo (`asksCountry`, el detector de
 * V23), hasta el siguiente turno del setter. Varias burbujas seguidas de un lado
 * u otro cuentan como un turno.
 */
export function countryAnswersOf(
  history: ReadonlyArray<{ role: string; content: string }>,
  asksCountry: (text: string) => boolean,
): string[] {
  const answers: string[] = [];
  let askedInLastTurn = false;
  let prevRole: string | null = null;
  for (const m of history) {
    if (m.role === 'assistant') {
      const asks = asksCountry(m.content);
      askedInLastTurn = prevRole === 'assistant' ? askedInLastTurn || asks : asks;
    } else if (m.role === 'user' && askedInLastTurn && typeof m.content === 'string') {
      answers.push(m.content);
    }
    prevRole = m.role;
  }
  return answers;
}

/**
 * ISO del país de zona que declara la residencia del formulario, o null. Solo
 * cuenta si el texto nombra un país de la lista blanca (always o filtered) y
 * NINGUNA señal de fuera (país de fuera o término de no contacto): "En Canadá"
 * sí; "Cañada de Gómez, Argentina", "Vivo en Madrid" (Madrid no es un nombre de
 * país) o "Canadá / Guatemala" no, y en esos casos manda el prefijo.
 */
function declaredResidenceInZone(
  residence: string | null | undefined,
  policy: ZonePolicy,
): string | null {
  if (!policy.allowlist || typeof residence !== 'string' || residence.trim() === '') return null;
  const isos = findCountryNames(residence);
  if (isos.length === 0) return null;
  if (isos.some((iso) => zoneOfIso(iso, policy.allowlist!) === 'out')) return null;
  if (findWholeWordTerm(normalizeText(residence), policy.countryRejectTerms)) return null;
  return isos[0]!;
}

/**
 * Frases de residencia en primera persona que atan un lugar a DONDE VIVE, no a
 * de dónde es: "vivo en X", "resido en X", "vivimos aquí en X", "acá en X",
 * "te escribo desde X". Deliberadamente fuera: "soy de X" (origen), "me operaron
 * en X", "estuve en X", "aquí en X" (en España se dice de viaje o de la calle en
 * la que está), y cualquier frase con "no" delante del verbo ("ya no vivo en
 * Lima"). Los verbos van anclados a inicio de palabra: "convivo" y "describo" no
 * son "vivo" ni "escribo".
 */
const RESIDENCE_LEADS = [
  String.raw`(?<![a-z0-9])(?<!(?:^|[^a-z0-9])no\s{1,3})(?:vivo|resido|radico|vivimos|residimos|estoy\s+viviendo)\s+(?:(?:aqui|aca|ahora|actualmente)\s+)?en`,
  String.raw`(?<![a-z0-9])aca\s+en`,
  String.raw`(?<![a-z0-9])(?:te\s+|les\s+|os\s+)?escribo\s+desde`,
  // 2026-11-04 — portugués, inglés y francés (la conversación puede ir en el
  // idioma de la persona). Solo frases de residencia inequívocas: "I'm in London"
  // queda fuera a propósito ("I'm in pain" la haría pasar por declaración).
  String.raw`(?<![a-z0-9])(?<!(?:^|[^a-z0-9])nao\s{1,3})(?:moro|resido|estou\s+morando|vivo\s+e\s+moro)\s+(?:(?:aqui|agora|atualmente)\s+)?(?:em|no|na|nos|nas)`,
  String.raw`(?<![a-z0-9])(?:te\s+|lhe\s+)?escrevo\s+(?:de|desde)`,
  String.raw`(?<![a-z0-9])(?<!(?:^|[^a-z0-9])(?:don't|dont|do\s+not)\s{1,3})i(?:'m|\s+am)?\s+(?:live|living|based|located|staying)\s+in`,
  String.raw`(?<![a-z0-9])(?:i'm\s+|i\s+am\s+)?writing\s+(?:to\s+you\s+)?from`,
  String.raw`(?<![a-z0-9])(?<!(?:^|[^a-z0-9])n'\s{0,3})(?:j'habite|je\s+vis|je\s+reside)\s+(?:actuellement\s+)?(?:a|au|aux|en|dans)`,
  String.raw`(?<![a-z0-9])je\s+(?:t'|vous\s+)?ecris\s+(?:de|depuis)`,
];

/**
 * Términos de la lista que existen también en España como pueblo, barrio o
 * calle (El Rosario y Puerto Rico en Canarias, Santo Domingo de la Calzada, el
 * Alto de San Isidro, la plaza del Callao) o que son palabras corrientes
 * ("manta", "la plata"). "Vivo en" + uno de ellos no cierra: se queda en
 * mención y el setter pregunta. Revisión adversarial del 26-09.
 */
const HOMONYMS_IN_ZONE = new Set(
  ['rosario', 'puerto rico', 'santo domingo', 'el alto', 'callao', 'manta', 'la plata'].map((t) =>
    normalizeText(t),
  ),
);

type ResidenceStatement = { kind: 'out'; term: string } | { kind: 'other' };

/**
 * ¿Este mensaje declara dónde vive? `out` si TODAS sus frases de residencia
 * apuntan a un término de fuera inequívoco ("vivo en Lima"); `other` si alguna
 * apunta a otro sitio o a un homónimo ("te escribo desde Colombia pero vivo en
 * Valencia", "vivo en El Rosario, en Tenerife"); null si no declara nada. Lo que
 * va entre ¿…? no cuenta ("¿Vivo en Lima? No, en Madrid"), y "X de …" tampoco
 * ("Santo Domingo de la Calzada").
 */
function classifyResidenceStatement(message: string, terms: string[]): ResidenceStatement | null {
  const text = normalizeText(message).replace(/¿[^?]*\?/g, ' ');
  let leads = 0;
  for (const lead of RESIDENCE_LEADS) leads += (text.match(new RegExp(lead, 'g')) ?? []).length;
  if (leads === 0) return null;

  let outTerm: string | null = null;
  let outCount = 0;
  // Sin repetidos: un término dos veces en la config contaría doble y taparía la
  // otra frase de residencia del mensaje.
  const unique = new Set(terms.map((raw) => normalizeText(raw)));
  for (const t of unique) {
    if (!t || HOMONYMS_IN_ZONE.has(t)) continue;
    for (const lead of RESIDENCE_LEADS) {
      const re = new RegExp(
        `${lead}\\s+(?:${SUBDIVISION})?(?:el\\s+|la\\s+|the\\s+)?${escapeRegex(t)}(?![a-z0-9])(?!\\s+de\\s)`,
        'g',
      );
      const hits = (text.match(re) ?? []).length;
      if (hits > 0) {
        outCount += hits;
        outTerm ??= t;
      }
    }
  }
  if (outTerm && outCount >= leads) return { kind: 'out', term: outTerm };
  return { kind: 'other' };
}

/**
 * Primer término de la lista que el mensaje declara como lugar de residencia,
 * sin ambigüedad, o null. Ver `classifyResidenceStatement`.
 */
export function findDeclaredResidenceTerm(message: string, terms: string[]): string | null {
  const statement = classifyResidenceStatement(message, terms);
  return statement?.kind === 'out' ? statement.term : null;
}

/**
 * Veredicto del prefijo contra la lista blanca, o null si el teléfono no da
 * para decidir (sin número, o demasiado corto para ser un número completo): en
 * ese caso el turno sigue con las menciones del chat, como sin teléfono.
 */
/**
 * El prefijo contra la lista blanca: en zona (con su tramo), fuera, o número
 * completo con un prefijo que el mapa no conoce (fuera, país 'ZZ'). null si no
 * hay número utilizable. El cualificador del formulario usa la misma regla.
 */
export function evaluatePrefixAgainstAllowlist(
  phone: string | null | undefined,
  allowlist: ZoneAllowlist,
): ZoneVerdict | null {
  const country = inferCountryFromPhone(phone);
  if (country) {
    const tier = zoneOfIso(country.iso, allowlist);
    if (tier === 'out') return { kind: 'reject_by_prefix', country };
    return { kind: 'in_zone_by_prefix', country, tier };
  }
  const digits = normalizePhoneDigits(phone);
  if (digits && digits.length >= UNKNOWN_PREFIX_MIN_DIGITS) {
    return {
      kind: 'reject_by_prefix',
      country: {
        iso: UNKNOWN_COUNTRY_ISO,
        name: UNKNOWN_COUNTRY_NAME,
        // Tres cifras como pista para quien lea el log o la directiva; no es
        // necesariamente el prefijo real (los hay de una a tres cifras).
        prefix: digits.slice(0, 3),
      },
    };
  }
  return null;
}

function excerptAround(message: string): string {
  const flat = message.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_EXCERPT_CHARS ? `${flat.slice(0, MAX_EXCERPT_CHARS)}…` : flat;
}
