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

Each plan maps to a Stripe Price ID set in the environment, and screens show Stripe's own amount. The approved monthly amount of each plan is fixed in the code (`expectedMonthlyCents` in `backend/src/billing/catalog.ts`): the readiness and activation checks confirm each price is an active, monthly, USD price of exactly that amount, and checkout stays closed (`BILLING_NOT_READY`) if one doesn't match. Changing an amount is therefore a code change and a deploy, not only a Stripe change.

## Entitlements

Entitlements are calculated from the subscription rows at every check. They are never stored, so nothing can go stale.

- A subscription counts as **paid** only if it is ACTIVE or TRIALING, has not ended, and its paid-through date is in the future. PAST_DUE, UNPAID, INCOMPLETE and CANCELED are never paid, so a failed payment blocks that source immediately.
- **Renewal grace (24 hours).** Stripe renews a subscription at its period end and reports it by webhook moments later. An ACTIVE or TRIALING subscription that is set to renew keeps access for at most 24 hours after its stored period end, so a delayed webhook doesn't pause running campaigns. There is no grace for a failed payment (PAST_DUE), a cancellation that takes effect at or before the end of the current period, an ended subscription, or anything not ACTIVE/TRIALING. A cancellation scheduled for a later period doesn't remove the grace for the renewal that is due now, but the grace never runs past the cancellation date. After 24 hours without a renewal, access stops.
- **Domain** is granted by a Domain plan or a Company plan. **Managed** is granted only by a Managed plan. **Google** is granted by a Google plan, or included with Domain, Managed or a Company plan.
- Each method lists every source that grants it, for example "Google: Standalone + Included with Domain Sending". Cancelling, failing or expiring one source removes only that source. Google stays available while any valid source remains.
- Included Google access is never a Stripe subscription or a charge.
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
| Managed plan | `MANAGED_DAILY_SEND_LIMIT`, `MANAGED_MONTHLY_SEND_LIMIT` | Same pattern (used from PR3) |
| Company plans | `COMPANY_DAILY_SEND_LIMIT`, `COMPANY_MONTHLY_SEND_LIMIT` | The existing company buckets, combined with the company's own policy limits by taking the lower value |

Company Unlimited has no member limit, but it does have sending limits.

## Billed sending activation

Billed campaign sending starts only when the owner turns it on with `BILLING_SENDING_ACTIVATED`. It's fail-closed in every state:

| State | Campaign sending (Domain, Google, Managed) | Customer SMTP / own Resend key | Local capture | Checkout |
|---|---|---|---|---|
| `BILLING_SENDING_ACTIVATED` unset or not exactly `true` (**default, and production today**) | Refused for everyone: `BILLING_NOT_ACTIVATED`, even with a paid plan | Refused: `LEGACY_CONNECTION_RETIRED` | Works | **Closed** (`BILLING_NOT_ACTIVATED`, 503); no plan is shown as available. Existing customers keep the portal and invoices. |
| `true`, configuration incomplete | Refused for everyone: `BILLING_ACTIVATION_INCOMPLETE` | Refused | Works | Closed |
| `true`, configuration complete | Needs a paid, applicable plan (an early-access grant is not enough) | Refused | Works | Open, if Stripe is fully configured (below) |

Plans go on sale only together with billed sending, so nobody can pay for a plan that can't send yet.

The **configuration** checked at every send, without network calls:

- `BILLING_ENABLED=true`;
- `STRIPE_SECRET_KEY` is a test key (a live key only with `BILLING_LIVE_MODE=true`, which isn't approved);
- `STRIPE_WEBHOOK_SECRET` is set;
- `APP_PUBLIC_URL` is a public HTTPS origin;
- the four purchasable price IDs are set;
- the Domain and Company daily and monthly caps are set;
- `MANAGED_SENDING_ENABLED` isn't `true`;
- the development-only override (`BILLING_ENFORCEMENT=off`) isn't in effect.

These rules hold in every state:

- **The global suspension still comes first.** `CAMPAIGN_SENDING_SUSPENDED` and the database platform suspension still block everything, whatever the switch says.
- **Checkout needs activation and the full Stripe configuration.** It refuses with 503 unless billed sending is `ACTIVE`, the plan's Stripe price matches the approved monthly USD amount and the webhook endpoint exists, is enabled and receives every required event (`BILLING_NOT_READY`; read-only, a pass is reused for 5 minutes), and `BILLING_ENABLED`, a usable key, the webhook secret, the price and `APP_PUBLIC_URL` are all present.
- **No state allows retired connections or sending without a plan.**

### Production pilot (test accounts only)

To test the purchase journey on production with Stripe test mode, leave `BILLING_SENDING_ACTIVATED` unset and list the test accounts in `BILLING_PILOT_USER_IDS` (user UUIDs, comma or space separated):

- Only listed users can open Checkout (including buying a company). Everyone else gets `BILLING_NOT_ACTIVATED` ("Plans are not on sale yet").
- A workspace whose active Owners are all listed follows the plan rules at dispatch; every other workspace keeps `BILLING_NOT_ACTIVATED`.
- Each subscription records Stripe's `livemode`. A test-mode subscription grants access only in such a pilot workspace (or in an activated test environment). It never grants anything to an ordinary customer, and none counts once a live key is set.
- Honoured only with a `sk_test_`/`rk_test_` key, `BILLING_LIVE_MODE` not `true`, a complete activation configuration, and activation off. It never lifts the global sending suspension, Managed Sending, or the retirement of own SMTP and provider keys.

**Keep `CAMPAIGN_SENDING_SUSPENDED=true` while the list is set.** Pilot workspaces skip `BILLING_NOT_ACTIVATED`, so lifting the suspension would let them send real email on test-mode plans. Remove the list first.

Before going live, remove the list. The test-mode rows then stop counting on their own; delete them anyway (`BillingCustomer`, `Subscription`, and any `CompanyPurchase` still `PENDING`).

### Development-only override

`BILLING_ENFORCEMENT=off` disables billing checks so the older isolated test suites can exercise retired SMTP connections (so, on a developer machine with the override, retired connections can send; this is the override's purpose and is why it is refused everywhere else). It is honoured **only** on a developer machine or an isolated test process, and it is ignored when:

- `NODE_ENV=production`; or
- any Railway variable is present (`RAILWAY_ENVIRONMENT_NAME`, `RAILWAY_ENVIRONMENT_ID`, `RAILWAY_PROJECT_ID`, `RAILWAY_SERVICE_ID`, `RAILWAY_DEPLOYMENT_ID` or `RAILWAY_ENVIRONMENT`). This covers production and staging alike.

When it's ignored, the staff readiness check reports it as a blocker. The isolated PostgreSQL runner sets it for the older suites. The billing suite, and the billing tests in `domain-onboarding-postgres`, run with enforcement on.

## Company & Team

**Buying a company.** Company & Team is open to every signed-in user (`COMPANY_MODULE_ENABLED=false` is only an emergency off switch). A customer creates a company by buying a Company plan: `POST /api/company/purchase` creates a hidden company with **no members** and a `CompanyPurchase` (PENDING), then opens Checkout. When the verified webhook (or the purchaser's `POST /api/company/purchases/:id/refresh`) shows the Company plan paid, the buyer becomes Owner in the same transaction. This happens only if the paid subscription was bought by that user, and test-mode only for pilot users. A guarded PENDING → ACTIVATED update means repeated or concurrent webhooks cannot add a second Owner. An unpaid, failed or abandoned first payment leaves the purchase pending; buying again reuses it. Direct creation without a plan (`POST /api/company`) is for EmailGenZ staff only.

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

## Stripe

**Checkout.** Hosted Checkout in `subscription` mode, one subscription per plan. Duplicate-payment protection:

- **One attempt at a time:** checkout attempts for a workspace are serialized with a short per-workspace lease (a row in `SendRateBucket` keyed `billing-checkout-lease:<workspace>`, holding a random token and an expiry). **No database transaction is held open during Stripe requests.** The lease lasts 3 minutes and is renewed before every Stripe call; each call is bounded (15 seconds, two retries), so it can't lapse mid-call. It's confirmed immediately before the session is created. A second tab waits up to 25 seconds, then reuses the first tab's session; after that it gets `CHECKOUT_IN_PROGRESS`. A crashed attempt's lease simply expires.
- **Already subscribed:** a product the workspace already holds is refused with `ALREADY_SUBSCRIBED` (one company tier at a time). This uses both the stored rows and **Stripe's own subscription list**, read page by page in full, so a payment that completed before its webhook arrived still counts. A list that can't be read completely refuses with 503 (`BILLING_STRIPE_UNREADABLE`) and changes nothing.
- **One open session per conflicting plan:** an open session for the same plan is reused (a double click opens one session). An open session for a conflicting plan (the other company tier) is expired before a new one is created (audited as `billing.checkout.session_expired`); sessions for unrelated plans, such as Google while buying Domain, are left alone. If a session was expired, Stripe's subscriptions are read again before the new session is created: a payment that completed in the expired session's tab gives `ALREADY_SUBSCRIBED`, and a new unfinished one gives `PAYMENT_IN_PROGRESS`. Sessions expire after 30 minutes.
- **Mispriced subscriptions still count:** a subscription is matched to a plan by its price or by the product EmailGenZ wrote into its metadata, so a misconfigured price (see L4 below) never hides it from the duplicate check.
- **Unique attempt keys:** each attempt has its own Stripe idempotency key. The SDK reuses it only for network retries of that one call, so switching plans and retrying never collides.
- **Unfinished first payments (`incomplete`) are never cancelled while money could move.** Before buying again, each one is re-read from Stripe: the subscription, its latest invoice, every payment on that invoice, and each PaymentIntent. It's cancelled only if **all** of these hold:
  - it's still `incomplete`;
  - it's older than the Checkout lifetime plus a 60-minute margin (90 minutes in total);
  - its invoice isn't paid and nothing has been paid on it;
  - every payment on it is a PaymentIntent in `requires_payment_method` (declined or never completed) or `canceled`.

  Anything else blocks the new attempt with `PAYMENT_IN_PROGRESS` and a message asking the customer to finish or wait for the payment: a 3D Secure or bank verification in progress (`requires_action`), a delayed bank payment such as ACH or SEPA (`processing`), `requires_confirmation`, `requires_capture`, `succeeded`, an unrecognised payment type, or a state that can't be read. Nothing is cancelled in that case, and this is audited as `billing.checkout.payment_in_progress`, with the reason. A subscription that Stripe now reports active counts as already subscribed. A provably abandoned one is **re-assessed immediately before anything changes**; then its invoice, if still open or marked uncollectible (both can still be paid), is **voided first** and only then is the subscription cancelled, both with fixed idempotency keys. Stripe refuses to void an invoice with a payment under way, so a payment that begins in this window stops the cancellation (`PAYMENT_IN_PROGRESS`, audited as `billing.checkout.abandoned_void_refused`) instead of being orphaned by it. The void and the cancel are each audited as soon as they happen (`billing.checkout.abandoned_invoice_voided`, `billing.checkout.incomplete_cancelled`).
- **Audit records are kept.** Each step is recorded as it happens, outside any transaction, so a later refusal or failure doesn't erase it.
- **Nothing granted:** opening Checkout grants nothing.

**Residual risk:** a payment would have to start between the final re-assessment and the void, on a subscription whose Checkout closed at least an hour earlier; the void would then be refused and nothing cancelled. A voided invoice can't be paid afterwards. Stripe's refusal to void an invoice with a payment in progress should be confirmed once in Stripe test mode before activation.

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
| Railway | `BILLING_SENDING_ACTIVATED` | Unset (default): billed campaign sending is off, every send is refused, and Checkout is closed. `true` only after the activation check passes and the owner approves; it also opens Checkout. |
| Railway | `BILLING_ENABLED` | `true` enables the portal and invoices. Checkout also needs `BILLING_SENDING_ACTIVATED=true`, or a user listed in `BILLING_PILOT_USER_IDS` (Stripe test mode). |
| Railway | `BILLING_PILOT_USER_IDS` | Test accounts (user UUIDs) that may buy while activation is off. See [Production pilot](#production-pilot-test-accounts-only). |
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
4. With approval, set `BILLING_SENDING_ACTIVATED=true` and redeploy. Run the activation check again: `activation.state` must be `ACTIVE`. **This also opens Checkout to customers**, so it's the public launch of paid plans.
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

**Never change a `STRIPE_PRICE_*` value while any subscriber is on the old price.** Every subscription on the old price would stop counting at its next Stripe event (`UNKNOWN_PRICE`, sending stops), and the customer couldn't buy again either: the old subscription still blocks a duplicate purchase through its EmailGenZ product metadata.

**Changing a plan's price (planned migration).** EmailGenZ recognises exactly one Stripe price per plan (`STRIPE_PRICE_*`). There is no order of steps that avoids a short interruption: a subscription moved to the new price before the variable changes is not recognised (`UNKNOWN_PRICE`), and one still on the old price after the variable changes isn't either. Each affected workspace stops sending until it is re-read from Stripe with the new configuration active. No money is at risk. Plan it for a quiet period, with the owner's approval (changing the variable is a production change):

1. Create the new price in Stripe (test mode first). Leave `STRIPE_PRICE_*` unchanged.
2. Move each subscription to the new price in Stripe, **without proration** (`proration_behavior: none`) unless the owner approves otherwise, so nobody is charged or credited mid-period. From that moment its workspace's sending stops (`UNKNOWN_PRICE`, audited as `billing.subscription.revoked`); this is the expected temporary interruption.
3. Confirm no subscription remains on the old price.
4. Set `STRIPE_PRICE_*` to the new price and redeploy. **If the new price has a different amount**, the code change to that plan's `expectedMonthlyCents` in `backend/src/billing/catalog.ts` must go live in the same release as the variable: review it in advance, but merge it only at this step (the backend deploys from `main`), so the deploy carries both. Until both are live, the activation check fails and checkout refuses new buyers with `BILLING_NOT_READY`; existing subscribers are not affected by that check. Run the activation check: every price must match.
5. **Recovery:** for every moved workspace, re-read it from Stripe: the workspace Owner presses **Refresh from Stripe** (`POST …/billing/sync`), or the next Stripe event for the subscription does it. Its access returns at once. Don't wait for Owners or for the next renewal (up to a month): **staff** trigger the re-read for each moved subscription by making a harmless edit in the Stripe Dashboard, such as adding a metadata key `resync` with the date (never change or remove the existing `workspaceId` and `product` keys: EmailGenZ uses them to find the workspace). Stripe then sends `customer.subscription.updated` and the webhook restores access. To find every affected workspace, run a read-only database query on the audit log for action `billing.subscription.revoked` with metadata reason `UNKNOWN_PRICE` since the migration started; there is no cross-workspace staff screen for this. Afterwards check each listed workspace: it is done when every one has an active subscription again (a later `billing.subscription.updated` entry).
6. Resume any campaign jobs that paused meanwhile. Nothing resumes or resends automatically.

Until step 4, keep the old price ID configured.

### The migration times out on a lock

Migration `20261217120000_billing_core` runs as one atomic block with a 5-second lock timeout. If a long transaction holds `Subscription` or `Workspace`, the migration stops and **nothing is applied**, but Prisma records the attempt as failed and refuses later deploys. To recover:

1. Find and end the blocking transaction, or wait for it.
2. Run `npx prisma migrate resolve --rolled-back 20261217120000_billing_core`.
3. Redeploy.

Don't re-create the old unique index on `Subscription.billingCustomerId` once any Stripe customer has more than one subscription; it would fail.

### A domain onboarding stuck "in flight"

A process that stops after reserving a slot leaves its binding in `DOMAIN_IN_FLIGHT`. The reservation counts as used only until its setup lease lapses (at most 2 minutes). After that the slot is free again: if the domain was created, it's counted in the Resend account instead. The next check of that domain moves it to `SUPPORT_REQUIRED`, and support reconciles it with the existing read-only-by-default reconciliation tool. No manual capacity release is needed.

### A customer sees "payment in progress" (`PAYMENT_IN_PROGRESS`)

A previous first payment for the plan is still in progress or waiting for the customer: a 3D Secure or bank verification, an ACH or SEPA debit that is still processing, or an attempt less than 90 minutes old. Staff can see the reason in `billing.checkout.payment_in_progress` (`GET /api/platform/billing/workspaces/:w`).

- Ask the customer to finish the open payment, or wait. A delayed bank payment can take several business days, and when it succeeds the plan activates through the webhook.
- If it fails, its PaymentIntent returns to `requires_payment_method`. Once the subscription is older than 90 minutes, the next checkout attempt cancels it and starts a new one.
- Never cancel it by hand in the Stripe Dashboard while a payment is `processing`.

### Deploying while billed sending is not activated

With `BILLING_SENDING_ACTIVATED` unset, a deploy is fail-closed. The global suspension is a separate, independent block that applies first:

- `CAMPAIGN_SENDING_SUSPENDED=true`, or the database platform hold, makes the job processor claim nothing at all (`SendingService` claim loop), and every dispatch check reports `PLATFORM_SUSPENDED` (`SendingService.problems()`). That holds regardless of billing.
- Production was last recorded with `CAMPAIGN_SENDING_SUSPENDED=true` (2026-12-16). That record was not re-read for this change. **Confirm it before deploying.** While it holds, deploying this branch changes no sending behaviour: campaigns were already blocked, and they additionally report `BILLING_NOT_ACTIVATED`.
- If the suspension were lifted while the switch is unset, every Domain and Google campaign send is refused with `BILLING_NOT_ACTIVATED`: queued jobs pause at their next claim and nothing is delivered. Customer SMTP and own-key connections stay retired. Nothing sends without a plan in any combination.
- Checkout stays closed (`BILLING_NOT_ACTIVATED`) until activation, so no one can pay in the meantime.
- **Not covered by the campaign suspension:** mailbox confirmation emails through Domain Sending, when `SENDER_CONFIRMATION_DURING_SUSPENSION=true` is set. With billing enforced they need the Domain plan, so existing workspaces without one can't send confirmations after this deploy.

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
- the paid/PAST_DUE rules and renewal grace (normal, delayed, bounded, failed payment, cancellation in this period or a later one, capped at the cancellation date, ended);
- the activation check's "development override not in effect" item;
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
  - no checkout without the webhook secret, or before billed sending is activated (and no plan shown as available);
  - unfinished first payments: refused with `PAYMENT_IN_PROGRESS` and never cancelled when recent (inside 90 minutes), 3D Secure or ACH verification pending, ACH or SEPA processing, awaiting confirmation or capture, succeeded, invoice paid or partly paid, an unrecognised payment kind, a processing payment on the second page of payments, or Stripe unreadable (503); reported as already subscribed when Stripe now says active;
  - genuinely abandoned payments (declined or cancelled attempts, or a void invoice, older than 90 minutes) cancelled, and their open invoice voided, with fixed idempotency keys;
  - the cancel audit kept when Checkout then fails;
  - three simultaneous tabs: one Checkout, and no database transaction open while Stripe is called;
  - a held lease gives `CHECKOUT_IN_PROGRESS`, a crashed attempt's lease expires;
  - an active subscription on the second page of Stripe's list is still found.
  - a payment that starts between the check and the cancel blocks it (nothing voided or cancelled); a refused void cancels nothing and is audited; the invoice is voided before the subscription is cancelled;
  - the other company tier's session is expired, Stripe is read again, and a payment completing in that tab blocks the new tier (in progress, then already subscribed);
  - Checkout refuses (`BILLING_NOT_READY`, nothing created) without a matching webhook endpoint (missing, missing events, disabled, elsewhere) or with a price amount that differs;
  - a subscription on a misconfigured price still blocks buying the same plan;
  - a company with only an early-access grant can't send.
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
- **Domain capacity:** OK, full, unknown tier, unreadable count, and no entitlement; a live reservation counts and an expired one doesn't; a lapsed setup lease can't reserve; the capacity lease wait is bounded and holds no transaction, a lapsed capacity lease no longer blocks, a capacity lease lost during the count reserves nothing, and a rate-limited count reports busy (`PROVIDER_SETUP_BUSY`, nothing reserved).
- **Connections:**
  - Domain Sending connections can be renamed and disabled;
  - managed settings are refused;
  - customer connections stay retired;
  - mailbox confirmation needs the plan (the actual submission is tested in `domain-onboarding-postgres`).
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
- **Concurrency:** concurrent onboardings with one free slot create exactly one domain, the other is refused with `DOMAIN_CAPACITY_REACHED`, and in-flight reservations with a live lease hold their slot. A reservation whose lease lapsed frees it. A check that has to wait for the capacity lock submits nothing while waiting and then proceeds. The test fails if the capacity lock is removed.
- **Mailbox confirmation:** without the Domain plan it's refused (403) and nothing is submitted. With the plan, and billed campaign sending **not** activated, the confirmation email is really submitted to the mock provider, with a new link, and is still limited to one per minute.
