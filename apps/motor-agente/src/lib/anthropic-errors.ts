/**
 * Errores de Anthropic que conviene reconocer por su nombre (2026-12-09).
 *
 * "Sin saldo" es especial por dos razones. No cuesta nada: Anthropic rechaza la
 * llamada antes de generar, así que reintentarla es gratis. Y no se arregla
 * reintentando: se arregla recargando. Por eso tiene su propio aviso
 * (`services/no-credit-alert.ts`) y su propio reintento cuando vuelve el saldo
 * (`services/turn-recovery.ts`), en vez de tratarse como un fallo cualquiera.
 *
 * El texto que devuelve la API (400 invalid_request_error):
 *   "Your credit balance is too low to access the Anthropic API. Please go to
 *    Plans & Billing to upgrade or purchase credits."
 */
const NO_CREDIT_RE = /credit balance is too low|purchase credits/i;

export function isAnthropicNoCreditError(error: unknown): boolean {
  if (error == null) return false;
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : typeof (error as { message?: unknown }).message === 'string'
          ? String((error as { message: string }).message)
          : '';
  return NO_CREDIT_RE.test(message);
}
