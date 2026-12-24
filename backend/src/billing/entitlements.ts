import { activationState, developmentProcess } from './activation';
import { usableMode } from './provider';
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
  provider?: string;
};

export type EntitlementSource = { kind: 'STANDALONE' | 'INCLUDED' | 'EARLY_ACCESS'; product: BillingProduct | null; subscriptionId: string | null };
export type MethodEntitlement = { active: boolean; sources: EntitlementSource[] };
export type BillingEntitlements = {
  products: Record<BillingProduct, { active: boolean; subscriptionIds: string[] }>;
  methods: Record<SendingMethod, MethodEntitlement>;
  company: { active: boolean; tier: BillingProduct | null; memberLimit: number | null; subscriptionId: string | null };
};

/** Renewal grace (M1): Paddle renews a subscription at its period end and reports it by webhook moments later.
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

const ROW_SELECT = { id: true, product: true, status: true, currentPeriodEnd: true, endedAt: true, cancelAtPeriodEnd: true, cancelAt: true, livemode: true, provider: true } as const;

/** Sandbox and live never mix. A sandbox subscription (livemode=false) grants access only while billing runs in the
 *  Paddle sandbox (PADDLE_ENVIRONMENT=sandbox, BILLING_LIVE_MODE not true). Once production is configured, or with
 *  no usable setup, no sandbox subscription counts, whoever bought it. Production subscriptions always count (subject
 *  to their status). No user allowlist is involved. The development-only override (no enforcement) keeps every row. */
export function testModeBilling(env: NodeJS.ProcessEnv = process.env): boolean {
  return usableMode(env) === 'TEST';
}

export function honouredSubscriptions<T extends SubscriptionRow>(rows: T[], env: NodeJS.ProcessEnv = process.env): T[] {
  if (!billingEnforced(env)) return rows;
  // Only rows written from Paddle count; rows left from the retired Stripe integration grant nothing.
  const paddle = rows.filter(r => r.provider === 'PADDLE');
  return testModeBilling(env) ? paddle : paddle.filter(r => r.livemode === true);
}

/** May a test-mode purchase create a company (and make its purchaser the Owner)? Same rule as above. */
export function testPurchaseHonoured(env: NodeJS.ProcessEnv = process.env): boolean {
  return !billingEnforced(env) || testModeBilling(env);
}

export async function workspaceSubscriptions(db: any, workspaceId: string): Promise<SubscriptionRow[]> {
  return honouredSubscriptions(await db.subscription.findMany({ where: { workspaceId, product: { not: null } }, select: ROW_SELECT }));
}

export async function resolveBillingEntitlements(db: any, workspaceId: string, now = new Date()): Promise<BillingEntitlements> {
  return calculateEntitlements(await workspaceSubscriptions(db, workspaceId), now);
}

/** Paid company plan for a company workspace, if any (used by the Company & Team entitlement). */
export async function companyPlan(db: any, workspaceId: string, now = new Date()) {
  const subs = await db.subscription.findMany({ where: { workspaceId, product: { in: COMPANY_PRODUCTS as BillingProduct[] } }, select: ROW_SELECT });
  return calculateEntitlements(honouredSubscriptions(subs), now).company;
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
//   RESEND on EmailGenZ's shared sending domain (a Managed Sending identity)            -> MANAGED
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
    if (binding) return 'DOMAIN';
    const identity = await tx.managedSenderIdentity.findFirst({ where: { relayId: job.relayId, workspaceId: job.workspaceId }, select: { workspaceId: true } });
    return identity ? 'MANAGED' : 'LEGACY';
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
  // No workspace or user is exempt: buying a plan never lifts this block.
  const block = activationState().blockCode;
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
