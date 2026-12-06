// Single authoritative place for client-facing service-request status emails:
// created (for the client by staff / by the client), acknowledged, closed.
// One send per (service_request_id, event), enforced by an INSERT ... ON CONFLICT
// DO NOTHING claim on workflow_notification_log (unique index in migration 083).
import { getPool } from '../config/database.js';
import { timezoneService } from '../utils/timezoneUtils.js';
import { escapeHtml } from '../utils/htmlEscape.js';
import { sendClientStatusMail } from './workflowEmailService.js';
import { mintPayToken, buildPayUrl, PAYABLE_STATUSES } from './invoicePayTokens.js';

const PORTAL_URL = 'https://romerotechsolutions.com/clogin';
const EVENTS = ['created_for_client', 'created_by_client', 'acknowledged', 'closed'];
const LOCALES = { en: 'en-US', es: 'es-US' };

const STR = {
  en: {
    hello: n => `Hello ${n},`,
    request: 'Service request',
    title: 'Title', requested: 'Requested time', scheduled: 'Scheduled time', address: 'Service address',
    technician: 'Technician', summary: 'Summary of work', outcome: 'Outcome',
    portalCta: 'View in your portal',
    noPortal: 'Online tracking is available once you set up your account — we will send an invitation separately.',
    invoice: 'An invoice for this work is available in your portal.',
    payIntro: 'An invoice for this work is ready. You can pay it securely online — no account needed.',
    payCta: 'Pay your invoice online',
    footer: 'This is an automated notification from Romero Tech Solutions. Please do not reply to this email.',
    created_for_client: { subject: n => `We've set up service request #${n} for you`, head: "We've set up a service request for you", intro: 'Our team created the following service request on your behalf.' },
    created_by_client: { subject: n => `We received your request #${n}`, head: 'We received your request', intro: 'Thank you. We received your service request and will be in touch.' },
    acknowledged: { subject: n => `Service request #${n} acknowledged`, head: 'Your request was acknowledged', intro: t => t ? `${t} has acknowledged your service request and will begin work shortly.` : 'Our team has acknowledged your service request and will begin work shortly.' },
    closed: { subject: n => `Service request #${n} completed`, head: 'Your service request is complete', intro: 'Your service request has been closed. Thank you for choosing Romero Tech Solutions.' }
  },
  es: {
    hello: n => `Hola ${n},`,
    request: 'Solicitud de servicio',
    title: 'Título', requested: 'Hora solicitada', scheduled: 'Hora programada', address: 'Dirección del servicio',
    technician: 'Técnico', summary: 'Resumen del trabajo', outcome: 'Resultado',
    portalCta: 'Ver en su portal',
    noPortal: 'Podrá dar seguimiento en línea una vez que configure su cuenta — le enviaremos una invitación por separado.',
    invoice: 'Hay una factura de este trabajo disponible en su portal.',
    payIntro: 'Hay una factura de este trabajo lista. Puede pagarla de forma segura en línea — sin necesidad de una cuenta.',
    payCta: 'Pague su factura en línea',
    footer: 'Esta es una notificación automática de Romero Tech Solutions. Por favor no responda a este correo.',
    created_for_client: { subject: n => `Hemos creado la solicitud de servicio #${n} para usted`, head: 'Hemos creado una solicitud de servicio para usted', intro: 'Nuestro equipo creó la siguiente solicitud de servicio en su nombre.' },
    created_by_client: { subject: n => `Recibimos su solicitud #${n}`, head: 'Recibimos su solicitud', intro: 'Gracias. Recibimos su solicitud de servicio y nos pondremos en contacto.' },
    acknowledged: { subject: n => `Solicitud de servicio #${n} reconocida`, head: 'Su solicitud fue reconocida', intro: t => t ? `${t} ha reconocido su solicitud de servicio y comenzará el trabajo en breve.` : 'Nuestro equipo ha reconocido su solicitud de servicio y comenzará el trabajo en breve.' },
    closed: { subject: n => `Solicitud de servicio #${n} completada`, head: 'Su solicitud de servicio está completa', intro: 'Su solicitud de servicio ha sido cerrada. Gracias por elegir Romero Tech Solutions.' }
  }
};

/** A client without a password gets no portal link and no setup link, ever. */
export function canClientUsePortal(clientRow) {
  if (!clientRow) return false;
  if (typeof clientRow.has_password === 'boolean') return clientRow.has_password;
  return typeof clientRow.password_hash === 'string' && clientRow.password_hash.length > 0;
}

function formatBusinessTime(value, lang) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(LOCALES[lang], {
    timeZone: timezoneService.businessTimezone,
    weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
  });
}

function formatAddress(r) {
  const cityLine = [r.city, [r.state, r.zip_code].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [r.street, cityLine].filter(Boolean).join(', ') || null;
}

/** Pure: render one client status email. Only whitelisted fields are ever read. */
export function buildClientStatusEmail({ event, request, client, employee, portal, lang, payUrl = null }) {
  if (!EVENTS.includes(event)) throw new Error(`Unknown client status event: ${event}`);
  const L = STR[lang] || STR.en;
  const code = STR[lang] ? lang : 'en';
  const E = L[event];
  const techFirst = employee?.first_name || '';
  const intro = typeof E.intro === 'function' ? E.intro(techFirst) : E.intro;
  const number = request.request_number;

  const rows = [[L.title, request.title]];
  if (event === 'created_for_client') {
    rows.push([L.requested, formatBusinessTime(request.requested_datetime, code)]);
    rows.push([L.address, formatAddress(request)]);
    rows.push([L.technician, techFirst || null]);
  } else if (event === 'acknowledged') {
    rows.push([L.scheduled, formatBusinessTime(request.scheduled_datetime, code)]);
  } else if (event === 'closed') {
    rows.push([L.outcome, request.closure_reason]);
    rows.push([L.summary, request.resolution_summary]);
  }
  const shown = rows.filter(([, v]) => v);

  const extra = [];
  if (event === 'closed' && request.has_invoice && portal) extra.push(L.invoice);
  const tail = portal ? null : L.noPortal;
  // Pay link only for the closed email of a client without a portal login; the setup-later line stays.
  const pay = event === 'closed' && !portal && payUrl ? payUrl : null;

  const htmlRows = shown.map(([k, v]) =>
    `<p style="margin:6px 0;"><strong>${escapeHtml(k)}:</strong> ${escapeHtml(v)}</p>`).join('');
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="font-family: Arial, sans-serif; line-height:1.6; color:#333; max-width:600px; margin:0 auto; padding:20px;">
<div style="background-color:#f3f4f6; padding:20px; border-radius:8px;">
<h1 style="color:#1f2937; margin:0 0 20px 0;">${escapeHtml(E.head)}</h1>
<p>${escapeHtml(L.hello(client.first_name || ''))}</p>
<p>${escapeHtml(intro)}</p>
<div style="background:#fff; padding:16px; border-radius:8px; margin:16px 0;">
<h2 style="color:#3b82f6; margin-top:0;">${escapeHtml(L.request)} #${escapeHtml(number)}</h2>${htmlRows}</div>
${extra.map(t => `<p>${escapeHtml(t)}</p>`).join('')}
${portal ? `<p><a href="${PORTAL_URL}" style="display:inline-block; background:#3b82f6; color:#fff; padding:10px 18px; border-radius:6px; text-decoration:none;">${escapeHtml(L.portalCta)}</a></p>` : ''}
${pay ? `<p>${escapeHtml(L.payIntro)}</p><p><a href="${escapeHtml(pay)}" style="display:inline-block; background:#16a34a; color:#fff; padding:10px 18px; border-radius:6px; text-decoration:none;">${escapeHtml(L.payCta)}</a></p>` : ''}
${tail ? `<p>${escapeHtml(tail)}</p>` : ''}
<p style="margin-top:30px; color:#6b7280; font-size:12px;">${escapeHtml(L.footer)}</p>
</div></body></html>`;

  const text = [
    E.head, '', L.hello(client.first_name || ''), intro, '',
    `${L.request} #${number}`,
    ...shown.map(([k, v]) => `${k}: ${v}`),
    ...(extra.length ? ['', ...extra] : []),
    ...(portal ? ['', `${L.portalCta}: ${PORTAL_URL}`] : []),
    ...(pay ? ['', L.payIntro, `${L.payCta}: ${pay}`] : []),
    ...(tail ? ['', tail] : []),
    '', L.footer
  ].join('\n');

  return { subject: E.subject(number), html, text };
}

const REQUEST_SQL = `
  SELECT sr.id, sr.request_number, sr.title, sr.requested_datetime, sr.scheduled_datetime,
         sr.resolution_summary, sr.assigned_to_employee_id, sr.soft_delete,
         cr.reason_name AS closure_reason,
         sl.street, sl.city, sl.state, sl.zip_code,
         EXISTS (SELECT 1 FROM invoices i WHERE i.service_request_id = sr.id) AS has_invoice,
         u.id AS client_id, u.email AS client_email, u.first_name,
         u.language_preference,
         (u.password_hash IS NOT NULL AND u.password_hash <> '') AS has_password
  FROM service_requests sr
  JOIN users u ON u.id = sr.client_id
  LEFT JOIN service_locations sl ON sl.id = sr.service_location_id
  LEFT JOIN service_request_closure_reasons cr ON cr.id = COALESCE(sr.closure_reason_id, $2)
  WHERE sr.id = $1
`;

/**
 * Notify the client of a status event. Never throws. Resolves
 * { sent: boolean, reason?: string }. deps: { pool, sendMail } (injectable).
 */
export async function notifyClientOfEvent({ event, serviceRequestId, actorEmployeeId = null, closeReasonId = null }, deps = {}) {
  const triggerEvent = `client_status_${event}`;
  let pool = deps.pool;
  let claimed = false;
  try {
    if (!EVENTS.includes(event)) throw new Error(`Unknown client status event: ${event}`);
    pool = pool || await getPool();
    const sendMail = deps.sendMail || sendClientStatusMail;

    const { rows } = await pool.query(REQUEST_SQL, [serviceRequestId, closeReasonId]);
    const row = rows[0];
    if (!row || row.soft_delete) return { sent: false, reason: 'request_not_found' };
    const to = row.client_email;
    if (!to) return { sent: false, reason: 'no_client_email' };

    const techId = event === 'acknowledged' ? actorEmployeeId
      : event === 'created_for_client' ? row.assigned_to_employee_id : null;
    let employee = null;
    if (techId) {
      const e = await pool.query('SELECT first_name FROM employees WHERE id = $1', [techId]);
      employee = e.rows[0] ? { first_name: e.rows[0].first_name } : null;
    }

    const lang = row.language_preference === 'es' ? 'es' : 'en';
    const mail = buildClientStatusEmail({
      event, request: row, client: { first_name: row.first_name }, employee,
      portal: canClientUsePortal(row), lang
    });

    const claim = await pool.query(`
      INSERT INTO workflow_notification_log
        (service_request_id, trigger_event, notification_type, recipient_email, recipient_type, email_subject, delivery_status)
      VALUES ($1, $2, 'email', $3, 'client', $4, 'sent')
      ON CONFLICT DO NOTHING
      RETURNING id
    `, [serviceRequestId, triggerEvent, to, mail.subject]);
    if (claim.rows.length === 0) return { sent: false, reason: 'already_sent' };
    claimed = true;

    // Pay link: minted only AFTER the claim (a retry never mints twice); a failure never blocks the email.
    let finalMail = mail;
    if (event === 'closed' && row.has_invoice && !canClientUsePortal(row)) {
      try {
        const unpaid = await pool.query(
          `SELECT id FROM invoices
            WHERE service_request_id = $1 AND payment_status = ANY($2::text[]) AND total_amount > 0
            ORDER BY created_at DESC LIMIT 1`,
          [serviceRequestId, PAYABLE_STATUSES]
        );
        if (unpaid.rows[0]) {
          const mint = deps.mintPayToken || mintPayToken;
          const { token } = await mint((text, params) => pool.query(text, params), unpaid.rows[0].id, { createdByEmployeeId: actorEmployeeId });
          finalMail = buildClientStatusEmail({
            event, request: row, client: { first_name: row.first_name }, employee,
            portal: false, lang, payUrl: buildPayUrl(token)
          });
        }
      } catch (payError) {
        console.error(`⚠️ Pay link not added to closed email for ${serviceRequestId}:`, payError.message);
      }
    }

    await sendMail({ to, subject: finalMail.subject, html: finalMail.html, text: finalMail.text });
    return { sent: true };
  } catch (error) {
    console.error(`⚠️ Client ${event} notification failed for ${serviceRequestId}:`, error.message);
    if (claimed) {
      try {
        // Release the claim so a later retry can send (nothing was delivered).
        await pool.query('DELETE FROM workflow_notification_log WHERE service_request_id = $1 AND trigger_event = $2 AND recipient_type = \'client\'', [serviceRequestId, triggerEvent]);
      } catch (releaseError) {
        console.error('⚠️ Could not release client notification claim:', releaseError.message);
      }
    }
    return { sent: false, reason: claimed ? 'send_failed' : 'error' };
  }
}
