import { productionLike } from '../staging-only';
import { PLANS, priceId, sendingCaps, BILLING_PRODUCTS, planUnavailable } from './catalog';
import { appPublicUrl, billingEnabled, billingMode, clientToken, liveModeAllowed, paddleEnvironment, usableMode, webhookSecret } from './provider';

// ---------------------------------------------------------------------------------------------
// Billing sending activation (H1). Campaign sending is billed only after the owner deliberately turns it on.
//
//   BILLING_SENDING_ACTIVATED unset/false  -> every real campaign send is refused (BILLING_NOT_ACTIVATED),
//                                             whatever subscriptions exist. Local capture is unaffected.
//   BILLING_SENDING_ACTIVATED=true, but the -> every real campaign send is refused (BILLING_ACTIVATION_INCOMPLETE).
//     static configuration is incomplete
//   BILLING_SENDING_ACTIVATED=true and      -> every real campaign send needs a paid, applicable entitlement.
//     the configuration is complete
//
// No state allows customer SMTP servers, customers' own provider keys or subscription-free sending. The global
// sending suspension (CAMPAIGN_SENDING_SUSPENDED and the database hold) is separate and still applies first.
// ---------------------------------------------------------------------------------------------

/** Every Railway deployment exposes at least one of these. Any of them means "not a developer machine". */
const DEPLOYMENT_MARKERS = ['RAILWAY_ENVIRONMENT_NAME', 'RAILWAY_ENVIRONMENT_ID', 'RAILWAY_ENVIRONMENT', 'RAILWAY_PROJECT_ID', 'RAILWAY_SERVICE_ID', 'RAILWAY_DEPLOYMENT_ID'];

/** True only on a developer machine or an isolated test process: never on Railway (production or staging), never
 *  with NODE_ENV=production. The development-only override BILLING_ENFORCEMENT=off is honoured only here. */
export function developmentProcess(env: NodeJS.ProcessEnv = process.env): boolean {
  if (productionLike(env)) return false;
  if (env.NODE_ENV === 'production') return false;
  return !DEPLOYMENT_MARKERS.some(k => (env[k] || '').trim() !== '');
}

/** True when BILLING_ENFORCEMENT=off is set and honoured (a developer machine only). */
export function developmentOverrideActive(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.BILLING_ENFORCEMENT || '').trim().toLowerCase() === 'off' && developmentProcess(env);
}

export type ActivationCheck ={ name: string; ok: boolean; detail?: string };

/** Static (no network) configuration that must be complete before billed sending can work. Secrets are never returned. */
export function activationConfig(env: NodeJS.ProcessEnv = process.env): { complete: boolean; checks: ActivationCheck[] } {
  const mode = billingMode(env);
  const checks: ActivationCheck[] = [
    { name: 'BILLING_ENABLED is true', ok: billingEnabled(env) },
    { name: 'PADDLE_ENVIRONMENT and PADDLE_API_KEY agree (sandbox, or production with BILLING_LIVE_MODE=true)', ok: !!usableMode(env), detail: mode + (paddleEnvironment(env) ? ' / ' + paddleEnvironment(env) : '') + (liveModeAllowed(env) ? ' / live mode on' : '') },
    { name: 'PADDLE_CLIENT_TOKEN matches the environment', ok: !!clientToken(env) },
    { name: 'PADDLE_WEBHOOK_SECRET is set', ok: !!webhookSecret(env) },
    { name: 'APP_PUBLIC_URL is a public HTTPS origin', ok: !!appPublicUrl(env) },
    ...BILLING_PRODUCTS.filter(p => !planUnavailable(p, env)).map(p => ({ name: `${PLANS[p].priceEnv} is set`, ok: !!priceId(p, env) })),
    { name: 'DOMAIN_DAILY_SEND_LIMIT and DOMAIN_MONTHLY_SEND_LIMIT are set', ok: sendingCaps('DOMAIN', env).configured },
    { name: 'COMPANY_DAILY_SEND_LIMIT and COMPANY_MONTHLY_SEND_LIMIT are set', ok: sendingCaps('COMPANY', env).configured },
    // Managed Sending is optional and self-contained: until its own configuration is complete it is simply not offered
    // (planUnavailable), so it never blocks activation for the other plans.
    // Billing enforcement is in effect: the development-only override is neither set nor honoured on this process.
    { name: 'BILLING_ENFORCEMENT development override is not in effect', ok: !developmentOverrideActive(env) },
  ];
  return { complete: checks.every(c => c.ok), checks };
}

export type ActivationState = { activated: boolean; configComplete: boolean; state: 'NOT_ACTIVATED' | 'ACTIVATION_INCOMPLETE' | 'ACTIVE'; blockCode: string | null };
export function activationState(env: NodeJS.ProcessEnv = process.env): ActivationState {
  const activated = (env.BILLING_SENDING_ACTIVATED || '').trim() === 'true';
  const configComplete = activationConfig(env).complete;
  if (!activated) return { activated, configComplete, state: 'NOT_ACTIVATED', blockCode: 'BILLING_NOT_ACTIVATED' };
  if (!configComplete) return { activated, configComplete, state: 'ACTIVATION_INCOMPLETE', blockCode: 'BILLING_ACTIVATION_INCOMPLETE' };
  return { activated, configComplete, state: 'ACTIVE', blockCode: null };
}

// ---------------------------------------------------------------------------------------------
// Public checkout. Any signed-in customer may buy a plan once billing is configured: BILLING_ENABLED=true, a usable
// Paddle setup (sandbox, or production only with BILLING_LIVE_MODE=true), the client token, the webhook secret, the
// four purchasable price IDs, the public URL and the plan caps (activationConfig). It does NOT depend on
// BILLING_SENDING_ACTIVATED: buying a plan never lifts the sending block. Until the owner activates billed sending,
// every real campaign send is still refused (BILLING_NOT_ACTIVATED), and the global sending suspension
// (CAMPAIGN_SENDING_SUSPENDED / database hold) applies independently. No user allowlist restricts checkout;
// PLATFORM_ADMIN_USER_IDS is staff-only and is never consulted here.
// ---------------------------------------------------------------------------------------------
// Sandbox and live never mix: a sandbox setup with BILLING_LIVE_MODE=true is refused, because sandbox payments would
// then grant nothing (entitlements.ts honouredSubscriptions). usableMode() encodes that rule.
export function checkoutOpen(env: NodeJS.ProcessEnv = process.env): boolean {
  return billingEnabled(env) && activationConfig(env).complete && !!usableMode(env);
}
