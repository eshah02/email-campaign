// Billing catalogue. Prices are never stored here: each product maps to a Paddle price ID (pri_…) read from the
// environment, and the amount charged is Paddle's. The expected amounts below are the approved list prices: shown as
// package information and used by the readiness check to confirm each Paddle price matches before checkout opens.

export const BILLING_PRODUCTS = ['GOOGLE', 'DOMAIN', 'MANAGED', 'COMPANY_STANDARD', 'COMPANY_UNLIMITED'] as const;
export type BillingProduct = typeof BILLING_PRODUCTS[number];
export const COMPANY_PRODUCTS: readonly BillingProduct[] = ['COMPANY_STANDARD', 'COMPANY_UNLIMITED'];
export const INDIVIDUAL_PRODUCTS: readonly BillingProduct[] = ['GOOGLE', 'DOMAIN', 'MANAGED'];

export const SENDING_METHODS = ['DOMAIN', 'MANAGED', 'GOOGLE'] as const;
export type SendingMethod = typeof SENDING_METHODS[number];

export type PlanDefinition = {
  product: BillingProduct;
  name: string;
  summary: string;
  includes: SendingMethod[];
  /** Methods this plan includes as a bonus (shown as "included", never charged separately). */
  bonus: SendingMethod[];
  priceEnv: string;
  /** Approved monthly amount in US cents: the list price, and the amount the Paddle price must match. */
  expectedMonthlyCents: number;
  company: boolean;
  /** Members allowed for company plans: a number, or null for no member limit. */
  memberLimit?: number | null;
  /** True when this product cannot be bought; see planUnavailable() for the switch that controls Managed Sending. */
  unavailable?: boolean;
};

export const PLANS: Record<BillingProduct, PlanDefinition> = {
  GOOGLE: { product: 'GOOGLE', name: 'Google Sending', summary: 'Send campaigns from your connected Google mailboxes.', includes: ['GOOGLE'], bonus: [], priceEnv: 'PADDLE_PRICE_GOOGLE', expectedMonthlyCents: 1000, company: false },
  DOMAIN: { product: 'DOMAIN', name: 'Domain Sending', summary: 'Send from your own verified domain. You add the DNS records we give you; EmailGenZ delivers through its own email infrastructure. No email-provider account or API key needed.', includes: ['DOMAIN'], bonus: ['GOOGLE'], priceEnv: 'PADDLE_PRICE_DOMAIN', expectedMonthlyCents: 2000, company: false },
  MANAGED: { product: 'MANAGED', name: 'Managed Sending', summary: 'Send without a domain of your own, from an EmailGenZ sending address with your name and your reply-to address.', includes: ['MANAGED'], bonus: ['GOOGLE'], priceEnv: 'PADDLE_PRICE_MANAGED', expectedMonthlyCents: 3000, company: false },
  COMPANY_STANDARD: { product: 'COMPANY_STANDARD', name: 'Company Standard', summary: 'Company & Team for up to 10 members, with Domain Sending for your company domains.', includes: ['DOMAIN'], bonus: ['GOOGLE'], priceEnv: 'PADDLE_PRICE_COMPANY_STANDARD', expectedMonthlyCents: 5000, company: true, memberLimit: 10 },
  COMPANY_UNLIMITED: { product: 'COMPANY_UNLIMITED', name: 'Company Unlimited', summary: 'Company & Team with no member limit, with Domain Sending for your company domains. Sending limits still apply.', includes: ['DOMAIN'], bonus: ['GOOGLE'], priceEnv: 'PADDLE_PRICE_COMPANY_UNLIMITED', expectedMonthlyCents: 10000, company: true, memberLimit: null },
};

export const METHOD_NAMES: Record<SendingMethod, string> = { DOMAIN: 'Domain Sending', MANAGED: 'Managed Sending', GOOGLE: 'Google Sending' };
/** The plan a customer is pointed to when a method is missing. */
export const METHOD_PLAN: Record<SendingMethod, BillingProduct> = { DOMAIN: 'DOMAIN', MANAGED: 'MANAGED', GOOGLE: 'GOOGLE' };

export function isBillingProduct(v: unknown): v is BillingProduct { return typeof v === 'string' && (BILLING_PRODUCTS as readonly string[]).includes(v); }

const PRICE_ID = /^pri_[a-z0-9]{26}$/;
export function priceId(product: BillingProduct, env: NodeJS.ProcessEnv = process.env): string | null {
  const v = (env[PLANS[product].priceEnv] || '').trim();
  return PRICE_ID.test(v) ? v : null;
}
/** Maps a Paddle price back to a product. Unknown prices never grant anything. */
export function productForPrice(price: unknown, env: NodeJS.ProcessEnv = process.env): BillingProduct | null {
  if (typeof price !== 'string' || !PRICE_ID.test(price)) return null;
  const hits = BILLING_PRODUCTS.filter(p => priceId(p, env) === price);
  return hits.length === 1 ? hits[0] : null;
}

/** A positive whole-number limit from the environment, or null when it is not configured. */
export function configuredLimit(name: string, env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = (env[name] || '').trim();
  if (!/^[1-9][0-9]{0,8}$/.test(raw)) return null;
  return Number(raw);
}

/** Managed Sending is sold only once the owner turns it on (MANAGED_SENDING_ENABLED=true) after configuring its
 *  Paddle price, sending caps and the shared EmailGenZ sending domain. Off (the default) keeps it "Coming soon". */
export function managedSendingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.MANAGED_SENDING_ENABLED || '').trim() === 'true';
}
/** Managed Sending is offered only when it is switched on AND its own configuration is complete: its Paddle price,
 *  its sending caps and the shared sending domain (registered at runtime; see managed-sending.ts). Anything missing
 *  keeps the plan "Coming soon" without affecting any other plan or the billing activation of other sending. */
export function managedSendingConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return managedSendingEnabled(env) && !!priceId('MANAGED', env) && sendingCaps('MANAGED', env).configured && !!managedSharedDomain(env);
}
/** The EmailGenZ-owned domain Managed Sending sends from (MANAGED_SENDING_DOMAIN), lower-cased; null when unset or invalid. */
export function managedSharedDomain(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = (env.MANAGED_SENDING_DOMAIN || '').trim().toLowerCase();
  return /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(v) ? v : null;
}
/** Whether a plan can be offered and bought right now. Existing subscriptions are never affected by this. */
export function planUnavailable(product: BillingProduct, env: NodeJS.ProcessEnv = process.env): boolean {
  return !!PLANS[product].unavailable || (product === 'MANAGED' && !managedSendingConfigured(env));
}

export type SendingCaps = { daily: number | null; monthly: number | null; configured: boolean; dailyEnv: string; monthlyEnv: string };
/** Sending caps per plan family. They are never invented: a family whose caps are unset cannot send. */
export function sendingCaps(family: 'DOMAIN' | 'MANAGED' | 'COMPANY', env: NodeJS.ProcessEnv = process.env): SendingCaps {
  const dailyEnv = family + '_DAILY_SEND_LIMIT', monthlyEnv = family + '_MONTHLY_SEND_LIMIT';
  const daily = configuredLimit(dailyEnv, env), monthly = configuredLimit(monthlyEnv, env);
  return { daily, monthly, configured: daily !== null && monthly !== null, dailyEnv, monthlyEnv };
}

/** Domains a company plan may connect. Uses COMPANY_PLAN_MAX_DOMAINS; otherwise the existing company default (3). */
export function companyPlanMaxDomains(env: NodeJS.ProcessEnv = process.env): number {
  return configuredLimit('COMPANY_PLAN_MAX_DOMAINS', env) ?? 3;
}
