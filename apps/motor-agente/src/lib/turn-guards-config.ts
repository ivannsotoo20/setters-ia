/**
 * Lo que el motor le pasa al pipeline para V24 (criterio de zona) y V25
 * (identidad). Ver `packages/agent-pipeline/src/turn-guards.ts`.
 *
 *  - V24 no lleva configuración propia: existe con `zone_allowlist`.
 *  - V25 se enciende con la respuesta de la entrenadora en
 *    `tenant_configs.lead_qualification.identity_reply`:
 *      { "trainer_name": "Tania", "es": ["Sí, soy la asistenta virtual…", "…"], "pt": […] }
 *    La primera burbuja empieza por el sí; a «eres Tania?» el motor lo cambia por el no.
 */
import type { IdentityReply, PipelineInput } from '@fyzon/agent-pipeline';
import { countryNameVariants } from './zone-config.js';
import { zoneCloseAllowedUrls, type ZonePolicy } from './zone-policy.js';

/** Las regiones cuentan como un sitio más de la lista. */
const REGIONS: ReadonlyArray<readonly string[]> = [
  ['europa', 'europe'],
  ['latinoamerica', 'america latina', 'hispanoamerica', 'sudamerica', 'suramerica', 'latin america', 'south america'],
  ['norteamerica', 'america del norte', 'north america'],
  ['oceania'],
];

export function buildZoneGuard(policy: ZonePolicy | null): PipelineInput['zoneGuard'] {
  if (!policy?.allowlist) return undefined;
  const isos = [...policy.allowlist.always, ...policy.allowlist.filtered];
  const allowedUrls = zoneCloseAllowedUrls(policy);
  return {
    places: [...isos.map((iso) => countryNameVariants(iso)).filter((names) => names.length > 0), ...REGIONS],
    rejectTerms: policy.countryRejectTerms,
    allowedUrls: allowedUrls.length > 0 ? allowedUrls : null,
    closeParts: policy.closeParts ?? null,
  };
}

const LANGUAGES = ['es', 'pt', 'en', 'fr'] as const;
const MAX_BUBBLES = 3;

function bubbles(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
    .map((b) => b.trim())
    .slice(0, MAX_BUBBLES);
}

export function parseIdentityReply(leadQualification: unknown): PipelineInput['identity'] {
  if (!leadQualification || typeof leadQualification !== 'object' || Array.isArray(leadQualification)) return undefined;
  const raw = (leadQualification as Record<string, unknown>).identity_reply;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const cfg = raw as Record<string, unknown>;
  const es = bubbles(cfg.es);
  // Sin castellano no hay respaldo, y una respuesta que no diga lo que es no sirve.
  if (es.length === 0 || !/asistent[ea] virtual/i.test(es.join(' '))) return undefined;
  const reply: IdentityReply = { es };
  for (const lang of LANGUAGES) {
    const parts = bubbles(cfg[lang]);
    if (lang !== 'es' && parts.length > 0) reply[lang] = parts;
  }
  const name = cfg.trainer_name;
  return { reply, trainerName: typeof name === 'string' && name.trim() ? name.trim() : null };
}
