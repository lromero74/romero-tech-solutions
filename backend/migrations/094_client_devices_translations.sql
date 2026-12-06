-- 094_client_devices_translations.sql
-- Client-dashboard strings for the "My devices" health page (32 keys, en + es): dashboard.nav.myDevices and client.devices.*.
-- Same semantics as 087/088/091: idempotent, skips a key that already exists in client/common/scheduler,
-- never overwrites (ON CONFLICT DO NOTHING), approved rows, Spanish (usted) flagged for native review.
-- Companion code: src/components/client/MyDevices.tsx, src/pages/ClientDashboard.tsx.
-- NOT translated: per-device health reason sentences, which are plain English strings produced by the backend
-- (backend/services/fleetReportService.js) and shown as received.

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
    ('client', 'dashboard.nav.myDevices', 'My devices', 'Mis dispositivos'),
    ('client', 'client.devices.title', 'My devices', 'Mis dispositivos'),
    ('client', 'client.devices.subtitle', 'A plain-language look at how your computers are doing.', 'Un resumen en lenguaje sencillo de cómo están sus computadoras.'),
    ('client', 'client.devices.refresh', 'Refresh', 'Actualizar'),
    ('client', 'client.devices.loading', 'Loading your devices...', 'Cargando sus dispositivos...'),
    ('client', 'client.devices.error', 'We could not load your device information.', 'No pudimos cargar la información de sus dispositivos.'),
    ('client', 'client.devices.retry', 'Try again', 'Intentar de nuevo'),
    ('client', 'client.devices.unnamed', 'Unnamed device', 'Dispositivo sin nombre'),
    ('client', 'client.devices.listLabel', 'Your devices', 'Sus dispositivos'),
    ('client', 'client.devices.overall.green', 'All of your devices are healthy.', 'Todos sus dispositivos están en buen estado.'),
    ('client', 'client.devices.overall.amber', 'Some of your devices need attention.', 'Algunos de sus dispositivos necesitan atención.'),
    ('client', 'client.devices.overall.red', 'Some of your devices need action.', 'Algunos de sus dispositivos requieren acción.'),
    ('client', 'client.devices.overall.none', 'No devices are being monitored yet.', 'Aún no se está monitoreando ningún dispositivo.'),
    ('client', 'client.devices.summary.online', 'Devices online', 'Dispositivos en línea'),
    ('client', 'client.devices.summary.patches', 'Up to date with updates', 'Al día con las actualizaciones'),
    ('client', 'client.devices.summary.uptime', 'Uptime (estimate)', 'Tiempo en línea (estimado)'),
    ('client', 'client.devices.summary.alerts', 'Open alerts', 'Alertas abiertas'),
    ('client', 'client.devices.summary.uptimeNote', 'Uptime is an estimate based on how often your devices check in.', 'El tiempo en línea es un estimado basado en la frecuencia con que sus dispositivos se comunican.'),
    ('client', 'client.devices.summary.alertsNote', 'Our team is notified about open alerts and will follow up when needed.', 'Nuestro equipo recibe aviso de las alertas abiertas y le contactará cuando sea necesario.'),
    ('client', 'client.devices.status.green', 'Healthy', 'En buen estado'),
    ('client', 'client.devices.status.amber', 'Needs attention', 'Necesita atención'),
    ('client', 'client.devices.status.red', 'Action needed', 'Requiere acción'),
    ('client', 'client.devices.lastSeen.label', 'Last seen', 'Última conexión'),
    ('client', 'client.devices.lastSeen.online', 'Online now', 'En línea ahora'),
    ('client', 'client.devices.lastSeen.recent', 'Seen in the last 24 hours', 'Visto en las últimas 24 horas'),
    ('client', 'client.devices.lastSeen.days', 'Seen in the last week', 'Visto en la última semana'),
    ('client', 'client.devices.lastSeen.stale', 'Not seen in over a week', 'Sin conexión desde hace más de una semana'),
    ('client', 'client.devices.lastSeen.never', 'Has not reported in yet', 'Aún no se ha comunicado'),
    ('client', 'client.devices.empty.title', 'No devices yet', 'Aún no hay dispositivos'),
    ('client', 'client.devices.empty.body', 'Install our small monitoring app on a computer and its health will show up here.', 'Instale nuestra pequeña aplicación de monitoreo en una computadora y su estado aparecerá aquí.'),
    ('client', 'client.devices.empty.install', 'Install on a device', 'Instalar en un dispositivo'),
    ('client', 'client.devices.empty.hide', 'Hide installer', 'Ocultar instalador')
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
