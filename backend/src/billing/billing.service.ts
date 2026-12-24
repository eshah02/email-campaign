import { HttpException, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomInt, randomUUID } from 'node:crypto';
import { Database } from '../database';
import { SendingSetupService } from '../sending/sending-setup.service';
import { managedOnboardingEnabled } from '../sending/managed-provider';
import { BILLING_PRODUCTS, COMPANY_PRODUCTS, INDIVIDUAL_PRODUCTS, METHOD_NAMES, PLANS, SENDING_METHODS, isBillingProduct, managedSendingEnabled, managedSendingConfigured, planUnavailable, priceId, productForPrice, sendingCaps, type BillingProduct } from './catalog';
import { calculateEntitlements, enforcementState, isPaid, testPurchaseHonoured, workspaceSubscriptions, type BillingEntitlements } from './entitlements';
import { PADDLE_ID, PADDLE_WEBHOOK_EVENTS, PaddleError, WEBHOOK_PATH, appPublicUrl, billingEnabled, billingMode, clientToken, createPaddle, listAll, liveModeAllowed, paddleEnvironment, usableMode, verifyPaddleSignature, webhookSecret, type PaddleApi } from './provider';
import { domainCapacity } from './domain-capacity';
import { activationConfig, activationState, checkoutOpen } from './activation';
import { requireModule } from '../company/company-access';
import { LEGAL_VERSION, requireLegalAcceptance } from '../legal/legal';

export type BillingActor = { userId: string; workspaceId: string; kind: 'INDIVIDUAL' | 'COMPANY'; role: string; canView: boolean; canManage: boolean };

/** Paddle subscription statuses mapped to the stored enum. Only ACTIVE and TRIALING are paid. */
export function mapStatus(s: string): 'ACTIVE' | 'TRIALING' | 'PAST_DUE' | 'CANCELED' | 'UNPAID' | 'INCOMPLETE' {
  switch (s) {
    case 'active': return 'ACTIVE';
    case 'trialing': return 'TRIALING';
    case 'past_due': return 'PAST_DUE';
    case 'paused': return 'UNPAID';
    case 'canceled': return 'CANCELED';
    default: return 'INCOMPLETE';
  }
}
/** Stored statuses that block buying the same plan again. */
const BLOCKING_STATUSES = ['ACTIVE', 'TRIALING', 'PAST_DUE', 'UNPAID'];
/** Transaction statuses on which a payment has been, or is being, taken. */
const PAID_TRANSACTION_STATUSES = ['paid', 'completed', 'billed', 'past_due'];
/** One checkout attempt per workspace at a time (see checkoutLease). */
const CHECKOUT_LEASE_MS = 180000;
/** How long a second attempt waits for the first before CHECKOUT_IN_PROGRESS (tests shorten it). */
export const checkoutTiming = { leaseWaitMs: 25000 };
/** Notification processing: retried with backoff, then marked failed and shown in the staff readiness check. */
export const NOTIFICATION_MAX_ATTEMPTS = 12;
export const notificationBackoffMs = (attempts: number) => Math.min(30000 * 2 ** Math.max(0, attempts - 1), 3600000);
const iso = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v) : null;
const refuse = (code: string, message: string, status = 409): never => { throw new HttpException({ code, message }, status); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_READY = 'Plans are not on sale yet. Please check back soon.';
const PAYMENT_IN_PROGRESS_MESSAGE = 'A payment for this plan is already being processed. Wait for it to finish (it usually takes a minute) before starting a new checkout.';
const cents = (v: unknown): number | null => typeof v === 'string' && /^\d{1,12}$/.test(v) ? Number(v) : typeof v === 'number' && Number.isInteger(v) ? v : null;
/** Upgrades are charged now (prorated); downgrades take effect now and the difference is credited on the next bill. */
const RANK: Record<BillingProduct, number> = { GOOGLE: 1, DOMAIN: 2, MANAGED: 3, COMPANY_STANDARD: 1, COMPANY_UNLIMITED: 2 };
/** Plan changes allowed within the same family (Google ↔ Domain ↔ Managed, Company Standard ↔ Company Unlimited). Managed
 *  is offered only while it is on sale (planUnavailable). */
const CHANGE_FAMILY: Partial<Record<BillingProduct, BillingProduct[]>> = { GOOGLE: ['DOMAIN', 'MANAGED'], DOMAIN: ['GOOGLE', 'MANAGED'], MANAGED: ['GOOGLE', 'DOMAIN'], COMPANY_STANDARD: ['COMPANY_UNLIMITED'], COMPANY_UNLIMITED: ['COMPANY_STANDARD'] };

/** Owner of a Paddle subscription, resolved from the trusted BillingCheckout record (never from custom_data alone). */
type CheckoutRow = { id: string; workspaceId: string; purchaserUserId: string; product: string; customerId: string; transactionId: string; subscriptionId: string | null; environment: string };

@Injectable()
export class BillingService implements OnModuleInit, OnModuleDestroy {
  /** Replaceable in tests; created from the environment on first use. */
  paddleClient: PaddleApi | null | undefined;
  /** The most recent notification run (tests await it). */
  lastRun: Promise<number> = Promise.resolve(0);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private priceCache: { at: number; prices: Map<BillingProduct, any> } | null = null;
  constructor(readonly db: Database, readonly setup: SendingSetupService) {}

  onModuleInit() { this.timer = setInterval(() => { this.kick(); }, 5000); this.timer.unref(); }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  paddle(): PaddleApi {
    if (this.paddleClient === undefined) this.paddleClient = createPaddle();
    if (!this.paddleClient) refuse('BILLING_NOT_CONFIGURED', 'Billing is not available yet. Please try again later.', 503);
    return this.paddleClient!;
  }
  /** Environment of the configured Paddle account: production only when live mode is approved. */
  environment(): 'sandbox' | 'production' { return usableMode() === 'LIVE' ? 'production' : 'sandbox'; }
  private requireEnabled() { if (!billingEnabled()) refuse('BILLING_DISABLED', 'Billing is not available yet. Please try again later.', 503); }
  /** Paddle errors become a neutral 503 for the customer; refusals of our own pass through unchanged. */
  private async provider<T>(call: () => Promise<T>): Promise<T> {
    try { return await call(); } catch (e) {
      if (e instanceof HttpException) throw e;
      return refuse('BILLING_PROVIDER_UNAVAILABLE', 'Billing could not be reached right now. Please try again shortly.', 503);
    }
  }

  async audit(db: any, data: { workspaceId?: string | null; actorUserId?: string | null; action: string; providerEventId?: string | null; subscriptionId?: string | null; metadata?: any }) {
    await db.billingAuditEvent.create({ data: { workspaceId: data.workspaceId ?? null, actorUserId: data.actorUserId ?? null, action: data.action, providerEventId: data.providerEventId ?? null, subscriptionId: data.subscriptionId ?? null, metadata: data.metadata ?? undefined } });
  }

  // ---------------------------------------------------------------------------------------------
  // Read models
  // ---------------------------------------------------------------------------------------------
  private async prices(): Promise<Map<BillingProduct, any>> {
    if (this.priceCache && Date.now() - this.priceCache.at < 600000) return this.priceCache.prices;
    const map = new Map<BillingProduct, any>();
    let api: PaddleApi | null = null;
    try { api = this.paddle(); } catch { /* not configured: amounts unavailable */ }
    if (api) for (const p of BILLING_PRODUCTS) {
      const id = priceId(p);
      if (!id) continue;
      try { map.set(p, await api.request('GET', '/prices/' + id)); } catch { /* shown as unavailable */ }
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
        const amount = price?.status === 'active' ? cents(price?.unit_price?.amount) : null;
        return {
          product, name: plan.name, summary: plan.summary, company: plan.company,
          includes: plan.includes.map(m => METHOD_NAMES[m]), bonus: plan.bonus.map(m => METHOD_NAMES[m]),
          memberLimit: plan.company ? plan.memberLimit ?? null : undefined,
          amount, currency: amount === null ? null : String(price.unit_price.currency_code).toLowerCase(),
          interval: amount === null ? null : price?.billing_cycle?.interval ?? null,
          // On sale to every signed-in customer once billing is configured (activation.ts checkoutOpen). Buying never
          // lifts the sending block: sends still need BILLING_SENDING_ACTIVATED and the sending suspension lifted.
          available: !planUnavailable(product) && !!priceId(product) && checkoutOpen(),
          comingSoon: planUnavailable(product),
          // The approved list price (catalog.ts), shown before a price is read from Paddle. It never opens checkout.
          listAmount: planUnavailable(product) ? null : plan.expectedMonthlyCents, listCurrency: 'usd', listInterval: 'month',
        };
      }),
    };
  }

  /** Public: what Paddle.js needs in the browser. The client token is public by design; nothing is shown until
   *  checkout is open, and never the API key or webhook secret. */
  clientConfig() {
    const open = checkoutOpen();
    return { available: open, environment: open ? this.environment() : null, clientToken: open ? clientToken() : null };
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

  private paddleRows(workspaceId: string) {
    return this.db.subscription.findMany({ where: { workspaceId, provider: 'PADDLE', product: { not: null } }, orderBy: { createdAt: 'desc' } });
  }

  async summary(a: BillingActor) {
    if (!a.canView) refuse('BILLING_VIEW_NOT_ALLOWED', 'Only the Owner or an Admin can view billing.', 403);
    const [subs, ent] = await Promise.all([this.paddleRows(a.workspaceId), this.entitlements(a.workspaceId)]);
    const enforcement = enforcementState();
    return {
      billingEnabled: billingEnabled(),
      enforcement: { enforced: enforcement.enforced, overrideRefused: enforcement.overrideRefused },
      canManage: a.canManage, workspaceKind: a.kind, hasBillingAccount: subs.length > 0,
      onSale: checkoutOpen(),
      purchasable: (a.kind === 'COMPANY' ? COMPANY_PRODUCTS : INDIVIDUAL_PRODUCTS).filter(p => !planUnavailable(p)),
      subscriptions: subs.map((s: any) => {
        const plan = PLANS[s.product as BillingProduct];
        const live = !s.endedAt && s.status !== 'CANCELED';
        return {
          id: s.id, product: s.product, name: plan?.name ?? s.product, status: s.status,
          currentPeriodEnd: s.currentPeriodEnd, nextBilledAt: s.nextBilledAt, cancelAtPeriodEnd: s.cancelAtPeriodEnd, cancelAt: s.cancelAt, canceledAt: s.canceledAt, endedAt: s.endedAt,
          latestInvoiceStatus: s.latestInvoiceStatus,
          includes: [...plan.includes, ...plan.bonus].map(m => METHOD_NAMES[m]),
          // Counted only when it grants access (a sandbox subscription never does once production is configured).
          paid: ent.products[s.product as BillingProduct]?.subscriptionIds.includes(s.id) ?? false,
          // What the Owner may do from EmailGenZ (Paddle's portal covers payment methods and receipts).
          actions: !a.canManage || !live ? [] : [
            ...(s.cancelAtPeriodEnd ? ['RESUME'] : ['CANCEL']),
            ...(s.status === 'ACTIVE' && !s.cancelAtPeriodEnd ? (CHANGE_FAMILY[s.product as BillingProduct] ?? []).filter(p => !planUnavailable(p)).map(p => 'CHANGE_TO_' + p) : []),
          ],
        };
      }),
      entitlements: this.entitlementView(ent),
      caps: { DOMAIN: sendingCaps('DOMAIN'), MANAGED: sendingCaps('MANAGED'), COMPANY: sendingCaps('COMPANY') },
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Customers and checkout
  // ---------------------------------------------------------------------------------------------
  /** The Paddle customer of a user in the current Paddle environment. Paddle customers are unique per email: an
   *  existing one (for example created by an earlier attempt) is found and reused, never duplicated. */
  async customer(userId: string): Promise<string> {
    const environment = this.environment();
    const existing = await this.db.paddleCustomer.findUnique({ where: { userId_environment: { userId, environment } } });
    if (existing) return existing.paddleCustomerId;
    const user = await this.db.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, displayName: true } });
    const api = this.paddle();
    let id: string | null = null;
    try {
      const created: any = await api.request('POST', '/customers', { email: user.email, ...(user.displayName ? { name: user.displayName.slice(0, 100) } : {}) });
      id = created?.id ?? null;
    } catch (e) {
      if (!(e instanceof PaddleError) || e.status !== 409) throw e;
      const found: any = await api.request('GET', '/customers?email=' + encodeURIComponent(user.email));
      id = (found?.data ?? []).find((c: any) => String(c?.email).toLowerCase() === user.email.toLowerCase())?.id ?? null;
    }
    if (typeof id !== 'string' || !PADDLE_ID.customer.test(id)) refuse('BILLING_PROVIDER_UNAVAILABLE', 'Billing could not be reached right now. Please try again shortly.', 503);
    try {
      await this.db.paddleCustomer.create({ data: { userId, environment, paddleCustomerId: id! } });
    } catch (e: any) {
      if (e?.code !== 'P2002') throw e;
      const row = await this.db.paddleCustomer.findUnique({ where: { userId_environment: { userId, environment } } });
      if (row) return row.paddleCustomerId;
      throw e;
    }
    await this.audit(this.db, { actorUserId: userId, action: 'billing.customer.created', metadata: { paddleCustomerId: id, environment } });
    return id!;
  }

  async checkout(a: BillingActor, raw: unknown) {
    this.requireEnabled();
    if (!a.canManage) refuse('BILLING_OWNER_REQUIRED', a.kind === 'COMPANY' ? 'Only the company Owner can buy or cancel the Company plan.' : 'Only the workspace Owner can buy or cancel plans.', 403);
    const product = (raw as any)?.product;
    if (!isBillingProduct(product)) refuse('PLAN_INVALID', 'Choose a plan.', 400);
    const plan = PLANS[product as BillingProduct];
    if (planUnavailable(product as BillingProduct)) refuse('PLAN_NOT_AVAILABLE', plan.name + ' is not available yet.', 409);
    const allowed = a.kind === 'COMPANY' ? COMPANY_PRODUCTS : INDIVIDUAL_PRODUCTS;
    if (!allowed.includes(product)) refuse('PLAN_NOT_FOR_WORKSPACE', a.kind === 'COMPANY' ? 'Company workspaces use Company Standard or Company Unlimited.' : 'Company plans are bought from inside a company workspace.', 409);
    const price = priceId(product);
    if (!price) refuse('PLAN_PRICE_NOT_CONFIGURED', 'This plan is not available yet. Please try again later.', 503);
    // Public checkout: open to every signed-in customer with a complete billing configuration (no user allowlist).
    // Payment never lifts the sending block (BILLING_SENDING_ACTIVATED and the sending suspension stay separate).
    if (!checkoutOpen()) refuse('BILLING_NOT_ACTIVATED', NOT_READY, 503);
    // The buyer accepts the current Terms, Refund & Cancellation and Acceptable Use policies at checkout.
    requireLegalAcceptance(raw);
    const api = this.paddle();
    await this.setup.limit('billing-checkout:' + a.workspaceId, 10, 3600000);
    await this.requireCheckoutReady(product as BillingProduct);
    await this.recordLegal(a.userId);
    // One live subscription per product (and one company tier at a time). Switching tiers is a plan change.
    const conflict = (a.kind === 'COMPANY' ? COMPANY_PRODUCTS : [product]) as BillingProduct[];
    const alreadyMessage = a.kind === 'COMPANY' ? 'This company already has a Company plan. Use Change plan or Manage billing.' : 'You already have ' + plan.name + '. Use Manage billing to change or cancel it.';
    // Duplicate-payment protection: one attempt per workspace at a time (a short DB lease, not a transaction held
    // across Paddle requests); the stored state, Paddle's own subscription list and every earlier open checkout of this
    // workspace are consulted; an earlier checkout that is still unpaid is cancelled at Paddle before a new one is made,
    // and one that was paid in the meantime blocks the attempt. Each step is audited as it happens.
    const lease = await this.checkoutLease(a.workspaceId);
    try {
      // Only this Paddle environment counts: sandbox rows left after going live never block a real purchase.
      const live = await this.db.subscription.findFirst({ where: { workspaceId: a.workspaceId, provider: 'PADDLE', livemode: this.environment() === 'production', product: { in: conflict }, status: { in: BLOCKING_STATUSES as any }, endedAt: null } });
      if (live) refuse('ALREADY_SUBSCRIBED', alreadyMessage);
      await lease.renew();
      const customer = await this.provider(() => this.customer(a.userId));
      // Paddle's own view (a payment can complete before its notification arrives).
      await lease.renew();
      const subs = await this.provider(() => listAll<any>(api, `/subscriptions?customer_id=${customer}&status=active,trialing,past_due,paused&per_page=200`));
      for (const sub of subs) {
        const owned = this.ownedProduct(sub);
        if (sub?.custom_data?.workspaceId === a.workspaceId && owned && conflict.includes(owned)) {
          await this.syncSubscription(sub.id, { actorUserId: a.userId, reason: 'checkout-precheck' }).catch(() => undefined);
          refuse('ALREADY_SUBSCRIBED', alreadyMessage);
        }
      }
      // Earlier checkouts of this workspace that are still open.
      const open = await this.db.billingCheckout.findMany({ where: { workspaceId: a.workspaceId, status: 'OPEN', environment: this.environment(), product: { in: conflict } } });
      for (const c of open) {
        await lease.renew();
        const txn: any = await this.provider(() => api.request('GET', '/transactions/' + c.transactionId));
        const inProgress = async (metadata: any): Promise<never> => {
          await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.checkout.payment_in_progress', metadata: { transactionId: c.transactionId, product: c.product, ...metadata } });
          return refuse('PAYMENT_IN_PROGRESS', PAYMENT_IN_PROGRESS_MESSAGE);
        };
        if (PAID_TRANSACTION_STATUSES.includes(txn?.status)) {
          if (txn.subscription_id) await this.syncSubscription(txn.subscription_id, { actorUserId: a.userId, reason: 'checkout-precheck' }).catch(() => undefined);
          await inProgress({ transactionStatus: String(txn.status).slice(0, 40) });
        }
        if (txn?.status === 'draft' || txn?.status === 'ready') {
          // Paddle refuses to cancel a transaction that is being paid: then nothing new is created.
          let cancelled = true;
          try { await api.request('PATCH', '/transactions/' + c.transactionId, { status: 'canceled' }); } catch { cancelled = false; }
          if (!cancelled) await inProgress({ reason: 'CANCEL_REFUSED' });
        } else if (txn?.status !== 'canceled') await inProgress({ transactionStatus: String(txn?.status ?? 'unknown').slice(0, 40) });
        await this.db.billingCheckout.update({ where: { id: c.id }, data: { status: 'CANCELED' } });
        await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.checkout.superseded', metadata: { transactionId: c.transactionId, product: c.product } });
      }
      // The lease is confirmed immediately before the transaction is created, so no other attempt can be creating one.
      await lease.renew();
      const checkoutId = randomUUID();
      const txn: any = await this.provider(() => api.request('POST', '/transactions', {
        items: [{ price_id: price, quantity: 1 }], customer_id: customer, collection_mode: 'automatic',
        custom_data: { checkoutId, workspaceId: a.workspaceId, product, purchasedBy: a.userId },
      }));
      if (typeof txn?.id !== 'string' || !PADDLE_ID.transaction.test(txn.id) || !['draft', 'ready'].includes(txn.status)) refuse('CHECKOUT_UNAVAILABLE', 'Checkout could not be started. Please try again.', 502);
      await this.db.billingCheckout.create({ data: { id: checkoutId, workspaceId: a.workspaceId, purchaserUserId: a.userId, product: product as BillingProduct, priceId: price!, environment: this.environment(), customerId: customer, transactionId: txn.id } });
      await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.checkout.started', metadata: { product, transactionId: txn.id, environment: this.environment() } });
      // Opening checkout grants nothing: access starts only when Paddle reports an active subscription.
      return { transactionId: txn.id, environment: this.environment(), clientToken: clientToken() };
    } finally {
      await lease.release();
    }
  }

  private async recordLegal(userId: string) {
    const acceptedAt = new Date();
    await this.db.$transaction([
      this.db.user.update({ where: { id: userId }, data: { legalVersion: LEGAL_VERSION, legalAcceptedAt: acceptedAt } }),
      this.db.legalAcceptance.create({ data: { userId, version: LEGAL_VERSION, context: 'CHECKOUT', acceptedAt } }),
    ]);
  }

  private ownedProduct(sub: any): BillingProduct | null {
    const items = Array.isArray(sub?.items) ? sub.items : [];
    const byPrice = items.length === 1 ? productForPrice(items[0]?.price?.id) : null;
    const meta = sub?.custom_data?.product;
    return byPrice ?? (isBillingProduct(meta) ? meta as BillingProduct : null);
  }

  /** A purchase must be able to grant access: the plan's Paddle price must be active and match the approved monthly
   *  USD amount, and a notification destination must deliver every required event to this server. Read-only; a pass
   *  is reused for 5 minutes per plan, a failure is re-checked on the next attempt. */
  checkoutReadyUntil = new Map<BillingProduct, number>();
  private async requireCheckoutReady(product: BillingProduct) {
    if ((this.checkoutReadyUntil.get(product) ?? 0) > Date.now()) return;
    const notReady = (): never => refuse('BILLING_NOT_READY', NOT_READY, 503);
    let price: any = null, settings: any[] = [];
    try {
      price = await this.paddle().request('GET', '/prices/' + priceId(product));
      settings = (await this.paddle().request<any>('GET', '/notification-settings'))?.data ?? [];
    } catch { notReady(); }
    if (!this.priceMatches(product, price) || !this.destination(settings).ok) notReady();
    this.checkoutReadyUntil.set(product, Date.now() + 300000);
  }
  private priceMatches(product: BillingProduct, price: any) {
    return price?.status === 'active' && price?.unit_price?.currency_code === 'USD' && cents(price?.unit_price?.amount) === PLANS[product].expectedMonthlyCents
      && price?.billing_cycle?.interval === 'month' && price?.billing_cycle?.frequency === 1 && (price?.trial_period ?? null) === null;
  }
  private destination(settings: any[]) {
    const url = (appPublicUrl() ?? '') + WEBHOOK_PATH;
    const hit = settings.find((s: any) => s?.destination === url && s?.type === 'url');
    const events = new Set<string>((hit?.subscribed_events ?? []).map((e: any) => typeof e === 'string' ? e : e?.name));
    const missing = PADDLE_WEBHOOK_EVENTS.filter(e => !events.has(e));
    return { url, found: !!hit, active: hit?.active === true, missingEvents: hit ? missing : [...PADDLE_WEBHOOK_EVENTS], ok: !!hit && hit.active === true && missing.length === 0 };
  }

  /** Claims the per-workspace checkout lease (stored as a SendRateBucket row: count holds a random token, resetAt the
   *  expiry). A second attempt waits briefly for the first to finish. */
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

  // ---------------------------------------------------------------------------------------------
  // Subscription management: cancel, resume, change plan, portal, invoices, sync
  // ---------------------------------------------------------------------------------------------
  private async ownedSubscription(a: BillingActor, raw: unknown) {
    this.requireEnabled();
    if (!a.canManage) refuse('BILLING_OWNER_REQUIRED', a.kind === 'COMPANY' ? 'Only the company Owner can manage the Company plan.' : 'Only the workspace Owner can manage billing.', 403);
    const id = (raw as any)?.subscriptionId;
    if (typeof id !== 'string' || !UUID.test(id)) refuse('SUBSCRIPTION_INVALID', 'Choose a subscription.', 400);
    const row = await this.db.subscription.findFirst({ where: { id, workspaceId: a.workspaceId, provider: 'PADDLE' } });
    if (!row || !row.billingSubscriptionId) refuse('SUBSCRIPTION_NOT_FOUND', 'Subscription not found.', 404);
    if (row!.endedAt || row!.status === 'CANCELED') refuse('SUBSCRIPTION_ENDED', 'This subscription has already ended.');
    await this.setup.limit('billing-manage:' + a.workspaceId, 30, 3600000);
    return row!;
  }

  /** Cancels at the end of the paid period: access continues until then, and nothing renews. */
  async cancel(a: BillingActor, raw: unknown) {
    const row = await this.ownedSubscription(a, raw);
    if (row.cancelAtPeriodEnd) return { subscriptionId: row.id, cancelAtPeriodEnd: true, cancelAt: row.cancelAt };
    const sub: any = await this.provider(() => this.paddle().request('POST', `/subscriptions/${row.billingSubscriptionId}/cancel`, { effective_from: 'next_billing_period' }));
    await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.subscription.cancel_requested', subscriptionId: row.id, metadata: { product: row.product, effectiveAt: sub?.scheduled_change?.effective_at ?? null } });
    const saved: any = await this.provider(() => this.syncSubscription(row.billingSubscriptionId!, { actorUserId: a.userId, reason: 'cancel' }, sub));
    return { subscriptionId: row.id, cancelAtPeriodEnd: true, cancelAt: saved?.cancelAt ?? iso(sub?.scheduled_change?.effective_at) };
  }

  /** Withdraws a scheduled cancellation before it takes effect. */
  async resume(a: BillingActor, raw: unknown) {
    const row = await this.ownedSubscription(a, raw);
    if (!row.cancelAtPeriodEnd) return { subscriptionId: row.id, cancelAtPeriodEnd: false };
    const sub: any = await this.provider(() => this.paddle().request('PATCH', `/subscriptions/${row.billingSubscriptionId}`, { scheduled_change: null }));
    await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.subscription.resume_requested', subscriptionId: row.id, metadata: { product: row.product } });
    await this.provider(() => this.syncSubscription(row.billingSubscriptionId!, { actorUserId: a.userId, reason: 'resume' }, sub));
    return { subscriptionId: row.id, cancelAtPeriodEnd: false };
  }

  /** Upgrade or downgrade within a family (Google ↔ Domain, Company Standard ↔ Company Unlimited). preview=true only
   *  asks Paddle what would be charged; otherwise the change is made. Upgrades are charged now (prorated); downgrades
   *  credit the difference on the next bill. Past-due subscriptions cannot change (Paddle refuses them too). */
  async changePlan(a: BillingActor, raw: unknown) {
    const row = await this.ownedSubscription(a, raw);
    const target = (raw as any)?.product;
    const current = row.product as BillingProduct;
    if (!isBillingProduct(target) || !(CHANGE_FAMILY[current] ?? []).includes(target as BillingProduct) || planUnavailable(target as BillingProduct)) refuse('PLAN_CHANGE_INVALID', 'This plan cannot be changed to that plan.', 400);
    const next = target as BillingProduct;
    if (row.status !== 'ACTIVE') refuse('PLAN_CHANGE_NOT_ALLOWED', 'Plans can be changed only while the subscription is active and paid up.');
    if (row.cancelAtPeriodEnd) refuse('PLAN_CHANGE_NOT_ALLOWED', 'This subscription is set to end. Keep it first, then change the plan.');
    const targetPrice = priceId(next);
    if (!targetPrice || !checkoutOpen()) refuse('BILLING_NOT_ACTIVATED', NOT_READY, 503);
    const other = await this.db.subscription.findFirst({ where: { workspaceId: a.workspaceId, provider: 'PADDLE', product: next, status: { in: BLOCKING_STATUSES as any }, endedAt: null } });
    if (other) refuse('ALREADY_SUBSCRIBED', 'You already have ' + PLANS[next].name + '.');
    const limit = PLANS[next].memberLimit;
    if (PLANS[next].company && typeof limit === 'number') {
      const members = await this.db.membership.count({ where: { workspaceId: a.workspaceId, status: 'ACTIVE' } });
      if (members > limit) refuse('MEMBER_LIMIT_EXCEEDED', `${PLANS[next].name} allows up to ${limit} members; this company has ${members}. Remove members first.`);
    }
    const upgrade = RANK[next] > RANK[current];
    await this.requireCheckoutReady(next);
    const api = this.paddle();
    const live: any = await this.provider(() => api.request('GET', '/subscriptions/' + row.billingSubscriptionId));
    const body = {
      items: [{ price_id: targetPrice, quantity: 1 }],
      proration_billing_mode: upgrade ? 'prorated_immediately' : 'prorated_next_billing_period',
      custom_data: { ...(live?.custom_data ?? {}), product: next },
    };
    if ((raw as any)?.preview === true) {
      const p: any = await this.provider(() => api.request('PATCH', `/subscriptions/${row.billingSubscriptionId}/preview`, body));
      const totals = p?.immediate_transaction?.details?.totals, recurring = p?.recurring_transaction_details?.totals;
      return { preview: true, product: next, upgrade, currency: String(p?.currency_code ?? 'USD').toLowerCase(), chargeNow: cents(totals?.grand_total) ?? 0, nextAmount: cents(recurring?.grand_total), nextBilledAt: iso(p?.next_billed_at) };
    }
    const sub: any = await this.provider(() => api.request('PATCH', `/subscriptions/${row.billingSubscriptionId}`, body));
    await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.subscription.plan_changed', subscriptionId: row.id, metadata: { from: current, to: next, upgrade } });
    await this.provider(() => this.syncSubscription(row.billingSubscriptionId!, { actorUserId: a.userId, reason: 'plan-change' }, sub));
    return { preview: false, product: next, upgrade };
  }

  /** Paddle's customer portal (payment methods, receipts, cancellation) for this workspace's subscriptions. The URL is
   *  temporary and authenticated, so it is created on demand and never stored. */
  async portal(a: BillingActor) {
    this.requireEnabled();
    if (!a.canManage) refuse('BILLING_OWNER_REQUIRED', a.kind === 'COMPANY' ? 'Only the company Owner can manage the Company plan.' : 'Only the workspace Owner can manage billing.', 403);
    const rows = (await this.paddleRows(a.workspaceId)).filter((r: any) => r.billingCustomerId && r.billingSubscriptionId);
    if (!rows.length) refuse('NO_BILLING_ACCOUNT', 'There is nothing to manage yet. Choose a plan first.');
    const customer = rows[0].billingCustomerId!;
    await this.setup.limit('billing-portal:' + a.workspaceId, 30, 3600000);
    const ids = rows.filter((r: any) => r.billingCustomerId === customer && !r.endedAt).map((r: any) => r.billingSubscriptionId);
    const session: any = await this.provider(() => this.paddle().request('POST', `/customers/${customer}/portal-sessions`, { subscription_ids: ids }));
    const url = session?.urls?.general?.overview;
    if (!safePaddleUrl(url)) refuse('PORTAL_UNAVAILABLE', 'Billing management could not be opened. Please try again.', 502);
    await this.audit(this.db, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'billing.portal.opened' });
    return { url };
  }

  /** Billing history: Paddle transactions of this workspace's subscriptions (newest first). */
  async invoices(a: BillingActor) {
    this.requireEnabled();
    if (!a.canView) refuse('BILLING_VIEW_NOT_ALLOWED', 'Only the Owner or an Admin can view billing.', 403);
    const ids = (await this.paddleRows(a.workspaceId)).map((r: any) => r.billingSubscriptionId).filter((v: any) => typeof v === 'string' && PADDLE_ID.subscription.test(v));
    if (!ids.length) return { invoices: [] };
    await this.setup.limit('billing-invoices:' + a.workspaceId, 60, 3600000);
    const list: any = await this.provider(() => this.paddle().request('GET', `/transactions?subscription_id=${ids.slice(0, 50).join(',')}&status=billed,paid,completed,past_due,canceled&order_by=created_at[DESC]&per_page=30`));
    return {
      invoices: (list?.data ?? []).map((t: any) => {
        const product = productForPrice(t?.items?.[0]?.price?.id);
        return {
          id: t.id, number: t.invoice_number ?? null, status: t.status ?? null, created: iso(t.billed_at) ?? iso(t.created_at),
          amount: cents(t?.details?.totals?.grand_total), currency: t?.currency_code ? String(t.currency_code).toLowerCase() : null,
          periodStart: iso(t?.billing_period?.starts_at), periodEnd: iso(t?.billing_period?.ends_at),
          description: product ? PLANS[product].name : null, origin: t.origin ?? null,
          invoiceAvailable: ['paid', 'completed'].includes(t.status) && !!t.invoice_number,
        };
      }),
    };
  }

  /** A temporary link to the PDF invoice of one of this workspace's transactions. */
  async invoicePdf(a: BillingActor, transactionId: string) {
    this.requireEnabled();
    if (!a.canView) refuse('BILLING_VIEW_NOT_ALLOWED', 'Only the Owner or an Admin can view billing.', 403);
    if (!PADDLE_ID.transaction.test(transactionId)) refuse('INVOICE_NOT_FOUND', 'Invoice not found.', 404);
    await this.setup.limit('billing-invoices:' + a.workspaceId, 60, 3600000);
    let txn: any;
    try { txn = await this.paddle().request('GET', '/transactions/' + transactionId); }
    catch (e) { if (e instanceof PaddleError && e.status === 404) refuse('INVOICE_NOT_FOUND', 'Invoice not found.', 404); return this.provider(() => Promise.reject(e)); }
    const owned = typeof txn?.subscription_id === 'string' && await this.db.subscription.findFirst({ where: { workspaceId: a.workspaceId, provider: 'PADDLE', billingSubscriptionId: txn.subscription_id } });
    if (!owned || !['paid', 'completed'].includes(txn?.status)) refuse('INVOICE_NOT_FOUND', 'Invoice not found.', 404);
    const pdf: any = await this.provider(() => this.paddle().request('GET', `/transactions/${transactionId}/invoice`));
    if (typeof pdf?.url !== 'string' || !pdf.url.startsWith('https://')) refuse('INVOICE_UNAVAILABLE', 'The invoice is not available yet. Please try again shortly.', 502);
    return { url: pdf.url };
  }

  /** Re-reads this workspace's subscriptions and open checkouts from Paddle (repairs missed or delayed notifications). */
  async sync(a: BillingActor) {
    this.requireEnabled();
    if (!a.canManage) refuse('BILLING_OWNER_REQUIRED', 'Only the Owner can refresh billing.', 403);
    await this.setup.limit('billing-sync:' + a.workspaceId, 10, 3600000);
    const subIds = new Set<string>((await this.paddleRows(a.workspaceId)).map((r: any) => r.billingSubscriptionId).filter(Boolean));
    const open = await this.db.billingCheckout.findMany({ where: { workspaceId: a.workspaceId, status: 'OPEN' } });
    for (const c of open) {
      const txn: any = await this.provider(() => this.paddle().request('GET', '/transactions/' + c.transactionId));
      if (txn?.status === 'canceled') await this.db.billingCheckout.updateMany({ where: { id: c.id, status: 'OPEN' }, data: { status: 'CANCELED' } });
      if (typeof txn?.subscription_id === 'string') subIds.add(txn.subscription_id);
    }
    let synced = 0;
    for (const id of subIds) if (await this.provider(() => this.syncSubscription(id, { actorUserId: a.userId, reason: 'manual-sync' }))) synced++;
    return { synced };
  }

  // ---------------------------------------------------------------------------------------------
  // Notifications (webhooks). Verified over the raw body, stored with only their IDs, answered with 200 at once and
  // processed by the worker below. Processing re-reads the current subscription from Paddle, so duplicate or
  // out-of-order deliveries cannot move a subscription backwards. Failures retry with backoff and are then reported.
  // ---------------------------------------------------------------------------------------------
  async webhook(raw: unknown, signature: unknown) {
    const secret = webhookSecret();
    if (!secret) refuse('BILLING_WEBHOOK_NOT_CONFIGURED', 'Billing webhook is not configured.', 503);
    if (!Buffer.isBuffer(raw) || typeof signature !== 'string' || !verifyPaddleSignature(raw as Buffer, signature, secret!)) refuse('INVALID_SIGNATURE', 'Invalid signature.', 400);
    let event: any;
    try { event = JSON.parse((raw as Buffer).toString('utf8')); } catch { refuse('INVALID_PAYLOAD', 'Invalid payload.', 400); }
    const id = event?.event_id, type = event?.event_type, data = event?.data;
    if (typeof id !== 'string' || !/^evt_[a-z0-9]{26}$/.test(id) || typeof type !== 'string' || type.length > 80) refuse('INVALID_PAYLOAD', 'Invalid payload.', 400);
    let subscriptionId: string | null = null, transactionId: string | null = null;
    if (type.startsWith('subscription.') && PADDLE_ID.subscription.test(data?.id)) subscriptionId = data.id;
    if (type.startsWith('transaction.') && PADDLE_ID.transaction.test(data?.id)) {
      transactionId = data.id;
      if (PADDLE_ID.subscription.test(data?.subscription_id)) subscriptionId = data.subscription_id;
    }
    const relevant = !!(subscriptionId || transactionId);
    try {
      await this.db.billingNotification.create({ data: { id, eventType: type, subscriptionId, transactionId, ...(relevant ? {} : { processedAt: new Date() }) } });
    } catch (e: any) {
      if (e?.code === 'P2002') return { received: true, duplicate: true };
      throw e;
    }
    if (relevant) this.kick();
    return { received: true };
  }

  /** Starts a processing run unless one is running (in this process; other processes are excluded by SKIP LOCKED). */
  kick() {
    if (this.running) return;
    this.running = true;
    this.lastRun = this.processPending().catch(() => 0).finally(() => { this.running = false; });
  }

  async processPending(limit = 10): Promise<number> {
    if (this.paddleClient === undefined && usableMode() === null) return 0;
    // The columns are TIMESTAMP(3) holding UTC: compare against UTC explicitly, whatever the session TimeZone is
    // (a bare now() is converted to the session's local time and would make every backoff and claim lease wrong).
    const claimed: any[] = await this.db.$queryRaw`
      UPDATE "BillingNotification" SET "attempts" = "attempts" + 1, "nextAttemptAt" = (now() AT TIME ZONE 'UTC') + interval '2 minutes'
      WHERE "id" IN (SELECT "id" FROM "BillingNotification" WHERE "processedAt" IS NULL AND "failedAt" IS NULL AND "nextAttemptAt" <= (now() AT TIME ZONE 'UTC')
                     ORDER BY "receivedAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED)
      RETURNING "id", "eventType", "subscriptionId", "transactionId", "attempts"`;
    for (const n of claimed) {
      try {
        await this.handleNotification(n);
        await this.db.billingNotification.update({ where: { id: n.id }, data: { processedAt: new Date(), lastError: null } });
      } catch (e: any) {
        const code = e instanceof PaddleError ? `PADDLE_${e.status}${e.code ? '_' + e.code : ''}` : e instanceof HttpException ? String((e.getResponse() as any)?.code ?? e.getStatus()) : 'ERROR';
        const failed = n.attempts >= NOTIFICATION_MAX_ATTEMPTS;
        await this.db.billingNotification.update({ where: { id: n.id }, data: { lastError: code.slice(0, 120), nextAttemptAt: new Date(Date.now() + notificationBackoffMs(n.attempts)), ...(failed ? { failedAt: new Date() } : {}) } });
        if (failed) await this.audit(this.db, { action: 'billing.notification.failed', providerEventId: n.id, metadata: { eventType: n.eventType, subscriptionId: n.subscriptionId, transactionId: n.transactionId, error: code.slice(0, 120) } });
      }
    }
    return claimed.length;
  }

  /** Failed notifications that still need attention. One stops counting only when its subscription has since been read
   *  from Paddle successfully (Owner refresh, a later notification or checkout), or when staff acknowledged it with a
   *  reason. Never by age: an unrepaired failure blocks activation until someone deals with it. Rows are never deleted. */
  async unresolvedFailedNotifications() {
    const failed = await this.db.billingNotification.findMany({ where: { failedAt: { not: null }, acknowledgedAt: null }, orderBy: { failedAt: 'asc' }, take: 500,
      select: { id: true, eventType: true, subscriptionId: true, transactionId: true, failedAt: true, lastError: true, attempts: true } });
    const out: typeof failed = [];
    for (const n of failed) {
      let subscriptionId = n.subscriptionId;
      if (!subscriptionId && n.transactionId) subscriptionId = (await this.db.billingCheckout.findUnique({ where: { transactionId: n.transactionId }, select: { subscriptionId: true } }))?.subscriptionId ?? null;
      const repaired = subscriptionId && await this.db.subscription.findFirst({ where: { billingSubscriptionId: subscriptionId, provider: 'PADDLE', syncedAt: { gt: n.failedAt! } }, select: { id: true } });
      if (!repaired) out.push(n);
    }
    return out;
  }

  /** Staff only: records that a failed notification was dealt with outside EmailGenZ (for example a transaction that
   *  belongs to no EmailGenZ checkout). Requires a reason; audited; the row itself is kept. */
  async acknowledgeNotification(staffUserId: string, id: string, raw: unknown) {
    if (!/^evt_[a-z0-9]{26}$/.test(id)) refuse('NOTIFICATION_NOT_FOUND', 'Notification not found.', 404);
    const reason = raw && typeof raw === 'object' && typeof (raw as any).reason === 'string' ? (raw as any).reason.trim() : '';
    if (reason.length < 10 || reason.length > 500) refuse('REASON_REQUIRED', 'Give a reason of 10 to 500 characters.', 400);
    const n = await this.db.billingNotification.findUnique({ where: { id } });
    if (!n || !n.failedAt) refuse('NOTIFICATION_NOT_FOUND', 'Only a notification that failed processing can be acknowledged.', 404);
    if (n!.acknowledgedAt) refuse('ALREADY_ACKNOWLEDGED', 'This notification was already acknowledged.', 409);
    const at = new Date();
    const done = await this.db.billingNotification.updateMany({ where: { id, acknowledgedAt: null }, data: { acknowledgedAt: at, acknowledgedBy: staffUserId } });
    if (!done.count) refuse('ALREADY_ACKNOWLEDGED', 'This notification was already acknowledged.', 409);
    await this.audit(this.db, { actorUserId: staffUserId, action: 'billing.notification.acknowledged', providerEventId: id, metadata: { eventType: n!.eventType, subscriptionId: n!.subscriptionId, transactionId: n!.transactionId, error: n!.lastError, reason } });
    return { id, acknowledgedAt: at };
  }

  private async handleNotification(n: { id: string; eventType: string; subscriptionId: string | null; transactionId: string | null }) {
    const api = this.paddle();
    let subscriptionId = n.subscriptionId;
    if (n.transactionId) {
      const txn: any = await api.request('GET', '/transactions/' + n.transactionId);
      const checkout = await this.db.billingCheckout.findUnique({ where: { transactionId: n.transactionId } });
      if (checkout && txn?.status === 'canceled') await this.db.billingCheckout.updateMany({ where: { id: checkout.id, status: 'OPEN' }, data: { status: 'CANCELED' } });
      if (typeof txn?.subscription_id === 'string') subscriptionId = txn.subscription_id;
      if (n.eventType === 'transaction.payment_failed' || n.eventType === 'transaction.past_due') {
        const row = subscriptionId ? await this.db.subscription.findUnique({ where: { billingSubscriptionId: subscriptionId } }) : null;
        await this.audit(this.db, { workspaceId: row?.workspaceId ?? checkout?.workspaceId ?? null, action: 'billing.payment.failed', providerEventId: n.id, subscriptionId: row?.id ?? null, metadata: { transactionId: n.transactionId, origin: txn?.origin ?? null } });
      }
    }
    if (subscriptionId) await this.syncSubscription(subscriptionId, { providerEventId: n.id, reason: n.eventType });
  }

  /** Reads one subscription from Paddle (unless just read), resolves its trusted checkout and writes it. */
  async syncSubscription(subscriptionId: string, ctx: { providerEventId?: string; actorUserId?: string; reason: string }, fresh?: any) {
    if (!PADDLE_ID.subscription.test(subscriptionId)) return null;
    const fetchedAt = new Date();
    const sub: any = fresh?.id === subscriptionId ? fresh : await this.paddle().request('GET', '/subscriptions/' + subscriptionId);
    const checkout = await this.resolveCheckout(sub);
    return this.db.$transaction((tx: any) => this.apply(tx, sub, checkout, { ...ctx, fetchedAt }));
  }

  /** The checkout this subscription came from. Known once linked; otherwise only through the checkoutId EmailGenZ
   *  wrote into the transaction, confirmed against Paddle: that transaction must belong to this customer and have
   *  created this subscription. A subscription that cannot be traced to one of our checkouts grants nothing. */
  private async resolveCheckout(sub: any): Promise<CheckoutRow | null> {
    if (typeof sub?.id !== 'string') return null;
    const linked = await this.db.billingCheckout.findUnique({ where: { subscriptionId: sub.id } });
    if (linked) return linked as CheckoutRow;
    const id = sub?.custom_data?.checkoutId;
    if (typeof id !== 'string' || !UUID.test(id)) return null;
    const row = await this.db.billingCheckout.findUnique({ where: { id } });
    if (!row || row.subscriptionId || row.customerId !== sub.customer_id || row.environment !== this.environment()) return null;
    const txn: any = await this.paddle().request('GET', '/transactions/' + row.transactionId);
    if (txn?.subscription_id !== sub.id || txn?.customer_id !== sub.customer_id) return null;
    const linkedNow = await this.db.billingCheckout.updateMany({ where: { id: row.id, subscriptionId: null }, data: { subscriptionId: sub.id, status: 'COMPLETED' } });
    if (!linkedNow.count) return (await this.db.billingCheckout.findUnique({ where: { subscriptionId: sub.id } })) as CheckoutRow | null;
    await this.audit(this.db, { workspaceId: row.workspaceId, actorUserId: row.purchaserUserId, action: 'billing.checkout.completed', metadata: { transactionId: row.transactionId, paddleSubscriptionId: sub.id, product: row.product } });
    return { ...row, subscriptionId: sub.id } as CheckoutRow;
  }

  /** Writes one Paddle subscription. Returns the stored row, or null (and records why) when it cannot grant anything. */
  async apply(tx: any, sub: any, checkout: CheckoutRow | null, ctx: { providerEventId?: string; actorUserId?: string; reason: string; fetchedAt: Date }) {
    // One writer per subscription at a time; a state read from Paddle before the stored one is never written over it.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'billing-sub:' + sub.id}))`;
    const previous = await tx.subscription.findUnique({ where: { billingSubscriptionId: sub.id } });
    const workspaceId = checkout?.workspaceId ?? previous?.workspaceId ?? null;
    const note = (action: string, metadata: any) => this.audit(tx, { workspaceId, actorUserId: ctx.actorUserId, action, providerEventId: ctx.providerEventId, metadata: { paddleSubscriptionId: sub.id, ...metadata } });
    if (!checkout) { await note('billing.subscription.ignored', { reason: 'UNKNOWN_CHECKOUT' }); return null; }
    if (previous && previous.workspaceId !== checkout.workspaceId) { await note('billing.subscription.ignored', { reason: 'WORKSPACE_MISMATCH' }); return null; }
    if (previous?.syncedAt && previous.syncedAt.getTime() > ctx.fetchedAt.getTime()) { await note('billing.subscription.ignored', { reason: 'STALE_STATE' }); return null; }
    const workspace = await tx.workspace.findUnique({ where: { id: checkout.workspaceId }, select: { kind: true } });
    if (!workspace) return null;
    const status = mapStatus(String(sub.status));
    // A subscription that can no longer be honoured grants nothing: an existing row stops counting as paid at once.
    const refuseAndRevoke = async (metadata: any) => {
      await note('billing.subscription.ignored', metadata);
      if (previous && !previous.endedAt) {
        await tx.subscription.update({ where: { id: previous.id }, data: { status, providerStatus: String(sub.status).slice(0, 40), endedAt: new Date(), syncedAt: ctx.fetchedAt } });
        await this.audit(tx, { workspaceId: checkout.workspaceId, actorUserId: ctx.actorUserId, action: 'billing.subscription.revoked', providerEventId: ctx.providerEventId, subscriptionId: previous.id, metadata: { paddleSubscriptionId: sub.id, from: previous.status, product: previous.product, ...metadata } });
      }
      return null;
    };
    if (sub.customer_id !== checkout.customerId) return refuseAndRevoke({ reason: 'CUSTOMER_MISMATCH' });
    const items = Array.isArray(sub.items) ? sub.items : [];
    const priceIds = items.map((i: any) => i?.price?.id).filter((v: any) => typeof v === 'string');
    const product = items.length === 1 ? productForPrice(priceIds[0]) : null;
    if (!product) return refuseAndRevoke({ reason: items.length === 1 ? 'UNKNOWN_PRICE' : 'UNEXPECTED_ITEMS', priceIds });
    // A plan that is not on sale is never granted, except to a purchase made while it was on sale: a subscription paid
    // from a checkout opened for exactly this plan (checkouts open only while it is on sale), or a renewal of a
    // subscription already recorded for this plan. So switching Managed Sending off stops new sales without revoking
    // paid subscriptions, and a price swapped to an unavailable plan (in Paddle) still grants nothing.
    // A plan change the Owner made through EmailGenZ (audited when it was requested, while the plan was on sale) counts too.
    // If none of these hold, the event is ignored; a live recorded subscription is left as it is (never revoked for this),
    // so a sale switched off between a plan change and its notification cannot end a paid subscription.
    if (planUnavailable(product)) {
      const changedByOwner = !!previous && !!await tx.billingAuditEvent.findFirst({ where: { subscriptionId: previous.id, action: 'billing.subscription.plan_changed', metadata: { path: ['to'], equals: product } }, select: { id: true } });
      const purchasedWhileOnSale = checkout.product === product || (previous?.product === product && !previous.endedAt) || changedByOwner;
      if (!purchasedWhileOnSale) {
        if (previous && !previous.endedAt) { await note('billing.subscription.ignored', { reason: 'PLAN_NOT_AVAILABLE', product, kept: true }); return null; }
        return refuseAndRevoke({ reason: 'PLAN_NOT_AVAILABLE', product });
      }
    }
    const company = workspace.kind === 'COMPANY';
    if (PLANS[product].company !== company) return refuseAndRevoke({ reason: 'PLAN_NOT_FOR_WORKSPACE', product });
    const scheduled = sub.scheduled_change && typeof sub.scheduled_change === 'object' ? sub.scheduled_change : null;
    const cancelAt = scheduled?.action === 'cancel' ? iso(scheduled.effective_at) : null;
    const data = {
      workspaceId: checkout.workspaceId, billingCustomerId: sub.customer_id, product, providerPriceId: priceIds[0], provider: 'PADDLE', status, providerStatus: String(sub.status).slice(0, 40),
      currentPeriodStart: iso(sub.current_billing_period?.starts_at), currentPeriodEnd: iso(sub.current_billing_period?.ends_at),
      nextBilledAt: iso(sub.next_billed_at), cancelAtPeriodEnd: !!cancelAt, cancelAt, canceledAt: iso(sub.canceled_at),
      endedAt: status === 'CANCELED' ? iso(sub.canceled_at) ?? ctx.fetchedAt : null,
      latestInvoiceStatus: status === 'PAST_DUE' ? 'payment_failed' : null,
      syncedAt: ctx.fetchedAt, livemode: checkout.environment === 'production',
    };
    const row = previous
      ? await tx.subscription.update({ where: { id: previous.id }, data })
      : await tx.subscription.create({ data: { ...data, billingSubscriptionId: sub.id, purchasedByUserId: checkout.purchaserUserId } });
    const changed = !previous || ['status', 'product', 'currentPeriodEnd', 'cancelAtPeriodEnd', 'endedAt'].some(k => String((previous as any)[k] ?? '') !== String((row as any)[k] ?? ''));
    if (changed) await this.audit(tx, { workspaceId: checkout.workspaceId, actorUserId: ctx.actorUserId, action: previous ? 'billing.subscription.updated' : 'billing.subscription.created', providerEventId: ctx.providerEventId, subscriptionId: row.id, metadata: { product, from: previous?.status ?? null, to: status, providerStatus: sub.status, currentPeriodEnd: data.currentPeriodEnd, cancelAtPeriodEnd: data.cancelAtPeriodEnd, reason: ctx.reason } });
    if (company) await this.activateCompanyPurchase(tx, checkout.workspaceId, sub.id, ctx);
    return row;
  }

  // ---------------------------------------------------------------------------------------------
  // Company & Team purchase journey. A company bought before it exists is a COMPANY workspace with no members and a
  // PENDING CompanyPurchase. The purchaser becomes its Owner exactly once, inside the transaction that writes a
  // Paddle-verified subscription state (notification or Refresh), and only when ALL of these hold:
  //   - a Company plan of this workspace is paid (ACTIVE/TRIALING within its period);
  //   - that subscription was bought by the purchaser (from our own checkout record);
  //   - a sandbox subscription counts only while billing runs in the Paddle sandbox, never in production
  //     (entitlements.ts testPurchaseHonoured).
  // Duplicate or concurrent notifications cannot add a second Owner: the PENDING -> ACTIVATED change is a guarded update.
  // ---------------------------------------------------------------------------------------------
  private async activateCompanyPurchase(tx: any, workspaceId: string, paddleSubscriptionId: string, ctx: { providerEventId?: string; actorUserId?: string }) {
    const purchase = await tx.companyPurchase.findUnique({ where: { workspaceId } });
    if (!purchase || purchase.status !== 'PENDING') return;
    const rows = await tx.subscription.findMany({ where: { workspaceId, provider: 'PADDLE', product: { in: COMPANY_PRODUCTS as BillingProduct[] } } });
    const paid = rows.filter((r: any) => isPaid(r));
    const valid = paid.filter((r: any) => r.purchasedByUserId === purchase.purchaserUserId && (r.livemode || testPurchaseHonoured()));
    if (!valid.length) {
      if (paid.length) await this.audit(tx, { workspaceId, actorUserId: ctx.actorUserId, action: 'company.purchase.not_activated', providerEventId: ctx.providerEventId, metadata: { paddleSubscriptionId, reason: paid.some((r: any) => r.purchasedByUserId !== purchase.purchaserUserId) ? 'PURCHASER_MISMATCH' : 'TEST_MODE_NOT_ALLOWED' } });
      return;
    }
    const claimed = await tx.companyPurchase.updateMany({ where: { id: purchase.id, status: 'PENDING' }, data: { status: 'ACTIVATED', activatedAt: new Date() } });
    if (claimed.count !== 1) return;
    await tx.membership.upsert({ where: { workspaceId_userId: { workspaceId, userId: purchase.purchaserUserId } }, create: { workspaceId, userId: purchase.purchaserUserId, role: 'OWNER' }, update: { role: 'OWNER', status: 'ACTIVE' } });
    await tx.auditEvent.create({ data: { workspaceId, actorUserId: purchase.purchaserUserId, action: 'company.created', metadata: { via: 'purchase', product: valid[0].product, paddleSubscriptionId: valid[0].billingSubscriptionId } } });
    await this.audit(tx, { workspaceId, actorUserId: ctx.actorUserId, action: 'company.purchase.activated', providerEventId: ctx.providerEventId, subscriptionId: valid[0].id, metadata: { ownerUserId: purchase.purchaserUserId, product: valid[0].product } });
  }

  /** Checks made before a pending company is created for a purchase, so nobody who cannot buy leaves one behind.
   *  Checkout repeats every check. Returns the chosen Company product. */
  async purchaseGate(userId: string, raw: unknown): Promise<BillingProduct> {
    requireModule();
    this.requireEnabled();
    const product = (raw as any)?.product;
    if (!isBillingProduct(product) || !(COMPANY_PRODUCTS as readonly string[]).includes(product as string)) refuse('PLAN_INVALID', 'Choose Company Standard or Company Unlimited.', 400);
    if (!priceId(product as BillingProduct) || !appPublicUrl() || !webhookSecret() || !clientToken()) refuse('BILLING_NOT_CONFIGURED', 'Billing is not available yet. Please try again later.', 503);
    if (!checkoutOpen()) refuse('BILLING_NOT_ACTIVATED', NOT_READY, 503);
    requireLegalAcceptance(raw);
    await this.setup.limit('company-purchase:' + userId, 10, 3600000);
    return product as BillingProduct;
  }

  // ---------------------------------------------------------------------------------------------
  // Staff readiness: read-only. Nothing is created or changed in Paddle or Resend.
  // ---------------------------------------------------------------------------------------------
  async readiness() {
    const blockers: string[] = [];
    const mode = billingMode(), usable = usableMode();
    let api: PaddleApi | null = null;
    try { api = this.paddle(); } catch { /* reported below */ }
    if (mode === 'MISSING') blockers.push('PADDLE_ENVIRONMENT and PADDLE_API_KEY are not set.');
    if (mode === 'INVALID') blockers.push('PADDLE_ENVIRONMENT and PADDLE_API_KEY do not agree (sandbox needs a pdl_sdbx_ key, production a pdl_live_ key).');
    if (mode === 'LIVE' && !liveModeAllowed()) blockers.push('Paddle production is configured but BILLING_LIVE_MODE is not true; billing stays off.');
    if (mode === 'TEST' && liveModeAllowed()) blockers.push('BILLING_LIVE_MODE=true with the Paddle sandbox: sandbox purchases would grant nothing. Unset it.');
    if (!clientToken()) blockers.push('PADDLE_CLIENT_TOKEN is not set or does not match the environment (test_ for sandbox, live_ for production).');
    if (!webhookSecret()) blockers.push('PADDLE_WEBHOOK_SECRET is not set.');
    if (!appPublicUrl()) blockers.push('APP_PUBLIC_URL is not a valid public HTTPS origin.');
    const prices = [] as any[];
    for (const p of BILLING_PRODUCTS) {
      const plan = PLANS[p], id = priceId(p);
      const row: any = { product: p, env: plan.priceEnv, configured: !!id, expectedCents: plan.expectedMonthlyCents, launchesLater: planUnavailable(p) };
      if (id && api) {
        try {
          const price: any = await api.request('GET', '/prices/' + id);
          Object.assign(row, { found: true, status: price?.status ?? null, currency: price?.unit_price?.currency_code ?? null, amount: cents(price?.unit_price?.amount), interval: price?.billing_cycle?.interval ?? null, frequency: price?.billing_cycle?.frequency ?? null, trial: !!price?.trial_period });
          row.matches = this.priceMatches(p, price);
        } catch { row.found = false; row.matches = false; }
      } else row.matches = false;
      if (!row.matches && !planUnavailable(p)) blockers.push(`${plan.priceEnv} is not an active monthly USD price of ${(plan.expectedMonthlyCents / 100).toFixed(2)} without a trial.`);
      prices.push(row);
    }
    let webhook: any = { expectedUrl: appPublicUrl() ? appPublicUrl() + WEBHOOK_PATH : null, found: false };
    if (api) {
      try { webhook = { ...webhook, ...this.destination((await api.request<any>('GET', '/notification-settings'))?.data ?? []) }; } catch { webhook.error = 'UNAVAILABLE'; }
    }
    if (!webhook.found) blockers.push('No Paddle notification destination points at ' + (webhook.expectedUrl ?? 'the configured public URL') + '.');
    else if (!webhook.active || webhook.missingEvents?.length) blockers.push('The Paddle notification destination is inactive or missing events: ' + (webhook.missingEvents ?? []).join(', '));
    const [pendingNotifications, unresolved] = await Promise.all([
      this.db.billingNotification.count({ where: { processedAt: null, failedAt: null } }),
      this.unresolvedFailedNotifications(),
    ]);
    const failedNotifications = unresolved.length;
    if (failedNotifications) blockers.push(`${failedNotifications} Paddle notification(s) failed processing after ${NOTIFICATION_MAX_ATTEMPTS} attempts and are not resolved; refresh the affected workspaces from Paddle (GET /api/platform/billing/notifications/failed lists them).`);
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
    // Managed Sending is optional; when switched on, report exactly what keeps it from being offered.
    if (managedSendingEnabled() && !managedSendingConfigured()) blockers.push('MANAGED_SENDING_ENABLED is true, but Managed Sending is not fully configured (PADDLE_PRICE_MANAGED, MANAGED_DAILY_SEND_LIMIT, MANAGED_MONTHLY_SEND_LIMIT and MANAGED_SENDING_DOMAIN are all required); it stays Coming soon.');
    return {
      ready: blockers.length === 0, blockers,
      // Settings Paddle offers no API to read: confirm them in the Paddle dashboard.
      manualChecks: [
        `Checkout settings: the default payment link is ${appPublicUrl() ? appPublicUrl() + '/billing/pay' : '<APP_PUBLIC_URL>/billing/pay'}.`,
        usable === 'LIVE' ? 'Paddle has approved the account and the website domain for live payments.' : 'Sandbox: pay with Paddle test cards only.',
        'Customer emails, receipts and dunning (failed-payment retries) are enabled in Paddle.',
      ],
      paddle: { mode, environment: paddleEnvironment(), liveModeAllowed: liveModeAllowed(), billingEnabled: billingEnabled(), clientTokenConfigured: !!clientToken(), webhookSecretConfigured: !!webhookSecret(), prices, webhook, notifications: { pending: pendingNotifications, failed: failedNotifications } },
      resend: { onboardingEnabled: managedOnboardingEnabled(), capacity },
      caps, managedSending: { enabled: managedSendingEnabled(), configured: managedSendingConfigured() },
      safety: { campaignSendingSuspended: process.env.CAMPAIGN_SENDING_SUSPENDED === 'true', platformSuspended: !!platform?.suspended, enforcement },
      activation: activationState(),
      checkoutOpen: checkoutOpen(),
    };
  }

  /** H1: the explicit check to run before BILLING_SENDING_ACTIVATED is turned on. Read-only. readyToActivate is true
   *  only when the static configuration is complete AND every live readiness check passes. */
  async activationCheck() {
    const config = activationConfig();
    const readiness = await this.readiness();
    const checks = [
      ...config.checks,
      ...(readiness.blockers.length ? readiness.blockers.map(b => ({ name: b, ok: false })) : [{ name: 'Paddle prices, notification destination and Resend capacity verified', ok: true }]),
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
    const [subs, audit, ent, checkouts] = await Promise.all([
      this.db.subscription.findMany({ where: { workspaceId, product: { not: null } }, orderBy: { createdAt: 'desc' } }),
      this.db.billingAuditEvent.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, take: 100 }),
      this.entitlements(workspaceId),
      this.db.billingCheckout.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, product: true, environment: true, transactionId: true, subscriptionId: true, status: true, createdAt: true } }),
    ]);
    return { workspaceId, subscriptions: subs, checkouts, entitlements: this.entitlementView(ent), audit };
  }
}

/** Paddle-hosted pages (customer portal) only. */
export function safePaddleUrl(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  try { const u = new URL(v); return u.protocol === 'https:' && (u.hostname === 'paddle.com' || u.hostname.endsWith('.paddle.com')) && !u.username && !u.password; } catch { return false; }
}
