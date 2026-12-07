-- 104_health_reason_translations.sql
-- en+es translations for CLIENT-FACING text that earlier features emitted as English only:
--   * client.devices.reason.<code>      device health reasons (fleetReportService.scoreDevice; codes = HEALTH_REASON_CODES).
--                                       Placeholders {{percent}} / {{count}} come from each reason's `params`.
--   * client.monthlyReport.action.<code> / .did.<code>   monthly report recommended actions and "what we did" lines.
--   * email.monthlyReport.*             monthly report email chrome (loaded server-side by monthlyReportDelivery per
--                                       recipient users.language_preference; English falls back to built-in strings).
--   * login.mfa.signInAgain, payment.{invoiceLabel,amountDueLabel,error,initializingPayment}, settings.tabs.trustedDevices
--                                       keys used with inline English fallbacks but never seeded.
-- Same semantics as 087/088/103: idempotent, skips keys that already exist in client/common/scheduler,
-- never overwrites (ON CONFLICT DO NOTHING), Spanish (usted) flagged for native review.
-- Companion code: backend/services/fleetReportService.js, monthlyReportService.js, monthlyReportDelivery.js,
-- src/components/client/MyDevices.tsx, MonthlyReportCard.tsx, StripePaymentForm.tsx, InvoicePaymentModal.tsx.
-- ROLLBACK (only rows this migration created; translated_by marker is shared, so match by key list):
--   DELETE FROM t_translation_keys WHERE key_path LIKE 'client.devices.reason.%'
--      OR key_path LIKE 'client.monthlyReport.action.%' OR key_path LIKE 'client.monthlyReport.did.%'
--      OR key_path LIKE 'email.monthlyReport.%' OR key_path IN ('login.mfa.signInAgain','payment.invoiceLabel',
--         'payment.amountDueLabel','payment.error','payment.initializingPayment','settings.tabs.trustedDevices');
--   (t_translations rows cascade or must be deleted first if the FK is not ON DELETE CASCADE.)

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
    ('client', 'client.devices.reason.never_reported', 'The device has never reported in', 'El dispositivo nunca se ha comunicado.'),
    ('client', 'client.devices.reason.offline_over_24h', 'The device has been offline for more than 24 hours', 'El dispositivo lleva más de 24 horas sin conexión.'),
    ('client', 'client.devices.reason.offline', 'The device is currently offline', 'El dispositivo está sin conexión en este momento.'),
    ('client', 'client.devices.reason.no_metrics', 'No health data received yet', 'Aún no se han recibido datos de estado.'),
    ('client', 'client.devices.reason.disk_critical', 'Disk is {{percent}}% full', 'El disco está lleno al {{percent}}%.'),
    ('client', 'client.devices.reason.disk_warning', 'Disk is {{percent}}% full', 'El disco está lleno al {{percent}}%.'),
    ('client', 'client.devices.reason.disk_failing', 'The disk reports it may be failing', 'El disco indica que podría estar fallando.'),
    ('client', 'client.devices.reason.os_end_of_life', 'The operating system is past end of life', 'El sistema operativo ya no recibe soporte.'),
    ('client', 'client.devices.reason.os_eol_soon', 'The operating system is near or at end of support', 'El sistema operativo está por terminar su soporte o ya lo terminó.'),
    ('client', 'client.devices.reason.security_patches', '{{count}} security update(s) pending', '{{count}} actualización(es) de seguridad pendiente(s)'),
    ('client', 'client.devices.reason.patches_pending', '{{count}} update(s) pending', '{{count}} actualización(es) pendiente(s)'),
    ('client', 'client.devices.reason.protection_off', 'Antivirus and firewall are both off', 'El antivirus y el firewall están desactivados.'),
    ('client', 'client.devices.reason.antivirus_off', 'Antivirus is off or not installed', 'El antivirus está desactivado o no está instalado.'),
    ('client', 'client.devices.reason.firewall_off', 'Firewall is off', 'El firewall está desactivado.'),
    ('client', 'client.devices.reason.antivirus_outdated', 'Antivirus definitions are out of date', 'Las definiciones del antivirus están desactualizadas.'),
    ('client', 'client.devices.reason.backup_issues', 'A backup reports problems', 'Una copia de seguridad reporta problemas.'),
    ('client', 'client.devices.reason.critical_alert', '{{count}} open critical alert(s)', '{{count}} alerta(s) crítica(s) abierta(s)'),
    ('client', 'client.devices.reason.open_alerts', '{{count}} open warning/high-severity alert(s)', '{{count}} alerta(s) abierta(s) de advertencia o gravedad alta'),
    ('client', 'client.monthlyReport.action.never_reported', 'Check that the monitoring app is installed and the computer has internet access.', 'Verifique que la aplicación de monitoreo esté instalada y que la computadora tenga acceso a internet.'),
    ('client', 'client.monthlyReport.action.offline_over_24h', 'Power the computer on and connect it to the internet, or let us know if it was retired.', 'Encienda la computadora y conéctela a internet, o avísenos si ya no se usa.'),
    ('client', 'client.monthlyReport.action.offline', 'Check that the computer is turned on and connected to the internet.', 'Verifique que la computadora esté encendida y conectada a internet.'),
    ('client', 'client.monthlyReport.action.no_metrics', 'No action needed yet; health data should appear shortly.', 'Por ahora no es necesario hacer nada; los datos de estado deberían aparecer pronto.'),
    ('client', 'client.monthlyReport.action.disk_critical', 'Free up disk space or schedule a storage upgrade soon.', 'Libere espacio en el disco o programe pronto una ampliación de almacenamiento.'),
    ('client', 'client.monthlyReport.action.disk_warning', 'Free up disk space or plan a storage upgrade.', 'Libere espacio en el disco o planifique una ampliación de almacenamiento.'),
    ('client', 'client.monthlyReport.action.disk_failing', 'Back up important files now and schedule a disk replacement.', 'Haga ahora una copia de seguridad de sus archivos importantes y programe el reemplazo del disco.'),
    ('client', 'client.monthlyReport.action.os_end_of_life', 'Schedule an operating system upgrade or replacement; it no longer receives security fixes.', 'Programe una actualización o el reemplazo del sistema operativo; ya no recibe correcciones de seguridad.'),
    ('client', 'client.monthlyReport.action.os_eol_soon', 'Plan an operating system upgrade before support ends.', 'Planifique una actualización del sistema operativo antes de que termine su soporte.'),
    ('client', 'client.monthlyReport.action.security_patches', 'Restart and install pending security updates, or ask us to schedule them.', 'Reinicie e instale las actualizaciones de seguridad pendientes, o pídanos que las programemos.'),
    ('client', 'client.monthlyReport.action.patches_pending', 'Install pending updates at a convenient time, or ask us to schedule them.', 'Instale las actualizaciones pendientes en un momento conveniente, o pídanos que las programemos.'),
    ('client', 'client.monthlyReport.action.protection_off', 'Turn on antivirus and the firewall right away; contact us if you need help.', 'Active el antivirus y el firewall de inmediato; contáctenos si necesita ayuda.'),
    ('client', 'client.monthlyReport.action.antivirus_off', 'Turn on or install antivirus protection; contact us if you need help.', 'Active o instale la protección antivirus; contáctenos si necesita ayuda.'),
    ('client', 'client.monthlyReport.action.antivirus_outdated', 'Let the antivirus update its definitions; contact us if it does not.', 'Permita que el antivirus actualice sus definiciones; contáctenos si no lo hace.'),
    ('client', 'client.monthlyReport.action.firewall_off', 'Turn the firewall back on.', 'Vuelva a activar el firewall.'),
    ('client', 'client.monthlyReport.action.backup_issues', 'Check the backup; contact us if the problem continues.', 'Revise la copia de seguridad; contáctenos si el problema continúa.'),
    ('client', 'client.monthlyReport.action.critical_alert', 'Our team has been alerted; contact us if the problem is affecting your work.', 'Nuestro equipo ya fue alertado; contáctenos si el problema afecta su trabajo.'),
    ('client', 'client.monthlyReport.action.open_alerts', 'Our team has been alerted and will follow up if needed.', 'Nuestro equipo ya fue alertado y dará seguimiento si es necesario.'),
    ('client', 'client.monthlyReport.action.default', 'Contact us and we will take a look.', 'Contáctenos y lo revisaremos.'),
    ('client', 'client.monthlyReport.did.alertsResolved', 'Resolved {{count}} monitoring alert(s) on your devices.', 'Resolvimos {{count}} alerta(s) de monitoreo en sus dispositivos.'),
    ('client', 'client.monthlyReport.did.requestsCompleted', 'Completed {{count}} service request(s) for your business.', 'Completamos {{count}} solicitud(es) de servicio para su empresa.'),
    ('client', 'client.monthlyReport.did.requestsOpened', 'Handled {{count}} new service request(s) from your team.', 'Atendimos {{count}} nueva(s) solicitud(es) de servicio de su equipo.'),
    ('client', 'email.monthlyReport.subject', 'Your monthly IT health report', 'Su informe mensual de estado de TI'),
    ('client', 'email.monthlyReport.title', 'Monthly IT health report', 'Informe mensual de estado de TI'),
    ('client', 'email.monthlyReport.uptimeNote', 'Based on how often devices check in', 'Según la frecuencia con que los dispositivos se comunican'),
    ('client', 'email.monthlyReport.assessed', '{{count}} device(s) assessed', '{{count}} dispositivo(s) evaluado(s)'),
    ('client', 'email.monthlyReport.textAssessed', '{{count}} assessed', '{{count}} evaluado(s)'),
    ('client', 'email.monthlyReport.alertsRaised', '{{raised}} alert(s) raised, {{resolved}} resolved.', '{{raised}} alerta(s) generada(s), {{resolved}} resuelta(s).'),
    ('client', 'email.monthlyReport.colSeverity', 'Severity', 'Gravedad'),
    ('client', 'email.monthlyReport.colRaised', 'Raised', 'Generadas'),
    ('client', 'email.monthlyReport.colResolved', 'Resolved', 'Resueltas'),
    ('client', 'email.monthlyReport.more', '...and {{count}} more.', '...y {{count}} más.'),
    ('client', 'email.monthlyReport.textUptime', 'Uptime (estimate, based on how often devices check in)', 'Tiempo en línea (estimado, según la frecuencia con que los dispositivos se comunican)'),
    ('client', 'email.monthlyReport.textPatches', 'Devices with no pending updates', 'Dispositivos sin actualizaciones pendientes'),
    ('client', 'email.monthlyReport.footerHtml', 'Uptime is an estimate derived from how often your devices reported in, not a measured guarantee. Device health and update status are as of {{date}}.', 'El tiempo en línea es un estimado basado en la frecuencia con que sus dispositivos se comunicaron, no una garantía medida. El estado de los dispositivos y de las actualizaciones corresponde al {{date}}.'),
    ('client', 'email.monthlyReport.footerText', 'Uptime is an estimate, not a measured guarantee.', 'El tiempo en línea es un estimado, no una garantía medida.'),
    ('client', 'email.monthlyReport.optOut', 'To stop receiving this monthly report, reply to this email and we will turn it off.', 'Para dejar de recibir este informe mensual, responda a este correo y lo desactivaremos.'),
    ('client', 'login.mfa.signInAgain', 'For your security, please sign in again to get a new verification code.', 'Por su seguridad, inicie sesión de nuevo para recibir un nuevo código de verificación.'),
    ('client', 'payment.invoiceLabel', 'Invoice:', 'Factura:'),
    ('client', 'payment.amountDueLabel', 'Amount Due:', 'Monto a pagar:'),
    ('client', 'payment.error', 'Payment Error', 'Error de pago'),
    ('client', 'payment.initializingPayment', 'Initializing secure payment...', 'Iniciando el pago seguro...'),
    ('client', 'settings.tabs.trustedDevices', 'Trusted Devices', 'Dispositivos de confianza')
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
