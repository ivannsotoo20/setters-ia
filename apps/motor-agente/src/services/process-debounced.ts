import type Anthropic from '@anthropic-ai/sdk';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  runPipeline,
  loadConversationHistory,
  asksForCountry,
  closeAlreadySent,
  CallGateError,
  CALL_GATE_ERROR_PREFIX,
  ZoneCloseError,
  ZONE_CLOSE_ERROR_PREFIX,
  ZoneLeakError,
  ZONE_LEAK_ERROR_PREFIX,
} from '@fyzon/agent-pipeline';
import { buildZoneGuard, parseIdentityReply } from '../lib/turn-guards-config.js';
import { env } from '../config/env.js';
import { isAiPausedFromDb } from '../lib/ai-pause.js';
import { getAnthropicForTenant } from '../lib/anthropic.js';
import { isTenantAiEnabled } from '../lib/ai-enabled.js';
import { enrichMediaMessages, type EnrichMediaResult } from './enrich-media-messages.js';
import {
  computeScheduledTimes,
  insertScheduledParts,
  loadTypingConfig,
} from './scheduler.js';
import {
  classifyPipelineError,
  completePipelineRun,
  failPipelineRun,
  startPipelineRun,
} from './pipeline-runs.js';
import { enqueueNotification } from './notify-trainer.js';
import { applySystemLabels } from './labels/index.js';
import { loadAvailableSlots, type AvailableSlot, type ChannelKind } from './load-available-slots.js';
import { loadGhlClientByTenant } from '../lib/load-ghl-client.js';
import { bookAppointmentFromSlot } from './book-appointment-from-slot.js';
import { timezoneToLabel } from '../lib/timezone-label.js';
import { inferTimezoneFromPhone } from '../lib/phone-to-timezone.js';
import { buildPhaseFocusInstruction, parseCoachOwnsPhases } from '../lib/phase-focus.js';
import { detectAddressing, buildMirrorLeadDirective } from '../lib/detect-addressing.js';
import {
  buildLeadLanguageDirective,
  decideLanguageTurn,
  outputInDisallowedLanguage,
  parseLanguagePolicy,
  resolveLeadLanguage,
  resolveSpokenLeadLanguage,
  spokenLanguageNameEs,
  unsupportedLanguageParts,
  type SpokenLanguage,
} from '../lib/lead-language.js';
import { literalPipelineOutput, pauseAndNotifyTrainer, scheduleLiteralTurn } from './literal-turn.js';
import {
  buildConfusionDirective,
  buildCountryInZoneDirective,
  buildRepeatedOpenerDirective,
  countryAnsweredInZone,
  detectConfusion,
  detectRepeatedOpener,
  dropRepeatedBubbles,
  isFarewellAcknowledgement,
  parseConfusionMovesOn,
  parseDropRepeatedBubbles,
} from '../lib/turn-context.js';
import {
  bookingLinkAlreadySent,
  buildNoAppointmentDirective,
  claimsBookingConfirmed,
  findRegisteredAppointment,
  parseBookingConfirmationConfig,
  signalsBooked,
  splitParagraphs,
} from './booking-confirmation.js';
import { zoneCloseAllowedUrls } from '../lib/zone-policy.js';
import { collapseRepeatedPunctuation, normalizePartsPunctuation } from '@fyzon/shared-validator';
import {
  buildLeadOriginDirective,
  combineSystemDirectives,
  extractFormAnswers,
  mapConversationSourceToOrigin,
} from '../lib/lead-origin.js';
import {
  countryAnswersOf,
  evaluateZone,
  isZoneRejectVerdict,
  loadLeadQualification,
  parseZonePolicy,
  zoneExploreTurnsLeft,
} from '../lib/zone-policy.js';
import { buildCallGate, renderCallGateBlock } from '../lib/call-gate.js';
import { buildCountryAsk, renderCountryAskBlock } from '../lib/country-ask.js';
import { buildPriceGate, parseAllowedPriceText } from '../lib/price-policy.js';
import { pickResidenceAnswer } from './lead-qualifier.js';

/**
 * Qué respuesta del formulario es la de residencia, para la excepción D1 de la
 * zona. `pickResidenceAnswer` descarta las respuestas con forma de teléfono (el
 * campo del WhatsApp de Tally también habla de "tu país").
 */
const RESIDENCE_LABEL = /vives|pa[ií]s|residencia|resides/i;
import { tenantHasLinkedCalendar } from '../lib/linked-calendar.js';
import { enforceConversationTurnCap } from './spend-guard.js';
import { isSupersedableTurn } from './supersede-ai-turn.js';
import type { NotificationEventType } from '../lib/email-templates.js';

type AudioLanguage = 'es' | 'en' | 'auto';

export interface ProcessDebouncedDeps {
  supabase: SupabaseClient;
  /**
   * Cliente Anthropic. Opcional: si no se pasa, se resuelve por tenant una vez
   * cargada la conversación (clave propia del entrenador si la tiene).
   */
  anthropic?: Anthropic;
  /**
   * 2026-11-19 — ¿La conversación volvió a la cola del debounce mientras se
   * generaba este turno? (la persona escribió otra vez). El cron pasa la
   * comprobación contra Redis; sin ella (tests, scripts) el turno sale siempre.
   * Ver `services/supersede-ai-turn.ts`.
   */
  isRequeued?: (conversationId: number) => Promise<boolean>;
}

export interface ProcessDebouncedResult {
  conversationId: number;
  scheduleIds: number[];
  parts: string[];
  totalCostUsd: number;
  totalLatencyMs: number;
  pipelineStatus: string;
  phase: number;
  /** UUID del pipeline_run row asociado (Hardening 1.3). */
  correlationId?: string;
  /** True si nada que procesar (mensaje vacío o solo del bot). */
  skipped?: boolean;
  reason?: string;
}

/**
 * Carga la conversación + historial + integration_account, ejecuta el pipeline
 * 3-LLM y programa las partes resultantes en `message_schedules`.
 *
 * Diseño:
 *  - El "userMessage" del pipeline es la concatenación de TODOS los mensajes
 *    inbound del lead desde el último mensaje del bot (o desde el inicio si no
 *    hay outbound previo). Los unimos por `\n` para preservar contexto.
 *  - El historial son los mensajes anteriores a esos inbounds (lo que ya está
 *    "consolidado" en la conversación).
 */
export async function processDebounced(
  deps: ProcessDebouncedDeps,
  conversationId: number,
): Promise<ProcessDebouncedResult> {
  const { supabase } = deps;

  // 1. Cargar conversación + tenant
  const { data: conv, error: convErr } = await supabase
    .from('conversations')
    .select(
      'id, tenant_id, lead_id, channel_id, phase_number, state, ai_paused_until, conversation_source, direction, custom_fields',
    )
    .eq('id', conversationId)
    .maybeSingle();
  if (convErr) throw new Error(`processDebounced: ${convErr.message}`);
  if (!conv) throw new Error(`processDebounced: conversation ${conversationId} not found`);
  const tenantId = Number(conv.tenant_id);
  const channelId = Number(conv.channel_id);
  const currentPhase = Number(conv.phase_number) || 1;

  // El cliente Anthropic se resuelve AQUI, no en el caller: es el primer punto
  // donde se sabe de quien es la conversacion. Si el entrenador trajo su clave,
  // el consumo va a su cuenta; si no, a la de la plataforma. El caller puede
  // seguir pasando uno en `deps` (tests, scripts), y entonces manda ese.
  const anthropic =
    deps.anthropic ?? ((await getAnthropicForTenant(supabase, tenantId)) as unknown as Anthropic);

  // 1.5. Gate: si IA está pausada (humano se hizo cargo via OutboundMessage GHL
  // sin ZWSP, pausa manual desde panel, o gate `ghl_inbound_mode=classified_only`
  // por conversación sin source clasificada), no ejecutar pipeline.
  //
  // Bug fix (2026-05-12): usar `isAiPausedFromDb` que maneja correctamente el
  // string literal `'infinity'` que PostgreSQL devuelve. Antes `new Date('infinity')`
  // daba Invalid Date (NaN) → la pausa se ignoraba silenciosamente → IA seguía
  // respondiendo aunque conversaciones tuvieran ai_paused_until='infinity'.
  const rawPausedUntil = (conv.ai_paused_until as string | null | undefined) ?? null;
  if (isAiPausedFromDb(rawPausedUntil)) {
    return {
      conversationId,
      scheduleIds: [],
      parts: [],
      totalCostUsd: 0,
      totalLatencyMs: 0,
      pipelineStatus: 'skipped',
      phase: currentPhase,
      skipped: true,
      reason: `IA pausada (ai_paused_until=${rawPausedUntil}) — humano se hizo cargo o conv sin source clasificada`,
    };
  }

  // 1.6. Interruptor global del entrenador (migration 074). Se comprueba DESPUÉS
  // de la pausa por conversación porque es más barato salir por ahí, y ANTES de
  // cargar nada más porque apagar significa apagar.
  //
  // Ojo con la semántica: apagado NO es desconectado. El mensaje del lead ya se
  // guardó al entrar por el webhook, así que la conversación aparece completa en
  // el panel. Lo único que no pasa es que el setter conteste. Al reencender no se
  // ha perdido ningún lead.
  if (!(await isTenantAiEnabled(supabase, tenantId))) {
    return {
      conversationId,
      scheduleIds: [],
      parts: [],
      totalCostUsd: 0,
      totalLatencyMs: 0,
      pipelineStatus: 'skipped',
      phase: currentPhase,
      skipped: true,
      reason: 'interruptor global apagado (tenant_configs.ai_enabled=false)',
    };
  }

  // 1.7. Freno por conversación (2026-11-12, `services/spend-guard.ts`): pasado
  // el tope de turnos en 24 h, la IA se pausa en esta conversación y se avisa a
  // los admins. Cubre los bucles en los que cada turno sale bien (un contestador
  // automático al otro lado), que el tope de reintentos no ve.
  const turnCap = await enforceConversationTurnCap({
    supabase,
    tenantId,
    conversationId,
    maxTurns: env.CONVERSATION_MAX_AI_TURNS_24H,
  });
  if (turnCap.capped) {
    return {
      conversationId,
      scheduleIds: [],
      parts: [],
      totalCostUsd: 0,
      totalLatencyMs: 0,
      pipelineStatus: 'skipped',
      phase: currentPhase,
      skipped: true,
      reason: `tope de ${env.CONVERSATION_MAX_AI_TURNS_24H} turnos en 24 h (${turnCap.turns}): IA pausada en esta conversación y aviso a los admins`,
    };
  }

  // 2. Cargar lead (para subscriber_id externo, requerido por el outbound luego).
  //    Hito 11 — incluye `timezone` IANA (puede ser NULL si no se infirió aún).
  const { data: lead, error: leadErr } = await supabase
    .from('leads')
    .select('id, external_id, first_name, last_name, phone, email, timezone')
    .eq('id', Number(conv.lead_id))
    .maybeSingle();
  if (leadErr) throw new Error(`processDebounced: lead lookup ${leadErr.message}`);
  if (!lead) throw new Error(`processDebounced: lead ${conv.lead_id} not found`);

  // 2.4. Hito 11 — Backfill perezoso de `leads.timezone` si está NULL y hay phone.
  //      Si la inferencia da algo, persistimos para que la próxima vez no recalcule.
  //      Best-effort: si UPDATE falla, seguimos con el valor in-memory.
  let leadTimezone: string | null = (lead.timezone as string | null | undefined) ?? null;
  if (!leadTimezone && lead.phone) {
    const inferred = inferTimezoneFromPhone(lead.phone as string);
    if (inferred) {
      leadTimezone = inferred;
      try {
        await supabase
          .from('leads')
          .update({ timezone: inferred })
          .eq('id', Number(lead.id))
          .is('timezone', null);
      } catch (err) {
        console.warn(
          `[process-debounced] backfill leads.timezone failed conv=${conversationId}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  // 2.5. (Bloque C.5: removido) — el sync con GHL ya no se hace desde aquí.
  //      Cuando el lead viene via /webhook/ghl, los IDs (ghl_contact_id,
  //      ghl_conversation_id) se persisten directamente en routeGhlInbound.
  //      Cuando el motor envía una respuesta, GhlChannelAdapter publica via
  //      API GHL — no hay replicación posterior. Las columnas ghl_* en
  //      conversations se siguen poblando por el webhook receiver.

  // 3. Cargar integration_account ACTIVA del canal de esta conversación
  const { data: ia, error: iaErr } = await supabase
    .from('integration_accounts')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('channel_id', channelId)
    .eq('is_active', true)
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (iaErr) throw new Error(`processDebounced: integration_account ${iaErr.message}`);
  if (!ia) {
    return {
      conversationId,
      scheduleIds: [],
      parts: [],
      totalCostUsd: 0,
      totalLatencyMs: 0,
      pipelineStatus: 'skipped',
      phase: currentPhase,
      skipped: true,
      reason: 'no integration_account active for channel',
    };
  }

  // 3.5. Cargar canal para conocer channel_type. El valor crudo de BD es el
  //      enum `channel_type` (whatsapp / instagram_dm / facebook_messenger),
  //      pero el Validator V0-V16 y otros consumers esperan el alias corto
  //      (whatsapp / instagram / facebook). Mantenemos ambos.
  const { data: channel, error: channelErr } = await supabase
    .from('channels')
    .select('channel_type')
    .eq('id', channelId)
    .maybeSingle();
  if (channelErr) throw new Error(`processDebounced: channel lookup ${channelErr.message}`);
  const channelTypeDb = (channel?.channel_type as ChannelKind | undefined) ?? 'whatsapp';
  const channelType: 'whatsapp' | 'instagram' | 'facebook' =
    channelTypeDb === 'instagram_dm'
      ? 'instagram'
      : channelTypeDb === 'facebook_messenger'
        ? 'facebook'
        : 'whatsapp';

  // 3.7. Bloque D — enriquecimiento multimodal: si hay rows del lead con
  //      `media_url` pero `content=NULL`, transcribir audios (Groq Whisper) y
  //      describir imágenes (Claude vision) ANTES de cargar historial. Tras
  //      esto, los rows quedan con `content` poblado y entran al pipeline
  //      como texto normal. Best-effort: si falla, persiste placeholder y
  //      el pipeline sigue.
  const audioLanguage = await loadAudioLanguage(supabase, tenantId);
  const mediaResult = await enrichMediaMessages({
    supabase,
    anthropic,
    tenantId,
    conversationId,
    audioLanguage,
    groqApiKey: env.GROQ_API_KEY,
    groqApiBase: env.GROQ_API_BASE,
    groqAudioModel: env.GROQ_AUDIO_MODEL,
  });

  // 4. Cargar historial completo
  const allHistory = await loadConversationHistory(supabase, conversationId, { limit: 60 });
  if (allHistory.length === 0) {
    return {
      conversationId,
      scheduleIds: [],
      parts: [],
      totalCostUsd: 0,
      totalLatencyMs: 0,
      pipelineStatus: 'skipped',
      phase: currentPhase,
      skipped: true,
      reason: 'no messages in conversation',
    };
  }

  // 5. Separar: bloque inbound más reciente del lead vs historial previo.
  //    Encontramos el último mensaje del bot; todo lo que viene después es
  //    "el bloque del lead que dispara este turno".
  let lastAssistantIdx = -1;
  for (let i = allHistory.length - 1; i >= 0; i--) {
    if (allHistory[i]!.role === 'assistant') {
      lastAssistantIdx = i;
      break;
    }
  }
  const recentLeadMessages = allHistory.slice(lastAssistantIdx + 1).filter((m) => m.role === 'user');
  if (recentLeadMessages.length === 0) {
    // Solo hay mensajes del bot tras el último del lead → nada que procesar.
    return {
      conversationId,
      scheduleIds: [],
      parts: [],
      totalCostUsd: 0,
      totalLatencyMs: 0,
      pipelineStatus: 'skipped',
      phase: currentPhase,
      skipped: true,
      reason: 'no new lead messages since last assistant turn',
    };
  }
  const userMessage = recentLeadMessages.map((m) => m.content).join('\n');
  const historyForPipeline = allHistory.slice(0, lastAssistantIdx + 1);

  // 6. Abrir pipeline_run (Hardening 1.3 — observabilidad).
  //    INSERT inicial con outcome='in_progress'; UPDATE al final con métricas.
  //    Si Supabase falla aquí, run.id=0 y los UPDATE/fail siguientes son no-ops.
  const startedAtMs = Date.now();
  const run = await startPipelineRun(supabase, { tenantId, conversationId });

  // Bug fix 2026-05-25 — Finally guard. Antes este flow tenía SOLO un try/catch
  // alrededor de runPipeline; cualquier throw POST-runPipeline (p.ej. CHECK
  // violation en insertScheduledParts) propagaba al cron sin llamar
  // failPipelineRun → pipeline_runs quedaban 'in_progress' eternamente. El
  // root cause original ya está arreglado (migration 070), pero este guard
  // defensivo asegura que cualquier futuro throw post-runPipeline marque el
  // run como failed antes de propagar.
  let runResolved = false;

  try {
  // 7. Ejecutar pipeline 3-LLM
  // NOTA: coachSummary y emojisWhitelist se dejan a undefined/null para que
  // sean derivados del coach del tenant cuando exista la pieza que los extrae
  // del prompt_blocks (TODO post-Hito 9). Hoy el Judge funciona con sus
  // guardrails universales y el Validator usa defaults seguros sin whitelist.
  // Hito 11 — Configuración de agendado del trainer (schedulingMode + timezone).
  // `schedulingMode === null` (no elegido) → fallback conservador a 'link'.
  // Para compat con tenants Hito 10.6 que tenían `useApiBooking=true` antes del
  // schedulingMode, lo respetamos como hint si schedulingMode sigue null.
  const schedulingConfig = await loadSchedulingConfig(supabase, tenantId);
  const effectiveMode: 'direct' | 'link' =
    schedulingConfig.schedulingMode ??
    (schedulingConfig.useApiBookingLegacy ? 'direct' : 'link');
  const trainerTimezone = schedulingConfig.trainerTimezone ?? 'Europe/Madrid';

  // Hito 10 + Hito 11 — Construir URL trackable del calendario default antes del
  // pipeline. La resolución del calendar es jerárquica por canal (channel_kind
  // específico → fallback any). Si no hay calendar vinculado o falla, composer
  // cae al closingResourceUrl legacy.
  let trackedCalendarUrl: string | null = null;
  try {
    const { getTrackedCalendarUrl } = await import('./tracked-calendar-url.js');
    trackedCalendarUrl = await getTrackedCalendarUrl({
      supabase,
      tenantId,
      leadId: Number(lead.id),
      channelKind: channelTypeDb,
    });
  } catch (err) {
    console.warn(
      'processDebounced: getTrackedCalendarUrl failed (non-fatal):',
      err instanceof Error ? err.message : String(err),
    );
  }

  // Hito 10.6 + Hito 11 — Cargar slots disponibles SOLO si el trainer eligió
  // 'direct'. En modo 'link' (o no elegido) el setter cae a Modo B con
  // {{tracked_calendar_url}}. Slots se renderizan en hora del LEAD; la API
  // GHL recibe la timezone del trainer para calcular su disponibilidad real.
  let availableSlots: AvailableSlot[] | null = null;
  let ghlClient: Awaited<ReturnType<typeof loadGhlClientByTenant>> = null;
  if (effectiveMode === 'direct') {
    ghlClient = await loadGhlClientByTenant(supabase, tenantId);
    if (ghlClient) {
      try {
        availableSlots = await loadAvailableSlots({
          supabase,
          ghlClient,
          tenantId,
          trainerTimezone,
          leadTimezone,
          channelKind: channelTypeDb,
        });
      } catch (err) {
        console.warn(
          'processDebounced: loadAvailableSlots failed (non-fatal):',
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  // Hito 10.6.1 — Pasar fecha actual + estado contacto del lead al composer.
  // El LLM las usa en fase_6_v4 para (a) no decir "mañana" sin verificar y
  // (b) pedir email/nombre al lead antes de proponer slots.
  const currentDateIso = new Date().toISOString().slice(0, 10);
  const leadContact = {
    firstName: ((lead.first_name as string | null | undefined) ?? null) || null,
    email: ((lead.email as string | null | undefined) ?? null) || null,
  };

  // Hito 11 — Etiquetas humanas de timezone para los placeholders del prompt.
  // Si lead no tiene timezone inferible → cae a la del trainer (mismo huso).
  const leadTimezoneLabel = timezoneToLabel(leadTimezone ?? trainerTimezone);
  const trainerTimezoneLabel = timezoneToLabel(trainerTimezone);

  // Hito 12.1 — Tratamiento al lead.
  // - 'tu'/'usted': pasar expectedAddressing al validatorCtx para que V18 valide.
  // - 'mirror_lead': detectar el tratamiento del ÚLTIMO mensaje del lead y
  //   construir directiva markdown que se inyecta al system prompt como
  //   extraSystemSuffix (OUT of cache). V18 NO se aplica (expectedAddressing undefined).
  const addressingMode = schedulingConfig.addressingMode;
  let expectedAddressing: 'tu' | 'usted' | undefined;
  let addressingDirective: string | null = null;
  if (addressingMode === 'tu' || addressingMode === 'usted') {
    expectedAddressing = addressingMode;
  } else {
    // mirror_lead: detectar del último mensaje del lead.
    const detected = detectAddressing(userMessage);
    addressingDirective = buildMirrorLeadDirective(detected);
  }
  // 2026-11-04 — Idioma de la persona (Tania: la IA sigue en el idioma en que le
  // escriben; hace la videollamada en castellano, portugués, inglés y francés).
  // Directiva por turno, fuera de caché, como la de tratamiento.
  const leadLanguage = resolveLeadLanguage(historyForPipeline, userMessage);
  const languageDirective = buildLeadLanguageDirective(leadLanguage);
  if (leadLanguage !== 'es') {
    console.log(`[lang] conv=${conversationId} lead_language=${leadLanguage}`);
  }

  // Procedencia de la lead → directiva runtime (origen + canal + respuestas del
  // formulario). Nada de esto llegaba antes al prompt: `conversation_source`
  // solo alimentaba `computeAutoPromotedPhase` (más abajo), el composer no tenía
  // noción de canal, y las respuestas del formulario se descartaban en el
  // endpoint. Resultado: el setter abría igual en un DM de Instagram que en
  // WhatsApp, y repreguntaba lo que la persona acababa de escribir en el Tally.
  //
  // Va junto a la directiva de tratamiento en el MISMO `extraSystemSuffix`
  // (el composer solo acepta un string) — de ahí `combineSystemDirectives`.
  //
  // 2026-09-12: el origen se deriva también de `direction` (quién escribió el
  // primer mensaje). `conversation_source='inbound'` con `direction='outbound'`
  // es la automatización de la entrenadora contestando a una palabra clave, no
  // la persona escribiendo por iniciativa propia.
  const formAnswers = extractFormAnswers(conv.custom_fields);
  const leadOrigin = mapConversationSourceToOrigin(
    conv.conversation_source as string | null | undefined,
    {
      direction: (conv.direction as string | null | undefined) ?? null,
      hasFormAnswers: formAnswers != null && Object.keys(formAnswers).length > 0,
    },
  );
  // Zona geográfica (2026-09-12): país del teléfono y países nombrados en el
  // chat, contra la política del tenant (tenant_configs.lead_qualification).
  // Es un HECHO que se declara al setter; el literal del cierre lo pone el coach.
  // Cuando el prefijo dice que no cualifica, V20 impide además que salga un
  // enlace, y desde 2026-09-26 la focal de cierre y V21 obligan a que el turno
  // cierre (ver `currentPhaseFocus` más abajo).
  const leadQualification = await loadLeadQualification(supabase, tenantId);
  const zonePolicy = parseZonePolicy(leadQualification);

  // 2026-11-19 — Idiomas que atiende la entrenadora (`lead_qualification.languages`,
  // ver lib/lead-language.ts). Va antes que la zona: a quien escribe en un idioma
  // que ella no atiende se le dice primero en cuáles puede seguir. El texto lo
  // manda el motor tal cual; si sigue en ese idioma después del aviso, la IA se
  // pausa y se avisa a la entrenadora. Sin la clave, nada cambia.
  const languagePolicy = parseLanguagePolicy(leadQualification);
  const spokenLanguage = languagePolicy
    ? resolveSpokenLeadLanguage(historyForPipeline, userMessage)
    : leadLanguage;
  const languageTurn = decideLanguageTurn({
    policy: languagePolicy,
    spokenLanguage,
    history: historyForPipeline,
  });
  if (languagePolicy && languageTurn !== 'ok') {
    const leadRef = {
      id: Number(lead.id),
      firstName: (lead.first_name as string | null | undefined) ?? null,
      phone: (lead.phone as string | null | undefined) ?? null,
    };
    if (languageTurn === 'notice') {
      const parts = unsupportedLanguageParts(languagePolicy);
      const ids = await scheduleLiteralTurn({
        supabase,
        tenantId,
        conversationId,
        integrationAccountId: Number(ia.id),
        parts,
      });
      await completePipelineRun(supabase, {
        id: run.id,
        output: literalPipelineOutput(parts, 'active', currentPhase),
        startedAtMs,
        multimodal: mediaResult,
      });
      runResolved = true;
      console.log(
        `[lang] conv=${conversationId} lead_language=${spokenLanguage} no atendido: aviso de idiomas (literal del motor)`,
      );
      return {
        conversationId,
        scheduleIds: ids,
        parts,
        totalCostUsd: mediaResult.costUsd,
        totalLatencyMs: Date.now() - startedAtMs,
        pipelineStatus: 'active',
        phase: currentPhase,
        correlationId: run.correlationId,
        reason: `idioma no atendido (${spokenLanguage}): aviso de idiomas`,
      };
    }
    await pauseAndNotifyTrainer({
      supabase,
      tenantId,
      conversationId,
      lead: leadRef,
      channelType,
      correlationId: run.correlationId,
      cause: unsupportedLanguageHandoffCause(spokenLanguage),
      logTag: '[lang]',
    });
    await completePipelineRun(supabase, {
      id: run.id,
      output: literalPipelineOutput([], 'handoff', currentPhase),
      startedAtMs,
      multimodal: mediaResult,
    });
    runResolved = true;
    console.warn(
      `[lang] conv=${conversationId} sigue en ${spokenLanguage} tras el aviso de idiomas → IA pausada + aviso a la entrenadora`,
    );
    return {
      conversationId,
      scheduleIds: [],
      parts: [],
      totalCostUsd: mediaResult.costUsd,
      totalLatencyMs: Date.now() - startedAtMs,
      pipelineStatus: 'handoff',
      phase: currentPhase,
      correlationId: run.correlationId,
      skipped: true,
      reason: `idioma no atendido (${spokenLanguage}) tras el aviso: IA pausada y aviso a la entrenadora`,
    };
  }
  // 2026-11-19 — Reserva solo con la cita REAL (`lead_qualification.booking_confirmation`,
  // ver services/booking-confirmation.ts). Si dice que ya ha reservado y aún no
  // consta, se consulta el calendario ahora; si aparece, el applier ya la pasó a
  // F7, pausó la IA y mandó la confirmación con fecha, hora y zona, y este turno
  // no contesta aparte. Si no aparece, el modelo lo sabe y no puede darla por hecha.
  const bookingCfg = parseBookingConfirmationConfig(leadQualification);
  let bookingDirective: string | null = null;
  let guardBookingClaim = false;
  if (bookingCfg) {
    const linkSent = bookingLinkAlreadySent(historyForPipeline);
    const saysBooked = signalsBooked(userMessage);
    const apptArgs = { tenantId, conversationId, leadId: Number(lead.id) };
    let registered = await findRegisteredAppointment(supabase, apptArgs);
    if (!registered && linkSent && saysBooked) {
      try {
        const { syncCalendarAppointments } = await import('./calendar-sync.js');
        await syncCalendarAppointments({ supabase, log: BOOKING_SYNC_LOG, tenantId });
      } catch (err) {
        console.warn(
          `[booking] conv=${conversationId} consulta al calendario falló (no fatal): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      registered = await findRegisteredAppointment(supabase, apptArgs);
      if (registered) {
        await completePipelineRun(supabase, {
          id: run.id,
          output: literalPipelineOutput([], 'handoff', currentPhase),
          startedAtMs,
          multimodal: mediaResult,
        });
        runResolved = true;
        console.log(
          `[booking] conv=${conversationId} dice que ha reservado y el calendario la tiene: la confirmación la manda el motor`,
        );
        return {
          conversationId,
          scheduleIds: [],
          parts: [],
          totalCostUsd: mediaResult.costUsd,
          totalLatencyMs: Date.now() - startedAtMs,
          pipelineStatus: 'handoff',
          phase: currentPhase,
          correlationId: run.correlationId,
          skipped: true,
          reason: 'cita registrada en el calendario: confirmación con fecha, hora y zona enviada por el motor',
        };
      }
    }
    if (!registered && (linkSent || saysBooked)) {
      bookingDirective = buildNoAppointmentDirective(bookingCfg);
      guardBookingClaim = true;
      if (saysBooked) {
        console.log(`[booking] conv=${conversationId} dice que ha reservado y el calendario aún no la tiene`);
      }
    }
  }

  // D1 (2026-09-26): la residencia que declaró en el formulario decide la
  // excepción "prefijo de fuera, vive en zona" sin depender del modelo.
  const declaredResidence = formAnswers
    ? pickResidenceAnswer(formAnswers, RESIDENCE_LABEL, null)?.value ?? null
    : null;
  const zoneVerdictAt = (history: ReadonlyArray<{ role: string; content: string }>) =>
    evaluateZone({
      phone: (lead.phone as string | null | undefined) ?? null,
      leadMessages: history.filter((m) => m.role === 'user').map((m) => m.content),
      // 2026-10-21: lo que contestó a nuestra pregunta del país es su residencia.
      countryAnswers: countryAnswersOf(history, asksForCountry),
      policy: zonePolicy,
      declaredResidence,
    });
  const zoneVerdict = zoneVerdictAt(allHistory);
  // 2026-11-19 — Contexto por turno (lib/turn-context.ts): la apertura de la
  // automatización repetida dentro de una conversación ya abierta, y el país ya
  // contestado con un sitio de la zona (Ceuta), para que no lo vuelva a preguntar.
  const repeatedOpenerDirective = buildRepeatedOpenerDirective(
    await detectRepeatedOpener(supabase, conversationId),
  );
  const countryInZoneDirective =
    zoneVerdict.kind === 'clear'
      ? buildCountryInZoneDirective(
          countryAnsweredInZone(countryAnswersOf(allHistory, asksForCountry), zonePolicy?.allowlist),
        )
      : null;
  // `zoneRejected` enciende V20 (ningún enlace) en los dos modos; el modo dice si
  // el turno cierra o pasa a la entrenadora (V21 y la focal).
  const zoneHandoff = zoneVerdict.kind === 'prefix_out_residence_in';
  const zoneRejected = isZoneRejectVerdict(zoneVerdict) || zoneHandoff;
  if (zoneVerdict.kind !== 'clear' && zoneVerdict.kind !== 'in_zone_by_prefix') {
    console.log(
      `[zone] conv=${conversationId} verdict=${zoneVerdict.kind} ` +
        (zoneVerdict.kind === 'mention' || zoneVerdict.kind === 'reject_by_declaration'
          ? `term=${zoneVerdict.term}`
          : `country=${zoneVerdict.country.iso}`),
    );
  }
  // Cerrojo de la videollamada (2026-10-07, V22): sin país de zona y sin el
  // tiempo de dolor mínimo declarados por el setter, no sale una propuesta ni el
  // enlace. Con la zona rechazada no hace falta: V20 y V21 ya obligan al cierre.
  const callGate = zoneRejected ? undefined : buildCallGate({ leadQualification, zoneVerdict });
  // País a tiempo (2026-10-20, V23): en Instagram o Messenger, desde el turno 2
  // de la IA, si aún no se sabe ni se ha preguntado, este turno lo pregunta.
  const countryAsk = zoneRejected
    ? undefined
    : buildCountryAsk({ leadQualification, channel: channelTypeDb, zoneVerdict, history: historyForPipeline, leadLanguage });
  if (countryAsk) {
    console.log(`[country-ask] conv=${conversationId} turn=${countryAsk.turn}`);
  }
  const residenceException = zonePolicy?.residenceOverridesPrefix === true;
  // D1 (2026-10-21): cierres de zona con recurso. El cierre puede llevar su vídeo.
  // D5 (2026-11-04): con `zone_close_mode='free'` el cierre lo redacta el modelo con los
  // vídeos permitidos y el motor valida; sin él, la variante literal (D1).
  const zoneFreeClose =
    zonePolicy?.closeMode === 'free' && zonePolicy.closeParts
      ? { allowedUrls: zoneCloseAllowedUrls(zonePolicy), maxUrls: zonePolicy.closeMaxUrls ?? 2 }
      : null;
  const closeWithResource = (zonePolicy?.closeVariants?.length ?? 0) > 0 || zoneFreeClose != null;
  // Margen antes del cierre (2026-10-21, Tania): con la residencia de fuera dicha
  // por ella, hasta `zone_explore_turns` turnos para entender qué le pasa. Con el
  // cierre ya enviado no hay margen que dar.
  const zoneCloseSent = [zonePolicy?.closeParts ?? [], ...(zonePolicy?.closeVariants ?? [])].some(
    (parts) => parts.length > 0 && closeAlreadySent(historyForPipeline, parts),
  );
  const zoneExploreLeft =
    zoneRejected && !zoneHandoff && !zoneCloseSent
      ? zoneExploreTurnsLeft({ policy: zonePolicy, verdict: zoneVerdict, history: allHistory, verdictAt: zoneVerdictAt })
      : 0;
  if (zoneExploreLeft > 0) {
    console.log(`[zone] conv=${conversationId} margen antes del cierre: ${zoneExploreLeft} turno(s)`);
  }
  const leadOriginDirective = buildLeadOriginDirective({
    origin: leadOrigin,
    channel: channelTypeDb,
    formAnswers,
    zone: zoneVerdict,
    residenceException,
    closeWithResource,
    zoneCloseFreeText: zoneFreeClose != null,
    zoneExploreTurnsLeft: zoneExploreLeft,
    callGateBlock:
      [renderCallGateBlock(callGate), renderCountryAskBlock(countryAsk)]
        .filter((b): b is string => Boolean(b))
        .join('\n\n') || null,
  });
  // 2026-12-06 (Tania) — «no te entiendo» / «no lo sé»: esa pregunta se deja.
  const lastAiMessage =
    [...historyForPipeline].reverse().find((m) => m.role === 'assistant')?.content ?? null;
  const confusionDirective = parseConfusionMovesOn(leadQualification)
    ? buildConfusionDirective(
        detectConfusion(recentLeadMessages[recentLeadMessages.length - 1]?.content ?? ''),
        lastAiMessage,
        asksForCountry,
      )
    : null;
  if (confusionDirective) {
    console.log(`[confusion] conv=${conversationId} la pregunta anterior se deja`);
  }
  const systemDirectives = combineSystemDirectives(
    leadOriginDirective,
    addressingDirective,
    languageDirective,
    bookingDirective,
    repeatedOpenerDirective,
    countryInZoneDirective,
    confusionDirective,
  );

  // Cerebro v5 — instrucción focal corta de la fase activa. El composer la emite
  // como último bloque del prompt, fuera de caché. Reemplaza el filtro dinámico
  // de fase_N_v4 del v4.
  //
  // Con la zona rechazada por el prefijo, la focal NO es la de la fase: es la del
  // cierre por residencia (2026-09-26). En la conv 12203 (+57) la directiva de zona
  // ordenaba cerrar y esta focal, que va detrás y el modelo lee como la orden
  // vigente, decía "FASE 1… no extraer datos de cualificación"; ganó la fase y
  // el setter siguió 24 mensajes. Por eso se calcula aquí, después del veredicto.
  //
  // `trackedCalendarUrl` NO se anula en este caso: un null cae al respaldo
  // SIN_CALENDARIO del coach, que abre otra rama del prompt ("me lo apunto… te
  // escribimos" + handoff). El enlace ya lo impide V20.
  const currentPhaseFocus = buildPhaseFocusInstruction(currentPhase, false, {
    zoneClose: zoneRejected,
    zoneCloseWithResource: closeWithResource,
    zoneCloseFreeText: zoneFreeClose != null,
    zoneExploreTurnsLeft: zoneExploreLeft,
    zoneHandoff,
    coachOwnsPhases: parseCoachOwnsPhases(leadQualification),
  });

  let pipelineOut;
  try {
    pipelineOut = await runPipeline(
      { supabase, anthropic },
      {
        tenantId,
        conversationId,
        userMessage,
        currentPhase,
        history: historyForPipeline,
        // Hito 12.1 — propaga el cap del trainer al Generator (limita
        // message_raw.maxLength) y al Splitter (limita maxItems).
        aiMessagesPerTurnMax: schedulingConfig.aiMessagesPerTurnMax,
        validationContext: {
          channel: channelType,
          emojisWhitelist: null,
          isFirstAssistantMessage: lastAssistantIdx < 0,
          // Hito 12.1 — V17 detecta cualquier palabra prohibida por el trainer.
          // El runPipeline dispara 1 retry al Generator si V17 fires.
          forbiddenPhrases: schedulingConfig.forbiddenPhrases,
          // Hito 12.1 — V18 valida consistencia tú/usted (solo si tu o usted fijo).
          // Para mirror_lead, expectedAddressing queda undefined (V18 skip) porque
          // la directiva ya va inyectada al system prompt como extraSystemSuffix.
          expectedAddressing,
          // 2026-09-12 — V20: la persona no cualifica por residencia (prefijo
          // telefónico en la lista del tenant). Ningún turno puede llevar URL.
          // 2026-09-26 — V21: y el turno tiene que cerrar (disqualified, o
          // handoff B_derivacion si ella declaró residencia en zona).
          zoneRejected,
        },
        // 2026-09-26 — modo del turno con la zona rechazada, y el literal del
        // cierre de la entrenadora (`lead_qualification.zone_close_message`) para
        // mandarlo tal cual en vez de fiarse de que el modelo lo copie.
        zone: zoneRejected
          ? {
              mode: zoneHandoff ? 'handoff' : 'close',
              closeParts: zonePolicy?.closeParts ?? null,
              closeVariants: zonePolicy?.closeVariants ?? null,
              allowResidenceHandoff: residenceException,
              exploreTurnsLeft: zoneExploreLeft,
              term: zoneVerdict.kind === 'reject_by_declaration' ? zoneVerdict.term : null,
              // Todos los términos de zona: un cierre que nombre cualquiera deja ver el motivo.
              rejectTerms: zonePolicy?.countryRejectTerms ?? null,
              // D5: cierre en texto libre validado, y si la conversación ya está
              // cerrada el cierre no se repite (en texto libre no hay literal que buscar).
              freeClose: zoneFreeClose,
              closeSent: String(conv.state ?? '') === 'stopped',
            }
          : undefined,
        callGate,
        countryAsk,
        // 2026-11-12 — Conversación cerrada (despedida hecha, descalificada…): si
        // el modelo decide no contestar, es la respuesta correcta y no un error
        // que reintentar. Ver el paso 7.3.
        // 2026-12-28 — También en una abierta si nos hemos despedido y solo manda un
        // 🙏 o un «gracias» (Homero, conv 16408: seis reintentos y un correo).
        allowSilentNoReply:
          String(conv.state ?? 'active') !== 'active' ||
          isFarewellAcknowledgement(recentLeadMessages.map((m) => m.content), lastAiMessage),
        // 2026-12-28 — V24: el criterio de zona no se cuenta. V25: a «eres una IA?»
        // contesta la frase de la entrenadora.
        zoneGuard: buildZoneGuard(zonePolicy),
        identity: parseIdentityReply(leadQualification),
        // 2026-11-04 — idioma de la persona: los reintentos de V23 y D2 no exigen castellano.
        leadLanguage,
        // Precio autorizado por la entrenadora: el Judge y V11 no lo quitan.
        allowedPriceText: parseAllowedPriceText(leadQualification),
        // D2: la cifra solo después de la primera frase del precio.
        priceGate: buildPriceGate({ leadQualification, history: historyForPipeline }),
        composeOverrides: {
          // Enrutado por canal: si el entrenador tiene coach de WhatsApp y la
          // conversacion va por WhatsApp, se usa ese; si no, el generico.
          channel: channelTypeDb,
          currentPhaseFocus,
          trackedCalendarUrl,
          availableSlots,
          currentDateIso,
          leadContact,
          leadTimezoneLabel,
          trainerTimezoneLabel,
          // Directivas runtime concatenadas (OUT of cache):
          //   - origen de la lead (formulario / lead magnet / escribió ella).
          //   - mirror_lead (Hito 12.1), si addressingMode lo pide y la
          //     detección no fue 'ambiguous'.
          // null si ninguna aplica → el builder omite el bloque sintético.
          extraSystemSuffix: systemDirectives,
        },
      },
    );
  } catch (err) {
    await failPipelineRun(supabase, {
      id: run.id,
      startedAtMs,
      outcome: classifyPipelineError(err),
      error: err,
    });
    runResolved = true;
    // Zona sin cierre (V21) o con enlace insistente (V20) tras el reintento: no
    // se relanza. Relanzar = el cron reencola a los 30 s, vuelve a correr el
    // pipeline entero (2-3 llamadas al Generator) y, si el modelo insiste, así
    // indefinidamente. Aquí no hay nada transitorio que esperar: se pausa la IA y
    // se avisa a la entrenadora, sin mandarle nada a la persona.
    // V22 (cerrojo de la videollamada) igual: el modelo insistió en proponer la
    // llamada sin los datos o a quien no cualifica. Mismo aterrizaje.
    const zoneFailureRule =
      zoneLeakFailureRule(err) ??
      (zoneRejected ? zoneCloseFailureRule(err) : callGate ? callGateFailureRule(err) : null);
    if (zoneFailureRule) {
      await landZoneCloseFailure({
        supabase,
        tenantId,
        conversationId,
        lead: {
          id: Number(lead.id),
          firstName: (lead.first_name as string | null | undefined) ?? null,
          phone: (lead.phone as string | null | undefined) ?? null,
        },
        channelType,
        correlationId: run.correlationId,
        ruleId: zoneFailureRule,
      });
      return {
        conversationId,
        scheduleIds: [],
        parts: [],
        totalCostUsd: mediaResult.costUsd,
        totalLatencyMs: Date.now() - startedAtMs,
        pipelineStatus: 'handoff',
        phase: currentPhase,
        correlationId: run.correlationId,
        skipped: true,
        reason:
          zoneFailureRule === 'V22'
            ? 'cerrojo de la videollamada: el turno la proponía sin cualificar tras el reintento; ' +
              'IA pausada y aviso a la entrenadora, sin mensaje a la persona'
            : zoneFailureRule === 'V24'
              ? 'criterio de zona: el turno contaba con qué países se trabaja y no quedaba nada que ' +
                'enviar tras el reintento; IA pausada y aviso a la entrenadora, sin mensaje a la persona'
              : 'zona: la persona no cualifica por residencia y el turno no cerró tras el reintento; ' +
              'IA pausada y aviso a la entrenadora, sin mensaje a la persona',
      };
    }
    throw err;
  }

  // 7.3. 2026-11-12 — No contestar en una conversación ya cerrada. El modelo
  //      devolvió un mensaje vacío sin handoff y el generador lo aceptó porque
  //      la conversación no está activa (`allowSilentNoReply`). No se manda
  //      nada y no se toca la conversación: ni estado, ni fase, ni avisos.
  //      Caso real: el «Gracias 🫂» de la 15128 tras la despedida por zona.
  if (
    pipelineOut.parts.length === 0 &&
    pipelineOut.generator.setterOutput.message_raw.length === 0 &&
    pipelineOut.generator.setterOutput.conversation_status !== 'handoff'
  ) {
    await completePipelineRun(supabase, {
      id: run.id,
      output: pipelineOut,
      startedAtMs,
      multimodal: mediaResult,
    });
    runResolved = true;
    console.log(
      `[silent-no-reply] conv=${conversationId} state=${String(conv.state ?? '')} la IA no contesta en una conversación cerrada`,
    );
    return {
      conversationId,
      scheduleIds: [],
      parts: [],
      totalCostUsd: pipelineOut.totals.costUsd + mediaResult.costUsd,
      totalLatencyMs: pipelineOut.totals.latencyMs,
      pipelineStatus: pipelineOut.generator.setterOutput.conversation_status,
      phase: currentPhase,
      correlationId: run.correlationId,
      skipped: true,
      reason: 'conversación cerrada: la IA decidió no contestar',
    };
  }

  // 7.35. 2026-11-19 — Turno caducado: la persona escribió mientras el modelo
  //       generaba y la conversación ya está otra vez en la cola. Si este turno
  //       saliera, contestaría a una conversación que ya no existe (Tania, conv.
  //       15317: repreguntó el tiempo de dolor que le acababan de dar). No se
  //       programa ni se toca la conversación; el turno siguiente lo rehace con
  //       todo. Solo turnos de conversación normal (ver `isSupersedableTurn`).
  if (
    deps.isRequeued &&
    isSupersedableTurn(pipelineOut.generator.setterOutput) &&
    (await deps.isRequeued(conversationId).catch(() => false))
  ) {
    await completePipelineRun(supabase, {
      id: run.id,
      output: pipelineOut,
      startedAtMs,
      multimodal: mediaResult,
    });
    runResolved = true;
    console.log(
      `[superseded] conv=${conversationId} la persona escribió mientras se generaba: el turno no sale, se rehace con su mensaje nuevo`,
    );
    return {
      conversationId,
      scheduleIds: [],
      parts: [],
      totalCostUsd: pipelineOut.totals.costUsd + mediaResult.costUsd,
      totalLatencyMs: pipelineOut.totals.latencyMs,
      pipelineStatus: pipelineOut.generator.setterOutput.conversation_status,
      phase: currentPhase,
      correlationId: run.correlationId,
      skipped: true,
      reason: 'turno caducado: la persona escribió mientras se generaba; se rehace',
    };
  }

  // 7.36. 2026-11-19 — Ningún turno del modelo sale en un idioma que la
  //       entrenadora no atiende (red de seguridad: lo normal es que el aviso de
  //       idiomas ya haya salido arriba). Si pasa, sale el aviso en su lugar.
  const disallowedOutput = outputInDisallowedLanguage(
    pipelineOut.generator.setterOutput.message_raw,
    languagePolicy,
  );
  if (languagePolicy && disallowedOutput) {
    console.warn(
      `[lang] conv=${conversationId} el turno salía en ${disallowedOutput} (no atendido): se manda el aviso de idiomas`,
    );
    pipelineOut.parts = unsupportedLanguageParts(languagePolicy);
    pipelineOut.generator.setterOutput.message_raw = pipelineOut.parts.join('\n\n');
  }

  // 7.37. 2026-11-19 — Sin cita registrada, ningún turno la da por reservada o
  //       confirmada (Tania, conv. 15147: «Listo» → «Pues ya está reservada 🙌»).
  if (
    bookingCfg &&
    guardBookingClaim &&
    claimsBookingConfirmed(pipelineOut.generator.setterOutput.message_raw)
  ) {
    console.warn(
      `[booking] conv=${conversationId} el turno daba la cita por hecha sin que conste en el calendario: sale el texto de «en cuanto aparezca»`,
    );
    pipelineOut.parts = splitParagraphs(bookingCfg.pendingText);
    pipelineOut.generator.setterOutput.message_raw = pipelineOut.parts.join('\n\n');
    if (pipelineOut.generator.setterOutput.phase_decision >= 7) {
      pipelineOut.generator.setterOutput.phase_decision = 6;
    }
  }
  // Y sin cita registrada tampoco se cierra como "ha reservado" (handoff A_agenda):
  // esa causa la pone el calendario al registrar la cita (applier). Si el modelo
  // la marca por un «listo» y al final no reservó, la conversación quedaría
  // cerrada y nadie le haría seguimiento. Mismo criterio que 7.6 en modo directo.
  if (
    bookingCfg &&
    guardBookingClaim &&
    pipelineOut.generator.setterOutput.handoff_cause === 'A_agenda'
  ) {
    console.warn(
      `[booking] conv=${conversationId} handoff A_agenda sin cita en el calendario → sigue activa en F6 hasta que la registre`,
    );
    pipelineOut.generator.setterOutput.handoff_cause = undefined;
    pipelineOut.generator.setterOutput.conversation_status = 'active';
    pipelineOut.generator.setterOutput.phase_decision = Math.min(
      pipelineOut.generator.setterOutput.phase_decision,
      6,
    );
  }

  // 7.4. Hito 10.6.1 — Captura email/nombre del lead que el setter haya
  //      identificado en este turno. Persiste a leads.email/first_name y
  //      sincroniza al contacto GHL (updateContact) para que GHL pueda mandar
  //      la confirmación de cita al lead cuando se cree (paso 7.5).
  const capturedEmail = pipelineOut.generator.setterOutput.captured_lead_email;
  const capturedName = pipelineOut.generator.setterOutput.captured_lead_name;
  let leadEmailForBooking = leadContact.email;
  let leadNameForBooking = leadContact.firstName;
  if (typeof capturedEmail === 'string' && capturedEmail.trim() !== '') {
    const emailNorm = capturedEmail.trim().toLowerCase();
    // Validación email mínima
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailNorm)) {
      try {
        await supabase
          .from('leads')
          .update({ email: emailNorm })
          .eq('id', Number(lead.id))
          .eq('tenant_id', tenantId);
        leadEmailForBooking = emailNorm;
        console.log(`[capture-contact] conv=${conversationId} email actualizado a ${emailNorm}`);
      } catch (err) {
        console.warn(
          `[capture-contact] conv=${conversationId} update email failed:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    } else {
      console.warn(`[capture-contact] conv=${conversationId} email malformado: "${emailNorm}"`);
    }
  }
  if (typeof capturedName === 'string' && capturedName.trim() !== '') {
    const nameNorm = capturedName.trim().slice(0, 100);
    try {
      await supabase
        .from('leads')
        .update({ first_name: nameNorm })
        .eq('id', Number(lead.id))
        .eq('tenant_id', tenantId);
      leadNameForBooking = nameNorm;
      console.log(`[capture-contact] conv=${conversationId} first_name actualizado a "${nameNorm}"`);
    } catch (err) {
      console.warn(
        `[capture-contact] conv=${conversationId} update first_name failed:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  // 7.5. Hito 10.6 — API Booking action: si el setter rellenó proposed_booking_slot
  //      Y el tenant tiene useApiBooking=true, reservar la cita en GHL vía API.
  //      Best-effort: si falla (slot conflict, GHL down, conv sin ghl_contact_id),
  //      log y continúa.
  const proposedSlot = pipelineOut.generator.setterOutput.proposed_booking_slot;
  let bookingSucceeded = false;
  if (effectiveMode === 'direct' && ghlClient && typeof proposedSlot === 'string' && proposedSlot.trim() !== '') {
    try {
      const tenantNameRow = await supabase
        .from('tenants')
        .select('name')
        .eq('id', tenantId)
        .maybeSingle();
      const result = await bookAppointmentFromSlot({
        supabase,
        ghlClient,
        tenantId,
        conversationId,
        slotIso: proposedSlot.trim(),
        // Usamos los valores actualizados (capturados en 7.4 o BD pre-turno)
        leadFirstName: leadNameForBooking,
        leadEmail: leadEmailForBooking,
        tenantName: (tenantNameRow.data?.name as string | null | undefined) ?? null,
        channelKind: channelTypeDb,
      });
      if (!result.ok) {
        console.warn(
          `[api-booking] conv=${conversationId} slot=${proposedSlot} failed: ${result.reason}${result.error ? ` (${result.error})` : ''}`,
        );
      } else {
        bookingSucceeded = true;
        console.log(
          `[api-booking] conv=${conversationId} appointment=${result.appointmentId} movedToF7=${result.movedToF7}`,
        );
      }
    } catch (err) {
      console.error(
        `[api-booking] conv=${conversationId} unexpected error:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  // 7.6. Hito 10.6.1 — Fix degradación handoff falso A_agenda.
  //      Si el LLM puso handoff='A_agenda' pero la cita NO se creó realmente
  //      (booking failed, o el LLM ni siquiera rellenó proposed_booking_slot),
  //      degradar el output: handoff_cause=null, status='active', phase a F5/F6
  //      (no F7). Razón: si dejamos handoff='A_agenda' y state='closed', el
  //      outbound-gate bloquea el envío del mensaje del bot ("Listo, te apunto...")
  //      y el lead se queda sin respuesta + la conv queda zombie en F7.
  //      Mejor: degradar para que la conv siga viva, el bot pueda re-proponer
  //      en el siguiente turno con slots reales.
  if (
    effectiveMode === 'direct' &&
    pipelineOut.generator.setterOutput.handoff_cause === 'A_agenda' &&
    !bookingSucceeded
  ) {
    console.warn(
      `[api-booking] conv=${conversationId} LLM marcó handoff=A_agenda pero booking NO succeed → degradando a active/F${Math.min(Math.max(currentPhase, 5), 6)}`,
    );
    pipelineOut.generator.setterOutput.handoff_cause = undefined;
    pipelineOut.generator.setterOutput.conversation_status = 'active';
    // Mantener phase mínimo en F5 (puente — el lead ya está cerca de agendar).
    // Si el LLM puso F7, bajamos a F6 (envío de enlace / proposing slots).
    if (pipelineOut.generator.setterOutput.phase_decision >= 7) {
      pipelineOut.generator.setterOutput.phase_decision = 6;
    }
  }

  // 2026-12-06 (Tania) — Ninguna burbuja que ya salió en un mensaje anterior de
  //       la IA (la apertura «Ya estoy por aquí 😊» repetida en el segundo turno).
  if (parseDropRepeatedBubbles(leadQualification)) {
    const { parts, dropped } = dropRepeatedBubbles(
      pipelineOut.parts,
      historyForPipeline.filter((m) => m.role === 'assistant').map((m) => m.content),
    );
    if (dropped.length > 0) {
      console.log(`[repeated-bubble] conv=${conversationId} quitadas ${dropped.length}`);
      pipelineOut.parts = parts;
      pipelineOut.generator.setterOutput.message_raw = parts.join('\n\n');
    }
  }

  // 2026-11-04 — Un solo signo (preferencia ESTRICTA del trainer, Tania): «??» y
  // «!!» a un signo y sin «¿¡», por debajo del modelo. Cubre también los cierres
  // literales, que salen por aquí.
  if (schedulingConfig.singlePunctuation) {
    pipelineOut.parts = normalizePartsPunctuation(pipelineOut.parts);
    pipelineOut.generator.setterOutput.message_raw = collapseRepeatedPunctuation(
      pipelineOut.generator.setterOutput.message_raw,
    );
  }

  // 8. Calcular tiempos y programar las partes
  const typingConfig = await loadTypingConfig(supabase, tenantId);
  const scheduledAt = computeScheduledTimes(pipelineOut.parts.length, typingConfig);
  const { ids } = await insertScheduledParts({
    supabase,
    tenantId,
    conversationId,
    integrationAccountId: Number(ia.id),
    parts: pipelineOut.parts,
    scheduledAt,
  });

  // 9. Actualizar fase de la conversación según el setter
  const generatorPhase = pipelineOut.generator.setterOutput.phase_decision;
  const convSource = (conv.conversation_source as string | null | undefined) ?? null;
  const newPhase = computeAutoPromotedPhase({
    currentPhase,
    generatorPhase,
    conversationSource: convSource,
  });
  if (newPhase !== generatorPhase) {
    console.log(
      `[auto-phase] conv=${conversationId} source=${convSource} generatorPhase=${generatorPhase} → F${newPhase}`,
    );
  }

  // 9.1. Zona (2026-09-12): si la persona no cualifica por residencia, la fase
  //      no pasa de F4 aunque el modelo haya propuesto. V20 ya impidió el
  //      enlace; esto evita que el CRM la cuente como cualificada o propuesta.
  let effectivePhase = newPhase;
  if (zoneRejected && effectivePhase >= 5) {
    const capped = Math.min(currentPhase, 4);
    console.warn(
      `[zone] conv=${conversationId} fase F${effectivePhase} con residencia fuera de zona → F${capped}`,
    );
    effectivePhase = capped;
  }

  // 9.2. F7 solo lo confirma el calendario (2026-09-12). Con un calendario
  //      vinculado, la cita real llega por webhook AppointmentCreate o por el
  //      calendar-sync, y es el applier quien mueve a F7. Que el modelo lo
  //      decidiera porque la persona dijo "ya reservé" llenaba F7 de reservas
  //      que no existían: Tania veía "agendadas" que eran enlaces enviados. Sin
  //      calendario vinculado no hay otra fuente de verdad y se respeta al modelo.
  if (effectivePhase >= 7 && (await tenantHasLinkedCalendar(supabase, tenantId))) {
    console.log(
      `[phase] conv=${conversationId} F7 decidido por el modelo → F6 hasta que el calendario confirme la cita`,
    );
    effectivePhase = 6;
  }

  const newStatus = mapConversationStatus(pipelineOut.generator.setterOutput.conversation_status);
  const setterOut = pipelineOut.generator.setterOutput;
  // Razonamiento estructurado por turno — campos opcionales del Generator.
  // Si llegan como string, se persisten; si llegan undefined, no se tocan
  // (preservan valor anterior — solo el nuevo turno re-evalúa). Excepción:
  // current_context que se mapea desde user_summary y SIEMPRE se actualiza
  // (puede ser null si el LLM no devuelve user_summary).
  const reasoningUpdate: Record<string, string | null> = {
    current_context: typeof setterOut.user_summary === 'string' ? setterOut.user_summary : null,
  };
  if (typeof setterOut.emotion === 'string') reasoningUpdate.emotion = setterOut.emotion;
  if (typeof setterOut.problem === 'string') reasoningUpdate.problem = setterOut.problem;
  if (typeof setterOut.goal === 'string') reasoningUpdate.goal = setterOut.goal;
  if (typeof setterOut.urgency === 'string') reasoningUpdate.urgency = setterOut.urgency;
  if (typeof setterOut.next_action === 'string') reasoningUpdate.next_action = setterOut.next_action;
  if (typeof setterOut.general_context === 'string') {
    reasoningUpdate.general_context = setterOut.general_context;
  }
  if (typeof setterOut.general_motivation === 'string') {
    reasoningUpdate.general_motivation = setterOut.general_motivation;
  }

  // Bug fix 2026-05-16: `is_handoff_to_human` es NOT NULL en BD (default false).
  // El UPDATE intentaba poner `null` cuando conversation_status !== 'handoff', lo
  // que Postgres rechazaba con NOT NULL violation → el UPDATE ENTERO fallaba
  // silenciosamente (sin chequeo de error) → phase_number NO se actualizaba →
  // conversación quedaba bloqueada en F1 aunque computeAutoPromotedPhase calculara
  // F2. Detectado tras smoke real Hito 9 con lead 10016: 2 turnos IA, phase=1.
  // Fix: usar `false` explícito + chequear error del UPDATE y loguear (no fatal).
  const { error: updateErr } = await supabase
    .from('conversations')
    .update({
      phase_number: effectivePhase,
      state: newStatus,
      is_qualified:
        pipelineOut.generator.setterOutput.conversation_status === 'qualified' ? true : null,
      is_handoff_to_human:
        pipelineOut.generator.setterOutput.conversation_status === 'handoff',
      updated_at: new Date().toISOString(),
      ...reasoningUpdate,
    })
    .eq('id', conversationId);
  if (updateErr) {
    console.warn(
      `[process-debounced] UPDATE conversations conv=${conversationId} failed: ${updateErr.message}`,
    );
  }

  // 9.7. Sprint Eta — aplicar system labels (Hot Lead / Completado / Comprado)
  //      según el output del Generator. Best-effort: si falla, log warn pero
  //      no romper pipeline.
  try {
    const labelsRes = await applySystemLabels({
      supabase,
      tenantId,
      conversationId,
      generatorOutput: pipelineOut.generator.setterOutput,
    });
    if (labelsRes.errors.length > 0) {
      console.warn(
        `[labels] applySystemLabels conv=${conversationId} errors:`,
        labelsRes.errors,
      );
    }
  } catch (err) {
    console.warn(
      `[labels] applySystemLabels conv=${conversationId} threw: ${(err as Error).message}`,
    );
  }

  // 9.5. Sprint Gamma 2.5 — encolar notificación al trainer si el evento es
  //      relevante (handoff/qualified/disqualified). El cron `notify-tick`
  //      cada 10s leerá la cola, comprobará si el trainer está suscrito,
  //      renderizará la plantilla y enviará via Resend. Best-effort: si
  //      enqueueNotification falla, log y seguimos (no rompemos el pipeline).
  const generatorStatus = pipelineOut.generator.setterOutput.conversation_status;
  // Solo en la TRANSICIÓN a descalificada (2026-09-26): tras un cierre la IA
  // sigue contestando (estado 'stopped') y con la zona rechazada cada turno sale
  // `disqualified` otra vez; sin esto la entrenadora recibía un email por mensaje.
  const alreadyDisqualified =
    generatorStatus === 'disqualified' && String(conv.state ?? '') === newStatus;
  const eventType = alreadyDisqualified ? null : mapStatusToEventType(generatorStatus);
  if (eventType) {
    const enqueueRes = await enqueueNotification({
      supabase,
      tenantId,
      eventType,
      payload: {
        // Hito 10.6.1 fix — los templates renderXxx en email-templates.ts leen
        // `lead_first_name` y `lead_phone`. Mantener "first_name" / "phone"
        // como alias por compat con consumers viejos.
        lead_id: Number(lead.id),
        lead_first_name: lead.first_name ?? null,
        first_name: lead.first_name ?? null,
        lead_phone: lead.phone ?? null,
        phone: lead.phone ?? null,
        conversation_id: conversationId,
        channel_type: channelType,
        correlation_id: run.correlationId,
      },
    });
    if (!enqueueRes.ok) {
      // No tirar — la notificación es best-effort. Siguiente turno podrá reintentar
      // si el trainer dispara otro evento.
      console.warn(
        `[notify] enqueueNotification failed for tenant=${tenantId} conv=${conversationId} event=${eventType}: ${enqueueRes.error}`,
      );
    }
  }

  // 10. Cerrar pipeline_run con éxito + métricas (incluye multimodal si hubo)
  await completePipelineRun(supabase, {
    id: run.id,
    output: pipelineOut,
    startedAtMs,
    multimodal: mediaResult,
  });
  runResolved = true;

  return {
    conversationId,
    scheduleIds: ids,
    parts: pipelineOut.parts,
    totalCostUsd: pipelineOut.totals.costUsd + mediaResult.costUsd,
    totalLatencyMs: pipelineOut.totals.latencyMs,
    pipelineStatus: pipelineOut.generator.setterOutput.conversation_status,
    phase: effectivePhase,
    correlationId: run.correlationId,
  };
  } catch (err) {
    // Outer catch — captura cualquier throw post-runPipeline que no haya pasado
    // por el catch interno (runResolved=false). Garantiza que pipeline_runs
    // nunca queda en 'in_progress' zombie.
    if (!runResolved && run.id !== 0) {
      try {
        await failPipelineRun(supabase, {
          id: run.id,
          startedAtMs,
          outcome: classifyPipelineError(err),
          error: err,
        });
      } catch (failErr) {
        console.warn(
          `[process-debounced] failPipelineRun in outer catch threw conv=${conversationId}:`,
          failErr instanceof Error ? failErr.message : String(failErr),
        );
      }
    }
    throw err;
  }
}

async function loadAudioLanguage(
  supabase: SupabaseClient,
  tenantId: number,
): Promise<AudioLanguage> {
  const { data } = await supabase
    .from('tenant_configs')
    .select('default_audio_language')
    .eq('tenant_id', tenantId)
    .maybeSingle();
  const v = (data?.default_audio_language as string | undefined) ?? 'es';
  return v === 'en' || v === 'auto' ? v : 'es';
}

function mapConversationStatus(
  s: 'active' | 'qualified' | 'disqualified' | 'handoff' | 'paused',
): 'active' | 'paused' | 'stopped' | 'closed' {
  switch (s) {
    case 'active':
    case 'qualified':
      return 'active';
    case 'paused':
      return 'paused';
    case 'handoff':
      return 'closed'; // tras handoff, conversación cerrada en el bot
    case 'disqualified':
      return 'stopped';
  }
}

/**
 * Mapea el `conversation_status` del Generator al `event_type` de notificación
 * para email. Devuelve null si el status no merece email (active/paused son
 * estados de tránsito, no eventos accionables para el trainer).
 *
 * Nota: 'appointment_booked' no se dispara aquí — vendrá de un hook más
 * adelante cuando exista integración con el calendar booking del Generator.
 */
function mapStatusToEventType(
  s: 'active' | 'qualified' | 'disqualified' | 'handoff' | 'paused',
): NotificationEventType | null {
  switch (s) {
    case 'qualified':
      return 'qualified';
    case 'handoff':
      return 'handoff';
    case 'disqualified':
      return 'descalified';
    case 'active':
    case 'paused':
      return null;
  }
}

/**
 * Qué regla de zona tumbó el turno, o null si el error es otro: V21 si el modelo
 * no cerró (`ZoneCloseError`), V20 si insistió en mandar el enlace (error del
 * validador). Solo tiene sentido preguntarlo en un turno con `zoneRejected`: V20
 * y V21 no se disparan sin ese flag.
 *
 * Se reconoce también por el texto: el de V20 no tiene clase propia (sale del
 * `hasErrors` genérico del pipeline), y un `instanceof` falla si el error llega
 * desde otra copia del paquete.
 */
export function zoneCloseFailureRule(err: unknown): 'V20' | 'V21' | null {
  if (err instanceof ZoneCloseError) return 'V21';
  if (!(err instanceof Error)) return null;
  if (err.message.startsWith(ZONE_CLOSE_ERROR_PREFIX)) return 'V21';
  // "Validator V0-V20 found unrecoverable errors after Judge: V20: la persona…"
  // → casa "V20:" y no el "V0-V20 found" del prefijo.
  if (/\bV20:/.test(err.message)) return 'V20';
  return null;
}

/** V22: el turno tumbado por el cerrojo de la videollamada. */
export function callGateFailureRule(err: unknown): 'V22' | null {
  if (err instanceof CallGateError) return 'V22';
  if (err instanceof Error && err.message.startsWith(CALL_GATE_ERROR_PREFIX)) return 'V22';
  return null;
}

/** V24: el turno enseñaba el criterio de zona y no quedaba nada que enviar. */
export function zoneLeakFailureRule(err: unknown): 'V24' | null {
  if (err instanceof ZoneLeakError) return 'V24';
  if (err instanceof Error && err.message.startsWith(ZONE_LEAK_ERROR_PREFIX)) return 'V24';
  return null;
}

/** Causa del aviso cuando el criterio de zona tumba el turno. */
export const ZONE_LEAK_FAILURE_CAUSE =
  'La IA iba a contarle con qué países trabajas y no supo contestar sin decirlo. Está pausada y en ' +
  'este turno no se le ha enviado nada: contéstale tú.';

/** Causa del aviso cuando el cerrojo de la videollamada tumba el turno. */
export const CALL_GATE_FAILURE_CAUSE =
  'La IA iba a proponerle la videollamada (o mandarle el enlace) sin saber dónde vive o desde ' +
  'cuándo le duele, o a pesar de que no cumple tus criterios, y no lo corrigió al reintentarlo. ' +
  'Está pausada y en este turno no se le ha enviado nada: revisa la conversación y sigue tú.';

/** Texto de la causa en el email de handoff: lo que la entrenadora tiene que hacer. */
export const ZONE_CLOSE_FAILURE_CAUSE =
  'Fuera de zona (por el prefijo de su teléfono o porque ha dicho dónde vive), y la IA no ' +
  'consiguió resolver el turno sola. Está pausada y en este turno no se le ha enviado nada: ' +
  'ciérrala tú, o confírmalo con ella si dice que vive en un país de tu zona.';

/**
 * Aterrizaje seguro de un turno de zona tumbado (V20/V21): IA pausada, handoff
 * marcado y aviso a la entrenadora. La persona no recibe nada.
 *
 * Por qué no se relanza el error: el cron (`tickDebounce`) reencola cualquier
 * fallo de `processDebounced` a los 30 s sin límite de intentos. Un turno de zona
 * que el modelo se niega a cerrar no es un fallo transitorio: relanzarlo es pagar
 * 2-3 llamadas al Generator cada 30 s hasta que el modelo acierte por azar, y si
 * acierta, el cierre sale tarde y a destiempo.
 *
 * Por qué no se toca `state`: con 'closed', `getOrCreateConversation` salta la
 * conversación e intenta insertar otra, y el índice único (tenant, lead, canal)
 * lo rechaza: el siguiente mensaje de la persona se perdería (fallo aparte, de
 * todo handoff, revisión del 2026-09-26). Con la pausa, lo que escriba cae
 * en esta misma conversación, el motor no contesta y los follow-ups programados
 * se cancelan en el gate de salida (`outboundGateSkipReason`: 'ai paused').
 *
 * Best-effort: si el UPDATE o el aviso fallan se loguea y se sigue. Sin PII en
 * el log (ni teléfono ni nombre).
 */
export async function landZoneCloseFailure(args: {
  supabase: SupabaseClient;
  tenantId: number;
  conversationId: number;
  lead: { id: number; firstName: string | null; phone: string | null };
  channelType: 'whatsapp' | 'instagram' | 'facebook';
  correlationId?: string;
  ruleId: 'V20' | 'V21' | 'V22' | 'V24';
}): Promise<void> {
  const { supabase, tenantId, conversationId, lead } = args;
  const what =
    args.ruleId === 'V21'
      ? 'no cerró'
      : args.ruleId === 'V22'
        ? 'proponía la videollamada sin cualificar'
        : args.ruleId === 'V24'
          ? 'contaba el criterio de zona'
          : 'insistió en el enlace';
  console.warn(
    `[zone] conv=${conversationId} ${args.ruleId}: turno tumbado (${what}) → IA pausada + aviso a la entrenadora`,
  );

  const { error: updateErr } = await supabase
    .from('conversations')
    .update({
      ai_paused_until: 'infinity',
      is_handoff_to_human: true,
      updated_at: new Date().toISOString(),
    })
    .eq('id', conversationId)
    .eq('tenant_id', tenantId);
  if (updateErr) {
    console.warn(
      `[zone] conv=${conversationId} pausa tras ${args.ruleId} falló: ${updateErr.message}`,
    );
  }

  try {
    const enqueueRes = await enqueueNotification({
      supabase,
      tenantId,
      eventType: 'handoff',
      payload: {
        // Mismas claves que el aviso de handoff normal (ver 9.5 en processDebounced).
        lead_id: lead.id,
        lead_first_name: lead.firstName,
        first_name: lead.firstName,
        lead_phone: lead.phone,
        phone: lead.phone,
        conversation_id: conversationId,
        channel_type: args.channelType,
        correlation_id: args.correlationId,
        handoff_cause:
          args.ruleId === 'V22'
            ? CALL_GATE_FAILURE_CAUSE
            : args.ruleId === 'V24'
              ? ZONE_LEAK_FAILURE_CAUSE
              : ZONE_CLOSE_FAILURE_CAUSE,
      },
    });
    if (!enqueueRes.ok) {
      console.warn(
        `[zone] conv=${conversationId} aviso de handoff tras ${args.ruleId} falló: ${enqueueRes.error}`,
      );
    }
  } catch (err) {
    console.warn(
      `[zone] conv=${conversationId} aviso de handoff tras ${args.ruleId} lanzó: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * Sprint C (2026-05-12) — Auto-promotion F1→F2 cuando un lead responde a una
 * conv outbound clasificada (bienvenida / lm / inbound).
 *
 * Reglas:
 *  - Solo aplica si `conversationSource` está en `AUTO_PROMOTE_SOURCES`.
 *  - Solo si la fase actual es 1 (lead respondió a la bienvenida, aún no
 *    se progresó).
 *  - Respeta la decisión del Generator si ya sube más alto (≥2).
 *
 * El trigger DB `log_phase_change` (migration 025) registra automáticamente
 * el evento en `pipeline_events` con `source='motor'`, lo que alimenta las
 * métricas funnel `% bienvenidas convertidas` sin trabajo extra.
 */
export const AUTO_PROMOTE_SOURCES = new Set(['bienvenida', 'lm', 'inbound']);

export function computeAutoPromotedPhase(args: {
  currentPhase: number;
  generatorPhase: number;
  conversationSource: string | null | undefined;
}): number {
  const { currentPhase, generatorPhase, conversationSource } = args;
  if (!conversationSource || !AUTO_PROMOTE_SOURCES.has(conversationSource)) {
    return generatorPhase;
  }
  if (currentPhase !== 1) return generatorPhase;
  if (generatorPhase >= 2) return generatorPhase;
  return 2;
}

/**
 * Hito 11 — Lee configuración de agendado del trainer:
 *   - `schedulingMode`: 'direct' | 'link' | null. null = no elegido aún (UI panel
 *     muestra badge "Pendiente"). El motor cae a fallback conservador 'link'
 *     a menos que el campo legacy `useApiBooking` esté en true (compat).
 *   - `trainerTimezone`: IANA. null = motor usa 'Europe/Madrid' como default.
 *   - `useApiBookingLegacy`: hint Hito 10.6 — algunos tenants antes del
 *     schedulingMode tenían `useApiBooking=true`. Si schedulingMode sigue null
 *     y este es true, mantenemos 'direct' para no romper su flujo en producción.
 *
 * Best-effort: si query falla, devuelve defaults conservadores.
 */
export async function loadSchedulingConfig(
  supabase: SupabaseClient,
  tenantId: number,
): Promise<{
  schedulingMode: 'direct' | 'link' | null;
  trainerTimezone: string | null;
  useApiBookingLegacy: boolean;
  /**
   * Hito 12.1 — Cap configurado por el trainer para mensajes por turno (1-4).
   * Default 4 (baseline) si la clave no está en JSONB. El motor lo propaga al
   * Generator (limita `message_raw.maxLength`) y al Splitter (limita `maxItems`).
   */
  aiMessagesPerTurnMax: 1 | 2 | 3 | 4;
  /**
   * Hito 12.1 — Lista de palabras/frases prohibidas (0-10, ya sanitizadas:
   * trim+lowercase). Si vacía, V17 no dispara. El motor pasa esto a
   * `validationContext.forbiddenPhrases` del pipeline.
   */
  forbiddenPhrases: string[];
  /**
   * Hito 12.1 — Modo de tratamiento al lead:
   *  - 'tu'/'usted' → V18 enforcea consistencia (expectedAddressing en validatorCtx).
   *  - 'mirror_lead' → motor detecta tratamiento del último mensaje del lead
   *    y construye directiva runtime via `buildMirrorLeadDirective`.
   */
  addressingMode: 'tu' | 'usted' | 'mirror_lead';
  /**
   * 2026-11-04 — Un solo signo de interrogación/exclamación y sin signos de
   * apertura (`trainer_preferences.preferences.singlePunctuation`). Cumplimiento
   * estricto: el motor normaliza las burbujas antes de programarlas.
   */
  singlePunctuation: boolean;
}> {
  const { data } = await supabase
    .from('trainer_preferences')
    .select('preferences')
    .eq('tenant_id', tenantId)
    .maybeSingle();
  const prefs = (data?.preferences ?? {}) as Record<string, unknown>;
  const rawMode = prefs.schedulingMode;
  const schedulingMode =
    rawMode === 'direct' || rawMode === 'link' ? (rawMode as 'direct' | 'link') : null;
  const rawTz = prefs.trainerTimezone;
  const trainerTimezone =
    typeof rawTz === 'string' && rawTz.trim() !== '' ? rawTz.trim() : null;
  // Hito 12.1 — valida aiMessagesPerTurnMax (espejo del parser en panel
  // apps/panel/lib/trainer-prefs-serializer.ts:parseAiMessagesPerTurnMax).
  const rawMax = prefs.aiMessagesPerTurnMax;
  const aiMessagesPerTurnMax: 1 | 2 | 3 | 4 =
    typeof rawMax === 'number' && Number.isInteger(rawMax) && rawMax >= 1 && rawMax <= 4
      ? (rawMax as 1 | 2 | 3 | 4)
      : 4;
  // Hito 12.1 — valida forbiddenPhrases del JSONB. Defensa en profundidad:
  // aunque el panel ya sanitiza, el motor revalida (trim, lowercase, dedup,
  // max 10 items, max 40 chars cada uno).
  const rawForbidden = prefs.forbiddenPhrases;
  const forbiddenPhrases: string[] = [];
  if (Array.isArray(rawForbidden)) {
    const seen = new Set<string>();
    for (const item of rawForbidden) {
      if (forbiddenPhrases.length >= 10) break;
      if (typeof item !== 'string') continue;
      const normalized = item.trim().toLowerCase().slice(0, 40);
      if (normalized === '' || seen.has(normalized)) continue;
      seen.add(normalized);
      forbiddenPhrases.push(normalized);
    }
  }
  // Hito 12.1 — valida addressingMode (default 'mirror_lead').
  const rawAddressing = prefs.addressingMode;
  const addressingMode: 'tu' | 'usted' | 'mirror_lead' =
    rawAddressing === 'tu' || rawAddressing === 'usted' || rawAddressing === 'mirror_lead'
      ? rawAddressing
      : 'mirror_lead';
  return {
    schedulingMode,
    trainerTimezone,
    useApiBookingLegacy: prefs.useApiBooking === true,
    aiMessagesPerTurnMax,
    forbiddenPhrases,
    addressingMode,
    singlePunctuation: prefs.singlePunctuation === true,
  };
}

/** Causa del aviso a la entrenadora cuando sigue en un idioma que ella no atiende. */
export function unsupportedLanguageHandoffCause(lang: SpokenLanguage): string {
  return (
    `Te escribe en ${spokenLanguageNameEs(lang)}, que no está entre tus idiomas, y después del ` +
    'aviso de en qué idiomas puedes atenderle ha seguido en ese idioma. La IA está pausada en esta ' +
    'conversación y no se le ha enviado nada más: decide tú si le contestas.'
  );
}

/** Logger del calendar-sync cuando lo dispara un turno (la persona dice que ya ha reservado). */
const BOOKING_SYNC_LOG = {
  info: () => undefined,
  warn: (obj: unknown, msg?: string) => console.warn(`[booking] calendar-sync: ${msg ?? ''}`, obj),
  error: (obj: unknown, msg?: string) => console.error(`[booking] calendar-sync: ${msg ?? ''}`, obj),
};
