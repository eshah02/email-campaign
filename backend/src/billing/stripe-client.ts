import Stripe from 'stripe';

// Stripe access (PR1). The secret key is backend-only and is never returned to a browser or written to the
// database. Only test-mode keys are accepted unless BILLING_LIVE_MODE=true is set deliberately (it is not set:
// live mode needs a separate owner approval).

export type StripeMode = 'TEST' | 'LIVE' | 'MISSING' | 'INVALID';
export function stripeKeyMode(env: NodeJS.ProcessEnv = process.env): StripeMode {
  const key = (env.STRIPE_SECRET_KEY || '').trim();
  if (!key) return 'MISSING';
  if (/^(sk|rk)_test_[A-Za-z0-9]{10,300}$/.test(key)) return 'TEST';
  if (/^(sk|rk)_live_[A-Za-z0-9]{10,300}$/.test(key)) return 'LIVE';
  return 'INVALID';
}
export function liveModeAllowed(env: NodeJS.ProcessEnv = process.env) { return env.BILLING_LIVE_MODE === 'true'; }
export function billingEnabled(env: NodeJS.ProcessEnv = process.env) { return env.BILLING_ENABLED === 'true'; }

/** The Stripe client, or null when Stripe is not usable (missing/invalid key, or a live key without approval). */
export function createStripe(env: NodeJS.ProcessEnv = process.env): Stripe | null {
  const mode = stripeKeyMode(env);
  if (mode === 'TEST' || (mode === 'LIVE' && liveModeAllowed(env))) {
    return new Stripe(env.STRIPE_SECRET_KEY!.trim(), { maxNetworkRetries: 2, timeout: 15000, telemetry: false, appInfo: { name: 'EmailGenZ' } });
  }
  return null;
}

/** Signature verification needs only the webhook secret; no request leaves the process. */
const verifier = new Stripe('sk_test_signature_verification_only', { telemetry: false });
export function verifyWebhook(raw: Buffer, signature: string, secret: string): Stripe.Event {
  return verifier.webhooks.constructEvent(raw, signature, secret, 300);
}
export function webhookSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = (env.STRIPE_WEBHOOK_SECRET || '').trim();
  return /^whsec_[A-Za-z0-9+/=]{16,200}$/.test(v) ? v : null;
}

/** Public HTTPS origin for Checkout and portal return links (loopback HTTP only outside production). */
export function appPublicUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.APP_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  try {
    const u = new URL(raw);
    if (u.username || u.password || u.search || u.hash || u.pathname !== '/' && u.pathname !== '') return null;
    if (u.protocol === 'https:') return u.origin;
    if (u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) && env.NODE_ENV !== 'production') return u.origin;
  } catch { /* invalid */ }
  return null;
}

export const STRIPE_WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'invoice.paid',
  'invoice.payment_succeeded',
  'invoice.payment_failed',
  'invoice.payment_action_required',
] as const;
