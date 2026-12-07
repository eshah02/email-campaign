import { HttpException } from '@nestjs/common';
import { companyCopy } from './copy';

// Company Plan entitlements. Today the only source is an INTERNAL_PREVIEW grant issued by a
// platform administrator. Phase D adds a PLAN source here; callers do not change.
export const COMPANY_FEATURES = ['company.access', 'company.domains', 'company.identities', 'company.employees', 'company.sending', 'company.reports'] as const;
export type CompanyFeature = typeof COMPANY_FEATURES[number];
export const PREVIEW_LIMITS = { maxEmployees: 25, maxDomains: 3, maxDays: 90 } as const;

export type Entitlement = {
  active: boolean;
  source: 'NONE' | 'INTERNAL_PREVIEW' | 'PLAN';
  features: string[];
  maxEmployees: number | null;
  maxDomains: number | null;
  dailySendLimit: number | null;
  monthlySendLimit: number | null;
  expiresAt: Date | null;
  grantId: string | null;
};

export const NO_ENTITLEMENT: Entitlement = { active: false, source: 'NONE', features: [], maxEmployees: null, maxDomains: null, dailySendLimit: null, monthlySendLimit: null, expiresAt: null, grantId: null };

export function companyModuleEnabled(env: NodeJS.ProcessEnv = process.env) { return env.COMPANY_MODULE_ENABLED === 'true'; }

/** R-13 production safeguard. Staff sender confirmation (no confirmation email) is for testing only.
 *  It is refused in production even if COMPANY_STAFF_SENDER_CONFIRMATION is set there by mistake:
 *  a production-mode process must positively identify a non-production Railway environment. */
export function staffSenderConfirmation(env: NodeJS.ProcessEnv = process.env): 'ALLOWED' | 'OFF' | 'PRODUCTION' {
  if (env.COMPANY_STAFF_SENDER_CONFIRMATION !== 'true') return 'OFF';
  const railway = (env.RAILWAY_ENVIRONMENT_NAME || '').trim().toLowerCase();
  if (railway === 'production' || railway.startsWith('production')) return 'PRODUCTION';
  if (env.NODE_ENV === 'production' && !railway) return 'PRODUCTION';
  return 'ALLOWED';
}

export async function resolveEntitlement(db: any, workspaceId: string, now = new Date()): Promise<Entitlement> {
  const grant = await db.companyEntitlementGrant.findFirst({ where: { workspaceId, revokedAt: null, startsAt: { lte: now }, expiresAt: { gt: now } }, orderBy: { expiresAt: 'desc' } });
  if (!grant) return NO_ENTITLEMENT;
  return {
    active: true,
    source: grant.source === 'PLAN' ? 'PLAN' : 'INTERNAL_PREVIEW',
    features: grant.features.filter((f: string) => (COMPANY_FEATURES as readonly string[]).includes(f)),
    maxEmployees: grant.maxEmployees,
    maxDomains: grant.maxDomains,
    dailySendLimit: grant.dailySendLimit,
    monthlySendLimit: grant.monthlySendLimit,
    expiresAt: grant.expiresAt,
    grantId: grant.id,
  };
}

export function hasFeature(e: Entitlement, feature: CompanyFeature) { return e.active && e.features.includes(feature); }

export function requireFeature(e: Entitlement, feature: CompanyFeature): void {
  if (!hasFeature(e, feature)) throw new HttpException({ message: companyCopy.planRequired, code: 'COMPANY_PLAN_REQUIRED' }, 403);
}

/** The public summary shown to company members (no grant reasons or staff identifiers). */
export function entitlementSummary(e: Entitlement) {
  return { active: e.active, source: e.source, features: e.features, maxEmployees: e.maxEmployees, maxDomains: e.maxDomains, dailySendLimit: e.dailySendLimit, monthlySendLimit: e.monthlySendLimit, expiresAt: e.expiresAt };
}
