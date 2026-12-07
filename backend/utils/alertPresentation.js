/**
 * Alert presentation normalizer (PURE: no DB, no clock unless `opts.now` is omitted, no I/O).
 *
 * ONE authoritative implementation shared by:
 *   - the web UI (src/components/shared/AlertDetailCard.tsx etc. import this file directly,
 *     typed by alertPresentation.d.ts),
 *   - alert notification emails / SMS (backend/templates/alertEmailTemplates.js),
 * so the same alert reads the same everywhere. The only duplicated data is the English copy of
 * the client-facing strings, which also lives in migration 105; a test keeps the two in parity.
 *
 * Every user-visible string is a message descriptor ("Msg") {key, params, template}: `template`
 * is the English text with {param} placeholders, `params` are language-neutral values (numbers,
 * device names, or nested Msgs). Render with renderMsg(msg, lookup): staff UI and emails use
 * msgText(msg, lang) (en/es from CATALOG); the client UI passes a lookup backed by the DB
 * translation keys (same keys as CATALOG). Rendering is plain-text interpolation only; callers
 * must still HTML-escape (emails) or render as React text (UI).
 *
 * describeAlert accepts every alert shape in the codebase and never throws.
 */

const NS = 'alerts.detail.';

// [key, en, es]. Keys are relative to NS. Keep {placeholders} identical in en and es.
const ENTRIES = [
  ['raw', '{text}', '{text}'],
  // severity
  ['sev.critical', 'Critical', 'Crítica'],
  ['sev.high', 'High', 'Alta'],
  ['sev.medium', 'Medium', 'Media'],
  ['sev.warning', 'Warning', 'Advertencia'],
  ['sev.low', 'Low', 'Baja'],
  ['sev.info', 'Info', 'Información'],
  ['sev.unknown', 'Alert', 'Alerta'],
  // resources
  ['metric.cpu', 'CPU', 'CPU'],
  ['metric.memory', 'Memory', 'Memoria'],
  ['metric.disk', 'Disk', 'Disco'],
  ['metric.unknown', 'Resource', 'Recurso'],
  ['dev.thisDevice', 'this device', 'este equipo'],
  // titles
  ['title.highUtilization', 'High {metric} usage', 'Uso alto de {metric}'],
  ['title.lowUtilization', 'Unusually low {metric} usage', 'Uso de {metric} inusualmente bajo'],
  ['title.risingTrend', '{metric} usage is climbing', 'El uso de {metric} va en aumento'],
  ['title.decliningTrend', '{metric} usage is dropping', 'El uso de {metric} va en descenso'],
  ['title.volatilitySpike', '{metric} usage is swinging widely', 'El uso de {metric} varía bruscamente'],
  ['title.statAnomaly', 'Unusual {metric} usage', 'Uso inusual de {metric}'],
  ['title.statTrend', '{metric} is trending toward its limit', '{metric} se acerca a su límite'],
  ['title.diskFilling', 'Disk is filling up', 'El disco se está llenando'],
  ['title.memoryClimbing', 'Memory usage is climbing', 'El uso de memoria va en aumento'],
  ['title.backup', 'Backup problems', 'Problemas con las copias de seguridad'],
  ['title.certExpired', 'Certificate has expired', 'Un certificado ha vencido'],
  ['title.certExpiring', 'Certificate expires soon', 'Un certificado vence pronto'],
  ['title.agentRule', 'Device alert', 'Alerta del equipo'],
  ['title.unknown', 'Alert', 'Alerta'],
  // health check labels
  ['check.reboot_pending', 'Reboot pending', 'Reinicio pendiente'],
  ['check.time_drift', 'System clock drift', 'Desfase del reloj del sistema'],
  ['check.crashdumps', 'Crash dumps detected', 'Se detectaron volcados por fallos'],
  ['check.top_processes', 'Top resource consumers', 'Programas que más recursos consumen'],
  ['check.listening_ports', 'Listening ports changed', 'Cambiaron los puertos en escucha'],
  ['check.update_history_failures', 'OS update failure', 'Falla en una actualización del sistema'],
  ['check.domain_status', 'Domain join status', 'Estado de la unión al dominio'],
  ['check.mapped_drives', 'Mapped drive issue', 'Problema con una unidad de red'],
  // summaries
  ['sum.highUtilization', '{metric} on {device} is running higher than it should.', 'El uso de {metric} en {device} está más alto de lo normal.'],
  ['sum.lowUtilization', '{metric} on {device} is unusually low compared with normal activity.', 'El uso de {metric} en {device} está inusualmente bajo en comparación con la actividad normal.'],
  ['sum.risingTrend', '{metric} on {device} has been climbing steadily.', 'El uso de {metric} en {device} ha ido aumentando de forma constante.'],
  ['sum.decliningTrend', '{metric} on {device} has been dropping steadily.', 'El uso de {metric} en {device} ha ido disminuyendo de forma constante.'],
  ['sum.volatilitySpike', '{metric} on {device} is jumping up and down more than usual.', 'El uso de {metric} en {device} sube y baja más de lo habitual.'],
  ['sum.statAnomaly', '{metric} on {device} is much higher than it usually is at this time.', 'El uso de {metric} en {device} es mucho más alto de lo habitual a esta hora.'],
  ['sum.statAnomalyHard', '{metric} on {device} has reached its critical limit.', 'El uso de {metric} en {device} llegó a su límite crítico.'],
  ['sum.diskTrendMany', 'Disk space on {device} is being used up steadily and could be full in about {days} days.', 'El espacio en disco de {device} se consume de forma constante y podría llenarse en unos {days} días.'],
  ['sum.diskTrendOne', 'Disk space on {device} is being used up steadily and could be full in about 1 day.', 'El espacio en disco de {device} se consume de forma constante y podría llenarse en aproximadamente 1 día.'],
  ['sum.trendMany', '{metric} use on {device} keeps rising and could reach its limit in about {days} days.', 'El uso de {metric} en {device} sigue subiendo y podría llegar a su límite en unos {days} días.'],
  ['sum.trendOne', '{metric} use on {device} keeps rising and could reach its limit in about 1 day.', 'El uso de {metric} en {device} sigue subiendo y podría llegar a su límite en aproximadamente 1 día.'],
  ['sum.trendNow', '{metric} use on {device} keeps rising and is already at its limit.', 'El uso de {metric} en {device} sigue subiendo y ya está en su límite.'],
  ['sum.trendNoEta', '{metric} use on {device} keeps rising.', 'El uso de {metric} en {device} sigue subiendo.'],
  ['sum.backupOne', 'A backup job on {device} reported problems.', 'Una tarea de copia de seguridad en {device} reportó problemas.'],
  ['sum.backupMany', '{count} backup jobs on {device} reported problems.', '{count} tareas de copia de seguridad en {device} reportaron problemas.'],
  ['sum.certExpiredToday', 'A certificate on {device} has expired.', 'Un certificado en {device} ha vencido.'],
  ['sum.certExpiredOne', 'A certificate on {device} expired 1 day ago.', 'Un certificado en {device} venció hace 1 día.'],
  ['sum.certExpiredMany', 'A certificate on {device} expired {days} days ago.', 'Un certificado en {device} venció hace {days} días.'],
  ['sum.certSoonOne', 'A certificate on {device} expires in 1 day.', 'Un certificado en {device} vence en 1 día.'],
  ['sum.certSoonMany', 'A certificate on {device} expires in {days} days.', 'Un certificado en {device} vence en {days} días.'],
  ['sum.reboot_pending', '{device} needs a restart to finish applying updates or changes.', '{device} necesita reiniciarse para terminar de aplicar actualizaciones o cambios.'],
  ['sum.time_drift', 'The clock on {device} is out of sync with the correct time.', 'El reloj de {device} no está sincronizado con la hora correcta.'],
  ['sum.crashdumps', '{device} has recorded system crashes.', '{device} registró fallos del sistema.'],
  ['sum.top_processes', 'A few programs on {device} are using most of its resources.', 'Algunos programas en {device} están usando la mayor parte de sus recursos.'],
  ['sum.listening_ports', 'The network ports open on {device} have changed.', 'Cambiaron los puertos de red abiertos en {device}.'],
  ['sum.update_history_failures', 'An operating system update failed on {device}.', 'Falló una actualización del sistema operativo en {device}.'],
  ['sum.domain_status', '{device} has a problem with its domain connection.', '{device} tiene un problema con su conexión al dominio.'],
  ['sum.mapped_drives', 'A network drive on {device} is not connecting.', 'Una unidad de red en {device} no se está conectando.'],
  ['sum.healthCheck', '{device} reported a problem: {label}.', '{device} reportó un problema: {label}.'],
  ['sum.none', 'No further details were recorded.', 'No se registraron más detalles.'],
  // facts
  ['fact.now', 'Now', 'Ahora'],
  ['fact.limit', 'Limit', 'Límite'],
  ['fact.usual', 'Usual level', 'Nivel habitual'],
  ['fact.trend', 'Trend', 'Tendencia'],
  ['fact.eta', 'Reaches limit', 'Llega al límite'],
  ['fact.pattern', 'Pattern', 'Patrón'],
  ['fact.lasting', 'Lasting', 'Duración'],
  ['fact.signals', 'Signals', 'Señales'],
  ['fact.deviation', 'Deviation', 'Desviación'],
  ['fact.issues', 'Problems', 'Problemas'],
  ['fact.checked', 'Backups checked', 'Copias revisadas'],
  ['fact.affected', 'Affected', 'Afectadas'],
  ['fact.certificate', 'Certificate', 'Certificado'],
  ['fact.expires', 'Expires', 'Vence'],
  ['fact.timeLeft', 'Time left', 'Tiempo restante'],
  ['fact.issuer', 'Issuer', 'Emisor'],
  ['fact.check', 'Check', 'Verificación'],
  ['fact.drift', 'Clock drift', 'Desfase del reloj'],
  ['fact.reported', 'Reported', 'Reportado'],
  ['val.perDay', '{value} points per day', '{value} puntos por día'],
  ['val.inDays', 'in about {days} days', 'en unos {days} días'],
  ['val.inOneDay', 'in about 1 day', 'en aproximadamente 1 día'],
  ['val.now', 'already there', 'ya en el límite'],
  ['val.minutes', '{n} min', '{n} min'],
  ['val.indicatorsAgree', '{n} indicators agree', '{n} indicadores coinciden'],
  ['val.expired', 'Expired', 'Vencido'],
  ['val.days', '{n} days', '{n} días'],
  ['val.oneDay', '1 day', '1 día'],
  ['val.seconds', '{n} s', '{n} s'],
  ['val.deviation', '{z} typical swings above normal', '{z} variaciones típicas por encima de lo normal'],
  ['pattern.high', 'Sustained high use', 'Uso alto sostenido'],
  ['pattern.low', 'Unusually low use', 'Uso inusualmente bajo'],
  ['pattern.rising', 'Climbing', 'En aumento'],
  ['pattern.falling', 'Dropping', 'En descenso'],
  ['pattern.volatile', 'Swinging widely', 'Variaciones bruscas'],
  // status
  ['status.open', 'Open for {duration}', 'Abierta desde hace {duration}'],
  ['status.openPlain', 'Open', 'Abierta'],
  ['status.acknowledged', 'Acknowledged, open for {duration}', 'Reconocida, abierta desde hace {duration}'],
  ['status.acknowledgedPlain', 'Acknowledged', 'Reconocida'],
  ['status.resolved', 'Resolved after {duration}', 'Resuelta después de {duration}'],
  ['status.resolvedPlain', 'Resolved', 'Resuelta'],
  ['duration.lessThanMinute', 'less than a minute', 'menos de un minuto'],
  // timeline
  ['tl.detected', 'First detected', 'Detectada por primera vez'],
  ['tl.detectedValue', '{metric} was {value}', '{metric} estaba en {value}'],
  ['tl.acknowledged', 'Acknowledged', 'Reconocida'],
  ['tl.resolved', 'Resolved', 'Resuelta'],
  ['tl.by', 'by {name}', 'por {name}'],
  ['tl.note', 'Note', 'Nota'],
  // next step (emails)
  ['step.client', 'No action is needed right now. Our team is monitoring this and will follow up if needed.', 'No necesita hacer nada por ahora. Nuestro equipo lo está monitoreando y le dará seguimiento si es necesario.'],
  ['step.staff', 'Check what is running on the device, then acknowledge the alert once reviewed.', 'Revise qué se está ejecutando en el equipo y reconozca la alerta una vez revisada.'],
  ['step.trend', 'Free up space or add capacity before the limit is reached, then acknowledge the alert.', 'Libere espacio o agregue capacidad antes de llegar al límite y luego reconozca la alerta.'],
  ['step.backup', 'Check the backup job logs, re-run the failed jobs, then acknowledge the alert.', 'Revise los registros de las tareas de copia, vuelva a ejecutar las fallidas y luego reconozca la alerta.'],
  ['step.cert', 'Renew or replace the certificate, then acknowledge the alert.', 'Renueve o reemplace el certificado y luego reconozca la alerta.'],
];

export const CATALOG = Object.freeze(
  Object.fromEntries(ENTRIES.map(([k, en, es]) => [NS + k, Object.freeze({ en, es })]))
);

export const HEALTH_CHECK_LABELS = Object.freeze({
  reboot_pending: 'Reboot pending',
  time_drift: 'System clock drift',
  crashdumps: 'Crash dumps detected',
  top_processes: 'Top resource consumers',
  listening_ports: 'Listening ports changed',
  update_history_failures: 'OS update failure',
  domain_status: 'Domain join status',
  mapped_drives: 'Mapped drive issue',
});

const m = (key, params) => {
  const full = NS + key;
  const entry = CATALOG[full];
  return { key: full, params: params || {}, template: entry ? entry.en : full };
};
const raw = (text) => m('raw', { text: text === null || text === undefined ? '' : String(text) });

// ---- rendering --------------------------------------------------------------------------------

/** lookup(key, englishTemplate) -> template string. Single-pass placeholder substitution. */
export function renderMsg(msg, lookup) {
  if (msg === null || msg === undefined) return '';
  if (typeof msg === 'string') return msg;
  if (typeof msg !== 'object' || !msg.key) return '';
  const find = typeof lookup === 'function' ? lookup : (k, t) => t;
  const tpl = String(find(msg.key, msg.template) ?? msg.template ?? '');
  return tpl.replace(/\{(\w+)\}/g, (_all, name) => {
    const v = msg.params ? msg.params[name] : undefined;
    if (v && typeof v === 'object' && v.key) return renderMsg(v, find);
    return v === null || v === undefined ? '' : String(v);
  });
}

export const lookupFor = (lang) => (key, tpl) => {
  if (lang === 'es' && CATALOG[key]) return CATALOG[key].es;
  return tpl;
};

export const msgText = (msg, lang = 'en') => renderMsg(msg, lookupFor(lang === 'es' ? 'es' : 'en'));

// ---- small helpers ----------------------------------------------------------------------------

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const toNum = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const fmt = (v) => {
  const n = toNum(v);
  if (n === null) return null;
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
};
const pct = (v) => {
  const s = fmt(v);
  return s === null ? null : `${s}%`;
};
const str = (v) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));
const clip = (s, n = 300) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function parseJson(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') {
    try {
      const p = JSON.parse(v);
      return p && typeof p === 'object' ? p : null;
    } catch {
      return null;
    }
  }
  return typeof v === 'object' ? v : null;
}

const timeMs = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const t = v instanceof Date ? v.getTime() : typeof v === 'number' ? v : Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
};

export function formatDuration(ms) {
  if (!isNum(ms) || ms < 0) return null;
  const min = Math.floor(ms / 60000);
  if (min < 1) return null;
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ${min % 60} min`;
  const d = Math.floor(h / 24);
  return `${d} d ${h % 24} h`;
}
const durationMsg = (ms) => {
  const s = formatDuration(ms);
  return s === null ? m('duration.lessThanMinute') : raw(s);
};

const METRICS = { cpu: 'cpu', memory: 'memory', disk: 'disk', cpu_percent: 'cpu', memory_percent: 'memory', disk_percent: 'disk' };
const metricKey = (v) => METRICS[str(v).toLowerCase()] || null;
const metricMsg = (k) => m(`metric.${k || 'unknown'}`);
const METRIC_ICON = { cpu: 'cpu', memory: 'memory', disk: 'disk' };

const SEVERITIES = ['critical', 'high', 'medium', 'warning', 'low', 'info'];
const TONE_BY_SEV = { critical: 'critical', high: 'high', medium: 'warning', warning: 'warning', low: 'info', info: 'info' };

const CONFLUENCE_TYPES = ['high_utilization', 'low_utilization', 'rising_trend', 'declining_trend', 'volatility_spike'];
const CONFLUENCE_CAMEL = {
  high_utilization: 'highUtilization', low_utilization: 'lowUtilization', rising_trend: 'risingTrend',
  declining_trend: 'decliningTrend', volatility_spike: 'volatilitySpike',
};
const CONFLUENCE_PATTERN = {
  high_utilization: 'high', low_utilization: 'low', rising_trend: 'rising', declining_trend: 'falling', volatility_spike: 'volatile',
};
const CONFLUENCE_ICON = {
  high_utilization: 'trend-up', low_utilization: 'trend-down', rising_trend: 'trend-up', declining_trend: 'trend-down', volatility_spike: 'activity',
};

const humanize = (s) =>
  str(s).replace(/[:@].*$/, '').replace(/_/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase());

const fact = (id, icon, label, value, tone = 'neutral', staffOnly = false) => ({ id, icon, label: m(label), value, tone, staffOnly });

const toneFor = (value, limit) => {
  if (!isNum(value) || !isNum(limit) || limit <= 0) return 'neutral';
  if (value >= limit) return 'bad';
  if (value >= limit * 0.85) return 'warn';
  return 'ok';
};

function flatten(obj, prefix = '', out = [], depth = 0) {
  if (obj === null || obj === undefined) return out;
  if (typeof obj !== 'object' || depth > 2) {
    out.push({ label: prefix || 'value', value: clip(str(obj)) });
    return out;
  }
  const entries = Array.isArray(obj) ? obj.map((v, i) => [String(i), v]) : Object.entries(obj);
  for (const [k, v] of entries.slice(0, 30)) {
    const label = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') flatten(v, label, out, depth + 1);
    else out.push({ label, value: clip(str(v)) });
  }
  return out;
}

// ---- shape-specific builders ------------------------------------------------------------------
// Each returns {kind, icon, title, summary, facts, bar, technical, indicators, nextStep, value, limit}.

function buildConfluence(a, ctx) {
  const type = a.alert_type;
  const mk = metricKey(a.metric_type);
  const ind = ctx.indicators || {};
  const detailed = [];
  const technical = [];
  for (const [key, v] of Object.entries(ind)) {
    if (v && typeof v === 'object' && v.indicator && v.resource) {
      detailed.push({
        key,
        indicator: str(v.indicator),
        signal: str(v.signal),
        resource: str(v.resource),
        value: v.value !== undefined && v.value !== null ? str(v.value) : (v.k !== undefined ? `K:${v.k} D:${v.d}` : ''),
        threshold: v.threshold !== undefined && v.threshold !== null ? str(v.threshold) : '',
        resourceValue: toNum(v.resource_value),
        timestamp: v.timestamp ? str(v.timestamp) : '',
        clickable: !!v.clickable,
        agentId: v.agent_id ? str(v.agent_id) : '',
      });
    } else {
      const body = v && typeof v === 'object'
        ? Object.entries(v).map(([k, x]) => `${k}=${str(x)}`).join(', ')
        : str(v);
      technical.push({ label: key.toUpperCase(), value: clip(body) });
    }
  }
  let value = toNum(a.metric_value);
  if (value === null) {
    const d = detailed.find((x) => x.resourceValue !== null);
    value = d ? d.resourceValue : null;
  }
  const n = toNum(a.indicator_count) ?? Object.keys(ind).length;
  const camel = CONFLUENCE_CAMEL[type];
  const metric = metricMsg(mk);
  const facts = [];
  if (value !== null) facts.push(fact('now', METRIC_ICON[mk] || 'gauge', 'fact.now', raw(pct(value)), toneFor(value, 100) === 'ok' ? 'warn' : toneFor(value, 100)));
  facts.push(fact('pattern', CONFLUENCE_ICON[type], 'fact.pattern', m(`pattern.${CONFLUENCE_PATTERN[type]}`), 'warn'));
  if (n > 0) facts.push(fact('signals', 'activity', 'fact.signals', m('val.indicatorsAgree', { n }), 'neutral', true));
  return {
    kind: 'confluence',
    icon: CONFLUENCE_ICON[type] || 'alert',
    title: m(`title.${camel}`, { metric }),
    summary: m(`sum.${camel}`, { metric, device: ctx.deviceParam }),
    facts,
    bar: value !== null && value >= 0 && type !== 'low_utilization' ? { value, limit: 100, unit: '%', tone: toneFor(value, 100) } : null,
    technical,
    indicators: detailed,
    nextStep: m('step.staff'),
    value: value !== null ? pct(value) : null,
    limit: null,
  };
}

function buildStatAnomaly(a, ctx, payload, mk, legacy) {
  const p = payload || {};
  const value = toNum(p.value);
  const median = toNum(legacy ? p.baseline_mean : p.median);
  const hard = toNum(p.hard);
  const z = toNum(p.z);
  const metric = metricMsg(mk);
  const atLimit = value !== null && hard !== null && value >= hard;
  const facts = [];
  if (value !== null) facts.push(fact('now', METRIC_ICON[mk] || 'gauge', 'fact.now', raw(pct(value)), atLimit ? 'bad' : 'warn'));
  if (median !== null) facts.push(fact('usual', 'gauge', 'fact.usual', raw(pct(median)), 'ok'));
  if (hard !== null) facts.push(fact('limit', 'target', 'fact.limit', raw(pct(hard)), 'neutral'));
  if (legacy) {
    const mins = toNum(p.sustained_minutes);
    if (mins !== null) facts.push(fact('lasting', 'timer', 'fact.lasting', m('val.minutes', { n: fmt(mins) }), 'neutral'));
  } else if (z !== null) {
    facts.push(fact('deviation', 'activity', 'fact.deviation', m('val.deviation', { z: fmt(z) }), 'warn', true));
  }
  const technical = flatten(p).filter((t) => t.label !== 'reason');
  if (p.reason) technical.unshift({ label: 'reason', value: clip(str(p.reason)) });
  const barLimit = hard !== null ? hard : 100;
  return {
    kind: legacy ? 'metric_anomaly' : 'stat_anomaly',
    icon: METRIC_ICON[mk] || 'activity',
    title: m('title.statAnomaly', { metric }),
    summary: m(atLimit ? 'sum.statAnomalyHard' : 'sum.statAnomaly', { metric, device: ctx.deviceParam }),
    facts,
    bar: value !== null ? { value, limit: barLimit, unit: '%', tone: toneFor(value, barLimit) } : null,
    technical,
    indicators: [],
    nextStep: m('step.staff'),
    value: value !== null ? pct(value) : null,
    limit: hard !== null ? pct(hard) : null,
  };
}

function buildStatTrend(a, ctx, payload, mk) {
  const p = payload || {};
  const current = toNum(p.current);
  const target = toNum(p.target);
  const slope = toNum(p.slopePerDay);
  const eta = toNum(p.etaDays);
  const metric = metricMsg(mk);
  let etaValue = null;
  let summaryKey = 'sum.trendNoEta';
  let summaryParams = { metric, device: ctx.deviceParam };
  if (eta !== null) {
    if (eta <= 0) {
      etaValue = m('val.now');
      summaryKey = 'sum.trendNow';
    } else {
      const days = Math.max(1, Math.round(eta));
      etaValue = days === 1 ? m('val.inOneDay') : m('val.inDays', { days });
      summaryKey = mk === 'disk' ? (days === 1 ? 'sum.diskTrendOne' : 'sum.diskTrendMany') : (days === 1 ? 'sum.trendOne' : 'sum.trendMany');
      summaryParams = { metric, device: ctx.deviceParam, days };
    }
  }
  const facts = [];
  if (current !== null) facts.push(fact('now', METRIC_ICON[mk] || 'gauge', 'fact.now', raw(pct(current)), toneFor(current, target || 95)));
  if (slope !== null) facts.push(fact('trend', 'trend-up', 'fact.trend', m('val.perDay', { value: `+${fmt(slope)}` }), 'warn'));
  if (target !== null) facts.push(fact('limit', 'target', 'fact.limit', raw(pct(target)), 'neutral'));
  if (etaValue) facts.push(fact('eta', 'timer', 'fact.eta', etaValue, eta !== null && eta <= 3 ? 'bad' : 'warn'));
  const technical = flatten(p).filter((t) => t.label !== 'reason');
  if (p.reason) technical.unshift({ label: 'reason', value: clip(str(p.reason)) });
  return {
    kind: 'stat_trend',
    icon: 'trend-up',
    title: mk === 'disk' ? m('title.diskFilling') : mk === 'memory' ? m('title.memoryClimbing') : m('title.statTrend', { metric }),
    summary: m(summaryKey, summaryParams),
    facts,
    bar: current !== null && target !== null && target > 0 ? { value: current, limit: target, unit: '%', tone: toneFor(current, target) } : null,
    technical,
    indicators: [],
    nextStep: m('step.trend'),
    value: current !== null ? pct(current) : null,
    limit: target !== null ? pct(target) : null,
  };
}

function buildBackup(a, ctx, payload) {
  const p = payload || {};
  const issues = toNum(p.backups_with_issues) ?? 0;
  const detected = toNum(p.backups_detected);
  const names = Array.isArray(p.names) ? p.names.map(str).filter(Boolean) : [];
  const facts = [fact('issues', 'backup', 'fact.issues', raw(fmt(issues)), 'bad')];
  if (detected !== null) facts.push(fact('checked', 'server', 'fact.checked', raw(fmt(detected)), 'neutral'));
  if (names.length) facts.push(fact('affected', 'alert', 'fact.affected', raw(clip(names.join(', '), 120)), 'warn'));
  return {
    kind: 'backup',
    icon: 'backup',
    title: m('title.backup'),
    summary: issues === 1 ? m('sum.backupOne', { device: ctx.deviceParam }) : m('sum.backupMany', { device: ctx.deviceParam, count: fmt(issues) }),
    facts,
    bar: detected !== null && detected > 0 && issues <= detected ? { value: issues, limit: detected, unit: 'jobs', tone: 'bad' } : null,
    technical: flatten(p),
    indicators: [],
    nextStep: m('step.backup'),
    value: fmt(issues),
    limit: detected !== null ? fmt(detected) : null,
  };
}

function buildCert(a, ctx, payload) {
  const p = payload || {};
  const days = toNum(p.days_remaining);
  const expired = p.band === 'expired' || (days !== null && days <= 0);
  const n = days === null ? null : Math.abs(Math.trunc(days));
  let summaryKey;
  if (expired) summaryKey = n === 0 || n === null ? 'sum.certExpiredToday' : n === 1 ? 'sum.certExpiredOne' : 'sum.certExpiredMany';
  else summaryKey = n === 1 ? 'sum.certSoonOne' : 'sum.certSoonMany';
  const expiresTs = timeMs(p.not_after);
  const facts = [fact('certificate', 'certificate', 'fact.certificate', raw(clip(str(p.subject) || '-', 80)), 'neutral')];
  if (expiresTs !== null) facts.push(fact('expires', 'calendar', 'fact.expires', raw(new Date(expiresTs).toISOString().slice(0, 10)), expired ? 'bad' : 'warn'));
  if (days !== null) facts.push(fact('timeLeft', 'timer', 'fact.timeLeft', expired ? m('val.expired') : n === 1 ? m('val.oneDay') : m('val.days', { n }), expired ? 'bad' : 'warn'));
  if (p.issuer) facts.push(fact('issuer', 'shield', 'fact.issuer', raw(clip(str(p.issuer), 80)), 'neutral', true));
  return {
    kind: 'certificate',
    icon: 'certificate',
    title: expired ? m('title.certExpired') : m('title.certExpiring'),
    summary: m(summaryKey, { device: ctx.deviceParam, days: n === null ? '' : n }),
    facts,
    bar: null,
    technical: flatten(p),
    indicators: [],
    nextStep: m('step.cert'),
    value: days === null ? null : expired ? 'Expired' : `${n}d`,
    limit: null,
  };
}

function buildHealthCheck(a, ctx, checkType, payload) {
  const known = Object.prototype.hasOwnProperty.call(HEALTH_CHECK_LABELS, checkType);
  const label = known ? m(`check.${checkType}`) : raw(humanize(checkType) || 'Health check');
  const facts = [fact('check', 'shield', 'fact.check', label, 'warn')];
  if (checkType === 'time_drift' && payload && toNum(payload.drift_seconds) !== null) {
    facts.push(fact('drift', 'clock', 'fact.drift', m('val.seconds', { n: fmt(payload.drift_seconds) }), 'warn'));
  }
  return {
    kind: 'health_check',
    icon: checkType === 'time_drift' ? 'clock' : checkType === 'reboot_pending' ? 'refresh' : 'shield',
    title: label,
    summary: known ? m(`sum.${checkType}`, { device: ctx.deviceParam }) : m('sum.healthCheck', { device: ctx.deviceParam, label }),
    facts,
    bar: null,
    technical: payload && typeof payload === 'object' ? flatten(payload) : [],
    indicators: [],
    nextStep: m('step.staff'),
    value: null,
    limit: null,
  };
}

function resourceFromText(a) {
  const text = `${str(a.message)} ${str(a.alert_message)} ${str(a.alert_type)}`.toLowerCase();
  if (text.includes('cpu')) return 'cpu';
  if (text.includes('memory') || text.includes('ram')) return 'memory';
  if (text.includes('disk') || text.includes('storage')) return 'disk';
  return null;
}

function buildAgentRule(a, ctx) {
  const text = str(a.message) || str(a.alert_message);
  const value = toNum(a.metric_value);
  const limit = toNum(a.threshold_value);
  const mk = metricKey(a.metric_type) || resourceFromText(a);
  const facts = [];
  if (value !== null) facts.push(fact('now', METRIC_ICON[mk] || 'gauge', 'fact.now', raw(pct(value)), limit !== null ? toneFor(value, limit) : 'warn'));
  if (limit !== null) facts.push(fact('limit', 'target', 'fact.limit', raw(pct(limit)), 'neutral'));
  const snap = parseJson(a.metric_snapshot);
  return {
    kind: 'agent_rule',
    icon: METRIC_ICON[mk] || 'alert',
    title: a.alert_name ? raw(clip(str(a.alert_name), 120)) : m('title.agentRule'),
    summary: text ? raw(clip(text, 400)) : m('sum.none'),
    facts,
    bar: value !== null && limit !== null && limit > 0 ? { value, limit, unit: '%', tone: toneFor(value, limit) } : null,
    technical: snap ? flatten(snap) : [],
    indicators: [],
    nextStep: m('step.staff'),
    value: value !== null ? pct(value) : null,
    limit: limit !== null ? pct(limit) : null,
  };
}

function buildUnknown(a) {
  const title = str(a.alert_name) || str(a.alert_title) || humanize(a.alert_type);
  const desc = str(a.alert_description) || str(a.description) || str(a.message) || str(a.alert_message);
  const value = toNum(a.metric_value);
  const mk = metricKey(a.metric_type);
  const facts = value !== null ? [fact('now', METRIC_ICON[mk] || 'gauge', 'fact.now', raw(pct(value)), 'neutral')] : [];
  return {
    kind: 'unknown',
    icon: 'alert',
    title: title ? raw(clip(title, 120)) : m('title.unknown'),
    summary: desc ? raw(clip(desc, 400)) : m('sum.none'),
    facts,
    bar: null,
    technical: [],
    indicators: [],
    nextStep: m('step.staff'),
    value: value !== null ? pct(value) : null,
    limit: null,
  };
}

function detectAndBuild(a, ctx) {
  const payloadObj = ctx.indicators;
  const checkType = payloadObj && typeof payloadObj.check_type === 'string' ? payloadObj.check_type : '';
  const isHealth = a.alert_type === 'health_check' || a.metric_type === 'health_check' || checkType !== '';
  if (isHealth && checkType) {
    const payload = payloadObj.payload && typeof payloadObj.payload === 'object' ? payloadObj.payload : null;
    if (checkType.startsWith('stat_anomaly_')) {
      const mk = metricKey(checkType.slice('stat_anomaly_'.length));
      return buildStatAnomaly(a, ctx, payload, mk, false);
    }
    if (checkType.startsWith('stat_trend_')) {
      return buildStatTrend(a, ctx, payload, metricKey(checkType.slice('stat_trend_'.length)));
    }
    if (checkType.startsWith('metric_anomaly_')) {
      const mk = metricKey(checkType.slice('metric_anomaly_'.length)) || metricKey(payload && payload.metric_type);
      return buildStatAnomaly(a, ctx, payload, mk, true);
    }
    if (checkType.startsWith('certificate_expiry')) return buildCert(a, ctx, payload);
    if (checkType === 'backup_issues') return buildBackup(a, ctx, payload);
    return buildHealthCheck(a, ctx, checkType, payload);
  }
  if (CONFLUENCE_TYPES.includes(a.alert_type)) return buildConfluence(a, ctx);
  if (!payloadObj && (a.message || a.alert_message) && !a.alert_description) return buildAgentRule(a, ctx);
  return buildUnknown(a);
}

function buildTimeline(a, built, ctx) {
  const events = [];
  const trig = timeMs(a.triggered_at || a.created_at);
  const metric = built.facts.find((f) => f.id === 'now');
  const mk = metricKey(a.metric_type);
  if (trig !== null) {
    events.push({
      id: 'detected', icon: 'alert', at: new Date(trig).toISOString(), title: m('tl.detected'),
      detail: metric && built.value ? m('tl.detectedValue', { metric: metricMsg(mk), value: built.value }) : null,
    });
  }
  const ack = timeMs(a.acknowledged_at);
  if (ack !== null) {
    events.push({ id: 'acknowledged', icon: 'check', at: new Date(ack).toISOString(), title: m('tl.acknowledged'),
      detail: a.acknowledged_by ? m('tl.by', { name: str(a.acknowledged_by) }) : null });
  }
  const res = timeMs(a.resolved_at);
  if (res !== null) {
    events.push({ id: 'resolved', icon: 'check', at: new Date(res).toISOString(), title: m('tl.resolved'),
      detail: a.resolved_by ? m('tl.by', { name: str(a.resolved_by) }) : null });
  }
  const notes = str(a.notes || a.resolution_notes);
  if (notes) events.push({ id: 'note', icon: 'note', at: null, title: m('tl.note'), detail: raw(clip(notes, 500)) });
  void ctx;
  return events;
}

/**
 * Normalize any alert record. Never throws. `opts.now` (ms/Date) makes ages deterministic.
 * Returns {kind, severity, tone, severityLabel, icon, title, summary, facts[], bar, status,
 *   technical[], indicators[], timeline[], nextStep, device, business, triggeredAt, age, row, isTest}
 */
export function describeAlert(alert, opts = {}) {
  try {
    return describe(alert && typeof alert === 'object' ? alert : {}, opts || {});
  } catch {
    return {
      kind: 'unknown', severity: 'unknown', tone: 'neutral', severityLabel: m('sev.unknown'), icon: 'alert',
      title: m('title.unknown'), summary: m('sum.none'), facts: [], bar: null,
      status: { state: 'open', text: m('status.openPlain'), openedAt: null, ageMs: null },
      technical: [], indicators: [], timeline: [], nextStep: m('step.staff'), device: null, business: null,
      triggeredAt: null, age: null, row: { now: null, limit: null }, isTest: false,
    };
  }
}

function describe(a, opts) {
  const nowMs = opts.now === undefined ? Date.now() : (timeMs(opts.now) ?? Date.now());
  const device = str(a.agent_name || a.device_name) || null;
  const indicators = parseJson(a.indicators_triggered !== undefined ? a.indicators_triggered : a.contributing_indicators);
  const ctx = {
    indicators: Array.isArray(indicators) ? null : indicators,
    deviceParam: device ? raw(clip(device, 120)) : m('dev.thisDevice'),
  };
  const built = detectAndBuild(a, ctx);

  const sevRaw = str(a.severity).toLowerCase();
  const severity = SEVERITIES.includes(sevRaw) ? sevRaw : 'unknown';

  const trig = timeMs(a.triggered_at || a.created_at);
  const ack = timeMs(a.acknowledged_at);
  const res = timeMs(a.resolved_at);
  const statusStr = str(a.status).toLowerCase();
  let state = 'open';
  if (res !== null || statusStr === 'resolved') state = 'resolved';
  else if (ack !== null || statusStr === 'acknowledged') state = 'acknowledged';
  const ageMs = trig === null ? null : Math.max(0, (res !== null ? res : nowMs) - trig);
  let statusText;
  if (ageMs === null) statusText = m(state === 'resolved' ? 'status.resolvedPlain' : state === 'acknowledged' ? 'status.acknowledgedPlain' : 'status.openPlain');
  else statusText = m(`status.${state === 'resolved' ? 'resolved' : state === 'acknowledged' ? 'acknowledged' : 'open'}`, { duration: durationMsg(ageMs) });

  const title = str(a.alert_name || a.alert_title);
  const age = trig === null ? null : formatDuration(Math.max(0, nowMs - trig)) || '<1 min';
  return {
    kind: built.kind,
    severity,
    tone: TONE_BY_SEV[severity] || 'neutral',
    severityLabel: m(`sev.${severity}`),
    icon: built.icon,
    title: built.title,
    summary: built.summary,
    facts: built.facts,
    bar: built.bar,
    status: { state, text: statusText, openedAt: trig === null ? null : new Date(trig).toISOString(), ageMs },
    technical: built.technical,
    indicators: built.indicators,
    timeline: buildTimeline(a, built, ctx),
    nextStep: built.nextStep,
    device,
    business: str(a.business_name) || null,
    triggeredAt: trig === null ? null : new Date(trig).toISOString(),
    age,
    row: { now: built.value, limit: built.limit },
    isTest: title.startsWith('[TEST]'),
  };
}

/** One-line SMS: "SEVERITY: device - headline (key number)". Capped at 160 chars. */
export function alertSmsLine(alert, { lang = 'en', now } = {}) {
  const d = describeAlert(alert, { now });
  const sev = msgText(d.severityLabel, lang).toUpperCase();
  const where = d.device || msgText(m('dev.thisDevice'), lang);
  const key = d.row.now ? ` (${d.row.now})` : '';
  const line = `${sev}: ${where} - ${msgText(d.title, lang)}${key}`;
  return line.length > 160 ? `${line.slice(0, 159)}…` : line;
}
