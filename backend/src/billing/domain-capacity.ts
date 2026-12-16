import { randomInt } from 'node:crypto';
import { fail } from '../sending/security';
import { configuredLimit } from './catalog';
import { billingEnforced, resolveBillingEntitlements } from './entitlements';
import { ManagedProvider, ManagedProviderError, providerUuid } from '../sending/managed-provider';

// Domain Sending registers each customer domain in EmailGenZ's existing campaign Resend account (the current
// managed-domain onboarding). Resend's API does not report the account tier or its domain limit, so the limit is
// the owner-confirmed RESEND_DOMAIN_CAPACITY and the domains already in the account are counted live through the
// existing backend-only management key. If either is unknown, or the account is full, registering a NEW customer
// domain is refused. Domains already registered are never affected, and nothing in the account is changed.

export const DOMAIN_CAPACITY_CODES = ['DOMAIN_CAPACITY_UNVERIFIED', 'DOMAIN_CAPACITY_REACHED', 'DOMAIN_SENDING_SUBSCRIPTION_REQUIRED'] as const;
const MAX_PAGES = 10; // up to 1,000 domains; a larger account is reported as unverifiable, never guessed.

/** Counts the domains in the campaign Resend account, or returns null when the count cannot be completed. */
export async function countProviderDomains(provider: ManagedProvider, pause: () => Promise<void>): Promise<number | null> {
  let cursor = '', total = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    await pause();
    const response = await provider.request('/domains?limit=100' + (cursor ? '&after=' + cursor : ''));
    if (typeof response?.has_more !== 'boolean' || !Array.isArray(response.data) || response.data.length > 100) return null;
    if (response.data.some((d: any) => !providerUuid(d?.id))) return null;
    total += response.data.length;
    if (!response.has_more) return total;
    const next = response.data.at(-1)?.id;
    if (!providerUuid(next) || next === cursor) return null;
    cursor = next;
  }
  return null;
}

export type CapacityReport = { configuredCapacity: number | null; domainsInAccount: number | null; reservedInFlight: number; available: number | null; state: 'OK' | 'FULL' | 'UNVERIFIED' };

/** A reservation is held under the onboarding lease that made it. It counts as used while that lease is live (the
 *  domain may be being created right now). Once the lease has lapsed the attempt is over: the domain either exists in
 *  the account (and is counted there) or was never created, so a crashed or abandoned setup frees its slot. */
export const RESERVATION_LEASE_MS = 120000;
/** How long a reservation waits for another one to finish before asking the customer to check again (tests shorten it). */
export const capacityTiming = { leaseWaitMs: 30000 };
/** The capacity step is serialized by a lease row (SendRateBucket: count = random token, resetAt = expiry), not by a
 *  lock held in a transaction: no database connection is held while waiting or while Resend is called. */
export const CAPACITY_LEASE_KEY = 'resend-domain-capacity-lease';
const CAPACITY_LEASE_MS = 150000; // longer than the slowest possible count (10 pages, each paced and bounded)

export async function reservedDomainSlots(db: any, exceptDomain?: string, now = new Date()): Promise<number> {
  return db.managedSendingDomain.count({ where: { phase: 'DOMAIN_IN_FLIGHT', providerDomainId: null, leaseUntil: { gt: now }, ...(exceptDomain ? { NOT: { domain: exceptDomain } } : {}) } });
}

export async function domainCapacity(provider: ManagedProvider, pause: () => Promise<void>, db?: any, exceptDomain?: string): Promise<CapacityReport> {
  const configuredCapacity = configuredLimit('RESEND_DOMAIN_CAPACITY');
  const reservedInFlight = db ? await reservedDomainSlots(db, exceptDomain) : 0;
  let domainsInAccount: number | null = null;
  try { domainsInAccount = await countProviderDomains(provider, pause); } catch (e) {
    if (!(e instanceof ManagedProviderError)) throw e;
    // The shared provider pacing refused the count: capacity is not unknown, the customer just has to check again.
    if (e.code === 'PROVIDER_RATE_LIMITED') throw new ManagedProviderError('PROVIDER_SETUP_BUSY');
  }
  if (configuredCapacity === null || domainsInAccount === null) return { configuredCapacity, domainsInAccount, reservedInFlight, available: null, state: 'UNVERIFIED' };
  const available = Math.max(0, configuredCapacity - domainsInAccount - reservedInFlight);
  return { configuredCapacity, domainsInAccount, reservedInFlight, available, state: available > 0 ? 'OK' : 'FULL' };
}

/** M3: creating anything for a workspace in the campaign Resend account (a new domain, an adopted domain's sending
 *  key, a connection) needs a paid Domain Sending entitlement. Only the development-only override skips this. */
export async function requireDomainEntitlement(db: any, workspaceId: string) {
  if (billingEnforced() && !(await resolveBillingEntitlements(db, workspaceId)).methods.DOMAIN.active) throw new ManagedProviderError('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED');
}

/** Waits (polling, no connection held) until the capacity lease is free, then claims it. */
async function claimCapacityLease(db: any): Promise<number> {
  const token = randomInt(1, 2147483647), deadline = Date.now() + capacityTiming.leaseWaitMs;
  for (;;) {
    const claimed = await db.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CAPACITY_LEASE_KEY}))`;
      const row = await tx.sendRateBucket.findUnique({ where: { key: CAPACITY_LEASE_KEY } }), now = new Date();
      if (row && row.resetAt > now) return false;
      const resetAt = new Date(now.getTime() + CAPACITY_LEASE_MS);
      await tx.sendRateBucket.upsert({ where: { key: CAPACITY_LEASE_KEY }, create: { key: CAPACITY_LEASE_KEY, count: token, resetAt }, update: { count: token, resetAt } });
      return true;
    });
    if (claimed) return token;
    if (Date.now() > deadline) throw new ManagedProviderError('PROVIDER_SETUP_BUSY');
    await new Promise(r => setTimeout(r, 200 + randomInt(0, 200)));
  }
}

/** M2: the capacity check and the slot reservation are one serialized step. A capacity lease is claimed (waiting at most
 *  30 s, then PROVIDER_SETUP_BUSY), the account is counted and live reservations are added with no transaction open,
 *  and the binding is moved to DOMAIN_IN_FLIGHT with a fresh setup lease only if a slot is free AND both leases are
 *  still held (compare-and-set). A concurrent onboarding claims the lease after this one and then sees this
 *  reservation, so two requests can never take the same final slot. Nothing is submitted to the provider here. The
 *  caller renews its setup lease first, so waiting cannot outlast it. */
export async function reserveNewProviderDomain(db: any, provider: ManagedProvider, binding: { domain: string; workspaceId: string; leaseToken: string }, pause: () => Promise<void>) {
  await requireDomainEntitlement(db, binding.workspaceId);
  const token = await claimCapacityLease(db);
  try {
    const report = await domainCapacity(provider, pause, db, binding.domain);
    if (report.state === 'UNVERIFIED') throw new ManagedProviderError('DOMAIN_CAPACITY_UNVERIFIED');
    if (report.state === 'FULL') throw new ManagedProviderError('DOMAIN_CAPACITY_REACHED');
    await db.$transaction(async (tx: any) => {
      // Same advisory key as the claim, so a claimant cannot take over the lease between this check and the reservation.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CAPACITY_LEASE_KEY}))`;
      const held = await tx.sendRateBucket.updateMany({ where: { key: CAPACITY_LEASE_KEY, count: token, resetAt: { gt: new Date() } }, data: { resetAt: new Date(Date.now() + CAPACITY_LEASE_MS) } });
      if (!held.count) throw new ManagedProviderError('PROVIDER_SETUP_BUSY');
      const changed = await tx.managedSendingDomain.updateMany({
        where: { domain: binding.domain, workspaceId: binding.workspaceId, leaseToken: binding.leaseToken, leaseUntil: { gt: new Date() } },
        data: { phase: 'DOMAIN_IN_FLIGHT', lastError: null, leaseUntil: new Date(Date.now() + RESERVATION_LEASE_MS) },
      });
      if (!changed.count) fail('Setup changed. Refresh before continuing.', 409);
    });
  } finally {
    await db.sendRateBucket.deleteMany({ where: { key: CAPACITY_LEASE_KEY, count: token } }).catch(() => undefined);
  }
}