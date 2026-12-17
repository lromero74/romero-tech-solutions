import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEmployeeAlertHTML, buildEmployeeAlertText, buildClientAlertHTML, buildClientAlertText,
} from './alertEmailTemplates.js';

const XSS = '<script>alert(1)</script><img src=x onerror=alert(2)>"\'&';
const base = (over = {}) => ({
  id: 7, agent_name: 'PC-1', business_name: 'Acme', severity: 'high', alert_type: 'health_check', metric_type: 'health_check',
  alert_title: 'x', alert_description: 'Backup job failed.', indicator_count: 1, metric_value: null,
  indicators_triggered: { check_type: 'stat_anomaly_cpu_percent', payload: { value: 88, median: 22, mad: 4, z: 6.1, hard: 95, floor: 60, reason: 'CPU high' }, business_id: 'b' },
  triggered_at: '2026-12-06T09:30:00Z', client_display_name_en: 'Slow computer', client_display_name_es: 'Computadora lenta',
  client_description_en: 'Your computer is slow.', client_description_es: 'Su computadora está lenta.', ...over,
});

const noRawTags = (html) => {
  // Only our own markup may contain angle brackets: attacker text must be entity-escaped.
  assert.ok(!html.includes('<script>alert(1)'), 'raw <script> leaked');
  assert.ok(!html.includes('<img src=x'), 'raw <img> leaked');
  assert.ok(!html.includes('onerror=alert(2)>'), 'raw handler leaked');
};

test('employee HTML: structure and XSS inertness in every dynamic field', () => {
  const a = base({ agent_name: XSS, business_name: XSS, alert_description: XSS, alert_name: XSS,
    indicators_triggered: { check_type: 'stat_anomaly_cpu_percent', payload: { value: 88, reason: XSS, x: XSS } } });
  const html = buildEmployeeAlertHTML(a, XSS, 'https://x.test/"><script>alert(3)</script>');
  noRawTags(html);
  assert.ok(!html.includes('<script>alert(3)'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.match(html, /Unusual CPU usage/);
  assert.match(html, /What to do next/);
});

test('employee HTML handles jsonb object, JSON string and malformed indicators without throwing', () => {
  for (const ind of [{ a: 1 }, '{"a":1}', '{bad', null, undefined]) {
    const html = buildEmployeeAlertHTML(base({ indicators_triggered: ind, alert_type: 'high_utilization', metric_type: 'cpu', metric_value: 90 }), 'Pat');
    assert.match(html, /High CPU usage/);
    assert.ok(buildEmployeeAlertText(base({ indicators_triggered: ind }), 'Pat').length > 0);
  }
});

test('client HTML en and es; staff-only jargon and technical block hidden; curated copy kept', () => {
  const en = buildClientAlertHTML(base(), 'Pat', 'en');
  const es = buildClientAlertHTML(base(), 'Pat', 'es');
  assert.match(en, /<html lang="en">/); assert.match(es, /<html lang="es">/);
  assert.match(en, /Unusual CPU usage/); assert.match(es, /Uso inusual de CPU/);
  assert.match(en, /Slow computer/); assert.match(es, /Computadora lenta/);
  assert.match(en, /Your computer is slow\./); assert.match(es, /Su computadora está lenta\./);
  assert.match(es, /Nivel habitual/);
  for (const h of [en, es]) {
    assert.ok(!/Deviation|Desviación|robust|z-score/i.test(h));
    assert.ok(!h.includes('class="technical"') && !h.includes('"median"'));
    assert.ok(!h.includes('Acme')); // business name is staff-only
  }
  assert.match(buildClientAlertHTML(base(), 'Pat', 'fr'), /<html lang="en">/);
});

test('client HTML/text are XSS inert', () => {
  const a = base({ agent_name: XSS, client_display_name_en: XSS, client_description_en: XSS,
    indicators_triggered: { check_type: 'backup_issues', payload: { backups_with_issues: 1, names: [XSS] } } });
  const html = buildClientAlertHTML(a, XSS, 'en', 'https://x.test/?a="><script>alert(1)</script>');
  noRawTags(html);
  assert.ok(html.includes('&quot;&gt;&lt;script&gt;'));
  const text = buildClientAlertText(a, XSS, 'en');
  assert.ok(text.includes(XSS)); // plain text is not HTML; content preserved verbatim
});

test('text variants carry headline, device, summary, facts and next step', () => {
  const t = buildEmployeeAlertText(base(), 'Pat');
  assert.match(t, /\[HIGH\] Unusual CPU usage/);
  assert.match(t, /PC-1 \/ Acme/);
  assert.match(t, /- Now: 88%/);
  assert.match(t, /What to do next:/);
  const c = buildClientAlertText(base(), 'Pat', 'es');
  assert.match(c, /\[ALTA\] Uso inusual de CPU/);
  assert.match(c, /- Ahora: 88%/);
  assert.ok(!/Acme/.test(c));
});

test('value-vs-limit bar width is clamped (no style injection through numbers)', () => {
  const html = buildEmployeeAlertHTML(base({ indicators_triggered: { check_type: 'stat_anomaly_cpu_percent', payload: { value: 400, hard: 95 } } }), 'P');
  assert.match(html, /width:100%/);
  const bad = buildEmployeeAlertHTML(base({ indicators_triggered: { check_type: 'stat_anomaly_cpu_percent', payload: { value: '50;background:url(x)', hard: 95 } } }), 'P');
  assert.ok(!/style="[^"]*url\(/.test(bad));
});

test('staff email keeps the z-score fact that the client email hides', () => {
  assert.match(buildEmployeeAlertHTML(base(), 'P'), /Deviation/);
  assert.ok(!/Deviation/.test(buildClientAlertHTML(base(), 'P', 'en')));
});

test('employee templates default to the /employee dashboard (singular; /employees falls through to the landing page)', () => {
  const html = buildEmployeeAlertHTML(base(), 'Pat');
  assert.ok(html.includes('href="https://romerotechsolutions.com/employee"'), html);
  const text = buildEmployeeAlertText(base(), 'Pat');
  assert.ok(text.includes('https://romerotechsolutions.com/employee'), text);
  assert.ok(!html.includes('/employees') && !text.includes('/employees'));
});
