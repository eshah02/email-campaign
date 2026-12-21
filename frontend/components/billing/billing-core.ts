// Shared billing types and wording. Amounts are never hardcoded: they come from the plans API (cents).
export type Product = 'GOOGLE' | 'DOMAIN' | 'MANAGED' | 'COMPANY_STANDARD' | 'COMPANY_UNLIMITED';
export type Plan = { product: Product; name: string; summary: string; company: boolean; includes: string[]; bonus: string[]; memberLimit?: number | null; amount: number | null; currency: string | null; interval: string | null; available: boolean; comingSoon: boolean; listAmount?: number | null; listCurrency?: string | null; listInterval?: string | null };
export type SourceKind = 'STANDALONE' | 'INCLUDED' | 'EARLY_ACCESS';
export type MethodEntitlement = { name: string; active: boolean; sources: { kind: SourceKind; product?: string; plan?: string }[] };
export type Entitlements = { methods: Partial<Record<'DOMAIN' | 'MANAGED' | 'GOOGLE', MethodEntitlement>>; company?: { active: boolean; tier?: string | null; memberLimit?: number | null } };
export type Subscription = { id: string; product: Product; name: string; status: 'ACTIVE' | 'TRIALING' | 'PAST_DUE' | 'CANCELED' | 'UNPAID' | 'INCOMPLETE'; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean; cancelAt: string | null; canceledAt: string | null; endedAt: string | null; latestInvoiceStatus: string | null; includes: string[]; paid: boolean; nextBilledAt?: string | null; actions?: string[] };
export type BillingState = { billingEnabled: boolean; enforcement?: { enforced: boolean; overrideRefused?: boolean }; canManage: boolean; workspaceKind?: string; hasBillingAccount: boolean; onSale?: boolean; purchasable: string[]; subscriptions: Subscription[]; entitlements: Entitlements };
/** One Paddle transaction of this workspace's subscriptions (first payment, renewal or plan-change charge). */
export type Invoice = { id: string; number: string | null; status: string; created: string | number | null; amount: number | null; currency: string | null; periodStart?: string | null; periodEnd: string | number | null; description: string | null; origin?: string | null; invoiceAvailable: boolean };
export type PlanChangePreview = { preview: true; product: Product; upgrade: boolean; currency: string; chargeNow: number; nextAmount: number | null; nextBilledAt: string | null };

export const PRODUCT_NAMES: Record<string, string> = { GOOGLE: 'Google Sending', DOMAIN: 'Domain Sending', MANAGED: 'Managed Sending', COMPANY_STANDARD: 'Company Standard', COMPANY_UNLIMITED: 'Company Unlimited' };
/** Product codes whose failure means "no subscription covers this sending method". */
export const SUBSCRIPTION_REQUIRED_CODES = ['DOMAIN_SENDING_SUBSCRIPTION_REQUIRED', 'MANAGED_SENDING_SUBSCRIPTION_REQUIRED', 'GOOGLE_SENDING_SUBSCRIPTION_REQUIRED'];

export function money(amount: number | null | undefined, currency: string | null | undefined): string {
  if (amount === null || amount === undefined || !currency) return 'Price unavailable';
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase() }).format(amount / 100); } catch { return `${(amount / 100).toFixed(2)} ${currency.toUpperCase()}`; }
}
/** The price to show for a plan: the payment provider's live price when known, otherwise EmailGenZ's approved list
 *  price. Null when neither is known. Showing a price never makes a plan purchasable. */
export function planPrice(plan: Pick<Plan, 'amount' | 'currency' | 'interval' | 'listAmount' | 'listCurrency' | 'listInterval'>): { text: string; interval: string } | null {
  if (plan.amount !== null && plan.amount !== undefined && plan.currency) return { text: money(plan.amount, plan.currency), interval: plan.interval || 'month' };
  if (plan.listAmount !== null && plan.listAmount !== undefined && plan.listCurrency) return { text: money(plan.listAmount, plan.listCurrency), interval: plan.listInterval || 'month' };
  return null;
}
export function toDate(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const date = typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
export function fmtDate(value: string | number | null | undefined): string {
  const date = toDate(value);
  return date ? date.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : '—';
}
export const safeLink = (url: string | null | undefined) => (url && /^https:\/\//i.test(url) ? url : null);
/** Only follow links to Paddle's own pages (customer portal) over https, or to this site. */
export function safeRedirect(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try { const parsed = new URL(url, window.location.origin); return parsed.origin === window.location.origin || parsed.protocol === 'https:' && !parsed.username && !parsed.password && (parsed.hostname === 'paddle.com' || parsed.hostname.endsWith('.paddle.com')) ? parsed.toString() : null; } catch { return null; }
}

export function sourceLabel(source: { kind: SourceKind; product?: string; plan?: string }): string {
  if (source.kind === 'STANDALONE') return 'Standalone subscription';
  if (source.kind === 'EARLY_ACCESS') return 'Early access';
  return `Included with ${(source.product && PRODUCT_NAMES[source.product]) || source.plan || 'your plan'}`;
}
/** One plain line per sending method: where it comes from, and that several sources keep it active. */
export function methodLine(method: MethodEntitlement | undefined, fallbackName: string): { text: string; active: boolean; sources: string[] } {
  const name = method?.name || fallbackName;
  const sources = (method?.sources || []).map(sourceLabel);
  if (!method || !method.active || !sources.length) return { text: `${name} — Not included`, active: false, sources: [] };
  if (sources.length === 1) return { text: `${name} — ${sources[0]}`, active: true, sources };
  return { text: `${name} — available from ${sources.length} sources: it stays active while at least one remains`, active: true, sources };
}

export function subscriptionStatus(sub: Subscription): { label: string; tone: 'ok' | 'warn' | 'off'; note?: string } {
  const endsOn = fmtDate(sub.cancelAt || sub.currentPeriodEnd);
  const note = sub.cancelAtPeriodEnd && ['ACTIVE', 'TRIALING', 'PAST_DUE'].includes(sub.status) ? `Cancels on ${endsOn}` : undefined;
  switch (sub.status) {
    case 'ACTIVE': return { label: 'Active', tone: 'ok', note };
    case 'TRIALING': return { label: 'Trial', tone: 'ok', note };
    case 'PAST_DUE': return { label: 'Payment failed — sending paused', tone: 'warn', note };
    case 'UNPAID': return { label: 'Unpaid — sending paused', tone: 'warn' };
    case 'INCOMPLETE': return { label: 'Waiting for payment', tone: 'warn' };
    default: return { label: 'Canceled', tone: 'off' };
  }
}
export function renewsOrEnds(sub: Subscription): string {
  if (['CANCELED'].includes(sub.status)) return `Ended ${fmtDate(sub.endedAt || sub.canceledAt || sub.currentPeriodEnd)}`;
  if (sub.cancelAtPeriodEnd) return `Ends ${fmtDate(sub.cancelAt || sub.currentPeriodEnd)}`;
  if (['ACTIVE', 'TRIALING'].includes(sub.status)) return `Renews ${fmtDate(sub.currentPeriodEnd)}`;
  return fmtDate(sub.currentPeriodEnd);
}

const ERROR_TEXT: Record<string, string> = {
  PLAN_NOT_AVAILABLE: 'This plan cannot be bought yet.',
  ALREADY_SUBSCRIBED: 'You are already subscribed to this plan. Use Manage billing to change or cancel it.',
  PLAN_PRICE_NOT_CONFIGURED: 'This plan’s price has not been set up yet. Please try again later or contact support.',
  BILLING_DISABLED: 'Billing is not turned on for this platform yet.',
  BILLING_NOT_CONFIGURED: 'Billing is not fully set up yet. Please contact support.',
  BILLING_NOT_READY: 'Plans are not on sale yet. Please check back soon.',
  BILLING_PROVIDER_UNAVAILABLE: 'Billing could not be reached right now. Please try again shortly.',
  PAYMENT_IN_PROGRESS: 'A payment for this plan is already being processed. Wait a minute, then select Refresh billing.',
  CHECKOUT_IN_PROGRESS: 'Checkout is already being opened. Please wait a moment.',
};
export function billingErrorText(error: unknown, ownerNoun: string): string {
  const code = (error as { code?: string } | null)?.code;
  if (code === 'BILLING_OWNER_REQUIRED') return `Only the ${ownerNoun} Owner can change plans or billing.`;
  if (code && ERROR_TEXT[code]) return ERROR_TEXT[code];
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}
