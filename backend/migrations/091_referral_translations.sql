-- 091_referral_translations.sql
-- Client-dashboard strings for the referral program (32 keys, en + es): the Referrals tab / ReferralCard
-- (client.referrals.*, settings.tabs.referrals) and the estimate line (client.estimate.referralRewardApplied).
-- client.referrals.terms is DRAFT English copy pending owner/legal review.
-- Same semantics as 087/088: idempotent, skips a key that already exists in client/common/scheduler,
-- never overwrites (ON CONFLICT DO NOTHING), approved rows, Spanish (usted) flagged for native review.
-- NOT included: registration.referralCode.* - the public registration page reads the static bundles
-- src/translations/en.ts + es.ts (LanguageContext), not these DB tables, so those keys live there.
-- Companion code: src/components/client/ReferralCard.tsx, ClientSettings.tsx, EngagementEstimateSummary.tsx.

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
    ('client', 'client.referrals.title', 'Refer a friend', 'Recomiende a un amigo'),
    ('client', 'client.referrals.subtitle', 'Share your code. When someone you refer pays for their first service, you earn a reward.', 'Comparta su código. Cuando una persona que usted refiera pague su primer servicio, usted obtiene una recompensa.'),
    ('client', 'client.referrals.loading', 'Loading your referral details...', 'Cargando sus datos de referidos...'),
    ('client', 'client.referrals.error', 'We could not load your referral details.', 'No pudimos cargar sus datos de referidos.'),
    ('client', 'client.referrals.yourCode', 'Your referral code', 'Su código de referido'),
    ('client', 'client.referrals.copy', 'Copy code', 'Copiar código'),
    ('client', 'client.referrals.copied', 'Copied!', '¡Copiado!'),
    ('client', 'client.referrals.share', 'Copy share link', 'Copiar enlace para compartir'),
    ('client', 'client.referrals.terms', 'Earn one hour at our discounted first-hour rate each time someone you refer signs up and pays for their first service. Rewards become available 14 days after their payment, expire after 12 months, have no cash value, and may be voided if abuse or a refund is detected.', 'Gane una hora a nuestra tarifa con descuento de primera hora cada vez que una persona que usted refiera se registre y pague su primer servicio. Las recompensas están disponibles 14 días después de su pago, vencen a los 12 meses, no tienen valor en efectivo y pueden anularse si se detecta abuso o un reembolso.'),
    ('client', 'client.referrals.stats.signedUp', 'Signed up', 'Registrados'),
    ('client', 'client.referrals.stats.paid', 'Paid', 'Pagaron'),
    ('client', 'client.referrals.stats.rewardsAvailable', 'Rewards available', 'Recompensas disponibles'),
    ('client', 'client.referrals.stats.rewardsUsed', 'Rewards used', 'Recompensas usadas'),
    ('client', 'client.referrals.rewards.title', 'Your rewards', 'Sus recompensas'),
    ('client', 'client.referrals.rewards.empty', 'No rewards yet.', 'Aún no hay recompensas.'),
    ('client', 'client.referrals.rewards.availableOn', 'Available', 'Disponible'),
    ('client', 'client.referrals.rewards.expiresOn', 'Expires', 'Vence'),
    ('client', 'client.referrals.rewards.status.pending', 'Pending', 'Pendiente'),
    ('client', 'client.referrals.rewards.status.available', 'Available', 'Disponible'),
    ('client', 'client.referrals.rewards.status.consumed', 'Used', 'Usada'),
    ('client', 'client.referrals.rewards.status.void', 'Voided', 'Anulada'),
    ('client', 'client.referrals.rewards.status.expired', 'Expired', 'Vencida'),
    ('client', 'client.referrals.referred.title', 'People you referred', 'Personas que usted refirió'),
    ('client', 'client.referrals.referred.empty', 'No one has signed up with your code yet.', 'Nadie se ha registrado con su código todavía.'),
    ('client', 'client.referrals.referred.status.pending', 'Signed up', 'Registrado'),
    ('client', 'client.referrals.referred.status.paid_pending_hold', 'Paid, reward on hold', 'Pagó, recompensa en espera'),
    ('client', 'client.referrals.referred.status.qualified', 'Reward earned', 'Recompensa obtenida'),
    ('client', 'client.referrals.referred.status.needs_review', 'Under review', 'En revisión'),
    ('client', 'client.referrals.referred.status.rejected', 'Not eligible', 'No elegible'),
    ('client', 'client.referrals.referred.status.reversed', 'Reversed', 'Revertido'),
    ('client', 'settings.tabs.referrals', 'Referrals', 'Referidos'),
    ('client', 'client.estimate.referralRewardApplied', 'Referral reward applied to your next invoice', 'Recompensa de referido aplicada a su próxima factura')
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
