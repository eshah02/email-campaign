import { productionLike } from '../staging-only';
import { PLANS, priceId, sendingCaps, BILLING_PRODUCTS } from './catalog';
import { appPublicUrl, billingEnabled, liveModeAllowed, stripeKeyMode, webhookSecret } from './stripe-client';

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
  const mode = stripeKeyMode(env);
  const checks: ActivationCheck[] = [
    { name: 'BILLING_ENABLED is true', ok: billingEnabled(env) },
    { name: 'STRIPE_SECRET_KEY is a usable test key (or an approved live key)', ok: mode === 'TEST' || (mode === 'LIVE' && liveModeAllowed(env)), detail: mode },
    { name: 'STRIPE_WEBHOOK_SECRET is set', ok: !!webhookSecret(env) },
    { name: 'APP_PUBLIC_URL is a public HTTPS origin', ok: !!appPublicUrl(env) },
    ...BILLING_PRODUCTS.filter(p => !PLANS[p].unavailable).map(p => ({ name: `${PLANS[p].priceEnv} is set`, ok: !!priceId(p, env) })),
    { name: 'DOMAIN_DAILY_SEND_LIMIT and DOMAIN_MONTHLY_SEND_LIMIT are set', ok: sendingCaps('DOMAIN', env).configured },
    { name: 'COMPANY_DAILY_SEND_LIMIT and COMPANY_MONTHLY_SEND_LIMIT are set', ok: sendingCaps('COMPANY', env).configured },
    { name: 'MANAGED_SENDING_ENABLED is not true', ok: env.MANAGED_SENDING_ENABLED !== 'true' },
    // Billing enforcement is in effect: the development-only override is neither set nor honoured on this process.
    { name: 'BILLING_ENFORCEMENT development override is not in effect', ok: !developmentOverrideActive(env) },
  ];
  return { complete: checks.every(c => c.ok), checks };
}

// ---------------------------------------------------------------------------------------------
// Production pilot (test accounts only). BILLING_PILOT_WORKSPACE_IDS lists the workspaces that may buy, manage and
// use plans while BILLING_SENDING_ACTIVATED stays off, so Billing can be tested on production with Stripe test mode
// without putting plans on sale for every customer. It is honoured only when ALL of these hold:
//   - BILLING_SENDING_ACTIVATED is not "true" (once activated, every workspace follows the normal rules);
//   - STRIPE_SECRET_KEY is a TEST key and BILLING_LIVE_MODE is not "true" (never with a live key);
//   - the static activation configuration is complete (prices, webhook secret, caps, return URL);
//   - the workspace id is listed exactly (UUIDs, comma or space separated; anything else is ignored).
// The pilot never touches the global sending suspension (CAMPAIGN_SENDING_SUSPENDED / database hold), which the
// sending engine checks separately and first, nor Managed Sending, own-SMTP or own-provider-key rules.
// ---------------------------------------------------------------------------------------------
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Parses a comma or whitespace separated list of UUIDs. Invalid entries are dropped (never matched). */
export function idList(raw: string | undefined): Set<string> {
  return new Set((raw || '').split(/[\s,]+/).map(v => v.trim().toLowerCase()).filter(v => UUID.test(v)));
}

/** True when the pilot may apply at all on this process (test key only, not activated, configuration complete). */
export function billingPilotAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  if ((env.BILLING_SENDING_ACTIVATED || '').trim() === 'true') return false;
  if (stripeKeyMode(env) !== 'TEST' || liveModeAllowed(env)) return false;
  return activationConfig(env).complete;
}

export function billingPilotWorkspace(workspaceId: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!workspaceId || !billingPilotAvailable(env)) return false;
  return idList(env.BILLING_PILOT_WORKSPACE_IDS).has(workspaceId.toLowerCase());
}

export type ActivationState = { activated: boolean; configComplete: boolean; state: 'NOT_ACTIVATED' | 'ACTIVATION_INCOMPLETE' | 'ACTIVE' | 'PILOT'; blockCode: string | null };
/** Global activation state; with a workspace id, a listed pilot workspace gets state PILOT (no block) instead of
 *  NOT_ACTIVATED. Every other workspace is unaffected by the pilot list. */
export function activationState(env: NodeJS.ProcessEnv = process.env, workspaceId?: string | null): ActivationState {
  const activated = (env.BILLING_SENDING_ACTIVATED || '').trim() === 'true';
  const configComplete = activationConfig(env).complete;
  if (!activated) {
    if (billingPilotWorkspace(workspaceId, env)) return { activated, configComplete, state: 'PILOT', blockCode: null };
    return { activated, configComplete, state: 'NOT_ACTIVATED', blockCode: 'BILLING_NOT_ACTIVATED' };
  }
  if (!configComplete) return { activated, configComplete, state: 'ACTIVATION_INCOMPLETE', blockCode: 'BILLING_ACTIVATION_INCOMPLETE' };
  return { activated, configComplete, state: 'ACTIVE', blockCode: null };
}

/** Checkout is open for this workspace: billed sending is active, or the workspace is a listed pilot workspace. */
export function onSaleFor(workspaceId: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const s = activationState(env, workspaceId).state;
  return s === 'ACTIVE' || s === 'PILOT';
}
