# Billing core (PR1)

How EmailGenZ subscriptions, sending entitlements and Stripe billing work, and what must be configured before they are used. Stripe **test mode** only. Managed Sending infrastructure (PR3) and company Google mailboxes (PR2) are not part of PR1.

## Plans

| Plan | Price (set in Stripe) | Unlocks | Bought in |
|---|---:|---|---|
| Google Sending | $10 / month | Google mailbox sending | Individual workspace |
| Domain Sending | $20 / month | Sending from the customer's own verified domain through EmailGenZ's Resend account, plus Google | Individual workspace |
| Managed Sending | $30 / month | Sending from an EmailGenZ-owned domain, plus Google. **Not purchasable until PR3.** | Individual workspace |
| Company Standard | $50 / month | Company & Team for up to 10 members, Domain Sending, Google | Company workspace |
| Company Unlimited | $100 / month | Company & Team with no member limit, Domain Sending, Google | Company workspace |

Prices are never stored in the code. Each plan maps to a Stripe Price ID set in the environment, and screens show Stripe's own amount. The staff readiness check confirms each price is an active, monthly, USD price with the approved amount.

## Entitlements

Entitlements are calculated from the subscription rows at every check. They are never stored, so nothing can go stale.

- A subscription counts as **paid** only if it is ACTIVE or TRIALING, has not ended, and its paid-through date is in the future. PAST_DUE, UNPAID, INCOMPLETE and CANCELED are never paid, so a failed payment blocks that source immediately.
- **Renewal grace (24 hours).** Stripe renews a subscription at its period end and reports it by webhook moments later. An ACTIVE or TRIALING subscription that is set to renew keeps access for at most 24 hours after its stored period end, so a delayed webhook doesn't pause running campaigns. There is no grace for a failed payment (PAST_DUE), a cancellation (cancel at period end or a scheduled cancel), an ended subscription, or anything not ACTIVE/TRIALING. After 24 hours without a renewal, access stops.
- **Domain** is granted by a Domain plan or a Company plan. **Managed** is granted only by a Managed plan. **Google** is granted by a Google plan, or included with Domain, Managed or a Company plan.
- Each method lists every source that grants it, for example "Google: Standalone + Included with Domain Sending". Cancelling, failing or expiring one source removes only that source. Google stays available while any valid source remains.
- Included Google access is never a Stripe subscription or a charge.
- A staff-issued Company early-access grant that includes `company.sending` counts as an EARLY_ACCESS source for Domain and Google. This keeps staff pilots working.
- If a company holds both tiers at once (for example during a portal switch), the larger tier applies.

## Where sending is enforced

`SendingService.problems()` is the single check used by:

- send-now and scheduling (`start`);
- resume;
- preparation;
- each recipient claim;
- the final check before the provider (`gate`, which runs with quotas off);
- automation email steps;
- experiment variants.

The billing step `billingDispatchCheck` runs inside it. The step works out the job's method from the sender's connection:

| Connection | Method |
|---|---|
| Google mailbox (`GMAIL`) | Google |
| Resend connection bound to a customer domain onboarded into EmailGenZ's campaign Resend account (`ManagedSendingDomain` row) | Domain |
| Customer SMTP server, or Resend with the customer's own API key | Legacy (retired; always refused under billing) |
| Local capture (`CAPTURE`), never delivered | Never blocked |

It then applies, in order:

1. `LEGACY_CONNECTION_RETIRED` for retired connections, in every state of the activation switch.
2. `BILLING_NOT_ACTIVATED` while billed sending isn't activated, or `BILLING_ACTIVATION_INCOMPLETE` while it's switched on but configured incompletely (see [Billed sending activation](#billed-sending-activation)).
3. `DOMAIN_SENDING_SUBSCRIPTION_REQUIRED`, `GOOGLE_SENDING_SUBSCRIPTION_REQUIRED` or `MANAGED_SENDING_SUBSCRIPTION_REQUIRED` when the method isn't paid.
4. The plan's sending caps.

A job that is already queued or scheduled re-checks at each step, so a lapse pauses it before the next message. Nothing is resent automatically.

All existing checks are unchanged:

- `CAMPAIGN_SENDING_SUSPENDED` and the database platform suspension;
- workspace suspension and platform approval;
- domain verification and sender confirmation;
- sender grants, active membership and role;
- company rules;
- quotas.

### Sending caps

Caps are never invented. The Domain and Company caps are part of the activation configuration, so while either is unset every send is refused (`BILLING_ACTIVATION_INCOMPLETE`). `PLAN_SENDING_LIMITS_NOT_CONFIGURED` remains as a second guard.

| Family | Variables | Applied as |
|---|---|---|
| Domain plan (individual) | `DOMAIN_DAILY_SEND_LIMIT`, `DOMAIN_MONTHLY_SEND_LIMIT` | Buckets `plan-domain-day/month:<workspace>` (rolling 1 and 30 days) |
| Managed plan | `MANAGED_DAILY_SEND_LIMIT`, `MANAGED_MONTHLY_SEND_LIMIT` | Same pattern (used from PR3) |
| Company plans | `COMPANY_DAILY_SEND_LIMIT`, `COMPANY_MONTHLY_SEND_LIMIT` | The existing company buckets, combined with the company's own policy limits by taking the lower value |

Company Unlimited has no member limit, but it does have sending limits.

## Billed sending activation

Billed campaign sending starts only when the owner turns it on with `BILLING_SENDING_ACTIVATED`. It's fail-closed in every state:

| State | Campaign sending (Domain, Google, Managed) | Customer SMTP / own Resend key | Local capture | Checkout |
|---|---|---|---|---|
| `BILLING_SENDING_ACTIVATED` unset or not exactly `true` (**default, and production today**) | Refused for everyone: `BILLING_NOT_ACTIVATED`, even with a paid plan | Refused: `LEGACY_CONNECTION_RETIRED` | Works | Available only if Stripe is fully configured (below); a plan bought now starts working when sending is activated |
| `true`, configuration incomplete | Refused for everyone: `BILLING_ACTIVATION_INCOMPLETE` | Refused | Works | As above |
| `true`, configuration complete | Needs a paid, applicable plan (or a staff early-access grant for a company) | Refused | Works | Available |

The **configuration** checked at every send, without network calls:

- `BILLING_ENABLED=true`;
- `STRIPE_SECRET_KEY` is a test key (a live key only with `BILLING_LIVE_MODE=true`, which isn't approved);
- `STRIPE_WEBHOOK_SECRET` is set;
- `APP_PUBLIC_URL` is a public HTTPS origin;
- the four purchasable price IDs are set;
- the Domain and Company daily and monthly caps are set;
- `MANAGED_SENDING_ENABLED` isn't `true`.

These rules hold in every state:

- **The global suspension still comes first.** `CAMPAIGN_SENDING_SUSPENDED` and the database platform suspension still block everything, whatever the switch says.
- **Checkout needs the full Stripe configuration.** It refuses with 503 unless `BILLING_ENABLED`, a usable key, the webhook secret, the price and `APP_PUBLIC_URL` are all present.
- **No state allows retired connections or sending without a plan.**

### Development-only override

`BILLING_ENFORCEMENT=off` disables billing checks so the older isolated test suites can exercise retired SMTP connections. It is honoured **only** on a developer machine or an isolated test process, and it is ignored when:

- `NODE_ENV=production`; or
- any Railway variable is present (`RAILWAY_ENVIRONMENT_NAME`, `RAILWAY_ENVIRONMENT_ID`, `RAILWAY_PROJECT_ID`, `RAILWAY_SERVICE_ID`, `RAILWAY_DEPLOYMENT_ID` or `RAILWAY_ENVIRONMENT`). This covers production and staging alike.

When it's ignored, the staff readiness check reports it as a blocker. The isolated PostgreSQL runner sets it for the older suites. The billing suite, and the billing tests in `domain-onboarding-postgres`, run with enforcement on.

## Company & Team

- A paid Company plan is the `PLAN` source of the company entitlement. It provides:
  - every company feature;
  - the plan's member limit;
  - `COMPANY_PLAN_MAX_DOMAINS` domains (default 3, the existing company default);
  - the company sending caps.
- **Only the company Owner** can buy, change or cancel the plan. Admins can view billing. Employees never own the subscription.
- Without a plan a company can still use its profile, contacts, lists and campaign drafts. Domains, sender identities, invitations and sending need the plan, as before.

**Seat policy for Company Standard (10 seats):**

- The Owner, every other non-suspended member, and every pending invitation each hold a seat.
- A suspended member holds no seat. They lose access and sending immediately (the membership must be ACTIVE), and their membership and audit history are kept.
- Reactivating a member needs a free seat, so suspending cannot be used to exceed the limit.
- A downgrade never removes anyone. New invitations and reactivations stay blocked until the company is within its limit.
- Seat checks run under the same database lock as invitations.

## Domain Sending and the existing Resend account

Domain Sending reuses the existing campaign Resend integration unchanged:

- the backend-only management key `CAMPAIGN_RESEND_MANAGEMENT_KEY`;
- per-domain restricted sending keys;
- one shared signed webhook.

No new Resend account, key or integration is created.

Domain onboarding is gated in two places.

**1. The plan check.** Every onboarding step that would create something for the workspace in the account needs a paid Domain entitlement (Domain plan, Company plan or early access), refused with `DOMAIN_SENDING_SUBSCRIPTION_REQUIRED`. That covers:

- registering a new domain;
- adopting a domain that is already in the account;
- creating its restricted sending key;
- creating its connection.

Nothing is created or adopted without the plan.

**2. The capacity check, before a new domain is registered (`POST /domains`).**

- The account must have free, verified capacity. Resend's API doesn't report the tier or its domain limit, so the limit is `RESEND_DOMAIN_CAPACITY`, confirmed by the owner from the Resend dashboard.
- The domains in the account are counted live through the existing key (read-only, up to 1,000). Onboardings that have reserved a slot and are creating their domain (`DOMAIN_IN_FLIGHT`, not yet recorded) count as used.
- The count and the slot reservation are **one serialized step**, under a global database advisory lock. A concurrent onboarding waits, then sees the reservation, so two requests can never take the same final slot. The provider is contacted only after the reservation is committed.
- If the limit isn't set, the count can't be completed, or the account is full, the new domain is refused with `DOMAIN_CAPACITY_UNVERIFIED` or `DOMAIN_CAPACITY_REACHED`. Nothing is submitted, and domains already registered keep working.

Domains already in the account, such as the owner's three verified domains, count towards the limit. Nothing in the account (domains, keys, DNS, webhook) is changed by these checks.

Retired connections are handled as follows:

- New customer SMTP or own-key Resend connections can't be created or edited while billing is enforced (`LEGACY_CONNECTION_RETIRED`).
- Existing ones are kept untouched, but can't send. That includes the mailbox confirmation email.

EmailGenZ-managed Domain Sending connections are not retired:

- The Owner or an Admin can rename them, turn them on or off, and change their rate limits (`PATCH …/sending/relays/:id`).
- Their transport, key, domain, provider reference and webhook belong to domain setup and are refused with 409.
- A rename keeps the tested version. Any other change follows the normal connection-change rules: a new version, a retest, and running jobs paused.

The mailbox confirmation email is real email, so it needs the method's paid plan (`DOMAIN_SENDING_SUBSCRIPTION_REQUIRED`).

## Stripe

**Checkout.** Hosted Checkout in `subscription` mode, one subscription per plan. Duplicate-payment protection:

- **One attempt at a time:** checkout attempts for a workspace are serialized with a per-workspace lock, held while Stripe is read and the session is created.
- **Already subscribed:** a product the workspace already holds is refused with `ALREADY_SUBSCRIBED` (one company tier at a time). This uses both the stored rows and **Stripe's own subscription list**, so a payment that completed before its webhook arrived still counts.
- **One open session:** a workspace has at most one open Checkout. An open session for the same plan is reused (a double click opens one session). Any other open session is expired before a new one is created. Sessions expire after 30 minutes.
- **Unique attempt keys:** each attempt has its own Stripe idempotency key. The SDK reuses it only for network retries of that one call, so switching plans and retrying never collides.
- **Abandoned first payments:** an abandoned payment (`incomplete`) no longer blocks buying again. It's cancelled in Stripe first (its unpaid invoice is voided), so it can never be paid alongside the new subscription. This is audited as `billing.checkout.incomplete_cancelled`.
- **Nothing granted:** opening Checkout grants nothing.

**Customer portal.** Handles payment methods, invoices, cancel at period end, and switching between the two company tiers.

**Webhook.** `POST /api/webhooks/billing/stripe`.

- The signature is verified over the raw body, and events are deduplicated by event ID.
- For every event, the subscription is fetched from Stripe and written in one transaction, so event order doesn't matter.
- A subscription is ignored, with an audit record and no grant, if any of these apply:
  - the customer is unknown;
  - the workspace in its metadata doesn't match;
  - it has more than one item;
  - its price isn't configured;
  - it's a company plan in an individual workspace, or the reverse;
  - its plan isn't available yet (Managed Sending in PR1).
- If a subscription that already has a row is later refused (for example, it was switched to an unknown price in the portal), the row is marked ended at once, so it stops granting access immediately. The change is audited as `billing.subscription.revoked`. A later valid state restores it.
- Writes to one subscription are serialized with a per-subscription advisory lock. A state fetched from Stripe before the stored state (`syncedAt`) is never written over it.
- Only a concurrent delivery of the same event counts as a duplicate. Any other write conflict returns an error, so Stripe retries.

**Refresh from Stripe.** An Owner-only button re-reads all of the workspace's subscriptions, to repair missed webhooks.

**History.** Every change is written to `BillingAuditEvent`, which is append-only.

### Webhook events to enable

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.async_payment_failed`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `customer.subscription.paused`
- `customer.subscription.resumed`
- `invoice.paid`
- `invoice.payment_succeeded`
- `invoice.payment_failed`
- `invoice.payment_action_required`

## API

| Route | Who |
|---|---|
| `GET /api/billing/plans` | Any signed-in user |
| `GET /api/workspaces/:w/billing`, `GET …/billing/invoices` | Owner and Admin |
| `GET /api/workspaces/:w/billing/entitlements` | Any active member (sending methods only, no billing details) |
| `POST /api/workspaces/:w/billing/checkout`, `…/portal`, `…/sync` | Owner |
| `/api/company/:c/billing…` (same routes) | Company Owner manages; Admin views |
| `POST /api/webhooks/billing/stripe` | Stripe, authenticated by signature |
| `GET /api/platform/billing/readiness`, `GET /api/platform/billing/activation-check`, `GET /api/platform/billing/workspaces/:w` | EmailGenZ staff (`PLATFORM_ADMIN_USER_IDS`), read-only |

## Configuration

Values are never committed or shared in chat.

| Where | Variable | Notes |
|---|---|---|
| Railway | `BILLING_SENDING_ACTIVATED` | Unset (default): billed campaign sending is off and every send is refused. `true` only after the activation check passes and the owner approves. |
| Railway | `BILLING_ENABLED` | `true` shows Checkout and the portal. |
| Railway | `STRIPE_SECRET_KEY` | `sk_test_…` (or a restricted `rk_test_…`). A live key is refused unless `BILLING_LIVE_MODE=true`, which is not approved. |
| Railway | `STRIPE_WEBHOOK_SECRET` | `whsec_…` of the endpoint below. |
| Railway | `STRIPE_PRICE_GOOGLE`, `STRIPE_PRICE_DOMAIN`, `STRIPE_PRICE_MANAGED`, `STRIPE_PRICE_COMPANY_STANDARD`, `STRIPE_PRICE_COMPANY_UNLIMITED` | Test-mode monthly USD prices: $10, $20, $30, $50 and $100. |
| Railway | `APP_PUBLIC_URL` | The public HTTPS app origin, for example `https://email-campaign-os.vercel.app`. |
| Railway | `DOMAIN_DAILY_SEND_LIMIT`, `DOMAIN_MONTHLY_SEND_LIMIT`, `COMPANY_DAILY_SEND_LIMIT`, `COMPANY_MONTHLY_SEND_LIMIT`, (`MANAGED_*` for PR3) | Owner decision. Unset means that family cannot send. |
| Railway | `RESEND_DOMAIN_CAPACITY` | The domain limit of the existing Resend account's tier. Unset means new domains are refused. |
| Railway | `COMPANY_PLAN_MAX_DOMAINS` | Optional (default 3). |
| Railway | `MANAGED_SENDING_ENABLED` | Must stay `false` until PR3 is approved. |
| Never on Railway | `BILLING_ENFORCEMENT=off` | Development-only. Ignored on any Railway deployment and with `NODE_ENV=production`. |
| Vercel | None | Checkout is a server-side redirect, so no publishable key is used. |

### Stripe Dashboard (test mode)

1. Create five products, each with one recurring monthly USD price at the approved amount. Copy each price ID into the matching variable.
2. Add a webhook endpoint `https://<public app origin>/api/webhooks/billing/stripe` with the events listed above, and copy its signing secret.
3. Configure the customer portal:
   - allow updating payment methods;
   - allow viewing invoices;
   - set cancellation to **at period end**;
   - allow switching only between the two Company prices.
4. Call `GET /api/platform/billing/readiness` as staff. It must report `ready: true`. Then follow the [activation procedure](#activating-billed-sending). Both checks are read-only and create nothing.

## Database

Migration `20261217120000_billing_core` only adds; nothing is deleted.

- **New tables:** `BillingCustomer` (one Stripe customer per workspace) and `BillingAuditEvent`.
- **`Subscription` gains:** `product`, `stripePriceId`, `providerStatus`, `cancelAt`, `canceledAt`, `endedAt`, `latestInvoiceStatus`, `purchasedByUserId` and `syncedAt`.
- **`Subscription` loosens two rules:**
  - `planId` becomes optional, since the legacy `Plan` table is unused;
  - `billingCustomerId` is no longer unique (the unique index is dropped and the values are kept), so one customer can hold several subscriptions.

## Runbook

### Activating billed sending

Every step needs the owner's approval. Changing Railway variables is a production change.

1. Configure Stripe test mode and the variables in [Configuration](#configuration), leaving `BILLING_SENDING_ACTIVATED` **unset**. Campaign sending stays refused (`BILLING_NOT_ACTIVATED`), and the global suspension stays on.
2. Call `GET /api/platform/billing/activation-check` as staff. It runs every static check plus the live checks (Stripe prices, webhook endpoint and events, customer portal, Resend capacity, caps, safety settings). It changes nothing and returns no secrets.
3. Continue only if `readyToActivate` is `true`. Each failing item is listed in `checks`.
4. With approval, set `BILLING_SENDING_ACTIVATED=true` and redeploy. Run the activation check again: `activation.state` must be `ACTIVE`.
5. Campaign sending still needs the global suspension lifted (`CAMPAIGN_SENDING_SUSPENDED` and the database hold). That is a separate decision.

**To stop billed sending**, unset `BILLING_SENDING_ACTIVATED` (or set it to anything other than `true`). Every send is then refused at the next check: queued jobs pause at their next claim, and nothing resumes automatically. Subscriptions and billing data are unchanged.

### A misconfigured Stripe price removes access (L4)

**Symptom:** subscribers lose access after a Stripe event. Staff see `billing.subscription.ignored` with reason `UNKNOWN_PRICE`, followed by `billing.subscription.revoked`, in `GET /api/platform/billing/workspaces/:w`.

**Cause:** a `STRIPE_PRICE_*` value doesn't match the price on the subscriptions. For example, it was mistyped, or a price was replaced in Stripe. The mismatch fails closed: an unrecognised price never grants anything, and an existing row stops counting.

**Recovery:**

1. Correct the variable so it is the subscriptions' actual price ID, and redeploy. Never point it at a different price to "make it match".
2. Confirm with the activation check that every price matches.
3. Restore each affected workspace by re-reading Stripe. The workspace Owner presses **Refresh from Stripe** (`POST …/billing/sync`), or the next Stripe event for the subscription does it. A valid state clears `endedAt` and access returns at once.
4. Queued jobs that paused meanwhile stay paused until someone resumes them. Nothing resends automatically.

To change a plan's price in Stripe: add the new price, move subscriptions in Stripe, then update the variable. Until then, keep the old price ID configured.

### The migration times out on a lock

Migration `20261217120000_billing_core` runs as one atomic block with a 5-second lock timeout. If a long transaction holds `Subscription` or `Workspace`, the migration stops and **nothing is applied**, but Prisma records the attempt as failed and refuses later deploys. To recover:

1. Find and end the blocking transaction, or wait for it.
2. Run `npx prisma migrate resolve --rolled-back 20261217120000_billing_core`.
3. Redeploy.

Don't re-create the old unique index on `Subscription.billingCustomerId` once any Stripe customer has more than one subscription; it would fail.

### A domain onboarding stuck "in flight"

A process that stops after reserving a slot leaves its binding in `DOMAIN_IN_FLIGHT`, and the reservation keeps counting as used. The next check moves it to `SUPPORT_REQUIRED`. Support reconciles it with the existing read-only-by-default reconciliation tool. The reservation is released when the domain is recorded or the binding leaves `DOMAIN_IN_FLIGHT`.

### Rollback

1. Unset `BILLING_SENDING_ACTIVATED`: every campaign send is refused, and no data changes.
2. Set `BILLING_ENABLED=false`: Checkout and the portal close, and no data changes.
3. If the code is rolled back, keep the tables. They are unused by the previous code.
4. Sending suspension controls are independent of billing and stay as they are.

## Tests

| Suite | Coverage |
|---|---|
| `backend/test/billing-entitlements.test.cjs` (unit) | See the list below. |
| `backend/test/billing-postgres.cjs` (isolated PostgreSQL, fake Stripe, real signatures) | See the list below. |
| `backend/test/domain-onboarding-postgres.cjs` (isolated PostgreSQL, mock Resend) | See the list below. |

`billing-entitlements.test.cjs` covers:

- the plan matrix and every Google-source case;
- the paid/PAST_DUE rules and renewal grace (normal, delayed, bounded, failed payment, cancellation, ended);
- company tiers;
- the development-only override (refused on any Railway deployment and with `NODE_ENV=production`);
- every activation state, including that no state allows legacy or subscription-free sending;
- method detection, the price mapping and caps;
- Stripe key modes and webhook signatures.

`billing-postgres.cjs` covers:

- **Access:** Owner, Admin, other-role and outsider access, plus cross-workspace and cross-origin refusals.
- **Checkout:**
  - it grants nothing and creates exactly one customer;
  - a double click opens one session;
  - unique attempt keys;
  - retry after switching plans;
  - Stripe-side duplicates refused before the webhook;
  - abandoned payments cancelled;
  - no checkout without the webhook secret.
- **Webhooks:**
  - invalid or missing signatures, and duplicates;
  - out-of-order and stale events;
  - payment failure and recovery;
  - renewal, renewal grace, cancel at period end, and expiry;
  - unknown prices, foreign customers, workspace mismatches and extra items;
  - refused updates revoking access.
- **Billing management:** the portal, invoices (unsafe links dropped) and sync.
- **Dispatch:**
  - start, claim and the final provider check for Domain and Google jobs;
  - each activation state;
  - legacy connections;
  - one method never unlocking another;
  - capture never blocked;
  - the override refused on Railway and with `NODE_ENV=production`.
- **Caps:** fail closed when unset; a full daily bucket blocks.
- **Company plans:** Owner-only purchase; Company Standard seats, including suspended members, reactivation and downgrade; a company plan lapse blocking company sending.
- **Domain capacity:** OK, full, unknown tier, unreadable count, and no entitlement.
- **Connections:**
  - Domain Sending connections can be renamed and disabled;
  - managed settings are refused;
  - customer connections stay retired;
  - mailbox confirmation needs the plan.
- **Staff checks:** readiness and the activation check are staff-only, read-only, report what's missing, and include no secrets.

`domain-onboarding-postgres.cjs` (billing tests) covers:

- **The full job processor flow:**
  - not activated: refused at start;
  - no plan: refused;
  - plan: one message submitted;
  - activation withdrawn: paused at claim;
  - payment failure: paused at claim;
  - renewal 1 hour late: sent;
  - renewal 25 hours late: paused.
- **Adoption:** adopting an existing provider domain needs the plan, with no provider write or connection without it.
- **Concurrency:** concurrent onboardings with one free slot create exactly one domain, the other is refused with `DOMAIN_CAPACITY_REACHED`, and in-flight reservations hold their slot. The test fails if the capacity lock is removed.
