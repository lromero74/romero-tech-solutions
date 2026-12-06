-- 087_client_translations.sql
-- Seeds client-dashboard translation keys that were added in code with inline
-- English fallbacks (agentInstall.*, estimate.*, invoices.* incl. the v1.115.5
-- manual-time / booking-estimate / flat-first-hour strings, scheduler.*,
-- trialDevices.*) so Spanish clients get Spanish instead of the English fallback.
-- The client app (ClientLanguageContext) is DB-first via /api/translations/client/:lang,
-- which serves only is_approved = true rows in namespaces client/common/scheduler.
-- Idempotent and non-destructive: a key is skipped if ANY key with that key_path already
-- exists in the client/common/scheduler namespaces; an existing translation is never
-- overwritten (ON CONFLICT DO NOTHING on UNIQUE(key_id, language_id)).
-- Spanish is machine-assisted (usted form) and flagged in translated_by for native review.
-- Companion code: src/components/client/{AgentInstallCard,InvoicesList,TrialDevicesManager,
-- ServiceScheduler,...}.tsx, src/components/shared/FirstEngagementInvoiceParts.tsx.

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
    ('client', 'agentInstall.errors.generic', 'Could not create a registration code. Please try again.', 'No se pudo crear un código de registro. Por favor, inténtelo de nuevo.'),
    ('client', 'agentInstall.errors.tooMany', 'Too many registration codes requested. Please wait a few minutes and try again.', 'Se solicitaron demasiados códigos de registro. Por favor, espere unos minutos e inténtelo de nuevo.'),
    ('client', 'agentInstall.title', 'Add a device', 'Agregar un dispositivo'),
    ('client', 'agentInstall.loading', 'Checking your plan...', 'Verificando su plan...'),
    ('client', 'agentInstall.limitReached', 'You have reached your device limit. Upgrade your plan or deactivate a device to add another.', 'Ha alcanzado el límite de dispositivos. Mejore su plan o desactive un dispositivo para agregar otro.'),
    ('client', 'agentInstall.manageUpgrade', 'Manage Devices & Upgrade', 'Administrar dispositivos y mejorar el plan'),
    ('client', 'agentInstall.detected', 'We detected:', 'Detectamos:'),
    ('client', 'agentInstall.os', 'Operating system', 'Sistema operativo'),
    ('client', 'agentInstall.arch', 'Architecture', 'Arquitectura'),
    ('client', 'agentInstall.format', 'Package format', 'Formato del paquete'),
    ('client', 'agentInstall.step1', 'Download the RTS Agent installer.', 'Descargue el instalador del Agente RTS.'),
    ('client', 'agentInstall.step2', 'Install it on your device.', 'Instálelo en su dispositivo.'),
    ('client', 'agentInstall.step3', 'Open a terminal (Command Prompt on Windows) and run the command shown below.', 'Abra una terminal (Símbolo del sistema en Windows) y ejecute el comando que se muestra a continuación.'),
    ('client', 'agentInstall.download', 'Download RTS Agent', 'Descargar el Agente RTS'),
    ('client', 'agentInstall.getCode', 'Get my registration code', 'Obtener mi código de registro'),
    ('client', 'agentInstall.copied', 'Copied', 'Copiado'),
    ('client', 'agentInstall.copy', 'Copy', 'Copiar'),
    ('client', 'agentInstall.expires', 'This code expires:', 'Este código vence:'),
    ('client', 'agentInstall.waiting', 'Waiting for your device to connect...', 'Esperando a que su dispositivo se conecte...'),
    ('client', 'agentInstall.connected', 'Device connected', 'Dispositivo conectado'),
    ('scheduler', 'scheduler.baseRate', 'Base Rate', 'Tarifa base'),
    ('scheduler', 'scheduler.total', 'Total', 'Total'),
    ('client', 'invoices.errors.loadFailed', 'Failed to load invoices. Please try again.', 'No se pudieron cargar las facturas. Por favor, inténtelo de nuevo.'),
    ('client', 'invoices.loadingDetails', 'Loading invoice details...', 'Cargando detalles de la factura...'),
    ('client', 'invoices.serviceRequest', 'Service Request', 'Solicitud de servicio'),
    ('client', 'invoices.srTitle', 'SR Title', 'Título de la solicitud'),
    ('client', 'invoices.serviceType', 'Service Type', 'Tipo de servicio'),
    ('client', 'invoices.paymentStatus', 'Payment Status', 'Estado del pago'),
    ('client', 'invoices.issueDate', 'Issue Date', 'Fecha de emisión'),
    ('client', 'invoices.dueDate', 'Due Date', 'Fecha de vencimiento'),
    ('client', 'invoices.rateLabels.standard', 'Standard', 'Estándar'),
    ('client', 'invoices.rateLabels.premium', 'Premium', 'Premium'),
    ('client', 'invoices.rateLabels.emergency', 'Emergency', 'Emergencia'),
    ('client', 'invoices.totalBillable', 'Total Billable:', 'Total facturable:'),
    ('client', 'invoices.rateDescriptions.standard', 'Mon-Fri 8am-5pm', 'Lun-Vie 8 a. m.-5 p. m.'),
    ('client', 'invoices.rateDescriptions.weekend', 'Weekends', 'Fines de semana'),
    ('client', 'invoices.rateDescriptions.emergency', 'Late night/overnight', 'Noche/madrugada'),
    ('client', 'invoices.subtotal', 'Subtotal:', 'Subtotal:'),
    ('client', 'invoices.tax', 'Tax ({percentage}%):', 'Impuesto ({percentage}%):'),
    ('client', 'invoices.totalDue', 'Total Due:', 'Total a pagar:'),
    ('client', 'invoices.paymentTerms', 'Payment due within 30 days of invoice date.', 'El pago vence dentro de los 30 días posteriores a la fecha de la factura.'),
    ('client', 'invoices.thankYou', 'Thank you for your business!', '¡Gracias por su preferencia!'),
    ('client', 'invoices.paymentDate', 'Payment Date:', 'Fecha de pago:'),
    ('client', 'invoices.failedToLoad', 'Failed to load invoice details', 'No se pudieron cargar los detalles de la factura'),
    ('scheduler', 'scheduler.yourTimezone', 'Your timezone:', 'Su zona horaria:'),
    ('scheduler', 'scheduler.ratesBasedOnPacific', 'Rate colors shown are based on Romero Tech Solutions Pacific Time business hours', 'Los colores de las tarifas se basan en el horario comercial de Romero Tech Solutions, hora del Pacífico'),
    ('scheduler', 'scheduler.selectTimeslot', 'Select Timeslot', 'Seleccione un horario'),
    ('scheduler', 'scheduler.preferences', 'Scheduling Preferences', 'Preferencias de programación'),
    ('scheduler', 'scheduler.tierPreference', 'Prefer:', 'Preferir:'),
    ('scheduler', 'scheduler.tierAny', 'Any Rate', 'Cualquier tarifa'),
    ('scheduler', 'scheduler.tierStandard', 'Standard', 'Estándar'),
    ('scheduler', 'scheduler.tierPremium', 'Premium', 'Premium'),
    ('scheduler', 'scheduler.tierEmergency', 'Emergency', 'Emergencia'),
    ('scheduler', 'scheduler.months.jan', 'Jan', 'Ene'),
    ('scheduler', 'scheduler.months.feb', 'Feb', 'Feb'),
    ('scheduler', 'scheduler.months.mar', 'Mar', 'Mar'),
    ('scheduler', 'scheduler.months.apr', 'Apr', 'Abr'),
    ('scheduler', 'scheduler.months.may', 'May', 'May'),
    ('scheduler', 'scheduler.months.jun', 'Jun', 'Jun'),
    ('scheduler', 'scheduler.months.jul', 'Jul', 'Jul'),
    ('scheduler', 'scheduler.months.aug', 'Aug', 'Ago'),
    ('scheduler', 'scheduler.months.sep', 'Sep', 'Sep'),
    ('scheduler', 'scheduler.months.oct', 'Oct', 'Oct'),
    ('scheduler', 'scheduler.months.nov', 'Nov', 'Nov'),
    ('scheduler', 'scheduler.months.dec', 'Dec', 'Dic'),
    ('scheduler', 'scheduler.costDisclaimer', 'Actual cost may vary based on time required to complete the service', 'El costo real puede variar según el tiempo necesario para completar el servicio'),
    ('client', 'trialDevices.loading', 'Loading devices...', 'Cargando dispositivos...'),
    ('client', 'trialDevices.noDevices', 'No devices connected yet', 'Aún no hay dispositivos conectados'),
    ('client', 'trialDevices.installAgent', 'Install the RTS Agent on your device to get started', 'Instale el Agente RTS en su dispositivo para comenzar'),
    ('client', 'agentInstall.hide', 'Hide', 'Ocultar'),
    ('client', 'agentInstall.addAnother', 'Add another device', 'Agregar otro dispositivo'),
    ('client', 'estimate.overrideFirstHour', 'First hour: {price}', 'Primera hora: {price}'),
    ('client', 'estimate.overrideFirstHourFree', 'First hour: free', 'Primera hora: gratis'),
    ('client', 'estimate.overrideLaterHours', 'Remaining {hours}h at {rate}/hr', 'Horas restantes: {hours} h a {rate}/h'),
    ('client', 'estimate.pricingAdjusted', 'Pricing adjusted', 'Precio ajustado'),
    ('client', 'invoices.firstHourComp', '🎁 First Hour Comp (New Client):', '🎁 Primera hora de cortesía (cliente nuevo):'),
    ('client', 'invoices.firstServiceDiscount', 'First Service Request Discount:', 'Descuento de la primera solicitud de servicio:'),
    ('client', 'invoices.newClientWaived', 'New Client Assessment - Waived: {hours} hours', 'Evaluación de cliente nuevo - Exonerada: {hours} horas'),
    ('client', 'invoices.bookingEstimateSlot', 'Booking estimate ({hours}h slot)', 'Estimación de la reserva (bloque de {hours} h)'),
    ('client', 'invoices.bookingEstimate', 'Booking estimate', 'Estimación de la reserva'),
    ('client', 'invoices.bookingEstimateNote', 'Estimate for the booked time slot; your invoice is based on the time actually worked.', 'Estimación para el horario reservado; su factura se basa en el tiempo realmente trabajado.'),
    ('client', 'invoices.manuallyEntered', 'Manually entered', 'Ingresado manualmente'),
    ('client', 'invoices.sessionsActualNote', '* All start/pause/resume times are actual. Final end time rounded up to nearest 15 minutes.', '* Todas las horas de inicio, pausa y reanudación son reales. La hora final se redondea hacia arriba a los 15 minutos más cercanos.'),
    ('client', 'invoices.sessionsManualNoteClient', 'Includes time entered manually by your technician after the visit.', 'Incluye tiempo ingresado manualmente por su técnico después de la visita.'),
    ('client', 'invoices.sessionsManualNoteAdmin', 'Includes manually entered time (see audit trail).', 'Incluye tiempo ingresado manualmente (consulte el registro de auditoría).'),
    ('client', 'invoices.rateTierFootnoteFlat', '* Time is rounded up to the nearest 15 minutes (1-hour minimum). The first hour of a first engagement is a flat price.', '* El tiempo se redondea hacia arriba a los 15 minutos más cercanos (mínimo de 1 hora). La primera hora de un primer servicio tiene un precio fijo.'),
    ('client', 'invoices.rateTierFootnote', '* Final end time rounded up to nearest 15 minutes. Exact hours billed per tier.', '* La hora final se redondea hacia arriba a los 15 minutos más cercanos. Las horas exactas se facturan por tarifa.')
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
