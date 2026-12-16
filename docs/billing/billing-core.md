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

It then requires the paid entitlement:

- `DOMAIN_SENDING_SUBSCRIPTION_REQUIRED`, `GOOGLE_SENDING_SUBSCRIPTION_REQUIRED` or `MANAGED_SENDING_SUBSCRIPTION_REQUIRED` when the method isn't paid;
- `LEGACY_CONNECTION_RETIRED` for retired connections.

A job that is already queued or scheduled re-checks at each step, so a lapse pauses it before the next message. Nothing is resent automatically.

All existing checks are unchanged:

- `CAMPAIGN_SENDING_SUSPENDED` and the database platform suspension;
- workspace suspension and platform approval;
- domain verification and sender confirmation;
- sender grants, active membership and role;
- company rules;
- quotas.

### Sending caps

Caps are never invented. If a family's caps aren't set, that family can't send (`PLAN_SENDING_LIMITS_NOT_CONFIGURED`).

| Family | Variables | Applied as |
|---|---|---|
| Domain plan (individual) | `DOMAIN_DAILY_SEND_LIMIT`, `DOMAIN_MONTHLY_SEND_LIMIT` | Buckets `plan-domain-day/month:<workspace>` (rolling 1 and 30 days) |
| Managed plan | `MANAGED_DAILY_SEND_LIMIT`, `MANAGED_MONTHLY_SEND_LIMIT` | Same pattern (used from PR3) |
| Company plans | `COMPANY_DAILY_SEND_LIMIT`, `COMPANY_MONTHLY_SEND_LIMIT` | The existing company buckets, combined with the company's own policy limits by taking the lower value |

Company Unlimited has no member limit, but it does have sending limits.

### Enforcement switch

Enforcement is **on by default**. Setting `BILLING_ENFORCEMENT=off` is honoured only when the process can show it is not production:

- a local or test `NODE_ENV`; or
- a Railway environment that isn't named `production…`.

A production process ignores the setting and the staff readiness check reports it. The isolated PostgreSQL runner sets it to `off` for the older suites, which exercise retired SMTP connections. The billing suite runs with enforcement on.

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

Before a **new** customer domain is registered in the account (`POST /domains` in `domain-onboarding.service.ts`), EmailGenZ checks two things:

1. The workspace holds a paid Domain entitlement (Domain plan, Company plan or early access).
2. The account has free, verified capacity. Resend's API doesn't report the tier or its domain limit, so:
   - the limit is `RESEND_DOMAIN_CAPACITY`, as confirmed by the owner from the Resend dashboard;
   - the domains currently in the account are counted live through the existing key (read-only, up to 1,000).

If the limit isn't set, the count can't be completed, or the account is full, the new domain is refused with `DOMAIN_CAPACITY_UNVERIFIED` or `DOMAIN_CAPACITY_REACHED`. Nothing is submitted. Domains already registered keep working.

Domains already in the account, such as the owner's three verified domains, count towards the limit.

Known limit: the capacity check is not serialized across workspaces. Several onboardings that start at the same moment could each see the last free slot. Resend's own account limit still refuses any domain beyond the tier. Set `RESEND_DOMAIN_CAPACITY` at or below the real tier limit.

Retired connections are handled as follows:

- New customer SMTP or own-key Resend connections can't be created or edited while billing is enforced (`LEGACY_CONNECTION_RETIRED`).
- Existing ones are kept untouched, but can't send. That includes the mailbox confirmation email.

## Stripe

**Checkout.** Hosted Checkout in `subscription` mode, one subscription per plan.

- Before a session is created, the backend refuses a product the workspace already holds live (one company tier at a time).
- Stripe idempotency keys stop duplicate customers and sessions.
- A workspace has at most one open Checkout. An open session for the same plan is reused. Any other open session is expired before a new one is created, so two tabs can't both be paid. Sessions expire after 30 minutes.
- Opening Checkout grants nothing.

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
| `GET /api/platform/billing/readiness`, `GET /api/platform/billing/workspaces/:w` | EmailGenZ staff (`PLATFORM_ADMIN_USER_IDS`), read-only |

## Configuration

Values are never committed or shared in chat.

| Where | Variable | Notes |
|---|---|---|
| Railway | `BILLING_ENABLED` | `true` shows Checkout and the portal. |
| Railway | `STRIPE_SECRET_KEY` | `sk_test_…` (or a restricted `rk_test_…`). A live key is refused unless `BILLING_LIVE_MODE=true`, which is not approved. |
| Railway | `STRIPE_WEBHOOK_SECRET` | `whsec_…` of the endpoint below. |
| Railway | `STRIPE_PRICE_GOOGLE`, `STRIPE_PRICE_DOMAIN`, `STRIPE_PRICE_MANAGED`, `STRIPE_PRICE_COMPANY_STANDARD`, `STRIPE_PRICE_COMPANY_UNLIMITED` | Test-mode monthly USD prices: $10, $20, $30, $50 and $100. |
| Railway | `APP_PUBLIC_URL` | The public HTTPS app origin, for example `https://email-campaign-os.vercel.app`. |
| Railway | `DOMAIN_DAILY_SEND_LIMIT`, `DOMAIN_MONTHLY_SEND_LIMIT`, `COMPANY_DAILY_SEND_LIMIT`, `COMPANY_MONTHLY_SEND_LIMIT`, (`MANAGED_*` for PR3) | Owner decision. Unset means that family cannot send. |
| Railway | `RESEND_DOMAIN_CAPACITY` | The domain limit of the existing Resend account's tier. Unset means new domains are refused. |
| Railway | `COMPANY_PLAN_MAX_DOMAINS` | Optional (default 3). |
| Railway | `MANAGED_SENDING_ENABLED` | Must stay `false` until PR3 is approved. |
| Railway (non-production only) | `BILLING_ENFORCEMENT=off` | Local and staging override only. Ignored in production. |
| Vercel | None | Checkout is a server-side redirect, so no publishable key is used. |

### Stripe Dashboard (test mode)

1. Create five products, each with one recurring monthly USD price at the approved amount. Copy each price ID into the matching variable.
2. Add a webhook endpoint `https://<public app origin>/api/webhooks/billing/stripe` with the events listed above, and copy its signing secret.
3. Configure the customer portal:
   - allow updating payment methods;
   - allow viewing invoices;
   - set cancellation to **at period end**;
   - allow switching only between the two Company prices.
4. Call `GET /api/platform/billing/readiness` as staff. It must report `ready: true`. The check is read-only and creates nothing.

## Database

Migration `20261217120000_billing_core` only adds; nothing is deleted.

- **New tables:** `BillingCustomer` (one Stripe customer per workspace) and `BillingAuditEvent`.
- **`Subscription` gains:** `product`, `stripePriceId`, `providerStatus`, `cancelAt`, `canceledAt`, `endedAt`, `latestInvoiceStatus`, `purchasedByUserId` and `syncedAt`.
- **`Subscription` loosens two rules:**
  - `planId` becomes optional, since the legacy `Plan` table is unused;
  - `billingCustomerId` is no longer unique (the unique index is dropped and the values are kept), so one customer can hold several subscriptions.

## Rollback

1. Set `BILLING_ENABLED=false`. Checkout and the portal close, and no data changes.
2. If the code is rolled back, keep the tables. They are unused by the previous code.
3. Sending suspension controls are independent of billing and stay as they are.

## Tests

| Suite | Coverage |
|---|---|
| `backend/test/billing-entitlements.test.cjs` (unit) | The plan matrix, every Google-source case, the paid/PAST_DUE rules, company tiers, the enforcement switch (refused in production), method detection, the price mapping, caps, Stripe key modes and webhook signatures. |
| `backend/test/billing-postgres.cjs` (isolated PostgreSQL, fake Stripe, real signatures) | See the list below. |

`billing-postgres.cjs` covers:

- **Access:** Owner, Admin, other-role and outsider access, plus cross-workspace and cross-origin refusals.
- **Checkout:** it grants nothing, and creates exactly one customer.
- **Webhooks:**
  - invalid or missing signatures, and duplicates;
  - out-of-order events;
  - payment failure and recovery;
  - renewal, cancel at period end, and expiry;
  - unknown prices, foreign customers, workspace mismatches and extra items.
- **Billing management:** the portal, invoices (unsafe links dropped) and sync.
- **Dispatch:** the check, the per-recipient claim and the final provider check for Domain jobs; legacy connections; one method never unlocking another; capture never blocked.
- **Caps:** fail closed when unset; a full daily bucket blocks.
- **The off switch:** ignored in production.
- **Company plans:**
  - Owner-only purchase;
  - Company Standard seats, including suspended members, reactivation and downgrade;
  - a company plan lapse blocking company sending.
- **Domain capacity:** OK, full, unknown tier, unreadable count, and no entitlement.
- **Staff readiness:** staff-only and read-only.
