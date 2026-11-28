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
node backend/scripts/ops/staging-env-check.cjs --project <railway project id> --staging staging --production production
```

The check reads both environments into memory and prints only rule names and variable names. It
exits non-zero (**UNSAFE**) if staging:

- is the production environment;
- has the sending hold lifted, or any sending or probing feature enabled;
- holds the managed-sending key;
- allows open registration;
- shares any secret, origin or database with production;
- has any other value of 16 or more characters copied verbatim from production.

A duplicated production environment fails it on more than a dozen points (unit-tested).

## Test accounts

- Use addresses at a domain the team controls, for example `qa+owner@<company domain>`. Never
  use customer addresses.
- Only addresses listed in `AUTH_REGISTRATION_EMAILS` can register. Add the test owner there,
  then invite other test members from the app.
- Store the test account passwords in the password manager under **EmailGenZ staging**.

## Vercel (needs Vercel project access)

1. Create a Git branch `staging`; Vercel builds a preview for it with a stable branch URL.
2. In Vercel project settings, under Environment Variables, add `API_PROXY_ORIGIN` = the staging
   backend's Railway URL, scoped to **Preview** for branch `staging` only. Production keeps its
   own value.
3. Set the staging backend's `APP_ORIGIN` and `CORS_ORIGIN` to that branch URL.
4. Keep Vercel Deployment Protection on for previews, so staging is not public.

All other preview deployments keep pointing at production's API (Vercel default). They are
**not** staging; use only the `staging` branch URL for testing.

## Setup steps (each needs owner approval)

1. `railway environment new staging` (empty), then add a Postgres service (template
   `postgres-ssl:18`) and the `email-campaign` service from the same GitHub repository.
2. Set the variables above. Generate secrets locally; never paste production values.
3. Run `staging-env-check.cjs` and continue only on **SAFE**.
4. Deploy the current production commit (`c74b67f`) to staging. The pre-deploy step creates the
   schema on the empty database.
5. Configure Vercel as above.
6. Acceptance:
   - `GET <staging>/api/health` returns `{"ok":true}`;
   - an owner signs in;
   - a workspace, contacts and a campaign draft can be created;
   - campaign send stays blocked ("Sending is safely suspended");
   - the staging database holds only the staging records just created (the staging Postgres
     service's own row counts), and production's row counts are unchanged;
   - `staging-env-check.cjs` is **SAFE**.

Estimated cost: one more small service and database on the Hobby plan's usage billing.
