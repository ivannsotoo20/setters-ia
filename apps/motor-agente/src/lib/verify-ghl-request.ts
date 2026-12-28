import { splitPemBlocks, type GhlSigningKeyResolver } from './ghl-signing-keys.js';
import {
  verifyMarketplaceWebhook,
  type VerifyMarketplaceOptions,
  type VerifyMarketplaceResult,
} from './webhook-verify-marketplace.js';

export type VerifyGhlRequestOptions = Omit<VerifyMarketplaceOptions, 'ed25519PublicKeyPem'> & {
  /** `GHL_WEBHOOK_ED25519_PUBLIC_KEY_PEM`: uno o varios PEM seguidos. */
  ed25519PublicKeysPem?: string;
  /** Header `x-ghl-signature-kid`: qué clave firmó este webhook. */
  signatureKid?: string | undefined;
  resolveKey: GhlSigningKeyResolver;
};

export type VerifyGhlRequestResult = VerifyMarketplaceResult & {
  /** `kid`: validó la clave pedida a GHL, no la del entorno. */
  keySource?: 'env' | 'kid';
};

/**
 * Verificación completa de un webhook de GHL: primero con las claves del
 * entorno (sin red) y, si ninguna vale, con la que GHL publica para el
 * identificador que trae el propio webhook.
 */
export async function verifyGhlRequest(
  opts: VerifyGhlRequestOptions,
): Promise<VerifyGhlRequestResult> {
  const { ed25519PublicKeysPem, signatureKid, resolveKey, ...rest } = opts;

  const envKeys = splitPemBlocks(ed25519PublicKeysPem);
  let result: VerifyMarketplaceResult = verifyMarketplaceWebhook({
    ...rest,
    ed25519PublicKeyPem: envKeys[0],
  });
  for (const pem of envKeys.slice(1)) {
    if (result.ok) break;
    const next = verifyMarketplaceWebhook({ ...rest, ed25519PublicKeyPem: pem });
    if (next.ok) result = next;
  }
  if (result.ok) return { ...result, keySource: 'env' };

  const fetched = await resolveKey(signatureKid);
  if (!fetched) return result;
  const byKid = verifyMarketplaceWebhook({ ...rest, ed25519PublicKeyPem: fetched });
  return byKid.ok ? { ...byKid, keySource: 'kid' } : result;
}
