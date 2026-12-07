-- 105_alert_detail_translations.sql
-- Standardized alert detail card (client variant): 118 client-facing strings (severity, titles, plain-language
-- summaries, fact labels/values, status line, timeline, next-step text) under 'alerts.detail.*', en + es.
-- Placeholders use the single-brace {param} form the client t() supports. Same semantics as 087/088/103:
-- idempotent, skips keys that already exist in client/common/scheduler, never overwrites
-- (ON CONFLICT DO NOTHING), Spanish (usted, Latin American) flagged for native review.
-- Source of truth for the English/Spanish copy is CATALOG in backend/utils/alertPresentation.js;
-- src/__tests__/utils/alertPresentation.test.ts keeps this file in parity with it.
-- Companion code: backend/utils/alertPresentation.js, src/components/shared/AlertDetailCard.tsx,
-- backend/templates/alertEmailTemplates.js (emails use CATALOG directly, not these DB rows).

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
    ('client', 'alerts.detail.raw', '{text}', '{text}'),
    ('client', 'alerts.detail.sev.critical', 'Critical', 'Crítica'),
    ('client', 'alerts.detail.sev.high', 'High', 'Alta'),
    ('client', 'alerts.detail.sev.medium', 'Medium', 'Media'),
    ('client', 'alerts.detail.sev.warning', 'Warning', 'Advertencia'),
    ('client', 'alerts.detail.sev.low', 'Low', 'Baja'),
    ('client', 'alerts.detail.sev.info', 'Info', 'Información'),
    ('client', 'alerts.detail.sev.unknown', 'Alert', 'Alerta'),
    ('client', 'alerts.detail.metric.cpu', 'CPU', 'CPU'),
    ('client', 'alerts.detail.metric.memory', 'Memory', 'Memoria'),
    ('client', 'alerts.detail.metric.disk', 'Disk', 'Disco'),
    ('client', 'alerts.detail.metric.unknown', 'Resource', 'Recurso'),
    ('client', 'alerts.detail.dev.thisDevice', 'this device', 'este equipo'),
    ('client', 'alerts.detail.title.highUtilization', 'High {metric} usage', 'Uso alto de {metric}'),
    ('client', 'alerts.detail.title.lowUtilization', 'Unusually low {metric} usage', 'Uso de {metric} inusualmente bajo'),
    ('client', 'alerts.detail.title.risingTrend', '{metric} usage is climbing', 'El uso de {metric} va en aumento'),
    ('client', 'alerts.detail.title.decliningTrend', '{metric} usage is dropping', 'El uso de {metric} va en descenso'),
    ('client', 'alerts.detail.title.volatilitySpike', '{metric} usage is swinging widely', 'El uso de {metric} varía bruscamente'),
    ('client', 'alerts.detail.title.statAnomaly', 'Unusual {metric} usage', 'Uso inusual de {metric}'),
    ('client', 'alerts.detail.title.statTrend', '{metric} is trending toward its limit', '{metric} se acerca a su límite'),
    ('client', 'alerts.detail.title.diskFilling', 'Disk is filling up', 'El disco se está llenando'),
    ('client', 'alerts.detail.title.memoryClimbing', 'Memory usage is climbing', 'El uso de memoria va en aumento'),
    ('client', 'alerts.detail.title.backup', 'Backup problems', 'Problemas con las copias de seguridad'),
    ('client', 'alerts.detail.title.certExpired', 'Certificate has expired', 'Un certificado ha vencido'),
    ('client', 'alerts.detail.title.certExpiring', 'Certificate expires soon', 'Un certificado vence pronto'),
    ('client', 'alerts.detail.title.agentRule', 'Device alert', 'Alerta del equipo'),
    ('client', 'alerts.detail.title.unknown', 'Alert', 'Alerta'),
    ('client', 'alerts.detail.check.reboot_pending', 'Reboot pending', 'Reinicio pendiente'),
    ('client', 'alerts.detail.check.time_drift', 'System clock drift', 'Desfase del reloj del sistema'),
    ('client', 'alerts.detail.check.crashdumps', 'Crash dumps detected', 'Se detectaron volcados por fallos'),
    ('client', 'alerts.detail.check.top_processes', 'Top resource consumers', 'Programas que más recursos consumen'),
    ('client', 'alerts.detail.check.listening_ports', 'Listening ports changed', 'Cambiaron los puertos en escucha'),
    ('client', 'alerts.detail.check.update_history_failures', 'OS update failure', 'Falla en una actualización del sistema'),
    ('client', 'alerts.detail.check.domain_status', 'Domain join status', 'Estado de la unión al dominio'),
    ('client', 'alerts.detail.check.mapped_drives', 'Mapped drive issue', 'Problema con una unidad de red'),
    ('client', 'alerts.detail.sum.highUtilization', '{metric} on {device} is running higher than it should.', 'El uso de {metric} en {device} está más alto de lo normal.'),
    ('client', 'alerts.detail.sum.lowUtilization', '{metric} on {device} is unusually low compared with normal activity.', 'El uso de {metric} en {device} está inusualmente bajo en comparación con la actividad normal.'),
    ('client', 'alerts.detail.sum.risingTrend', '{metric} on {device} has been climbing steadily.', 'El uso de {metric} en {device} ha ido aumentando de forma constante.'),
    ('client', 'alerts.detail.sum.decliningTrend', '{metric} on {device} has been dropping steadily.', 'El uso de {metric} en {device} ha ido disminuyendo de forma constante.'),
    ('client', 'alerts.detail.sum.volatilitySpike', '{metric} on {device} is jumping up and down more than usual.', 'El uso de {metric} en {device} sube y baja más de lo habitual.'),
    ('client', 'alerts.detail.sum.statAnomaly', '{metric} on {device} is much higher than it usually is at this time.', 'El uso de {metric} en {device} es mucho más alto de lo habitual a esta hora.'),
    ('client', 'alerts.detail.sum.statAnomalyHard', '{metric} on {device} has reached its critical limit.', 'El uso de {metric} en {device} llegó a su límite crítico.'),
    ('client', 'alerts.detail.sum.diskTrendMany', 'Disk space on {device} is being used up steadily and could be full in about {days} days.', 'El espacio en disco de {device} se consume de forma constante y podría llenarse en unos {days} días.'),
    ('client', 'alerts.detail.sum.diskTrendOne', 'Disk space on {device} is being used up steadily and could be full in about 1 day.', 'El espacio en disco de {device} se consume de forma constante y podría llenarse en aproximadamente 1 día.'),
    ('client', 'alerts.detail.sum.trendMany', '{metric} use on {device} keeps rising and could reach its limit in about {days} days.', 'El uso de {metric} en {device} sigue subiendo y podría llegar a su límite en unos {days} días.'),
    ('client', 'alerts.detail.sum.trendOne', '{metric} use on {device} keeps rising and could reach its limit in about 1 day.', 'El uso de {metric} en {device} sigue subiendo y podría llegar a su límite en aproximadamente 1 día.'),
    ('client', 'alerts.detail.sum.trendNow', '{metric} use on {device} keeps rising and is already at its limit.', 'El uso de {metric} en {device} sigue subiendo y ya está en su límite.'),
    ('client', 'alerts.detail.sum.trendNoEta', '{metric} use on {device} keeps rising.', 'El uso de {metric} en {device} sigue subiendo.'),
    ('client', 'alerts.detail.sum.backupOne', 'A backup job on {device} reported problems.', 'Una tarea de copia de seguridad en {device} reportó problemas.'),
    ('client', 'alerts.detail.sum.backupMany', '{count} backup jobs on {device} reported problems.', '{count} tareas de copia de seguridad en {device} reportaron problemas.'),
    ('client', 'alerts.detail.sum.certExpiredToday', 'A certificate on {device} has expired.', 'Un certificado en {device} ha vencido.'),
    ('client', 'alerts.detail.sum.certExpiredOne', 'A certificate on {device} expired 1 day ago.', 'Un certificado en {device} venció hace 1 día.'),
    ('client', 'alerts.detail.sum.certExpiredMany', 'A certificate on {device} expired {days} days ago.', 'Un certificado en {device} venció hace {days} días.'),
    ('client', 'alerts.detail.sum.certSoonOne', 'A certificate on {device} expires in 1 day.', 'Un certificado en {device} vence en 1 día.'),
    ('client', 'alerts.detail.sum.certSoonMany', 'A certificate on {device} expires in {days} days.', 'Un certificado en {device} vence en {days} días.'),
    ('client', 'alerts.detail.sum.reboot_pending', '{device} needs a restart to finish applying updates or changes.', '{device} necesita reiniciarse para terminar de aplicar actualizaciones o cambios.'),
    ('client', 'alerts.detail.sum.time_drift', 'The clock on {device} is out of sync with the correct time.', 'El reloj de {device} no está sincronizado con la hora correcta.'),
    ('client', 'alerts.detail.sum.crashdumps', '{device} has recorded system crashes.', '{device} registró fallos del sistema.'),
    ('client', 'alerts.detail.sum.top_processes', 'A few programs on {device} are using most of its resources.', 'Algunos programas en {device} están usando la mayor parte de sus recursos.'),
    ('client', 'alerts.detail.sum.listening_ports', 'The network ports open on {device} have changed.', 'Cambiaron los puertos de red abiertos en {device}.'),
    ('client', 'alerts.detail.sum.update_history_failures', 'An operating system update failed on {device}.', 'Falló una actualización del sistema operativo en {device}.'),
    ('client', 'alerts.detail.sum.domain_status', '{device} has a problem with its domain connection.', '{device} tiene un problema con su conexión al dominio.'),
    ('client', 'alerts.detail.sum.mapped_drives', 'A network drive on {device} is not connecting.', 'Una unidad de red en {device} no se está conectando.'),
    ('client', 'alerts.detail.sum.healthCheck', '{device} reported a problem: {label}.', '{device} reportó un problema: {label}.'),
    ('client', 'alerts.detail.sum.none', 'No further details were recorded.', 'No se registraron más detalles.'),
    ('client', 'alerts.detail.fact.now', 'Now', 'Ahora'),
    ('client', 'alerts.detail.fact.limit', 'Limit', 'Límite'),
    ('client', 'alerts.detail.fact.usual', 'Usual level', 'Nivel habitual'),
    ('client', 'alerts.detail.fact.trend', 'Trend', 'Tendencia'),
    ('client', 'alerts.detail.fact.eta', 'Reaches limit', 'Llega al límite'),
    ('client', 'alerts.detail.fact.pattern', 'Pattern', 'Patrón'),
    ('client', 'alerts.detail.fact.lasting', 'Lasting', 'Duración'),
    ('client', 'alerts.detail.fact.signals', 'Signals', 'Señales'),
    ('client', 'alerts.detail.fact.deviation', 'Deviation', 'Desviación'),
    ('client', 'alerts.detail.fact.issues', 'Problems', 'Problemas'),
    ('client', 'alerts.detail.fact.checked', 'Backups checked', 'Copias revisadas'),
    ('client', 'alerts.detail.fact.affected', 'Affected', 'Afectadas'),
    ('client', 'alerts.detail.fact.certificate', 'Certificate', 'Certificado'),
    ('client', 'alerts.detail.fact.expires', 'Expires', 'Vence'),
    ('client', 'alerts.detail.fact.timeLeft', 'Time left', 'Tiempo restante'),
    ('client', 'alerts.detail.fact.issuer', 'Issuer', 'Emisor'),
    ('client', 'alerts.detail.fact.check', 'Check', 'Verificación'),
    ('client', 'alerts.detail.fact.drift', 'Clock drift', 'Desfase del reloj'),
    ('client', 'alerts.detail.fact.reported', 'Reported', 'Reportado'),
    ('client', 'alerts.detail.val.perDay', '{value} points per day', '{value} puntos por día'),
    ('client', 'alerts.detail.val.inDays', 'in about {days} days', 'en unos {days} días'),
    ('client', 'alerts.detail.val.inOneDay', 'in about 1 day', 'en aproximadamente 1 día'),
    ('client', 'alerts.detail.val.now', 'already there', 'ya en el límite'),
    ('client', 'alerts.detail.val.minutes', '{n} min', '{n} min'),
    ('client', 'alerts.detail.val.indicatorsAgree', '{n} indicators agree', '{n} indicadores coinciden'),
    ('client', 'alerts.detail.val.expired', 'Expired', 'Vencido'),
    ('client', 'alerts.detail.val.days', '{n} days', '{n} días'),
    ('client', 'alerts.detail.val.oneDay', '1 day', '1 día'),
    ('client', 'alerts.detail.val.seconds', '{n} s', '{n} s'),
    ('client', 'alerts.detail.val.deviation', '{z} typical swings above normal', '{z} variaciones típicas por encima de lo normal'),
    ('client', 'alerts.detail.pattern.high', 'Sustained high use', 'Uso alto sostenido'),
    ('client', 'alerts.detail.pattern.low', 'Unusually low use', 'Uso inusualmente bajo'),
    ('client', 'alerts.detail.pattern.rising', 'Climbing', 'En aumento'),
    ('client', 'alerts.detail.pattern.falling', 'Dropping', 'En descenso'),
    ('client', 'alerts.detail.pattern.volatile', 'Swinging widely', 'Variaciones bruscas'),
    ('client', 'alerts.detail.status.open', 'Open for {duration}', 'Abierta desde hace {duration}'),
    ('client', 'alerts.detail.status.openPlain', 'Open', 'Abierta'),
    ('client', 'alerts.detail.status.acknowledged', 'Acknowledged, open for {duration}', 'Reconocida, abierta desde hace {duration}'),
    ('client', 'alerts.detail.status.acknowledgedPlain', 'Acknowledged', 'Reconocida'),
    ('client', 'alerts.detail.status.resolved', 'Resolved after {duration}', 'Resuelta después de {duration}'),
    ('client', 'alerts.detail.status.resolvedPlain', 'Resolved', 'Resuelta'),
    ('client', 'alerts.detail.duration.lessThanMinute', 'less than a minute', 'menos de un minuto'),
    ('client', 'alerts.detail.tl.detected', 'First detected', 'Detectada por primera vez'),
    ('client', 'alerts.detail.tl.detectedValue', '{metric} was {value}', '{metric} estaba en {value}'),
    ('client', 'alerts.detail.tl.acknowledged', 'Acknowledged', 'Reconocida'),
    ('client', 'alerts.detail.tl.resolved', 'Resolved', 'Resuelta'),
    ('client', 'alerts.detail.tl.by', 'by {name}', 'por {name}'),
    ('client', 'alerts.detail.tl.note', 'Note', 'Nota'),
    ('client', 'alerts.detail.step.client', 'No action is needed right now. Our team is monitoring this and will follow up if needed.', 'No necesita hacer nada por ahora. Nuestro equipo lo está monitoreando y le dará seguimiento si es necesario.'),
    ('client', 'alerts.detail.step.staff', 'Check what is running on the device, then acknowledge the alert once reviewed.', 'Revise qué se está ejecutando en el equipo y reconozca la alerta una vez revisada.'),
    ('client', 'alerts.detail.step.trend', 'Free up space or add capacity before the limit is reached, then acknowledge the alert.', 'Libere espacio o agregue capacidad antes de llegar al límite y luego reconozca la alerta.'),
    ('client', 'alerts.detail.step.backup', 'Check the backup job logs, re-run the failed jobs, then acknowledge the alert.', 'Revise los registros de las tareas de copia, vuelva a ejecutar las fallidas y luego reconozca la alerta.'),
    ('client', 'alerts.detail.step.cert', 'Renew or replace the certificate, then acknowledge the alert.', 'Renueve o reemplace el certificado y luego reconozca la alerta.')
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
