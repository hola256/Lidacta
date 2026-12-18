-- =============================================================================
-- Lidacta V2 - Seguimiento automatico de Etapa 5 (48h, 5d y alerta Dia 8)
-- Migracion incremental: NO ejecutar contra Supabase sin autorizacion expresa.
-- Patron de seguridad: RLS habilitado + REVOKE ALL FROM anon, authenticated.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Estado persistido de mentorias en Etapa 5 (fuente de verdad en servidor)
CREATE TABLE IF NOT EXISTS stage5_mentorship_trackers (
  mentorship_id TEXT PRIMARY KEY CHECK (char_length(trim(mentorship_id)) > 0),
  leader_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  current_stage SMALLINT NOT NULL CHECK (current_stage BETWEEN 1 AND 7),
  challenge_title TEXT NOT NULL CHECK (char_length(trim(challenge_title)) > 0),
  action_plan JSONB NOT NULL DEFAULT '{}'::jsonb,
  stage5_entered_at TIMESTAMPTZ NOT NULL,
  last_active_at TIMESTAMPTZ NOT NULL,
  action_plan_completed BOOLEAN NOT NULL DEFAULT FALSE,
  action_plan_completed_at TIMESTAMPTZ,
  completed_stage5_at TIMESTAMPTZ,
  is_test_session BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT stage5_trackers_mentorship_user_company_unique
    UNIQUE (mentorship_id, leader_id, company_id),
  CONSTRAINT stage5_trackers_user_company_fk
    FOREIGN KEY (leader_id, company_id) REFERENCES users(id, company_id) ON DELETE CASCADE,
  CONSTRAINT stage5_trackers_completed_plan_integrity
    CHECK ((action_plan_completed = FALSE) OR (action_plan_completed_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_stage5_trackers_active_stage5
  ON stage5_mentorship_trackers (current_stage, stage5_entered_at, last_active_at)
  WHERE current_stage = 5 AND is_test_session = FALSE;

CREATE INDEX IF NOT EXISTS idx_stage5_trackers_leader_company
  ON stage5_mentorship_trackers (leader_id, company_id);

-- 2. Outbox idempotente de correos de seguimiento Etapa 5
CREATE TABLE IF NOT EXISTS stage5_followup_email_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mentorship_id TEXT NOT NULL,
  leader_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('stage5_48h', 'stage5_5d', 'stage5_inactivity_admin')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  claim_token UUID,
  lease_expires_at TIMESTAMPTZ,
  payload_snapshot JSONB NOT NULL,
  provider_email_id TEXT,
  sent_at TIMESTAMPTZ,
  last_error_code TEXT,
  last_error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT stage5_followup_events_unique_event UNIQUE (mentorship_id, event_type),
  CONSTRAINT stage5_followup_events_tracker_fk
    FOREIGN KEY (mentorship_id, leader_id, company_id)
    REFERENCES stage5_mentorship_trackers(mentorship_id, leader_id, company_id)
    ON DELETE CASCADE,
  CONSTRAINT stage5_followup_events_user_company_fk
    FOREIGN KEY (leader_id, company_id) REFERENCES users(id, company_id) ON DELETE CASCADE,
  CONSTRAINT stage5_followup_events_sent_integrity
    CHECK ((status <> 'sent') OR (sent_at IS NOT NULL AND provider_email_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_stage5_followup_events_status_lease
  ON stage5_followup_email_events (status, lease_expires_at, updated_at);

CREATE INDEX IF NOT EXISTS idx_stage5_followup_events_company
  ON stage5_followup_email_events (company_id);

-- Bloqueo PostgREST / acceso anonimo y autenticado directo; solo backend autenticado.
ALTER TABLE stage5_mentorship_trackers ENABLE ROW LEVEL SECURITY;
ALTER TABLE stage5_followup_email_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE stage5_mentorship_trackers FROM anon, authenticated;
REVOKE ALL ON TABLE stage5_followup_email_events FROM anon, authenticated;
