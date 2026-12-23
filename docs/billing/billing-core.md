# Billing core (PR1)

How EmailGenZ subscriptions, sending entitlements and Paddle billing work, and what must be configured before they are used. Paddle Billing (Merchant of Record) replaces the earlier Stripe integration. It is configured for the Paddle **sandbox** only; live needs Paddle's approval and the owner's (see [Sandbox and live never mix](#sandbox-and-live-never-mix)). Company Google mailboxes (PR2) are not part of PR1. Managed Sending is described in [Managed Sending](../sending/managed-sending.md).

## Plans

| Plan | Price (set in Paddle) | Unlocks | Bought in |
|---|---:|---|---|
| Google Sending | $10 / month | Google mailbox sending | Individual workspace |
| Domain Sending | $20 / month | Sending from the customer's own verified domain through EmailGenZ's Resend account, plus Google | Individual workspace |
| Managed Sending | $30 / month | Sending from an address on EmailGenZ's shared sending domain, plus Google. On sale only once its own configuration is complete (see below). | Individual workspace |
| Company Standard | $50 / month | Company & Team for up to 10 members, Domain Sending, Google | Company workspace |
| Company Unlimited | $100 / month | Company & Team with no member limit, Domain Sending, Google | Company workspace |

Each plan maps to a Paddle price ID (`pri_…`) set in the environment, and screens show Paddle's own amount (the approved list price is shown until it is read). The approved monthly amount of each plan is fixed in the code (`expectedMonthlyCents` in `backend/src/billing/catalog.ts`): the readiness and activation checks confirm each price is an active, monthly (every 1 month), USD price of exactly that amount with no trial, and checkout stays closed (`BILLING_NOT_READY`) if one doesn't match. Changing an amount is therefore a code change and a deploy, not only a Paddle change.

## Entitlements

Entitlements are calculated from the subscription rows at every check. They are never stored, so nothing can go stale.

- A subscription counts as **paid** only if it is ACTIVE or TRIALING, has not ended, and its paid-through date is in the future. PAST_DUE, UNPAID, INCOMPLETE and CANCELED are never paid, so a failed payment blocks that source immediately.
- **Renewal grace (24 hours).** Paddle renews a subscription at its period end and reports it by notification moments later. An ACTIVE or TRIALING subscription that is set to renew keeps access for at most 24 hours after its stored period end, so a delayed notification doesn't pause running campaigns. There is no grace for a failed payment (PAST_DUE), a cancellation that takes effect at or before the end of the current period, an ended subscription, or anything not ACTIVE/TRIALING. A cancellation scheduled for a later period doesn't remove the grace for the renewal that is due now, but the grace never runs past the cancellation date. After 24 hours without a renewal, access stops.
- **Domain** is granted by a Domain plan or a Company plan. **Managed** is granted only by a Managed plan. **Google** is granted by a Google plan, or included with Domain, Managed or a Company plan.
- Each method lists every source that grants it, for example "Google: Standalone + Included with Domain Sending". Cancelling, failing or expiring one source removes only that source. Google stays available while any valid source remains.
- Included Google access is never a Paddle subscription or a charge.
- A staff-issued Company early-access grant is **not** a paid plan and never grants a sending method. It still unlocks company features in the Company module, but campaign sending needs a paid plan while billing is enforced (no subscription-free sending).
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
| Managed plan | `MANAGED_DAILY_SEND_LIMIT`, `MANAGED_MONTHLY_SEND_LIMIT` | Same pattern |
| Company plans | `COMPANY_DAILY_SEND_LIMIT`, `COMPANY_MONTHLY_SEND_LIMIT` | The existing company buckets, combined with the company's own policy limits by taking the lower value |

Company Unlimited has no member limit, but it does have sending limits.

## Billed sending activation

Billed campaign sending starts only when the owner turns it on with `BILLING_SENDING_ACTIVATED`. It's fail-closed in every state:

| State | Campaign sending (Domain, Google, Managed) | Customer SMTP / own Resend key | Local capture | Checkout |
|---|---|---|---|---|
| `BILLING_SENDING_ACTIVATED` unset or not exactly `true` (**default, and production today**) | Refused for everyone: `BILLING_NOT_ACTIVATED`, even with a paid plan | Refused: `LEGACY_CONNECTION_RETIRED` | Works | Open to every signed-in customer once the configuration is complete (see Public checkout). Paying does not lift the block. |
| `true`, configuration incomplete | Refused for everyone: `BILLING_ACTIVATION_INCOMPLETE` | Refused | Works | Closed (the same configuration is incomplete) |
| `true`, configuration complete | Needs a paid, applicable plan (an early-access grant is not enough) | Refused | Works | Open, if Paddle is fully configured (below) |

Plans go on sale as soon as the billing configuration is complete, before billed sending is activated. A customer can then pay for a plan that cannot send yet; the plan's other features (Company & Team, members) work immediately.

The **configuration** checked at every send, without network calls:

- `BILLING_ENABLED=true`;
- `PADDLE_ENVIRONMENT` and `PADDLE_API_KEY` agree (sandbox key with `sandbox`; a live key only with `production` **and** `BILLING_LIVE_MODE=true`, which isn't approved);
- `PADDLE_CLIENT_TOKEN` matches that environment;
- `PADDLE_WEBHOOK_SECRET` is set;
- `APP_PUBLIC_URL` is a public HTTPS origin;
- the price IDs of every plan on sale (`PADDLE_PRICE_*`) are set: the four always-on plans, plus Managed Sending once it is on sale;
- the Domain and Company daily and monthly caps are set;
- the development-only override (`BILLING_ENFORCEMENT=off`) isn't in effect.

These rules hold in every state:

- **The global suspension still comes first.** `CAMPAIGN_SENDING_SUSPENDED` and the database platform suspension still block everything, whatever the switch says.
- **Checkout needs the full Paddle configuration, not activation.** It refuses with 503 unless the billing configuration is complete (see Public checkout; the refusal code is `BILLING_NOT_ACTIVATED`), the plan's Paddle price matches the approved monthly USD amount and a notification destination at the webhook URL exists, is active and receives every required event (`BILLING_NOT_READY`; read-only, a pass is reused for 5 minutes per plan).
- **No state allows retired connections or sending without a plan.**

### Public checkout

Plans are on sale to every signed-in customer as soon as the billing configuration is complete (`BILLING_ENABLED=true`, usable Paddle credentials, the client token, the webhook secret, the four purchasable price IDs, `APP_PUBLIC_URL` and the plan caps). There is no user allowlist. `PLATFORM_ADMIN_USER_IDS` is for staff tools only and never restricts or opens checkout. Checkout does **not** depend on `BILLING_SENDING_ACTIVATED`:

- Buying a plan never lifts the sending block. Until billed sending is activated, every campaign send is refused (`BILLING_NOT_ACTIVATED`), and `CAMPAIGN_SENDING_SUSPENDED` applies on top.
- **A successful payment never lifts the sending suspension.** `CAMPAIGN_SENDING_SUSPENDED` (and the database platform hold) and `BILLING_SENDING_ACTIVATED` are independent of payment: paying for a plan changes neither.
- Each subscription records whether it was bought in the Paddle sandbox or in production (`livemode`). A sandbox subscription counts only while billing runs in the Paddle sandbox. With sandbox billing, a Paddle test card therefore unlocks plan features (Company & Team, members) for any customer, but never sending.
- Once production is configured, no sandbox subscription counts for anyone, and subscriptions from the retired Stripe integration never count. See [Moving from sandbox to live](#moving-from-sandbox-to-live) for what happens to sandbox data when switching.

### Development-only override

`BILLING_ENFORCEMENT=off` disables billing checks so the older isolated test suites can exercise retired SMTP connections (so, on a developer machine with the override, retired connections can send; this is the override's purpose and is why it is refused everywhere else). It is honoured **only** on a developer machine or an isolated test process, and it is ignored when:

- `NODE_ENV=production`; or
- any Railway variable is present (`RAILWAY_ENVIRONMENT_NAME`, `RAILWAY_ENVIRONMENT_ID`, `RAILWAY_PROJECT_ID`, `RAILWAY_SERVICE_ID`, `RAILWAY_DEPLOYMENT_ID` or `RAILWAY_ENVIRONMENT`). This covers production and staging alike.

When it's ignored, the staff readiness check reports it as a blocker. The isolated PostgreSQL runner sets it for the older suites. The billing suite, and the billing tests in `domain-onboarding-postgres`, run with enforcement on.

## Company & Team

**Buying a company.** Company & Team is open to every signed-in user (`COMPANY_MODULE_ENABLED=false` is only an emergency off switch). A customer creates a company by buying a Company plan: `POST /api/company/purchase` creates a hidden company with **no members** and a `CompanyPurchase` (PENDING), then opens Checkout (the buyer accepts the legal terms there, and the acceptance is recorded). When the verified Paddle notification (or the purchaser's `POST /api/company/purchases/:id/refresh`) shows the Company plan paid, the buyer becomes Owner in the same transaction. This happens only if the paid subscription was bought by that user; a sandbox subscription counts only while billing runs in the Paddle sandbox. A guarded PENDING → ACTIVATED update means repeated or concurrent notifications cannot add a second Owner. An unpaid, failed or abandoned first payment leaves the purchase pending; buying again reuses it. Direct creation without a plan (`POST /api/company`) is for EmailGenZ staff only.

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

**1. The plan check.** Every onboarding step that would create something for the workspace in the account needs a paid Domain entitlement (a Domain plan or a Company plan; early access is not enough), refused with `DOMAIN_SENDING_SUBSCRIPTION_REQUIRED`. That covers:

- registering a new domain;
- adopting a domain that is already in the account;
- creating its restricted sending key;
- creating its connection.

Nothing is created or adopted without the plan.

**2. The capacity check, before a new domain is registered (`POST /domains`).**

- The account must have free, verified capacity. Resend's API doesn't report the tier or its domain limit, so the limit is `RESEND_DOMAIN_CAPACITY`, confirmed by the owner from the Resend dashboard.
- The domains in the account are counted live through the existing key (read-only, up to 1,000). Onboardings that have reserved a slot and may be creating their domain right now count as used: `DOMAIN_IN_FLIGHT`, not yet recorded, **and** the setup lease that made the reservation is still live (2 minutes, renewed when the slot is reserved).
- **Abandoned reservations expire.** Once that lease has lapsed (for example after a crash), the attempt is over: the domain either exists in the account and is counted there, or was never created. Either way the reservation stops counting, so a slot is never held indefinitely.
- The count and the slot reservation are **one serialized step**, under a global capacity lease (a `SendRateBucket` row `resend-domain-capacity-lease` with a random token and a 150-second expiry). No database transaction or connection is held while waiting or while Resend is counted. The reservation is committed only if the capacity lease and the setup lease are both still held (compare-and-set), so a concurrent onboarding claims the lease afterwards, sees the reservation, and two requests can never take the same final slot. A crashed holder's lease expires. The provider is contacted only after the reservation is committed.
- The setup lease is **renewed before waiting** for the capacity lease, and the wait is bounded to 30 seconds (polling, no connection held). If Resend's shared pacing refuses the count, the result is also `PROVIDER_SETUP_BUSY`, not `DOMAIN_CAPACITY_UNVERIFIED`. After that the customer sees `PROVIDER_SETUP_BUSY` ("wait a little, then check again") and nothing is submitted. The reservation itself only succeeds while the lease is still held (compare-and-set on its token and expiry).
- If the limit isn't set, the count can't be completed, or the account is full, the new domain is refused with `DOMAIN_CAPACITY_UNVERIFIED` or `DOMAIN_CAPACITY_REACHED`. Nothing is submitted, and domains already registered keep working.

Domains already in the account, such as the owner's three verified domains, count towards the limit. Nothing in the account (domains, keys, DNS, webhook) is changed by these checks.

Retired connections are handled as follows:

- New customer SMTP or own-key Resend connections can't be created or edited while billing is enforced (`LEGACY_CONNECTION_RETIRED`).
- Existing ones are kept untouched, but can't send. That includes the mailbox confirmation email.

EmailGenZ-managed Domain Sending connections are not retired:

- The Owner or an Admin can rename them, turn them on or off, and change their rate limits (`PATCH …/sending/relays/:id`).
- Their transport, key, domain, provider reference and webhook belong to domain setup and are refused with 409.
- A rename keeps the tested version. Any other change follows the normal connection-change rules: a new version, a retest, and running jobs paused.

The mailbox confirmation email is real email, so it needs the method's paid plan (`DOMAIN_SENDING_SUBSCRIPTION_REQUIRED`). It does **not** need billed campaign sending to be activated: verifying a sender is setup, not a campaign. It stays limited to legitimate verification:

- one message, to the sender address being verified, carrying only the confirmation link;
- at most one per sender per minute;
- only through a tested connection on a verified owned domain;
- still subject to the platform, workspace and environment suspensions (during `CAMPAIGN_SENDING_SUSPENDED` only if `SENDER_CONFIRMATION_DURING_SUSPENSION=true` is set for Domain Sending).


## Paddle

Paddle Billing is the payment provider. Paddle is the Merchant of Record: it runs checkout, tax, receipts, invoices, failed-payment retries (dunning) and the customer portal. EmailGenZ stores only Paddle IDs and subscription state, never card details. The backend talks to Paddle's REST API with a plain HTTP client (no SDK): every call is bounded to 15 seconds, and errors carry only the HTTP status and Paddle's error code, never the API key or customer data. The base URL is `sandbox-api.paddle.com` for the sandbox and `api.paddle.com` for production.

### Sandbox and live never mix

The code enforces this in five places:

1. **Credentials must agree.** `PADDLE_ENVIRONMENT=sandbox` is valid only with an API key of the form `pdl_sdbx_apikey_…`; `production` only with `pdl_live_apikey_…`. Anything else is `INVALID` and billing stays off. The client token must match too (`test_…` for sandbox, `live_…` for production), otherwise it is withheld and checkout does not open.
2. **Live needs the owner's switch.** Production credentials are usable only with `BILLING_LIVE_MODE=true`. The reverse is refused as well: a sandbox setup with `BILLING_LIVE_MODE=true` is unusable (staff readiness reports it as a blocker), because sandbox purchases would then grant nothing.
3. **Customers are per environment.** A Paddle customer is stored per user **and** environment (`PaddleCustomer`), so a sandbox customer ID is never used against production.
4. **Every purchase records its environment.** Each checkout stores the environment it was created in, and a subscription is linked to a checkout only when that environment matches the one currently configured. `Subscription.livemode` is true only for production purchases.
5. **Entitlements honour the right rows.** While billing runs in the sandbox, `PADDLE` subscriptions count. Once production is configured (or no usable setup exists), only `livemode=true` subscriptions count: no sandbox subscription grants anything to anyone. Rows from the retired Stripe integration never count in either case.

Live additionally needs Paddle's own approval of the account and the website domain, and the owner's approval. Neither is assumed: until the owner has both and sets `BILLING_LIVE_MODE=true`, production credentials do nothing.

### Checkout

Checkout is created by the backend and paid in Paddle's overlay. Opening checkout grants nothing.

1. **Legal acceptance.** The Owner ticks the box accepting the Terms of Service, Refund & Cancellation Policy and Acceptable Use Policy. The browser sends `acceptTerms: true` and the exact `legalVersion` it showed. A missing acceptance is refused (400), and an out-of-date version is refused (409) so nobody is recorded as accepting text they never saw. After the other checks pass, the acceptance is recorded (`User.legalVersion` / `legalAcceptedAt` and a `LegalAcceptance` row with context `CHECKOUT`).
2. **Backend creates the transaction.** After the readiness checks below, the backend finds or creates the Paddle customer for the buyer (one per user and environment; an existing Paddle customer with the same email is reused) and creates a Paddle transaction for the plan's price with `collection_mode: automatic` and `custom_data` (`checkoutId`, `workspaceId`, `product`, `purchasedBy`). It stores a `BillingCheckout` row (status `OPEN`) and returns the transaction ID, the Paddle environment and the public client token.
3. **Paddle.js overlay.** The browser loads Paddle.js from `cdn.paddle.com` only when a checkout is opened, and opens the overlay for that transaction. The client token comes from the public `GET /api/billing/client-config`, and only while checkout is open.
4. **Access starts only after the backend has verified the payment with Paddle.** The subscription is written when a Paddle notification arrives (or when the Owner presses **Refresh**, or the Company purchaser's refresh): the backend re-reads the subscription from Paddle and links it to the `BillingCheckout` that created it. The checkout ID in `custom_data` is only a lookup key: the link is accepted only if that transaction belongs to the same Paddle customer, created that subscription, and was made in the current environment. A subscription that cannot be traced to one of EmailGenZ's own checkouts grants nothing (`billing.subscription.ignored`, reason `UNKNOWN_CHECKOUT`). After the overlay reports completion the screen polls for the plan to show as paid and offers **Refresh now**.
5. **Default payment link.** Paddle's emailed payment links go to `<APP_PUBLIC_URL>/billing/pay?_ptxn=<transaction id>`. That page opens the same overlay for a transaction EmailGenZ created. It grants nothing by itself either.

**Before a transaction is created** (all read-only against Paddle until the last step):

- Billing must be enabled and fully configured, or the call is refused with 503 `BILLING_NOT_ACTIVATED` (the code name is historical: it means "billing configuration incomplete", see Public checkout). Only the Owner may buy (`BILLING_OWNER_REQUIRED`), and the plan must be purchasable for that workspace kind (individual plans in a personal workspace, Company plans in a company).
- **Readiness of the plan** (`BILLING_NOT_READY`, 503): the plan's Paddle price must be active, monthly (every 1 month), USD, exactly the approved amount, and have no trial. A notification destination must exist at `<APP_PUBLIC_URL>/api/webhooks/billing/paddle`, be active, and subscribe to every required event. A pass is reused for 5 minutes per plan; a failure is re-checked on the next attempt.
- **Rate limit:** 10 checkout attempts per workspace per hour.

**Duplicate-payment protection:**

- **One attempt at a time.** Attempts for a workspace are serialized with a short lease (a `SendRateBucket` row `billing-checkout-lease:<workspace>` holding a random token and an expiry). No database transaction is held open during Paddle requests. The lease lasts 3 minutes and is renewed before each Paddle step. A second tab waits up to 25 seconds, then gets `CHECKOUT_IN_PROGRESS`. A crashed attempt's lease simply expires.
- **Already subscribed.** A plan the workspace already holds (status active, trialing, past due or paused, not ended) is refused with `ALREADY_SUBSCRIBED`; a company can hold one Company tier at a time. This checks both the stored rows and **Paddle's own subscription list** for the buyer's customer (read page by page in full), so a payment that completed before its notification arrived still counts, and that subscription is synced first. A list that cannot be read completely fails with 503 and nothing is created.
- **Earlier open checkouts.** Each earlier `OPEN` checkout of the workspace for the same plan (or either Company tier) is read from Paddle. If its transaction is `draft` or `ready` it is cancelled at Paddle and marked superseded (`billing.checkout.superseded`). If Paddle refuses to cancel it (a payment is under way), or its status is `paid`, `completed`, `billed`, `past_due` or anything unrecognised, the new attempt is refused with `PAYMENT_IN_PROGRESS` (audited as `billing.checkout.payment_in_progress` with the reason) and nothing new is created. A paid one is synced first so the plan appears.
- **Mispriced subscriptions still count.** A subscription is matched to a plan by its price **or** by the product EmailGenZ wrote into its `custom_data`, so a misconfigured price ID never hides it from the duplicate check.
- Each step is audited as it happens, outside any transaction, so a later refusal doesn't erase it.

### Notifications (webhooks)

Paddle's notification destination calls `POST /api/webhooks/billing/paddle`.

1. **Signature verification.** The `Paddle-Signature` header has the form `ts=<unix seconds>;h1=<hex>`. The backend computes HMAC-SHA256 of `<ts>:<raw body>` with `PADDLE_WEBHOOK_SECRET` over the exact raw bytes (the route keeps the body as a buffer, limit 512 KB) and compares in constant time. Several `h1` values are accepted so a secret can be rotated. The timestamp must be within **5 minutes (300 seconds)** of the server clock, which blocks replays. A missing or bad signature gets 400 `INVALID_SIGNATURE`; a missing secret gets 503.
2. **Stored, then answered.** A verified notification must carry an `evt_…` event ID. It is stored in `BillingNotification` with only its IDs (event type, subscription ID, transaction ID), never the payload, and the endpoint answers 200 at once. Processing happens afterwards, so a slow Paddle API call never makes Paddle retry. Event types with no subscription or transaction are stored already processed.
3. **Duplicate protection.** The event ID is the primary key. A second delivery of the same event is acknowledged with 200 and ignored. Because processing always re-reads the current state from Paddle, duplicate and out-of-order deliveries cannot move a subscription backwards.
4. **Worker.** A timer runs every 5 seconds (and is kicked on each arrival). It claims up to 10 due notifications at a time with `FOR UPDATE SKIP LOCKED` (so several backend processes never process the same one), re-reads the transaction and/or subscription from Paddle, and writes the subscription in one transaction.
5. **Retry and backoff.** A claim counts as an attempt and reserves the notification for 2 minutes. On failure the notification is retried after `min(30 s × 2^(attempt−1), 1 hour)`: 30 s, 1, 2, 4, 8, 16, 32 minutes, then hourly. After **12 attempts** (about 5 hours) it is marked failed and no longer retried. `lastError` keeps only a short code (for example `PADDLE_404`), never a response body.
6. **Failure alert.** A notification that exhausts its attempts writes the audit event `billing.notification.failed` and adds a blocker to the staff readiness check ("N Paddle notification(s) failed processing after 12 attempts and are not resolved"), which also keeps `readyToActivate` false. A failure stops counting only when its subscription has since been read from Paddle successfully, or when staff acknowledge it with a reason. It never expires by age, and failed rows are never deleted. The affected workspace is repaired by the Owner pressing **Refresh from Paddle** (see the runbook).

**What a notification does when processed:**

- The subscription is written only when it belongs to a known checkout, its Paddle customer matches the checkout's, it has exactly one item, and that item's price is one of the configured plan prices, the plan is available (Managed Sending is not yet) and matches the workspace kind (company plan in a company workspace, individual plan otherwise). Otherwise it is ignored with an audit record (`billing.subscription.ignored`, with a reason such as `UNKNOWN_CHECKOUT`, `CUSTOMER_MISMATCH`, `UNKNOWN_PRICE`, `UNEXPECTED_ITEMS`, `PLAN_NOT_AVAILABLE`, `PLAN_NOT_FOR_WORKSPACE`, `WORKSPACE_MISMATCH` or `STALE_STATE`).
- If a subscription that already has a row is later refused for one of the reasons above (for example it was moved to an unknown price), the row is marked ended at once so it stops granting access, audited as `billing.subscription.revoked`. A later valid state restores it.
- Writes to one subscription are serialized with a per-subscription advisory lock, and a state read from Paddle before the stored state (`syncedAt`) is never written over it.
- A failed or past-due transaction is audited as `billing.payment.failed`. A transaction that Paddle reports as cancelled closes its `OPEN` checkout.

### Notification events to enable

The notification destination must subscribe to exactly these events (the readiness check compares against this list). Each event only triggers a re-read from the Paddle API.

- `subscription.created`
- `subscription.activated`
- `subscription.updated`
- `subscription.canceled`
- `subscription.past_due`
- `subscription.paused`
- `subscription.resumed`
- `subscription.trialing`
- `transaction.completed`
- `transaction.paid`
- `transaction.payment_failed`
- `transaction.past_due`

### Managing a subscription

All of these are Owner-only (company: the company Owner) unless stated, require billing to be enabled, and apply only to the workspace's own `PADDLE` subscriptions. Management calls are rate-limited (30 per workspace per hour; invoices 60; refresh 10). After each change the subscription is re-read from Paddle and stored.

- **Plan changes.** Within a family only: Google Sending and Domain Sending, or Company Standard and Company Unlimited (Managed Sending is not available). The subscription must be `ACTIVE` and not set to cancel; the target plan must not already be held; a move to Company Standard is refused while the company has more than 10 active members (`MEMBER_LIMIT_EXCEEDED`); and the target price must pass the same readiness check as a purchase. An **upgrade** is charged now, prorated (`prorated_immediately`). A **downgrade** takes effect now and the difference is credited on the next bill (`prorated_next_billing_period`). A preview request asks Paddle what would be charged (charge now, next amount, next billing date) and changes nothing.
- **Cancel at period end.** Asks Paddle to cancel at the next billing period. Access continues until the paid-through date, then the subscription ends. Nothing renews. Repeating the request is harmless.
- **Resume.** Removes a scheduled cancellation before it takes effect.
- **Customer portal.** Creates a temporary Paddle portal session on demand (never stored) for the workspace's subscriptions; the Owner uses it for payment methods and receipts. The returned URL must be an https `paddle.com` address, otherwise it is refused.
- **Invoices (Owner or Admin).** Lists the Paddle transactions of the workspace's subscriptions, newest first (up to 30): number, status, amount, period, plan. A **PDF** link is offered only for paid or completed transactions that have an invoice number. The PDF link is fetched from Paddle on request after confirming the transaction belongs to this workspace, is temporary, and must be https.
- **Refresh from Paddle.** An Owner-only button re-reads all of the workspace's subscriptions and open checkouts from Paddle, to repair a missed or exhausted notification.
- **Payment failure.** When a renewal payment fails Paddle reports the subscription as `past_due`. It is stored as `PAST_DUE`, which is never paid, so the source stops granting access immediately and `latestInvoiceStatus` shows `payment_failed`. Retrying the payment (dunning) and customer emails are run by Paddle and must be enabled in the Paddle dashboard. When a retry succeeds Paddle reports the subscription active again and access returns on the next notification or refresh. A `paused` subscription is stored as `UNPAID` and likewise grants nothing.
- **Renewal.** Paddle renews at the period end and reports it by notification. The stored period end advances when that notification is processed; the 24-hour renewal grace (see Entitlements) covers a delayed notification.
- **Expiration.** A cancelled subscription is stored as `CANCELED` and marked ended (the cancellation date, or the time it was read), so it stops counting.

**History.** Every change is written to `BillingAuditEvent`, which is append-only.

## API

| Route | Who |
|---|---|
| `GET /api/billing/plans` | Any signed-in user |
| `GET /api/billing/client-config` | Public (Paddle environment and public client token, only while checkout is open) |
| `GET /api/workspaces/:w/billing` | Owner and Admin |
| `GET /api/workspaces/:w/billing/entitlements` | Any active member (sending methods only, no billing details) |
| `GET …/billing/invoices`, `GET …/billing/invoices/:t/pdf` | Owner and Admin |
| `POST …/billing/checkout`, `…/portal`, `…/sync`, `…/cancel`, `…/resume`, `…/change-plan` | Owner |
| `/api/company/:c/billing…` (same routes) | Company Owner manages; Admin views |
| `POST /api/company/purchase` | Any signed-in user (creates a pending company and opens checkout) |
| `POST /api/company/purchases/:c/refresh` | The purchaser of that pending company |
| `POST /api/webhooks/billing/paddle` | Paddle, authenticated by signature |
| `GET /api/platform/billing/readiness`, `GET /api/platform/billing/activation-check`, `GET /api/platform/billing/workspaces/:w`, `GET /api/platform/billing/notifications/failed` | EmailGenZ staff (`PLATFORM_ADMIN_USER_IDS`), read-only |
| `POST /api/platform/billing/notifications/:eventId/acknowledge` `{reason}` | EmailGenZ staff; same-origin only; audited as `billing.notification.acknowledged` |

## Configuration

Values are never committed or shared in chat. Everything below is set in the Railway backend service. Vercel (the frontend) needs **no** billing variable: the browser receives the public client token from `GET /api/billing/client-config`, and only while checkout is open.

| Variable | Purpose | Sandbox value | Production value | Required | Secret? |
|---|---|---|---|---|---|
| `BILLING_ENABLED` | Turns billing on: checkout, portal, invoices. | `true` | `true` | Yes, to sell | No |
| `PADDLE_ENVIRONMENT` | Which Paddle environment the credentials belong to. | `sandbox` | `production` | Yes | No |
| `PADDLE_API_KEY` | Server-side Paddle API key. | `pdl_sdbx_apikey_…` | `pdl_live_apikey_…` | Yes | **Secret** |
| `PADDLE_CLIENT_TOKEN` | Client-side token for Paddle.js. | `test_…` | `live_…` | Yes | Public by design |
| `PADDLE_WEBHOOK_SECRET` | Secret key of the notification destination; verifies signatures. Paddle documents only the `pdl_ntfset_` prefix, so any printable ASCII after it is accepted, including `+`, `/` and `=`; spaces, control characters and non-ASCII are refused. Copy it unchanged: it is used as-is, never decoded. | `pdl_ntfset_…` | `pdl_ntfset_…` (the live destination's own secret) | Yes | **Secret** |
| `PADDLE_PRICE_GOOGLE`, `PADDLE_PRICE_DOMAIN`, `PADDLE_PRICE_COMPANY_STANDARD`, `PADDLE_PRICE_COMPANY_UNLIMITED` | Paddle price IDs of the four purchasable plans. | `pri_…` of the sandbox monthly USD prices: $10, $20, $50, $100 | `pri_…` of the live prices | Yes (all four) | No |
| `PADDLE_PRICE_MANAGED` | Price ID for Managed Sending. | The Managed Sending sandbox price | The live price | Only to sell Managed Sending | No |
| `APP_PUBLIC_URL` | Public HTTPS origin of the app, no path, for example `https://email-campaign-os.vercel.app`. Used for the webhook URL check and the default payment link. | The public origin | The public origin | Yes | No |
| `BILLING_LIVE_MODE` | Owner's switch for live payments. Production credentials are refused unless exactly `true`; with sandbox credentials it must be unset. | Unset | `true`, only after Paddle approval and the owner's approval | Only for live | No |
| `BILLING_SENDING_ACTIVATED` | Starts billed campaign sending. Unset: every send is refused. Independent of payment. | Unset until the activation check passes and the owner approves | Same | Only to send | No |
| `BILLING_ENFORCEMENT` | Development-only override (`off`). Ignored on any Railway deployment and with `NODE_ENV=production`. | Never set on Railway | Never set on Railway | No | No |
| `DOMAIN_DAILY_SEND_LIMIT`, `DOMAIN_MONTHLY_SEND_LIMIT`, `COMPANY_DAILY_SEND_LIMIT`, `COMPANY_MONTHLY_SEND_LIMIT` | Plan sending caps (owner decision). Unset means that family cannot send. They are part of the billing configuration, so checkout stays closed while any is unset. | Positive whole numbers | Same | Yes | No |
| `MANAGED_DAILY_SEND_LIMIT`, `MANAGED_MONTHLY_SEND_LIMIT` | Managed caps. | Required to sell Managed Sending | Same | Only to sell Managed Sending | No |
| `RESEND_DOMAIN_CAPACITY` | Domain limit of the existing Resend account's tier. Unset means new domains are refused. A readiness blocker, not part of checkout. | Number from the Resend dashboard | Same | For Domain Sending | No |
| `COMPANY_PLAN_MAX_DOMAINS` | Domains a company plan may connect (default 3). | Optional | Optional | No | No |
| `MANAGED_SENDING_ENABLED` | Puts Managed Sending on sale and lets it send. Takes effect only when `PADDLE_PRICE_MANAGED`, both Managed caps and `MANAGED_SENDING_DOMAIN` are also valid; otherwise Managed stays "Coming soon". Never blocks checkout or activation of the other plans. Set it last. | `true` after the steps in Managed Sending | Same | Only to sell Managed Sending | No |
| `MANAGED_SENDING_DOMAIN` | EmailGenZ's shared sending subdomain, for example `send.emailgenz.com`. Customers can never add it (or anything under it) as their own domain. | The subdomain | Same | Only to sell Managed Sending | No |

**Checkout opens only when** `BILLING_ENABLED=true`, the Paddle credentials agree (usable mode), the client token matches, the webhook secret is set, `APP_PUBLIC_URL` is a public HTTPS origin, the price IDs of every plan on sale are set, the Domain and Company caps are set and the development override is not in effect. A half-configured Managed Sending only keeps Managed Sending "Coming soon"; it never closes checkout for the other plans. The plan's price and the notification destination are then verified live (see Checkout). There is no user allowlist.

The price IDs, API key, client token and notification destination must all come from the **same** Paddle environment. The code verifies the key and token formats; the webhook secret and the price IDs are confirmed only by the live readiness check (a price from the wrong environment is not found, so it fails).

### Paddle dashboard setup (sandbox)

Do this in the Paddle **sandbox** account. Live is separate, with its own prices, keys and destination, and needs Paddle's verification and approval first.

1. **Products and prices.** Create the plans as products, each with one recurring **monthly** USD price at the approved amount and **no trial**: Google Sending $10, Domain Sending $20, Company Standard $50, Company Unlimited $100 (the amounts in `backend/src/billing/catalog.ts`). Copy each `pri_…` ID into the matching `PADDLE_PRICE_*` variable. Managed Sending ($30) is not sold yet; leave its variable unset.
2. **Client-side token.** Create a client-side token (it starts with `test_` in the sandbox) and set `PADDLE_CLIENT_TOKEN`.
3. **API key.** Create a server-side API key (`pdl_sdbx_apikey_…`) and set `PADDLE_API_KEY`. The backend needs: read and create customers; read, create and update transactions (it creates a transaction per checkout and cancels unpaid ones); read and update subscriptions (cancel, resume, change plan, preview); read prices; read notification settings; create customer portal sessions. Grant these and nothing broader (the exact permission names in Paddle's dashboard may differ slightly).
4. **Notification destination.** Add a destination of type URL: `<APP_PUBLIC_URL>/api/webhooks/billing/paddle`, active, subscribed to exactly the events in [Notification events to enable](#notification-events-to-enable). Copy its secret key into `PADDLE_WEBHOOK_SECRET`.
5. **Default payment link.** In Paddle's checkout settings set the default payment link to `<APP_PUBLIC_URL>/billing/pay`. Paddle exposes no API to read this setting, so confirm it by eye.
6. **Customer portal and emails.** Enable the customer portal, customer emails and receipts, and failed-payment retries (dunning) in Paddle. These are also not readable through the API: the staff readiness check lists them as manual checks.
7. **Check.** Set `BILLING_ENABLED=true` and the other variables above, leaving `BILLING_SENDING_ACTIVATED` unset. Call `GET /api/platform/billing/readiness` as staff. It must report `ready: true` and an empty `blockers` list. Then follow the [activation procedure](#activating-billed-sending). Both checks are read-only and create nothing in Paddle or Resend.
8. **Pay with a Paddle test card** in the sandbox only. A sandbox purchase unlocks plan features (Company & Team, members) but never sending.

**Going live (owner decision, not automatic).** Paddle must first verify the account and approve the website domain; Paddle's approval is not guaranteed and is outside EmailGenZ's control. With approval and the owner's go-ahead: create the live products, prices, client token, API key and notification destination, replace every variable with the live value, set `PADDLE_ENVIRONMENT=production` **and** `BILLING_LIVE_MODE=true`, then run the readiness check again. See the runbook for clearing sandbox data first.

## Database

Migration `20261221120000_paddle_billing` only adds; nothing is deleted. It runs as one atomic block with a 5-second lock timeout.

- **New enums:** `BillingProvider` (`STRIPE`, `PADDLE`) and `BillingCheckoutStatus` (`OPEN`, `COMPLETED`, `CANCELED`).
- **`Subscription` gains** `provider` (not null, default `STRIPE`), `providerPriceId` and `nextBilledAt`. Every pre-existing row therefore becomes `STRIPE`, and **only `PADDLE` rows are honoured when billing is enforced**: Stripe rows never grant access. Rows written by the Paddle integration are `PADDLE`.
- **`BillingAuditEvent` gains** `providerEventId`.
- **New tables:** `PaddleCustomer` (one Paddle customer per user and environment), `BillingCheckout` (the trusted record of each checkout: workspace, purchaser, product, price, environment, customer, transaction, linked subscription, status) and `BillingNotification` (the notification queue: event ID as primary key, attempts, next attempt, last error, processed and failed times).
- **Retained, unused:** the legacy Stripe columns (`Subscription.stripePriceId`, the `BillingCustomer` table and its `stripeCustomerId`) stay until a later, separately approved clean-up.

Earlier billing migration `20261217120000_billing_core` (also additive) introduced `BillingCustomer`, `BillingAuditEvent` and the `Subscription` product, status and cancellation columns, and made `planId` optional and `billingCustomerId` non-unique so one customer can hold several subscriptions.

Migration `20261220120000_legal_acceptance` is also additive and supports the checkout acceptance: it adds `User.legalVersion` and `legalAcceptedAt`, the `LegalAcceptanceContext` enum (`REGISTRATION`, `CHECKOUT`, `UPDATED_TERMS`) and the `LegalAcceptance` table. Existing users keep NULL and are asked to accept the current version at their next sign-in.

## Runbook

### Activating billed sending

Every step needs the owner's approval. Changing Railway variables is a production change.

1. Configure the Paddle sandbox and the variables in [Configuration](#configuration), leaving `BILLING_SENDING_ACTIVATED` **unset**. Campaign sending stays refused (`BILLING_NOT_ACTIVATED`), and the global suspension stays on.
2. Call `GET /api/platform/billing/activation-check` as staff. It runs every static check plus the live checks (Paddle prices, the notification destination and its events, failed notifications, Resend capacity, caps, safety settings). It changes nothing and returns no secrets.
3. Continue only if `readyToActivate` is `true`. Each failing item is listed in `checks`. Also confirm the manual checks listed by the readiness endpoint (default payment link, customer portal, emails and dunning), which Paddle does not expose.
4. With approval, set `BILLING_SENDING_ACTIVATED=true` and redeploy. Run the activation check again: `activation.state` must be `ACTIVE`. Checkout does **not** change at this step: plans are already on sale once the billing configuration is complete. This step only lets paid plans send.
5. **Payment and sending are independent.** `CAMPAIGN_SENDING_SUSPENDED` (and the database platform hold) and `BILLING_SENDING_ACTIVATED` are separate switches that payment never touches. A successful payment never lifts the sending suspension and never turns billed sending on. Campaign sending needs the suspension lifted, billed sending activated **and** a paid plan: three separate decisions.

**To stop billed sending**, unset `BILLING_SENDING_ACTIVATED` (or set it to anything other than `true`). Every send is then refused at the next check: queued jobs pause at their next claim, and nothing resumes automatically. Subscriptions and billing data are unchanged.

### A misconfigured Paddle price removes access (L4)

**Symptom:** subscribers lose access after a Paddle notification. Staff see `billing.subscription.ignored` with reason `UNKNOWN_PRICE`, followed by `billing.subscription.revoked`, in `GET /api/platform/billing/workspaces/:w`.

**Cause:** a `PADDLE_PRICE_*` value doesn't match the price on the subscriptions. For example, it was mistyped, or a price was replaced in Paddle. The mismatch fails closed: an unrecognised price never grants anything, and an existing row stops counting.

**Recovery:**

1. Correct the variable so it is the subscriptions' actual price ID, and redeploy. Never point it at a different price to "make it match".
2. Confirm with the activation check that every price matches.
3. Restore each affected workspace by re-reading Paddle. The workspace Owner presses **Refresh from Paddle** (`POST …/billing/sync`), or the next notification for the subscription does it. A valid state clears `endedAt` and access returns at once.
4. Queued jobs that paused meanwhile stay paused until someone resumes them. Nothing resends automatically.

**Never change a `PADDLE_PRICE_*` value while any subscriber is on the old price.** Every subscription on the old price would stop counting at its next notification (`UNKNOWN_PRICE`, sending stops), and the customer couldn't buy again either: the old subscription still blocks a duplicate purchase through the product EmailGenZ wrote into its `custom_data`.

**Changing a plan's price (planned migration).** EmailGenZ recognises exactly one Paddle price per plan (`PADDLE_PRICE_*`). There is no order of steps that avoids a short interruption: a subscription moved to the new price before the variable changes is not recognised (`UNKNOWN_PRICE`), and one still on the old price after the variable changes isn't either. Each affected workspace stops sending until it is re-read from Paddle with the new configuration active. No money is at risk. Plan it for a quiet period, with the owner's approval (changing the variable is a production change):

1. Create the new price in Paddle (sandbox first). Leave `PADDLE_PRICE_*` unchanged.
2. Move each subscription to the new price in Paddle, **without proration** unless the owner approves otherwise, so nobody is charged or credited mid-period. From the next notification its workspace's sending stops (`UNKNOWN_PRICE`, audited as `billing.subscription.revoked`); this is the expected temporary interruption.
3. Confirm no subscription remains on the old price.
4. Set `PADDLE_PRICE_*` to the new price and redeploy. **If the new price has a different amount**, the code change to that plan's `expectedMonthlyCents` in `backend/src/billing/catalog.ts` must go live in the same release as the variable: review it in advance, but merge it only at this step (the backend deploys from `main`), so the deploy carries both. Until both are live, the activation check fails and checkout refuses new buyers with `BILLING_NOT_READY`; existing subscribers are not affected by that check. Run the activation check: every price must match.
5. **Recovery:** for every moved workspace, re-read it from Paddle: the workspace Owner presses **Refresh from Paddle** (`POST …/billing/sync`), or the next notification for the subscription does it (a renewal, or a further change to the subscription in Paddle). Its access returns at once. Never change or remove the `custom_data` keys EmailGenZ wrote (`checkoutId`, `workspaceId`, `product`, `purchasedBy`). To find every affected workspace, run a read-only database query on the audit log for action `billing.subscription.revoked` with metadata reason `UNKNOWN_PRICE` since the migration started; there is no cross-workspace staff screen for this. Afterwards check each listed workspace: it is done when every one has an active subscription again (a later `billing.subscription.updated` entry).
6. Resume any campaign jobs that paused meanwhile. Nothing resumes or resends automatically.

Until step 4, keep the old price ID configured.

### Paddle notifications are failing

**Symptom:** the readiness check reports "N Paddle notification(s) failed processing after 12 attempts and are not resolved", or customers pay and their plan doesn't appear. Staff see `billing.notification.failed` in the billing audit log with the event ID, event type and a short error code (for example `PADDLE_401`, `PADDLE_404` or `BILLING_PROVIDER_UNAVAILABLE`).

**Likely causes:** the API key was rotated or lacks a permission, Paddle was unreachable for hours, the price or credentials belong to the other environment, or `PADDLE_API_KEY` was unset while notifications still arrive.

**Recovery:**

1. Fix the cause (key, permissions, environment) and redeploy if a variable changed. Notifications still waiting (not yet failed) retry on their own with backoff.
2. For each affected workspace the Owner presses **Refresh from Paddle**, which re-reads every subscription and open checkout directly from Paddle. A Company purchaser uses the pending-company refresh. Nothing is lost by a failed notification: Paddle remains the source of truth.
3. Failed notifications are not retried after 12 attempts. `GET /api/platform/billing/notifications/failed` lists the unresolved ones. Each stops blocking once its subscription has been read from Paddle successfully after the failure (step 2). Only a failure that no refresh can repair (for example a transaction that belongs to no EmailGenZ checkout) may be acknowledged by staff with `POST /api/platform/billing/notifications/:eventId/acknowledge` and a written reason; that is audited, and the row and the `billing.notification.failed` audit event are kept. Never edit or delete the rows in the database.
4. If Paddle itself reports 400 responses, the signature check is failing: `PADDLE_WEBHOOK_SECRET` doesn't match the destination's secret, or the server clock is more than 5 minutes off.

### A customer paid but has no plan

1. Ask the Owner to press **Refresh from Paddle** (a Company purchaser: the refresh on the pending company). A valid, traceable paid subscription appears at once.
2. If it doesn't, read `GET /api/platform/billing/workspaces/:w` and look for `billing.subscription.ignored`. `UNKNOWN_CHECKOUT` means the subscription could not be traced to a checkout EmailGenZ created (for example it was created outside EmailGenZ's checkout); `UNKNOWN_PRICE`, `UNEXPECTED_ITEMS`, `CUSTOMER_MISMATCH` and `PLAN_NOT_FOR_WORKSPACE` are described above. Failing closed is deliberate: nothing is granted without a traceable checkout and a recognised price.
3. Check the notification queue (failed notifications, above) and that the notification destination is active with every event.

### Moving from sandbox to live

Sandbox data never grants live access and does not get in the way of live purchases: the duplicate-subscription check counts only subscriptions of the current environment (`livemode`), and earlier open checkouts are looked up only in the current environment, so a sandbox transaction is never queried against the live API. No database clean-up is needed to go live.

- Sandbox subscriptions stay in the database as history. Leave them; cancel the test subscriptions in the Paddle sandbox dashboard if you want Paddle to stop renewing them there.
- Staff can see both under `GET /api/platform/billing/workspaces/:w`.
- Customers are stored per environment, so no sandbox customer ID is reused in live.

### The migration times out on a lock

Migrations `20261217120000_billing_core` and `20261221120000_paddle_billing` each run as one atomic block with a 5-second lock timeout. If a long transaction holds a table they touch (`Subscription`, `Workspace`, `User` or `BillingAuditEvent`), the migration stops and **nothing is applied**, but Prisma records the attempt as failed and refuses later deploys. To recover:

1. Find and end the blocking transaction, or wait for it.
2. Run `npx prisma migrate resolve --rolled-back <migration name>`, naming the migration that failed.
3. Redeploy.

Don't re-create the old unique index on `Subscription.billingCustomerId` once any customer has more than one subscription; it would fail.

### A domain onboarding stuck "in flight"

A process that stops after reserving a slot leaves its binding in `DOMAIN_IN_FLIGHT`. The reservation counts as used only until its setup lease lapses (at most 2 minutes). After that the slot is free again: if the domain was created, it's counted in the Resend account instead. The next check of that domain moves it to `SUPPORT_REQUIRED`, and support reconciles it with the existing read-only-by-default reconciliation tool. No manual capacity release is needed.

### A customer sees "payment in progress" (`PAYMENT_IN_PROGRESS`)

An earlier checkout of the workspace for the same plan (or, for a company, either Company tier) has a transaction that is being paid or has been paid. Paddle reports it as `paid`, `completed`, `billed` or `past_due`, or refused to cancel it because a payment is under way, or its status is one EmailGenZ doesn't recognise. Staff can see the reason in `billing.checkout.payment_in_progress` (`GET /api/platform/billing/workspaces/:w`), including the transaction ID and status.

- Ask the customer to finish the open payment, or wait a minute. When it succeeds the plan activates through the notification; if the transaction was already paid, the next checkout attempt syncs the subscription and then reports `ALREADY_SUBSCRIBED`. The Owner can also press **Refresh from Paddle**.
- A transaction that is only `draft` or `ready` is **not** blocking: the next attempt cancels it at Paddle and starts a new one.
- Never cancel the transaction by hand in the Paddle dashboard while a payment is in progress.

### Other checkout refusals

| Code | Meaning | Action |
|---|---|---|
| `BILLING_NOT_ACTIVATED` (503) | Billing configuration is incomplete: some variable, token, price ID or cap is missing, or the credentials disagree. | Run the readiness check and fix what it lists. |
| `BILLING_NOT_READY` (503) | A plan's Paddle price isn't active monthly USD at the approved amount without a trial, or there is no active notification destination with every event. | Fix in Paddle, or see the price migration above. |
| `BILLING_PROVIDER_UNAVAILABLE` (503) | Paddle couldn't be reached, or returned an error. | Retry shortly; check the API key and Paddle status. |
| `CHECKOUT_IN_PROGRESS` | Another checkout for this workspace is being opened. | Wait and retry. |
| `ALREADY_SUBSCRIBED` | The workspace already holds this plan (or a Company tier). | Use Manage billing or Change plan. |

### Deploying while billed sending is not activated

With `BILLING_SENDING_ACTIVATED` unset, a deploy is fail-closed. The global suspension is a separate, independent block that applies first:

- `CAMPAIGN_SENDING_SUSPENDED=true`, or the database platform hold, makes the job processor claim nothing at all (`SendingService` claim loop), and every dispatch check reports `PLATFORM_SUSPENDED` (`SendingService.problems()`). That holds regardless of billing.
- Production was last recorded with `CAMPAIGN_SENDING_SUSPENDED=true` (2026-12-16). That record was not re-read for this change. **Confirm it before deploying.** While it holds, deploying this branch changes no sending behaviour: campaigns were already blocked, and they additionally report `BILLING_NOT_ACTIVATED`.
- If the suspension were lifted while the switch is unset, every Domain and Google campaign send is refused with `BILLING_NOT_ACTIVATED`: queued jobs pause at their next claim and nothing is delivered. Customer SMTP and own-key connections stay retired. Nothing sends without a plan in any combination.
- Checkout is **not** tied to activation: once the billing configuration is complete, customers can pay (sandbox only while live is unapproved) even though no billed send can happen. Paying never lifts `BILLING_NOT_ACTIVATED` or the global suspension.
- **Not covered by the campaign suspension:** mailbox confirmation emails through Domain Sending, when `SENDER_CONFIRMATION_DURING_SUSPENSION=true` is set. With billing enforced they need the Domain plan, so existing workspaces without one can't send confirmations after this deploy.

### Rollback

1. Unset `BILLING_SENDING_ACTIVATED`: every campaign send is refused, and no data changes.
2. Set `BILLING_ENABLED=false`: Checkout and the portal close, and no data changes.
3. If the code is rolled back, keep the tables. They are unused by the previous code.
4. Sending suspension controls are independent of billing and stay as they are.

## Tests

No test talks to Paddle: a fake Paddle API in the PostgreSQL suite answers with Paddle's data shapes, and notifications are signed with real `Paddle-Signature` HMACs and sent through the real webhook route. The browser tests replace Paddle.js with a stub, so nothing is loaded from Paddle's CDN.

| Suite | Covers |
|---|---|
| `backend/test/billing-entitlements.test.cjs` (unit, in `npm test`) | Sandbox/live modes and their mismatches, client-token and webhook-secret formats, `verifyPaddleSignature` (valid, tampered, expired, rotated `h1`), `pri_` price IDs, retired `STRIPE_*` variables ignored, the provider and `livemode` filters, `checkoutOpen`. |
| `backend/test/billing-postgres.cjs` (isolated PostgreSQL) | Checkout with legal acceptance; duplicate protection (stored rows, Paddle's list including page 2, earlier open checkouts cancelled or blocking with `PAYMENT_IN_PROGRESS`, concurrent attempts); signature refusals and duplicate events; the stored queue, retries, failure after 12 attempts and the readiness blocker; ownership checks (foreign customer, forged `workspaceId`, a transaction that did not create the subscription); cancel, resume, renewal, failed payment and recovery; plan-change preview, proration and the 10-member limit; portal URL validation; invoices and PDFs limited to the workspace (an ID unknown to Paddle is 404); Company purchase; sandbox and production rows never mixing; Stripe rows never granting access; sending enforcement and caps. |
| `backend/test/domain-onboarding-postgres.cjs`, `company-phase-b-postgres.cjs` | Billing gates on domain onboarding and Company features with Paddle-provider rows. |
| `frontend/test/billing.spec.ts`, `company-module.spec.ts` (Playwright) | Terms required before checkout, the Paddle overlay (completed and closed), confirmation before cancel, the plan-change preview, invoice PDF download, the Company purchase journey up to "Waiting for payment confirmation". |

Run the isolated suites from PowerShell with `node backend/scripts/run-webhook-recovery-isolated.cjs [--suite <name>]`.
