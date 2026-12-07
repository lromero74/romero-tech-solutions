/**
 * Alert Email Templates
 * HTML and text templates for alert notifications (English for staff, en/es for clients).
 *
 * Every alert is laid out with the same skeleton as the web UI's alert card, produced by the
 * shared normalizer (utils/alertPresentation.js): headline, device line, one-sentence summary,
 * key facts, value-vs-limit bar, status, what to do next. ALL dynamic values are HTML-escaped
 * with utils/htmlEscape.js; nothing here trusts alert, device, business or recipient text.
 */

import { alertTranslationService } from '../services/alertTranslationService.js';
import { describeAlert, msgText } from '../utils/alertPresentation.js';
import { escapeHtml as esc } from '../utils/htmlEscape.js';

const TONE_COLOR = { critical: '#dc2626', high: '#ea580c', warning: '#f59e0b', info: '#2563eb', neutral: '#6b7280' };
const FACT_COLOR = { ok: '#047857', warn: '#b45309', bad: '#b91c1c', neutral: '#111827' };
const FACT_GLYPH = {
  cpu: '&#9881;', memory: '&#9638;', disk: '&#9707;', 'trend-up': '&#8599;', 'trend-down': '&#8600;', activity: '&#8767;',
  alert: '&#9888;', gauge: '&#9719;', target: '&#9678;', timer: '&#9202;', backup: '&#9729;', server: '&#9635;',
  certificate: '&#9993;', calendar: '&#9638;', shield: '&#9632;', clock: '&#9719;', refresh: '&#8635;', check: '&#10003;', note: '&#9998;',
};

const STYLE = `
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; background-color: #f5f5f5; margin: 0; padding: 0; }
    .container { max-width: 600px; margin: 20px auto; background-color: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 2px 4px rgba(0,0,0,0.1); }
    .content { padding: 24px 20px; }
    .chip { display: inline-block; padding: 3px 10px; border-radius: 12px; font-size: 12px; font-weight: 600; text-transform: uppercase; color: #ffffff; }
    .facts td { padding: 8px 10px; border: 1px solid #e5e7eb; background: #f9fafb; vertical-align: top; }
    .facts .label { font-size: 11px; color: #6b7280; text-transform: uppercase; }
    .facts .value { font-size: 15px; font-weight: 600; word-break: break-word; }
    .technical { margin-top: 16px; padding: 12px; background-color: #fef3c7; border-left: 4px solid #f59e0b; border-radius: 4px; }
    .technical pre { background: #ffffff; padding: 10px; border-radius: 4px; overflow-x: auto; font-size: 12px; white-space: pre-wrap; word-break: break-word; }
    .next { background: #eff6ff; padding: 12px 14px; border-radius: 4px; color: #1e3a8a; }
    .action-button { display: inline-block; background-color: #667eea; color: #ffffff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-weight: 600; margin-top: 16px; }
    .footer { background-color: #f9fafb; padding: 20px; text-align: center; font-size: 12px; color: #6b7280; border-top: 1px solid #e5e7eb; }
    .footer p { margin: 5px 0; }
`;

const safeJsonText = (v) => {
  if (v === null || v === undefined) return '';
  try {
    const parsed = typeof v === 'string' ? JSON.parse(v) : v;
    return JSON.stringify(parsed, null, 2);
  } catch {
    return String(v);
  }
};

/** HTML for the shared card body (everything between greeting and button). Exported for tests. */
export function renderAlertCardHtml(d, lang, { audience = 'staff', business = null } = {}) {
  const T = (msg) => esc(msgText(msg, lang));
  const staff = audience === 'staff';
  const color = TONE_COLOR[d.tone] || TONE_COLOR.neutral;
  const facts = d.facts.filter((f) => staff || !f.staffOnly);
  const cells = facts.map((f) => `<td><div class="label">${FACT_GLYPH[f.icon] || ''} ${T(f.label)}</div>
      <div class="value" style="color:${FACT_COLOR[f.tone] || FACT_COLOR.neutral}">${T(f.value)}</div></td>`);
  const rows = [];
  for (let i = 0; i < cells.length; i += 2) rows.push(`<tr>${cells.slice(i, i + 2).join('')}</tr>`);
  const pct = d.bar && d.bar.limit > 0 ? Math.max(0, Math.min(100, Math.round((d.bar.value / d.bar.limit) * 100))) : null;
  const bar = pct === null ? '' : `
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:12px 0"><tr>
        <td style="background:#e5e7eb;border-radius:4px;height:10px;font-size:0;line-height:0">
          <div style="width:${pct}%;background:${FACT_COLOR[d.bar.tone] === FACT_COLOR.neutral ? '#6b7280' : FACT_COLOR[d.bar.tone]};height:10px;border-radius:4px">&nbsp;</div>
        </td></tr></table>`;
  const where = [d.device, staff ? (business || d.business) : null].filter(Boolean).map(esc).join(' &middot; ');
  return `
      <div style="margin-bottom:8px"><span class="chip" style="background:${color}">${T(d.severityLabel)}</span></div>
      <h2 style="margin:4px 0 2px 0;font-size:20px">${T(d.title)}</h2>
      <p style="margin:0 0 12px 0;color:#6b7280;font-size:13px">${where}${where ? ' &middot; ' : ''}${T(d.status.text)}</p>
      <p style="font-size:16px">${T(d.summary)}</p>
      ${rows.length ? `<table role="presentation" class="facts" width="100%" cellspacing="6" cellpadding="0">${rows.join('')}</table>` : ''}
      ${bar}`;
}

function renderAlertCardText(d, lang, { audience = 'staff', business = null } = {}) {
  const T = (msg) => msgText(msg, lang);
  const staff = audience === 'staff';
  const where = [d.device, staff ? (business || d.business) : null].filter(Boolean).join(' / ');
  const lines = [`[${T(d.severityLabel).toUpperCase()}] ${T(d.title)}`, [where, T(d.status.text)].filter(Boolean).join(' - '), '', T(d.summary), ''];
  for (const f of d.facts.filter((x) => staff || !x.staffOnly)) lines.push(`- ${T(f.label)}: ${T(f.value)}`);
  return lines.join('\n');
}

const page = (lang, title, bodyHtml, footerLine, rights) => `
<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  <style>${STYLE}</style>
</head>
<body>
  <div class="container">
    <div class="content">
${bodyHtml}
    </div>
    <div class="footer">
      <p><strong>Romero Tech Solutions</strong></p>
      <p>${esc(footerLine)}</p>
      <p>&copy; 2025 Romero Tech Solutions. ${esc(rights)}</p>
    </div>
  </div>
</body>
</html>
  `.trim();

/**
 * Generate HTML email template for employee alert
 * @param {object} alert - Alert details (alert_history row + joins)
 * @param {string} recipientName - Recipient name
 * @param {string} dashboardUrl - URL to alert dashboard
 * @returns {string} HTML email content
 */
export function buildEmployeeAlertHTML(alert, recipientName, dashboardUrl = 'https://romerotechsolutions.com/employees') {
  const t = alertTranslationService;
  const d = describeAlert(alert);
  const technical = safeJsonText(alert.indicators_triggered);
  const body = `
      <p>${esc(t.t('en', 'greeting.employee', { name: recipientName }))}</p>
      ${renderAlertCardHtml(d, 'en', { audience: 'staff', business: alert.business_name })}
      ${alert.alert_description ? `<p><strong>${esc(t.t('en', 'labels.description'))}:</strong><br>${esc(alert.alert_description)}</p>` : ''}
      <p class="next"><strong>What to do next:</strong> ${esc(msgText(d.nextStep, 'en'))}</p>
      ${technical ? `<div class="technical"><strong>${esc(t.t('en', 'labels.technicalDetails'))}</strong><pre>${esc(technical)}</pre></div>` : ''}
      <a href="${esc(dashboardUrl)}" class="action-button">${esc(t.t('en', 'actions.viewDashboard'))}</a>`;
  return page('en', 'System Alert', body, 'Professional IT Support | Escondido, CA', 'All rights reserved.');
}

/**
 * Generate HTML email template for client alert. Admin-curated client display name/description
 * (alert_configurations.client_*) stay authoritative when present; the generated summary/facts
 * come from the shared normalizer in the recipient's language, with staff-only jargon hidden.
 */
export function buildClientAlertHTML(alert, recipientName, language = 'en', dashboardUrl = 'https://romerotechsolutions.com/clogin') {
  const t = alertTranslationService;
  const lang = language === 'es' ? 'es' : 'en';
  const d = describeAlert(alert);
  const curatedName = lang === 'es' ? alert.client_display_name_es : alert.client_display_name_en;
  const curatedDesc = lang === 'es' ? alert.client_description_es : alert.client_description_en;
  const card = renderAlertCardHtml(d, lang, { audience: 'client' });
  const headline = curatedName ? `<p style="margin:0 0 8px 0"><strong>${esc(t.t(lang, 'labels.alert'))}:</strong> ${esc(curatedName)}</p>` : '';
  const body = `
      <p>${esc(t.t(lang, 'greeting.customer'))}</p>
      <p><strong>${esc(t.t(lang, 'client.intro'))}</strong></p>
      ${headline}
      ${card}
      ${curatedDesc ? `<p><strong>${esc(t.t(lang, 'labels.description'))}:</strong><br>${esc(curatedDesc)}</p>` : ''}
      <p class="next"><strong>${esc(t.t(lang, 'phrases.whatThisMeans'))}</strong><br>${esc(msgText(d.nextStep, lang))}</p>
      <p>${esc(t.t(lang, 'phrases.pleaseContact'))}</p>
      <a href="${esc(dashboardUrl)}" class="action-button">${esc(t.t(lang, 'actions.viewDashboard'))}</a>`;
  return page(lang, t.t(lang, 'labels.alert'), body,
    lang === 'es' ? 'Soporte Profesional de TI | Escondido, CA' : 'Professional IT Support | Escondido, CA',
    lang === 'es' ? 'Todos los derechos reservados.' : 'All rights reserved.');
}

/** Plain text email for employee alert. */
export function buildEmployeeAlertText(alert, recipientName, dashboardUrl = 'https://romerotechsolutions.com/employees') {
  const t = alertTranslationService;
  const d = describeAlert(alert);
  const technical = safeJsonText(alert.indicators_triggered) || 'No additional technical details';
  return `
${t.t('en', 'greeting.employee', { name: recipientName })}

${renderAlertCardText(d, 'en', { audience: 'staff', business: alert.business_name })}

${alert.alert_description ? `${t.t('en', 'labels.description')}:\n${alert.alert_description}\n` : ''}
What to do next: ${msgText(d.nextStep, 'en')}

${t.t('en', 'labels.technicalDetails')}:
${technical}

${t.t('en', 'actions.viewDashboard')}: ${dashboardUrl}

---
Romero Tech Solutions
Professional IT Support | Escondido, CA
© 2025 Romero Tech Solutions. All rights reserved.
  `.trim();
}

/** Plain text email for client alert. */
export function buildClientAlertText(alert, recipientName, language = 'en', dashboardUrl = 'https://romerotechsolutions.com/clogin') {
  const t = alertTranslationService;
  const lang = language === 'es' ? 'es' : 'en';
  const d = describeAlert(alert);
  const curatedName = lang === 'es' ? alert.client_display_name_es : alert.client_display_name_en;
  const curatedDesc = lang === 'es' ? alert.client_description_es : alert.client_description_en;
  return `
${t.t(lang, 'greeting.customer')}

${t.t(lang, 'client.intro')}

${curatedName ? `${t.t(lang, 'labels.alert')}: ${curatedName}\n` : ''}${renderAlertCardText(d, lang, { audience: 'client' })}

${curatedDesc ? `${t.t(lang, 'labels.description')}:\n${curatedDesc}\n` : ''}
${t.t(lang, 'phrases.whatThisMeans')}
${msgText(d.nextStep, lang)}

${t.t(lang, 'phrases.pleaseContact')}

${t.t(lang, 'actions.viewDashboard')}: ${dashboardUrl}

---
Romero Tech Solutions
${lang === 'es' ? 'Soporte Profesional de TI | Escondido, CA' : 'Professional IT Support | Escondido, CA'}
© 2025 Romero Tech Solutions. ${lang === 'es' ? 'Todos los derechos reservados.' : 'All rights reserved.'}
  `.trim();
}
