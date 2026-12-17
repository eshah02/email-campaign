import { activationState, billingPilotUser, billingPilotWorkspace, developmentProcess, workspaceActivationBlock } from './activation';
import { liveModeAllowed, stripeKeyMode } from './stripe-client';
import { BILLING_PRODUCTS, COMPANY_PRODUCTS, METHOD_PLAN, PLANS, SENDING_METHODS, sendingCaps, type BillingProduct, type SendingMethod } from './catalog';

// Entitlements are calculated from subscription rows at every check and are never stored. Each sending method
// lists every source that grants it, so cancelling, failing or expiring one source can only remove that source:
// anything still granted by another paid source stays available.

export const PAID_STATUSES = ['ACTIVE', 'TRIALING'] as const;

export type SubscriptionRow = {
  id: string;
  product: BillingProduct | string | null;
  status: string;
  currentPeriodEnd: Date | null;
  endedAt?: Date | null;
  cancelAtPeriodEnd?: boolean;
  cancelAt?: Date | null;
  livemode?: boolean;
};

export type EntitlementSource = { kind: 'STANDALONE' | 'INCLUDED' | 'EARLY_ACCESS'; product: BillingProduct | null; subscriptionId: string | null };
export type MethodEntitlement = { active: boolean; sources: EntitlementSource[] };
export type BillingEntitlements = {
  products: Record<BillingProduct, { active: boolean; subscriptionIds: string[] }>;
  methods: Record<SendingMethod, MethodEntitlement>;
  company: { active: boolean; tier: BillingProduct | null; memberLimit: number | null; subscriptionId: string | null };
};

/** Renewal grace (M1): Stripe renews a subscription at its period end and reports it by webhook moments later.
 *  An ACTIVE or TRIALING subscription that is set to renew keeps access for at most this long after its stored
 *  period end, so a delayed webhook does not pause running campaigns. It never applies to anything else. */
export const RENEWAL_GRACE_MS = 24 * 60 * 60 * 1000;

/** Paid = ACTIVE or TRIALING, not ended, and the paid-through date is still ahead (or, for a subscription that is
 *  set to renew, less than 24 hours behind). PAST_DUE, UNPAID, INCOMPLETE and CANCELED are never paid, so a
 *  failed payment blocks that source immediately. A subscription whose cancellation takes effect in the current
 *  period gets no grace. */
export function isPaid(s: SubscriptionRow, now = new Date()): boolean {
  if (!(PAID_STATUSES as readonly string[]).includes(s.status) || s.endedAt || !s.currentPeriodEnd) return false;
  const end = s.currentPeriodEnd.getTime();
  if (end > now.getTime()) return true;
  // Grace applies only to a renewal that is due: a cancellation taking effect at or before the end of this period
  // gets none. A cancellation scheduled for a later period keeps grace, but never beyond its own date.
  const cancelAt = s.cancelAt ? s.cancelAt.getTime() : null;
  const endsThisPeriod = cancelAt !== null ? cancelAt <= end : !!s.cancelAtPeriodEnd;
  if (endsThisPeriod) return false;
  return Math.min(end + RENEWAL_GRACE_MS, cancelAt ?? Infinity) > now.getTime();
}

export function calculateEntitlements(subs: SubscriptionRow[], now = new Date()): BillingEntitlements {
  const products = Object.fromEntries(BILLING_PRODUCTS.map(p => [p, { active: false, subscriptionIds: [] as string[] }])) as BillingEntitlements['products'];
  for (const s of subs) {
    if (!s.product || !(BILLING_PRODUCTS as readonly string[]).includes(s.product) || !isPaid(s, now)) continue;
    const row = products[s.product as BillingProduct];
    row.active = true; row.subscriptionIds.push(s.id);
  }
  const methods = Object.fromEntries(SENDING_METHODS.map(m => [m, { active: false, sources: [] as EntitlementSource[] }])) as BillingEntitlements['methods'];
  for (const product of BILLING_PRODUCTS) {
    const p = products[product];
    if (!p.active) continue;
    const plan = PLANS[product];
    for (const m of plan.includes) methods[m].sources.push({ kind: METHOD_PLAN[m] === product ? 'STANDALONE' : 'INCLUDED', product, subscriptionId: p.subscriptionIds[0] });
    for (const m of plan.bonus) methods[m].sources.push({ kind: 'INCLUDED', product, subscriptionId: p.subscriptionIds[0] });
  }
  // No other source grants a sending method: a staff early-access grant is never a paid plan, so it cannot send while
  // billing is enforced (H1: no subscription-free sending). It still unlocks company features in the Company module.
  for (const m of SENDING_METHODS) methods[m].active = methods[m].sources.length > 0;
  // Both company tiers at once (for example during a portal switch) give the larger one.
  const tier: BillingProduct | null = products.COMPANY_UNLIMITED.active ? 'COMPANY_UNLIMITED' : products.COMPANY_STANDARD.active ? 'COMPANY_STANDARD' : null;
  return {
    products, methods,
    company: { active: !!tier, tier, memberLimit: tier ? PLANS[tier].memberLimit ?? null : null, subscriptionId: tier ? products[tier].subscriptionIds[0] : null },
  };
}

const ROW_SELECT = { id: true, product: true, status: true, currentPeriodEnd: true, endedAt: true, cancelAtPeriodEnd: true, cancelAt: true, livemode: true } as const;

/** Stripe test mode is never real money, so a test-mode subscription grants access only while billing runs in test
 *  mode (a test key, live mode not allowed) AND either billed sending is activated (a test environment) or the
 *  workspace is a pilot workspace (every Owner a listed BILLING_PILOT_USER_IDS user). Ordinary production customers
 *  never get access from a test-mode subscription, and no test-mode subscription counts once a live key is set.
 *  Live-mode subscriptions are unaffected. The development-only override (no enforcement) keeps every row. */
export async function honouredSubscriptions<T extends SubscriptionRow>(db: any, workspaceId: string, rows: T[], env: NodeJS.ProcessEnv = process.env): Promise<T[]> {
  if (!billingEnforced(env) || rows.every(r => r.livemode === true)) return rows;
  const testBilling = stripeKeyMode(env) === 'TEST' && !liveModeAllowed(env);
  const ok = testBilling && (activationState(env).activated || await billingPilotWorkspace(db, workspaceId, env));
  return ok ? rows : rows.filter(r => r.livemode === true);
}

/** May a test-mode purchase by this user create a company (and make them its Owner)? Same rule as above, by user. */
export function testPurchaseHonoured(userId: string | null, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!billingEnforced(env)) return true;
  if (stripeKeyMode(env) !== 'TEST' || liveModeAllowed(env)) return false;
  return activationState(env).activated || billingPilotUser(userId, env);
}

export async function workspaceSubscriptions(db: any, workspaceId: string): Promise<SubscriptionRow[]> {
  return honouredSubscriptions(db, workspaceId, await db.subscription.findMany({ where: { workspaceId, product: { not: null } }, select: ROW_SELECT }));
}

export async function resolveBillingEntitlements(db: any, workspaceId: string, now = new Date()): Promise<BillingEntitlements> {
  return calculateEntitlements(await workspaceSubscriptions(db, workspaceId), now);
}

/** Paid company plan for a company workspace, if any (used by the Company & Team entitlement). */
export async function companyPlan(db: any, workspaceId: string, now = new Date()) {
  const subs = await db.subscription.findMany({ where: { workspaceId, product: { in: COMPANY_PRODUCTS as BillingProduct[] } }, select: ROW_SELECT });
  return calculateEntitlements(await honouredSubscriptions(db, workspaceId, subs), now).company;
}

// ---------------------------------------------------------------------------------------------
// Enforcement switch. Enforcement is ON by default everywhere. BILLING_ENFORCEMENT=off is a development-only
// override, honoured only on a developer machine or isolated test process (see activation.ts developmentProcess):
// it is ignored on every Railway deployment and whenever NODE_ENV=production, so it can never bypass billing there.
// ---------------------------------------------------------------------------------------------
export type EnforcementState = { enforced: boolean; overrideRequested: boolean; overrideRefused: boolean };
export function enforcementState(env: NodeJS.ProcessEnv = process.env): EnforcementState {
  const requested = (env.BILLING_ENFORCEMENT || '').trim().toLowerCase() === 'off';
  if (!requested) return { enforced: true, overrideRequested: false, overrideRefused: false };
  // Honoured only on a developer machine or isolated test process: never on Railway (production or staging),
  // never with NODE_ENV=production.
  const refused = !developmentProcess(env);
  return { enforced: refused, overrideRequested: true, overrideRefused: refused };
}
export function billingEnforced(env: NodeJS.ProcessEnv = process.env) { return enforcementState(env).enforced; }

// ---------------------------------------------------------------------------------------------
// Sending method of a dispatch job, derived from the sender's connection.
//   GMAIL                                   -> GOOGLE
//   RESEND bound to a verified customer domain on EmailGenZ's campaign Resend account -> DOMAIN
//   SMTP, or RESEND with a customer's own key (no EmailGenZ binding)                  -> LEGACY (retired)
//   CAPTURE (local, never delivered)        -> null (never blocked)
// ---------------------------------------------------------------------------------------------
export type JobMethod = SendingMethod | 'LEGACY' | null;
export async function jobSendingMethod(tx: any, job: { workspaceId: string; mode: string; relayId: string; relay?: any }): Promise<JobMethod> {
  const mode = job.relay?.mode ?? job.mode;
  if (job.mode === 'CAPTURE' || mode === 'CAPTURE') return null;
  if (job.mode === 'GMAIL' || mode === 'GMAIL') return 'GOOGLE';
  if (job.mode === 'RESEND' && mode === 'RESEND') {
    const binding = await tx.managedSendingDomain.findFirst({ where: { relayId: job.relayId, workspaceId: job.workspaceId }, select: { phase: true } });
    return binding ? 'DOMAIN' : 'LEGACY';
  }
  return 'LEGACY';
}

export const SUBSCRIPTION_REQUIRED_CODES: Record<SendingMethod, string> = {
  DOMAIN: 'DOMAIN_SENDING_SUBSCRIPTION_REQUIRED',
  MANAGED: 'MANAGED_SENDING_SUBSCRIPTION_REQUIRED',
  GOOGLE: 'GOOGLE_SENDING_SUBSCRIPTION_REQUIRED',
};

type PlanBucket = { key: string; max: number; ms: number; code: string };
const DAY = 86_400_000, MONTH = 30 * DAY;

/** Sending-cap buckets from an individual plan (company plans use the company buckets). */
function individualBuckets(workspaceId: string, method: SendingMethod): PlanBucket[] | 'UNCONFIGURED' {
  if (method === 'GOOGLE') return [];
  const caps = sendingCaps(method);
  if (!caps.configured) return 'UNCONFIGURED';
  const family = method.toLowerCase();
  return [
    { key: `plan-${family}-day:${workspaceId}`, max: caps.daily!, ms: DAY, code: 'PLAN_DAILY_LIMIT_REACHED' },
    { key: `plan-${family}-month:${workspaceId}`, max: caps.monthly!, ms: MONTH, code: 'PLAN_MONTHLY_LIMIT_REACHED' },
  ];
}

type BillingCheck = { errors: string[]; method: JobMethod; buckets: PlanBucket[] };

/** The billing step of every dispatch check (send, resume, prepare, claim and the final pre-provider gate). */
export async function billingDispatchCheck(tx: any, job: any, checkQuota = true): Promise<BillingCheck> {
  const method = await jobSendingMethod(tx, job);
  if (method === null || !billingEnforced()) return { errors: [], method, buckets: [] };
  if (method === 'LEGACY') return { errors: ['LEGACY_CONNECTION_RETIRED'], method, buckets: [] };
  // H1: until the owner activates billed sending (and its configuration is complete) nothing real is sent.
  // Pilot workspaces (every Owner a listed BILLING_PILOT_USER_IDS user, Stripe test mode only) follow the plan rules.
  const block = await workspaceActivationBlock(tx, job.workspaceId);
  if (block) return { errors: [block], method, buckets: [] };
  const ent = await resolveBillingEntitlements(tx, job.workspaceId);
  if (!ent.methods[method].active) return { errors: [SUBSCRIPTION_REQUIRED_CODES[method]], method, buckets: [] };
  const errors: string[] = [];
  let buckets: PlanBucket[] = [];
  const company = (await tx.workspace.findUnique({ where: { id: job.workspaceId }, select: { kind: true } }))?.kind === 'COMPANY';
  if (company) {
    // Company plan caps are applied through the company buckets (company/entitlement.ts). Unset caps fail closed.
    if (ent.company.active && !sendingCaps('COMPANY').configured) errors.push('PLAN_SENDING_LIMITS_NOT_CONFIGURED');
  } else {
    const b = individualBuckets(job.workspaceId, method);
    if (b === 'UNCONFIGURED') errors.push('PLAN_SENDING_LIMITS_NOT_CONFIGURED'); else buckets = b;
  }
  if (checkQuota && buckets.length) {
    const now = new Date();
    for (const b of buckets) {
      const row = await tx.sendRateBucket.findUnique({ where: { key: 'delivery:' + b.key } });
      if (row && row.resetAt > now && row.count >= b.max && !errors.includes(b.code)) errors.push(b.code);
    }
  }
  return { errors, method, buckets };
}

/** Plan buckets counted per submitted message by the sending engine's reserve step. */
export async function planBuckets(tx: any, job: any): Promise<PlanBucket[]> {
  return (await billingDispatchCheck(tx, job, false)).buckets;
}
