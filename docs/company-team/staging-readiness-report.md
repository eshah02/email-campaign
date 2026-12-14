# Company Campaign Sending: Staging Readiness Report

**Date:** 2026-12-07, revised 2026-12-08 · **Branch:** `company/phase-a` (draft PR #11, not merged) · **Status:** prepared, **waiting for your explicit authorization**.

Nothing was deployed, nothing was migrated outside disposable local test databases, and no Railway, Vercel or database setting was changed. No email was sent and the sending holds are unchanged. Every Railway check below was **read-only**: it listed environment and service names, and compared variables in memory as "same" or "different". No secret value was printed or written to disk. The 2026-12-08 revision used only the repository and the existing documents; it contacted no service.

**Staging is NOT deployed. The staging backup and restore test is NOT done.**

> **Update 2026-12-08 (later the same day; supersedes the two lines above and the §4 status).** With the owner's approval, commit `599ab2e` was deployed to the staging service only (deployment `674d7a46`): 25 of 25 migrations applied, 93 tables, health 200, `staging-env-check` SAFE 29/29, company module off, production unchanged. The encrypted backups before (`…20261208T145539Z`, empty database) and after migration (`…20261208T151100Z`) both pass restore verification. The second restore first failed: the backup, taken with this machine's pg_dump 18.6 against the 18.7 server, contained a `pg_attver=N` column option for every column, which PostgreSQL 18.6 rejects. The likely cause is the older pg_dump minor version (not confirmed); the origin of `pg_attver` is unconfirmed. The approved, narrowly scoped restore filter (§4a) removed exactly 971 such statements (one per tagged column) and every check passed, including no schema drift.

## 1. Summary

| Question | Answer |
|---|---|
| Phase B | **CONDITIONAL**. It stays conditional until the usability sessions are held and reviewed. |
| Production | **NOT READY** |
| Can staging reach production resources today? | **No, on every check that could be run** (§3). Staging has its own database, its own secrets and no provider keys. Railway isolates each environment's private network. |
| Is staging ready to deploy? | **NO.** Eight blockers need your decisions or actions (§2). B3 and B8 now have tested tools (D1 §5.4, D6 §5.5) that still need your approval to enable or run; B1, B2 and the remaining items need dashboard actions. |
| Is the encrypted backup and restore test done? | **No.** The procedure and tools exist, but no staging backup has been taken and no restore has been tested (§4). |
| Can participants schedule while sending is paused? | **Yes, in code and tests** (§5.1). It still depends on blocker B3. |
| Platform-staff sender confirmation? | **Built and tested**, off by default, and refused by the server in production (§5.2). |
| Usability sessions | **Prepared, not held.** No session has taken place. |
| New migrations to apply | **Four**: `20261208120000`, `20261209120000`, `20261210120000`, `20261211120000` (repository total 25 migrations, 93 tables). Plan: [phase-b-migration-and-staging-plan.md](phase-b-migration-and-staging-plan.md). |

## 2. Blockers before a staging deployment

| # | Blocker | Evidence | What is needed |
|---|---|---|---|
| **B1** | **Staging deploys from `main`, like production.** The staging app service (`email-campaign-staging`) took the same commit (`a374d44`) at the same moment as production (2026-12-06 19:30:48 UTC). | `railway status --json`, latest deployment metadata: branch `main` in both environments | **Your decision** (D2, §6). |
| **B2** | **The staging app has never built.** Its last 7 deployments all FAILED with "Railpack could not determine how to build the app". The service builds from the repository root, not `backend/`. It has no running deployment and no start command, while production runs `node dist/main.js`. Its pre-deploy (migration) command was not inspected. | `railway deployment list`, then the tail of the failed build log | **Your action in Railway** (§2a, B2). |
| **B3** | **Domain connection cannot finish in staging as it is configured.** Staging has `ENABLE_MANAGED_SENDING_ONBOARDING=false` and `ENABLE_RESEND_CAMPAIGNS=false`, and **no** `CAMPAIGN_RESEND_MANAGEMENT_KEY`. The "email records" step needs the provider, so no domain reaches *Connected*. Without a connected domain there are no sender addresses, so no campaign can be approved or scheduled. That blocks tasks A2, A3, E1 and E5 to E7. | Variable names (§3); `domain-onboarding.service.ts:54` | **Your decision** (D1, §6) |
| **B4** | **Staging has no public API address.** `email-campaign-staging` has no Railway domain, so no frontend can reach it. | `railway status --json`: `domains: []` | **Your action:** generate a Railway domain for the staging service only. |
| **B5** | **Staging frontend.** Staging's `APP_ORIGIN` is the Vercel branch address `email-campaign-git-staging-…vercel.app`. That needs a git branch called `staging`, which does not exist (`git ls-remote`). Vercel's Preview `API_PROXY_ORIGIN` cannot be read from here, because no Vercel CLI or API access is available. Today every preview build fails because the variable is missing (Phase B report, O6). So no preview can reach any API at the moment. | `git ls-remote --heads origin`; `frontend/lib/server/api-origin.cjs` | **Your decision and action** (D3, §6). **It must never point at the production API.** |
| **B6** | **No staging backup, and no restore test** | §4 | **Your action** (D4, §6). |
| **B7** | **Railway PR Environments not checked** (O7) | Not visible in the CLI | **Your manual check.** Until then, no new PRs. |
| **B8** *(new, 2026-12-08)* | **Nobody can create an account in staging.** Sign-up is refused with "Account email delivery is unavailable" (HTTP 503) whenever account email is off, and sign-in requires a verified email for every account created through sign-up. Staging has `AUTH_EMAIL_DELIVERY_ENABLED=false` and no `AUTH_EMAIL_API_KEY` (E-4), and the "capture" mode is refused when `NODE_ENV=production`. So moderators, admin participants and invited employees cannot register or accept invitations. | `backend/src/auth/auth.service.ts` (`signup`: `mail.mode()==='off'` → 503; `login`: `emailVerifiedAt` required unless `legacyAccount`); `backend/src/auth/transactional-email.ts` (`mode()`) | **Your decision** (D6, §6). No seeding tool exists in the repository today. |

## 2a. Resolution detail per blocker

"Exists" says whether the information needed is already established, and where. "Established here" is what the repository shows. Anything not established is marked **Needs owner confirmation**, with how to confirm it.

| # | Exists? | Established here (repository) | Recommendation | Depends on |
|---|---|---|---|---|
| **B1** | Yes: §3.2 A-5, deployment metadata | No `railway.json`, `railway.toml`, `nixpacks.toml`, `Procfile` or `Dockerfile` exists anywhere in the repository (`git ls-files`). Source branch, root directory, build, start and pre-deploy settings live only in the Railway dashboard. Railway follows `main` for production and staging (memory of Phase 7C/7D deploys; `BACKEND-RELEASE.md` "Railway main auto-deploy is owner-confirmed"). | D2: set the **staging** service's source branch to `company/phase-a`. Production stays on `main`. Every later push to `company/phase-a` (docs commits included) then redeploys staging, so pushes become staging deploys. **Needs owner confirmation:** whether the staging service offers a setting to turn automatic deploys off; if it does, turn it off and deploy by hand. | B7 (no PR environments), B2 (otherwise the build fails again) |
| **B2** | Partly: failure cause in §2; production start command `node dist/main.js` | `backend/package.json`: build `nest build` (`npm run build`), start `node dist/main.js` (`npm start`), `package-lock.json` present, `nest-cli.json` source root `src`. Listens on `PORT` (default 4000), health route `GET /api/health` → `{"ok":true,"service":"email-saas-api"}` (`saas.controller.ts:74`). CI uses Node `24.18.0`; there is no `engines` field or `.nvmrc`. Prisma client generation depends on install scripts (`allowScripts` lists `@prisma/client`, `@prisma/engines`, `prisma` 6.19.3). Production pre-deploy: `npx prisma migrate deploy` (owner-confirmed, `BACKEND-RELEASE.md`; `docs/operations/staging.md`). The planned switch to `node scripts/migrate-deploy.cjs` (`docs/operations/application-role.md`) is still pending. | Staging service settings: root directory `backend`; build: Railpack default for Node (`npm ci`, then `npm run build`); start `node dist/main.js`; **pre-deploy `npx prisma migrate deploy`**. Without a pre-deploy command no migration is applied and the new code fails on the new columns. **Needs owner confirmation (read-only, Railway dashboard):** production's current root directory, build command and pre-deploy command, so staging copies them exactly; and staging's current pre-deploy setting. Check the first staging build log for Prisma client generation. | D2 decided first (the fix triggers a build of whichever branch is connected) |
| **B3** | Yes: §2, §6 D1 | `domain-onboarding.service.ts:54` needs the provider for the records step. | D1 option **(b)**, see §6. | D1 approval; then build + review + CI before staging deploy |
| **B4** | Yes: `domains: []` | The address is assigned by Railway when generated; it is not in the repository. **The value cannot be known until it is generated.** | Generate one Railway domain on `email-campaign-staging` only. Then set staging `SENDING_PUBLIC_BASE_URL=https://<that domain>` (Phase 7D runbook §1.2: webhook and unsubscribe links need a public HTTPS origin). | B2 (a running service) |
| **B5** | Partly: current `APP_ORIGIN` points at a branch that does not exist | `frontend/next.config.ts` rewrites `/api/*` to `API_PROXY_ORIGIN`; `api-origin.cjs` refuses to build on Vercel without it and requires a bare HTTPS origin (no `/api`, no path). The API accepts requests only when `Origin` equals `APP_ORIGIN`. | D3: a **separate Vercel project** for staging: root directory `frontend`, production branch `company/phase-a`, its own `API_PROXY_ORIGIN=https://<B4 domain>`, Deployment Protection on. Then set staging `APP_ORIGIN`, `APP_URL`, `PUBLIC_APP_URL`, `CORS_ORIGIN` to that project's stable address. Production's Vercel project is not touched. **Needs owner confirmation:** that the Vercel plan allows a second project, and the stable address it is given. | B4 (the domain value) |
| **B6** | Yes: procedure §4 | Tools: `scripts/ops/db-backup.cjs`, `db-restore-verify.cjs`, drill proven in CI job **Database** on synthetic data only. | D4: back up twice: **before** the deploy (whatever the database holds) and **after** migrations plus test data (a meaningful 25-migration, 93-table restore rehearsal). | Tunnel access and the backup key (owner-held) |
| **B7** | No | Not visible in the repository or CLI. | Owner checks the Railway project settings and confirms PR Environments are off. | None. Gates any new PR. |
| **B8** | Yes: code paths cited above | `User.legacyAccount` defaults to `true` in `schema.prisma`; sign-up creates `legacyAccount=false` and needs verification. | D6: a small, reviewed, staging-only seeding script that creates the moderator and participant accounts as **verified**, with passwords stored in the password manager under **EmailGenZ staging**. It writes only to the staging database, over the tunnel. Not built (about half a day with a test). | D1 build slot; staging deploy (schema must exist); feeds `PLATFORM_ADMIN_USER_IDS` |

### Staging variables needed at deploy time (staging only; production untouched)

| Variable | Staging value | Status |
|---|---|---|
| `COMPANY_MODULE_ENABLED` | `true`, set **after** the module-off smoke test (plan S6) | Absent in both environments today |
| `COMPANY_STAFF_SENDER_CONFIRMATION` | `true`: **set on 2026-12-08** on the staging service `email-campaign-staging` only, with `--skip-deploys`, so nothing was deployed. The owner authorized this. Verified afterwards: staging `true`; production **not set**. It has no effect until the company code is deployed to staging. | The server now **refuses** it in production: it counts as off unless `RAILWAY_ENVIRONMENT_NAME` is set and is not `production`; a `NODE_ENV=production` process without that variable is refused too (`entitlement.ts`, `staffSenderConfirmation`). Staging passed "target is not the production environment" and had no `NODE_ENV` warning on 2026-12-07, so it will be allowed there. |
| `CAMPAIGN_SENDING_SUSPENDED` | `true` (unchanged) | Required by the staff route too |
| `SENDER_CONFIRMATION_DURING_SUSPENSION` | `false` (unchanged) | |
| All other `ENABLE_*` sending flags, `GOOGLE_GMAIL_SENDING_ENABLED` | `false` (unchanged) | |
| `PLATFORM_ADMIN_USER_IDS` | The moderator accounts' user ids only | Ids exist only after B8/D6 |
| `AUTH_REGISTRATION_MODE` / `AUTH_REGISTRATION_EMAILS` | `allowlist` / the test addresses | **Needs owner confirmation:** the list of test addresses (team-controlled domain, never customers) |
| `APP_ORIGIN`, `APP_URL`, `PUBLIC_APP_URL`, `CORS_ORIGIN` | The staging frontend address (D3) | Value known only after D3 |
| `SENDING_PUBLIC_BASE_URL` | `https://<B4 domain>` | Value known only after B4 |
| `AUTOMATION_ENGINE_ENABLED`, `EXPERIMENT_ENGINE_ENABLED` | Recommend `false` for the sessions | Currently `true` (§7) |
| `AUTH_SECURITY_EXTENSIONS_ENABLED` | Match production | **Needs owner confirmation:** current staging value (read the variable in the dashboard). The company "require an authenticator" check (V12) needs MFA to work. |
| `STAGING_PROVIDER_SIMULATOR` | `true` (D1, §5.4) | Not set. Approval 1. Refused by the server in production; `staging-env-check` fails if production has it |
| `ENABLE_MANAGED_SENDING_ONBOARDING`, `ENABLE_RESEND_CAMPAIGNS` | `true`, **only together with** `STAGING_PROVIDER_SIMULATOR=true` | Currently `false`. `staging-env-check` allows them only with the simulator |
| `SMTP_CREDENTIAL_KEYS`, `SMTP_ACTIVE_KEY_ID` | Staging-only keys (must differ from production) | **Needs owner confirmation** that they are set in staging (the simulator's placeholder credentials are stored encrypted) |

## 3. Staging isolation verification checklist

These checks ran on 2026-12-07 against the Railway project `campaignos-production` (environments `production` and `staging`). Every one was read-only. **PASS** means verified with the evidence shown. **OWNER** means it cannot be verified from here.

### 3.1 Database

| # | Check | Result | Evidence |
|---|---|---|---|
| D-1 | Staging has its own Postgres service and volume | **PASS** | Staging: `Postgres-lJpR` (service `5013959f…`), volume `postgres-volume-9O0m`. Production: `Postgres` (service `bf790d42…`), volume `postgres-volume`. |
| D-2 | The staging app's `DATABASE_URL` is the staging Postgres URL, not production's | **PASS** | In-memory SHA-256 comparison. Staging app vs staging Postgres: equal. Staging app vs production Postgres: not equal. |
| D-3 | Staging database host | **PASS** | `postgres-ljpr.railway.internal`. Production is `postgres.railway.internal`. |
| D-4 | Staging database password differs from production; no staging variable contains the production password | **PASS** | `PGPASSWORD` and `POSTGRES_PASSWORD`: different. Substring check: false. |
| D-5 | Neither database has a public URL | **PASS** | No `DATABASE_PUBLIC_URL` in either environment |
| D-6 | Staging database contents, migrations and size | **OWNER** | Not inspected. It has no public endpoint and needs a tunnel (§4). **Inference, not verified:** every staging build failed, so the pre-deploy migration step has probably never run and the database probably holds no application schema. If so, the first successful deploy applies **all 25 migrations**, not only the 4 new ones. Record the real state at checklist step 8 (§9). |

### 3.2 API

| # | Check | Result | Evidence |
|---|---|---|---|
| A-1 | Staging runs its own app service | **PASS** | `email-campaign-staging` (`fd38026a…`), separate from `email-campaign` (`98aabcc3…`) |
| A-2 | Staging origins are not production's | **PASS** | `APP_ORIGIN`, `APP_URL`, `PUBLIC_APP_URL`, `CORS_ORIGIN` and `SENDING_PUBLIC_BASE_URL` are all staging Vercel branch addresses, different from production |
| A-3 | Staging has no public API address | **PASS** today, but this is blocker **B4** | `domains: []` |
| A-4 | Staging app is not running | Observation | No active deployment; every build has failed (B2) |
| A-5 | Staging deploys only from an approved branch | **FAIL**: it follows `main` (B1) | Deployment metadata |

### 3.3 Credentials and secrets

| # | Check | Result | Evidence |
|---|---|---|---|
| C-1 | Every secret differs from production | **PASS** | Different: `JWT_SECRET`, `SMTP_CREDENTIAL_KEYS`, `SMTP_ACTIVE_KEY_ID`, `UNSUBSCRIBE_SIGNING_KEY`, `AUTH_EMAIL_KEYS`, `AUTH_MFA_KEYS`, plus their key ids |
| C-2 | No staging value contains any production value of 16 or more characters | **PASS** | In-memory substring scan across every variable: none |
| C-3 | Production-only credentials are absent from staging | **PASS** | Absent from staging: `CAMPAIGN_RESEND_MANAGEMENT_KEY`, `AUTH_EMAIL_API_KEY`, `AUTH_EMAIL_FROM`, `GOOGLE_OAUTH_CLIENT_ID`/`SECRET`, `API_PROXY_ORIGIN`, `AUTH_SECURITY_REVIEW_APPROVED` |
| C-4 | The repository's staging safety check | **PASS, SAFE: 28 passed, 0 failed, 0 warnings** (2026-12-08, rerun before the staff-confirmation flag was set; 27/27 on 2026-12-07) | `node scripts/ops/staging-env-check.cjs --project … --service email-campaign --staging-service email-campaign-staging`. Rule 28 is new: production's `COMPANY_STAFF_SENDER_CONFIRMATION` must not be `true`. |

### 3.4 Email provider and sending

| # | Check | Result | Evidence |
|---|---|---|---|
| E-1 | Sending hold on | **PASS** | `CAMPAIGN_SENDING_SUSPENDED=true` in staging (and production, unchanged) |
| E-2 | Campaign sending paths off | **PASS** | `ENABLE_CAMPAIGN_SENDING`, `ENABLE_RESEND_CAMPAIGNS`, `ENABLE_MANAGED_SENDING_ONBOARDING`, `ENABLE_SMTP_VERIFICATION`, `ENABLE_ENGAGEMENT_TRACKING`, `ENABLE_POSTMASTER` and `GOOGLE_GMAIL_SENDING_ENABLED` are all `false` |
| E-3 | No confirmation emails | **PASS** | `SENDER_CONFIRMATION_DURING_SUSPENSION=false` (production has `true`; unchanged) |
| E-4 | No account emails | **PASS** | `AUTH_EMAIL_DELIVERY_ENABLED=false`, and no `AUTH_EMAIL_API_KEY`. Consequence: B8. |
| E-5 | No provider key of any kind | **PASS** | No Resend management key, no auth email key, no Google client |

### 3.5 Network

| # | Check | Result | Evidence |
|---|---|---|---|
| N-1 | The staging private network cannot reach production services | **PASS (documented platform behaviour)** | Railway: "Each environment has its own isolated network" (docs.railway.com/guides/private-networking). This was not tested by connecting from staging, which would need a running staging service. |
| N-2 | Even if a production host were reachable, the staging credentials would not open it | **PASS** | D-4 and C-1 |
| N-3 | The staging frontend cannot call the production API | **OWNER** (B5) | Today no preview can build at all (O6). Once B5 is set up, confirm the staging frontend's `API_PROXY_ORIGIN` is the staging domain. |
| N-4 | Outbound traffic from staging | Accepted | Staging may make public DNS lookups (domain ownership check) and nothing else that sends. Provider calls are impossible without keys (E-5). |

### 3.6 Re-run before deployment

Run the same checks again immediately before deploying, after the B-items are fixed:
1. `node backend/scripts/ops/staging-env-check.cjs --project e3ad7452-3087-4aa6-be1a-699fa2ccce7e --service email-campaign --staging-service email-campaign-staging`. It must print **SAFE**.
2. `railway status --json`: confirm the staging source branch, the root directory and the domain. Production must be unchanged.
3. Vercel dashboard (owner): confirm the staging frontend's `API_PROXY_ORIGIN` is the staging Railway domain.

## 4. Encrypted backup and restore test (required; **NOT DONE**)

**Status: not started. There is no evidence, and none is claimed.** It needs the backup encryption key and database credentials from the team password manager, plus an SSH tunnel to the staging database. Those are owner-held.

| Step | Command (from `backend/`, PowerShell) | Evidence to record |
|---|---|---|
| R1. Tunnel to the **staging** database (no public endpoint is created) | `railway connect Postgres-lJpR -e staging --ssh --tunnel-only --port 6543` | The tunnel's target service is `Postgres-lJpR` and the environment is `staging` |
| R2. Encrypted logical backup | `$env:BACKUP_ENCRYPTION_KEY="<password manager>"`, then `node scripts/ops/db-backup.cjs …`, as in [backup-and-restore.md](../operations/backup-and-restore.md) §"Taking an off-platform backup". Point it at port 6543 and the staging credentials. | The manifest: file name, SHA-256, key fingerprint, migrations, table count, row count per table |
| R3. Restore test into a new local disposable cluster (port 55433) | `node scripts/ops/db-restore-verify.cjs --manifest <manifest>` (add `--check-keys` with the **staging** keys) | All five checks pass: checksum, decryption, `pg_restore` without error, matching migrations and row counts, valid constraints |
| R4. Optional Railway-side backup | Railway dashboard → `Postgres-lJpR` → Backups → create a manual backup | Backup name and time. Railway restores only into the same environment, as a new volume. |
| R5. Store | Keep the encrypted file and manifest outside the repository | Location (not in git) |

Notes:
- The tooling was proven on synthetic data on 2026-11-30 (15/15 drill checks; it runs in CI as job **Database**). It has never run against staging.
- An open item carries over from Phase 5: the read-only `emailgenz_backup` role may not exist in the staging database (it certainly does not if the database is empty, D-6). If it is missing, creating it is a staging database change and needs your approval. The alternative is a one-off backup with the staging owner credentials over the tunnel.
- If R1 shows an empty database, the pre-deploy backup proves only the procedure. That is why D4 recommends a second backup and restore test after migrations and test data (§9, step 17).
- Staging data is synthetic only. Never restore a production backup into staging (`docs/operations/staging.md`).

### 4a. Restore verification: `pg_attver` column options and the PostgreSQL version mismatch (approved fix, 2026-12-08)

| Item | Result |
|---|---|
| Observed | The staging backup was taken with this machine's **pg_dump 18.6** against the staging server (PostgreSQL `18.7-1.pgdg13+5`) and contains one `ALTER TABLE ONLY … ALTER COLUMN … SET (pg_attver=N);` per column (971). PostgreSQL 18.6 rejects the option. In CI (`18.7-1.pgdg24.04+5`) the server accepts it and appears to set its own value on new columns (a supplied value was replaced), and a backup taken with pg_dump 18.7 contained **no** such statements. |
| Likely cause (**not confirmed**) | The older pg_dump minor version (18.6) writes a setting that the server's own pg_dump (18.7) leaves out. |
| Origin of `pg_attver` | **Unconfirmed.** Our migrations do not create it. Earlier statements in this report and in commits `f176036`/`438fefa` (a Railway platform option; "stock PostgreSQL rejects it"; "a fresh 18.7 cluster did not set it") were wrong or incomplete; CI failures on both commits exposed this and the drill was corrected each time. |
| Backup guard (2026-12-09) | `db-backup.cjs` now refuses when pg_dump is older than the server by major or minor version (newer is fine; no override; unit-tested). Consequence: this machine's 18.6 tools can no longer back up the 18.7 staging server until the local tools are upgraded (owner decision pending with the recovery strategy). |
| Local PostgreSQL | Stays 18.6 (owner decision); an upgrade is reconsidered with the recovery strategy. Restores on 18.6 rely on the filter. |
| Fix | `scripts/ops/restore-filter.cjs`: removes only that exact single-option statement, only for tables created earlier in the same script, never inside COPY data. The restore now runs as one transaction with `ON_ERROR_STOP`. Report field `checks.excludedStatements.count`. The encrypted backup is not modified (SHA-256 identical before and after). |
| Tests | `test/restore-filter.test.cjs` (6 unit tests, matching and 14 non-matching forms). `scripts/ops/restore-filter-drill.cjs` **probes** whether the server accepts `pg_attver` (not inferred from the version), then checks: the filter alone removes exactly the 2 eligible statements and never a combined setting; the filtered script restores on every server; where unsupported (18.6, local) the unfiltered script is rejected with nothing left behind and the filtered restore carries no `pg_attver`; where supported (18.7, CI) the unfiltered script restores and a combined setting keeps `n_distinct=5` (the supplied `pg_attver` value is not asserted); an unrelated error, an unknown option and `pg_attver` on a table the script did not create still fail with nothing left behind on every server. `test/backup-compat.test.cjs` (6 tests): matching, newer and older clients, version parsing. `backup-drill.cjs` 15/15 unchanged. |
| Staging evidence | `…20261208T151100Z`: checksum, decryption, restore (971 excluded), 25 migrations, 93 tables, 25 rows (every table matches), 964 constraints valid, no drift from `prisma/schema.prisma`; restored copy deleted. `--expect-tables 92` correctly fails. |
| Production | Not examined (owner instruction). If production's database carries the same option, restores into PostgreSQL older than its server need this filter too. |

## 5. What was built in this revision (tested locally and in CI; not deployed)

### 5.1 Scheduling while sending is paused

**Before:** while the hold was on, *Schedule* saved the schedule, then tried to arm it, failed, and showed an error. The saved schedule could never go out, because the worker only reads armed jobs.

**Now:**
- The campaign screen reports `sendingPaused`. This is either the environment hold or the platform switch.
- While paused, *Schedule* saves the schedule and says: "Campaign scheduled. Sending is paused on EmailGenZ right now, so it will not go out until sending resumes and the schedule is confirmed." **No delivery job is created and no recipients are prepared.**
- After sending resumes, a **Confirm schedule** button arms the saved schedule.
- If the time passed while paused, the screen says nothing was sent and asks for a new time. The engine already refuses to arm an overdue schedule.

Tests:
- **B12** (Postgres): saved while paused; the arm attempt is refused; zero jobs and zero recipients; the platform switch alone also counts as paused; the overdue state works.
- **Playwright**: no error flash; no send call while paused; one *Confirm schedule* call after resuming.

### 5.2 Platform-staff sender confirmation (moderator-assisted)

**Route:** `POST /api/platform/company-addresses/:id/confirm {reason}`. Only platform staff (`PLATFORM_ADMIN_USER_IDS`) can call it, and it is rate-limited like the other staff routes. It works only when **both** of these are set on the server:
- `COMPANY_STAFF_SENDER_CONFIRMATION=true` (default off; testing environments only)
- `CAMPAIGN_SENDING_SUSPENDED=true`

**Production refusal (added 2026-12-08):** even if the variable is set by mistake, the server treats it as off in production. It is allowed only when `RAILWAY_ENVIRONMENT_NAME` is set and is not `production`, or for local and test processes where `NODE_ENV` is not `production`. The staging safety check also fails if production has it set.

It writes the same fields as the emailed confirmation, bound to the current connection version and classification, in one conditional update. For a personal address it records the assigned active member as the confirmer. It sends **no email**. It is audited for the company ("EmailGenZ staff confirmed … for testing, without a confirmation email") and on the platform audit log, with the reason.

Refusals:
- feature off, or refused in production (403)
- not staff (403)
- hold off (409)
- not a company (409)
- turned off, unclassified or domain not connected (409)
- personal owner no longer active (409)
- already confirmed (409)
- missing reason or unknown fields (400)

Test **B11** (Postgres) covers every refusal and both address types. It confirms that no confirmation email is sent, that the engine authorises the assigned member, and that both audit logs are written.

**Accepted risk:** staff confirmation skips proof of mailbox control. That is why it is limited to testing environments, behind two server switches and the production refusal, and audited.

### 5.3 Moderator-assisted DNS

The domain screens already show the records and plain instructions for IT. In the sessions, the participant follows the steps and copies the records. The moderator publishes them in the test domain's DNS panel and the participant presses *Check*. The ownership check uses public DNS only. Reaching *Connected* uses the D1 simulator (§5.4): the moderator also publishes the two records it shows.

### 5.4 D1: staging provider simulator (built and tested 2026-12-08; not enabled anywhere)

Lets a moderator's test domain reach *Connected* in staging with **no provider account and no provider key** (blocker B3). Code: `backend/src/sending/staging-provider-simulator.ts`, switch in `provider-simulator-switch.ts`, shared refusal rule in `backend/src/staging-only.ts`.

- **Switch:** `STAGING_PROVIDER_SIMULATOR=true`. Refused in production even if set by mistake: a Railway environment named `production…`, or `NODE_ENV=production` without a Railway environment name, keeps the simulator off and logs `staging_provider_simulator_refused`. `staging-env-check` fails if production has the variable.
- **No provider traffic:** while it is active, every call the managed-domain and Resend clients make is answered inside the application; any other host or unknown operation is refused. No real key is used (a placeholder management key, and simulator-only sending keys, are stored).
- **Never sends:** every email request (campaigns and sender confirmations) gets HTTP 403, which the sending code records as a definite failure with no retry. The sending hold stays on as well.
- **Real DNS checks:** the domain screen shows two records (SPF TXT `send.<domain>` = `v=spf1 -all`, which authorizes no sender, and DKIM TXT `resend._domainkey.<domain>`). The domain is verified only when both are visible in **public DNS**. Ownership and DMARC use the application's normal DNS checks. State lives in the database, so restarts lose nothing, and a removed record is noticed on the next check.
- **Staging variables it needs** (approval 1): `STAGING_PROVIDER_SIMULATOR=true`, `ENABLE_MANAGED_SENDING_ONBOARDING=true`, `ENABLE_RESEND_CAMPAIGNS=true` (the env check allows these two only together with the simulator), staging-only `SMTP_CREDENTIAL_KEYS` and `SMTP_ACTIVE_KEY_ID` (to store the placeholder credentials), and `SENDING_PUBLIC_BASE_URL` (after B4). `CAMPAIGN_RESEND_MANAGEMENT_KEY` must stay absent.
- **Tests:** PostgreSQL suite B14 (domain added, records shown, DNS looked up, DKIM alone not enough, both records → *Connected*, only placeholder keys stored, sends refused with 403, production refusal in three forms); `staging-env-check` unit test.

### 5.5 D6: staging account seeding (built and drilled 2026-12-08; not run against staging)

Creates verified moderator and participant accounts directly in the staging database (blocker B8), because staging sends no account email. Script: `backend/scripts/ops/staging-seed-accounts.cjs` (needs `npm run build`).

```
node scripts/ops/staging-seed-accounts.cjs --project <railway project id> \
  --staging-db-service <staging Postgres service> --production-db-service <production Postgres service> \
  --accounts accounts.json --out <new file outside the repository> [--dry-run]
```

- The connection string is read from the **staging** Postgres service (`DATABASE_PUBLIC_URL`) with the Railway CLI, into memory; it is never typed, passed as an argument or printed. The Postgres service names must be read in the dashboard; they are not assumed here.
- **Refuses:** an environment named like production; a staging service reporting another environment; a target whose host, port and database, or password, matches any production database URL; a database missing any repository migration; a database with more than 50 accounts; more than 20 accounts per run; invalid or duplicate addresses; an `--out` path inside the repository or one that already exists.
- **Only creates:** an existing account is never changed (no password reset, no verification). New accounts are verified, non-legacy, without MFA. Each creation writes an `AuthSecurityEvent` (`STAGING_ACCOUNT_SEEDED`) and a `PlatformAuditEvent` (`staging.account_seeded`).
- **Passwords:** random, written only to the new `--out` file (owner-only on Linux/macOS; on Windows put it in a private folder), never printed. Move them to the password manager under "EmailGenZ staging" and delete the file.
- **Use only mailboxes the moderator controls**, never customer addresses. Run `--dry-run` first.
- **Tests:** `staging-seed-drill.cjs` (17 checks on a throwaway cluster, in CI) and a unit test of the target decision.

### 5.6 D7: 5-second migration lock timeout (approved and implemented 2026-12-08)

Each of the four company migrations is one `DO` block that sets `lock_timeout` to 5 s for its own transaction. One statement is atomic however it is sent, and a failure never leaves the session in an aborted transaction, so PostgreSQL's error (SQLSTATE `55P03`) reaches Prisma and is saved in `_prisma_migrations`. The first design (`BEGIN; SET LOCAL …; COMMIT;`) was rejected after the drill showed Prisma then reported only "current transaction is aborted" and lost the real error. `scripts/migrate-deploy.cjs` now names the failure (`LOCK_TIMEOUT` or `FAILED_MIGRATION_RECORDED`), the migration, and the recovery steps. **Use `node scripts/migrate-deploy.cjs` as the staging pre-deploy command** so this guidance is printed. `migration-lock-drill.cjs` (21 checks, in CI) proves: failure after the timeout instead of hanging, no partial changes, failure recorded with the lock-timeout error, blind retry refused, recovery with `migrate resolve --rolled-back` and a clean redeploy. Already-deployed migrations are unchanged. These four files must not change again once any environment applies them (checksum).

## 6. Decisions needed from you

| # | Decision | Options | Recommendation | Depends on / unblocks |
|---|---|---|---|---|
| **D1** *(decided: built, §5.4)* | How a test domain reaches *Connected* in staging (B3) | Option (b) was approved and built as a staging provider simulator (§5.4): no provider account or key, sends refused, records checked in public DNS. | Enable in staging with approval 1. | Unblocks V2, V3, V9, V15, V16 and usability tasks A2, A3, E1, E5 to E7. |
| D2 | Deployment method (B1) | Change the staging source branch, or a one-off `railway up` | Change the staging service's source branch to `company/phase-a`. A `railway up` deploy is replaced by the next push to whichever branch staging follows, and while staging follows `main` a merge would also deploy production. Decide later whether staging goes back to `main`; it never should while PR #11 is open. | Before B2's fix (the fix triggers a build) |
| D3 | Staging frontend (B5) | A branch-scoped Preview variable in the production Vercel project, or a separate Vercel project | A separate Vercel project (§2a, B5), so production's Vercel settings are never touched and the missing Preview variable (O6) does not matter. | Needs B4's domain |
| D4 | Staging database | Back up and keep, or declare it disposable | Back up and run the restore test before the deploy, and again after migrations plus test data (§4). Even if declared disposable, the restore test is still required before production. | Needs tunnel and key (owner) |
| D5 | Scheduling task E7 | Keep the hold (now handled gracefully, §5.1) | Keep the hold | None |
| **D6** *(decided: built, §5.5)* | How test accounts are created (B8) | Option (b) was approved and built: `staging-seed-accounts.cjs` (§5.5). | Run once after the staging deploy, with approval 10. | Before `PLATFORM_ADMIN_USER_IDS` and the sessions |
| **D7** *(decided: implemented, §5.6)* | 5-second migration lock timeout | Implemented as one `DO` block per migration (the explicit `BEGIN`/`COMMIT` form was rejected after testing). | Done | Files are final before checklist step 2 |
| D8 *(PR review R-14)* | May admins and collaborators send to an employee's private contacts? | **Decided by the owner (2026-12-08) and implemented in revision 5** (phase-b-report §17.2) as an employee opt-in: private unless the member shares them (migration `20261211120000`; admins then see them read-only and may dispatch the member's own campaigns to the member's private lists) | Decided: private by default; access only with the employee's explicit, revocable sharing. | Expected results of V6–V8 and V7a (§9, step 19d) |

## 7. Remaining risks

| Risk | Severity | Handling |
|---|---|---|
| A merge to `main` deploys **both** production and staging (B1) | High (process) | PR #11 is never merged. B1 is decided before any staging deploy. |
| A staging frontend wrongly pointed at the production API (B5, N-3) | High if it happens | Owner checks the Vercel value. Never reuse production's value. |
| Staff confirmation skips proof of mailbox control | Medium (accepted for staging) | Two switches, staff-only, audited, refused by the server in production, and checked by `staging-env-check`. The release checklist must still confirm `COMPANY_STAFF_SENDER_CONFIRMATION` is absent in production, and staff-confirmed staging addresses never carry over. |
| Engines enabled in staging (`AUTOMATION_ENGINE_ENABLED`, `EXPERIMENT_ENGINE_ENABLED` = true) | Low | Every send path is blocked by the hold and missing keys. Recommend turning them off for the sessions. |
| No staging backup or restore evidence | High until done | §4 |
| Production still has no backups (O9; Railway backups must be scheduled by hand) | High | Before any production migration |
| Pushes to `company/phase-a` redeploy staging once D2 is applied | Medium (process) | Push only when a staging deploy is acceptable; turn automatic deploys off if the setting exists. |
| Migration files edited after staging applied them (D7) | Medium | The four files are final (D7 `DO` blocks, §5.6). Never edit them once any environment has applied them. |
| The membership-removal and ownership-transfer transaction (O2) | Low | **Phase C issue**, as you decided |
| Usability not validated | Blocks production | Sessions after staging approval; results reviewed with you |
| The staging Postgres was created 2026-11-30; its contents and migration level are unknown (probably empty, D-6) | Medium | Record at checklist step 8. Run the backup first. |

## 8. Exact approvals requested

Nothing below will be started without your explicit "approved" for that item. Each row gives the information status, what it depends on, and the wording that would authorize it.

| # | Item | Information status | Depends on | Approval wording needed from you |
|---|---|---|---|---|
| 1 | **D1** domain connection | Built and tested (§5.4); not enabled anywhere | 8 | "Approved: in staging only, set `STAGING_PROVIDER_SIMULATOR=true`, `ENABLE_MANAGED_SENDING_ONBOARDING=true` and `ENABLE_RESEND_CAMPAIGNS=true`; keep `CAMPAIGN_SENDING_SUSPENDED=true`, all other sending flags off and no provider key; run `staging-env-check` → SAFE." |
| 2 | **B1/D2** staging branch | Complete. Railway setting must be changed in the dashboard. | 6 (PR environments off) | "Approved: change the staging service `email-campaign-staging` source branch to `company/phase-a`. Production stays on `main`. Turn off staging automatic deploys if the setting exists." |
| 3 | **B2, B4** service settings and domain | Build and start commands established (§2a). **Needs owner confirmation:** production's root directory, build and pre-deploy commands (read in the dashboard). | 2 | "Approved: set staging root directory `backend`, start `node dist/main.js`, pre-deploy `npx prisma migrate deploy` (or production's confirmed value), and generate one Railway domain for staging only. I will make the change / I authorize the CLI." |
| 4 | **B5/D3** staging frontend | Recommendation complete. **Needs owner confirmation:** Vercel plan allows a second project; its address. | 3 (domain) | "Approved: create a separate Vercel project for staging from `frontend/`, production branch `company/phase-a`, `API_PROXY_ORIGIN` = the staging Railway domain, Deployment Protection on. I confirm it is not the production API." |
| 5 | **B6/D4** backup and restore | Procedure complete (§4); not done | Tunnel and key (owner) | "Approved: run the encrypted staging backup and restore test (R1–R5) before the deploy and again after verification data exists. Use the staging owner credentials over the tunnel if `emailgenz_backup` is missing." |
| 6 | **B7** PR environments | Not established | None | "Confirmed: Railway PR Environments are off for the project." |
| 7 | **Staging variables** (§2a table) | Values listed; three depend on later steps (origins, domain, staff ids) | 3, 4, 10 | "Approved: set the staging-only variables in §2a (`COMPANY_STAFF_SENDER_CONFIRMATION=true` is already set, 2026-12-08), `COMPANY_MODULE_ENABLED=true` after the module-off smoke test, and engines off. Production variables unchanged." |
| 8 | **Staging deployment and the four migrations** `20261208120000`, `20261209120000`, `20261210120000`, `20261211120000` (all 25 if the database is empty) | Plan complete ([plan](phase-b-migration-and-staging-plan.md) §0–§3) | 1–7, 11, and D1 tool merged into the branch if (b) | "Approved: deploy commit `<sha>` of `company/phase-a` to the staging environment only, letting the pre-deploy step apply the pending migrations to the staging database only, then run checklist §9 steps 10–21." |
| 9 | **Usability sessions** | Kit prepared | 8 and verification passing | "Approved: schedule 3 to 5 usability sessions in staging." |
| 10 | **D6** test accounts | Built and drilled (§5.5); not run against staging | 8 (schema), the list of test addresses, the Postgres service names | "Approved: run `staging-seed-accounts.cjs` (dry run first) against the staging database only, for these addresses: …" |
| 11 | **D7** `lock_timeout` | Approved and implemented 2026-12-08 (§5.6) | None | None further |

Production remains NOT READY, and Phase C does not start until you approve it.

## 9. Staging deployment checklist (approval-gated)

**Nothing in this checklist has been done.** "Owner" means you; "Engineer" means the assistant or a team engineer acting with the named approval. Every step that touches Railway, Vercel or a database needs the approval shown.

| # | Step | Who | Gate |
|---|---|---|---|
| 1 | Confirm PR #11 is still a draft and unmerged; production deployment, variables and holds unchanged (read-only) | Engineer | None (read-only) |
| 2 | Finalize the branch: the four migration files are final (D7, §5.6); D1 and D6 tools are on the branch; CI green on that exact commit; record the commit SHA | Engineer | Commit/push approval |
| 3 | Confirm Railway PR Environments are off | Owner | Approval 6 |
| 4 | Set the staging source branch (D2) | Owner (or Engineer with CLI authority) | Approval 2 |
| 5 | Fix staging service settings: root `backend`, start `node dist/main.js`, pre-deploy command; generate the staging Railway domain | Owner (or Engineer) | Approval 3 |
| 6 | Create the staging frontend project and its `API_PROXY_ORIGIN` | Owner | Approval 4 |
| 7 | Set the staging variables (except `COMPANY_MODULE_ENABLED` and `PLATFORM_ADMIN_USER_IDS`); run `staging-env-check` → **SAFE**; `railway status --json` shows branch, root and domain; production unchanged | Owner sets; Engineer checks (read-only) | Approval 7 |
| 8 | Open the tunnel; record the staging database state: `_prisma_migrations`, table count, row counts, size (D-6) | Owner (credentials) | Approval 5 |
| 9 | Encrypted backup and restore test R1–R5 (pre-deploy) | Owner, or Engineer with approval | Approval 5 |
| 10 | Deploy the recorded commit **to staging only** | Owner (or Engineer) | Approval 8 |
| 11 | Watch the build and pre-deploy logs: expected "4 migrations" pending (or all 25 on an empty database), "All migrations have been successfully applied"; watch `pg_locks` from a second read-only session | Engineer | Approval 8 |
| 12 | Post-migration checks (plan §2.3): `prisma migrate status`, 25 finished migrations, 93 tables, constraints and indexes present, row counts unchanged | Engineer | Approval 8 |
| 13 | `GET https://<staging>/api/health` → `{"ok":true,...}`; `staging-env-check` still **SAFE** | Engineer | Approval 8 |
| 14 | Smoke test with the module **off** (plan S6) | Engineer | Approval 8 |
| 15 | Create the test accounts with `staging-seed-accounts.cjs` (dry run, then real run; §5.5); store passwords in the password manager; set `PLATFORM_ADMIN_USER_IDS` to the moderators | Owner / Engineer | Approvals 7, 10 |
| 16 | Set `COMPANY_MODULE_ENABLED=true` in staging | Owner | Approval 7 |
| 17 | Second encrypted backup and restore test, now with 25 migrations and test data | Owner, or Engineer with approval | Approval 5 |
| 18 | Platform staff grant early access to a test company; grant visible in the audit log (V1) | Engineer | Approval 8 |
| 19 | Verification list (plan §4 references): | Engineer | Approval 8 |
| 19a | Domain connection: test domain reaches *Connected* through the simulator after the moderator publishes its records, with no provider call and no email (V2; D1, §5.4) | | |
| 19b | Company sending workflow: sender address created and assigned; campaign written, approval requested, approved; *Send* refused with the hold message; **no job** (V3, V4, V9) | | |
| 19c | Staff confirmation: shared and personal address confirmed by staff, no email, both audit logs; refused when the variable is unset (V16) | | |
| 19d | Employee private-contact restrictions: a second employee cannot see the first's contacts, lists or campaigns; admin view read-only; private list not selectable by admin; contact sharing off by default and effective only after the employee opts in (V5–V8, V7a, V11a) | | |
| 19e | Sending suspension: hold on throughout; `CampaignSendJob` count unchanged; workspace and platform suspension show as paused (V9, V15) | | |
| 19f | Scheduled campaigns: schedule while paused saves with the explanation, no delivery job, no recipients; overdue note shown (V15) | | |
| 19g | Audit logs: early access, staff confirmation, reassignment and approvals recorded; staff identity shown as "EmailGenZ" (V1, V11, V16) | | |
| 19h | Tenant isolation: a member of company A gets 404 on company B's ids; percent-encoded ids still enforce the authenticator policy (V6, V12, R-1) | | |
| 19i | Remaining plan checks V10, V11, V13, V14 | | |
| 20 | Re-run isolation checks §3.6; production deployment, variables and holds unchanged (V17) | Engineer | Approval 8 |
| 21 | Report evidence (logs, manifests, check results) to the owner; then ask for approval 9 | Engineer | Approval 9 |
