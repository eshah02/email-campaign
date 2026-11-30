# Phase 5 – Production Foundation: completion report

Branch `phase-5/production-foundation`, local only, based on `origin/main` `c74b67f` (the
commit production runs). Not pushed, merged or deployed. **No production change was made.**

## Starting state (2026-11-29)

| Item | Finding |
| --- | --- |
| Git | Original checkout `D:\campaign-os` is on `main` at `8c72c12`: 33 commits behind `origin/main`, 50 uncommitted changes, preserved untouched. `origin/main` = `c74b67f`. |
| Phase 4 | Branch `phase-4/entitlements` (`1c4f640`), one commit ahead of `origin/main`, never pushed. Phase 5 does not include or modify it. |
| Railway | Project `campaignos-production`, **one** environment (`production`), services `email-campaign` and `Postgres` (`postgres-ssl:18`, 234 MB on a 5 GB volume, no public endpoint). Hobby plan. |
| Running backend | Deployment `e9b66dff` of `c74b67f`, SUCCESS. `/api/health` returns 200 directly and through Vercel. Health check `/api/health`, pre-deploy `prisma migrate deploy`. |
| Vercel | `email-campaign-os.vercel.app` serves the app and proxies `/api/*`. No Vercel CLI or token on this machine, so deployment ids could not be read. |
| `CAMPAIGN_SENDING_SUSPENDED` | `true` (read 2026-11-29; not changed) |
| Backups | **None.** No schedule, PITR disabled, no off-platform copy. |
| CI | **None.** No `.github` directory. |
| Last known healthy release | Backend `c74b67f` / deployment `e9b66dff`; schema 19 migrations. |

## Test baseline (measured, not assumed)

The earlier 437/437 figure was not reused. Measured on unmodified `origin/main`:

| Suite | Result |
| --- | --- |
| Backend unit (`npm test`) | 289/289 |
| PostgreSQL integration, 8 suites | 131/131 |
| Playwright auth | 18/18 |
| Playwright UI | 89/89 |
| Playwright auth + campaign dispatch | **30/47.** 17 failures caused by a stale test mock: no reply for the sender-access endpoint added in Phase 2/3. Application code is fine; the fixture is fixed in Phase 5. |
| Type checks, Next production build | Pass |

## Task status

| # | Task | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Production database backup and recovery | **COMPLETED LOCALLY** (tooling, procedure, drill). Production backup **BLOCKED on approval** | Backup drill 13/13; [backup-and-restore.md](docs/operations/backup-and-restore.md) |
| 2 | Staging environment | **COMPLETED LOCALLY** (design, variable spec, safety check). Environment **BLOCKED on approval and Vercel access** | Staging check unit-tested (a duplicated production environment fails it); [staging.md](docs/operations/staging.md) |
| 3 | Automated testing and CI | **COMPLETED LOCALLY.** Every check passes on Windows; the GitHub workflow has **not run yet** (needs a push) | Workflow parsed and its job names match the deploy gate; [ci.md](docs/operations/ci.md) |
| 4 | Read-only production database access | **COMPLETED LOCALLY.** Production role **BLOCKED on approval** | Role drill 48/48, including the live verifier; [readonly-database-access.md](docs/operations/readonly-database-access.md) |
| 5 | Recovery and rollback | **COMPLETED LOCALLY** (runbook; local recovery tests) | [recovery-and-rollback.md](docs/operations/recovery-and-rollback.md) |

Nothing is marked VERIFIED IN STAGING or VERIFIED IN PRODUCTION: no staging exists, and no
production change was approved.

## What was implemented

- **Backup tooling:**
  - `db-backup.cjs`: an encrypted (AES-256-GCM), snapshot-consistent `pg_dump` through a
    read-only role. It refuses plaintext output and refuses to write inside the repository.
  - `db-restore-verify.cjs`: restores into a new disposable cluster and checks checksum,
    decryption, restore, migrations, every table's row count and constraints.
- **Read-only access:**
  - `sql/readonly-roles.sql`: two roles, protected by both missing privileges and read-only
    sessions; columns holding secrets are hidden; the script is idempotent.
  - `readonly-verify.cjs`: proves the role on a live database with zero-row probes inside
    rolled-back transactions.
- **Staging safety:** `staging-env-check.cjs` checks sending switches, provider keys, open
  registration, and secret, origin or database reuse. It prints names only.
- **CI:** `.github/workflows/ci.yml` with four jobs (Backend, Frontend, Database, PostgreSQL
  integration). It uses no secrets and has read-only permissions.
- **Migration checks:** `migration-check.cjs` checks clean apply, migration status, drift
  against `schema.prisma`, and destructive SQL. A destructive migration needs an explicit
  review marker.
- **Deploy gate:** `deploy-gate.cjs` allows a deploy only for a commit on `main` whose four CI
  jobs all succeeded.
- **Recovery:** `env-snapshot.cjs` records variable names and config values, plus fingerprints
  only for secrets. Runbooks are in `docs/operations/`.
- **Test infrastructure:**
  - The isolated runner and its guard gained an opt-in `linux-ci` profile; the Windows profile
    is unchanged.
  - The dispatch Playwright fixture answers the optional sender-access endpoints.
  - A timing race in one MFA unit test is fixed (see below).
  - `.gitignore` keeps backups out of git and tracks the ops SQL.

No application code, schema, migration, campaign or sending logic, Phase 4 code, billing or
production configuration was changed.

## What was tested (final run on this branch)

| Check | Baseline (`main`) | Phase 5 branch |
| --- | --- | --- |
| Backend type check | pass | pass |
| Backend unit tests | 289/289 | **298/298** (+9 new ops tests) |
| PostgreSQL integration, 8 suites, Windows runner profile | 131/131 | **131/131** |
| Frontend type check and production build | pass | pass |
| Playwright UI | 89/89 | **89/89** |
| Playwright auth + campaign dispatch | 30/47 | **47/47** (stale fixture fixed) |
| Migration check (apply, status, drift, destructive scan) | n/a | pass. Drift detection proven by a deliberate mismatch (exit 2) |
| Read-only role drill | n/a | **48/48** |
| Backup and encrypted restore drill | n/a | **13/13** |
| Workflow file | n/a | Parses; its 4 job names equal the deploy gate's required list |

Total on the branch: **565 tests and 61 drill checks passed, 0 failed**. The tests are 298
backend unit, 131 integration and 136 distinct Playwright: 89 UI, 18 auth and 29 dispatch.

During the first final run, one existing test failed once:
`backend-branding.test.cjs`, *authenticators enrolled under the former CampaignOS label*. It
passed 5/5 when re-run. The cause was a timing race: the test builds a "previous step" TOTP code,
and a 30-second step boundary falling mid-test made that code two steps old. The test now waits
out the last 6 seconds of a step before starting. This is a test-only change; auth code is
untouched. Without the fix, the CI job would fail at random about 5% of the time.

## Pending: needs external access

- **GitHub:** push the branch and open a pull request so the workflow runs for the first time.
  Then add branch protection that requires the four checks, and create a fine-grained token for
  the deploy gate.
- **Vercel:** project access, for the staging preview variable and for recording the current
  production deployment id.
- **Linux CI path:** the `linux-ci` profile and the Ubuntu job steps could not be executed
  locally. Docker Desktop started but its Linux engine did not come up, so its first real run
  will be on GitHub.

## Pending: needs owner approval (production)

| # | Action | Production effect |
| --- | --- | --- |
| A1 | `railway postgres pitr backup create --name pre-phase5` | Creates a backup; no service change |
| A2 | `railway postgres pitr schedule set --daily --weekly --monthly` | Automatic backups (storage cost) |
| A3 | `railway postgres pitr enable` | Creates a bucket and variables; **restarts Postgres briefly** |
| A4 | Run `readonly-roles.sql` as owner through an SSH tunnel, set passwords, run `readonly-verify.cjs` | Creates 2 database roles; no data or app change |
| A5 | Take a Layer C backup through the tunnel with `emailgenz_backup` and restore-verify it locally | Copies encrypted production data to the operator machine. **Data-handling decision.** |
| A6 | PITR test restore into a sibling service, verify, then delete it | Temporary extra service |
| A7 | Create Railway environment `staging` (empty), plus Postgres, backend and variables | New environment (usage cost) |
| A8 | Copy `SMTP_CREDENTIAL_KEYS`, `AUTH_MFA_KEYS`, `UNSUBSCRIBE_SIGNING_KEY`, `AUTH_EMAIL_KEYS` into the team password manager | None; protects against unrecoverable key loss |
| A9 | Push the branch, open a pull request, merge after review | Repository only (production deploys stay manual) |

## New risks discovered

1. **No production backup exists at all.** This is the highest-priority risk.
2. **There is no known copy of the encryption keys outside Railway.** Losing them makes stored
   sender credentials and MFA secrets unrecoverable and breaks unsubscribe links already sent.
3. **Restoring a database can cause duplicate sends** unless the queue is reconciled against
   provider logs. The runbook covers this, but it is easy to miss under pressure.
4. **Old backend images last only 72 hours on Hobby.** Rolling back further means rebuilding from
   the commit, which is slower.
5. `/api/health` does not check the database, so a deploy that cannot reach PostgreSQL still
   counts as healthy.
6. The backend's `API_PROXY_ORIGIN` value starts with a tab character. The backend probably does
   not read this variable, but it should be tidied with approval.
7. `SENDER_CONFIRMATION_DURING_SUSPENSION=true` in production: sender-confirmation emails can be
   sent while campaign sending is held. This follows an earlier release decision; it is
   recorded here for awareness.
8. Three deployed migrations contain bulk `UPDATE`s. They are reported by the destructive scan,
   not blocking.

## Phase 5 acceptance criteria

| Definition of done | Met? |
| --- | --- |
| 1. Production backup verified | **No.** Needs A1–A3 and A5 |
| 2. Restoration successfully tested | **Locally yes** (synthetic data); production no (A5/A6) |
| 3. Staging operational | **No.** Needs A7 plus Vercel access |
| 4. Automated testing pipeline working | **Partly.** Every check passes locally; the workflow has not run on GitHub (A9) |
| 5. Read-only production access established and verified | **No.** Needs A4; locally proven 48/48 |
| 6. Recovery and rollback documented and tested where possible | **Yes** for documentation and local tests; production rollback test needs staging |
| 7. Existing functionality intact | **Yes.** See the final results above |
| 8. No unauthorized production changes | **Yes.** Production was only read: variables, deployments, backup status, health |

**Phase 5 is not complete.** The local foundation is built and proven. Completing it needs
approvals A1–A9 and GitHub and Vercel access.

## Addendum, 2026-11-30: production approval plan

Commit `776f3de` is unchanged. One further local commit adds:

- [docs/operations/production-approval-plan.md](docs/operations/production-approval-plan.md):
  13 separately approvable production steps (S1–S13), each with action, impact, risks,
  pre-checks, verification, rollback and downtime. It also covers:
  - the key-saving procedure;
  - the PITR restart and maintenance window;
  - a restore approach that keeps customer-data exposure minimal;
  - the `API_PROXY_ORIGIN` finding;
  - the readiness check proposal;
  - duplicate-email prevention;
  - the access list;
  - the final checklist.
- `backend/scripts/ops/key-check.cjs` and `db-restore-verify.cjs --check-keys`: prove that the
  password-manager copies of the four keys decrypt every encrypted value in a restored backup
  and re-create every unsubscribe token. Values are decrypted in memory; the output is counts
  and fingerprints only. New unit tests: 2. The backup drill now seeds encrypted data and checks
  that the right keys pass and a wrong key fails.
- `readonly-roles.sql` now sets `lock_timeout = 3s`. A `GRANT` therefore fails fast instead of
  queueing behind a lock and stalling application queries.
- The CI **Database** job now builds the backend before the drills (the key check uses the
  compiled application crypto).

Re-verified locally: backend type check passes; backend unit **300/300**; read-only role drill
**48/48**; backup drill **15/15**. Frontend and integration code were not changed after the
earlier run.

`API_PROXY_ORIGIN` investigation: the backend never reads it (it is a Vercel setting copied
into Railway), and URL parsing strips the leading tab, so it has no functional effect. The fix
is to remove it from Railway with the next backend deploy and confirm the Vercel value (step S12).
