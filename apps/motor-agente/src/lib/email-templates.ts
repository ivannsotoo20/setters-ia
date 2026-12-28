import { env } from '../config/env.js';
import { renderEmailShell, escapeHtml } from './email-shell.js';

/**
 * Templates HTML para notificaciones email al trainer.
 *
 * Hito 11 (2026-05-11): refactor para usar el shell común `email-shell.ts`,
 * alineado visualmente con los emails del panel (Reset Password, Invite, etc.).
 * Mismo logo Fyzon CDN, mismo footer, misma paleta light professional.
 *
 * Cada template recibe `{tenantName, payload}` y devuelve `{subject, html}`.
 * El payload es el JSONB de notification_events.payload, con campos esperados
 * según el event_type.
 */

// Sprint 2.5b/A: `error_motor` removido del set público.
// Sprint Iota.5 PR-D: añadido `integration_down`.
export type NotificationEventType =
  | 'handoff'
  | 'qualified'
  | 'appointment_booked'
  | 'descalified'
  | 'paused_by_rule'
  | 'integration_down';

export interface RenderedEmail {
  subject: string;
  html: string;
}

export interface RenderArgs {
  tenantName: string;
  /** Contenido de notification_events.payload (estructura variable por event_type). */
  payload: Record<string, unknown>;
  /** Nombre del trainer para saludo personalizado en el email. */
  trainerName?: string | null;
}

const esc = escapeHtml;

function panelUrl(path: string): string {
  const base = env.PANEL_PUBLIC_URL.replace(/\/$/, '');
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Bloque "field" reutilizable: `Label: value` con tipografía secundaria. */
function field(label: string, value: unknown): string {
  if (value == null || value === '') return '';
  return `<p style="margin:6px 0;font-size:14px;color:#374151;">
      <span style="color:#6b7280;">${esc(label)}:</span>
      <strong style="margin-left:6px;color:#0f172a;">${esc(value)}</strong>
    </p>`;
}

/** Greeting block: "Hola Iván," — vacío si no hay trainerName. */
function greeting(trainerName?: string | null): string {
  if (!trainerName) return '';
  return `<p style="margin:0 0 14px 0;color:#374151;font-size:15px;line-height:1.65;">Hola ${esc(trainerName)},</p>`;
}

/** Tag pequeña arriba del título con el nombre del tenant. */
function tenantContext(tenantName: string, eventLabel: string): string {
  return `Aviso del setter · ${eventLabel} · ${tenantName}`;
}

// =============================================================================
// Templates por event_type
// =============================================================================

function renderHandoff(args: RenderArgs): RenderedEmail {
  if (args.payload.kind === CHAT_UNANSWERED_KIND) return renderUnansweredChats(args);
  const p = args.payload;
  const conversationId = p.conversation_id as number | undefined;
  const leadName = (p.lead_first_name as string | undefined) ?? 'Lead sin nombre';
  const handoffCause = (p.handoff_cause as string | undefined) ?? '(no especificada)';
  const lastMessage = (p.last_message_excerpt as string | undefined) ?? '';

  const subject = `Handoff a humano · ${leadName}`;
  const body = `${greeting(args.trainerName)}<p style="margin:0 0 14px 0;color:#374151;font-size:15px;line-height:1.65;">La IA ha pasado la conversación con <strong style="color:#0f172a;">${esc(leadName)}</strong> a ti.</p>
${field('Causa del handoff', handoffCause)}
${lastMessage ? `<div style="margin:14px 0;padding:14px;background:#f8fafc;border-left:3px solid #10b981;border-radius:4px;font-size:14px;color:#374151;font-style:italic;line-height:1.5;">"${esc(lastMessage)}"</div>` : ''}`;

  return {
    subject,
    html: renderEmailShell({
      audience: 'trainer',
      variant: 'notification',
      preheader: `${leadName} necesita tu atención — handoff de la IA.`,
      badge: tenantContext(args.tenantName, 'Handoff'),
      title: `Handoff: ${leadName}`,
      body,
      cta: conversationId
        ? { url: panelUrl(`/conversations/${conversationId}`), label: 'Ver conversación' }
        : undefined,
      showCopyUrl: false,
      manageNotificationsUrl: panelUrl('/settings/preferences'),
    }),
  };
}

/** 2026-12-28 — `payload.kind` del aviso de `services/trainer-unanswered-alert.ts`. */
export const CHAT_UNANSWERED_KIND = 'chat_unanswered';

const UNANSWERED_MAX_LISTED = 25;

/**
 * Chats que la IA no ha contestado, para la entrenadora: quién, dónde y hasta
 * cuándo. Uno por persona; el conjunto (varias a la vez) va sin nombres.
 */
function renderUnansweredChats(args: RenderArgs): RenderedEmail {
  const p = args.payload;
  const convs = Array.isArray(p.conversations)
    ? (p.conversations as Array<Record<string, unknown>>)
    : [];
  const one = convs.length === 1;
  const name = String(p.lead_first_name ?? 'Una persona');
  const subject = one
    ? `${name} está esperando respuesta`
    : `${convs.length} personas están esperando respuesta`;
  const url = (c: Record<string, unknown>) => panelUrl(`/conversations/${Number(c.conversation_id)}`);
  const channel = (c: Record<string, unknown>) =>
    CHANNEL_LABELS[String(c.channel_type ?? '')] ?? String(c.channel_type ?? '—');

  const detail = one
    ? `${field('Canal', channel(convs[0]!))}
${field('Escribió', madridTime(convs[0]!.last_lead_at))}
${field('Contéstale antes de', madridTime(convs[0]!.reply_before))}`
    : `<ul style="margin:0 0 14px 0;padding-left:20px;color:#374151;font-size:14px;line-height:1.6;">${convs
        .slice(0, UNANSWERED_MAX_LISTED)
        .map(
          (c) =>
            `<li style="margin:6px 0;"><a href="${esc(url(c))}" style="color:#0f172a;">${esc(channel(c))}, escribió ${esc(madridTime(c.last_lead_at))}</a> · contéstale antes de ${esc(madridTime(c.reply_before))}</li>`,
        )
        .join('')}</ul>${
        convs.length > UNANSWERED_MAX_LISTED
          ? `<p style="margin:0 0 14px 0;color:#374151;font-size:14px;">Y ${convs.length - UNANSWERED_MAX_LISTED} más en el panel.</p>`
          : ''
      }`;

  const body = `${greeting(args.trainerName)}<p style="margin:0 0 14px 0;color:#374151;font-size:15px;line-height:1.65;">${
    one
      ? `La IA no ha podido contestar a <strong style="color:#0f172a;">${esc(name)}</strong>. Escríbele tú, por favor.`
      : 'La IA no ha podido contestar a estas personas. Escríbeles tú, por favor.'
  }</p>
${detail}
<p style="margin:14px 0 0 0;color:#6b7280;font-size:13px;line-height:1.6;">Las horas son de España. Fyzon también ha recibido un aviso para revisar qué ha pasado.</p>`;

  return {
    subject,
    html: renderEmailShell({
      audience: 'trainer',
      variant: 'notification',
      preheader: one ? 'La IA no ha podido contestarle.' : 'La IA no ha podido contestarles.',
      badge: tenantContext(args.tenantName, 'Sin respuesta'),
      title: subject,
      body,
      cta: one
        ? { url: url(convs[0]!), label: 'Abrir la conversación' }
        : { url: panelUrl('/conversations'), label: 'Abrir conversaciones' },
      showCopyUrl: false,
      manageNotificationsUrl: panelUrl('/settings/preferences'),
    }),
  };
}

function renderQualified(args: RenderArgs): RenderedEmail {
  const p = args.payload;
  const conversationId = p.conversation_id as number | undefined;
  const leadName = (p.lead_first_name as string | undefined) ?? 'Lead sin nombre';
  const phone = p.lead_phone as string | undefined;
  const phase = p.conversation_phase as number | undefined;

  const subject = `Lead cualificado · ${leadName}`;
  const body = `${greeting(args.trainerName)}<p style="margin:0 0 14px 0;color:#374151;font-size:15px;line-height:1.65;"><strong style="color:#0f172a;">${esc(leadName)}</strong> acaba de cualificar como lead caliente.</p>
${field('Teléfono', phone)}
${field('Fase alcanzada', phase != null ? `F${phase}` : '')}`;

  return {
    subject,
    html: renderEmailShell({
      audience: 'trainer',
      variant: 'notification',
      preheader: `${leadName} ha cualificado — revisa la conversación.`,
      badge: tenantContext(args.tenantName, 'Lead cualificado'),
      title: `Lead cualificado: ${leadName}`,
      body,
      cta: conversationId
        ? { url: panelUrl(`/conversations/${conversationId}`), label: 'Ver conversación' }
        : undefined,
      showCopyUrl: false,
      manageNotificationsUrl: panelUrl('/settings/preferences'),
    }),
  };
}

function renderAppointmentBooked(args: RenderArgs): RenderedEmail {
  const p = args.payload;
  const conversationId = p.conversation_id as number | null | undefined;
  const leadName = (p.lead_first_name as string | undefined) ?? 'Lead sin nombre';
  const appointmentTime = p.appointment_time as string | undefined;
  const calendarName = p.calendar_name as string | undefined;
  const channelKind = p.channel_kind as string | null | undefined;
  const channelHandle = p.channel_handle as string | null | undefined;
  const leadPhone = p.lead_phone as string | null | undefined;
  const contactEmail = p.contact_email as string | null | undefined;
  const isUnmatched = p.unmatched === true;

  const channelLabel = formatChannelLabel(channelKind ?? undefined, channelHandle ?? undefined);
  const formattedTime = formatAppointmentTime(appointmentTime);
  const channelSuffix = channelKind ? ` · ${labelForKind(channelKind)}` : '';

  const subject = isUnmatched
    ? `Cita agendada (sin matchear) · revisar`
    : `Cita agendada · ${leadName}${channelSuffix}`;

  const intro = isUnmatched
    ? `Alguien ha agendado en tu calendario pero <strong style="color:#0f172a;">no hemos podido matchearlo a ningún lead de tu pipeline</strong>. Revisa los datos:`
    : `<strong style="color:#0f172a;">${esc(leadName)}</strong> ha agendado una llamada contigo.`;

  const body = `${greeting(args.trainerName)}<p style="margin:0 0 14px 0;color:#374151;font-size:15px;line-height:1.65;">${intro}</p>
${field('Cuándo', formattedTime)}
${field('Calendario', calendarName)}
${channelLabel ? field('Canal', channelLabel) : ''}
${isUnmatched && leadPhone ? field('Teléfono GHL', leadPhone) : ''}
${isUnmatched && contactEmail ? field('Email GHL', contactEmail) : ''}`;

  const ctaUrl = conversationId
    ? panelUrl(`/conversations/${conversationId}`)
    : panelUrl('/calendars');
  const ctaLabel = conversationId ? 'Ver conversación' : 'Ver en Calendarios';

  return {
    subject,
    html: renderEmailShell({
      audience: 'trainer',
      variant: 'notification',
      preheader: isUnmatched
        ? `Booking huérfano — revisa quién agendó.`
        : `${leadName} agendó una cita${channelKind ? ` desde ${labelForKind(channelKind)}` : ''}.`,
      badge: tenantContext(args.tenantName, isUnmatched ? 'Booking sin matchear' : 'Cita agendada'),
      title: isUnmatched ? 'Cita agendada (sin matchear)' : `Cita agendada con ${leadName}`,
      body,
      cta: { url: ctaUrl, label: ctaLabel },
      showCopyUrl: false,
      manageNotificationsUrl: panelUrl('/settings/preferences'),
    }),
  };
}

const CHANNEL_LABEL_MAP: Record<string, string> = {
  whatsapp: 'WhatsApp',
  instagram_dm: 'Instagram',
  facebook_messenger: 'Facebook',
};

function labelForKind(kind: string): string {
  return CHANNEL_LABEL_MAP[kind] ?? kind;
}

function formatChannelLabel(kind?: string, handle?: string): string | null {
  if (!kind) return null;
  const k = labelForKind(kind);
  return handle ? `${k} · ${handle}` : k;
}

function formatAppointmentTime(iso?: string): string | undefined {
  if (!iso) return undefined;
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return new Intl.DateTimeFormat('es-ES', {
      timeZone: 'Europe/Madrid',
      dateStyle: 'full',
      timeStyle: 'short',
    }).format(d);
  } catch {
    return iso;
  }
}

function renderDescalified(args: RenderArgs): RenderedEmail {
  const p = args.payload;
  const conversationId = p.conversation_id as number | undefined;
  const leadName = (p.lead_first_name as string | undefined) ?? 'Lead sin nombre';
  const cause = p.descalification_cause as string | undefined;

  const subject = `Lead descalificado · ${leadName}`;
  const body = `${greeting(args.trainerName)}<p style="margin:0 0 14px 0;color:#374151;font-size:15px;line-height:1.65;">La IA ha descalificado a <strong style="color:#0f172a;">${esc(leadName)}</strong> con un cierre cálido.</p>
${field('Causa', cause)}`;

  return {
    subject,
    html: renderEmailShell({
      audience: 'trainer',
      variant: 'notification',
      preheader: `${leadName} no califica — cierre cálido.`,
      badge: tenantContext(args.tenantName, 'Lead descalificado'),
      title: `Lead descalificado: ${leadName}`,
      body,
      cta: conversationId
        ? { url: panelUrl(`/conversations/${conversationId}`), label: 'Ver conversación' }
        : undefined,
      showCopyUrl: false,
      manageNotificationsUrl: panelUrl('/settings/preferences'),
    }),
  };
}

function renderPausedByRule(args: RenderArgs): RenderedEmail {
  const p = args.payload;
  const conversationId = p.conversation_id as number | undefined;
  const leadName = (p.lead_first_name as string | undefined) ?? 'Lead sin nombre';
  const reason = (p.reason as string | undefined) ?? 'mensaje manual del trainer';

  const subject = `IA pausada · ${leadName}`;
  const body = `${greeting(args.trainerName)}<p style="margin:0 0 14px 0;color:#374151;font-size:15px;line-height:1.65;">La IA dejó de responder en la conversación con <strong style="color:#0f172a;">${esc(leadName)}</strong>.</p>
${field('Motivo', reason)}
<p style="margin:14px 0 0 0;font-size:13px;color:#6b7280;line-height:1.55;">Para reactivar, abre la conversación en el panel y pulsa <em>"Reactivar IA"</em>.</p>`;

  return {
    subject,
    html: renderEmailShell({
      audience: 'trainer',
      variant: 'notification',
      preheader: `La IA dejó de responder en la conversación con ${leadName}.`,
      badge: tenantContext(args.tenantName, 'IA pausada'),
      title: `IA pausada: ${leadName}`,
      body,
      cta: conversationId
        ? { url: panelUrl(`/conversations/${conversationId}`), label: 'Ver conversación' }
        : undefined,
      showCopyUrl: false,
      manageNotificationsUrl: panelUrl('/settings/preferences'),
    }),
  };
}

/**
 * Sprint Iota.5 PR-D — alerta de integración caída (sin webhooks > threshold red).
 * Payload esperado:
 *   - integration_account_id, provider, channel_type, last_webhook_at, threshold_hours.
 */
function renderIntegrationDown(args: RenderArgs): RenderedEmail {
  const p = args.payload;
  const provider = (p.provider as string | undefined) ?? '(desconocido)';
  const channelType = (p.channel_type as string | null | undefined) ?? null;
  const lastWebhookAt = (p.last_webhook_at as string | null | undefined) ?? null;
  const thresholdHours = (p.threshold_hours as number | undefined) ?? 72;

  const providerLabel =
    provider === 'ghl'
      ? 'GoHighLevel'
      : provider === 'ycloud'
        ? 'YCloud'
        : provider === 'manychat'
          ? 'ManyChat'
          : provider === 'meta_cloud'
            ? 'Meta Cloud'
            : provider;
  const channelLabel = channelType === 'whatsapp'
    ? 'WhatsApp'
    : channelType === 'instagram_dm'
      ? 'Instagram'
      : channelType === 'facebook_messenger'
        ? 'Facebook Messenger'
        : null;

  const lastSeenText = lastWebhookAt
    ? new Date(lastWebhookAt).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })
    : 'nunca';

  const subject = `[Fyzon] Integración ${providerLabel} sin actividad`;
  const body = `${greeting(args.trainerName)}<p style="margin:0 0 14px 0;color:#374151;font-size:15px;line-height:1.65;">Tu conector <strong style="color:#0f172a;">${esc(providerLabel)}</strong>${channelLabel ? ` (${esc(channelLabel)})` : ''} lleva más de <strong>${thresholdHours}h</strong> sin recibir webhooks.</p>
${field('Último webhook', lastSeenText)}
${field('Threshold rojo', `${thresholdHours}h`)}
<p style="margin:14px 0;color:#374151;font-size:14px;line-height:1.6;">Si esto es esperado (estás de viaje, sin campañas activas), ignora este aviso. Si no, revisa:</p>
<ul style="margin:0 0 14px 0;padding-left:20px;color:#374151;font-size:14px;line-height:1.6;">
  <li>La automation en el panel del proveedor sigue activa.</li>
  <li>La URL de webhook apunta al motor Fyzon vigente.</li>
  <li>El token / API key no ha caducado ni se ha revocado.</li>
</ul>`;

  return {
    subject,
    html: renderEmailShell({
      audience: 'trainer',
      variant: 'notification',
      preheader: `${providerLabel} sin webhooks hace >${thresholdHours}h`,
      badge: tenantContext(args.tenantName, 'Integración caída'),
      title: subject,
      body,
      cta: { url: panelUrl('/settings/integrations?tab=health'), label: 'Ver dashboard' },
      showCopyUrl: false,
      manageNotificationsUrl: panelUrl('/settings/preferences'),
    }),
  };
}

// =============================================================================
// Avisos técnicos para la agencia (Iván), no para el entrenador
// =============================================================================
//
// 2026-10-20 — el "canal admin separado" que dejó pendiente el Sprint 2.5b/A al
// sacar `error_motor` del set público. Estos eventos los envía notify-trainer a
// los agency admins (`profiles.is_agency_admin`), nunca al trainer.

export type AgencyNotificationEventType = 'error_motor';

export const AGENCY_NOTIFICATION_EVENT_TYPES: ReadonlySet<string> = new Set<AgencyNotificationEventType>([
  'error_motor',
]);

const CHANNEL_LABELS: Record<string, string> = {
  whatsapp: 'WhatsApp',
  instagram_dm: 'Instagram',
  facebook_messenger: 'Facebook',
};

function madridTime(iso: unknown): string {
  const t = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(t)) return '—';
  return new Date(t).toLocaleString('es-ES', {
    timeZone: 'Europe/Madrid',
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

/** Aviso de IA muda (services/silent-ai-check.ts). */
function renderAiSilent(args: RenderArgs): RenderedEmail {
  const p = args.payload;
  const total = Number(p.total_silent ?? 0);
  const fresh = Number(p.new_silent ?? 0);
  const threshold = Number(p.threshold_minutes ?? 15);
  const convs = Array.isArray(p.conversations)
    ? (p.conversations as Array<Record<string, unknown>>)
    : [];

  const subject = `[Fyzon] La IA no contesta en ${args.tenantName}: ${total} ${
    total === 1 ? 'conversación' : 'conversaciones'
  } sin respuesta`;

  const items = convs
    .map((c) => {
      const id = Number(c.conversation_id);
      const channel = CHANNEL_LABELS[String(c.channel_type ?? '')] ?? String(c.channel_type ?? '—');
      return `<li style="margin:4px 0;"><a href="${esc(panelUrl(`/conversations/${id}`))}" style="color:#0f172a;">#${esc(id)}</a> · ${esc(channel)} · último mensaje del lead: ${esc(madridTime(c.last_lead_at))}</li>`;
    })
    .join('');

  const body = `<p style="margin:0 0 14px 0;color:#374151;font-size:15px;line-height:1.65;">Hay <strong style="color:#0f172a;">${esc(total)}</strong> ${
    total === 1 ? 'conversación' : 'conversaciones'
  } con la IA activa y mensajes del lead sin respuesta desde hace más de <strong>${esc(threshold)} min</strong>${
    fresh < total ? ` (${esc(fresh)} ${fresh === 1 ? 'nueva' : 'nuevas'} desde el último aviso)` : ''
  }. Más antiguo: ${esc(madridTime(p.oldest_unanswered_at))} (hora de Madrid).</p>
<ul style="margin:0 0 14px 0;padding-left:20px;color:#374151;font-size:14px;line-height:1.6;">${items}</ul>
<p style="margin:14px 0 6px 0;color:#374151;font-size:14px;line-height:1.6;">Qué mirar primero:</p>
<ul style="margin:0 0 14px 0;padding-left:20px;color:#374151;font-size:14px;line-height:1.6;">
  <li><code>https://setter.fyzon.es/health</code>: <code>redis_reachable</code>, <code>debounce_overdue</code>, <code>debounce_deferred_in_memory</code>.</li>
  <li>En el VPS, <code>docker ps</code>: ¿Redis y el motor arriba?</li>
  <li>Logs del motor: <code>processDebounced failed</code>, <code>debounce:</code>, <code>[redis]</code>.</li>
</ul>
<p style="margin:0;color:#6b7280;font-size:13px;line-height:1.6;">No se vuelve a avisar de estas conversaciones salvo que el lead escriba de nuevo.</p>`;

  return {
    subject,
    html: renderEmailShell({
      audience: 'admin',
      variant: 'notification',
      preheader: `${total} sin respuesta de la IA en ${args.tenantName}`,
      badge: tenantContext(args.tenantName, 'IA muda'),
      title: subject,
      body,
      cta: { url: panelUrl('/conversations'), label: 'Abrir conversaciones' },
      showCopyUrl: false,
    }),
  };
}

/**
 * Frenos de gasto y turnos abandonados (2026-11-12): `spend_spike`,
 * `conversation_turn_cap` (services/spend-guard.ts) y `ai_turn_abandoned`
 * (services/debounce-failure.ts). El payload trae `what_happened` en claro.
 */
const GUARD_TITLES: Record<string, (p: Record<string, unknown>) => { label: string; subject: string }> = {
  spend_spike: (p) => ({
    label: p.action === 'paused' ? 'IA apagada por gasto' : 'Gasto alto',
    subject:
      p.action === 'paused'
        ? `IA APAGADA por gasto: ${String(p.spend_last_hour_usd ?? '?')} $ en la última hora`
        : `Gasto alto del setter: ${String(p.spend_last_hour_usd ?? '?')} $ en la última hora`,
  }),
  conversation_turn_cap: (p) => ({
    label: 'Tope de turnos',
    subject: `Conversación #${String(p.conversation_id ?? '?')} pausada: ${String(p.turns_24h ?? '?')} turnos en 24 h`,
  }),
  ai_turn_abandoned: (p) => ({
    label: 'Turno abandonado',
    subject: `La IA no pudo responder en la conversación #${String(p.conversation_id ?? '?')} tras ${String(p.attempts ?? '?')} intentos`,
  }),
  // 2026-12-09 (services/no-credit-alert.ts).
  anthropic_no_credit: () => ({
    label: 'Sin saldo',
    subject: 'Sin saldo en Anthropic: la IA no está contestando',
  }),
  // 2026-12-28 (services/webhook-rejected-alert.ts).
  ghl_webhook_rejected: () => ({
    label: 'Mensajes rechazados',
    subject: 'La IA no recibe Instagram ni Facebook: firma de GoHighLevel rechazada',
  }),
};

/**
 * Parte diario del setter (2026-12-09, services/daily-health-report.ts): lo que
 * hay que revisar de las últimas 24 h y las cifras del día.
 */
function renderDailyHealth(args: RenderArgs): RenderedEmail {
  const p = args.payload;
  const findings = Array.isArray(p.findings) ? p.findings.map(String) : [];
  const m = (p.metrics ?? {}) as Record<string, unknown>;
  const core =
    findings.length === 0
      ? 'Parte diario del setter: todo en orden'
      : `Parte diario del setter: ${findings.length} ${findings.length === 1 ? 'cosa' : 'cosas'} a revisar`;
  const subject = `[Fyzon] ${core} · ${args.tenantName}`;
  const list =
    findings.length === 0
      ? '<p style="margin:0 0 14px 0;color:#374151;font-size:15px;line-height:1.65;">Últimas 24 h sin incidencias.</p>'
      : `<ul style="margin:0 0 14px 0;padding-left:20px;color:#374151;font-size:15px;line-height:1.65;">${findings
          .map((f) => `<li style="margin:0 0 6px 0;">${esc(f)}</li>`)
          .join('')}</ul>`;
  const notes = Array.isArray(p.notes) ? p.notes.map(String) : [];
  const notesHtml = notes
    .map((n) => `<p style="margin:0 0 14px 0;color:#374151;font-size:15px;line-height:1.65;">${esc(n)}</p>`)
    .join('');
  const body = `${list}${notesHtml}
${field('Turnos del setter', m.turns)}
${field('Turnos fallidos', m.failed_turns)}
${field('Mensajes de leads', m.lead_messages)}
${field('Esperando respuesta ahora', m.waiting_now)}
${field('Gasto real (USD)', m.real_usd)}
${field('Media diaria de los 7 días anteriores (USD)', m.avg_real_usd_7d)}
${field('Simulaciones (USD)', m.sim_usd)}
${field('Llamadas rechazadas por saldo', m.no_credit_calls)}`;
  return {
    subject,
    html: renderEmailShell({
      audience: 'admin',
      variant: 'notification',
      preheader: core,
      badge: tenantContext(args.tenantName, 'Parte diario'),
      title: core,
      body,
      cta: { url: panelUrl('/conversations'), label: 'Abrir conversaciones' },
      showCopyUrl: false,
    }),
  };
}

function renderGuardAlert(kind: string, args: RenderArgs): RenderedEmail {
  const p = args.payload;
  const { label, subject: core } = GUARD_TITLES[kind]!(p);
  const subject = `[Fyzon] ${core} · ${args.tenantName}`;
  const conversationId = Number(p.conversation_id);
  const hasConversation = Number.isFinite(conversationId) && conversationId > 0;
  const body = `<p style="margin:0 0 14px 0;color:#374151;font-size:15px;line-height:1.65;">${esc(
    String(p.what_happened ?? ''),
  )}</p>
${field('Gasto última hora (USD)', p.spend_last_hour_usd)}
${field('Umbral de aviso (USD/h)', p.alert_usd_per_hour)}
${field('Umbral de apagado (USD/h)', p.pause_usd_per_hour)}
${field('Turnos en 24 h', p.turns_24h)}
${field('Tope de turnos', p.max_turns_24h)}
${field('Intentos', p.attempts)}
${field('Último error', p.error)}`;
  return {
    subject,
    html: renderEmailShell({
      audience: 'admin',
      variant: 'notification',
      preheader: core,
      badge: tenantContext(args.tenantName, label),
      title: core,
      body,
      cta: hasConversation
        ? { url: panelUrl(`/conversations/${conversationId}`), label: 'Abrir la conversación' }
        : { url: panelUrl('/conversations'), label: 'Abrir conversaciones' },
      showCopyUrl: false,
    }),
  };
}

/** Cualquier otro `error_motor`: el payload tal cual, para no perderlo. */
function renderGenericMotorError(args: RenderArgs): RenderedEmail {
  const subject = `[Fyzon] Aviso técnico del motor en ${args.tenantName}`;
  const body = `<pre style="margin:0;white-space:pre-wrap;font-size:12px;color:#374151;">${esc(
    JSON.stringify(args.payload, null, 2),
  )}</pre>`;
  return {
    subject,
    html: renderEmailShell({
      audience: 'admin',
      variant: 'notification',
      preheader: subject,
      badge: tenantContext(args.tenantName, 'Aviso técnico'),
      title: subject,
      body,
      showCopyUrl: false,
    }),
  };
}

export function renderAgencyEmailTemplate(
  _eventType: AgencyNotificationEventType,
  args: RenderArgs,
): RenderedEmail {
  if (args.payload.kind === 'ai_silent') return renderAiSilent(args);
  if (args.payload.kind === 'daily_health') return renderDailyHealth(args);
  const kind = String(args.payload.kind ?? '');
  if (kind in GUARD_TITLES) return renderGuardAlert(kind, args);
  return renderGenericMotorError(args);
}

// =============================================================================
// Dispatcher
// =============================================================================

export function renderEmailTemplate(
  eventType: NotificationEventType,
  args: RenderArgs,
): RenderedEmail {
  switch (eventType) {
    case 'handoff':
      return renderHandoff(args);
    case 'qualified':
      return renderQualified(args);
    case 'appointment_booked':
      return renderAppointmentBooked(args);
    case 'descalified':
      return renderDescalified(args);
    case 'paused_by_rule':
      return renderPausedByRule(args);
    case 'integration_down':
      return renderIntegrationDown(args);
  }
}
