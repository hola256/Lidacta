-- =============================================================================
-- Lidacta V2 - Outbox idempotente para correo de bienvenida de usuarios RH
-- Migracion incremental: no modifica 0001_etapa1_centralization.sql
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS hr_welcome_email_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('hr_welcome_profile_completed')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  provider_email_id TEXT,
  sent_at TIMESTAMPTZ,
  last_error_code TEXT,
  last_error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT hr_welcome_email_events_user_event_unique UNIQUE (user_id, event_type),
  CONSTRAINT hr_welcome_email_events_user_company_fk
    FOREIGN KEY (user_id, company_id) REFERENCES users(id, company_id) ON DELETE CASCADE,
  CONSTRAINT hr_welcome_email_events_sent_integrity
    CHECK ((status <> 'sent') OR (sent_at IS NOT NULL AND provider_email_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_hr_welcome_email_events_status_updated
  ON hr_welcome_email_events(status, updated_at);

CREATE INDEX IF NOT EXISTS idx_hr_welcome_email_events_company_id
  ON hr_welcome_email_events(company_id);

-- Bloqueo PostgREST / acceso anonimo y autenticado directo; solo backend autenticado.
ALTER TABLE hr_welcome_email_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE hr_welcome_email_events FROM anon, authenticated;
