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
// Production pilot (test accounts only). BILLING_PILOT_USER_IDS lists the user accounts that may buy plans while
// BILLING_SENDING_ACTIVATED stays off, so the whole purchase journey can be tested on production with Stripe test
// mode without putting plans on sale for every customer. It is honoured only when ALL of these hold:
//   - BILLING_SENDING_ACTIVATED is not "true" (once activated, every workspace follows the normal rules);
//   - STRIPE_SECRET_KEY is a TEST key and BILLING_LIVE_MODE is not "true" (never with a live key);
//   - the static activation configuration is complete (prices, webhook secret, caps, return URL);
//   - the user id is listed exactly (UUIDs, comma or space separated; anything else is ignored).
// A workspace counts as a pilot workspace when every active Owner is a listed user. Test-mode subscriptions grant
// access only in pilot workspaces (entitlements.ts). The pilot never touches the global sending suspension
// (CAMPAIGN_SENDING_SUSPENDED / database hold), Managed Sending, own-SMTP or own-provider-key rules.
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

export function billingPilotUser(userId: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!userId || !billingPilotAvailable(env)) return false;
  return idList(env.BILLING_PILOT_USER_IDS).has(userId.toLowerCase());
}

/** A pilot workspace: the pilot is available and every active Owner of the workspace is a listed user. */
export async function billingPilotWorkspace(db: any, workspaceId: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (!billingPilotAvailable(env)) return false;
  const users = idList(env.BILLING_PILOT_USER_IDS);
  if (!users.size) return false;
  const owners = await db.membership.findMany({ where: { workspaceId, role: 'OWNER', status: 'ACTIVE' }, select: { userId: true } });
  return owners.length > 0 && owners.every((o: { userId: string }) => users.has(o.userId.toLowerCase()));
}

export type ActivationState = { activated: boolean; configComplete: boolean; state: 'NOT_ACTIVATED' | 'ACTIVATION_INCOMPLETE' | 'ACTIVE'; blockCode: string | null };
export function activationState(env: NodeJS.ProcessEnv = process.env): ActivationState {
  const activated = (env.BILLING_SENDING_ACTIVATED || '').trim() === 'true';
  const configComplete = activationConfig(env).complete;
  if (!activated) return { activated, configComplete, state: 'NOT_ACTIVATED', blockCode: 'BILLING_NOT_ACTIVATED' };
  if (!configComplete) return { activated, configComplete, state: 'ACTIVATION_INCOMPLETE', blockCode: 'BILLING_ACTIVATION_INCOMPLETE' };
  return { activated, configComplete, state: 'ACTIVE', blockCode: null };
}

/** The activation block for one workspace's sends: the global state, except that a pilot workspace is not blocked
 *  by BILLING_NOT_ACTIVATED (it then follows the normal plan rules). */
export async function workspaceActivationBlock(db: any, workspaceId: string, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const s = activationState(env);
  if (s.state === 'NOT_ACTIVATED' && await billingPilotWorkspace(db, workspaceId, env)) return null;
  return s.blockCode;
}

/** Plans are on sale to this user: billed sending is active, or the user is a listed pilot user. */
export function onSaleFor(userId: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  return activationState(env).state === 'ACTIVE' || billingPilotUser(userId, env);
}
