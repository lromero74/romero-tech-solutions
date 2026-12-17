/**
 * Alert Escalation Service
 * Monitors unacknowledged alerts and automatically escalates them according to escalation policies
 */

import { query } from '../config/database.js';
import { emailService } from './emailService.js';
import { twilioService } from './twilioService.js';
import { websocketService } from './websocketService.js';
import { alertNotificationService } from './alertNotificationService.js';
import { processBackupMetric, processCertificatePayload, CERT_CHECK_TYPE } from './backupCertAlerts.js';
import { processDeviceOfflineSweep as runDeviceOfflineSweep } from './deviceOfflineAlerts.js';
import { markAlertIfSuppressed } from './maintenanceWindowService.js';
import { fireIncidentForAlert } from './alertIncidentService.js';
import { normalizeEscalationSteps } from './escalationSteps.js';
import { getEscalationSettings } from './alertRuleSettings.js';

// Severity → channel default for health-check alerts. The actual delivery is
// driven by per-subscriber preferences (alert_subscribers / client_alert_subscriptions);
// this map only decides whether to FIRE at all from a check_result.
const HEALTH_CHECK_FIRE_SEVERITIES = new Set(['warning', 'critical']);

// Agent Stage-1 health checks (accepted by the agent check-result route). An open alert for one of
// these dedupes REGARDLESS of age: an ongoing condition is one open alert, not a new one every few
// hours. It is resolved by resolveClearedHealthCheckAlerts when the check changes severity/passes.
export const STAGE1_HEALTH_CHECK_TYPES = new Set([
  // Stage 1
  'reboot_pending', 'time_drift', 'crashdumps', 'top_processes',
  'listening_ports', 'update_history_failures', 'domain_status', 'mapped_drives',
  // Stage 2.4 / 2.5 / 2.6
  'battery_health', 'power_policy', 'gpu_status',
  // Stage 3.7 / 3.5 / 3.2
  'certificate_expiry', 'scheduled_tasks', 'peripherals',
  // Stage 3.6 / 3.3 / 3.4
  'logon_history', 'browser_extensions', 'license_keys'
]);

// Dedupe window for every OTHER caller (metric_anomaly_*, stat_anomaly_*, stat_trend_*): don't fire
// the same (agent, check_type, severity) twice inside this period unless the prior alert was resolved.
const HEALTH_CHECK_DEDUPE_HOURS = 4;

// In-process memo of (alert, step) claims; see AlertEscalationService._stepClaims.
const STEP_CLAIM_TTL_MS = 10 * 60 * 1000;

// Per (alert, step, recipient, channel): at most this many failed attempts, at least this long apart.
// Only a 'sent'/'delivered' row (or a recent 'pending' one, or a deliberate 'skipped: ' row) counts as done.
export const MAX_SEND_ATTEMPTS = 3;
export const RETRY_BACKOFF_MINUTES = 10;
const SKIPPED_PREFIX = 'skipped: ';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** A non-empty human reason for any thrown value (Twilio throws plain objects with .error/.userMessage, not Errors). */
export function describeSendError(err) {
  let msg = '';
  if (typeof err === 'string') msg = err;
  else if (err && typeof err === 'object') {
    msg = err.message || err.error || err.userMessage || '';
    if (err.userMessage && err.userMessage !== msg) msg = msg ? `${err.userMessage}: ${msg}` : err.userMessage;
    if (err.code) msg += ` (code ${err.code})`;
  }
  msg = String(msg || '').trim() || 'unknown send failure (no error detail)';
  return msg.slice(0, 500);
}

/**
 * The ONE place escalation wording lives (swappable for a shared alert presentation).
 * Pure. Every dynamic value (title/description/device come from the DB/agents) is HTML-escaped in `html`.
 * @returns {{subject:string,text:string,html:string,sms:string,websocket:object}}
 */
export function buildEscalationMessage(alert, step, employee, opts = {}) {
  const oneLine = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
  const severity = oneLine(alert?.severity || 'unknown').toUpperCase();
  const title = oneLine(alert?.alert_title || 'Alert');
  const device = oneLine(alert?.agent_name || 'Unknown device');
  const description = String(alert?.alert_description || '').trim();
  const stepNo = step?.order;
  const mins = Number.isFinite(Number(opts.minutesElapsed)) ? Math.floor(Number(opts.minutesElapsed))
    : Math.floor(Number(alert?.minutes_unacknowledged) || 0);
  const name = oneLine(`${employee?.first_name || ''} ${employee?.last_name || ''}`);
  const rawUrl = opts.dashboardUrl || '';
  const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : '';
  const headline = `[ESCALATED] ${severity}: ${title}`;
  const summary = `${severity} alert "${title}" on ${device} has been unacknowledged for ${mins} minutes and was escalated to you.`;
  const subject = `${headline} on ${device}`.slice(0, 200);
  const text = [
    headline,
    `Device: ${device}`,
    summary,
    `Description: ${description || 'No description provided.'}`,
    `Escalation step ${stepNo}`,
    url ? `Dashboard: ${url}` : '',
  ].filter(Boolean).join('\n');
  const html = `<!DOCTYPE html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#333;">
<h2>${escapeHtml(headline)}</h2>
${name ? `<p>Hello ${escapeHtml(name)},</p>` : ''}
<p><strong>Device:</strong> ${escapeHtml(device)}</p>
<p>${escapeHtml(summary)}</p>
<p><strong>Description:</strong> ${escapeHtml(description || 'No description provided.')}</p>
<p><strong>Escalation step ${escapeHtml(stepNo)}</strong></p>
${url ? `<p><a href="${escapeHtml(url)}">Open the dashboard</a></p>` : ''}
</body></html>`;
  const sms = `${headline} on ${device} (step ${stepNo}, ${mins} min unacknowledged). Check the dashboard.`.slice(0, 300);
  const websocket = {
    type: 'alert:escalated',
    data: {
      alert: {
        id: alert?.id, alert_name: title, agent_name: device, severity: alert?.severity,
        triggered_at: alert?.triggered_at, description, metric_type: alert?.metric_type,
      },
      escalation: { step_number: stepNo, minutes_unacknowledged: mins },
      headline, summary,
    },
  };
  return { subject, text, html, sms, websocket };
}

// Friendly labels for the alert message body. New check_types added in later
// stages must extend this map (or fall back to a humanized snake_case).
const HEALTH_CHECK_LABELS = Object.freeze({
  reboot_pending: 'Reboot pending',
  time_drift: 'System clock drift',
  crashdumps: 'Crash dumps detected',
  top_processes: 'Top resource consumers',
  listening_ports: 'Listening ports changed',
  update_history_failures: 'OS update failure',
  domain_status: 'Domain join status',
  mapped_drives: 'Mapped drive issue',
  backup_issues: 'Backup issues detected',
  stat_anomaly_cpu_percent: 'Unusual CPU usage',
  stat_anomaly_memory_percent: 'Unusual memory usage',
  stat_anomaly_disk_percent: 'Unusual disk usage',
  stat_trend_disk_percent: 'Disk filling up',
  stat_trend_memory_percent: 'Memory climbing',
});

export { normalizeEscalationSteps };

class AlertEscalationService {
  constructor() {
    // Keys we've already warned about this process, so a broken policy/alert
    // does not spam the log every 5 minutes.
    this._warnedNoSteps = new Set();
    // Injectable DB access (tests swap this for a fake); production uses the pool.
    this._query = (text, params) => query(text, params);
    // Defence in depth against double-notifying: `${alertId}:${stepOrder}` -> claim time (ms).
    // Set BEFORE anything is sent, so even a DB hiccup (failed idempotency read or failed
    // notification-log write) cannot make this process send the same step twice in 10 minutes.
    this._stepClaims = new Map();
    // Injectable senders (tests swap these); production uses the real singletons.
    this._senders = { emailService, twilioService, websocketService };
  }

  _stepRecentlyClaimed(alertId, stepOrder, now = Date.now()) {
    for (const [k, t] of this._stepClaims) {
      if (now - t >= STEP_CLAIM_TTL_MS) this._stepClaims.delete(k);
    }
    return this._stepClaims.has(`${alertId}:${stepOrder}`);
  }

  _claimStep(alertId, stepOrder, now = Date.now()) {
    this._stepClaims.set(`${alertId}:${stepOrder}`, now);
  }

  async _escalationEnabled() {
    return (await getEscalationSettings((text, params) => this._query(text, params))).enabled === true;
  }

  _warnOnce(key, message) {
    if (this._warnedNoSteps.has(key)) return;
    this._warnedNoSteps.add(key);
    console.warn(message);
  }

  /**
   * Main entry point - check for alerts that need escalation
   * Called by scheduled job every 5 minutes
   */
  async checkForEscalation() {
    try {
      // Master switch (system_settings 'alert_escalation', seeded OFF by migration 102): while off,
      // nothing is escalated or sent. Fail-safe: a read error also means OFF.
      if (!(await this._escalationEnabled())) {
        this._warnOnce('escalation-switch-off', 'ℹ️  Alert escalation is switched off (system_settings alert_escalation); no escalations will be sent');
        return { checked: 0, escalated: 0, disabled: true };
      }

      console.log('🔍 Checking for alerts needing escalation...');

      // Get all enabled escalation policies
      const policies = await this._getActivePolicies();

      if (policies.length === 0) {
        console.log('ℹ️  No active escalation policies configured');
        return { checked: 0, escalated: 0 };
      }

      console.log(`📋 Found ${policies.length} active escalation policies`);

      let totalChecked = 0;
      let totalEscalated = 0;

      // Process each policy
      for (const policy of policies) {
        const result = await this._processPolicyEscalations(policy);
        totalChecked += result.checked;
        totalEscalated += result.escalated;
      }

      console.log(`✅ Escalation check complete: ${totalChecked} alerts checked, ${totalEscalated} escalations triggered`);

      return { checked: totalChecked, escalated: totalEscalated };
    } catch (error) {
      console.error('❌ Error during escalation check:', error);
      throw error;
    }
  }

  /**
   * Get all active escalation policies
   */
  async _getActivePolicies() {
    try {
      const sql = `
        SELECT * FROM alert_escalation_policies
        WHERE enabled = true
        ORDER BY trigger_after_minutes ASC
      `;

      const result = await this._query(sql);
      return result.rows;
    } catch (error) {
      console.error('❌ Error fetching active policies:', error);
      throw error;
    }
  }

  /**
   * Process escalations for a single policy
   */
  async _processPolicyEscalations(policy) {
    try {
      console.log(`📝 Processing policy: "${policy.policy_name}"`);

      // A policy with no usable steps can never escalate anything; skip it
      // before querying alerts (warn once per policy per process).
      if (normalizeEscalationSteps(policy.escalation_steps).length === 0) {
        this._warnOnce(
          `policy:${policy.id}`,
          `⚠️  Escalation policy "${policy.policy_name}" (id ${policy.id}) has no usable escalation_steps; skipping its escalations`
        );
        return { checked: 0, escalated: 0 };
      }

      // Find alerts that need escalation for this policy
      const alerts = await this._findAlertsNeedingEscalation(policy);

      if (alerts.length === 0) {
        return { checked: 0, escalated: 0 };
      }

      console.log(`⚠️  Found ${alerts.length} alerts needing escalation`);

      let escalatedCount = 0;

      for (const alert of alerts) {
        const escalated = await this._escalateAlert(alert, policy);
        if (escalated) {
          escalatedCount++;
        }
      }

      return { checked: alerts.length, escalated: escalatedCount };
    } catch (error) {
      console.error(`❌ Error processing policy "${policy.policy_name}":`, error);
      return { checked: 0, escalated: 0 };
    }
  }

  /**
   * Find alerts that meet escalation criteria for this policy
   */
  async _findAlertsNeedingEscalation(policy) {
    try {
      // The schema column is `severity_levels` (a TEXT[]). Two original bugs
      // here: (1) read `policy.trigger_severity` which doesn't exist, throwing
      // `Cannot read properties of undefined (reading 'map')`. (2) Even after
      // the rename, the prior code built `severityPlaceholders` (never used)
      // and used `$${severity_levels.length + 2}` for the duration filter,
      // which produced wrong placeholder numbers — the array goes through as
      // $1 (a single bound value, not unfolded), so the duration is just $2.
      const sql = `
        SELECT
          ah.*,
          ad.device_name as agent_name,
          ad.os_type as agent_os,
          EXTRACT(EPOCH FROM (NOW() - ah.triggered_at)) / 60 as minutes_unacknowledged
        FROM alert_history ah
        LEFT JOIN agent_devices ad ON ah.agent_id = ad.id
        WHERE ah.acknowledged_at IS NULL
          AND ah.resolved_at IS NULL
          AND ah.suppressed_by_maintenance = false
          AND ah.severity = ANY($1::text[])
          AND EXTRACT(EPOCH FROM (NOW() - ah.triggered_at)) / 60 >= $2
        ORDER BY ah.triggered_at ASC
      `;

      const values = [policy.severity_levels, policy.trigger_after_minutes];

      const result = await this._query(sql, values);
      return result.rows;
    } catch (error) {
      console.error('❌ Error finding alerts needing escalation:', error);
      throw error;
    }
  }

  /**
   * Escalate a single alert according to policy
   */
  async _escalateAlert(alert, policy) {
    try {
      console.log(`📢 Escalating alert ${alert.id}: ${alert.alert_title}`);

      const minutesElapsed = Math.floor(alert.minutes_unacknowledged);

      const steps = normalizeEscalationSteps(policy.escalation_steps);
      if (steps.length === 0) {
        this._warnOnce(
          `alert:${policy.id}:${alert.id}`,
          `⚠️  Alert ${alert.id}: escalation policy "${policy.policy_name}" has no usable escalation_steps; skipping`
        );
        return false;
      }

      // Every step whose time has come, earliest first. At most ONE not-yet-executed step runs per
      // cycle per alert (earliest unexecuted due step), so step 1 is never skipped because step 2 is
      // also due, and a long-open alert cannot fire N steps in a single cycle.
      const dueSteps = this._dueEscalationSteps(steps, minutesElapsed, policy.trigger_after_minutes);

      if (dueSteps.length === 0) {
        console.log(`ℹ️  No escalation step applicable for alert ${alert.id} (${minutesElapsed} minutes elapsed)`);
        return false;
      }

      let step = null;
      let employees = [];
      let plan = [];
      for (const candidate of dueSteps) {
        if (this._stepRecentlyClaimed(alert.id, candidate.order)) continue;
        let found;
        try {
          found = await this._findEmployeesWithRoles(candidate.escalate_to_roles);
        } catch (lookupError) {
          this._warnOnce(`emp:${alert.id}:${candidate.order}`, `⚠️  Escalation staff lookup failed for alert ${alert.id} step ${candidate.order}; skipping: ${lookupError.message}`);
          return false;
        }
        // One notification set per person even if several of the step's roles match them.
        const candidateEmployees = [...new Map(found.map(e => [e.id, e])).values()];
        let candidatePlan = [];
        try {
          if (candidateEmployees.length > 0) {
            const rows = await this._loadStepDeliveryRows(alert.id, candidate.order);
            candidatePlan = this._planStepSends(alert.id, candidate, candidateEmployees, rows);
          }
        } catch (checkError) {
          // FAIL CLOSED: if we cannot prove the step has not run, do not notify anyone this cycle.
          this._warnOnce(
            `idem:${alert.id}:${candidate.order}`,
            `⚠️  Escalation idempotency check failed for alert ${alert.id} step ${candidate.order}; skipping (fail closed): ${checkError.message}`
          );
          return false;
        }
        // No staff at all keeps the old behaviour (step selected, then logged and skipped below);
        // otherwise the step is pending only while some recipient/channel still needs a (re)send.
        if (candidateEmployees.length === 0 || candidatePlan.length > 0) {
          step = candidate;
          employees = candidateEmployees;
          plan = candidatePlan;
          break;
        }
      }

      if (!step) {
        console.log(`ℹ️  All due escalation steps already executed for alert ${alert.id}`);
        return false;
      }

      console.log(`📊 Executing escalation step ${step.order} for alert ${alert.id}`);

      if (employees.length === 0) {
        console.log(`⚠️  No employees found with roles: ${step.escalate_to_roles.join(', ')}`);
        return false;
      }

      console.log(`👥 Found ${employees.length} employees to notify`);

      // Claim BEFORE sending (see _stepClaims). The claim window equals the retry backoff, so it never blocks a due retry.
      this._claimStep(alert.id, step.order);

      let notificationsSent = 0;
      for (const employee of employees) {
        const channels = new Set(plan.filter(p => p.employee.id === employee.id).map(p => p.channel));
        if (channels.size === 0) continue;
        const sent = await this._sendEscalationNotification(alert, employee, step, policy, minutesElapsed, channels);
        if (sent > 0) notificationsSent += sent;
      }

      console.log(`✅ Sent ${notificationsSent} escalation notifications for alert ${alert.id}`);

      return true;
    } catch (error) {
      console.error(`❌ Error escalating alert ${alert.id}:`, error);
      return false;
    }
  }

  /**
   * All steps whose time has been reached, ascending by order. The first step is due
   * `triggerAfterMinutes` after the alert fired; each later step is due `wait_minutes`
   * after the previous one (cumulative).
   */
  _dueEscalationSteps(steps, minutesElapsed, triggerAfterMinutes) {
    const sortedSteps = normalizeEscalationSteps(steps).sort((a, b) => a.order - b.order);
    const due = [];
    let cumulativeTime = Number(triggerAfterMinutes) || 0;
    sortedSteps.forEach((step, i) => {
      if (i > 0) cumulativeTime += step.wait_minutes;
      if (minutesElapsed >= cumulativeTime) due.push(step);
    });
    // Due times are monotonic, so `due` is already a prefix of the sorted steps.
    return due;
  }

  /**
   * The latest step that is due (null when none is). Kept for callers/tests that want the
   * "current" step; _escalateAlert itself walks _dueEscalationSteps.
   */
  _determineEscalationStep(steps, minutesElapsed, triggerAfterMinutes) {
    const due = this._dueEscalationSteps(steps, minutesElapsed, triggerAfterMinutes);
    return due.length ? due[due.length - 1] : null;
  }

  /**
   * Existing escalation rows for (alert, step), with their age in minutes (DB clock).
   * THROWS on a database error: the caller treats that as "unknown" and fails closed.
   */
  async _loadStepDeliveryRows(alertId, stepOrder) {
    const sql = `
      SELECT recipient_id, channel, status, error_message,
        EXTRACT(EPOCH FROM (NOW() - created_at)) / 60 AS age_minutes
      FROM alert_notifications
      WHERE alert_history_id = $1
        AND is_escalation = true
        AND escalation_level = $2
    `;
    const result = await this._query(sql, [alertId, stepOrder]);
    return result.rows;
  }

  /**
   * Pure per-channel state from that channel's rows: 'done' | 'wait' | 'exhausted' | 'go'.
   * done = a 'sent'/'delivered' row, a 'pending' row younger than the backoff, or a deliberate
   * 'skipped: ' row. Otherwise each failed/stale row is one attempt: 3 attempts -> exhausted,
   * and a retry is only due once the newest attempt is at least 10 minutes old.
   */
  _channelState(rows) {
    let attempts = 0;
    let newestAge = Infinity;
    for (const r of rows) {
      const age = Number(r.age_minutes);
      const safeAge = Number.isFinite(age) ? age : Infinity;
      if (r.status === 'sent' || r.status === 'delivered') return 'done';
      if (r.status === 'failed' && String(r.error_message || '').startsWith(SKIPPED_PREFIX)) return 'done';
      if (r.status === 'pending' && safeAge < RETRY_BACKOFF_MINUTES) return 'done';
      attempts++;
      newestAge = Math.min(newestAge, safeAge);
    }
    if (attempts >= MAX_SEND_ATTEMPTS) return 'exhausted';
    if (attempts > 0 && newestAge < RETRY_BACKOFF_MINUTES) return 'wait';
    return 'go';
  }

  /** Which (employee, channel) sends are due now for this step. Logs once when a channel gives up. */
  _planStepSends(alertId, step, employees, rows) {
    const plan = [];
    const channels = [['email', step.notify_email], ['sms', step.notify_sms], ['websocket', step.notify_websocket]]
      .filter(([, on]) => on === true).map(([c]) => c);
    for (const employee of employees) {
      for (const channel of channels) {
        const mine = rows.filter(r => r.recipient_id === employee.id && r.channel === channel);
        const state = this._channelState(mine);
        if (state === 'go') plan.push({ employee, channel });
        else if (state === 'exhausted') {
          this._warnOnce(`exhausted:${alertId}:${step.order}:${employee.id}:${channel}`,
            `⚠️  Escalation ${channel} for alert ${alertId} step ${step.order} to employee ${employee.id} failed ${MAX_SEND_ATTEMPTS} times; giving up`);
        }
      }
    }
    return plan;
  }

  /**
   * Find employees with specified roles
   */
  async _findEmployeesWithRoles(roles) {
    try {
      // Same eligibility as workflowService (is_active AND NOT soft_delete). soft_delete is
      // nullable, hence COALESCE. Vacation/out-sick are deliberately NOT filtered (no existing
      // pattern in the codebase; product decision pending).
      const sql = `
        SELECT DISTINCT
          e.id,
          e.email,
          e.phone,
          e.first_name,
          e.last_name
        FROM employees e
        JOIN employee_roles er ON e.id = er.employee_id
        JOIN roles r ON er.role_id = r.id
        WHERE r.name = ANY($1::text[])
          AND e.is_active = true
          AND COALESCE(e.soft_delete, false) = false
          AND e.email IS NOT NULL
      `;

      const result = await this._query(sql, [roles]);
      return result.rows;
    } catch (error) {
      console.error('❌ Error finding employees with roles:', error);
      throw error;
    }
  }

  /**
   * Send the requested channels (default: all the step enables) to one employee. Each channel is
   * independent (one failing never blocks the others) and this never throws.
   */
  async _sendEscalationNotification(alert, employee, step, policy, minutesElapsed, channels = null) {
    let notificationsSent = 0;
    try {
      const want = (c, enabled) => enabled === true && (!channels || channels.has(c));
      const message = buildEscalationMessage(alert, step, employee, {
        minutesElapsed,
        // FRONTEND_URL is the site ORIGIN: the bare origin renders the marketing landing page
        // (src/utils/routing.ts maps '/' to 'home'), so the link must carry the employee path.
        dashboardUrl: `${(process.env.FRONTEND_URL || 'https://romerotechsolutions.com').replace(/\/+$/, '')}/employee`,
      });
      const jobs = [];
      if (want('email', step.notify_email)) jobs.push(() => this._sendEscalationEmail(alert, employee, message, step));
      if (want('sms', step.notify_sms)) jobs.push(() => this._sendEscalationSMS(alert, employee, message, step));
      if (want('websocket', step.notify_websocket)) jobs.push(() => this._sendEscalationWebSocket(alert, employee, message, step));
      for (const job of jobs) {
        try {
          if (await job()) notificationsSent++;
        } catch (error) {
          console.error(`❌ Escalation channel failed for employee ${employee.id}:`, error);
        }
      }
    } catch (error) {
      console.error(`❌ Error sending escalation notification to ${employee?.email}:`, error);
    }
    return notificationsSent;
  }

  /** Run one channel send and record exactly one alert_notifications row with a reason on failure/skip. */
  async _deliver(alert, employee, step, channel, { email = null, phone = null }, send, skipReason = null, skippedAfterSend = null) {
    if (skipReason) {
      await this._logNotification(alert.id, 'employee', employee.id, email, phone, channel, 'failed', `${SKIPPED_PREFIX}${skipReason}`, step.order);
      console.warn(`⚠️  Escalation ${channel} to employee ${employee.id} skipped: ${skipReason}`);
      return false;
    }
    try {
      await send();
    } catch (error) {
      const reason = describeSendError(error);
      console.error(`❌ Escalation ${channel} to employee ${employee.id} failed: ${reason}`);
      await this._logNotification(alert.id, 'employee', employee.id, email, phone, channel, 'failed', reason, step.order);
      return false;
    }
    if (skippedAfterSend && skippedAfterSend()) {
      const why = 'employee has no connected dashboard session (websocket not delivered)';
      await this._logNotification(alert.id, 'employee', employee.id, email, phone, channel, 'failed', `${SKIPPED_PREFIX}${why}`, step.order);
      console.warn(`⚠️  Escalation ${channel} to employee ${employee.id} skipped: ${why}`);
      return false;
    }
    await this._logNotification(alert.id, 'employee', employee.id, email, phone, channel, 'sent', null, step.order);
    return true;
  }

  async _sendEscalationEmail(alert, employee, message, step) {
    return this._deliver(alert, employee, step, 'email', { email: employee.email }, () =>
      this._senders.emailService.sendRawEmail({
        // Same sender every other emailService email uses (SES_FROM_NAME/SES_FROM_EMAIL are set in prod);
        // EMAIL_FROM / noreply@ only as a fallback when SES_FROM_EMAIL is not configured.
        from: process.env.SES_FROM_EMAIL
          ? `"${process.env.SES_FROM_NAME || 'Romero Tech Solutions'}" <${process.env.SES_FROM_EMAIL}>`
          : (process.env.EMAIL_FROM || 'noreply@romerotechsolutions.com'),
        to: employee.email,
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
    employee.email ? null : 'employee has no email address');
  }

  async _sendEscalationSMS(alert, employee, message, step) {
    const twilio = this._senders.twilioService;
    let skip = null;
    if (!employee.phone) skip = 'employee has no phone number';
    else if (!twilio.isReady()) skip = 'SMS (Twilio) is not configured on this server';
    // twilioService.sendSMS normalises the number to E.164 and validates it.
    return this._deliver(alert, employee, step, 'sms', { phone: employee.phone || null },
      () => twilio.sendSMS(employee.phone, message.sms), skip);
  }

  async _sendEscalationWebSocket(alert, employee, message, step) {
    // Not connected is a deliberate skip (recorded 'skipped: ', never retried); a thrown error is a real failure.
    let offline = false;
    const sent = await this._deliver(alert, employee, step, 'websocket', {}, () => {
      if (!this._senders.websocketService.broadcastToEmployee(employee.id, message.websocket)) offline = true;
    }, null, () => offline);
    return sent && !offline;
  }

  /**
   * Log an escalation notification. is_escalation=true + escalation_level=step order are what
   * _wasStepAlreadyExecuted reads, so they are always written. (alert_notifications has no
   * policy/name/metadata columns; schema: migration 048.)
   */
  async _logNotification(
    alertId,
    recipientType,
    recipientId,
    recipientEmail,
    recipientPhone,
    channel,
    status,
    errorMessage,
    stepOrder
  ) {
    try {
      const sql = `
        INSERT INTO alert_notifications (
          alert_history_id,
          recipient_type,
          recipient_id,
          recipient_email,
          recipient_phone,
          channel,
          status,
          error_message,
          sent_at,
          failed_at,
          is_escalation,
          escalation_level
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8,
          CASE WHEN $9::boolean THEN NOW() END,
          CASE WHEN $10::boolean THEN NOW() END,
          true,
          $11
        )
      `;

      await this._query(sql, [
        alertId,
        recipientType,
        recipientId,
        recipientEmail,
        recipientPhone,
        channel,
        status,
        errorMessage,
        status === 'sent',
        status === 'failed',
        stepOrder,
      ]);
    } catch (error) {
      console.error('❌ Error logging escalation notification:', error);
      // Don't throw - logging failure shouldn't stop escalation (the in-process claim still
      // prevents a repeat send from this process).
    }
  }

  /**
   * Get escalation statistics
   */
  async getEscalationStats(startDate = null, endDate = null) {
    try {
      const conditions = ['is_escalation = true'];
      const values = [];
      let paramCount = 1;

      if (startDate) {
        conditions.push(`sent_at >= $${paramCount}`);
        values.push(startDate);
        paramCount++;
      }

      if (endDate) {
        conditions.push(`sent_at <= $${paramCount}`);
        values.push(endDate);
        paramCount++;
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const sql = `
        SELECT
          COUNT(*) as total_escalations,
          COUNT(CASE WHEN status = 'sent' THEN 1 END) as successful_escalations,
          COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed_escalations,
          COUNT(DISTINCT alert_history_id) as unique_alerts_escalated,
          COUNT(CASE WHEN channel = 'email' THEN 1 END) as email_escalations,
          COUNT(CASE WHEN channel = 'sms' THEN 1 END) as sms_escalations,
          COUNT(CASE WHEN channel = 'websocket' THEN 1 END) as websocket_escalations
        FROM alert_notifications
        ${whereClause}
      `;

      const result = await this._query(sql, values);
      return result.rows[0];
    } catch (error) {
      console.error('❌ Error fetching escalation stats:', error);
      throw error;
    }
  }
}

// =============================================================================
// Stage 1 Health-Check alert hookup
// =============================================================================

/**
 * Pure decision: should a check_result fire an alert at all?
 * Exported for unit testing.
 */
export function shouldFireHealthCheckAlert(severity) {
  return HEALTH_CHECK_FIRE_SEVERITIES.has(severity);
}

/**
 * Pure mapping: check_type → human-readable label.
 * Exported for unit testing.
 */
export function healthCheckLabel(checkType) {
  if (HEALTH_CHECK_LABELS[checkType]) return HEALTH_CHECK_LABELS[checkType];
  // Fallback: humanize snake_case for unknown future check types.
  return String(checkType || 'Health check')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

// Cached config_id for the seeded 'health_check' alert_configurations row.
// Lazy-loaded once per process; refreshed if a query returns null (in case
// migrations get re-run in a long-lived dev process).
let _healthCheckConfigId = null;
async function _getHealthCheckConfigId() {
  if (_healthCheckConfigId !== null) return _healthCheckConfigId;
  const { rows } = await query(
    `SELECT id FROM alert_configurations
      WHERE alert_type = 'health_check' AND alert_name = 'Stage 1 Health Check'
      LIMIT 1`
  );
  if (rows.length === 0) {
    console.warn('⚠️ Stage 1 Health Check alert_configurations row missing — health-check alerts will not reach client subscribers until migration 20260428_health_check_alert_config.sql is applied');
    return null;
  }
  _healthCheckConfigId = rows[0].id;
  return _healthCheckConfigId;
}

/**
 * Open (unresolved) health_check alert for (agent, check_type, severity), or empty rows.
 * Stage-1 check types match regardless of age (one open alert per ongoing condition); other types
 * (anomalies) only match inside HEALTH_CHECK_DEDUPE_HOURS. `run` is injectable for tests.
 */
export async function findOpenHealthCheckAlert(run, { agent_device_id, severity, check_type }) {
  const windowHours = STAGE1_HEALTH_CHECK_TYPES.has(check_type) ? null : String(HEALTH_CHECK_DEDUPE_HOURS);
  return run(
    `SELECT id
       FROM alert_history
      WHERE agent_id = $1
        AND alert_type = 'health_check'
        AND severity = $2
        AND (indicators_triggered ->> 'check_type') = $3
        AND ($4::text IS NULL OR triggered_at >= now() - ($4::text || ' hours')::interval)
        AND resolved_at IS NULL
      LIMIT 1`,
    [agent_device_id, severity, check_type, windowHours]
  );
}

/**
 * Auto-clear: resolve OPEN health_check alerts for (agent, check_type) whose severity differs from
 * the check's CURRENT severity (info resolves all; warning resolves critical; critical resolves
 * warning as superseded). Same-severity open alerts are untouched. No notifications; resolved_by
 * stays NULL. `run` is injectable for tests. Returns the resolved alert ids.
 */
export async function resolveClearedHealthCheckAlerts({ agent_device_id, check_type, severity }, run = query) {
  const { rows } = await run(
    `UPDATE alert_history
        SET resolved_at = now(),
            updated_at = now(),
            notes = COALESCE(notes || E'\\n', '') || $4
      WHERE agent_id = $1
        AND alert_type = 'health_check'
        AND (indicators_triggered ->> 'check_type') = $2
        AND severity <> $3
        AND resolved_at IS NULL
      RETURNING id`,
    [agent_device_id, check_type, severity, `Auto-resolved: check returned to ${severity}`]
  );
  return rows.map(r => r.id);
}

/**
 * Process a single agent_check_result and fire an alert if it crosses severity
 * threshold and isn't deduped.
 *
 * Hooks the existing alert_history → alertNotificationService.routeAlert() pipeline:
 *   - Skips silently for severity='info'.
 *   - Dedupes by (agent_id, check_type, severity). Stage-1 check types dedupe against any open alert
 *     regardless of age; other types (anomalies) only within HEALTH_CHECK_DEDUPE_HOURS.
 *     If a prior unresolved alert exists, no new row is inserted.
 *   - Inserts an alert_history row referencing the seeded 'health_check' config.
 *   - Calls alertNotificationService.routeAlert(insertedId) for delivery.
 *
 * @param {object} input
 * @param {string} input.agent_device_id
 * @param {string|null} input.business_id
 * @param {string} input.check_type
 * @param {string} input.severity         'info' | 'warning' | 'critical'
 * @param {object} input.payload          Original check_result payload
 * @param {string} [input.device_name]    For human-readable alert_title
 * @returns {{ fired: boolean, alertHistoryId: number|null, reason?: string }}
 */
async function processHealthCheckResult(input) {
  const { agent_device_id, business_id, check_type, severity, payload, device_name } = input;

  // certificate_expiry reports are expanded into one alert per certificate per
  // expiry band (see backupCertAlerts.js) instead of one aggregate alert.
  if (check_type === CERT_CHECK_TYPE) {
    const results = await processCertificatePayload(
      { agent_device_id, business_id, device_name, payload }, _backupCertDeps
    );
    const fired = results.filter(r => r && r.fired);
    return { fired: fired.length > 0, alertHistoryId: fired[0]?.alertHistoryId ?? null, count: fired.length };
  }

  if (!shouldFireHealthCheckAlert(severity)) {
    return { fired: false, alertHistoryId: null, reason: 'severity below threshold' };
  }

  // Dedupe: any unresolved health_check alert for the same (agent, check_type, severity)?
  // (callers that did their own dedupe pass skipDedupe)
  const dedupe = input.skipDedupe ? { rows: [] } : await findOpenHealthCheckAlert(query, {
    agent_device_id, severity, check_type,
  });
  if (dedupe.rows.length > 0) {
    return { fired: false, alertHistoryId: dedupe.rows[0].id, reason: 'deduped (already open)' };
  }

  const configId = input.alertConfigId ?? await _getHealthCheckConfigId();
  const label = input.label || healthCheckLabel(check_type);
  const deviceLabel = device_name || agent_device_id;
  const alertTitle = `${label} — ${severity}`;
  const alertDescription = input.description
    ? `${input.description} Device: ${deviceLabel}.`
    : `Stage 1 health check "${check_type}" reported severity=${severity} on device ${deviceLabel}.`;

  const insert = await query(
    `INSERT INTO alert_history (
        alert_config_id, agent_id, metric_type, alert_type, severity,
        indicator_count, indicators_triggered, alert_title, alert_description,
        triggered_at
      ) VALUES ($1, $2, 'health_check', 'health_check', $3,
                1, $4::jsonb, $5, $6, now())
      RETURNING id`,
    [
      configId,
      agent_device_id,
      severity,
      JSON.stringify({ check_type, payload, business_id }),
      alertTitle,
      alertDescription,
    ]
  );
  const alertHistoryId = insert.rows[0].id;

  // Maintenance window: recorded for history, but never routed. Alerts about a maintenance run
  // itself (input.bypassMaintenanceSuppression === true) must not be muted by that run's own window.
  if (input.bypassMaintenanceSuppression !== true
      && await markAlertIfSuppressed(query, alertHistoryId, agent_device_id)) {
    return { fired: false, alertHistoryId, reason: 'suppressed by maintenance window' };
  }

  // Internal alert incident (opt-in, fire-and-forget, never throws into this path).
  fireIncidentForAlert(query, alertHistoryId);

  // Fire-and-forget routing — failures inside notification dispatch shouldn't
  // block the original check_result write path. Errors are logged inside the
  // notification service.
  alertNotificationService.routeAlert(alertHistoryId).catch(err => {
    console.error(`❌ routeAlert failed for health_check alert ${alertHistoryId}:`, err);
  });

  return { fired: true, alertHistoryId };
}

// DB + fire dependencies handed to backupCertAlerts.js (avoids an import cycle).
const _backupCertDeps = {
  query: (...a) => query(...a),
  fire: (i) => processHealthCheckResult({ ...i, skipDedupe: true }),
};

/**
 * Raise a backup-issues alert from a metrics report (backups_with_issues > 0).
 * Deduped: one open alert per severity for 24h + 60 min post-resolve cooldown.
 */
async function processBackupMetricReport(input) {
  return processBackupMetric(input, _backupCertDeps);
}

const _deviceOfflineDeps = {
  query: (...a) => query(...a),
  fire: (i) => processHealthCheckResult({ ...i, skipDedupe: true }),
  resolve: (i) => resolveClearedHealthCheckAlerts(i),
};

/**
 * Sweep monitored devices: alert on long silence (30 min warning / 4 h critical), auto-resolve
 * when they report again. Called every minute from agentMonitoringService.checkAgentHeartbeats.
 */
export async function processDeviceOfflineSweep() {
  return runDeviceOfflineSweep(_deviceOfflineDeps);
}

// Attach to the singleton AFTER the class is instantiated below, so the method
// is reachable as alertEscalationService.processHealthCheckResult(...).
AlertEscalationService.prototype.processHealthCheckResult = processHealthCheckResult;
AlertEscalationService.prototype.processBackupMetricReport = processBackupMetricReport;

// Export singleton instance
export const alertEscalationService = new AlertEscalationService();
