import { HttpException } from '@nestjs/common';
import { companyCopy } from './copy';
import { stagingOnlySwitch, type StagingSwitch } from '../staging-only';
import { companyPlan } from '../billing/entitlements';
import { companyPlanMaxDomains, sendingCaps } from '../billing/catalog';
import { idList } from '../billing/activation';
import { liveModeAllowed, stripeKeyMode } from '../billing/stripe-client';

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

// Production pilot (test accounts only). While COMPANY_MODULE_ENABLED is off, the users listed in
// COMPANY_MODULE_PILOT_USER_IDS (UUIDs) may use Company & Team; everyone else keeps the "turned off" experience.
// Never honoured with a live Stripe key or BILLING_LIVE_MODE=true. It does not touch any sending suspension.
function companyPilotUsers(env: NodeJS.ProcessEnv): Set<string> {
  if (companyModuleEnabled(env) || stripeKeyMode(env) === 'LIVE' || liveModeAllowed(env)) return new Set();
  return idList(env.COMPANY_MODULE_PILOT_USER_IDS);
}
/** The module is on for this user: globally on, or the user is a listed pilot user. */
export function companyModuleEnabledFor(userId: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (companyModuleEnabled(env)) return true;
  return !!userId && companyPilotUsers(env).has(userId.toLowerCase());
}
/** The module is on for a company workspace (dispatch): globally on, or every active Owner of the company and the
 *  person who sent the job (when known) are listed pilot users. */
export async function companyModuleEnabledForWorkspace(db: any, workspaceId: string, actorUserId?: string | null, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (companyModuleEnabled(env)) return true;
  const pilot = companyPilotUsers(env);
  if (!pilot.size || (actorUserId && !pilot.has(actorUserId.toLowerCase()))) return false;
  const owners = await db.membership.findMany({ where: { workspaceId, role: 'OWNER', status: 'ACTIVE' }, select: { userId: true } });
  return owners.length > 0 && owners.every((o: { userId: string }) => pilot.has(o.userId.toLowerCase()));
}

/** R-13 production safeguard. Staff sender confirmation (no confirmation email) is for testing only.
 *  It is refused in production even if COMPANY_STAFF_SENDER_CONFIRMATION is set there by mistake:
 *  a production-mode process must positively identify a non-production Railway environment. */
export function staffSenderConfirmation(env: NodeJS.ProcessEnv = process.env): StagingSwitch {
  return stagingOnlySwitch('COMPANY_STAFF_SENDER_CONFIRMATION', env);
}

export async function resolveEntitlement(db: any, workspaceId: string, now = new Date()): Promise<Entitlement> {
  // Billing core (PR1): a paid Company Standard or Company Unlimited subscription is the PLAN source. It gives every
  // company feature, the plan's member limit (10, or none) and the configured company sending caps. A staff-issued
  // INTERNAL_PREVIEW grant still works when there is no paid plan.
  const plan = await companyPlan(db, workspaceId, now);
  if (plan.active) {
    const caps = sendingCaps('COMPANY');
    return { active: true, source: 'PLAN', features: [...COMPANY_FEATURES], maxEmployees: plan.memberLimit, maxDomains: companyPlanMaxDomains(), dailySendLimit: caps.daily, monthlySendLimit: caps.monthly, expiresAt: null, grantId: null };
  }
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

/** Seat limit. PLAN: the plan's limit, where null means no member limit (Company Unlimited). Early-access grants keep
 *  their existing default when no limit was set. */
export function seatLimit(e: Entitlement): number | null {
  if (e.source === 'PLAN') return e.maxEmployees;
  return e.maxEmployees ?? PREVIEW_LIMITS.maxEmployees;
}

export function hasFeature(e: Entitlement, feature: CompanyFeature) { return e.active && e.features.includes(feature); }

export function requireFeature(e: Entitlement, feature: CompanyFeature): void {
  if (!hasFeature(e, feature)) throw new HttpException({ message: companyCopy.planRequired, code: 'COMPANY_PLAN_REQUIRED' }, 403);
}

/** The public summary shown to company members (no grant reasons or staff identifiers). */
export function entitlementSummary(e: Entitlement) {
  return { active: e.active, source: e.source, features: e.features, maxEmployees: e.maxEmployees, maxDomains: e.maxDomains, dailySendLimit: e.dailySendLimit, monthlySendLimit: e.monthlySendLimit, expiresAt: e.expiresAt };
}
