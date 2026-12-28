/**
 * Dos comprobaciones sobre el texto que va a salir (2026-12-28, Tania):
 *
 *  - V24, criterio de zona. A Eulalia (conv 16304, Cuba) la IA le contestó
 *    «Europa, Estados Unidos, Canadá, Australia, Nueva Zelanda, México o Chile»
 *    y que su país quedaba fuera. Esa lista es interna. `revealsZoneReason` solo
 *    se miraba con la zona ya rechazada por el motor, y aquí el motor no la había
 *    rechazado. Esto se mira en todos los turnos del tenant que tiene lista.
 *  - V25, identidad. A quien preguntó si era una IA se le contestó «Soy Tânia, te
 *    escribo yo». La respuesta la pone la entrenadora y sale tal cual: se
 *    sustituye en código y no se pide un reintento, porque una frase que tiene
 *    que salir entera no se le confía al modelo (lección del 2026-12-04).
 */

function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasWord(foldedText: string, name: string): boolean {
  const n = fold(name).trim();
  if (!n) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(n)}(?![\\p{L}\\p{N}])`, 'u').test(foldedText);
}

/** Frases de un texto, sin partir las URLs (el corte pide un espacio o un salto detrás). */
function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

// ─── V24 · criterio de zona ─────────────────────────────────────────────────

export interface ZoneGuard {
  /** Cada sitio de la lista interna con sus nombres: [['estados unidos','eeuu'], ['chile'], …]. */
  places: ReadonlyArray<readonly string[]>;
  /** Sitios y gentilicios de fuera de zona del tenant. */
  rejectTerms: readonly string[];
}

export type ZoneLeak = 'lists_places' | 'eligibility';

/** Nombrar dos países cabe en una charla («eres de Chile o de México?»); tres ya es la lista. */
const MIN_LISTED_PLACES = 3;

/** Hablar de con quién se trabaja o no. Sin tildes y en minúsculas. */
const ELIGIBILITY_RE =
  /(?<![a-z])(?:(?:solo|solamente|unicamente|exclusivamente)\s+(?:(?:puedo|podemos)\s+)?(?:trabaj|llev|acompan|atend|atiend|ayud|acept|cog|coj)[a-z]*|(?:trabajo|trabajamos|atiendo|acompano|llevo)\s+(?:solo|solamente|unicamente|exclusivamente)|no\s+(?:(?:puedo|podemos|podria)\s+)?(?:trabaj|llev|acompan|atend|atiend|ayud|acept|cog|coj)[a-z]*|no\s+(?:llego|llegamos)\s+(?:hasta|a)\s+(?:tu|vuestra|esa|alli|ahi)|no\s+(?:puedo|podemos|podria)\s+(?:ofrec|hac|dar)[a-z]*|(?:queda[s]?|estas?|esta|cae[s]?)\s+fuera|fuera\s+de\s+(?:mi|la|las|los|mis|nuestra)\s+(?:zona|zonas|area|cobertura|alcance|paises)|(?:solo|only)\s+(?:work|take|help)[a-z]*|(?:don'?t|do not|can'?t|cannot)\s+(?:work|take|help)|(?:so|somente|apenas)\s+(?:trabalh|atend|acompanh)[a-z]*|nao\s+(?:posso\s+)?(?:trabalh|atend|acompanh)[a-z]*|(?:ne\s+)?(?:travaille|accompagne)\s+(?:que|pas|uniquement|seulement))(?![a-z])/;

/** Hablar de dónde vive la gente. «Zona» suelta no cuenta: con Tania es la zona lumbar. */
const RESIDENCE_RE =
  /(?<![a-z])(?:resid[a-z]*|pais(?:es)?|zona\s+geografica|zonas?\s+(?:donde|en\s+las?\s+que)\s+(?:puedo|trabajo|atiendo|llevo|acompano|estoy)|(?:tu|vuestra)\s+(?:zona|ubicacion|region)(?!\s+(?:lumbar|dorsal|cervical|baja|alta|media|de\s|del\s))|donde\s+(?:vives|resides|estas)|(?:vives?|viven|vivas?|vivan)\s+en|countr(?:y|ies)|(?:live|living|based)\s+in|moram?\s+em|pays|habite[a-z]*\s+(?:en|au|aux|a))(?![a-z])/;

/** «Personas de ciertos países», «de ciertas zonas donde puedo…»: enseña que hay un filtro aunque no lo nombre. */
const CERTAIN_PLACES_RE = /(?<![a-z])(?:ciert[oa]s|determinad[oa]s|algun[oa]s|algunos|certos|certain)\s+(?:paises|zonas\s+(?:donde|en\s+las?\s+que)|countries|pays)(?![a-z])/;

function placesNamed(folded: string, guard: ZoneGuard): number {
  return guard.places.filter((names) => names.some((n) => hasWord(folded, n))).length;
}

function sentenceTellsEligibility(sentence: string, guard: ZoneGuard): boolean {
  const s = fold(sentence);
  if (CERTAIN_PLACES_RE.test(s)) return true;
  if (!ELIGIBILITY_RE.test(s)) return false;
  if (RESIDENCE_RE.test(s)) return true;
  // «No trabajo presencial en España, es online»: habla de la modalidad.
  if (/(?<![a-z])presencial/.test(s)) return false;
  return placesNamed(s, guard) > 0 || guard.rejectTerms.some((t) => hasWord(s, t));
}

/** ¿El texto enseña el criterio de zona? null si no. */
export function zoneCriteriaLeak(text: string, guard: ZoneGuard): ZoneLeak | null {
  if (placesNamed(fold(text), guard) >= MIN_LISTED_PLACES) return 'lists_places';
  if (splitSentences(text).some((s) => sentenceTellsEligibility(s, guard))) return 'eligibility';
  return null;
}

/**
 * El texto sin las frases que enseñan el criterio, o '' si no queda nada que
 * decir. Con la lista repartida en varias frases caen todas las que nombran un sitio.
 */
export function stripZoneCriteria(text: string, guard: ZoneGuard): string {
  const listed = placesNamed(fold(text), guard) >= MIN_LISTED_PLACES;
  const kept = text
    .split(/\n{2,}/)
    .map((paragraph) =>
      splitSentences(paragraph)
        .filter((s) => !sentenceTellsEligibility(s, guard) && !(listed && placesNamed(fold(s), guard) > 0))
        .join(' '),
    )
    .filter((p) => /\p{L}{2,}/u.test(p));
  return kept.join('\n\n').trim();
}

export function buildZoneCriteriaRetryMessage(
  reason: ZoneLeak | 'link',
  allowedUrls: readonly string[],
  closeSent = false,
): string {
  const why =
    reason === 'link'
      ? 'lleva un enlace que no es para quien vive donde ella vive'
      : 'le cuenta con qué países trabajas o por qué no puedes llevar su caso, que es un criterio interno y no se dice nunca';
  const videos = allowedUrls.length > 0 ? ` y uno de estos vídeos, copiado tal cual: ${allowedUrls.join(' · ')}` : '';
  const start =
    `[INSTRUCCIÓN DEL SISTEMA, no es un mensaje de la persona] Tu mensaje ${why}. Reescribe este ` +
    'turno sin nombrar ningún país ni hablar de dónde vive nadie. ';
  if (closeSent) {
    return (
      start +
      'El cierre ya se lo enviaste: no lo repitas. Contesta a lo que te acaba de decir como indica tu ' +
      'bloque para quien vuelve a escribir después del cierre, sin explicar ningún motivo.'
    );
  }
  return (
    start +
    'Si ya sabes que vive fuera de tu ' +
    `zona, es el cierre de residencia fuera de zona de tu bloque, con tus palabras${videos}, con ` +
    'conversation_status="disqualified". Si aún no lo sabes, contesta a lo que te ha dicho y sigue con ' +
    'lo suyo.'
  );
}

/** Prefijo estable del error de V24: el motor lo reconoce para no reencolar el turno. */
export const ZONE_LEAK_ERROR_PREFIX = 'V24: el turno enseñaba el criterio de zona';

export class ZoneLeakError extends Error {
  constructor(reason: string) {
    super(`${ZONE_LEAK_ERROR_PREFIX} (${reason}) tras el reintento y no quedaba nada que enviar`);
    this.name = 'ZoneLeakError';
  }
}

// ─── V25 · identidad ────────────────────────────────────────────────────────

export type IdentityLanguage = 'es' | 'pt' | 'en' | 'fr';

/** Respuesta de la entrenadora a «eres una IA?», burbuja a burbuja, empezando por el sí. */
export type IdentityReply = Partial<Record<IdentityLanguage, readonly string[]>> & { es: readonly string[] };

/** 'ai': pregunta si es una máquina · 'human': pregunta si es una persona o la entrenadora · 'both'. */
export type IdentityQuestion = 'ai' | 'human' | 'both';

const AI_WORD =
  String.raw`(?:i\.?a\.?|ai|inteligencia\s+artificial|artificial\s+intelligence|intelligence\s+artificielle|bots?|robots?|chat\s?bots?|chat\s?gpt|gpt|maquina|asistent[ea]\s+virtual|contestador)`;
const BE =
  String.raw`(?:eres|sos|es|seras|sera|seras\s+tu|es\s+usted|usted\s+es|esto\s+es|esta\s+es|pareces?|suenas?\s+a|are\s+you|is\s+this|you\s+are|you're|voce\s+e|es\s+tu|vous\s+etes|tu\s+es)`;
const TALK =
  String.raw`(?:hablo|hablando|habla|chateo|chateando|escribo|escribiendo|escribe|contesta|contestando|contestandome|responde|respondiendo|respondiendome|atiende|atendiendo|conversando|trato|tratando|charlando|talking|speaking|chatting|falando|parle)`;
const ART = String.raw`(?:(?:una?|la|el|tu|un\s+tipo\s+de|como\s+una?|algun|alguna|otra?|an?|uma?|une)\s+)?`;

const AI_QUESTION_RES = [
  new RegExp(String.raw`(?<![a-z])${BE}\s+(?:(?:realmente|de\s+verdad|acaso|solo|puro|pura|tu|usted|really|just|quizas?)\s+)?${ART}${AI_WORD}(?![a-z])`),
  new RegExp(String.raw`(?<![a-z])${TALK}\s+(?:(?:me|te|yo|ahora)\s+)?(?:(?:con|a|to|with|com|a\s+traves\s+de)\s+)?${ART}${AI_WORD}(?![a-z])`),
  // «hablo con Tania o con una IA?»: la duda va detrás de la «o».
  new RegExp(String.raw`(?<![a-z])(?:${BE}|${TALK})(?![a-z]).*(?<![a-z])(?:o|or|ou)\s+(?:(?:con|with|com|eres|es|a)\s+)?${ART}${AI_WORD}(?![a-z])`),
  // Las respuestas o los mensajes automáticos, solo si lo pregunta (los avisos de spam lo afirman).
  /(?<![a-z])(?:respuestas?\s+automaticas?|mensajes?\s+automaticos?|automated)(?![a-z])[^?]*\?/,
  /(?<![a-z])(?:voce|tu)\s+e\s+um\s+robo(?![a-z])/,
  // «IA?», «bot?», «una ia verdad?»
  new RegExp(String.raw`^\W*(?:y\s+)?${ART}${AI_WORD}(?:\s+(?:verdad|no|o\s+que|cierto))?\s*\?+\W*$`),
];

const REAL = String.raw`(?:real|de\s+verdad|humana?|de\s+carne\s+y\s+hueso|verdadera)`;
const HUMAN_QUESTION_RES = [
  new RegExp(String.raw`(?<![a-z])${BE}\s+(?:tu\s+)?${ART}(?:persona|alguien|ser)\s+${REAL}(?![a-z])`),
  new RegExp(String.raw`(?<![a-z])${BE}\s+(?:tu\s+)?${ART}(?:humana?|persona|human|a\s+real\s+person|personne)\s*(?:\?|$|o\s|or\s|ou\s)`),
  new RegExp(String.raw`(?<![a-z])(?:eres|es)\s+real\s*(?:\?|$)`),
  new RegExp(String.raw`(?<![a-z])${TALK}\s+(?:con|a|to|with|com)\s+${ART}(?:persona|alguien|humana?|human|real\s+person)(?:\s+${REAL})?\s*(?:\?|$|o\s)`),
];

/**
 * ¿Lo que acaba de escribir pregunta (o da por hecho) que habla con una máquina,
 * o si quien contesta es la entrenadora en persona? null si no. `trainerName` es
 * el nombre de pila de la entrenadora.
 */
export function identityQuestionIn(userMessage: string, trainerName?: string | null): IdentityQuestion | null {
  let ai = false;
  let human = false;
  const name = fold(trainerName ?? '').trim();
  const nameRes = name
    ? [
        new RegExp(String.raw`(?<![a-z])(?<!donde\s)(?:eres|sos|es\s+usted|usted\s+es|are\s+you|voce\s+e)\s+(?:tu\s+|la\s+|a\s+|realmente\s+|de\s+verdad\s+|la\s+propia\s+)?${escapeRe(name)}(?![a-z])`),
        new RegExp(String.raw`(?<![a-z])${TALK}\s+(?:con|a|to|with|com)\s+(?:la\s+|la\s+propia\s+|la\s+misma\s+)?${escapeRe(name)}(?![a-z])[^?\n]*\?`),
        new RegExp(String.raw`(?<![a-z])${escapeRe(name)}\s*,?\s+(?:eres\s+tu|es\s+usted)(?![a-z])`),
      ]
    : [];
  for (const line of userMessage.split(/\n+/)) {
    const t = fold(line).replace(/[¿¡*_"«»]/g, '').replace(/\s+/g, ' ').trim();
    if (!t || t.startsWith('[')) continue;
    if (AI_QUESTION_RES.some((re) => re.test(t))) ai = true;
    if (HUMAN_QUESTION_RES.some((re) => re.test(t)) || nameRes.some((re) => re.test(t))) human = true;
  }
  if (ai && human) return 'both';
  return ai ? 'ai' : human ? 'human' : null;
}

const SAYS_ASSISTANT_RE = /asistent[ea]\s+virtual|assistente\s+virtual|virtual\s+assistant|assistante?\s+virtuelle?/;

/** Frases que afirman ser la entrenadora o una persona, o que niegan ser una IA. */
function claimsHuman(sentence: string, trainerName?: string | null): boolean {
  const s = fold(sentence);
  if (/(?<![a-z])(?:te\s+(?:escribo|contesto|respondo|hablo)\s+yo|yo\s+misma|soy\s+(?:una\s+)?(?:persona|humana)|soy\s+real|soy\s+yo|no\s+soy\s+(?:una?\s+)?(?:ia|bot|robot|maquina|inteligencia))(?![a-z])/.test(s)) {
    return true;
  }
  const name = fold(trainerName ?? '').trim();
  return name.length > 0 && new RegExp(String.raw`(?<![a-z])soy\s+(?:la\s+)?${escapeRe(name)}(?![a-z])`).test(s);
}

/**
 * ¿La respuesta deja claro que es la asistente virtual, sin decir a la vez que es
 * la entrenadora? A «eres IA?», un «No, soy la asistenta virtual…» tampoco vale:
 * lo niega (salió así en siete de las diez veces que lo preguntaron hasta el 2-dic).
 */
export function answersIdentity(
  text: string,
  question: IdentityQuestion,
  trainerName?: string | null,
): boolean {
  if (!SAYS_ASSISTANT_RE.test(fold(text))) return false;
  if (
    question === 'ai' &&
    splitSentences(text).some((s) => SAYS_ASSISTANT_RE.test(fold(s)) && /^\W*(?:no|nao|non)(?![a-z])/.test(fold(s)))
  ) {
    return false;
  }
  return !splitSentences(text).some((s) => !SAYS_ASSISTANT_RE.test(fold(s)) && claimsHuman(s, trainerName));
}

const YES_RE = /^(?:s[ií]|sim|yes|oui)\s*,\s*/i;
const NO_BY_LANG: Record<IdentityLanguage, string> = { es: 'No, ', pt: 'Não, ', en: 'No, ', fr: 'Non, ' };

/**
 * El turno con la respuesta de la entrenadora por delante y, detrás, la pregunta
 * con la que seguía el modelo («contestas esto y sigues donde estabas»).
 */
export function withIdentityReply(args: {
  text: string;
  question: IdentityQuestion;
  reply: IdentityReply;
  language?: IdentityLanguage | null;
  trainerName?: string | null;
}): string {
  const lang: IdentityLanguage = args.language && args.reply[args.language] ? args.language : 'es';
  const parts = [...(args.reply[lang] ?? args.reply.es)];
  const first = parts[0] ?? '';
  const bare = first.replace(YES_RE, '');
  if (args.question === 'human') parts[0] = NO_BY_LANG[lang] + bare;
  else if (args.question === 'both') parts[0] = bare.charAt(0).toUpperCase() + bare.slice(1);
  const followUp = splitSentences(args.text)
    .filter((s) => s.endsWith('?') && !claimsHuman(s, args.trainerName) && !SAYS_ASSISTANT_RE.test(fold(s)))
    .pop();
  return [...parts, ...(followUp ? [followUp] : [])].join('\n\n');
}
