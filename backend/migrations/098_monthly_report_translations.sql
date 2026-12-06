-- 098_monthly_report_translations.sql
-- Client-dashboard strings for the monthly health report card (24 keys, en + es): client.monthlyReport.*.
-- Same semantics as 087/088/091: idempotent, skips a key that already exists in client/common/scheduler,
-- never overwrites (ON CONFLICT DO NOTHING), approved rows, Spanish (usted) flagged for native review.
-- Companion code: src/components/client/MonthlyReportCard.tsx.
-- NOT translated: device reason sentences and recommended actions, which are plain English strings produced by the backend
-- (backend/services/monthlyReportService.js) and shown as received.

DO $$
DECLARE
  rec RECORD;
  v_ns_id uuid;
  v_key_id uuid;
  v_en_id uuid;
  v_es_id uuid;
BEGIN
  SELECT id INTO v_en_id FROM t_languages WHERE code = 'en';
  SELECT id INTO v_es_id FROM t_languages WHERE code = 'es';
  IF v_en_id IS NULL OR v_es_id IS NULL THEN
    RAISE EXCEPTION 'languages en/es not found in t_languages';
  END IF;

  FOR rec IN
    SELECT * FROM (VALUES
    ('client', 'client.monthlyReport.title', 'Monthly health report', 'Informe mensual de estado'),
    ('client', 'client.monthlyReport.loading', 'Loading your report...', 'Cargando su informe...'),
    ('client', 'client.monthlyReport.error', 'We could not load your monthly report.', 'No pudimos cargar su informe mensual.'),
    ('client', 'client.monthlyReport.retry', 'Try again', 'Intentar de nuevo'),
    ('client', 'client.monthlyReport.print', 'Print or save as PDF', 'Imprimir o guardar como PDF'),
    ('client', 'client.monthlyReport.headline.green', 'All of your devices are healthy.', 'Todos sus dispositivos están en buen estado.'),
    ('client', 'client.monthlyReport.headline.amber', 'Some of your devices need attention.', 'Algunos de sus dispositivos necesitan atención.'),
    ('client', 'client.monthlyReport.headline.red', 'Some of your devices need action.', 'Algunos de sus dispositivos requieren acción.'),
    ('client', 'client.monthlyReport.headline.none', 'No devices are being monitored yet.', 'Aún no se está monitoreando ningún dispositivo.'),
    ('client', 'client.monthlyReport.devices', 'Devices monitored', 'Dispositivos monitoreados'),
    ('client', 'client.monthlyReport.uptime', 'Uptime (estimate)', 'Tiempo en línea (estimado)'),
    ('client', 'client.monthlyReport.uptimeNote', 'Uptime is an estimate based on how often your devices check in.', 'El tiempo en línea es un estimado basado en la frecuencia con que sus dispositivos se comunican.'),
    ('client', 'client.monthlyReport.patches', 'Up to date with updates', 'Al día con las actualizaciones'),
    ('client', 'client.monthlyReport.alerts', 'Alerts this month', 'Alertas de este mes'),
    ('client', 'client.monthlyReport.alertsSummary', '{{raised}} raised, {{resolved}} resolved', '{{raised}} generadas, {{resolved}} resueltas'),
    ('client', 'client.monthlyReport.alertsNone', 'No alerts were raised on your devices.', 'No se generaron alertas en sus dispositivos.'),
    ('client', 'client.monthlyReport.severity.critical', 'Critical', 'Crítica'),
    ('client', 'client.monthlyReport.severity.high', 'High', 'Alta'),
    ('client', 'client.monthlyReport.severity.warning', 'Warning', 'Advertencia'),
    ('client', 'client.monthlyReport.severity.medium', 'Medium', 'Media'),
    ('client', 'client.monthlyReport.severity.low', 'Low', 'Baja'),
    ('client', 'client.monthlyReport.attention', 'Devices needing attention', 'Dispositivos que necesitan atención'),
    ('client', 'client.monthlyReport.recommended', 'Recommended', 'Recomendado'),
    ('client', 'client.monthlyReport.didForYou', 'What we did for you', 'Lo que hicimos por usted')
    ) AS v(namespace, key_path, en_value, es_value)
  LOOP
    SELECT id INTO v_ns_id FROM t_translation_namespaces WHERE namespace = rec.namespace;
    IF v_ns_id IS NULL THEN
      INSERT INTO t_translation_namespaces (namespace, description)
      VALUES (rec.namespace, 'Client-facing translations') RETURNING id INTO v_ns_id;
    END IF;

    -- Skip when the key already exists anywhere the client route serves.
    IF EXISTS (
      SELECT 1 FROM t_translation_keys tk
        JOIN t_translation_namespaces tn ON tn.id = tk.namespace_id
       WHERE tk.key_path = rec.key_path AND tn.namespace IN ('client', 'common', 'scheduler')
    ) THEN
      CONTINUE;
    END IF;

    INSERT INTO t_translation_keys (namespace_id, key_path, description, default_value, is_active)
    VALUES (v_ns_id, rec.key_path, 'Client dashboard string', rec.en_value, true)
    ON CONFLICT (namespace_id, key_path) DO NOTHING
    RETURNING id INTO v_key_id;
    IF v_key_id IS NULL THEN CONTINUE; END IF;

    INSERT INTO t_translations (key_id, language_id, value, is_approved, translated_by)
    VALUES (v_key_id, v_en_id, rec.en_value, true, 'claude-assisted — needs native review')
    ON CONFLICT (key_id, language_id) DO NOTHING;
    INSERT INTO t_translations (key_id, language_id, value, is_approved, translated_by)
    VALUES (v_key_id, v_es_id, rec.es_value, true, 'claude-assisted — needs native review')
    ON CONFLICT (key_id, language_id) DO NOTHING;
    v_key_id := NULL;
  END LOOP;
END $$;
