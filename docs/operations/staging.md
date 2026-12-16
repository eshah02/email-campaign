# Staging environment

## Current architecture (inspected 2026-11-29)

| Part | Production | Staging |
| --- | --- | --- |
| Backend API | Railway project `campaignos-production`, environment `production`, service `email-campaign` (GitHub `eshah02/email-campaign`, `node dist/main.js`, pre-deploy `npx prisma migrate deploy`) | **Does not exist** |
| Database | Railway service `Postgres` (`postgres-ssl:18`) in the same environment | **Does not exist** |
| Frontend | Vercel project serving `email-campaign-os.vercel.app`; `/api/*` is rewritten to the backend through `API_PROXY_ORIGIN` | Vercel preview deployments exist by default but point at **production** unless configured |

The Railway project has a single environment. No staging exists anywhere.

## Design

```
Vercel Preview (branch "staging")  --/api/*-->  Railway env "staging": email-campaign  -->  Railway env "staging": Postgres
   API_PROXY_ORIGIN = staging backend URL          own variables, own secrets               own volume, synthetic data only
```

- **Same Railway project, new environment named `staging`.** Each Railway environment has its
  own services, variables, volumes and private network. `postgres.railway.internal` inside
  staging resolves to the staging database, never production's.
- **Create the environment empty, not as a duplicate of production.** Duplicating copies every
  variable, including the managed-sending provider key, the account-email API key and the
  production encryption keys. Starting empty means nothing reaches staging unless someone puts
  it there deliberately.
- **Staging data is synthetic only.** Never restore a production backup into staging. If
  realistic data is ever needed, it must be anonymised first. That is a separate approval.
- **Deploys stay manual,** as in production: deploy a commit only after
  `deploy-gate.cjs` passes for it. Staging validates the exact commit before production gets it.

## Staging variables

Generate every secret fresh. **Do not reuse a single production value.**

| Variable | Staging value |
| --- | --- |
| `NODE_ENV` | `production` (staging must behave like production) |
| `DATABASE_URL` | Reference to the staging Postgres service, `${{Postgres.DATABASE_URL}}` |
| `JWT_SECRET`, `UNSUBSCRIBE_SIGNING_KEY` | New random values (`openssl rand -base64 48`) |
| `SMTP_CREDENTIAL_KEYS` / `SMTP_ACTIVE_KEY_ID` | New keyring, e.g. `{"staging_v1":"<32 random bytes base64>"}` / `staging_v1` |
| `AUTH_EMAIL_KEYS` / `AUTH_MFA_KEYS` + active key ids | New keyrings with `staging_` key ids |
| `APP_ORIGIN`, `APP_URL`, `PUBLIC_APP_URL`, `CORS_ORIGIN`, `SENDING_PUBLIC_BASE_URL` | The staging frontend URL (see Vercel below) |
| `CAMPAIGN_SENDING_SUSPENDED` | `true` (permanent in staging) |
| `ENABLE_CAMPAIGN_SENDING`, `ENABLE_RESEND_CAMPAIGNS`, `ENABLE_MANAGED_SENDING_ONBOARDING`, `GOOGLE_GMAIL_SENDING_ENABLED`, `SENDER_CONFIRMATION_DURING_SUSPENSION`, `ENABLE_SMTP_VERIFICATION`, `ENABLE_ENGAGEMENT_TRACKING`, `ENABLE_POSTMASTER` | `false` |
| `CAMPAIGN_RESEND_MANAGEMENT_KEY` | **Not set** |
| `AUTH_REGISTRATION_MODE` / `AUTH_REGISTRATION_EMAILS` | `allowlist` / comma-separated test addresses (only these can sign up) |
| `AUTH_SECURITY_EXTENSIONS_ENABLED` | `true` (matches production) |
| `AUTH_EMAIL_MODE`, `AUTH_EMAIL_DELIVERY_ENABLED`, `AUTH_EMAIL_API_KEY`, `AUTH_EMAIL_FROM` | `resend`, `true`, a **separate** Resend API key restricted to sending from a staging sender (for example `staging@notify.<your domain>`), so verification and reset mails reach the test inboxes. Or leave delivery `false`; account creation then needs verified accounts seeded into the staging database. |
| `AUTOMATION_ENGINE_ENABLED`, `EXPERIMENT_ENGINE_ENABLED` | `true` (they never deliver external mail by themselves) |

The account-email setting is the only one in this table that sends real mail from staging, and
only to the addresses of accounts that sign up there. Campaign delivery stays off by three
independent switches: `CAMPAIGN_SENDING_SUSPENDED`, `ENABLE_CAMPAIGN_SENDING`, and the absence of
any provider key.

### Mandatory safety check before every staging deploy

```powershell
node backend/scripts/ops/staging-env-check.cjs --project <railway project id>
```

The check reads both environments into memory and prints only rule names and variable names. It
exits non-zero (**UNSAFE**) if staging:

- is the production environment;
- has the sending hold lifted, or any sending or probing feature enabled;
- holds the managed-sending key;
- allows open registration;
- shares any secret, origin or database with production;
- has any other value of 16 or more characters copied verbatim from production;
- holds a live Stripe key, or sets `BILLING_LIVE_MODE`, `BILLING_ENFORCEMENT` or `MANAGED_SENDING_ENABLED=true`;
- shares `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` or `APP_PUBLIC_URL` with production;
- has an `APP_PUBLIC_URL` that isn't the staging frontend (`APP_ORIGIN`).

It reads the staging service `email-campaign-staging` and the production service `email-campaign` by default.

A duplicated production environment fails it on more than a dozen points (unit-tested).

## Test accounts

- Use addresses at a domain the team controls, for example `qa+owner@<company domain>`. Never
  use customer addresses.
- Only addresses listed in `AUTH_REGISTRATION_EMAILS` can register. Add the test owner there,
  then invite other test members from the app.
- Store the test account passwords in the password manager under **EmailGenZ staging**.

## Staging frontend: a separate Vercel project (owner decision 2026-12-17)

The production Vercel project builds production only (previews are skipped), so staging has its
own Vercel project. Production's Vercel project and its settings are never touched.

| Setting | Value |
| --- | --- |
| Project | New project, for example `emailgenz-staging`, imported from the same GitHub repository `eshah02/email-campaign` |
| Root Directory | `frontend` |
| Framework preset | Next.js (build `next build`, default install and output) |
| Node.js version | 24.x (CI uses 24.18.0) |
| Production Branch | `staging`: a Git branch that is moved on purpose to the commit being staged (fast-forward to `main`, or to a feature branch before it merges). Merges to `main` don't change the staging frontend. |
| Environment variable | `API_PROXY_ORIGIN` = `https://email-campaign-staging-staging.up.railway.app` (Production scope of the **staging** project; Preview too, if previews are kept) |
| Ignored Build Step | "Only build production" (one build per move of `staging`) |
| Deployment Protection | **Standard**: previews protected, the staging project's production address public. "All deployments" would block Stripe's webhook and its return to the app. Access is limited by the app instead: `AUTH_REGISTRATION_MODE=allowlist`. |
| Domain | the project's `*.vercel.app` address (or a staging subdomain); this is the **staging app origin** |

The frontend reads no other variable at build or run time. `/api/*` is rewritten server-side to
`API_PROXY_ORIGIN`, so the browser only ever talks to the staging app origin: the session cookie
(`saas_session`, HttpOnly, Secure, SameSite=Lax, host-only) belongs to that origin, and no CORS
is involved. The API refuses state-changing requests whose `Origin` isn't exactly `APP_ORIGIN`.

When the staging app origin is known, set it on the staging backend (Railway, staging only) in
`APP_ORIGIN`, `APP_URL`, `PUBLIC_APP_URL`, `CORS_ORIGIN`, `SENDING_PUBLIC_BASE_URL` and
`APP_PUBLIC_URL`. They previously pointed at a branch preview of the production project, which
no longer builds.

The backend staging service deploys from `main`. To stage the backend independently of
production as well, set the **staging service's** source branch to `staging` (a setting on the
staging service only).

## Billing on staging (Stripe test mode)

Use a separate Stripe **sandbox** for staging, so its products, customers and webhooks never mix
with any other environment. In it:

1. Create five products, each with one recurring monthly USD price: Google $10, Domain $20,
   Managed $30, Company Standard $50, Company Unlimited $100.
2. Add a webhook endpoint `https://<staging app origin>/api/webhooks/billing/stripe` with the 12
   events in [docs/billing/billing-core.md](../billing/billing-core.md#webhook-events-to-enable).
   It goes through the staging frontend because the readiness check expects
   `APP_PUBLIC_URL` + `/api/webhooks/billing/stripe`.
3. Customer portal: payment methods, invoices, cancellation at period end, switching only between
   the two Company prices.
4. Copy the sandbox's secret key (`sk_test_…`), the endpoint's signing secret and the five price
   IDs straight into Railway. Never into chat or Git.

Staging billing variables (Railway, staging only):

| Variable | Staging value |
| --- | --- |
| `BILLING_ENABLED` | `true` |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | From the staging sandbox |
| `STRIPE_PRICE_GOOGLE`, `STRIPE_PRICE_DOMAIN`, `STRIPE_PRICE_MANAGED`, `STRIPE_PRICE_COMPANY_STANDARD`, `STRIPE_PRICE_COMPANY_UNLIMITED` | The sandbox price IDs |
| `APP_PUBLIC_URL` | The staging app origin |
| `DOMAIN_DAILY_SEND_LIMIT`, `DOMAIN_MONTHLY_SEND_LIMIT`, `COMPANY_DAILY_SEND_LIMIT`, `COMPANY_MONTHLY_SEND_LIMIT` | Small test values (production numbers remain an owner decision) |
| `RESEND_DOMAIN_CAPACITY` | A test value; staging's domain setup runs against the provider simulator |
| `MANAGED_SENDING_ENABLED` | `false` |
| `COMPANY_MODULE_ENABLED` | `true`, to test Company plans |
| `PLATFORM_ADMIN_USER_IDS` | The staging staff account's user id, for the read-only readiness and activation checks |
| `BILLING_SENDING_ACTIVATED` | Unset until the activation check passes; then `true` **on staging only** to open checkout. `CAMPAIGN_SENDING_SUSPENDED=true` still blocks every send. |

Never set on staging: `BILLING_LIVE_MODE`, `BILLING_ENFORCEMENT`, a live key.
## Setup steps (each needs owner approval)

1. `railway environment new staging` (empty), then add a Postgres service (template
   `postgres-ssl:18`) and the `email-campaign` service from the same GitHub repository.
2. Set the variables above. Generate secrets locally; never paste production values.
3. Run `staging-env-check.cjs` and continue only on **SAFE**.
4. Deploy the current production commit (`c74b67f`) to staging. The pre-deploy step creates the
   schema on the empty database.
5. Configure the staging Vercel project as above.
6. Acceptance:
   - `GET <staging>/api/health` returns `{"ok":true}`;
   - an owner signs in;
   - a workspace, contacts and a campaign draft can be created;
   - campaign send stays blocked ("Sending is safely suspended");
   - the staging database holds only the staging records just created (the staging Postgres
     service's own row counts), and production's row counts are unchanged;
   - `staging-env-check.cjs` is **SAFE**.

Estimated cost: one more small service and database on the Hobby plan's usage billing.
