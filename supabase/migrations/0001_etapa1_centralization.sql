-- Lidacta - Etapa 1: Esquema local de centralizacion de empresas, usuarios,
-- invitaciones, sesiones, consentimientos y auditoria para Supabase PostgreSQL.
-- NOTA: Archivo estructural local. NO ejecutar contra produccion sin autorizacion expresa.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Empresas y configuracion dinamica de cupos
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  is_test_company BOOLEAN NOT NULL DEFAULT FALSE,
  leader_seat_limit INTEGER NOT NULL DEFAULT 0 CHECK (leader_seat_limit >= 0),
  hr_seat_limit INTEGER NOT NULL DEFAULT 0 CHECK (hr_seat_limit >= 0),
  -- Campos de CompanyContext anulables para tolerar empresas historicas como Bloque
  industry TEXT,
  "values" TEXT,
  philosophy TEXT,
  culture TEXT,
  work_rhythm TEXT,
  expected_competencies JSONB NOT NULL DEFAULT '[]'::jsonb,
  web_links JSONB NOT NULL DEFAULT '[]'::jsonb,
  attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Catalogo cerrado de roles
CREATE TABLE IF NOT EXISTS roles (
  code TEXT PRIMARY KEY CHECK (code IN ('admin', 'hr', 'leader')),
  label TEXT NOT NULL,
  consumes_leader_seat BOOLEAN NOT NULL,
  consumes_hr_seat BOOLEAN NOT NULL
);

INSERT INTO roles (code, label, consumes_leader_seat, consumes_hr_seat)
VALUES
  ('admin', 'Administrador General', FALSE, FALSE),
  ('hr', 'Recursos Humanos', FALSE, TRUE),
  ('leader', 'Lider', TRUE, FALSE)
ON CONFLICT (code) DO NOTHING;

-- 3. Usuarios centralizados (conserva IDs legacy tipo TEXT y clasificacion explicita)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  role TEXT NOT NULL REFERENCES roles(code) ON DELETE RESTRICT,
  email TEXT NOT NULL CHECK (char_length(trim(email)) > 0),
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  account_classification TEXT NOT NULL DEFAULT 'production' CHECK (
    account_classification IN ('production', 'admin_operational', 'seed', 'qa', 'fictitious')
  ),
  password_hash TEXT,
  position TEXT,
  area TEXT,
  direct_reports INTEGER CHECK (direct_reports IS NULL OR direct_reports >= 0),
  avatar_url TEXT,
  is_profile_completed BOOLEAN NOT NULL DEFAULT FALSE,
  -- Datos personales opcionales con acceso restringido y consentimiento independiente
  birth_date DATE,
  whatsapp TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT users_id_company_unique UNIQUE (id, company_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique_idx
  ON users (LOWER(TRIM(email)));

CREATE INDEX IF NOT EXISTS users_active_commercial_seats_idx
  ON users (company_id, role)
  WHERE status = 'active' AND account_classification = 'production';

-- 4. Bitacora inmutable de cambios en cupos por empresa
CREATE TABLE IF NOT EXISTS company_quota_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  changed_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  previous_leader_limit INTEGER NOT NULL CHECK (previous_leader_limit >= 0),
  new_leader_limit INTEGER NOT NULL CHECK (new_leader_limit >= 0),
  previous_hr_limit INTEGER NOT NULL CHECK (previous_hr_limit >= 0),
  new_hr_limit INTEGER NOT NULL CHECK (new_hr_limit >= 0),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS company_quota_audit_company_idx
  ON company_quota_audit_logs (company_id, created_at DESC);

-- 5. Consentimientos personales independientes (WhatsApp y cumpleanos)
CREATE TABLE IF NOT EXISTS user_consents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('whatsapp_contact', 'birthday_greetings')),
  status TEXT NOT NULL DEFAULT 'not_requested' CHECK (status IN ('granted', 'revoked', 'not_requested')),
  consent_version INTEGER NOT NULL DEFAULT 1 CHECK (consent_version >= 1),
  legal_notice_version TEXT NOT NULL,
  granted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT user_consents_user_purpose_unique UNIQUE (user_id, purpose),
  CONSTRAINT user_consents_revoked_integrity CHECK (
    (status <> 'revoked') OR (revoked_at IS NOT NULL)
  ),
  CONSTRAINT user_consents_granted_integrity CHECK (
    (status <> 'granted') OR (granted_at IS NOT NULL)
  )
);

-- 6. Bitacora inmutable de eventos de consentimiento (personales y RH)
CREATE TABLE IF NOT EXISTS user_consent_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('whatsapp_contact', 'birthday_greetings', 'hr_mentorship_sharing')),
  action TEXT NOT NULL CHECK (action IN ('granted', 'revoked')),
  consent_version INTEGER NOT NULL CHECK (consent_version >= 1),
  legal_notice_version TEXT,
  source TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS user_consent_events_user_purpose_idx
  ON user_consent_events (user_id, purpose, created_at DESC);

-- 7. Invitaciones individuales con reserva de cupo
CREATE TABLE IF NOT EXISTS invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  email TEXT NOT NULL CHECK (char_length(trim(email)) > 0),
  role TEXT NOT NULL REFERENCES roles(code) ON DELETE RESTRICT,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  invited_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  accepted_by_user_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT invitations_accepted_integrity CHECK (
    (status <> 'accepted') OR (accepted_at IS NOT NULL AND accepted_by_user_id IS NOT NULL)
  ),
  CONSTRAINT invitations_revoked_integrity CHECK (
    (status <> 'revoked') OR (revoked_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS invitations_pending_email_unique_idx
  ON invitations (LOWER(TRIM(email)))
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS invitations_company_pending_idx
  ON invitations (company_id, role, expires_at)
  WHERE status = 'pending';

-- 8. Sesiones de servidor revocables con FK compuesta usuario-empresa
CREATE TABLE IF NOT EXISTS auth_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  absolute_expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT auth_sessions_user_company_fk
    FOREIGN KEY (user_id, company_id) REFERENCES users(id, company_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS auth_sessions_user_active_idx
  ON auth_sessions (user_id)
  WHERE revoked_at IS NULL;

-- 9. Tokens de recuperacion de acceso (uso unico, 30 min)
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. Control de intentos fallidos de inicio de sesion (rate limit)
CREATE TABLE IF NOT EXISTS auth_login_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier_hash TEXT NOT NULL UNIQUE,
  failed_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  first_failed_at TIMESTAMPTZ,
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. Resumenes autorizados para RH (NUNCA conversaciones, diagnosticos ni reflexiones privadas)
CREATE TABLE IF NOT EXISTS mentorship_hr_summaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mentorship_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  area_key TEXT,
  mentorship_title TEXT,
  action_plan_summary JSONB,
  learning_summary TEXT,
  consent_status TEXT NOT NULL CHECK (consent_status IN ('active', 'revoked')),
  consent_version INTEGER NOT NULL DEFAULT 1 CHECK (consent_version >= 1),
  consented_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT mentorship_hr_summaries_user_company_fk
    FOREIGN KEY (user_id, company_id) REFERENCES users(id, company_id) ON DELETE RESTRICT,
  CONSTRAINT mentorship_hr_summaries_revoked_integrity CHECK (
    (consent_status <> 'revoked') OR (
      revoked_at IS NOT NULL
      AND action_plan_summary IS NULL
      AND learning_summary IS NULL
      AND mentorship_title IS NULL
      AND area_key IS NULL
    )
  )
);

CREATE INDEX IF NOT EXISTS mentorship_hr_summaries_company_active_idx
  ON mentorship_hr_summaries (company_id, updated_at DESC)
  WHERE consent_status = 'active';

-- 12. Bitacora de acceso de RH y consultas administrativas sobre consentimientos
CREATE TABLE IF NOT EXISTS hr_access_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('view_summaries', 'view_aggregates', 'view_personal_consent_status')),
  target_mentorship_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT hr_access_audit_logs_actor_company_fk
    FOREIGN KEY (actor_user_id, company_id) REFERENCES users(id, company_id) ON DELETE RESTRICT
);

-- =============================================================================
-- Politicas estructurales de seguridad: Row Level Security y bloqueo PostgREST
-- El acceso es exclusivamente via backend autenticado (nunca anon/authenticated).
-- =============================================================================
ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_quota_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_consent_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE mentorship_hr_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_access_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated;
