/**
 * Claves públicas con las que GHL firma sus webhooks (2026-12-28).
 *
 * El 21-dic-2026 a las 07:30 UTC GHL cambió la clave Ed25519. El motor solo
 * conocía la antigua, escrita a mano en el `.env.local`, y en `enforce`
 * rechazó con 401 todo Instagram y Facebook durante siete días.
 *
 * GHL identifica la clave de cada webhook en el header `x-ghl-signature-kid` y
 * publica la clave de cada identificador en su API. Cuando ninguna de las
 * claves del entorno valida la firma, se pide la de ese identificador: el
 * siguiente cambio de clave entra solo, sin tocar nada.
 *
 * El identificador llega en una petición todavía sin verificar. Por eso el
 * destino es fijo, el formato del identificador es estricto, los fallos se
 * recuerdan un rato y hay un tope de consultas por minuto: una petición falsa
 * no puede elegir a dónde llamamos ni hacernos llamar sin parar.
 */

export const GHL_VERIFICATION_KEY_API =
  'https://services.leadconnectorhq.com/marketplace/webhook/verification-key';

/** Formato publicado por GHL en su Webhook Integration Guide. */
const KID_PATTERN = /^[A-Za-z0-9_-]{16}$/;

const FETCH_TIMEOUT_MS = 4_000;
/** GHL no conoce ese identificador: no se vuelve a preguntar en un rato. */
const UNKNOWN_KID_TTL_MS = 10 * 60_000;
const MAX_CACHED_KIDS = 50;
const MAX_LOOKUPS_PER_MINUTE = 10;

export type GhlSigningKeyResolver = (kid: string | undefined) => Promise<string | null>;

export interface GhlSigningKeyResolverDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: {
    info: (obj: unknown, msg?: string) => void;
    warn: (obj: unknown, msg?: string) => void;
  };
}

/** Separa los PEM de una variable de entorno que puede traer más de uno. */
export function splitPemBlocks(value: string | undefined): string[] {
  if (!value) return [];
  return value.match(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/g) ?? [value];
}

export function createGhlSigningKeyResolver(
  deps: GhlSigningKeyResolverDeps = {},
): GhlSigningKeyResolver {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  /** Una clave no cambia una vez emitida: se guarda sin caducidad. */
  const keys = new Map<string, string>();
  const unknownUntil = new Map<string, number>();
  const inFlight = new Map<string, Promise<string | null>>();
  let lookups: number[] = [];

  async function lookup(kid: string): Promise<string | null> {
    try {
      const res = await fetchImpl(`${GHL_VERIFICATION_KEY_API}/${kid}`, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        redirect: 'error',
      });
      if (res.status === 404) {
        if (unknownUntil.size >= MAX_CACHED_KIDS) unknownUntil.clear();
        unknownUntil.set(kid, now() + UNKNOWN_KID_TTL_MS);
        return null;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { algorithm?: unknown; publicKey?: unknown };
      if (data.algorithm !== 'Ed25519' || typeof data.publicKey !== 'string') {
        throw new Error(`respuesta inesperada (algorithm=${String(data.algorithm)})`);
      }
      if (keys.size >= MAX_CACHED_KIDS) keys.clear();
      keys.set(kid, data.publicKey);
      deps.log?.info({ kid }, 'ghl-signing-keys: clave nueva de GHL descargada');
      return data.publicKey;
    } catch (err) {
      // Fallo de red: no se recuerda, el siguiente webhook lo vuelve a intentar.
      deps.log?.warn(
        { kid, err: err instanceof Error ? err.message : String(err) },
        'ghl-signing-keys: no se pudo pedir la clave a GHL',
      );
      return null;
    }
  }

  return async (kid) => {
    if (!kid || !KID_PATTERN.test(kid)) return null;
    const cached = keys.get(kid);
    if (cached) return cached;
    if ((unknownUntil.get(kid) ?? 0) > now()) return null;
    const pending = inFlight.get(kid);
    if (pending) return pending;

    lookups = lookups.filter((t) => now() - t < 60_000);
    if (lookups.length >= MAX_LOOKUPS_PER_MINUTE) return null;
    lookups.push(now());

    const p = lookup(kid).finally(() => inFlight.delete(kid));
    inFlight.set(kid, p);
    return p;
  };
}
