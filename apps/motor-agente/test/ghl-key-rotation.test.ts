import { describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from 'node:crypto';
import {
  createGhlSigningKeyResolver,
  GHL_VERIFICATION_KEY_API,
  splitPemBlocks,
} from '../src/lib/ghl-signing-keys.js';
import { verifyGhlRequest } from '../src/lib/verify-ghl-request.js';
import {
  createWebhookRejectedMonitor,
  MIN_REJECTED,
  WEBHOOK_REJECTED_EVENT_KIND,
} from '../src/services/webhook-rejected-alert.js';
import { renderAgencyEmailTemplate } from '../src/lib/email-templates.js';

/**
 * El 21-dic-2026 GHL cambió la clave con la que firma y el motor, que solo
 * conocía la antigua, rechazó Instagram y Facebook durante siete días sin que
 * ningún aviso dijera por qué.
 */
const oldPair = generateKeyPairSync('ed25519');
const newPair = generateKeyPairSync('ed25519');
const pem = (k: KeyObject) => k.export({ type: 'spki', format: 'pem' }).toString();
const OLD_PEM = pem(oldPair.publicKey);
const NEW_PEM = pem(newPair.publicKey);
const NEW_KID = 'm_I7fW5GjL9W51YU';
const BODY = JSON.stringify({ type: 'InboundMessage', body: 'hola', locationId: 'loc1' });
const sign = (k: KeyObject, body = BODY) => cryptoSign(null, Buffer.from(body), k).toString('base64');

function keyApi(known: Record<string, string>) {
  return vi.fn(async (url: unknown) => {
    const kid = String(url).split('/').pop()!;
    const publicKey = known[kid];
    return publicKey
      ? new Response(JSON.stringify({ kid, algorithm: 'Ed25519', publicKey }), { status: 200 })
      : new Response('{}', { status: 404 });
  });
}
const asFetch = (f: unknown) => f as typeof fetch;

describe('verifyGhlRequest: cambio de clave de GHL', () => {
  it('con solo la clave antigua en el entorno, valida un webhook firmado con la nueva', async () => {
    const api = keyApi({ [NEW_KID]: NEW_PEM });
    const resolveKey = createGhlSigningKeyResolver({ fetchImpl: asFetch(api) });
    const args = {
      rawBody: BODY,
      hmacSignatureHeader: sign(newPair.privateKey),
      signatureKid: NEW_KID,
      ed25519PublicKeysPem: OLD_PEM,
      resolveKey,
    };
    expect(await verifyGhlRequest(args)).toEqual({ ok: true, method: 'ed25519', keySource: 'kid' });
    await verifyGhlRequest(args);
    expect(api).toHaveBeenCalledTimes(1);
    expect(String(api.mock.calls[0]![0])).toBe(`${GHL_VERIFICATION_KEY_API}/${NEW_KID}`);
  });

  it('admite varias claves en la misma variable, sin salir a la red', async () => {
    const api = keyApi({});
    const resolveKey = createGhlSigningKeyResolver({ fetchImpl: asFetch(api) });
    for (const pair of [oldPair, newPair]) {
      const r = await verifyGhlRequest({
        rawBody: BODY,
        hmacSignatureHeader: sign(pair.privateKey),
        signatureKid: NEW_KID,
        ed25519PublicKeysPem: `${OLD_PEM}${NEW_PEM}`,
        resolveKey,
      });
      expect(r).toEqual({ ok: true, method: 'ed25519', keySource: 'env' });
    }
    expect(api).not.toHaveBeenCalled();
  });

  it('un cuerpo manipulado se rechaza aunque el identificador sea el bueno', async () => {
    const resolveKey = createGhlSigningKeyResolver({
      fetchImpl: asFetch(keyApi({ [NEW_KID]: NEW_PEM })),
    });
    const r = await verifyGhlRequest({
      rawBody: BODY.replace('hola', 'otra cosa'),
      hmacSignatureHeader: sign(newPair.privateKey),
      signatureKid: NEW_KID,
      ed25519PublicKeysPem: OLD_PEM,
      resolveKey,
    });
    expect(r).toEqual({ ok: false, reason: 'signature_mismatch' });
  });

  it('sin firma no hay clave que valga', async () => {
    const resolveKey = createGhlSigningKeyResolver({
      fetchImpl: asFetch(keyApi({ [NEW_KID]: NEW_PEM })),
    });
    const r = await verifyGhlRequest({
      rawBody: BODY,
      signatureKid: NEW_KID,
      ed25519PublicKeysPem: OLD_PEM,
      resolveKey,
    });
    expect(r).toEqual({ ok: false, reason: 'missing_signature' });
  });

  it('la API de GHL caída devuelve el rechazo normal, sin lanzar', async () => {
    const resolveKey = createGhlSigningKeyResolver({
      fetchImpl: asFetch(vi.fn(async () => Promise.reject(new Error('timeout')))),
    });
    const r = await verifyGhlRequest({
      rawBody: BODY,
      hmacSignatureHeader: sign(newPair.privateKey),
      signatureKid: NEW_KID,
      ed25519PublicKeysPem: OLD_PEM,
      resolveKey,
    });
    expect(r).toEqual({ ok: false, reason: 'signature_mismatch' });
  });
});

describe('createGhlSigningKeyResolver', () => {
  it('no llama a la red con un identificador que no tiene el formato de GHL', async () => {
    const api = keyApi({});
    const resolve = createGhlSigningKeyResolver({ fetchImpl: asFetch(api) });
    for (const kid of [undefined, '', '../../otra/ruta', 'corto', 'a'.repeat(17), 'aaaaaaaaaaaaaaa/']) {
      expect(await resolve(kid)).toBeNull();
    }
    expect(api).not.toHaveBeenCalled();
  });

  it('recuerda un identificador desconocido y vuelve a preguntar pasado un rato', async () => {
    let t = 0;
    const api = keyApi({});
    const resolve = createGhlSigningKeyResolver({ fetchImpl: asFetch(api), now: () => t });
    await resolve(NEW_KID);
    await resolve(NEW_KID);
    expect(api).toHaveBeenCalledTimes(1);
    t = 11 * 60_000;
    await resolve(NEW_KID);
    expect(api).toHaveBeenCalledTimes(2);
  });

  it('un fallo de red no se recuerda: el siguiente webhook lo reintenta', async () => {
    const api = keyApi({ [NEW_KID]: NEW_PEM });
    api.mockImplementationOnce(async () => new Response('', { status: 503 }));
    const resolve = createGhlSigningKeyResolver({ fetchImpl: asFetch(api) });
    expect(await resolve(NEW_KID)).toBeNull();
    expect(await resolve(NEW_KID)).toBe(NEW_PEM);
  });

  it('varios webhooks a la vez comparten una sola consulta', async () => {
    const api = keyApi({ [NEW_KID]: NEW_PEM });
    const resolve = createGhlSigningKeyResolver({ fetchImpl: asFetch(api) });
    const all = await Promise.all([resolve(NEW_KID), resolve(NEW_KID), resolve(NEW_KID)]);
    expect(all).toEqual([NEW_PEM, NEW_PEM, NEW_PEM]);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('tope de consultas por minuto con identificadores inventados', async () => {
    const api = keyApi({});
    const resolve = createGhlSigningKeyResolver({ fetchImpl: asFetch(api), now: () => 0 });
    for (let i = 0; i < 40; i++) await resolve(`inventado${String(i).padStart(7, '0')}`);
    expect(api).toHaveBeenCalledTimes(10);
  });
});

describe('splitPemBlocks', () => {
  it('separa bloques y respeta el valor vacío', () => {
    expect(splitPemBlocks(undefined)).toEqual([]);
    expect(splitPemBlocks('')).toEqual([]);
    expect(splitPemBlocks(`${OLD_PEM}\n${NEW_PEM}`)).toHaveLength(2);
  });
});

describe('aviso de webhooks rechazados', () => {
  function fakeSupabase(previous: Array<{ payload: unknown }> = []) {
    const inserted: Array<Record<string, unknown>> = [];
    const chain = {
      select: () => chain,
      eq: () => chain,
      gte: () => chain,
      limit: async () => ({ data: previous, error: null }),
      insert: async (row: Record<string, unknown>) => {
        inserted.push(row);
        return { error: null };
      },
    };
    return { supabase: { from: () => chain } as never, inserted };
  }

  it('avisa una sola vez, con la causa, tras varios rechazos seguidos', async () => {
    const { supabase, inserted } = fakeSupabase();
    const monitor = createWebhookRejectedMonitor({ now: () => Date.parse('2026-12-21T08:47:00Z') });
    const results: string[] = [];
    for (let i = 0; i < MIN_REJECTED + 3; i++) {
      results.push(
        await monitor.rejected({
          supabase,
          reason: 'signature_mismatch',
          resolveTenantId: async () => 7,
        }),
      );
    }
    expect(results.filter((r) => r === 'sent')).toHaveLength(1);
    expect(results.slice(0, MIN_REJECTED - 1).every((r) => r === 'counting')).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      tenant_id: 7,
      event_type: 'error_motor',
      payload: { kind: WEBHOOK_REJECTED_EVENT_KIND, reason: 'signature_mismatch' },
    });

    const email = renderAgencyEmailTemplate('error_motor', {
      tenantName: 'Tânia',
      payload: inserted[0]!.payload as Record<string, unknown>,
    });
    expect(email.subject).toContain('no recibe Instagram ni Facebook');
    expect(email.html).toContain('no reconoce su firma');
  });

  it('una firma válida en medio pone el contador a cero', async () => {
    const { supabase, inserted } = fakeSupabase();
    const monitor = createWebhookRejectedMonitor();
    for (let i = 0; i < MIN_REJECTED * 3; i++) {
      await monitor.rejected({ supabase, reason: 'x', resolveTenantId: async () => 7 });
      if (i % (MIN_REJECTED - 1) === 0) monitor.accepted();
    }
    expect(inserted).toHaveLength(0);
  });

  it('no repite si ya se avisó antes de un reinicio, ni avisa por una cuenta ajena', async () => {
    const seen = fakeSupabase([{ payload: { kind: WEBHOOK_REJECTED_EVENT_KIND } }]);
    const m1 = createWebhookRejectedMonitor();
    const other = fakeSupabase();
    const m2 = createWebhookRejectedMonitor();
    for (let i = 0; i < MIN_REJECTED + 1; i++) {
      await m1.rejected({ supabase: seen.supabase, reason: 'x', resolveTenantId: async () => 7 });
      await m2.rejected({ supabase: other.supabase, reason: 'x', resolveTenantId: async () => null });
    }
    expect(seen.inserted).toHaveLength(0);
    expect(other.inserted).toHaveLength(0);
  });
});
