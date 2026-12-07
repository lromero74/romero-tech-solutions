-- 107_client_changelog_translations.sql
-- Seeds the 8 translation keys used by the client portal "What's new" (changelog) window, opened by
-- tapping the version label at the top of the client dashboard (client.changelog.*). The list of
-- release notes itself is inline English/Spanish data in the app; only the window's own labels
-- (title, group headings, Close, Latest, tooltip and screen-reader label) live here.
-- Same semantics as 087/088: idempotent, skips a key that already exists in client/common/scheduler,
-- never overwrites (ON CONFLICT DO NOTHING), approved rows, Spanish (usted) flagged for native review.
-- Companion code: src/components/shared/ChangelogModal.tsx, src/pages/ClientDashboard.tsx,
-- src/data/clientChangelog.ts.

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
    ('client', 'client.changelog.title', 'What''s new', 'Novedades'),
    ('client', 'client.changelog.added', 'Added', 'Nuevo'),
    ('client', 'client.changelog.improved', 'Improved', 'Mejorado'),
    ('client', 'client.changelog.fixed', 'Fixed', 'Corregido'),
    ('client', 'client.changelog.close', 'Close', 'Cerrar'),
    ('client', 'client.changelog.latest', 'Latest', 'Última'),
    ('client', 'client.changelog.versionTooltip', 'Tap to see what is new', 'Toque para ver las novedades'),
    ('client', 'client.changelog.openLabel', 'Show what is new', 'Mostrar las novedades')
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
