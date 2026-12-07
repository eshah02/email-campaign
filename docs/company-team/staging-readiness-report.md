# Company Campaign Sending: Staging Readiness Report

**Date:** 2026-12-07 · **Branch:** `company/phase-a` (draft PR #11, not merged) · **Status:** prepared, **waiting for your explicit authorization**.

Nothing was deployed, nothing was migrated outside disposable local test databases, and no Railway, Vercel or database setting was changed. No email was sent and the sending holds are unchanged. Every Railway check below was **read-only**: it listed environment and service names, and compared variables in memory as "same" or "different". No secret value was printed or written to disk.

## 1. Summary

| Question | Answer |
|---|---|
| Phase B | **CONDITIONAL**. It stays conditional until the usability sessions are held and reviewed. |
| Production | **NOT READY** |
| Can staging reach production resources today? | **No, on every check that could be run** (§3). Staging has its own database, its own secrets and no provider keys. Railway isolates each environment's private network. |
| Is staging ready to deploy? | **NO.** Seven blockers need your decisions or actions (§2). The most important are B1 to B3. |
| Is the encrypted backup and restore test done? | **No.** The procedure and tools exist, but no staging backup has been taken and no restore has been tested (§4). |
| Can participants schedule while sending is paused? | **Yes, in code and tests** (§5.1). It still depends on blocker B3. |
| Platform-staff sender confirmation? | **Built and tested**, off by default (§5.2). |
| Usability sessions | **Prepared, not held.** No session has taken place. |

## 2. Blockers before a staging deployment

| # | Blocker | Evidence | What is needed |
|---|---|---|---|
| **B1** | **Staging deploys from `main`, like production.** The staging app service (`email-campaign-staging`) took the same commit (`a374d44`) at the same moment as production (2026-12-06 19:30:48 UTC). | `railway status --json`, latest deployment metadata: branch `main` in both environments | **Your decision:** how the branch reaches staging. Option (a): change the staging service's source branch to `company/phase-a`. Option (b): a one-off `railway up` from the branch checkout. Note that a CLI deploy is replaced by the next `main` deploy. Production must stay on `main`. |
| **B2** | **The staging app has never built.** Its last 7 deployments all FAILED with "Railpack could not determine how to build the app". The service builds from the repository root, not `backend/`. It has no running deployment and no start command, while production runs `node dist/main.js`. | `railway deployment list`, then the tail of the failed build log | **Your action in Railway:** set the staging service's root directory to `backend` and the start command to `node dist/main.js`, to match production. |
| **B3** | **Domain connection cannot finish in staging as it is configured.** Staging has `ENABLE_MANAGED_SENDING_ONBOARDING=false` and `ENABLE_RESEND_CAMPAIGNS=false`, and **no** `CAMPAIGN_RESEND_MANAGEMENT_KEY`. The "email records" step needs the provider, so no domain reaches *Connected*. Without a connected domain there are no sender addresses, so no campaign can be approved or scheduled. That blocks tasks A2, A3, E1 and E5 to E7. | Variable names (§3); `domain-onboarding.service.ts:54` | **Your decision** (§6, D1) |
| **B4** | **Staging has no public API address.** `email-campaign-staging` has no Railway domain, so no frontend can reach it. | `railway status --json`: `domains: []` | **Your action:** generate a Railway domain for the staging service only. |
| **B5** | **Staging frontend.** Staging's `APP_ORIGIN` is the Vercel branch address `email-campaign-git-staging-…vercel.app`. That needs a git branch called `staging`, which does not exist (`git ls-remote`). Vercel's Preview `API_PROXY_ORIGIN` cannot be read from here, because no Vercel CLI or API access is available. Today every preview build fails because the variable is missing (Phase B report, O6). So no preview can reach any API at the moment. | `git ls-remote --heads origin`; `frontend/lib/server/api-origin.cjs` | **Your decision and action:** how staging gets a frontend. **It must never point at the production API.** Either (a) a Preview-scoped, branch-limited `API_PROXY_ORIGIN` set to the staging Railway domain from B4, or (b) a separate Vercel project for staging. Please confirm the value in the Vercel dashboard. |
| **B6** | **No staging backup, and no restore test** | §4 | **Your action:** run §4 with the backup key from the password manager. Or declare the staging database disposable, in writing. Even then, the restore test is still required before production. |
| **B7** | **Railway PR Environments not checked** (O7) | Not visible in the CLI | **Your manual check.** Until then, no new PRs. |

Staging variables needed at deploy time (staging only; production untouched):
- `COMPANY_MODULE_ENABLED=true`. It is absent in both environments today.
- `PLATFORM_ADMIN_USER_IDS`: the moderator accounts only.
- `COMPANY_STAFF_SENDER_CONFIRMATION=true`
- `AUTH_REGISTRATION_MODE`: allowlist, with the participant accounts.
- Plus whatever D1 requires.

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
| D-6 | Staging database contents, migrations and size | **OWNER** | Not inspected. It has no public endpoint and needs a tunnel (§4). Record these at step S2 of the plan. |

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
| C-4 | The repository's staging safety check | **PASS, SAFE: 27 passed, 0 failed, 0 warnings** | `node scripts/ops/staging-env-check.cjs --project … --service email-campaign --staging-service email-campaign-staging`. The `--staging-service` option was added in this revision, because the staging service has a different name. |

### 3.4 Email provider and sending

| # | Check | Result | Evidence |
|---|---|---|---|
| E-1 | Sending hold on | **PASS** | `CAMPAIGN_SENDING_SUSPENDED=true` in staging (and production, unchanged) |
| E-2 | Campaign sending paths off | **PASS** | `ENABLE_CAMPAIGN_SENDING`, `ENABLE_RESEND_CAMPAIGNS`, `ENABLE_MANAGED_SENDING_ONBOARDING`, `ENABLE_SMTP_VERIFICATION`, `ENABLE_ENGAGEMENT_TRACKING`, `ENABLE_POSTMASTER` and `GOOGLE_GMAIL_SENDING_ENABLED` are all `false` |
| E-3 | No confirmation emails | **PASS** | `SENDER_CONFIRMATION_DURING_SUSPENSION=false` (production has `true`; unchanged) |
| E-4 | No account emails | **PASS** | `AUTH_EMAIL_DELIVERY_ENABLED=false`, and no `AUTH_EMAIL_API_KEY` |
| E-5 | No provider key of any kind | **PASS** | No Resend management key, no auth email key, no Google client |

### 3.5 Network

| # | Check | Result | Evidence |
|---|---|---|---|
| N-1 | The staging private network cannot reach production services | **PASS (documented platform behaviour)** | Railway: "Each environment has its own isolated network" (docs.railway.com/guides/private-networking). This was not tested by connecting from staging, which would need a running staging service. |
| N-2 | Even if a production host were reachable, the staging credentials would not open it | **PASS** | D-4 and C-1 |
| N-3 | The staging frontend cannot call the production API | **OWNER** (B5) | Today no preview can build at all (O6). Once B5 is set up, confirm the Preview `API_PROXY_ORIGIN` is the staging domain. |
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
- An open item carries over from Phase 5: the read-only `emailgenz_backup` role may not exist in the staging database. If it is missing, creating it is a staging database change and needs your approval. The alternative is a one-off backup with the staging owner credentials over the tunnel.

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
- `COMPANY_STAFF_SENDER_CONFIRMATION=true` (default off; staging only; never production)
- `CAMPAIGN_SENDING_SUSPENDED=true`

It writes the same fields as the emailed confirmation, bound to the current connection version and classification, in one conditional update. For a personal address it records the assigned active member as the confirmer. It sends **no email**. It is audited for the company ("EmailGenZ staff confirmed … for testing, without a confirmation email") and on the platform audit log, with the reason.

Refusals:
- feature off (403)
- not staff (403)
- hold off (409)
- not a company (409)
- turned off, unclassified or domain not connected (409)
- personal owner no longer active (409)
- already confirmed (409)
- missing reason or unknown fields (400)

Test **B11** (Postgres) covers every refusal and both address types. It confirms that no confirmation email is sent, that the engine authorises the assigned member, and that both audit logs are written.

**Accepted risk:** staff confirmation skips proof of mailbox control. That is why it is limited to staging, behind two server switches, and audited.

### 5.3 Moderator-assisted DNS

The domain screens already show the records and plain instructions for IT. In the sessions, the participant follows the steps and copies the records. The moderator publishes them in the test domain's DNS panel and the participant presses *Check*. The ownership check uses public DNS only. Reaching *Connected* depends on D1.

## 6. Decisions needed from you

| # | Decision | Options | Recommendation |
|---|---|---|---|
| **D1** | How a test domain reaches *Connected* in staging (B3) | **(a)** A separate, test-only Resend account. Its key goes in staging only, with `ENABLE_MANAGED_SENDING_ONBOARDING=true` and `ENABLE_RESEND_CAMPAIGNS=true`. The hold stays on. This activates a real provider account, which your instruction "Do not activate any real sending provider" currently forbids, and the staging safety check would need an approved exception. **(b)** A staging-only, staff-only, switch-gated tool that marks a moderator's test domain as connected, with **no provider at all**. This is not built yet: about one day, with tests. **(c)** Run A2 only up to the ownership check, then continue in a company the moderator has prepared. That still needs (a) or (b) for the prepared company. | **(b).** It needs no provider and fits your restriction. It would be built and reviewed before staging, only if you approve it. |
| D2 | Deployment method (B1) | Change the staging source branch, or a one-off `railway up` | Change the staging source branch to `company/phase-a` for the sessions, then set it back |
| D3 | Staging frontend (B5) | A branch-scoped Preview variable, or a separate Vercel project | A separate Vercel project, so production's settings are never touched |
| D4 | Staging database | Back up and keep, or declare it disposable | Back up (§4). It also serves as the restore rehearsal. |
| D5 | Scheduling task E7 | Keep the hold (now handled gracefully, §5.1) | Keep the hold |

## 7. Remaining risks

| Risk | Severity | Handling |
|---|---|---|
| A merge to `main` deploys **both** production and staging (B1) | High (process) | PR #11 is never merged. B1 is decided before any staging deploy. |
| A staging frontend wrongly pointed at the production API (B5, N-3) | High if it happens | Owner checks the Vercel value. Never reuse production's value. |
| Staff confirmation skips proof of mailbox control | Medium (accepted for staging) | Two switches, staff-only, audited, a documented "never in production" rule. The release checklist must confirm `COMPANY_STAFF_SENDER_CONFIRMATION` is absent in production. |
| Engines enabled in staging (`AUTOMATION_ENGINE_ENABLED`, `EXPERIMENT_ENGINE_ENABLED` = true) | Low | Every send path is blocked by the hold and missing keys. Turn them off for the sessions if you prefer. |
| No staging backup or restore evidence | High until done | §4 |
| Production still has no backups (O9; Railway backups must be scheduled by hand) | High | Before any production migration |
| The membership-removal and ownership-transfer transaction (O2) | Low | **Phase C issue**, as you decided |
| Usability not validated | Blocks production | Sessions after staging approval; results reviewed with you |
| The staging Postgres was created 2026-11-30; its contents and migration level are unknown | Medium | Record at S2. Run the backup first. |

## 8. Exact approvals requested

Nothing below will be started without your explicit "approved" for that item:

1. **D1**: choose (a), (b) or (c). If (b), approve building the staging domain tool.
2. **B1/D2**: the staging deployment method and branch.
3. **B2, B4**: you fix the staging service settings in Railway (root directory, start command, domain), or you authorize me to do it with the CLI.
4. **B5/D3**: the staging frontend setup. Confirm its `API_PROXY_ORIGIN` is not production.
5. **B6/D4**: run, or authorize, the encrypted staging backup and restore test (§4). Evidence goes to you before deployment.
6. **B7**: confirm Railway PR Environments are off.
7. **Staging variables** (§2): approve the staging-only values.
8. **Staging deployment and the staging migrations** `20261208120000`, `20261209120000` and `20261210120000`, per plan §3 (S1 to S8), then verification V1 to V17.
9. **Usability sessions**: approve scheduling 3 to 5 sessions once staging verification passes.

Production remains NOT READY, and Phase C does not start until you approve it.
