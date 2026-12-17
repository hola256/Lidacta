-- =============================================================================
-- Lidacta V2 - Extension multi-rol para correos de bienvenida (leader, hr, admin)
-- Migracion incremental e idempotente sobre hr_welcome_email_events.
-- No modifica el historial de 0002_hr_welcome_email_outbox.sql ni elimina datos.
-- =============================================================================

DO $$
DECLARE
  constraint_row RECORD;
BEGIN
  IF to_regclass('public.hr_welcome_email_events') IS NULL THEN
    RAISE EXCEPTION 'La tabla hr_welcome_email_events no existe. Aplica primero 0002_hr_welcome_email_outbox.sql.';
  END IF;

  FOR constraint_row IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'public.hr_welcome_email_events'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%event_type%'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.hr_welcome_email_events DROP CONSTRAINT IF EXISTS %I',
      constraint_row.conname
    );
  END LOOP;

  ALTER TABLE public.hr_welcome_email_events
    ADD CONSTRAINT hr_welcome_email_events_event_type_check
    CHECK (
      event_type IN (
        'hr_welcome_profile_completed',
        'leader_welcome_profile_completed',
        'admin_welcome_activated'
      )
    );
END $$;
