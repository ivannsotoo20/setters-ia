import type { FastifyInstance } from 'fastify';
import {
  clearDebounceFailures,
  dropDebounce,
  enqueueDebounce,
  flushDeferredDebounces,
  getExpiredDebounces,
  isDebouncePending,
} from '../lib/debounce-buffer.js';
import { createThrottledLog, getRedis } from '../lib/redis.js';
import { getSupabase } from '../lib/supabase.js';
import { processDebounced } from '../services/process-debounced.js';
import { handleDebounceFailure } from '../services/debounce-failure.js';
import { sendNextBatch } from '../services/outbound-sender.js';
import { processNotificationQueue } from '../services/notify-trainer.js';
import { evaluateInactivityRules } from '../services/labels/index.js';
import { runAutoFollowupCron } from '../services/auto-followup-cron.js';
import { checkIntegrationsHealth } from '../services/integration-health-check.js';
import { checkSilentAi } from '../services/silent-ai-check.js';
import { alertTrainerUnanswered } from '../services/trainer-unanswered-alert.js';
import { checkTenantSpend } from '../services/spend-guard.js';
import { syncCalendarAppointments } from '../services/calendar-sync.js';
import { recoverNoCreditTurns } from '../services/turn-recovery.js';
import { runDailyHealthReport } from '../services/daily-health-report.js';
import { env } from '../config/env.js';

const DEBOUNCE_TICK_MS = 5_000;
const OUTBOUND_TICK_MS = 5_000;
const NOTIFY_TICK_MS = 10_000;
const INACTIVITY_TICK_MS = 60 * 60 * 1_000; // 1h
const AUTO_FOLLOWUP_TICK_MS = 15 * 60 * 1_000; // 15min
const INTEGRATION_HEALTH_TICK_MS = 30 * 60 * 1_000; // 30min (Sprint Iota.5 PR-D)
/**
 * 2026-10-20 — alerta de IA muda. Con umbral de 15 min y tick de 5, el aviso
 * sale como mucho ~20 min después del primer mensaje sin respuesta.
 */
const SILENT_AI_TICK_MS = 5 * 60 * 1_000;
/**
 * 2026-11-12 — freno de gasto por cliente (services/spend-guard.ts): cada 5 min
 * suma el gasto de la última hora por tenant. Un bucle a ~2 $/h se ve en 5-10 min.
 */
const SPEND_GUARD_TICK_MS = 5 * 60 * 1_000;
/**
 * 2026-09-12 — sondeo de citas GHL. Diez minutos es el tope que tarda una
 * reserva en aparecer como F7 en el panel para las cuentas sin webhook (PIT).
 * El primer tick va a los 45s del arranque para no competir con el warm-up.
 */
const CALENDAR_SYNC_TICK_MS = 10 * 60 * 1_000;
const CALENDAR_SYNC_FIRST_DELAY_MS = 45 * 1_000;
/**
 * 2026-12-09 — turnos caídos por falta de saldo en Anthropic: cada 10 min se
 * vuelven a encolar los que siguen dentro de la ventana de 23 h
 * (services/turn-recovery.ts). Reintentar sin saldo es gratis.
 */
const TURN_RECOVERY_TICK_MS = 10 * 60 * 1_000;
/** 2026-12-09 — parte diario: se mira cada 15 min si ya toca mandarlo. */
const DAILY_HEALTH_TICK_MS = 15 * 60 * 1_000;
export async function cronSchedulerPlugin(app: FastifyInstance): Promise<void> {
  let debounceTimer: NodeJS.Timeout | null = null;
  let outboundTimer: NodeJS.Timeout | null = null;
  let notifyTimer: NodeJS.Timeout | null = null;
  let inactivityTimer: NodeJS.Timeout | null = null;
  let autoFollowupTimer: NodeJS.Timeout | null = null;
  let integrationHealthTimer: NodeJS.Timeout | null = null;
  let silentAiTimer: NodeJS.Timeout | null = null;
  let silentAiRunning = false;
  let spendGuardTimer: NodeJS.Timeout | null = null;
  let spendGuardRunning = false;
  let calendarSyncTimer: NodeJS.Timeout | null = null;
  let calendarSyncFirstTimer: NodeJS.Timeout | null = null;
  let calendarSyncRunning = false;
  let turnRecoveryTimer: NodeJS.Timeout | null = null;
  let turnRecoveryRunning = false;
  let dailyHealthTimer: NodeJS.Timeout | null = null;
  let dailyHealthRunning = false;
  let stopping = false;
  // Con Redis caído el tick falla cada 5 s; basta un aviso por minuto.
  const logTickDebounceError = createThrottledLog(60_000);

  const tickDebounce = async () => {
    if (stopping) return;
    try {
      const redis = getRedis();
      // Lo que los webhooks no pudieron encolar mientras Redis no respondía.
      const recovered = await flushDeferredDebounces(redis);
      if (recovered.flushed > 0) {
        app.log.warn(
          { flushed: recovered.flushed, stillDeferred: recovered.pending },
          'debounce: conversaciones aplazadas devueltas a la cola tras volver Redis',
        );
      }
      const expired = await getExpiredDebounces(redis, Date.now(), 25);
      if (expired.length === 0) return;
      const supabase = getSupabase();
      // El cliente Anthropic NO se construye aqui: cada conversacion del lote
      // puede ser de un tenant distinto, y processDebounced lo resuelve por
      // tenant en cuanto sabe de quien es (clave propia del entrenador si la
      // trajo).
      for (const entry of expired) {
        // `dropDebounce` es el CLAIM, no una limpieza: `ZREM` es atomico, asi
        // que solo el tick que se queda con la conversacion recibe true.
        //
        // Hace falta porque `expired` es un SNAPSHOT: las conversaciones que van
        // detras en la lista siguen vivas en Redis mientras el pipeline procesa
        // las de delante, y con el pipeline por encima de 5s el tick siguiente
        // llega a verlas y se las lleva. Sin este claim, ambos ticks corren el
        // pipeline de la misma conversacion y la persona recibe dos respuestas
        // distintas al mismo mensaje.
        //
        // Si processDebounced falla, re-encolamos con un delay corto.
        const claimed = await dropDebounce(redis, entry.conversationId);
        if (!claimed) {
          app.log.debug(
            { conversationId: entry.conversationId },
            'debounce entry ya reclamada por otro tick; se omite',
          );
          continue;
        }
        try {
          const out = await processDebounced(
            {
              supabase,
              // Turno caducado (2026-11-19): si la persona escribió mientras se
              // generaba, la conversación ya está otra vez en la cola.
              isRequeued: (id) => isDebouncePending(redis, id),
            },
            entry.conversationId,
          );
          app.log.info(
            {
              conversationId: entry.conversationId,
              correlationId: out.correlationId,
              scheduleIds: out.scheduleIds,
              parts: out.parts.length,
              costUsd: out.totalCostUsd,
              // 2026-09-02: un skip silencioso escondia 6 leads de Facebook sin
              // respuesta (canal sin integration_account). La razon va al log.
              skipped: out.skipped ?? false,
              reason: out.reason ?? null,
            },
            'debounce processed',
          );
          await clearDebounceFailures(redis, entry.conversationId).catch(() => undefined);
        } catch (err) {
          // Reintento con espera creciente y tope (2026-11-12): ver
          // `services/debounce-failure.ts`. Antes era cada 30 s sin límite.
          await handleDebounceFailure(
            { redis, supabase, log: app.log },
            entry.conversationId,
            err,
          );
        }
      }
    } catch (err) {
      logTickDebounceError((suppressed) => app.log.error({ err, suppressed }, 'tickDebounce error'));
    }
  };

  // 2026-11-19 — Un tick de salida no empieza mientras el anterior sigue enviando
  // (setInterval no espera a la promesa). Con el claim atómico de
  // `sendNextBatch` ya no se puede enviar dos veces lo mismo; esto además evita
  // que dos ticks se pisen el orden de las burbujas de un mismo turno.
  let outboundInFlight = false;
  const tickOutbound = async () => {
    if (stopping || outboundInFlight) return;
    outboundInFlight = true;
    try {
      const supabase = getSupabase();
      const result = await sendNextBatch({ supabase });
      if (result.picked > 0) {
        app.log.info(
          { picked: result.picked, sent: result.sent, retried: result.retried, failed: result.failed },
          'outbound batch processed',
        );
      }
    } catch (err) {
      app.log.error({ err }, 'tickOutbound error');
    } finally {
      outboundInFlight = false;
    }
  };

  const tickNotify = async () => {
    if (stopping) return;
    try {
      const supabase = getSupabase();
      const result = await processNotificationQueue({
        supabase,
        log: app.log as unknown as {
          info: (obj: unknown, msg?: string) => void;
          warn: (obj: unknown, msg?: string) => void;
          error: (obj: unknown, msg?: string) => void;
        },
      });
      if (result.picked > 0) {
        app.log.info(
          {
            picked: result.picked,
            sent: result.sent,
            skipped: result.skipped,
            retried: result.retried,
            failed: result.failed,
          },
          'notify batch processed',
        );
      }
    } catch (err) {
      app.log.error({ err }, 'tickNotify error');
    }
  };

  const tickInactivity = async () => {
    if (stopping) return;
    try {
      const supabase = getSupabase();
      const result = await evaluateInactivityRules(supabase);
      if (result.rulesEvaluated > 0 || result.conversationsLabeled > 0) {
        app.log.info(
          {
            rulesEvaluated: result.rulesEvaluated,
            conversationsLabeled: result.conversationsLabeled,
            errors: result.errors.length,
          },
          'inactivity rules evaluated',
        );
      }
      if (result.errors.length > 0) {
        app.log.warn({ errors: result.errors.slice(0, 5) }, 'inactivity rules: errors');
      }
    } catch (err) {
      app.log.error({ err }, 'tickInactivity error');
    }
  };

  const tickAutoFollowup = async () => {
    if (stopping) return;
    try {
      const supabase = getSupabase();
      const result = await runAutoFollowupCron(supabase);
      if (result.scheduled > 0 || result.candidatesFound > 0) {
        app.log.info(
          {
            tenantsEvaluated: result.tenantsEvaluated,
            candidatesFound: result.candidatesFound,
            scheduled: result.scheduled,
            skippedOutOfWindow: result.skippedOutOfWindow,
            skippedNoTemplate: result.skippedNoTemplate,
            skippedMaxReached: result.skippedMaxReached,
            errors: result.errors.length,
          },
          'auto-followup cron completed',
        );
      }
      if (result.errors.length > 0) {
        app.log.warn({ errors: result.errors.slice(0, 5) }, 'auto-followup: errors');
      }
    } catch (err) {
      app.log.error({ err }, 'tickAutoFollowup error');
    }
  };

  const tickIntegrationHealth = async () => {
    if (stopping) return;
    try {
      const supabase = getSupabase();
      const result = await checkIntegrationsHealth({
        supabase,
        log: app.log as unknown as {
          info: (obj: unknown, msg?: string) => void;
          warn: (obj: unknown, msg?: string) => void;
          error: (obj: unknown, msg?: string) => void;
        },
      });
      if (result.enqueued > 0 || result.errors > 0) {
        app.log.info(
          {
            scanned: result.scanned,
            enqueued: result.enqueued,
            skipped: result.skipped,
            errors: result.errors,
          },
          'integration-health-check completed',
        );
      }
    } catch (err) {
      app.log.error({ err }, 'tickIntegrationHealth error');
    }
  };

  const tickSilentAi = async () => {
    if (stopping || silentAiRunning) return;
    silentAiRunning = true;
    try {
      const result = await checkSilentAi({
        supabase: getSupabase(),
        thresholdMinutes: env.SILENT_AI_THRESHOLD_MINUTES,
        log: app.log as unknown as {
          info: (obj: unknown, msg?: string) => void;
          warn: (obj: unknown, msg?: string) => void;
          error: (obj: unknown, msg?: string) => void;
        },
      });
      if (result.silent > 0 || result.errors > 0) {
        app.log.info({ ...result }, 'silent-ai-check completed');
      }
      // 2026-12-28 — y a la entrenadora, con más margen, si su tenant lo tiene encendido.
      await alertTrainerUnanswered({
        supabase: getSupabase(),
        log: app.log as unknown as {
          warn: (obj: unknown, msg?: string) => void;
          error: (obj: unknown, msg?: string) => void;
        },
      });
    } catch (err) {
      app.log.error({ err }, 'tickSilentAi error');
    } finally {
      silentAiRunning = false;
    }
  };

  const tickSpendGuard = async () => {
    if (stopping || spendGuardRunning) return;
    spendGuardRunning = true;
    try {
      const result = await checkTenantSpend({
        supabase: getSupabase(),
        alertUsdPerHour: env.SPEND_ALERT_USD_PER_HOUR,
        pauseUsdPerHour: env.SPEND_PAUSE_USD_PER_HOUR,
        log: app.log as unknown as {
          info: (obj: unknown, msg?: string) => void;
          warn: (obj: unknown, msg?: string) => void;
          error: (obj: unknown, msg?: string) => void;
        },
      });
      if (result.tenantsOverAlert > 0 || result.errors > 0) {
        app.log.info({ ...result }, 'spend-guard completed');
      }
    } catch (err) {
      app.log.error({ err }, 'tickSpendGuard error');
    } finally {
      spendGuardRunning = false;
    }
  };

  const tickCalendarSync = async () => {
    if (stopping || calendarSyncRunning) return;
    calendarSyncRunning = true;
    try {
      const supabase = getSupabase();
      const result = await syncCalendarAppointments({
        supabase,
        log: app.log as unknown as {
          info: (obj: unknown, msg?: string) => void;
          warn: (obj: unknown, msg?: string) => void;
          error: (obj: unknown, msg?: string) => void;
        },
      });
      if (
        result.created > 0 ||
        result.updated > 0 ||
        result.rematched > 0 ||
        result.cancelled > 0 ||
        result.errors.length > 0
      ) {
        app.log.info(
          {
            tenantsScanned: result.tenantsScanned,
            tenantsWithoutClient: result.tenantsWithoutClient,
            calendarsScanned: result.calendarsScanned,
            fetched: result.fetched,
            created: result.created,
            updated: result.updated,
            rematched: result.rematched,
            cancelled: result.cancelled,
            unmatched: result.unmatched,
            errors: result.errors.length,
          },
          'calendar-sync completed',
        );
      }
      if (result.errors.length > 0) {
        app.log.warn({ errors: result.errors.slice(0, 5) }, 'calendar-sync: errors');
      }
    } catch (err) {
      app.log.error({ err }, 'tickCalendarSync error');
    } finally {
      calendarSyncRunning = false;
    }
  };

  const tickTurnRecovery = async () => {
    if (stopping || turnRecoveryRunning) return;
    turnRecoveryRunning = true;
    try {
      const redis = getRedis();
      await recoverNoCreditTurns({
        supabase: getSupabase(),
        queue: {
          isPending: (id) => isDebouncePending(redis, id),
          claim: async (id, ttlSeconds) =>
            (await redis.set(`fyzon:turn-recovery:${id}`, '1', 'EX', ttlSeconds, 'NX')) === 'OK',
          requeue: async (id) => {
            await clearDebounceFailures(redis, id);
            await enqueueDebounce(redis, id, 1);
          },
        },
        log: app.log as unknown as {
          info: (obj: unknown, msg?: string) => void;
          warn: (obj: unknown, msg?: string) => void;
        },
      });
    } catch (err) {
      app.log.error({ err }, 'tickTurnRecovery error');
    } finally {
      turnRecoveryRunning = false;
    }
  };

  const tickDailyHealth = async () => {
    if (stopping || dailyHealthRunning) return;
    dailyHealthRunning = true;
    try {
      const redis = getRedis();
      await runDailyHealthReport({
        supabase: getSupabase(),
        hourLocal: env.DAILY_HEALTH_REPORT_HOUR,
        // Un parte por día: la clave vive 2 días. Sin Redis no se manda (mejor
        // un día sin parte que uno repetido cada 15 min).
        claimDay: async (day) =>
          (await redis.set(`fyzon:daily-health:${day}`, '1', 'EX', 2 * 24 * 3600, 'NX')) === 'OK',
        log: app.log as unknown as {
          info: (obj: unknown, msg?: string) => void;
          warn: (obj: unknown, msg?: string) => void;
        },
      });
    } catch (err) {
      app.log.error({ err }, 'tickDailyHealth error');
    } finally {
      dailyHealthRunning = false;
    }
  };

  app.addHook('onReady', async () => {
    // Abre la conexión a Redis ya, no con el primer webhook: sin cola offline,
    // un comando que llega antes de que la conexión esté lista falla al momento.
    getRedis();
    debounceTimer = setInterval(tickDebounce, DEBOUNCE_TICK_MS);
    // SPIKE Trigger.dev (2026-05-19): si TRIGGER_OUTBOUND_ENABLED=true, el envío
    // de mensajes lo gestiona la task `outboundBatchTick` en Trigger; aquí lo
    // saltamos para evitar doble envío. Default OFF → comportamiento idéntico al previo.
    if (!env.TRIGGER_OUTBOUND_ENABLED) {
      outboundTimer = setInterval(tickOutbound, OUTBOUND_TICK_MS);
    }
    notifyTimer = setInterval(tickNotify, NOTIFY_TICK_MS);
    inactivityTimer = setInterval(tickInactivity, INACTIVITY_TICK_MS);
    autoFollowupTimer = setInterval(tickAutoFollowup, AUTO_FOLLOWUP_TICK_MS);
    integrationHealthTimer = setInterval(tickIntegrationHealth, INTEGRATION_HEALTH_TICK_MS);
    if (env.SILENT_AI_ALERT_ENABLED) {
      silentAiTimer = setInterval(tickSilentAi, SILENT_AI_TICK_MS);
    }
    if (env.SPEND_GUARD_ENABLED) {
      spendGuardTimer = setInterval(tickSpendGuard, SPEND_GUARD_TICK_MS);
    }
    if (env.CALENDAR_SYNC_ENABLED) {
      calendarSyncFirstTimer = setTimeout(() => {
        void tickCalendarSync();
      }, CALENDAR_SYNC_FIRST_DELAY_MS);
      calendarSyncTimer = setInterval(tickCalendarSync, CALENDAR_SYNC_TICK_MS);
    }
    if (env.TURN_RECOVERY_ENABLED) {
      turnRecoveryTimer = setInterval(tickTurnRecovery, TURN_RECOVERY_TICK_MS);
    }
    if (env.DAILY_HEALTH_REPORT_ENABLED) {
      dailyHealthTimer = setInterval(tickDailyHealth, DAILY_HEALTH_TICK_MS);
    }
    app.log.info(
      {
        debounceMs: DEBOUNCE_TICK_MS,
        outboundMs: env.TRIGGER_OUTBOUND_ENABLED ? 'managed_by_trigger_dev' : OUTBOUND_TICK_MS,
        notifyMs: NOTIFY_TICK_MS,
        inactivityMs: INACTIVITY_TICK_MS,
        autoFollowupMs: AUTO_FOLLOWUP_TICK_MS,
        integrationHealthMs: INTEGRATION_HEALTH_TICK_MS,
        silentAiMs: env.SILENT_AI_ALERT_ENABLED ? SILENT_AI_TICK_MS : 'disabled',
        spendGuardMs: env.SPEND_GUARD_ENABLED ? SPEND_GUARD_TICK_MS : 'disabled',
        conversationMaxAiTurns24h: env.CONVERSATION_MAX_AI_TURNS_24H,
        calendarSyncMs: env.CALENDAR_SYNC_ENABLED ? CALENDAR_SYNC_TICK_MS : 'disabled',
        turnRecoveryMs: env.TURN_RECOVERY_ENABLED ? TURN_RECOVERY_TICK_MS : 'disabled',
        dailyHealthMs: env.DAILY_HEALTH_REPORT_ENABLED ? DAILY_HEALTH_TICK_MS : 'disabled',
      },
      'cron-scheduler started',
    );
  });

  app.addHook('onClose', async () => {
    stopping = true;
    if (debounceTimer) clearInterval(debounceTimer);
    if (outboundTimer) clearInterval(outboundTimer);
    if (notifyTimer) clearInterval(notifyTimer);
    if (inactivityTimer) clearInterval(inactivityTimer);
    if (autoFollowupTimer) clearInterval(autoFollowupTimer);
    if (integrationHealthTimer) clearInterval(integrationHealthTimer);
    if (silentAiTimer) clearInterval(silentAiTimer);
    if (spendGuardTimer) clearInterval(spendGuardTimer);
    if (calendarSyncFirstTimer) clearTimeout(calendarSyncFirstTimer);
    if (calendarSyncTimer) clearInterval(calendarSyncTimer);
    if (turnRecoveryTimer) clearInterval(turnRecoveryTimer);
    if (dailyHealthTimer) clearInterval(dailyHealthTimer);
    app.log.info('cron-scheduler stopped');
  });
}
