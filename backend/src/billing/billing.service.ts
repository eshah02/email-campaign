import { HttpException, Injectable } from '@nestjs/common';
import { randomInt, randomUUID } from 'node:crypto';
import type Stripe from 'stripe';
import { Database } from '../database';
import { SendingSetupService } from '../sending/sending-setup.service';
import { managedOnboardingEnabled } from '../sending/managed-provider';
import { BILLING_PRODUCTS, COMPANY_PRODUCTS, INDIVIDUAL_PRODUCTS, METHOD_NAMES, PLANS, SENDING_METHODS, isBillingProduct, priceId, productForPrice, sendingCaps, type BillingProduct } from './catalog';
import { calculateEntitlements, enforcementState, isPaid, testPurchaseHonoured, workspaceSubscriptions, type BillingEntitlements } from './entitlements';
import { appPublicUrl, billingEnabled, createStripe, liveModeAllowed, stripeKeyMode, STRIPE_WEBHOOK_EVENTS, verifyWebhook, webhookSecret } from './stripe-client';
import { domainCapacity } from './domain-capacity';
import { activationConfig, activationState, checkoutOpen } from './activation';
import { requireModule } from '../company/company-access';

export type BillingActor = { userId: string; workspaceId: string; kind: 'INDIVIDUAL' | 'COMPANY'; role: string; canView: boolean; canManage: boolean };

/** Stripe statuses mapped to the stored enum. Only ACTIVE and TRIALING are paid. */
export function mapStatus(s: string): 'ACTIVE' | 'TRIALING' | 'PAST_DUE' | 'CANCELED' | 'UNPAID' | 'INCOMPLETE' {
  switch (s) {
    case 'active': return 'ACTIVE';
    case 'trialing': return 'TRIALING';
    case 'past_due': return 'PAST_DUE';
    case 'unpaid': case 'paused': return 'UNPAID';
    case 'canceled': case 'incomplete_expired': return 'CANCELED';
    default: return 'INCOMPLETE';
  }
}
/** Statuses that block buying the same plan again. INCOMPLETE does not by itself: Stripe is consulted, and only a
 *  provably abandoned first payment is cancelled (L3); one still being paid blocks with PAYMENT_IN_PROGRESS. */
const BLOCKING_STATUSES = ['ACTIVE', 'TRIALING', 'PAST_DUE', 'UNPAID'];
const STRIPE_LIVE_STATUSES = ['active', 'trialing', 'past_due', 'unpaid', 'paused'];
/** Checkout sessions expire after 30 minutes. A first payment is treated as abandoned only after that lifetime plus a
 *  60-minute safety margin, and even then only if no payment on it is processing, awaiting the customer, or paid. */
export const CHECKOUT_LIFETIME_SECONDS = 1800;
export const ABANDONED_AFTER_MS = (CHECKOUT_LIFETIME_SECONDS + 3600) * 1000;
/** PaymentIntent states in which no money is moving and none can move without a new customer action. */
const SETTLED_UNPAID_INTENT_STATUSES = ['requires_payment_method', 'canceled'];
/** One checkout attempt per workspace at a time. Renewed before every Stripe call; each call is bounded (15 s, two
 *  retries), so the lease cannot lapse while a call is in flight. A crashed attempt frees it after this time. */
const CHECKOUT_LEASE_MS = 180000;
/** How long a second attempt waits for the first before CHECKOUT_IN_PROGRESS (tests shorten it). */
export const checkoutTiming = { leaseWaitMs: 25000 };
const date = (v: unknown) => typeof v === 'number' && v > 0 ? new Date(v * 1000) : null;
const idOf = (v: unknown): string | null => typeof v === 'string' ? v : (v && typeof (v as any).id === 'string' ? (v as any).id : null);
const refuse = (code: string, message: string, status = 409): never => { throw new HttpException({ code, message }, status); };
const PAYMENT_IN_PROGRESS_MESSAGE = 'A payment for this plan is still being processed or is waiting for you (for example a bank payment or a card confirmation). Finish it or wait for it to complete before starting a new checkout. If it does not complete, you can try again later.';

/** Reads every page of a Stripe list. A list that cannot be read completely fails closed: nothing is bought or cancelled. */
export async function listAll<T extends { id: string }>(page: (after?: string) => Promise<{ data: T[]; has_more?: boolean }>, maxPages = 20): Promise<T[]> {
  const out: T[] = [];
  let after: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    const r = await page(after);
    if (!r || !Array.isArray(r.data)) break;
    out.push(...r.data);
    if (!r.has_more) return out;
    const last = r.data.at(-1)?.id;
    if (!last || last === after) break;
    after = last;
  }
  return refuse('BILLING_STRIPE_UNREADABLE', 'Billing could not be checked right now. Please try again shortly.', 503);
}

export type AbandonedDecision = { decision: 'CANCEL' | 'SKIP' | 'LIVE' | 'IN_PROGRESS'; reason: string; invoiceId?: string };

@Injectable()
export class BillingService {
  /** Replaceable in tests; created from the environment on first use. */
  stripeClient: Stripe | null | undefined;
  private priceCache: { at: number; prices: Map<string, any> } | null = null;
  constructor(readonly db: Database, readonly setup: SendingSetupService) {}

  stripe(): Stripe {
    if (this.stripeClient === undefined) this.stripeClient = createStripe();
    if (!this.stripeClient) refuse('BILLING_NOT_CONFIGURED', 'Billing is not available yet. Please try again later.', 503);
    return this.stripeClient!;
  }
  private requireEnabled() { if (!billingEnabled()) refuse('BILLING_DISABLED', 'Billing is not available yet. Please try again later.', 503); }

  async audit(db: any, data: { workspaceId?: string | null; actorUserId?: string | null; action: string; stripeEventId?: string | null; subscriptionId?: string | null; metadata?: any }) {
    await db.billingAuditEvent.create({ data: { workspaceId: data.workspaceId ?? null, actorUserId: data.actorUserId ?? null, action: data.action, stripeEventId: data.stripeEventId ?? null, subscriptionId: data.subscriptionId ?? null, metadata: data.metadata ?? undefined } });
  }

  // ---------------------------------------------------------------------------------------------
  // Read models
  // ---------------------------------------------------------------------------------------------
  private async prices(): Promise<Map<string, any>> {
    if (this.priceCache && Date.now() - this.priceCache.at < 600000) return this.priceCache.prices;
    const map = new Map<string, any>();
    let stripe: Stripe | null = null;
    try { stripe = this.stripe(); } catch { /* not configured: amounts unavailable */ }
    if (stripe) for (const p of BILLING_PRODUCTS) {
      const id = priceId(p);
      if (!id) continue;
      try { map.set(p, await stripe.prices.retrieve(id)); } catch { /* shown as unavailable */ }
    }
    this.priceCache = { at: Date.now(), prices: map };
    return map;
  }

  async plans() {
    const prices = await this.prices();
    return {
      billingEnabled: billingEnabled(),
      plans: BILLING_PRODUCTS.map(product => {
        const plan = PLANS[product], price = prices.get(product);
        const recurring = price?.recurring;
        return {
          product, name: plan.name, summary: plan.summary, company: plan.company,
          includes: plan.includes.map(m => METHOD_NAMES[m]), bonus: plan.bonus.map(m => METHOD_NAMES[m]),
          memberLimit: plan.company ? plan.memberLimit ?? null : undefined,
          amount: price && price.active && typeof price.unit_amount === 'number' ? price.unit_amount : null,
          currency: price?.currency ?? null, interval: recurring?.interval ?? null,
          // On sale to every signed-in customer once billing is configured (activation.ts checkoutOpen). Buying never
          // lifts the sending block: sends still need BILLING_SENDING_ACTIVATED and the sending suspension lifted.
          available: !plan.unavailable && !!priceId(product) && checkoutOpen(),
          comingSoon: !!plan.unavailable,
          // The approved list price (catalog.ts), shown as package information before a payment provider is
          // connected. It never opens checkout: availability above still decides that.
          listAmount: plan.unavailable ? null : plan.expectedMonthlyCents, listCurrency: 'usd', listInterval: 'month',
        };
      }),
    };
  }

  entitlementView(e: BillingEntitlements) {
    return {
      methods: Object.fromEntries(SENDING_METHODS.map(m => [m, {
        name: METHOD_NAMES[m], active: e.methods[m].active,
        sources: e.methods[m].sources.map(s => ({ kind: s.kind, product: s.product, plan: s.product ? PLANS[s.product].name : null })),
      }])),
      company: e.company,
    };
  }

  async entitlements(workspaceId: string) {
    return calculateEntitlements(await workspaceSubscriptions(this.db, workspaceId), new Date());
  }

  async summary(a: BillingActor) {
    if (!a.canView) refuse('BILLING_VIEW_NOT_ALLOWED', 'Only the Owner or an Admin can view billing.', 403);
    const [subs, ent, customer] = await Promise.all([
      this.db.subscription.findMany({ where: { workspaceId: a.workspaceId, product: { not: null } }, orderBy: { createdAt: 'desc' } }),
      this.entitlements(a.workspaceId),
      this.db.billingCustomer.findUnique({ where: { workspaceId: a.workspaceId } }),
    ]);
    const enforcement = enforcementState();
    return {
      billingEnabled: billingEnabled(),
      enforcement: { enforced: enforcement.enforced, overrideRefused: enforcement.overrideRefused },
      canManage: a.canManage, workspaceKind: a.kind, hasBillingAccount: !!customer,
      onSale: checkoutOpen(),
      purchasable: (a.kind === 'COMPANY' ? COMPANY_PRODUCTS : INDIVIDUAL_PRODUCTS).filter(p => !PLANS[p].unavailable),
      subscriptions: subs.map((s: any) => ({
        id: s.id, product: s.product, name: PLANS[s.product as BillingProduct]?.name ?? s.product, status: s.status,
        currentPeriodEnd: s.currentPeriodEnd, cancelAtPeriodEnd: s.cancelAtPeriodEnd, cancelAt: s.cancelAt, canceledAt: s.canceledAt, endedAt: s.endedAt,
        latestInvoiceStatus: s.latestInvoiceStatus,
        includes: [...PLANS[s.product as BillingProduct].includes, ...PLANS[s.product as BillingProduct].bonus].map(m => METHOD_NAMES[m]),
        // Counted only when it grants access (a test-mode subscription never does once a live key is set).
        paid: ent.products[s.product as BillingProduct]?.subscriptionIds.includes(s.id) ?? false,
      })),
      entitlements: this.entitlementView(ent),
      caps: { DOMAIN: sendingCaps('DOMAIN'), MANAGED: sendingCaps('MANAGED'), COMPANY: sendingCaps('COMPANY') },
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Checkout, portal, invoices, sync
  // ---------------------------------------------------------------------------------------------
  private async customer(a: BillingActor): Promise<string> {
    const existing = await this.db.billingCustomer.findUnique({ where: { workspaceId: a.workspaceId } });
    if (existing) return existing.stripeCustomerId;
    const [ws, user] = await Promise.all([
      this.db.workspace.findUniqueOrThrow({ where: { id: a.workspaceId }, select: { name: true } }),
      this.db.user.findUniqueOrThrow({ where: { id: a.userId }, select: { email: true } }),
    ]);
    // The idempotency key makes concurrent first purchases reuse one Stripe customer.
    const created = await this.stripe().customers.create({ name: ws.name.slice(0, 200), email: user.email, metadata: { workspaceId: a.workspaceId } }, { idempotencyKey: 'emailgenz-customer-' + a.workspaceId });
    try {
      await this.db.billingCustomer.create({ data: { workspaceId: a.workspaceId, stripeCustomerId: created.id, createdByUserId: a.userId } });
    } catch (e: any) {
      if (e?.code !== 'P2002') throw e;
      const row = await this.db.billingCustomer.findUnique({ where: { workspaceId: a.workspaceId } });
      if (!row) throw e;
      return row.stripeCustomerId;
    }
    await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.customer.created', metadata: { stripeCustomerId: created.id } });
    return created.id;
  }

  async checkout(a: BillingActor, raw: unknown) {
    this.requireEnabled();
    if (!a.canManage) refuse('BILLING_OWNER_REQUIRED', a.kind === 'COMPANY' ? 'Only the company Owner can buy or cancel the Company plan.' : 'Only the workspace Owner can buy or cancel plans.', 403);
    const product = (raw as any)?.product;
    if (!isBillingProduct(product)) refuse('PLAN_INVALID', 'Choose a plan.', 400);
    const plan = PLANS[product as BillingProduct];
    if (plan.unavailable) refuse('PLAN_NOT_AVAILABLE', plan.name + ' is not available yet.', 409);
    const allowed = a.kind === 'COMPANY' ? COMPANY_PRODUCTS : INDIVIDUAL_PRODUCTS;
    if (!allowed.includes(product)) refuse('PLAN_NOT_FOR_WORKSPACE', a.kind === 'COMPANY' ? 'Company workspaces use Company Standard or Company Unlimited.' : 'Company plans are bought from inside a company workspace.', 409);
    const price = priceId(product);
    if (!price) refuse('PLAN_PRICE_NOT_CONFIGURED', 'This plan is not available yet. Please try again later.', 503);
    const base = appPublicUrl();
    if (!base) refuse('BILLING_RETURN_URL_NOT_CONFIGURED', 'Billing is not available yet. Please try again later.', 503);
    if (!webhookSecret()) refuse('BILLING_NOT_CONFIGURED', 'Billing is not available yet. Please try again later.', 503);
    // Public checkout: open to every signed-in customer with a complete billing configuration (no user allowlist).
    // Payment never lifts the sending block (BILLING_SENDING_ACTIVATED and the sending suspension stay separate).
    if (!checkoutOpen()) refuse('BILLING_NOT_ACTIVATED', 'Plans are not on sale yet. Please check back soon.', 503);
    this.stripe();
    await this.setup.limit('billing-checkout:' + a.workspaceId, 10, 3600000);
    await this.requireCheckoutReady(product as BillingProduct);
    // One live subscription per product (and one company tier at a time). Switching tiers uses the Stripe portal.
    const conflict = (a.kind === 'COMPANY' ? COMPANY_PRODUCTS : [product]) as BillingProduct[];
    const alreadyMessage = a.kind === 'COMPANY' ? 'This company already has a Company plan. Use Manage billing to change or cancel it.' : 'You already have ' + plan.name + '. Use Manage billing to change or cancel it.';
    // Duplicate-payment protection: one checkout attempt per workspace at a time (a short-lived lease, not a database
    // transaction held across Stripe requests), Stripe's own subscription list consulted (a payment can complete
    // before its webhook arrives), first payments still in progress never cancelled, one open Checkout per workspace,
    // and a short session lifetime. Every step is audited as it happens, so a later refusal does not erase it.
    const lease = await this.checkoutLease(a.workspaceId);
    try {
      const live = await this.db.subscription.findFirst({ where: { workspaceId: a.workspaceId, product: { in: conflict }, status: { in: BLOCKING_STATUSES as any }, endedAt: null } });
      if (live) refuse('ALREADY_SUBSCRIBED', alreadyMessage);
      await lease.renew();
      const customer = await this.customer(a);
      // Stripe's own view of this customer's subscriptions for the conflicting products (a payment can complete
      // before its webhook arrives). L5: a subscription is matched by its price, or by the product EmailGenZ wrote
      // into its metadata, so a misconfigured price never hides an existing subscription from this check.
      const conflicting = async () => {
        await lease.renew();
        const all = await listAll<Stripe.Subscription>(after => this.stripe().subscriptions.list({ customer, status: 'all', limit: 100, ...(after ? { starting_after: after } : {}) }));
        const found: { sub: Stripe.Subscription; owned: BillingProduct }[] = [];
        for (const sub of all) {
          const items = sub.items?.data ?? [];
          const meta = (sub.metadata as any)?.product;
          const owned = (items.length === 1 ? productForPrice(idOf(items[0].price)) : null) ?? (isBillingProduct(meta) ? meta as BillingProduct : null);
          if (owned && conflict.includes(owned)) found.push({ sub, owned });
        }
        return found;
      };
      const inProgress = async (u: { sub: { id: string }; owned: BillingProduct }, reason: string): Promise<never> => {
        await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.checkout.payment_in_progress', metadata: { stripeSubscriptionId: u.sub.id, product: u.owned, reason } });
        return refuse('PAYMENT_IN_PROGRESS', PAYMENT_IN_PROGRESS_MESSAGE);
      };
      // L3: each unfinished first payment is assessed from its current Stripe state. Anything that is, or could still
      // become, a real payment blocks the new attempt; nothing is changed unless every one is provably abandoned.
      const existing = await conflicting();
      for (const u of existing) if (STRIPE_LIVE_STATUSES.includes(u.sub.status)) refuse('ALREADY_SUBSCRIBED', alreadyMessage);
      const unfinished = existing.filter(u => u.sub.status === 'incomplete');
      const cancellable: typeof unfinished = [];
      for (const u of unfinished) {
        await lease.renew();
        const d = await this.abandonedDecision(u.sub.id);
        if (d.decision === 'LIVE') refuse('ALREADY_SUBSCRIBED', alreadyMessage);
        if (d.decision === 'IN_PROGRESS') await inProgress(u, d.reason);
        if (d.decision === 'CANCEL') cancellable.push(u);
      }
      for (const u of cancellable) {
        // Re-assessed immediately before anything is changed, so a payment that began since the first read blocks.
        await lease.renew();
        const d = await this.abandonedDecision(u.sub.id);
        if (d.decision === 'LIVE') refuse('ALREADY_SUBSCRIBED', alreadyMessage);
        if (d.decision === 'IN_PROGRESS') await inProgress(u, d.reason);
        if (d.decision !== 'CANCEL') continue;
        // The invoice is voided FIRST: Stripe refuses to void an invoice with a payment under way, so a payment that
        // starts in this window stops the cancellation instead of being orphaned by it. Each step is audited as soon
        // as it has happened; both use fixed idempotency keys, so a retry repeats nothing.
        if (d.invoiceId) {
          const inv: any = await this.stripe().invoices.retrieve(d.invoiceId);
          // Cancellation goes ahead only from an invoice that is explicitly open, uncollectible or already void. Any
          // other state (paid, because a payment succeeded since the re-check; draft; anything unrecognised) means the
          // payment state changed: nothing is voided or cancelled, and the customer gets "payment in progress".
          if (!['open', 'uncollectible', 'void'].includes(inv?.status)) {
            const status = String(inv?.status ?? 'unknown').slice(0, 40);
            await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.checkout.abandoned_invoice_changed', metadata: { stripeSubscriptionId: u.sub.id, invoiceId: d.invoiceId, product: u.owned, invoiceStatus: status } });
            // Awaited here, inside the try: returning the bare promise would let the finally (lease release) run first
            // with this rejection unhandled, which Node may treat as an unhandled rejection.
            return await inProgress(u, 'INVOICE_' + status.toUpperCase());
          }
          // An uncollectible invoice can still be paid on its hosted page, so it is voided as well.
          if (inv.status === 'open' || inv.status === 'uncollectible') {
            try {
              await this.stripe().invoices.voidInvoice(d.invoiceId, {}, { idempotencyKey: 'emailgenz-abandoned-invoice-' + d.invoiceId });
            } catch (e: any) {
              await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.checkout.abandoned_void_refused', metadata: { stripeSubscriptionId: u.sub.id, invoiceId: d.invoiceId, product: u.owned, error: String(e?.code ?? e?.type ?? 'unknown').slice(0, 100) } });
              return await inProgress(u, 'INVOICE_VOID_REFUSED');
            }
            await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.checkout.abandoned_invoice_voided', metadata: { stripeSubscriptionId: u.sub.id, invoiceId: d.invoiceId, product: u.owned } });
          }
        }
        await lease.renew();
        await this.stripe().subscriptions.cancel(u.sub.id, {}, { idempotencyKey: 'emailgenz-abandoned-' + u.sub.id });
        await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.checkout.incomplete_cancelled', metadata: { stripeSubscriptionId: u.sub.id, product: u.owned, invoiceId: d.invoiceId ?? null } });
      }
      // One open Checkout per conflicting plan, so two tabs (or two company tiers) cannot both be paid: an open session
      // for the same plan is reused; an open session for a conflicting plan (the other company tier) is expired first.
      // Sessions for unrelated plans (e.g. Google while buying Domain) are left alone.
      await lease.renew();
      const open = await listAll<Stripe.Checkout.Session>(after => this.stripe().checkout.sessions.list({ customer, status: 'open', limit: 100, ...(after ? { starting_after: after } : {}) }));
      for (const s of open) {
        if ((s.metadata as any)?.workspaceId === a.workspaceId && (s.metadata as any)?.product === product && typeof s.url === 'string' && s.url.startsWith('https://checkout.stripe.com/')) return { url: s.url };
      }
      let expired = 0;
      for (const s of open) {
        const other = (s.metadata as any)?.product;
        if (isBillingProduct(other) && !conflict.includes(other as BillingProduct)) continue;
        await lease.renew();
        await this.stripe().checkout.sessions.expire(s.id);
        expired++;
        await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.checkout.session_expired', metadata: { checkoutSessionId: s.id, product: other ?? null } });
      }
      // L-1: a session expired just now may have been completing a payment (for example a 3D Secure confirmation in
      // another tab). Stripe is read again: any conflicting subscription that appeared blocks this attempt.
      if (expired) {
        const known = new Set(existing.map(u => u.sub.id));
        for (const u of await conflicting()) {
          if (STRIPE_LIVE_STATUSES.includes(u.sub.status)) refuse('ALREADY_SUBSCRIBED', alreadyMessage);
          if (u.sub.status === 'incomplete' && !known.has(u.sub.id)) await inProgress(u, 'NEW_DURING_CHECKOUT');
        }
      }
      const returnTo = base + (a.kind === 'COMPANY' ? '/#company' : '/#billing');
      const metadata = { workspaceId: a.workspaceId, product, purchasedBy: a.userId };
      // The lease is confirmed immediately before the session is created, so no other attempt can be creating one.
      await lease.renew();
      // L1: each attempt has its own idempotency key; the SDK reuses it only for its own network retries of this call.
      const session = await this.stripe().checkout.sessions.create({
        mode: 'subscription', customer, client_reference_id: a.workspaceId,
        line_items: [{ price: price!, quantity: 1 }],
        success_url: returnTo + '?checkout=success', cancel_url: returnTo + '?checkout=cancelled',
        metadata, subscription_data: { metadata }, expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_LIFETIME_SECONDS,
      }, { idempotencyKey: `emailgenz-checkout-${a.workspaceId}-${randomUUID()}` });
      if (typeof session.url !== 'string' || !session.url.startsWith('https://checkout.stripe.com/')) refuse('CHECKOUT_UNAVAILABLE', 'Checkout could not be started. Please try again.', 502);
      await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.checkout.started', metadata: { product, checkoutSessionId: session.id } });
      // Opening Checkout grants nothing: access starts only when Stripe reports a paid subscription.
      return { url: session.url };
    } finally {
      await lease.release();
    }
  }

  /** L-4: a purchase must be able to grant access. Besides the static configuration, Checkout needs this plan's
   *  Stripe price to match the approved monthly USD amount, and the webhook endpoint to exist, be enabled and receive
   *  every required event. Read-only; a passing result is reused for 5 minutes per plan, a failure is re-checked. */
  checkoutReadyUntil = new Map<BillingProduct, number>();
  private async requireCheckoutReady(product: BillingProduct) {
    if ((this.checkoutReadyUntil.get(product) ?? 0) > Date.now()) return;
    const notReady = (): never => refuse('BILLING_NOT_READY', 'Plans are not on sale yet. Please check back soon.', 503);
    const stripe = this.stripe(), plan = PLANS[product], url = appPublicUrl() + '/api/webhooks/billing/stripe';
    let price: any = null, endpoints: any[] = [];
    try {
      price = await stripe.prices.retrieve(priceId(product)!);
      endpoints = await listAll<any>(after => stripe.webhookEndpoints.list({ limit: 100, ...(after ? { starting_after: after } : {}) }) as any);
    } catch { notReady(); }
    const priceOk = price?.active && price.currency === 'usd' && price.unit_amount === plan.expectedMonthlyCents && price.recurring?.interval === 'month' && price.recurring?.interval_count === 1;
    const hook = endpoints.find((e: any) => e.url === url);
    const hookOk = hook && hook.status === 'enabled' && (hook.enabled_events?.includes('*') || STRIPE_WEBHOOK_EVENTS.every(e => hook.enabled_events?.includes(e)));
    if (!priceOk || !hookOk) notReady();
    this.checkoutReadyUntil.set(product, Date.now() + 300000);
  }

  /** Claims the per-workspace checkout lease (stored as a SendRateBucket row: count holds a random token, resetAt the
   *  expiry). A second attempt waits briefly for the first to finish, then sees its open session and reuses it. */
  private async checkoutLease(workspaceId: string) {
    const key = 'billing-checkout-lease:' + workspaceId, token = randomInt(1, 2147483647);
    const busy = () => refuse('CHECKOUT_IN_PROGRESS', 'Checkout is already being opened for this workspace. Please try again in a moment.');
    const deadline = Date.now() + checkoutTiming.leaseWaitMs;
    for (;;) {
      const claimed = await this.db.$transaction(async (tx: any) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
        const row = await tx.sendRateBucket.findUnique({ where: { key } }), now = new Date();
        if (row && row.resetAt > now) return false;
        const resetAt = new Date(now.getTime() + CHECKOUT_LEASE_MS);
        await tx.sendRateBucket.upsert({ where: { key }, create: { key, count: token, resetAt }, update: { count: token, resetAt } });
        return true;
      });
      if (claimed) break;
      if (Date.now() > deadline) busy();
      await new Promise(r => setTimeout(r, 250));
    }
    return {
      renew: async () => {
        const changed = await this.db.sendRateBucket.updateMany({ where: { key, count: token, resetAt: { gt: new Date() } }, data: { resetAt: new Date(Date.now() + CHECKOUT_LEASE_MS) } });
        if (!changed.count) busy();
      },
      release: async () => { await this.db.sendRateBucket.deleteMany({ where: { key, count: token } }).catch(() => undefined); },
    };
  }

  /** L3: whether an INCOMPLETE subscription may be cancelled. Decided from the subscription, its latest invoice, every
   *  payment on that invoice and each PaymentIntent as Stripe reports them now. Only CANCEL permits cancellation:
   *  older than the Checkout lifetime plus 60 minutes, invoice not paid, nothing paid on it, and every PaymentIntent
   *  in requires_payment_method or canceled. Processing (ACH, SEPA and other delayed methods), requires_action (3DS,
   *  bank verification), requires_confirmation, requires_capture, succeeded, or anything unrecognised blocks. */
  async abandonedDecision(subscriptionId: string, now = Date.now()): Promise<AbandonedDecision> {
    const stripe = this.stripe();
    const sub: any = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['latest_invoice'] });
    if (STRIPE_LIVE_STATUSES.includes(sub.status)) return { decision: 'LIVE', reason: 'SUBSCRIPTION_' + String(sub.status).toUpperCase() };
    if (sub.status !== 'incomplete') return { decision: 'SKIP', reason: 'SUBSCRIPTION_' + String(sub.status).toUpperCase() };
    if (typeof sub.created !== 'number' || now - sub.created * 1000 < ABANDONED_AFTER_MS) return { decision: 'IN_PROGRESS', reason: 'RECENT' };
    const invoice: any = sub.latest_invoice && typeof sub.latest_invoice === 'object' ? sub.latest_invoice : null;
    if (!invoice || typeof invoice.id !== 'string') return { decision: 'IN_PROGRESS', reason: 'INVOICE_UNKNOWN' };
    if (invoice.status === 'paid') return { decision: 'IN_PROGRESS', reason: 'INVOICE_PAID' };
    if (!['draft', 'open', 'void', 'uncollectible'].includes(invoice.status)) return { decision: 'IN_PROGRESS', reason: 'INVOICE_UNKNOWN' };
    if (typeof invoice.amount_paid === 'number' && invoice.amount_paid > 0) return { decision: 'IN_PROGRESS', reason: 'INVOICE_PARTLY_PAID' };
    const payments = await listAll<any>(after => stripe.invoicePayments.list({ invoice: invoice.id, limit: 100, ...(after ? { starting_after: after } : {}) }) as any);
    for (const p of payments) {
      if (p.status === 'paid') return { decision: 'IN_PROGRESS', reason: 'PAYMENT_PAID' };
      const intentId = idOf(p.payment?.payment_intent);
      if (p.payment?.type !== 'payment_intent' || !intentId) return { decision: 'IN_PROGRESS', reason: 'PAYMENT_UNKNOWN' };
      const intent: any = await stripe.paymentIntents.retrieve(intentId);
      if (!SETTLED_UNPAID_INTENT_STATUSES.includes(intent?.status)) return { decision: 'IN_PROGRESS', reason: 'PAYMENT_' + String(intent?.status ?? 'unknown').toUpperCase() };
    }
    return { decision: 'CANCEL', reason: 'ABANDONED', invoiceId: invoice.id };
  }

  async portal(a: BillingActor) {
    this.requireEnabled();
    if (!a.canManage) refuse('BILLING_OWNER_REQUIRED', a.kind === 'COMPANY' ? 'Only the company Owner can manage the Company plan.' : 'Only the workspace Owner can manage billing.', 403);
    const customer = await this.db.billingCustomer.findUnique({ where: { workspaceId: a.workspaceId } });
    if (!customer) refuse('NO_BILLING_ACCOUNT', 'There is nothing to manage yet. Choose a plan first.');
    const base = appPublicUrl();
    if (!base) refuse('BILLING_RETURN_URL_NOT_CONFIGURED', 'Billing is not available yet. Please try again later.', 503);
    await this.setup.limit('billing-portal:' + a.workspaceId, 30, 3600000);
    const session = await this.stripe().billingPortal.sessions.create({ customer: customer!.stripeCustomerId, return_url: base + (a.kind === 'COMPANY' ? '/#company' : '/#billing') });
    if (typeof session.url !== 'string' || !session.url.startsWith('https://billing.stripe.com/')) refuse('PORTAL_UNAVAILABLE', 'Billing management could not be opened. Please try again.', 502);
    await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.portal.opened' });
    return { url: session.url };
  }

  async invoices(a: BillingActor) {
    this.requireEnabled();
    if (!a.canView) refuse('BILLING_VIEW_NOT_ALLOWED', 'Only the Owner or an Admin can view billing.', 403);
    const customer = await this.db.billingCustomer.findUnique({ where: { workspaceId: a.workspaceId } });
    if (!customer) return { invoices: [] };
    await this.setup.limit('billing-invoices:' + a.workspaceId, 60, 3600000);
    const list = await this.stripe().invoices.list({ customer: customer.stripeCustomerId, limit: 24 });
    const https = (u: unknown) => typeof u === 'string' && u.startsWith('https://') ? u : null;
    return {
      invoices: list.data.map((i: any) => ({
        id: i.id, number: i.number ?? null, status: i.status ?? null, created: date(i.created),
        amountDue: i.amount_due ?? null, amountPaid: i.amount_paid ?? null, currency: i.currency ?? null,
        periodEnd: date(i.period_end), description: i.lines?.data?.[0]?.description ?? null,
        hostedInvoiceUrl: https(i.hosted_invoice_url), pdfUrl: https(i.invoice_pdf),
      })),
    };
  }

  /** Re-reads every subscription of this workspace's Stripe customer (repairs missed webhooks). */
  async sync(a: BillingActor) {
    this.requireEnabled();
    if (!a.canManage) refuse('BILLING_OWNER_REQUIRED', 'Only the Owner can refresh billing.', 403);
    const customer = await this.db.billingCustomer.findUnique({ where: { workspaceId: a.workspaceId } });
    if (!customer) return { synced: 0 };
    await this.setup.limit('billing-sync:' + a.workspaceId, 10, 3600000);
    const fetchedAt = new Date();
    const list = await listAll<Stripe.Subscription>(after => this.stripe().subscriptions.list({ customer: customer.stripeCustomerId, status: 'all', limit: 100, expand: ['data.latest_invoice'], ...(after ? { starting_after: after } : {}) }));
    let synced = 0;
    for (const sub of list) {
      await this.db.$transaction(async (tx: any) => { if (await this.apply(tx, sub, { actorUserId: a.userId, reason: 'manual-sync', fetchedAt })) synced++; });
    }
    return { synced };
  }

  // ---------------------------------------------------------------------------------------------
  // Webhook: signature verified, deduplicated by event id, and always applied from the subscription's current
  // state fetched from Stripe, so duplicate or out-of-order deliveries cannot move a subscription backwards.
  // ---------------------------------------------------------------------------------------------
  async webhook(raw: unknown, signature: unknown) {
    const secret = webhookSecret();
    if (!secret) refuse('BILLING_WEBHOOK_NOT_CONFIGURED', 'Billing webhook is not configured.', 503);
    if (!Buffer.isBuffer(raw) || typeof signature !== 'string' || signature.length > 2000) refuse('INVALID_SIGNATURE', 'Invalid signature.', 400);
    let event: Stripe.Event;
    try { event = verifyWebhook(raw as Buffer, signature as string, secret!); } catch { refuse('INVALID_SIGNATURE', 'Invalid signature.', 400); }
    if (await this.db.billingWebhookEvent.findUnique({ where: { id: event!.id } })) return { received: true, duplicate: true };
    const subscriptionIds = new Set<string>();
    const o: any = event!.data.object;
    switch (event!.type) {
      case 'checkout.session.completed': case 'checkout.session.async_payment_succeeded': case 'checkout.session.async_payment_failed':
        if (o.mode === 'subscription' && idOf(o.subscription)) subscriptionIds.add(idOf(o.subscription)!); break;
      case 'customer.subscription.created': case 'customer.subscription.updated': case 'customer.subscription.deleted':
      case 'customer.subscription.paused': case 'customer.subscription.resumed':
        if (idOf(o.id)) subscriptionIds.add(o.id); break;
      case 'invoice.paid': case 'invoice.payment_succeeded': case 'invoice.payment_failed': case 'invoice.payment_action_required': {
        const id = idOf(o.parent?.subscription_details?.subscription) ?? idOf(o.subscription);
        if (id) subscriptionIds.add(id); break;
      }
      default: break;
    }
    const subs: { sub: Stripe.Subscription; fetchedAt: Date }[] = [];
    for (const id of subscriptionIds) { const fetchedAt = new Date(); subs.push({ sub: await this.stripe().subscriptions.retrieve(id, { expand: ['latest_invoice'] }), fetchedAt }); }
    try {
      await this.db.$transaction(async (tx: any) => {
        await tx.billingWebhookEvent.create({ data: { id: event!.id, eventType: event!.type } });
        for (const { sub, fetchedAt } of subs) await this.apply(tx, sub, { stripeEventId: event!.id, reason: event!.type, fetchedAt });
      });
    } catch (e: any) {
      // Only a concurrent delivery of this same event is a duplicate. Any other conflict is an error, so Stripe retries.
      if (e?.code === 'P2002' && await this.db.billingWebhookEvent.findUnique({ where: { id: event!.id } })) return { received: true, duplicate: true };
      throw e;
    }
    return { received: true };
  }

  /** Writes one Stripe subscription. Returns false (and records why) when it cannot grant anything. */
  async apply(tx: any, sub: Stripe.Subscription, ctx: { stripeEventId?: string; actorUserId?: string; reason: string; fetchedAt?: Date }) {
    // One writer per Stripe subscription at a time; a state read from Stripe before the stored one is never written over it.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'billing-sub:' + sub.id}))`;
    const fetchedAt = ctx.fetchedAt ?? new Date();
    const customerId = idOf(sub.customer);
    const owner = customerId ? await tx.billingCustomer.findUnique({ where: { stripeCustomerId: customerId }, include: { workspace: { select: { kind: true } } } }) : null;
    const note = (action: string, metadata: any, workspaceId: string | null = owner?.workspaceId ?? null) => this.audit(tx, { workspaceId, actorUserId: ctx.actorUserId, action, stripeEventId: ctx.stripeEventId, metadata: { stripeSubscriptionId: sub.id, ...metadata } });
    if (!owner) { await note('billing.subscription.ignored', { reason: 'UNKNOWN_CUSTOMER' }); return false; }
    const previous = await tx.subscription.findUnique({ where: { billingSubscriptionId: sub.id } });
    if (previous && previous.workspaceId !== owner.workspaceId) { await note('billing.subscription.ignored', { reason: 'WORKSPACE_MISMATCH' }); return false; }
    if (previous?.syncedAt && previous.syncedAt.getTime() > fetchedAt.getTime()) { await note('billing.subscription.ignored', { reason: 'STALE_STATE' }); return false; }
    // A subscription that can no longer be honoured grants nothing: an existing row stops counting as paid
    // immediately (it is never left with its old paid state), and the refusal is recorded.
    const refuseAndRevoke = async (metadata: any) => {
      await note('billing.subscription.ignored', metadata);
      if (previous && !previous.endedAt) {
        await tx.subscription.update({ where: { id: previous.id }, data: { status: mapStatus(sub.status), providerStatus: sub.status, endedAt: new Date(), syncedAt: fetchedAt } });
        await this.audit(tx, { workspaceId: owner.workspaceId, actorUserId: ctx.actorUserId, action: 'billing.subscription.revoked', stripeEventId: ctx.stripeEventId, subscriptionId: previous.id, metadata: { stripeSubscriptionId: sub.id, from: previous.status, product: previous.product, ...metadata } });
      }
      return false;
    };
    const metaWorkspace = (sub.metadata as any)?.workspaceId;
    if (metaWorkspace && metaWorkspace !== owner.workspaceId) return refuseAndRevoke({ reason: 'WORKSPACE_MISMATCH' });
    const items = sub.items?.data ?? [];
    const priceIds = items.map((i: any) => idOf(i.price)).filter(Boolean);
    const product = items.length === 1 ? productForPrice(priceIds[0]) : null;
    if (!product) return refuseAndRevoke({ reason: items.length === 1 ? 'UNKNOWN_PRICE' : 'UNEXPECTED_ITEMS', priceIds });
    if (PLANS[product].unavailable) return refuseAndRevoke({ reason: 'PLAN_NOT_AVAILABLE', product });
    const company = owner.workspace.kind === 'COMPANY';
    if (PLANS[product].company !== company) return refuseAndRevoke({ reason: 'PLAN_NOT_FOR_WORKSPACE', product });
    const item: any = items[0];
    const status = mapStatus(sub.status);
    const latestInvoice: any = sub.latest_invoice && typeof sub.latest_invoice === 'object' ? sub.latest_invoice : null;
    const purchasedBy = typeof (sub.metadata as any)?.purchasedBy === 'string' ? (sub.metadata as any).purchasedBy : null;
    const data = {
      workspaceId: owner.workspaceId, billingCustomerId: customerId, product, stripePriceId: priceIds[0], status, providerStatus: sub.status,
      currentPeriodStart: date(item.current_period_start ?? (sub as any).current_period_start),
      currentPeriodEnd: date(item.current_period_end ?? (sub as any).current_period_end),
      cancelAtPeriodEnd: !!sub.cancel_at_period_end || !!sub.cancel_at, cancelAt: date(sub.cancel_at), canceledAt: date(sub.canceled_at), endedAt: date(sub.ended_at),
      latestInvoiceStatus: typeof latestInvoice?.status === 'string' ? latestInvoice.status : null,
      syncedAt: fetchedAt, livemode: sub.livemode === true,
    };
    const row = previous
      ? await tx.subscription.update({ where: { id: previous.id }, data })
      : await tx.subscription.create({ data: { ...data, billingSubscriptionId: sub.id, purchasedByUserId: purchasedBy } });
    const changed = !previous || ['status', 'product', 'currentPeriodEnd', 'cancelAtPeriodEnd', 'endedAt', 'latestInvoiceStatus'].some(k => String((previous as any)[k] ?? '') !== String((row as any)[k] ?? ''));
    if (changed) await this.audit(tx, { workspaceId: owner.workspaceId, actorUserId: ctx.actorUserId, action: previous ? 'billing.subscription.updated' : 'billing.subscription.created', stripeEventId: ctx.stripeEventId, subscriptionId: row.id, metadata: { product, from: previous?.status ?? null, to: status, providerStatus: sub.status, currentPeriodEnd: data.currentPeriodEnd, cancelAtPeriodEnd: data.cancelAtPeriodEnd, latestInvoiceStatus: data.latestInvoiceStatus, reason: ctx.reason } });
    if (company) await this.activateCompanyPurchase(tx, owner.workspaceId, sub.id, ctx);
    return true;
  }

  // ---------------------------------------------------------------------------------------------
  // Company & Team purchase journey. A company bought before it exists is a COMPANY workspace with no members and a
  // PENDING CompanyPurchase. The purchaser becomes its Owner exactly once, inside the transaction that writes a
  // Stripe-verified subscription state (webhook or Refresh), and only when ALL of these hold:
  //   - a Company plan of this workspace is paid (ACTIVE/TRIALING within its period);
  //   - that subscription was bought by the purchaser (purchasedBy written by our own Checkout);
  //   - a test-mode subscription counts only while billing runs in Stripe test mode, never with a live key
  //     (entitlements.ts testPurchaseHonoured).
  // Duplicate or concurrent webhooks cannot add a second Owner: the PENDING -> ACTIVATED change is a guarded update.
  // ---------------------------------------------------------------------------------------------
  private async activateCompanyPurchase(tx: any, workspaceId: string, stripeSubscriptionId: string, ctx: { stripeEventId?: string; actorUserId?: string }) {
    const purchase = await tx.companyPurchase.findUnique({ where: { workspaceId } });
    if (!purchase || purchase.status !== 'PENDING') return;
    const rows = await tx.subscription.findMany({ where: { workspaceId, product: { in: COMPANY_PRODUCTS as BillingProduct[] } } });
    const paid = rows.filter((r: any) => isPaid(r));
    const valid = paid.filter((r: any) => r.purchasedByUserId === purchase.purchaserUserId && (r.livemode || testPurchaseHonoured()));
    if (!valid.length) {
      if (paid.length) await this.audit(tx, { workspaceId, actorUserId: ctx.actorUserId, action: 'company.purchase.not_activated', stripeEventId: ctx.stripeEventId, metadata: { stripeSubscriptionId, reason: paid.some((r: any) => r.purchasedByUserId !== purchase.purchaserUserId) ? 'PURCHASER_MISMATCH' : 'TEST_MODE_NOT_ALLOWED' } });
      return;
    }
    const claimed = await tx.companyPurchase.updateMany({ where: { id: purchase.id, status: 'PENDING' }, data: { status: 'ACTIVATED', activatedAt: new Date() } });
    if (claimed.count !== 1) return;
    await tx.membership.upsert({ where: { workspaceId_userId: { workspaceId, userId: purchase.purchaserUserId } }, create: { workspaceId, userId: purchase.purchaserUserId, role: 'OWNER' }, update: { role: 'OWNER', status: 'ACTIVE' } });
    await tx.auditEvent.create({ data: { workspaceId, actorUserId: purchase.purchaserUserId, action: 'company.created', metadata: { via: 'purchase', product: valid[0].product, stripeSubscriptionId: valid[0].billingSubscriptionId } } });
    await this.audit(tx, { workspaceId, actorUserId: ctx.actorUserId, action: 'company.purchase.activated', stripeEventId: ctx.stripeEventId, subscriptionId: valid[0].id, metadata: { ownerUserId: purchase.purchaserUserId, product: valid[0].product } });
  }

  /** Checks made before a pending company is created for a purchase, so nobody who cannot buy leaves one behind.
   *  Checkout repeats every check. Returns the chosen Company product. */
  async purchaseGate(userId: string, product: unknown): Promise<BillingProduct> {
    requireModule();
    this.requireEnabled();
    if (!isBillingProduct(product) || !(COMPANY_PRODUCTS as readonly string[]).includes(product as string)) refuse('PLAN_INVALID', 'Choose Company Standard or Company Unlimited.', 400);
    if (!priceId(product as BillingProduct) || !appPublicUrl() || !webhookSecret()) refuse('BILLING_NOT_CONFIGURED', 'Billing is not available yet. Please try again later.', 503);
    if (!checkoutOpen()) refuse('BILLING_NOT_ACTIVATED', 'Plans are not on sale yet. Please check back soon.', 503);
    await this.setup.limit('company-purchase:' + userId, 10, 3600000);
    return product as BillingProduct;
  }

  // ---------------------------------------------------------------------------------------------
  // Staff readiness: read-only. Nothing is created or changed in Stripe or Resend.
  // ---------------------------------------------------------------------------------------------
  async readiness() {
    const blockers: string[] = [];
    const mode = stripeKeyMode();
    let stripe: Stripe | null = null;
    try { stripe = this.stripe(); } catch { /* reported below */ }
    if (mode === 'MISSING') blockers.push('STRIPE_SECRET_KEY is not set.');
    if (mode === 'INVALID') blockers.push('STRIPE_SECRET_KEY is not a valid Stripe secret or restricted key.');
    if (mode === 'LIVE' && !liveModeAllowed()) blockers.push('A live Stripe key is configured but live mode is not approved; billing stays off.');
    if (!webhookSecret()) blockers.push('STRIPE_WEBHOOK_SECRET is not set.');
    if (!appPublicUrl()) blockers.push('APP_PUBLIC_URL is not a valid public HTTPS origin.');
    const prices = [] as any[];
    for (const p of BILLING_PRODUCTS) {
      const plan = PLANS[p], id = priceId(p);
      const row: any = { product: p, env: plan.priceEnv, configured: !!id, expectedCents: plan.expectedMonthlyCents, launchesLater: !!plan.unavailable };
      if (id && stripe) {
        try {
          const price: any = await stripe.prices.retrieve(id);
          Object.assign(row, { found: true, active: price.active, currency: price.currency, amount: price.unit_amount, interval: price.recurring?.interval ?? null, intervalCount: price.recurring?.interval_count ?? null, livemode: price.livemode });
          row.matches = price.active && price.currency === 'usd' && price.unit_amount === plan.expectedMonthlyCents && price.recurring?.interval === 'month' && price.recurring?.interval_count === 1;
        } catch { row.found = false; row.matches = false; }
      } else row.matches = false;
      if (!row.matches && !plan.unavailable) blockers.push(`${plan.priceEnv} is not a matching monthly USD price of ${(plan.expectedMonthlyCents / 100).toFixed(2)}.`);
      prices.push(row);
    }
    let webhook: any = { expectedUrl: appPublicUrl() ? appPublicUrl() + '/api/webhooks/billing/stripe' : null, found: false };
    let portal: any = { configured: false };
    if (stripe) {
      try {
        const endpoints = await listAll<any>(after => stripe.webhookEndpoints.list({ limit: 100, ...(after ? { starting_after: after } : {}) }) as any);
        const hit: any = endpoints.find((e: any) => e.url === webhook.expectedUrl);
        if (hit) webhook = { ...webhook, found: true, enabled: hit.status === 'enabled', missingEvents: hit.enabled_events.includes('*') ? [] : STRIPE_WEBHOOK_EVENTS.filter(e => !hit.enabled_events.includes(e)) };
      } catch { webhook.error = 'UNAVAILABLE'; }
      try { portal.configured = (await stripe.billingPortal.configurations.list({ limit: 10, active: true })).data.length > 0; } catch { portal.error = 'UNAVAILABLE'; }
    }
    if (!webhook.found) blockers.push('No Stripe webhook endpoint points at ' + (webhook.expectedUrl ?? 'the configured public URL') + '.');
    else if (!webhook.enabled || webhook.missingEvents?.length) blockers.push('The Stripe webhook endpoint is disabled or missing events.');
    if (!portal.configured) blockers.push('The Stripe customer portal is not configured.');
    // Resend (Domain Sending): the existing campaign account, read only.
    let capacity: any = { state: 'UNVERIFIED', configuredCapacity: null, domainsInAccount: null, available: null };
    if (managedOnboardingEnabled()) { try { capacity = await domainCapacity(this.setup.onboarding.provider, () => this.setup.onboarding.pauseProvider(), this.db); } catch { /* unverified */ } }
    if (capacity.state === 'UNVERIFIED') blockers.push('Resend domain capacity could not be verified (set RESEND_DOMAIN_CAPACITY to the confirmed tier limit; the domain count must be readable).');
    if (capacity.state === 'FULL') blockers.push('The Resend campaign account has no free domain slots; new customer domains are refused.');
    const caps = { DOMAIN: sendingCaps('DOMAIN'), MANAGED: sendingCaps('MANAGED'), COMPANY: sendingCaps('COMPANY') };
    if (!caps.DOMAIN.configured) blockers.push('Domain Sending caps (DOMAIN_DAILY_SEND_LIMIT, DOMAIN_MONTHLY_SEND_LIMIT) are not set; Domain plans cannot send.');
    if (!caps.COMPANY.configured) blockers.push('Company caps (COMPANY_DAILY_SEND_LIMIT, COMPANY_MONTHLY_SEND_LIMIT) are not set; Company plans cannot send.');
    const platform = await this.db.platformSendingControl.findUnique({ where: { id: 'global' } });
    const enforcement = enforcementState();
    if (enforcement.overrideRefused) blockers.push('BILLING_ENFORCEMENT=off is set in production; it is ignored and enforcement stays on. Remove it.');
    const managedEnabled = process.env.MANAGED_SENDING_ENABLED === 'true';
    if (managedEnabled) blockers.push('MANAGED_SENDING_ENABLED is true, but Managed Sending is not built yet (PR3). Set it to false.');
    return {
      ready: blockers.length === 0, blockers,
      stripe: { mode, liveModeAllowed: liveModeAllowed(), billingEnabled: billingEnabled(), webhookSecretConfigured: !!webhookSecret(), prices, webhook, portal },
      resend: { onboardingEnabled: managedOnboardingEnabled(), capacity },
      caps, managedSending: { enabled: managedEnabled },
      safety: { campaignSendingSuspended: process.env.CAMPAIGN_SENDING_SUSPENDED === 'true', platformSuspended: !!platform?.suspended, enforcement },
      activation: activationState(),
      checkoutOpen: checkoutOpen(),
    };
  }

  /** H1: the explicit check to run before BILLING_SENDING_ACTIVATED is turned on. Read-only (nothing is created in
   *  Stripe or Resend). readyToActivate is true only when the static configuration is complete AND every live
   *  readiness check passes (Stripe prices, webhook, portal, Resend capacity, caps, safety settings). */
  async activationCheck() {
    const config = activationConfig();
    const readiness = await this.readiness();
    const checks = [
      ...config.checks,
      ...(readiness.blockers.length ? readiness.blockers.map(b => ({ name: b, ok: false })) : [{ name: 'Stripe prices, webhook endpoint, customer portal and Resend capacity verified', ok: true }]),
    ];
    const readyToActivate = config.complete && readiness.ready;
    return {
      readyToActivate,
      activation: readiness.activation,
      checks,
      consequence: readiness.activation.activated
        ? (readyToActivate ? 'Billed sending is active: each campaign send needs a paid, applicable plan.' : 'Billed sending is switched on but not ready: every campaign send is refused (BILLING_ACTIVATION_INCOMPLETE or failing live checks).')
        : 'Billed sending is not activated: every campaign send is refused (BILLING_NOT_ACTIVATED), whatever subscriptions exist.' + (readiness.checkoutOpen ? ' Plans are on sale to every signed-in customer; paying does not lift the block.' : ''),
      safety: readiness.safety,
    };
  }

  /** Staff view of one workspace's billing (no payment details). */
  async staffWorkspace(workspaceId: string) {
    const [subs, audit, ent, customer] = await Promise.all([
      this.db.subscription.findMany({ where: { workspaceId, product: { not: null } }, orderBy: { createdAt: 'desc' } }),
      this.db.billingAuditEvent.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, take: 100 }),
      this.entitlements(workspaceId),
      this.db.billingCustomer.findUnique({ where: { workspaceId } }),
    ]);
    return { workspaceId, stripeCustomerId: customer?.stripeCustomerId ?? null, subscriptions: subs, entitlements: this.entitlementView(ent), audit };
  }
}
