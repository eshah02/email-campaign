# EmailGenZ — Post-Deployment Production Readiness Report

Date: 2026-12-14 (corrections 2026-12-15) · Production: `origin/main` = `756c6f9` · Remediation branch: `remediation/post-deployment`, pushed, open as PR #12 (not merged, not deployed)

## 1. Executive summary

Production is **stable and verified** on `756c6f9`. Sending is suspended by both controls, Company & Team is switched off, and no email or send job was created during this phase.

What this phase did in production:
- **Rotated the exposed `postgres` password.** The old password is refused, and the app reconnected with the new one and no request failed.
- **Fixed the read-only role.** It now reads all 966 non-sensitive columns, can still read none of the 38 secret columns, and can't write. A database trigger keeps it current after future migrations.
- **Took two verified backups**, one before and one after the rotation.

What still separates "deployed" from "ready to activate":
- signed-in production checks, which need a test account you approve;
- external alerting accounts;
- a backup schedule;
- one moderate `@nestjs/core` advisory, which needs the major upgrade to Nest 11.

**Overall assessment:** ready for continued internal testing. **Not yet ready** to activate Company & Team, sending, or wider onboarding (section 10).

## 2. Baseline (verified before any change)

| Item | Finding |
|---|---|
| Git | `origin/main` (GitHub) = `756c6f9`, merging `a374d44` + `904aca9`. The merged content is identical to the CI-tested `904aca9`. The local `main` branch in the operator checkout is stale at `8c72c12` and is not used for deployments; work happens in worktrees based on `origin/main`. |
| PR #11 | Closed as merged. GitHub has removed `refs/pull/11/merge`, and the head `904aca9` is in `main`. |
| Railway production | `email-campaign` deployment `f9f00728` on `756c6f9`: SUCCESS. |
| Vercel production | Serves the `756c6f9` frontend. All 188 strings in the merged company copy file are in the live bundle. The Vercel dashboard itself couldn't be read (no CLI or token). |
| Production database | PostgreSQL 18.7; 30 migrations, 0 failed, last `20261216120000`; 96 tables. `prisma migrate diff` shows **no drift**. |
| Sending suspension | `CAMPAIGN_SENDING_SUSPENDED=true`; `PlatformSendingControl` `global` suspended; send jobs: 1 COMPLETED (from 2026-11-22), 0 open, 0 created in the last day. |
| Company & Team | `COMPANY_MODULE_ENABLED` unset (off) in production and staging. |
| Staging | **Not on `599ab2e` any more:** the merge auto-deployed `756c6f9` (deployment `c7e1c3a2`, SUCCESS). Its database has 30 migrations (5 applied at 15:38 UTC), 0 failed, 96 tables, no drift. It holds no data. Health 200, readiness 200, signed-out 401. |

## 3. Security remediation

### 3.1 Exposed password: investigation

**Source:** `railway connect Postgres --ssh --tunnel-only`, run during deployment, prints the password and then refuses to open the tunnel.

**Where the password appeared** (scan of 24,000+ local files, all git history and 253 unreachable objects):
- that task's log file, now **deleted**;
- this session's Claude Code transcript. The value was also read into the assistant's context, so treat it as having left the machine. It is useless now.

It was not in git history, unreachable git objects, shell histories, backups or repository files.

**Dependent services:** the Railway `Postgres` service (`POSTGRES_PASSWORD`, `PGPASSWORD`, `DATABASE_URL`) and `email-campaign.DATABASE_URL`, which references it. The backup, read-only and app roles have separate passwords. Staging uses another database.

**Exposure surface:** there is no public TCP proxy, so password logins are only possible from Railway's private network.

**Signs of unauthorized access:** none.
- Postgres logs since the container start on 12 December contain no failed or foreign logins.
- All live connections were the app container plus the operator tunnel.
- Limitation: `log_connections` is off, so successful logins are not logged.

### 3.2 Rotation: VERIFIED

The procedure is in `docs/operations/postgres-password-rotation.md`. The new 40-character password is stored only as a DPAPI secret on this machine, and neither password was printed.

1. Pre-checks over a password-checked tunnel: the old password works; a wrong password and the new one are refused.
2. `ALTER ROLE` with a SCRAM verifier sent over stdin, at 16:14:57 UTC. Afterwards the new password logs in and the old one is refused.
3. Railway variables updated through stdin with `--skip-deploys`. All three Postgres variables and the app's `DATABASE_URL` carry the new value; the host is unchanged.
4. Redeployed the same commit: `868bd8ac` SUCCESS at 16:16:43 UTC.
   - The pre-deploy step logged in with the new credential ("No pending migrations").
   - Readiness returns 200 through Vercel and directly.
   - All app connections come from the new container.
5. **Impact:** 4 refused background pool connections from the old container at 16:15:03. That container served no requests between 16:13 and 16:17 and logged no errors. There have been no authentication failures since.
6. **Recovery path:** passwordless administrator access over the SSH tunnel to `localhost` remains, independent of any password.

### 3.3 Read-only role: VERIFIED

**Before:** 125 non-sensitive columns in 18 tables were unreadable, including all the company tables and Phase 7C tables. 0 secrets were exposed, and there were no write privileges.

**Fix:**
- Re-ran `readonly-roles.sql`.
- Added `readonly-autogrant.sql`: an event trigger in its own `emailgenz_ops` schema that applies the same column rule to every table a migration creates or alters, and removes access from columns renamed to sensitive names.
- Table-wide default privileges were rejected because they would expose future secret columns.
- The trigger turns its own errors into warnings, so a failed grant does not block a migration. A query cancellation (`statement_timeout`, `pg_cancel_backend`) is deliberately not caught and still aborts the statement, as it would without the trigger; this is not expected in practice because the trigger only reads the catalogue and grants on a table the DDL already holds locked.

**Disposable-cluster drill:** 59/59 at `44b85cc`; 72/72 after the PR #12 review corrections (genuine warning-only path, sensitive-name rule, rule consistency). Both include a full 30-migration chain with the trigger installed (every non-sensitive column readable, no sensitive column readable) and DDL by a role without grant rights still succeeding.

**Production, tested as the real `emailgenz_readonly` over the password-checked path:** 31/31 with the verifier as of `44b85cc`, every probe in a rolled-back transaction. The verifier now has 33 checks (two real function-privilege checks were added in review); the new version has passed only on the disposable cluster and has **not** been run on production.
- **Readable:** existing tables, company tables, new columns, company joins, and 966/966 non-sensitive columns.
- **Not readable:** any of the 38 sensitive columns.
- **Refused:** INSERT, UPDATE, DELETE, TRUNCATE, CREATE, ALTER, DROP, CREATE SCHEMA, granting itself privileges, and SET ROLE to the owner.
- **Privileges held:** no table-level or sequence privileges (checked on production). Function privileges were not checked on production by the 31-check verifier; the 33-check version (no function grant to the role; no callable non-trigger function in `public` or `emailgenz_ops`) has passed only on the disposable cluster. Migrations create only trigger functions, which keep PostgreSQL's default PUBLIC EXECUTE but cannot be called directly.

**Not changed:** staging has no read-only role.

### 3.4 Dependencies

Fresh `npm audit` results:
- **Frontend:** 0 findings.
- **Backend:** 0 critical, 0 high, 14 moderate, 1 low. 7 of them are moderate findings in production dependencies.

No further safe, non-major fix exists for any of them.

| Package (installed) | Severity | Production | Patched version | Reachable? | Recommendation / risk of waiting |
|---|---|---|---|---|---|
| `@nestjs/core` 10.4.22, `@nestjs/platform-express` (GHSA-36xv-jgw5-4q75, CVSS 6.1) | Moderate | Yes | `@nestjs/core` ≥ 11.1.18 (11.2.12 current). Not only Nest 12, as `npm audit` suggests. | No: the advisory concerns server-sent events, and the app has no `@Sse`, `MessageEvent` or `text/event-stream`. | Plan a separate Nest 10 → 11 upgrade (Express 5 route-syntax review). Low risk while SSE stays unused. |
| `exceljs` 4.4.0 → `archiver` 5.3.2 → `archiver-utils`, `zip-stream` 4.1.1, `glob` (GHSA-c6wh-w8c3-cv3g, CVSS 0) | Moderate | Yes | Every `glob` ≤ 14.0.5 is flagged. `exceljs` has no fixed release (`npm audit` offers a downgrade to 0.3.0). | No: exceljs only streams in-memory workbooks and never calls archiver's `glob()`/`directory()`; the app doesn't use glob. | Recheck when exceljs updates archiver. Negligible risk. |
| `@nestjs/cli` chain: `@angular-devkit/*`, `ajv`, `minimatch`, `glob`, `webpack` (low) | Moderate / low | No (build tooling) | `@nestjs/cli` 12 (major) | Build time only | Upgrade together with Nest 11. |

### 3.5 Remaining security risks

- `log_connections` is off: successful database logins are not audited.
- The app still connects as the `postgres` superuser. The `emailgenz_app` role exists and is verified, but switching to it awaits your approval.
- There is no application error monitoring yet (section 5).
- The single moderate runtime advisory above.

## 4. Application verification

**Signed-in production checks: BLOCKED.**
- No approved production test account exists, and creating one needs your approval.
- Company screens can't be exercised in production or staging because the module is off there (enabling it is prohibited), and staging has no users.

**Substitute evidence:** the real-PostgreSQL company suites and Playwright suites, run against this exact code (section 6). Section 8 lists the steps for you.

| Area | Evidence (automated, real PostgreSQL) |
|---|---|
| Authentication | Signed-out requests to protected routes return 401 in production. Login, logout, session expiry and invalid credentials are covered by the auth suites in CI on `904aca9`. |
| Roles | Owner, Admin, Campaign Manager, Editor and Analyst are enforced by the backend `CAPABILITIES` table and tested in the company module and phase B/C suites. |
| Employee isolation | Private contacts and lists per member, enforced through `ownerKey`. Other members' campaigns are refused at the API (the company suites). |
| Contact privacy / F3 | Sharing is view-only. Sending needs a grant for one list and one person, which is revocable. The engine re-checks it at prepare, claim, gate and capture. Changes are audited (test C20, B13, B15). |
| Cross-workspace | Generic `/workspaces/:id/*` routes are refused for company workspaces (`COMPANY_WORKSPACE_ROUTE`). Unrelated companies get 404. |

## 5. Infrastructure

**Railway**
- Production: `868bd8ac` (`756c6f9`) SUCCESS.
- Staging: `c7e1c3a2` (`756c6f9`) SUCCESS.
- Staging deploys at the same moment as production on merges to `main`, so **it is not a pre-production gate**.

**Vercel:** serving the `756c6f9` build. Deployment history isn't readable from here.

**PostgreSQL:** 18.7 in both environments. 30 migrations, 0 failed, no drift in either.

**Monitoring**
- Added `.github/workflows/production-monitor.yml`. It runs hourly with read-only GETs:
  - frontend loads;
  - `/api/health`;
  - `/api/health/ready` through Vercel and directly on Railway;
  - signed-out 401.
- It retries three times. On failure it opens a `production-alert` issue, which GitHub emails to you; it closes the issue on recovery. A crashed, timed-out or silent probe counts as a failure, and GitHub API errors are retried. Its safe `simulate_failure` test uses a separate `production-alert-test` label and closes itself.
- Tested: the original probe against production (5/5 pass); after the review corrections, the probe against local mocks (7 scenarios, including a hanging server) and the alert logic against a mocked GitHub API (17 scenarios, including rate limits and API failures).
- It only runs once on `main`.
- External accounts for 5-minute alerts, exceptions and deployment-failure email are described in `docs/operations/production-monitoring.md`.

**Backups**
- `emailgenz-production-20261214T161123Z` (before the rotation) and `…T163414Z` (after the rotation, with the new trigger): both restore-verified in an isolated cluster.
- Checks passed: checksum, AES-256-GCM decryption, single-transaction restore, 30 migrations, 96 tables, 555 rows matching per table, 987 constraints valid, no drift.
- Taken with pg_dump 18.7 through `emailgenz_backup`, which is unaffected by the rotation.
- **No automated schedule exists** (section 8).

## 6. Testing (actual results, remediation branch)

All results below were run on 2026-12-14 against `remediation/post-deployment`. Backend application code is unchanged from `756c6f9`.

| Check | Result |
|---|---|
| Backend TypeScript (`tsc --noEmit`) and build | Pass |
| Frontend TypeScript and `next build` | Pass |
| Prisma validate (6.19.3) | Pass |
| Backend unit tests | 474/474 |
| PostgreSQL integration: company-module | 14/14 |
| PostgreSQL integration: company-phase-b | 16/16 |
| PostgreSQL integration: company-phase-c (includes F3 test C20) | 21/21 |
| Migration validation | Each suite's disposable chain: 30 migrations applied, status clean. `prisma migrate diff`: no drift in production or staging. |
| Playwright: dispatch and auth security (includes the new regression test) | 59/59 |
| Playwright: UI | 89/89 |
| Playwright: Company Campaign Sending | 37/37 |
| Keyboard test and new regression test, 5 repeats each | 10/10 |
| Regression test before the fix | **Failed as expected:** `aria-disabled="true"` on "Check my records" |
| Read-only role drill (disposable cluster) | 59/59 at `44b85cc`; 72/72 after review corrections |
| Read-only verifier on production, as `emailgenz_readonly` | 31/31 (verifier as of `44b85cc`; the 33-check version has not been run on production) |
| Restore verification | 2 of 2 backups passed |
| `npm audit` | Backend: 0 critical, 0 high, 14 moderate, 1 low. Frontend: 0. |

Not re-run: the other backend PostgreSQL suites (auth, sending, webhooks, analytics and others). Their code is unchanged since CI run #45 passed them on `904aca9`.

**Keyboard flake:**
- **Root cause:** `run()` in `domain-onboarding.tsx` held `busy` through the dashboard refresh. The CI failure snapshot shows "Check my records" focused, with the label unchanged and no request sent; `busy` is the only state that explains that.
- **Fix:** commit `5f20fcc`.
- Reproduced deterministically and fixed, so it is classified as an application defect, not flakiness. A Linux run happens in CI once the branch is pushed.

## 7. Deployment verification

- **Production:** `main` = `756c6f9`.
  - Railway `868bd8ac` SUCCESS. This was a redeploy of the same commit for the credential change; no new code.
  - Vercel serves the matching bundle.
- **CI:** CI run #45 tested `904aca9`, and the merge result is identical to it.
- **Remediation branch:** pushed and open as PR #12; not merged, not deployed.

## 8. Remaining blockers and owner actions

| # | Item | What is needed from you |
|---|---|---|
| 1 | Signed-in production verification | Approve one dedicated production test account, or give me an existing one through a DPAPI secret, never in chat. Then I run login, logout, session, protected routes and invalid credentials. Company checks additionally need the module enabled for that account only, which is a separate decision. |
| 2 | Monitoring accounts | Create an UptimeRobot or Better Stack account (5-minute checks), enable Railway deploy-failure email, and optionally create a Sentry project. See `production-monitoring.md`. |
| 3 | Remediation branch | Review and approve PR #12. Merging it deploys production; only the frontend changes behaviour. The updated sensitive-name rule and trigger definition reach the production database only if the SQL scripts are re-applied, which needs separate approval. |
| 4 | Backup schedule | Choose Railway Pro backups (cost), or approve a Windows scheduled task on this PC (unreliable while the PC sleeps). |
| 5 | App role switch | Approve moving the app from `postgres` to `emailgenz_app` (prepared in `docs/operations/application-role.md`). |
| 6 | Staging as a gate | Decide whether staging should deploy before production (manual promotion) instead of with every merge. |

## 9. Final status

| Item | Status |
|---|---|
| Baseline audit | VERIFIED |
| Password exposure investigation | COMPLETED |
| Password rotation and dependent services | VERIFIED |
| Old password refused | VERIFIED |
| Read-only role grants and future migrations | VERIFIED |
| Signed-in production verification | PENDING OWNER ACTION |
| Company role, F3 and isolation behaviour (automated) | VERIFIED (local real-PostgreSQL suites) |
| Monitoring: workflow | COMPLETED (runs only after merge) |
| Monitoring: external alerting and exceptions | PENDING OWNER ACTION |
| Staging migration state | VERIFIED |
| Dependency audit: no high or critical | VERIFIED |
| Moderate/low findings documented | COMPLETED |
| Keyboard flake: root cause and fix | COMPLETED (fix not yet deployed) |
| Backups and restore | VERIFIED |
| Backup scheduling | PENDING OWNER ACTION |
| PR #11 and deployment records | VERIFIED |
| Sending suspension (both controls) | VERIFIED |
| Company & Team off | VERIFIED |
| No unintended emails or jobs | VERIFIED |

## 10. Recommendations: separate readiness decisions

- **Continued internal testing: READY.** Production is healthy, credentials are clean, sending is held, and data is backed up.
- **Company & Team activation: NOT YET.**
  - First: signed-in verification with an approved account, and the staging workflow checks V1–V23 with the module on in staging.
  - Then: activation for one pilot company, behind the existing entitlement.
- **Campaign sending activation: NOT YET.** It needs monitoring with alerting live, a backup schedule, the app-role switch, and Phase 7D delivery verification (still open).
- **Wider customer onboarding: NOT YET.** It needs all of the above, plus the Nest 11 upgrade plan and usability sessions.
