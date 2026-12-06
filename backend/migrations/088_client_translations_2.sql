-- 088_client_translations_2.sql
-- Second seed batch: 65 client-dashboard keys used via t() that exist in neither the DB nor
-- src/translations/en.ts (client.toggleTheme.*, general.*, settings.alerts.*, session.*,
-- serviceRequests.* file/reschedule/unsaved strings, locations.errors.email*, ...). 56 had inline
-- English fallbacks (copied verbatim); 9 had none and showed a raw/readable-key label:
-- client.notifications, client.toggleTheme.dark/light, languageSelector.selectLanguage,
-- locations.errors.{emailConsecutiveDots,emailInvalidChars,emailStartEndDot,invalidEmailFormat},
-- locations.validation.validatingEmail (English written from the UI context).
-- Same semantics as 087: idempotent, skips a key that already exists in client/common/scheduler,
-- never overwrites (ON CONFLICT DO NOTHING), approved rows, Spanish (usted) flagged for native review.
-- common.* keys go in the 'common' namespace (seeded by 007); all others in 'client'.
-- Companion code: src/components/client/*, src/pages/ClientDashboard.tsx.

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
    ('client', 'client.notifications', 'Notifications', 'Notificaciones'),
    ('client', 'client.toggleTheme.dark', 'Switch to dark mode', 'Cambiar a modo oscuro'),
    ('client', 'client.toggleTheme.light', 'Switch to light mode', 'Cambiar a modo claro'),
    ('common', 'common.save', 'Save', 'Guardar'),
    ('common', 'common.saving', 'Saving...', 'Guardando...'),
    ('client', 'devices.errors.upgradeFailed', 'Could not start checkout. Please try again.', 'No se pudo iniciar el pago. Por favor, inténtelo de nuevo.'),
    ('client', 'devices.trialManager.upgradeRedirecting', 'Opening secure checkout…', 'Abriendo el pago seguro…'),
    ('client', 'files.viewServiceRequest', 'View service request', 'Ver solicitud de servicio'),
    ('client', 'general.disabled', 'Disabled', 'Desactivado'),
    ('client', 'general.email', 'Email', 'Correo electrónico'),
    ('client', 'general.enabled', 'Enabled', 'Activado'),
    ('client', 'general.hide', 'Hide', 'Ocultar'),
    ('client', 'general.push', 'Push', 'Push'),
    ('client', 'general.retry', 'Try Again', 'Intentar de nuevo'),
    ('client', 'general.show', 'Show', 'Mostrar'),
    ('client', 'languageSelector.selectLanguage', 'Select language', 'Seleccionar idioma'),
    ('client', 'locations.errors.emailConsecutiveDots', 'Email address cannot contain consecutive dots', 'La dirección de correo electrónico no puede contener puntos consecutivos'),
    ('client', 'locations.errors.emailInvalidChars', 'Email address contains invalid characters: {chars}', 'La dirección de correo electrónico contiene caracteres no válidos: {chars}'),
    ('client', 'locations.errors.emailStartEndDot', 'Email address cannot start or end with a dot before the @', 'La dirección de correo electrónico no puede comenzar ni terminar con un punto antes de la @'),
    ('client', 'locations.errors.invalidEmailFormat', 'Please enter a valid email address', 'Por favor, ingrese una dirección de correo electrónico válida'),
    ('client', 'locations.validation.validatingEmail', 'Validating email domain...', 'Validando el dominio del correo electrónico...'),
    ('client', 'serviceRequests.confirmFileDelete', 'Are you sure you want to delete this file? This action cannot be undone.', '¿Está seguro de que desea eliminar este archivo? Esta acción no se puede deshacer.'),
    ('client', 'serviceRequests.deleteFile', 'Delete file', 'Eliminar archivo'),
    ('client', 'serviceRequests.descriptionPlaceholder', 'Enter description...', 'Ingrese la descripción...'),
    ('client', 'serviceRequests.discardChanges', 'Discard Changes', 'Descartar cambios'),
    ('client', 'serviceRequests.downloadFile', 'Download file', 'Descargar archivo'),
    ('client', 'serviceRequests.fileDeleteError', 'Failed to delete file. Please try again.', 'No se pudo eliminar el archivo. Por favor, inténtelo de nuevo.'),
    ('client', 'serviceRequests.fileRenameError', 'Failed to rename file. Please try again.', 'No se pudo cambiar el nombre del archivo. Por favor, inténtelo de nuevo.'),
    ('client', 'serviceRequests.noDescription', 'No description', 'Sin descripción'),
    ('client', 'serviceRequests.noteSubmitError', 'Failed to submit note. Please try again.', 'No se pudo enviar la nota. Por favor, inténtelo de nuevo.'),
    ('client', 'serviceRequests.renameFile', 'Rename file', 'Cambiar nombre del archivo'),
    ('client', 'serviceRequests.reschedule.button', 'Reschedule', 'Reprogramar'),
    ('client', 'serviceRequests.reschedule.error', 'Failed to reschedule service request', 'No se pudo reprogramar la solicitud de servicio'),
    ('client', 'serviceRequests.reschedule.success', 'Service request rescheduled successfully', 'La solicitud de servicio se reprogramó correctamente'),
    ('client', 'serviceRequests.reschedule.title', 'Reschedule Service Request', 'Reprogramar solicitud de servicio'),
    ('client', 'serviceRequests.scanning', 'Scanning...', 'Analizando...'),
    ('client', 'serviceRequests.scheduledDateTime', 'Scheduled Date & Time', 'Fecha y hora programadas'),
    ('client', 'serviceRequests.unsavedChanges', 'Unsaved Changes', 'Cambios sin guardar'),
    ('client', 'serviceRequests.unsavedChangesMessage', 'You have unsaved changes. Are you sure you want to close this service request? All unsaved changes will be lost.', 'Tiene cambios sin guardar. ¿Está seguro de que desea cerrar esta solicitud de servicio? Se perderán todos los cambios sin guardar.'),
    ('client', 'serviceRequests.updateError', 'Failed to update title. Please try again.', 'No se pudo actualizar el título. Por favor, inténtelo de nuevo.'),
    ('client', 'serviceRequests.uploadFailed', 'Upload failed', 'Error al cargar el archivo'),
    ('client', 'serviceRequests.uploadPending', 'Pending...', 'Pendiente...'),
    ('client', 'serviceRequests.uploadSuccess', 'Upload complete!', '¡Carga completada!'),
    ('client', 'session.timeTooltip', 'Time until session expires', 'Tiempo restante hasta que expire la sesión'),
    ('client', 'session.warning', 'Session expires soon', 'La sesión expirará pronto'),
    ('client', 'session.warningTooltip', 'Session expires soon', 'La sesión expirará pronto'),
    ('client', 'settings.alerts.bulkDisabled', 'All alert notifications disabled', 'Se desactivaron todas las notificaciones de alertas'),
    ('client', 'settings.alerts.bulkDisableFailed', 'Failed to disable alerts', 'No se pudieron desactivar las alertas'),
    ('client', 'settings.alerts.bulkEnabled', 'Alerts enabled for all monitored devices', 'Alertas activadas para todos los dispositivos monitoreados'),
    ('client', 'settings.alerts.bulkEnableFailed', 'Failed to enable alerts', 'No se pudieron activar las alertas'),
    ('client', 'settings.alerts.channels', 'Notification Channels', 'Canales de notificación'),
    ('client', 'settings.alerts.description', 'Receive notifications when your monitored devices have issues', 'Reciba notificaciones cuando sus dispositivos monitoreados tengan problemas'),
    ('client', 'settings.alerts.digestMode', 'Daily digest instead of real-time', 'Resumen diario en lugar de tiempo real'),
    ('client', 'settings.alerts.digestTime', 'Sent daily at', 'Se envía diariamente a las'),
    ('client', 'settings.alerts.disableAll', 'Disable All', 'Desactivar todas'),
    ('client', 'settings.alerts.enableAll', 'Enable All', 'Activar todas'),
    ('client', 'settings.alerts.language', 'Alert Language', 'Idioma de las alertas'),
    ('client', 'settings.alerts.subscribed', 'Alert notifications enabled for this device', 'Notificaciones de alertas activadas para este dispositivo'),
    ('client', 'settings.alerts.title', 'System Alert Notifications', 'Notificaciones de alertas del sistema'),
    ('client', 'settings.alerts.unsubscribed', 'Alert notifications disabled for this device', 'Notificaciones de alertas desactivadas para este dispositivo'),
    ('client', 'settings.alerts.updated', 'Alert preferences updated successfully', 'Las preferencias de alertas se actualizaron correctamente'),
    ('client', 'settings.alerts.updateFailed', 'Failed to update alert subscription', 'No se pudo actualizar la suscripción de alertas'),
    ('client', 'settings.profile.timezone', 'Timezone', 'Zona horaria'),
    ('client', 'settings.profile.timezoneAuto', 'Auto-detect', 'Detectar automáticamente'),
    ('client', 'settings.profile.timezoneDetected', 'Detected: {{timezone}}', 'Detectada: {{timezone}}')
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
