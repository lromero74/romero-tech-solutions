/**
 * Monthly report delivery + scheduling (Lane D1). Companion: monthlyReportService.js (pure builder/renderers),
 * migration 097 (businesses.monthly_report_enabled, monthly_report_log).
 *
 * SAFETY
 *  - DEFAULT OFF: only businesses with monthly_report_enabled = true are ever processed.
 *  - A month is sent AT MOST ONCE per business: runMonthlyCheck first INSERTs a monthly_report_log row
 *    (UNIQUE(business_id, period_start)) with ON CONFLICT DO NOTHING RETURNING; only the instance that gets a
 *    row back sends. Two backend instances, restarts or overlapping ticks therefore cannot double-send.
 *    Trade-off (deliberate): a crash or send failure after the claim is NOT retried automatically; the log row
 *    keeps its status ('sending' / 'failed' / 'partial') for staff to see.
 *  - Recipients: ACTIVE, email-verified client users of that business flagged is_primary_contact, each
 *    emailed individually (no shared To/Cc). No per-user opt-out column exists in the schema today; the
 *    per-business toggle is the opt-out and the email footer tells recipients how to ask for it.
 *  - Month boundaries are Pacific calendar months (timezoneService), never server-local Date methods.
 *  - Tests inject `sender`; this module never imports the SES service at load time.
 */
import { loadMonthlyReport, previousMonthPeriod, pacificYmd, renderReportHtml, renderReportText, reportSubject } from './monthlyReportService.js';

export const CHECK_INTERVAL_MS = 60 * 60 * 1000; // hourly
export const SEND_WINDOW_LAST_DAY = 3; // act only on Pacific day-of-month 1..3

export const SQL = {
  // $1 business, $2 period start date, $3 period end date. Returns a row only for the winner of the race.
  claim: `INSERT INTO monthly_report_log (business_id, period_start, period_end, status)
          VALUES ($1::uuid, $2::date, $3::date, 'sending')
          ON CONFLICT (business_id, period_start) DO NOTHING
          RETURNING id`,
  finish: `UPDATE monthly_report_log SET status = $2, recipient_count = $3, sent_at = NOW() WHERE id = $1`,
  enabledBusinesses: `SELECT id, business_name FROM businesses WHERE monthly_report_enabled = true AND is_active = true ORDER BY business_name`,
  recipients: `SELECT DISTINCT ON (lower(u.email)) u.id, u.email
                 FROM users u
                WHERE u.business_id = $1::uuid
                  AND u.is_active = true
                  AND u.is_primary_contact = true
                  AND u.email_verified = true
                  AND u.email IS NOT NULL AND btrim(u.email) <> ''
                ORDER BY lower(u.email), u.id`
};

const EMAIL_RE = /^[^\s@<>",;:]+@[^\s@<>",;:]+\.[^\s@<>",;:]+$/;

export const fetchRecipients = async (queryFn, businessId) => {
  const { rows } = await queryFn(SQL.recipients, [businessId]);
  const seen = new Set();
  return rows.map((r) => String(r.email).trim()).filter((e) => {
    const k = e.toLowerCase();
    if (!EMAIL_RE.test(e) || seen.has(k)) return false;
    seen.add(k); return true;
  });
};

/** Default sender: the existing SES helper, imported lazily so tests never load/construct it. */
const defaultSender = async (msg) => (await import('./emailService.js')).sendEmail(msg);

/** Send one rendered report to each address individually. Returns {sent, failed}. */
export const sendReportToRecipients = async (report, recipients, sender = defaultSender) => {
  const message = { subject: reportSubject(report), html: renderReportHtml(report), text: renderReportText(report) };
  let sent = 0; let failed = 0;
  for (const to of recipients) {
    try { await sender({ to, ...message }); sent += 1; } catch (error) {
      failed += 1;
      console.error('Monthly report send failed:', error.message); // address deliberately not logged
    }
  }
  return { sent, failed };
};

/** Atomic once-per-month claim. true only for the single caller that inserted the row. */
export const claimMonth = async (queryFn, businessId, period) => {
  const { rows } = await queryFn(SQL.claim, [businessId, period.startDate, period.endDate]);
  return rows.length ? rows[0].id : null;
};

/** Claim, build, send and record one business-month. Returns {status, claimed, recipientCount}. */
export const processBusinessMonth = async (queryFn, business, period, { sender, now = new Date(), getReport } = {}) => {
  const logId = await claimMonth(queryFn, business.id, period);
  if (logId === null) return { status: 'already_claimed', claimed: false, recipientCount: 0 };
  try {
    const recipients = await fetchRecipients(queryFn, business.id);
    if (!recipients.length) {
      await queryFn(SQL.finish, [logId, 'no_recipients', 0]);
      return { status: 'no_recipients', claimed: true, recipientCount: 0 };
    }
    const report = await loadMonthlyReport(queryFn, business.id, period, { now, getReport });
    const { sent, failed } = await sendReportToRecipients(report, recipients, sender);
    const status = sent === 0 ? 'failed' : failed > 0 ? 'partial' : 'sent';
    await queryFn(SQL.finish, [logId, status, sent]);
    return { status, claimed: true, recipientCount: sent };
  } catch (error) {
    console.error('Monthly report error:', error.message);
    try { await queryFn(SQL.finish, [logId, 'failed', 0]); } catch { /* keep original error visible in logs above */ }
    return { status: 'failed', claimed: true, recipientCount: 0 };
  }
};

/** One scheduler tick. No-op outside Pacific days 1-3. */
export const runMonthlyCheck = async (queryFn, { now = new Date(), sender, getReport } = {}) => {
  if (pacificYmd(now).day > SEND_WINDOW_LAST_DAY) return { ran: false, results: [] };
  const period = previousMonthPeriod(now);
  const { rows } = await queryFn(SQL.enabledBusinesses, []);
  const results = [];
  for (const business of rows) {
    results.push({ business_id: business.id, ...(await processBusinessMonth(queryFn, business, period, { sender, now, getReport })) });
  }
  return { ran: true, period: period.startDate, results };
};

let timer = null;

export const startMonthlyReportScheduler = (getPool, { intervalMs = CHECK_INTERVAL_MS } = {}) => {
  if (timer) return;
  const tick = async () => {
    try {
      const pool = await getPool();
      await runMonthlyCheck((text, params) => pool.query(text, params));
    } catch (error) {
      console.error('Monthly report check failed:', error.message);
    }
  };
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  console.log('Monthly report scheduler started (hourly check, acts on Pacific days 1-3)');
};

export const stopMonthlyReportScheduler = () => {
  if (timer) { clearInterval(timer); timer = null; }
};
