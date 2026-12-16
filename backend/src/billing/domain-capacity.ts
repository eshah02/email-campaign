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

export type CapacityReport = { configuredCapacity: number | null; domainsInAccount: number | null; available: number | null; state: 'OK' | 'FULL' | 'UNVERIFIED' };
export async function domainCapacity(provider: ManagedProvider, pause: () => Promise<void>): Promise<CapacityReport> {
  const configuredCapacity = configuredLimit('RESEND_DOMAIN_CAPACITY');
  let domainsInAccount: number | null = null;
  try { domainsInAccount = await countProviderDomains(provider, pause); } catch (e) { if (!(e instanceof ManagedProviderError)) throw e; }
  if (configuredCapacity === null || domainsInAccount === null) return { configuredCapacity, domainsInAccount, available: null, state: 'UNVERIFIED' };
  const available = Math.max(0, configuredCapacity - domainsInAccount);
  return { configuredCapacity, domainsInAccount, available, state: available > 0 ? 'OK' : 'FULL' };
}

/** Runs immediately before a new provider domain is created. Throws a non-uncertain provider error (nothing was
 *  submitted), so onboarding keeps its current phase and shows the reason. */
export async function assertNewProviderDomainAllowed(db: any, provider: ManagedProvider, workspaceId: string, pause: () => Promise<void>) {
  if (billingEnforced() && !(await resolveBillingEntitlements(db, workspaceId)).methods.DOMAIN.active) throw new ManagedProviderError('DOMAIN_SENDING_SUBSCRIPTION_REQUIRED');
  const report = await domainCapacity(provider, pause);
  if (report.state === 'UNVERIFIED') throw new ManagedProviderError('DOMAIN_CAPACITY_UNVERIFIED');
  if (report.state === 'FULL') throw new ManagedProviderError('DOMAIN_CAPACITY_REACHED');
  return report;
}
