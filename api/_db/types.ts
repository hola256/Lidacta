export type UserRole = 'admin' | 'hr' | 'leader';

export type EntityStatus = 'active' | 'inactive';

export type AccountClassification =
  | 'production'
  | 'admin_operational'
  | 'seed'
  | 'qa'
  | 'fictitious';

export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

export type PersonalConsentPurpose = 'whatsapp_contact' | 'birthday_greetings';

export type ConsentPurpose = PersonalConsentPurpose | 'hr_mentorship_sharing';

export type PersonalConsentStatus = 'granted' | 'revoked' | 'not_requested';

export type HrConsentStatus = 'active' | 'revoked';

export interface DbCompany {
  id: string;
  name: string;
  status: EntityStatus;
  isTestCompany: boolean;
  leaderSeatLimit: number;
  hrSeatLimit: number;
  industry?: string | null;
  values?: string | null;
  philosophy?: string | null;
  culture?: string | null;
  workRhythm?: string | null;
  expectedCompetencies?: string[];
  webLinks?: unknown[];
  attachments?: unknown[];
  createdAt?: string;
  updatedAt?: string;
}

export interface DbUser {
  id: string;
  companyId: string;
  role: UserRole;
  email: string;
  name: string;
  status: EntityStatus;
  accountClassification: AccountClassification;
  isProfileCompleted?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface DbInvitation {
  id: string;
  companyId: string;
  email: string;
  role: UserRole;
  status: InvitationStatus;
  expiresAt: string;
  invitedByUserId?: string | null;
  acceptedByUserId?: string | null;
  acceptedAt?: string | null;
  revokedAt?: string | null;
  createdAt?: string;
}

export interface DbCompanyQuotaAuditLog {
  id?: string;
  companyId: string;
  changedByUserId: string;
  previousLeaderLimit: number;
  newLeaderLimit: number;
  previousHrLimit: number;
  newHrLimit: number;
  reason?: string | null;
  createdAt?: string;
}

export interface SeatRoleMetrics {
  limit: number;
  activeProductionCount: number;
  pendingInvitationCount: number;
  occupied: number;
  available: number;
  overLimit: boolean;
}

export interface CompanySeatUsageReport {
  companyId: string;
  companyName: string;
  leader: SeatRoleMetrics;
  hr: SeatRoleMetrics;
  excludedNonCommercialUsers: number;
  excludedAdminUsers: number;
  excludedInactiveUsers: number;
}

export type SeatOperationDecision =
  | {
      allowed: true;
      statusCode: 200;
      code: 'OK' | 'ROLE_DOES_NOT_CONSUME_SEAT';
      message: string;
    }
  | {
      allowed: false;
      statusCode: 409;
      code:
        | 'SEAT_LIMIT_REACHED'
        | 'OVER_LIMIT_ACCEPT_BLOCKED'
        | 'COMPANY_INACTIVE';
      message: string;
    };

export interface DbActorContext {
  userId: string;
  companyId: string;
  role: UserRole;
}

export interface DbHrSummaryRecord {
  id?: string;
  mentorshipId: string;
  userId: string;
  companyId: string;
  areaKey: string | null;
  mentorshipTitle: string | null;
  actionPlanSummary: Record<string, unknown> | null;
  learningSummary: string | null;
  consentStatus: HrConsentStatus;
  consentVersion: number;
  consentedAt: string | null;
  revokedAt: string | null;
  updatedAt: string;
}

export interface DbPersonalConsentRecord {
  id?: string;
  userId: string;
  purpose: PersonalConsentPurpose;
  status: PersonalConsentStatus;
  consentVersion: number;
  legalNoticeVersion: string;
  grantedAt: string | null;
  revokedAt: string | null;
  updatedAt: string;
}

export interface DbQueryResult<Row = Record<string, unknown>> {
  rows: Row[];
  rowCount: number | null;
}

export interface DbQueryExecutor {
  query<Row = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<DbQueryResult<Row>>;
}
