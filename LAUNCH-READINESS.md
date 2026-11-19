# CampaignOS launch readiness — November 18, 2026

## November 19 — current remaining-authentication release

Backend `ef00387` and Migration 15 are owner-confirmed deployed. The current
frontend candidate is based on that exact verified origin/main commit. Use
[FRONTEND-AUTH-RELEASE.md](FRONTEND-AUTH-RELEASE.md) and its explicit 18-file scope;
the old combined/26-file staging commands below are historical and must not be
reused for this release. No backend runtime/package/schema/migration delta is
included. All 37 protected files remain unchanged. Public signup/mail/extensions
activation and Google clearance remain separate gates. Nothing in this local
preparation authorizes a push, deployment, production migration or settings change.

**Backend-only release preparation (November 19):** use
[BACKEND-RELEASE.md](BACKEND-RELEASE.md), not the combined staging list below, for
the separately validated 26-file backend release based on origin/main 384d416.
Candidate tests: 139 unit/security plus eight synthetic HTTP checks passed,
zero skips; builds/types/Prisma passed. All 37 protected files unchanged. Railway's
confirmed pre-deploy runs migrations automatically, so production approval must
explicitly cover Migration 15. No commit/push/deployment or flags were changed.

## November 19 — authoritative public-auth readiness update

**Local readiness PASS; production activation NO-GO.** The exact gates, changed
files, current test evidence, Railway settings, Google review steps, backend-first
release and rollback are in [PUBLIC-AUTH-READINESS.md](PUBLIC-AUTH-READINESS.md).
This update supersedes historical counts/status below, while retaining failures.

Signup now withholds email/password controls until registration policy and email
delivery are available. Current tests: 142 unit/security, 11 PostgreSQL auth,
10 persistence, 13 focused browser and six real-proxy PostgreSQL browser flows
passed; builds/typechecks/Prisma validation/status passed. Email was mocked or
captured locally; actual provider/inbox delivery and production login are not
verified. Anonymous current production config still reports closed/offline.

A fresh archive restore into `campaignos_launch_1795029936395_6b3d5557ac` passed
Migration 15 in 7.972 seconds, with 15 completed migrations/82 public tables.
Final verification confirms unchanged public records, prior migration history,
original restored database (14/79), backup and environment. Rehearsal retained;
all fixtures isolated in QA schemas. Evidence:
`.tmp/public-signup-rehearsal/1795029901733-64513cbdb1/`.
The empty archive does not prove current/historical production emptiness.
Production Migration 15 remains pending and requires separate approval.

Fresh audits supersede the old 10-high count: frontend zero, backend full 18
(3 high/14 moderate/1 low), omit-dev nine (3 high/6 moderate). Prisma/deepmerge
review remains open; picomatch advisory withdrawn, no speculative package update.
Google warning unresolved. Production private configuration/SHAs/database binding
and current validated backup still require owner evidence. No production action,
Git staging, commit, push or deployment occurred.

### Existing Dashboard and Milestones 1–8 Preservation Audit

All 37 protected dashboard/shared files match both saved baseline and HEAD.
No protected implementation/layout/theme/business-workflow change was made.
Real local browser flows covered 20 navigation destinations, three widths and
both themes, with no page errors/external requests. This is not a pixel-diff
guarantee or comprehensive populated contacts/campaigns/analytics/provider testing.
The earlier full automation result is historical; all Milestones 1–8 business
suites were not rerun for this signup-only presentation fix. No new unverified
claim about campaign sending or production account access is made.

## November 18 — authentication repair and current release decision

**NO-GO for production release/public activation. This section supersedes older
status, header, Git and test claims below.** Authentication was not rebuilt:
available evidence does not establish a fundamental design failure. The actual
production login root cause is still unconfirmed because no failed-login response,
active deployment configuration, application-role database inspection or private
Railway logs have been supplied. A functioning health endpoint is not an
authenticated-login test. No production credentials or login POSTs were used.

### Confirmed evidence and focused local changes

- Anonymous HTTPS inspection at 12:24–12:55 UTC (17:24–17:55 Pakistan time):
  frontend login/signup and proxy/backend health return 200; anonymous auth/me
  returns 401. Both config endpoints report registration closed, email delivery
  unavailable and MFA available. MFA availability means key configuration passes
  its check, not that existing enrollments decrypt or every user requires MFA.
- Production frontend now sends CSP, DENY framing, nosniff, no-referrer,
  Permissions-Policy and HSTS. Older missing-header claims are historical.
  The CSP deliberately lacks script-src/connect-src restrictions; it is not a
  complete XSS mitigation. Sampled public resources contain no observed foreign
  embedded scripts, credential destinations or unexpected redirects. This does
  not establish whole-deployment integrity or Google clearance.
- Freshly captured deployed assets (seven pages/24 assets) passed offline login,
  closed-signup and unsigned-account checks at 1440/390px, plus four 307/308
  same-origin/foreign replay tests. No synthetic credential reached production.
  PH-01/PH-02 are remediated in this sample; deployment SHA remains unverified.
- `backend/src/auth/auth.controller.ts`: allowlisted connection errors P1001,
  P1002, P1017 and P2024 in login/signup/email-request handling become a generic
  HTTP 503 with `AUTH_TEMPORARILY_UNAVAILABLE`. Diagnostics log only the code,
  never exception messages, query arguments or connection details. No login/write
  is automatically retried. Invalid credentials still return the same neutral
  message for known and unknown accounts. This improves outage handling; it does
  not repair the underlying connection or establish the production root cause.
- `backend/test/auth-availability.test.cjs`: actual Nest/guard/controller tests
  inject connection failures, assert no cookie/session/retry, then prove login
  recovery, account/hash preservation and Secure/HttpOnly/Lax host-only cookies.
- `backend/scripts/test-auth-browser.cjs`: adds a full-page refresh/session check
  and failure diagnostics containing only test phase, API path and status.
- `backend/test/auth-completion-postgres.cjs` now rejects public or unspecified
  schemas. `backend/scripts/launch-isolated-validation.cjs` explicitly selects
  the verified authentication QA schema for persistence fixtures.

### P1001: reproduced, not resolved

The full unchanged automation suite passed **22/22, zero skips**, including the
10,000-contact test (294.872 seconds). Its earlier failed attempt is preserved.
Later read-only probes reproduced P1001 with fresh Prisma pools: 7/120 report
calls failed across 24- and 8-connection settings. Explicit connect, a preliminary
read, a longer 15-second connect timeout and diagnostic local SSL options did not
reliably eliminate failures. The same issue occurred outside the sandbox. A later
auth integration attempt also failed before fixtures, during parallel public-table
counts. Thus P1001 is not specific to automation or an authentication password.

Native PostgreSQL 18.6 made 80/80 read-only connections successfully. Server
max_connections was 100; a sample had eight client sessions. Logs show client
connection resets but no corresponding connection-limit, storage or restart
errors. A 25-client single-connection control and a subsequent 25-client normal
control both passed; that is not proof of a pool-size cure. No OS/connector root
cause or link to Railway login has been established. Do not silently increase
timeouts, retry authentication writes, replace Prisma or alter analytics workflows
on this evidence. Preserve these reproductions for a controlled connector/OS
diagnosis and correlate production errors separately.

### Data preservation and a corrected test isolation error

The diagnostic driver initially ran persistence fixtures in the disposable
rehearsal's public schema. The preservation check correctly failed. Thirteen
synthetic `@example.test` users and related auth/workspace fixtures now remain
there; 12 public tables differ from the pristine post-migration snapshot. Nothing
was deleted or reset to conceal this. The rehearsal is no longer a pristine
snapshot and must not be presented as one. The original rehearsal manifest's
earlier unchanged-public claim describes its earlier execution only.

Native read-only checks confirm original `email_saas` and
`campaignos_railway_restore_20261118` each retain 14 migrations/79 public tables
and matching counts/digests for every public table. The rehearsal retains 15
migrations/82 tables; prior 14 migration records match the source. Both verified
backups, production archive readability and environment file hashes passed. The
corrected run uses a separate QA schema; it did not add more rehearsal-public
fixtures. No original database or Railway migration was run.

Production historical emptiness remains **UNKNOWN**, as confirmed by the owner.
The November 18 archive contains zero application records, but cannot prove the
active backend uses that database or that production never contained accounts.
An authorized operator must inspect the database referenced by the active backend,
using `.tmp/release-production-readonly.sql`, and inspect older backups/activity
without restoring them. Compare connected application-role permissions, current
counts, migration checksums, creation dates, existing login events and deployment
provenance. Do not create replacement accounts or reseed production.

### Current validation and release blockers

- Backend build/typecheck and frontend build/typecheck passed; Prisma validation
  and read-only rehearsal migration status passed (15/up to date). All **133 unit/security tests** passed with zero skips, including proxy,
  Google/Postmaster callbacks, origin checks, hashing compatibility, MFA and the
  new outage/recovery tests.
- Corrected isolated run: **11 PostgreSQL auth**, **10 persistence**, and **8
  synthetic HTTP auth** checks passed, zero skips. A subsequent auth suite setup
  failed with P1001; do not summarize all attempts as clean.
- Nine focused Playwright security checks passed. Assertions completed, but
  Windows server teardown hung; only the positively identified test server tree
  was stopped, after which Playwright exited 0. This cleanup limitation remains.
- Six PostgreSQL-backed browser flows passed through the actual local Next.js
  rewrite, with API interception disabled. An earlier browser attempt timed out
  waiting for a status message after one flow; its cause remains unconfirmed and
  its failed log is retained. The passing rerun did not remove assertions.
- Fresh npm audits: frontend 0 vulnerabilities; backend full tree 23 (10 high,
  12 moderate, 1 low), omit-dev tree 9 (3 high, 6 moderate). High chains include
  picomatch and deepmerge-ts/Prisma config. None of the high Prisma/config modules
  were loaded by the inspected application import graph, but build/install risk
  remains. No force fixes, Prisma upgrades or dependency changes were made here.
- Local HEAD remains `8c72c12`; cached origin/main is `384d416`, one commit ahead.
  Live remote verification was unsuccessful, so cached origin is not asserted to
  be current GitHub state. No commits/staging/push/deployment occurred.

Private evidence is retained under `.tmp/production-snapshot-rehearsal/`
`1795001699832-43ce7b7b91/`: `blockers-1795004533252` contains the complete
automation run and connection probes; authentication/browser attempts are in
separate `auth-repair-*` and `auth-browser-*` directories. Read their individual
exit statuses; later passes do not overwrite earlier failures. Build artifacts
are retained under ignored `.tmp/`; generated frontend configuration changes
were restored to their pre-run tracked versions.

### Existing Dashboard and Milestones 1–8 Preservation Audit

All 37 protected files match their recorded baseline; no dashboard/shared UI,
business workflow, API interface, global stylesheet or theme was changed in this
repair. The auth controller and test tooling are the only implementation/tooling
files changed in this execution. Existing dedicated auth changes from earlier
work remain pending review. Local browser tests exercised all 20 navigation
destinations, workspace creation, responsive overflow and both themes at
1440/820/390px, plus session persistence after refresh. Screenshots were retained.
This is not a pixel-diff guarantee or a test of populated customer charts,
campaign sends, external provider grants, production permissions or all business
interactions. Earlier Milestones 1–8 API results below retain their original dates
and limitations; they were not all rerun in this execution.

### Required production release sequence — operator approval required

1. Obtain the actual login status/error and read-only Railway results: exact
   APP_ORIGIN, active SHA/deployment ID, source/root/build/start/pre-deploy settings,
   database binding, aggregate users/migrations and application-role permissions.
   Keep secrets private. Distinguish 401 credentials/MFA from 403 verification or
   origin rejection, 429 throttling, 5xx connectivity and cookie/session failures.
2. Resolve the confirmed production cause minimally. No rebuild or new provider
   is justified yet. Preserve bcrypt/scrypt hashes, accounts and MFA key history.
   Existing variable names remain unchanged; no new application variable was
   introduced by this repair. Resend is implemented; live delivery still requires
   approved migration/extension/outbox keys and existing AUTH_EMAIL_* settings.
3. Review cached upstream and every pending file, resolve the remaining P1001 and
   intermittent browser failure, complete dependency remediation/review and rerun
   affected regression gates. The explicit release manifest below is a review
   aid, not authorization to execute its commit/push instructions.
4. Reconfirm a valid current production backup, populated-data provenance and
   restore test. Review Migration 15 and production permissions separately.
   Inspect pre-deploy behavior before any push: `prisma migrate deploy` there
   would apply tracked pending migrations automatically. Do not run it now.
5. After explicit release/migration approval only, apply the reviewed additive
   migration before enabling extensions; keep signup, live transactional mail,
   sending and automation flags at their established production settings. Verify
   compatibility, deployment SHA, proxy, cookies and an approved operator login.
6. Complete Search Console remediation evidence and submit a review manually
   only when justified; obtain verified clearance before public activation.
   Auth changes do not guarantee removal of Google's warning.

## November 18, 2026 — production-snapshot Migration 15 rehearsal

**Latest evidence; supersedes historical target/Git counts below.** The owner
authorized a new isolated LOCAL restoration and Migration 15 rehearsal only.
No Railway access, production migration, commit, push or deployment is authorized
or performed. Public launch remains NO-GO while Google's warning is unresolved.

**Disposition: Migration 15 rehearsal PASS. Full regression release gate NOT
CLEAN / production release NO-GO.** A full automation rerun recorded a P1001
connection failure on one analytics request (plus its parent test). Focused
confirmations passed, including one under the same dedicated QA role, but do not
erase the failed full-suite attempt or establish its root cause. Other final
suites and all five 10,000-record checks passed. This is not an all-tests-passed
claim.

- Read-only source: `127.0.0.1:5432/campaignos_railway_restore_20261118`,
  PostgreSQL 18.6, `D:/PostgreSQL/18/data`, database OID `440906`.
- Verified production archive:
  `.checkpoints/railway-production/railway_before_migration15_20261118_155008.dump`
  (257,373 bytes; SHA-256
  `93aec95c98a5f822c7195137a3c7feed334cef4fa26c1f7c53195c17352c4849`).
  PostgreSQL 18.6 native tools validated its listing: 79 public
  table definitions and 79 table-data sections. Archive SHA-256 is retained in
  the private local evidence manifest; the archive is never overwritten.
- About 114.6 GB free on D: before restoration.
- Retained rehearsal: `campaignos_launch_1795001714365_abcfab6bde` on the same
  local cluster, database OID `443260` (distinct from the source), with a
  dedicated restricted QA role.
  No database or role is automatically dropped. Inspect using an authorized local
  administrator; synthetic test secrets are not written into environment files.
- Fresh restore took 1.579 seconds. Canonical public DDL, all 79 table
  counts/digests, and all 14 successful migration records matched the original
  restored database before Migration 15. Checksums match repository SQL, allowing
  Git LF versus Windows CRLF representations, with no semantic SQL edits.
- The reviewed Migration 15 SHA-256 is
  `b4a3973e6b040c3c5fbe4831920def1f6a38cc457a443e531d3a0398b040cd25`.
  Only `20261116130000_auth_completion` was pending in public; Prisma deployed
  that migration exactly once. Result: 15 successful public migration records,
  82 public tables, 13 new columns, three PKs, three FKs, 11 NOT NULL constraints
  and four indexes. Prior application-table counts/digests remained identical.
- Migration CLI wall time: 5.300 seconds. Prisma history recorded 56.835 ms
  between migration start/finish. Twenty 250-ms monitoring samples observed no
  blocking sessions; sampling is not an exhaustive lock trace or a production
  concurrency/load rehearsal. SQL still briefly locks existing FK parent tables.
  Its transaction uses 5-second lock and 30-second per-statement timeouts.

**Material backup limitation:** all 78 application tables in both the archive's
restoration and the existing restored database are empty. Only
`_prisma_migrations` has rows (14). Users, workspaces, memberships, contacts and
campaigns are all zero. Counts and digests therefore prove preservation of this
snapshot, not migration of populated customer data. If production is expected
to contain records, verify backup provenance/completeness privately and obtain
a matching populated backup before approval. No live production query was made.

### Rehearsal test execution and honest limitations

Regression fixtures run in separate retained schemas inside the rehearsal
database. The public production snapshot is not used for test signup, mail-job
mutation, password changes or MFA policy mutation. Fixture registration and
capture/simulation are process-local; external network connections are blocked
by the isolated preload. No public service is exposed or live provider called.
No existing `.env` file is changed. No connection to `email_saas` or Railway is
opened by the rehearsal tools.

The first object-count check stopped after the successful migration because it
counted only PK/FK constraints. PostgreSQL 18 catalogs NOT NULL constraints too.
The checker was corrected to require all three PKs, three FKs and 11 NOT NULL
constraints; no SQL was altered and the migration was not repeated. The retained
target's identity, ownership, schema and history were reverified before resuming.

Initial completion tests passed six checks and failed two delivery cases (plus
their parent). The fixtures ticked immediately after enqueue without explicitly
making a job due. Delivery fixtures now set `nextAttemptAt` explicitly; existing
retry/concurrency assertions remain. A new separate check asserts future jobs
produce neither tokens nor provider requests until due. The rerun passed all
10 reported tests. A 100-enqueue clock diagnostic did not reproduce a future
timestamp, so clock rounding remains a possible mechanism, not a proven root
cause. A separate 100-query read-only server/client clock comparison observed a
maximum server lead of about 0.691 ms, supporting that timing risk without proving
each original failure. Production worker code is unchanged. Retained synthetic
completion-schema evidence has nine versioned encrypted envelopes, one scrypt
password-history record and one workspace policy; no plaintext payload/password
is printed or persisted in the report.

The first analytics run failed its Postmaster fixture because the hard-coded
November 10 response lies outside the current seven-day reporting window.
Only the mock response now uses the requested range's end date; production date
filtering and assertions remain intact. Initial automation regressions also
failed and remain recorded; no automation business code is modified to force
a passing result.

| Check / suite | Passed | Failed | Skipped | Result |
|---|---:|---:|---:|---|
| Prisma validation, public migration status | — | — | — | PASS |
| Backend build and explicit TypeScript check | — | — | — | PASS |
| PostgreSQL auth integration | 11 | 0 | 0 | PASS |
| Completion PostgreSQL rerun | 10 | 0 | 0 | PASS; initial failures retained |
| Milestones 1–3 API + 10k verification | 29 | 0 | 0 | PASS |
| Campaign API | 10 | 0 | 0 | PASS |
| Sending API + 10k local captures | 17 | 0 | 0 | PASS |
| Google integration API (mocked provider) | 18 | 0 | 0 | PASS |
| Analytics/Postmaster + 10k aggregation | 20 | 0 | 0 | PASS after mock date correction |
| Automation API + 10k enrollment/recovery | 20 | 2 | 0 | FAIL: one subtest plus parent |
| Experiments API + 10k assignment | 21 | 0 | 0 | PASS |
| Focused automation confirmation, dedicated QA role | 21 | 0 | 1 | PASS; load already passed |

The final full API set reports **135 passed, 2 failed, 0 skipped**; the two
failure records represent one actual subtest and its parent. Auth suites report
**21 passed**. Do not add rerun totals as unique coverage. All five individual
10,000-record tests passed, including the automation load subtest inside its
otherwise failing suite. Sending suite wall time was 698.767 seconds; analytics
130.338 seconds; automation 257.545 seconds. These local measurements are not
production throughput guarantees. Unit, frontend build and browser suites are
not rerun in this database-focused task; older results remain historical.

The initial automation attempt had seven failing subtests (plus parent), mostly
immediate event/enrollment assertions. Those failures did not recur in the full
rerun. That rerun instead failed `history and real cohort analytics are
tenant-authorized and safe to export` at its analytics GET: HTTP 500,
`PrismaClientKnownRequestError` / `P1001`. No schema/reset/retry-resolution change
was made. A fresh core-suite confirmation passed first with local administrator
credentials constrained to this rehearsal, then with the original dedicated QA
role. Each explicitly skipped the already-passed load test. Neither is presented
as an entirely clean full-suite load run.

PostgreSQL's logging collector is enabled. The existing D: log was inspected
through credential-safe classifications; no corresponding capacity,
connection-reset, lock-timeout or statement-timeout entry explained the P1001.
Known fixture constraint/immutability errors are separate. The event/client
timing hypothesis for earlier immediate-queue assertions does not establish the
cause of this connection error. Connection lifecycle/pool/Windows client or test
infrastructure remains a diagnosis task; database corruption is not inferred.
The failed logs and both confirmation attempts are retained. Require a clean
full automation run under the dedicated QA role and investigate any recurrence
before treating the automated production release gate as green.

Evidence directory (private, ignored):
`.tmp/production-snapshot-rehearsal/1795001699832-43ce7b7b91/`.
`report.json`, `followup.json`, migration/status logs, canonical dumps,
schema objects and counts/digests retain actual attempts and timing evidence.
Never attach the complete private archive/evidence directory to a public review.

### Existing Dashboard and Milestones 1–8 Preservation Audit

No dashboard/shared components, business modules, routes, styling or workflows
are changed by this rehearsal. All 37 protected file fingerprints match the
recorded baseline and cached `origin/main`. The only source edits for this task
are test fixtures in
`backend/test/auth-completion-postgres.cjs` and
`backend/test/analytics-integration.cjs`; no authentication implementation or
migration SQL changes are made. API regressions cover Milestones 1–8 with the
automation failure and rerun qualifications above. Browser navigation, visual light/dark comparison,
responsive layouts, live Google authorization and real email delivery are not
rerun in this database-only rehearsal and are not claimed as freshly verified.

### Production decision and recovery considerations

The migration has succeeded in the new snapshot restoration. Native final
verification confirmed the source remains 14 migrations / 79 public tables;
the rehearsal remains 15 / 82. Public counts/digests and canonical DDL match
their expected before/after baselines, the archive and both environment-file
hashes are unchanged, and the rehearsal is retained. Existing `email_saas`
and Railway were not connected to, migrated or modified.

Full code-release approval remains pending the intermittent automation connection
failure, confirmation that an empty production snapshot is expected (or a complete
populated backup/rehearsal if it is not),
actual Railway pre-deploy/autodeploy/privilege checks, reconciliation of local
`8c72c12` with cached `origin/main` `384d416`, and dependency risk disposition.
Keep extensions/signup/live delivery/sending at their established production
holds. No deployment settings are changed here.

The candidate now has 46 files (25 modified, 21 untracked), nothing staged.
The manual release manifest includes the corrected analytics test fixture.
No fetch, commit, push or deployment occurred. Before any later release, review
the reconciled exact commit, verify all 14 live history checksums plus only the
approved pending migration, retain backup/key recovery access, confirm the actual
Railway migration command, and release backend/migration before the dependent
Account Security frontend. Do not substitute this rehearsal for production
identity/permission checks or Google clearance for public signup. The three
previously documented high dependency findings still need remediation or formal
risk disposition; no new audit was run here.

Roll back application code while retaining the additive tables if needed. Once
workspace MFA policies are active, disabling the extensions flag bypasses their
enforcement and requires security review. Do not drop new tables, reset the DB,
blindly resolve/retry a failed Prisma record, or restore over live post-backup
activity. A failed transaction should roll back DDL, but its Prisma history still
requires inspection. The backup must remain available along with existing key
material. This run does not simulate lock timeout, server crash or live traffic.

---

The following November 16 sections describe historical evidence unless explicitly
updated above. Their previous Git/deployment assertions are not current status.

**Focused phishing follow-up:** current HEAD/cached origin are `8c72c12`, adding
only the Search Console verification file after `0038c96`. The new specific
category is **Possible phishing detected on user login**, still unresolved.
[SECURITY-INVESTIGATION.md](SECURITY-INVESTIGATION.md) now documents captured
production/source comparisons, unsigned account-security prompts and local
same-origin/no-redirect transport and session-gate fixes. Fresh checks:126 unit,
8 synthetic auth,9 local browser cases,2 offline captured-production profiles;
frontend build/types pass. Earlier database/load evidence below is historical,
not a rerun for these client-only changes. No push/deployment or database access.
Current candidate: **45 files (24 modified,21 untracked),0 staged**; the manual
manifest below includes the two new transport files. Public launch remains NO-GO.
For the urgent phishing issue, a **separate four-file frontend-only patch** based
on clean8c72c12 also passes an apply check, build and seven browser cases. It
excludes the completion/backend/migration changes. See the focused investigation
before considering this document's full45-file release commands. Nothing is deployed.

**November 17 public launch: NO-GO.** The owner reconfirmed an unresolved Google
Safe Browsing social-engineering/deceptive-content warning (last reported update
November 14), without sample URLs or review clearance. Production email-domain,
key-store, ingress and backup gates also need owner verification. A healthy API
proxy or clean local source audit does not clear the warning.

This sprint changes local validation tooling and documentation. It does not
redesign the dashboard, deploy, push, edit environment files, send real email or
migrate the original local/Railway database. Earlier uncommitted auth fixes are
included in this review, not represented as already deployed.

## Git and database state

- HEAD/main and the locally cached origin/main: `0038c96`; no staged files,
  commits or pushes were created. Remote synchronization was owner-confirmed;
  this sprint did not fetch or inspect private deployment control planes.
- Core auth was committed in `a281823`. The newer completion changes remain
  uncommitted. See the explicit release manifest below and current `git status`.
  At the preceding launch-sprint checkpoint: **24 modified and19 untracked files**,
  zero staged. The current45-path candidate is described above. All583
  backend and 91 frontend resolved lockfile entries use registry.npmjs.org and
  carry integrity metadata; this checks metadata, not a malware-free attestation.
- Original database positively measured: local PostgreSQL **18.6**,
  `127.0.0.1:5432/email_saas`, data directory `D:/PostgreSQL/18/data`,
  cluster `7611277419541852576`, database OID `32808`. Fourteen completed migration
  checksums match repository SQL; only `20261116130000_auth_completion` is pending.
- Verified pre-core-auth backup remains readable: `.checkpoints/auth75-native-1794767975259-0404f346e920/email_saas_before_auth75.dump`,
  **66,629,640 bytes**. SHA-256 still matches its manifest and native
  `pg_restore --list` succeeds. The prior full isolated restore verification is
  preserved. This is a **local backup**, not evidence of a Railway backup.
- All migration execution in this sprint targets a collision-safe temporary
  local database with a generated, non-superuser role. That role has no original
  public-table write privileges. Environment loading and external Node network
  access are blocked in child tests. Email providers are mocked/captured.
- Original preservation checks compare counts and full-row digests for **all 79
  public tables**, canonical all-schema DDL, migration history and environment-file
  hashes. No database credentials or raw record values are included in reports.
  PG18 dump restrict nonces/header metadata are normalized; raw dump hash equality
  alone is not used as a schema-drift test.

## Implemented authentication release contents

The reviewed completion includes signed-in password change with current-password
and enrolled-factor verification; confirmation/show-hide fields; local SVG MFA QR
and manual setup key; five previous password hashes; account login activity;
optional owner-managed workspace MFA with seven-day grace; bounded scrypt work;
temporary per-network/per-subject throttling; and a support recovery runbook.

Existing core verification, reset, bcrypt compatibility, TOTP replay prevention,
hashed recovery codes, eight-hour database-backed sessions, per-device/all-device
revocation, workspace role checks and account recovery remain implemented.
Workspace MFA defaults optional and does not automatically enforce legacy users.
Account recovery/security routes remain accessible during enforcement. MFA cannot
be disabled while an active workspace requires it. Recovery does not bypass MFA.

Resend is implemented directly with HTTPS `fetch('https://api.resend.com/emails')`.
It is **not an SMTP-only adapter** and does not use `RESEND_API_KEY`. A PostgreSQL
outbox polls every two seconds in the backend process; no Redis service or separate
email worker is required by this adapter. Customer Gmail/SMTP integrations are
unrelated to registration and recovery delivery.

One auth job persists a token hash and AES-256-GCM encrypted, job-bound payload
atomically. Retries preserve the sender/body/token and
`campaignos-auth/<job-id>` key. Concurrent lease claims are fenced; permanent
failures stop; bounded 429/5xx/ambiguous retries preserve working links. At most
three attempts occur within 23 hours (reset jobs 30 minutes), inside Resend's
[24-hour idempotency window](https://resend.com/docs/dashboard/emails/idempotency-keys).
`UNCERTAIN` is quarantined, including legacy attempted jobs with no envelope.
Distinct explicit user requests remain distinct logical jobs. `DONE` means
provider acceptance, not recipient delivery or an unlimited exactly-once guarantee.

## Validation results and evidence

Fresh builds, TypeScript checks, Prisma validation, **123 backend unit tests** and
**8 synthetic HTTP auth checks** pass on this working tree. The unit total includes
security-header, validated proxy origin, both OAuth callback redirect/cookie/error
paths, parser protections, retry/concurrency, MFA and dependency regression tests.

PostgreSQL lifecycle integration: **11 passed**. New PostgreSQL persistence and
constraint suite: **9 passed** (totals include their two parent containers).
Coverage includes durable restart retries, concurrent/reclaimed leases, working
verification links, rollback before submission, terminal provider failures,
encrypted payloads, hashed history, password changes/session revocation, scoped
activity, owner-policy grace/recovery, foreign keys and envelope uniqueness.

Final API/load/browser totals and cleanup verification are recorded in the final
validation addendum below. These are results from this sprint, not historical counts.
Local raw evidence is under `.tmp/launch-readiness/`; it is deliberately ignored
by Git. Earlier source/build evidence remains under `.tmp/auth75-completion/`.

An intermediate sending regression returned generic HTTP 500 and dependent
failures; serial rerun passed without changing sending code. Test-only exception
classification was added; no reproduction yet establishes its cause. Do not call
this a confirmed corruption or timeout diagnosis. Harness failures (temporary
role inheritance, invalid fixture role, Prisma RESTRICT error classification and
stale/ambiguous browser selectors) were corrected without weakening assertions.
Password-recovery fixtures now use new passwords because reuse rejection is
intentional, rather than expecting recovery to accept the current password.

## Existing Dashboard and Milestones 1–8 Preservation Audit

- **Protected source:** all **37** tracked dashboard/page/style/component/hook/API
  and callback-helper files in `.tmp/launch-readiness/dashboard-baseline.json`
  match both the sprint-start SHA-256 baseline and HEAD. This includes
  `campaign-dashboard.tsx`, email builder, contacts/import wizard, analytics,
  automation/journey editor, experiment/audience/optimization studios, sender
  screens, shared primitives/dialog/focus trap, all dashboard CSS and layout.
- **Dashboard/shared component modifications this sprint: none.** No protected
  dashboard layout, route, palette, type, spacing, theme or business workflow was
  edited. No exception approval was needed or inferred.
- **Earlier shared configuration already present at sprint start:**
  `frontend/next.config.ts` restores nosniff, frame denial, referrer, permissions
  and base/object/frame/form CSP headers to fix the reproduced failing security
  test. Rewrites/callback helpers are unchanged. Risk: hydration, embedded email
  previews and OAuth redirects require regression checks; do not add untested
  `script-src`/`style-src` that blocks Next hydration. `backend/src/main.ts` adds
  a flag-gated startup table check, and package manifests/locks contain earlier
  scoped dependency fixes/QR dependency. These are pre-existing release diffs,
  explicitly disclosed rather than silently treated as dashboard edits.
- Dedicated `frontend/components/auth/*` and `frontend/app/auth.css` contain the
  earlier account-security additions. Existing dashboard settings already host
  AccountSecurity; the dashboard host component itself remains unchanged.
- API regressions exercise signup/login, workspace switching, contributor roles,
  invitations, contacts/tags/segments, CSV/XLSX/consent/suppression, verification,
  campaign editing/revisions/templates/approval/scheduling, mock sending,
  Gmail/Postmaster behavior, analytics, automations and A/B experiments. These
  tests use temporary data and mocked transports, never customer records.
- Browser coverage and screenshots are described in the final addendum. Source
  hashes establish unchanged protected source; they **do not claim pixel identity**
  with an independently built historical deployment. There is no deployed visual
  baseline comparison or real-provider production workflow proof.
- Remaining unverified functionality: live Gmail/Postmaster authorization and
  inbox delivery, production feature flags/ingress, every editing/modal combination
  in the browser, deep-link refresh behavior, production customer workflows, and
  clearance of Safe Browsing.
  Builds alone are not offered as evidence that every dashboard feature works.

## Dependency security

Fresh public-registry audits: frontend **0**; full backend **20** findings
(**3 high, 14 moderate, 3 low, 0 critical**). Backend `--omit=dev` still reports
**9 findings: 3 high and 6 moderate**. Omitting dev dependencies alone therefore
does **not** remove the Prisma advisory chain from the resolved production tree.
Prior scoped fixes to multer 2.5,
glob 10.5 and external-editor/tmp are retained; no new blind overrides, force-fix,
Prisma upgrade or dashboard dependency redesign was applied in this sprint.

| High finding | Installed | Fix and reachability assessment |
|---|---|---|
| `deepmerge-ts` | 7.1.5 | [GHSA-ggr8-5vv4-36mx](https://github.com/advisories/GHSA-ggr8-5vv4-36mx): recursive object graph stack exhaustion; fixed in 8.0.0, a major update |
| `@prisma/config` | 6.19.3 | Inherits the deepmerge advisory; pins 7.1.5 in its manifest |
| `prisma` | 6.19.3 | Inherits the configuration-loader dependency finding |

These are three affected packages in **one root advisory chain**, not three
demonstrated HTTP exploits. Inspection places the vulnerable merge in Prisma's
local TS/JS configuration loader. Backend source uses `@prisma/client`, not the
CLI/config loader; loading the compiled application module loaded none of these
three high-risk modules. Recursive JS references also are not representable in
ordinary JSON request bodies. This supports a configuration/build-time exposure
assessment, not an unconditional production-exploitability exemption.

Before release, verify the actual Railway image/start/predeploy paths, prohibit
untrusted Prisma configuration/plugins, restrict CI/deploy write access and retain
dependency inventory. Review a compatible upstream patch/backport when available;
do not override to deepmerge 8 or upgrade Prisma without compatibility review and
the user's approval. If any request path can supply recursive objects to this
merge, block signup until fixed. Residual risk needs recorded owner acceptance
after verifying these controls. Production-only audit results are in the addendum.
Moderate/low transitive CLI, SSE, parser/archive and utility findings remain in
the full audit; bounded uploads/parser tests mitigate some paths but do not prove
all advisories unreachable. Keep a remediation backlog.

## Railway configuration checklist

All private Railway values below are **unverified**, not assumed missing or
silently changed. Owner reports the existing DATABASE_URL/JWT-backed deployment
and 14 migrations work. Apply changes only after release approval. Railway
variable changes require restart/redeployment; key changes must retain old IDs.

| Exact name | Purpose / expected format / manual source |
|---|---|
| `NODE_ENV` | `production`; service runtime setting |
| `DATABASE_URL` | Existing Railway PostgreSQL URI, intended database/schema and TLS settings; preserve it; never use the local test URI |
| `JWT_SECRET` | Existing strong secret, at least 32 characters; preserve the secret-store value, never copy an example |
| `APP_ORIGIN` | Exact `https://email-campaign-five.vercel.app`, origin only, no path/query/fragment; not Railway's origin |
| `AUTH_SECURITY_EXTENSIONS_ENABLED` | `false` until migration 15 is approved, applied and verified; then `true` for new persistence/history/policy behavior |
| `AUTH_EMAIL_MODE` | `off` while held; approved delivery uses `resend`; `capture` is non-production QA only |
| `AUTH_EMAIL_DELIVERY_ENABLED` | `false` while held; `true` only for separately approved controlled Resend smoke/activation |
| `AUTH_EMAIL_API_KEY` | Backend-only Resend API key obtained from the platform Resend account, restricted to sending/approved domain where supported; never a customer key |
| `AUTH_EMAIL_FROM` | Bare mailbox `security@<verified-owned-domain>`; no display-name wrapper; choose in the platform account after domain/DNS verification |
| `AUTH_EMAIL_CAPTURE_ENABLED` | `false` in production; local captures never demonstrate production delivery |
| `AUTH_EMAIL_KEYS` | JSON object mapping retained key IDs to independently generated 32-byte base64 AES keys, e.g. structure `{"mail_v1":"<base64>"}`; use secret-manager cryptographic generation |
| `AUTH_EMAIL_ACTIVE_KEY_ID` | One existing outbox-ring ID; 1–40 letters/digits/underscore/hyphen; retain previous IDs for encrypted queued jobs |
| `AUTH_MFA_KEYS` | Separate JSON ring of 32-byte base64 keys, same structure; preserve all existing enrollment key IDs and values |
| `AUTH_MFA_ACTIVE_KEY_ID` | An existing retained MFA-ring ID with the same ID format; preserve current selection unless separately reviewing rotation |
| `AUTH_TRUST_PROXY_HOPS` | Integer `0`, `1` or `2`; default 0. Derive from actual Vercel→Railway ingress and direct-Railway bypass tests, never guess |
| `AUTH_REGISTRATION_MODE` | `closed` during release; `allowlist` for separately approved named pilot; `open` only after public activation approval |
| `AUTH_REGISTRATION_EMAILS` | Comma-separated normalized eligible addresses for allowlist only; do not publish the list |
| `AUTH_SECURITY_REVIEW_APPROVED` | `false` until all public launch gates are verified; production `open` requires `true` |
| `AUTH_SECURITY_RETENTION_DAYS` | Integer 30–365, default 90; activity visibility and approved offline security-event cleanup policy |

Do **not** set `AUTH_RETENTION_DELETE_APPROVED` on the running application.
It belongs only to a separately approved one-off offline deletion operation.
Outbox ciphertext/token/session/history cleanup is not automatic. Size and monitor
those tables and agree retention before deleting anything. Provider failures and
UNCERTAIN states create security events, but external alert routing and on-call
response still need configuration/verification. A worker heartbeat alone is not
a delivery SLA. Preserve existing campaign/Google/encryption flags and credentials.
Do not enable campaign sending, SMTP probing, experiments or automations for signup.

Verify the FROM domain in Resend Domains, publish its exact DNS records with the
domain owner, wait for verified status, obtain a scoped API key, and approve a
controlled email test. Check delivered verification/reset mail, expiry and sender
identity in Resend's dashboard and actual inboxes (including spam) for Gmail,
Outlook, Yahoo and a business mailbox. No customer needs their own provider account.
This cannot be inferred from a syntactically valid FROM address or a mocked 200.
Provider budgets, abuse escalation, DNS and inbox placement remain manual gates.

## Vercel, cookies, origin and callback checklist

- `API_PROXY_ORIGIN`: owner confirms it is configured in **Vercel Production** as
  `https://email-campaign-production-0b690c2e.up.railway.app`, with no `/api`,
  credentials, query or fragment. Preserve it. `VERCEL` is platform managed.
  Rewrites are built from this server-only setting; changing it requires a new
  Vercel build/deployment, not merely editing a running environment.
- There is no required auth `NEXT_PUBLIC_*` secret or separate frontend database
  connection. The browser calls same-origin `/api`; callback route handlers use
  the same validated backend-origin helper. Production rejects missing/insecure,
  credential-bearing, path-bearing and localhost proxy targets.
- Preserve Google and Postmaster registered redirect URIs at the frontend's
  `/api/integrations/google/callback` and `/api/integrations/postmaster/callback`.
  Callback proxying uses manual redirects, no-store, safe same-origin Location
  validation and safe error bodies. Live Google consent/state exchange is untested.
- Production sessions are HttpOnly, Secure, SameSite=Lax, path `/`, eight hours;
  no broad Domain is set. Keep browser API access on the frontend origin. Do not
  introduce wildcard CORS, cross-origin credential fallbacks, relaxed CSRF or
  disabled TLS. Auth mutations reject absent/mismatched origins through the auth
  guard plus controller checks; malformed cookies fail closed.
- Production `AUTH_TRUST_PROXY_HOPS` must be tested with spoofed forwarded headers
  through both public entry points without printing cookies or tokens. Incorrect
  trust can collapse all clients into one bucket or permit rate-limit evasion.
  Add verified ingress limits and provider-spend monitoring before open signup.
- Partial CSP intentionally preserves inline Next hydration and SVG QR rendering.
  It is not a complete script-source XSS policy. Vercel TLS/HSTS, caching, deployed
  headers and removal of X-Powered-By need an actual production smoke after release.

## Google Safe Browsing investigation and review procedure

**Confirmed:** the owner reconfirmed the unsafe-site report, category and lack of
clearance during this sprint. Specific flagged URLs are unavailable. Protected
source/helper hashes match HEAD; no unexpected credential pattern was found in
the reviewed Git candidate. Two known matches were classified: unchanged local
example connection and the unchanged localhost SMTP test TLS key. Neither was
displayed or treated as a production credential. This is a pattern review, not a
complete Git-history/secret-scanner attestation.

The web tool initially returned inaccessible/internal-error results. A subsequent
authorized **anonymous HTTP GET** inspection succeeded without executing scripts,
submitting forms, following redirects, sending cookies or bypassing a browser
warning. At **2026-11-16 15:38 UTC**, root/login/signup/forgot pages and both health
endpoints returned 200. Auth config returned `registrationMode=closed`,
`emailDeliveryAvailable=false`, `mfaAvailable=false`; the new workspace-policy
capability field was absent. Public signup is held; the precise private cause of
unavailable email/MFA cannot be inferred from those booleans.

Confirmed deployed gap: the inspected frontend responses lack CSP, X-Frame-Options,
X-Content-Type-Options, Referrer-Policy and Permissions-Policy. Vercel HSTS is
present and X-Powered-By absent. The fixes pass locally but are not deployed.
No unexpected HTTP redirect was returned. Server-rendered HTML referenced only
first-party scripts, no embedded frames/objects and no executable-download links;
the narrow credential-pattern check found no matches in those pages or 11 fetched
scripts. Four script assets with the same filenames in the local build also match
SHA-256. Other chunks differ in name, expected with uncommitted auth changes;
this does not attest the deployed commit or exclude injected/conditional behavior.

Static script references include React/Next documentation, W3C namespaces,
polyfill test hostnames, an example.com template URL and a `vercel.live` runtime
reference. A static reference is not an observed network request. No third-party
script was executed or downloaded by this inspection; the owner must verify
Vercel toolbar/injection settings and the actual production runtime network graph.
Private Vercel/Railway logs, deployment provenance and Search Console details
remain unavailable. Evidence: `.tmp/launch-readiness/public-review.json`.

**Hypotheses, not findings:** deployed artifact/dependency compromise, injected
third-party resources, unknown redirects or misleading credential collection may
cause deceptive-content classification. None has been demonstrated. Missing
headers, a provider outage or prior API 404 alone does not establish Google's
detection cause. Source auth pages identify CampaignOS credentials and do not
ask users for Google passwords; MFA QR is generated locally, not sent to an
external image service. That does not clear the deployed domain.

Owner procedure using Google's [Security Issues report guidance](https://support.google.com/webmasters/answer/9044101?hl=en):

1. Open/verify the affected property in Search Console. Preserve the report date,
   category, sample URLs and evidence. Review property owners/users for unexpected
   access. No passwords/tokens should be shared with support or this report.
2. Compare each sample and related page with the reviewed commit/build in Vercel.
   Inspect preview/deployment configuration, project/team access, build logs,
   injected scripts, redirects, outbound destinations and download prompts. Use
   provider logs/source inspection if a browser presents a warning; never click
   through the warning or move users to another domain to evade detection.
3. Identify and remove each confirmed deceptive/injected element through a
   separately reviewed minimal fix. If that requires a protected dashboard change,
   obtain explicit approval first. Investigate compromised access before rotating
   anything; credential changes require separate authorization and preservation.
4. Verify all affected URLs and related resources after an approved deployment.
   Document the root cause and exact remediation. A source scan alone is not this
   verification, and no root cause is currently established.
5. Only after all reported issues are fixed, the owner uses **Request Review** in
   Security Issues and explains the cause, scope, fixes and prevention. No request
   was submitted automatically. Monitor Google's response; do not promise timing.
6. Keep signup closed until Search Console review/clearance and absence of the
   unsafe warning are verified. Also check whether any separate manual action
   requires its own process. Record evidence before changing the launch decision.

## Migration compatibility, production backup and release ordering

All 15 SQL migrations use standard PostgreSQL tables, enums, indexes and PL/pgSQL
functions/triggers. No Docker, superuser-only extension installation, filesystem
COPY/PROGRAM, role/database/system alteration or database reset is required by the
application migration chain. Earlier migrations contain reviewed index/constraint
replacements and nullable-column changes; they must not be rewritten or rerun.
The current Railway 14-migration history is owner-reported, not rechecked here.
Native PostgreSQL18 isolated execution is compatibility evidence, not proof of
Railway privileges, available locks, storage or its current server version.

Migration 15 creates **three empty tables, three primary keys, three RESTRICT
foreign keys and one password-history lookup index**. It does not backfill or
change existing user/workspace/contact/campaign/credential rows. One transaction,
5-second lock timeout and 30-second statement timeout bound lock acquisition;
FK/catalog locks can still contend with live traffic. Failed application must be
investigated from migration logs/history, not forced past or reset.

Before any production push or migration:

1. Owner reviews the complete release diff, dependency residual risk, private
   configuration, Safe Browsing report and evidence. Confirm the exact Railway
   database identity and its 14 completed checksums/pending list using private
   read-only operations. Any drift is a stop condition.
2. Obtain a fresh **production** logical backup plus retained key-store backup in
   approved secure storage. List/checksum the archive, restore fully into an
   isolated environment and compare schema/history/counts/representative digests.
   Record who can recover and recovery time. Do not substitute the local backup.
3. **Pushing main can trigger BOTH Railway deployment and its configured Prisma
   predeploy migration, plus Vercel deployment.** Owner must approve this coupling,
   verify/temporarily pause automatic deployment in provider settings where needed,
   and pin the intended release SHA. These control-plane changes were not made.
4. Keep signup closed and delivery/security-review flags false. Preserve existing
   production security flags and key material. Stage/commit only reviewed files.
5. After separate approval, release **backend first**. Its migration command must
   run `npx prisma migrate deploy` from the backend root against the verified
   Railway target, with only migration 15 pending. A predeploy migration may
   already do this: do not run it twice or invent another migration job.
6. Verify 15 completed checksums, new columns/PK/FKs/index, original record digests
   and health. Validate/generate Prisma6 Linux client in the Railway build; never
   copy the Windows QA engine override. Then activate extensions only after its
   schema/key readiness checks pass, preserving signup and delivery holds.
7. Release the frontend only after compatible backend endpoints/config are live.
   Rebuild with the existing Production API_PROXY_ORIGIN. Verify actual headers,
   `/api/health`, auth/config fail-closed state, both callbacks, cookie/origin
   behavior and existing dashboard navigation without live campaign activity.
8. Separately approve Resend/allowlisted pilot smoke, then verify email/MFA/session
   flows and production monitoring. Public signup still waits for Safe Browsing
   clearance, verified mitigation of dependency risks and explicit activation.

## Exact manual Git commands — NOT executed

These commands are instructions for the owner after reviewing this document.
Do not run the push block while production backup, migration approval, automated
deployment control or any release gate remains unresolved. No blanket `git add .`.

```powershell
Set-Location D:\campaign-os
git status --short
git diff --check
$releaseFiles = @(
  'LAUNCH-READINESS.md', 'MILESTONE-7.5.md', 'SECURITY-INVESTIGATION.md',
  'README.md', 'AUTH-RECOVERY-RUNBOOK.md', 'PUBLIC-AUTH-READINESS.md', 'BACKEND-RELEASE.md', 'backend/auth.env.example',
  'backend/package.json', 'backend/package-lock.json', 'backend/prisma/schema.prisma',
  'backend/prisma/migrations/20261116130000_auth_completion/migration.sql',
  'backend/scripts/auth-retention.cjs', 'backend/scripts/test-auth-browser.cjs',
  'backend/scripts/launch-isolated-validation.cjs', 'backend/scripts/launch-source-review.cjs',
  'backend/scripts/launch-public-review.cjs',
  'backend/src/main.ts', 'backend/src/auth/auth.controller.ts',
  'backend/src/auth/auth.guard.ts', 'backend/src/auth/auth.service.ts',
  'backend/src/auth/crypto.ts', 'backend/src/auth/security-settings.ts',
  'backend/src/auth/transactional-email.ts',
  'backend/test/auth-fixtures.cjs', 'backend/test/local-qa-only.cjs',
  'backend/test/auth-integration.cjs', 'backend/test/auth-security.test.cjs',
  'backend/test/auth-transport.test.cjs', 'backend/test/auth-availability.test.cjs',
  'backend/test/auth-public-readiness.test.cjs',
  'backend/test/auth-completion.test.cjs', 'backend/test/auth-completion-api.cjs',
  'backend/test/auth-completion-postgres.cjs', 'backend/test/auth-memory.cjs',
  'backend/test/analytics-integration.cjs',
  'backend/test/dependency-regression.test.cjs', 'backend/test/isolated-launch-preload.cjs',
  'frontend/next.config.ts', 'frontend/package.json', 'frontend/package-lock.json',
  'frontend/app/auth.css', 'frontend/components/auth/account-security.tsx',
  'frontend/components/auth/auth-api.ts',
  'frontend/components/auth/auth-portal.tsx', 'frontend/components/auth/change-password.tsx',
  'frontend/components/auth/password-field.tsx',
  'frontend/components/auth/workspace-mfa-policy.tsx',
  'frontend/playwright.auth.config.ts', 'frontend/test/auth-security.spec.ts'
)
git add -- $releaseFiles
git diff --cached --check
git diff --cached --stat
git diff --cached --name-only
# Review the full staged diff privately for secrets and unintended scope.
git commit -m "Complete authentication security and launch validation"
git log -1 --oneline
```

**Separate final gate:** only after production backup, migration/deployment
approval and ordering controls above are verified:

```powershell
Set-Location D:\campaign-os
git push origin main
```

Never stage `.env*`, `.tmp`, `.checkpoints`, database archives, logs, screenshots,
Playwright artifacts, generated build/cache files or QA engine copies. The source
review script needs its ignored sprint baseline to reproduce preservation checks;
it deliberately fails if that baseline is absent, rather than inventing evidence.

## Controlled public activation and incident response

Public registration can open only after: verified production migration and backup;
safe auth/proxy/cookie/tenant smoke; verified Resend domain and actual verification/
reset/security delivery; retained MFA/outbox/JWT keys; trustworthy proxy/rate-limit
controls; accepted and verified dependency mitigation; **Google clearance**;
no unresolved critical test failure; and explicit owner activation approval.

After approval, set `AUTH_SECURITY_REVIEW_APPROVED=true` and
`AUTH_REGISTRATION_MODE=open` in Railway and restart as required. Create one new
dedicated pilot account, verify its actual email, sign in, create a workspace and
test existing dashboard access, password change/reset, MFA enrollment/recovery,
session revocation and tenant denial. Monitor errors, queue latency/failures,
UNCERTAIN mail, registration/rate buckets and provider spend. Expand slowly.
Do not couple signup activation with campaign/automation/experiment activation.

Incident switch: close registration (`AUTH_REGISTRATION_MODE=closed`, review flag
false); disable auth delivery if abuse/provider ambiguity requires it; preserve
evidence and working links. Respect graceful in-flight completion. Restore the
last compatible application with sending held; retain additive tables and all
key IDs. Do not drop auth tables, reset the database, revoke customer permissions
or rotate keys as a generic rollback. Reconciliation of ambiguous messages uses
the runbook/provider evidence, never an automatic new-key resend.

Migration/schema corruption, wrong-target evidence or an irreversible data problem
requires the approved isolated-restore recovery plan and owner authorization;
do not overwrite a production database from a stale backup as an automatic fix.
All-factor loss uses the support runbook with independent identity/authority
checks and dual review. There is no email-only support MFA bypass.

## Final validation addendum

Completed at **2026-11-16 15:40:34 UTC**. Evidence:
`.tmp/launch-readiness/isolated-1794840864699-82fe5cb378/report.json` and its logs;
browser detail/screenshots under its `evidence/` directory.

| Latest check | Passed | Failed | Skipped |
|---|---:|---:|---:|
| Backend unit tests | 123 | 0 | 0 |
| Synthetic HTTP auth checks | 8 | 0 | 0 |
| PostgreSQL auth lifecycle | 11 | 0 | 0 |
| PostgreSQL completion persistence/constraints | 9 | 0 | 0 |
| Milestones 1–3 API/load | 29 | 0 | 0 |
| Milestone 4 campaigns | 10 | 0 | 0 |
| Milestone 5 sending/capture load | 17 | 0 | 0 |
| Google integration | 18 | 0 | 0 |
| Milestone 6 analytics/aggregation load | 20 | 0 | 0 |
| Milestone 7 automation/restart load | 22 | 0 | 0 |
| Milestone 8 audiences/experiments load | 21 | 0 | 0 |
| Mocked responsive auth browser cases | 3 | 0 | 0 |
| PostgreSQL-backed auth/dashboard browser flows | 6 | 0 | 0 |

Node test counts include parent test containers, so do not add them to browser
flows as if every row represented the same granularity. API regression subtotal
is **137 passed**, PostgreSQL auth subtotal **20 passed**. All five initially
deferred 10,000-record workloads were subsequently run and passed: verification,
captured sending, analytics projection/repair, durable automation enrollment/waits
and A/B assignment. **No final load test is represented as passed while skipped.**
Intermediate failed attempts remain recorded in `report.attempts` and preserved
attempt logs; the final results do not erase the earlier intermittent HTTP 500.

Both builds, both explicit TypeScript checks and Prisma validation passed.
All 15 migration checksums are validated in the temporary database, including
the new 13 columns, six constraints and four indexes across the three tables.
The original database still has 14 migrations. The verified backup hash, original
schema/history/all 79 public-table counts/digests and environment hashes match
the preflight. Original public records include 4 users, 2 workspaces, 3 memberships,
2 invitations, 0 contacts and 1 campaign; credential-containing rows are compared
by digest only. No production migration or credential changes occurred.

Temporary database `campaignos_launch_1794841209223_ace7415617` and its temporary
role were dropped only after successful tests and final name/OID/cluster/owner/
no-active-connection verification. No reset/force-drop/connection termination was
used on any database. Native tools were the installed PostgreSQL18.6 tools.
**Migration 15 is validated for a separately approved application**; this report
does not grant approval to apply it locally or on Railway.

The six real-browser flows use 1440, 820 and 390px in **both** dark/light themes.
Each signs up using captured email, confirms verification, signs in, creates an
isolated workspace, visits all **20** dashboard navigation destinations, checks
overflow, enrolls MFA/saves recovery codes, revokes sessions and recovers the
password using a recovery code. No browser page errors, external destinations or
horizontal overflow were observed. These are newly created workspaces, not a
complete browser replay of customer populated editors/tables. API requests in
this driver are explicitly routed to the isolated backend; it is not a live
Vercel or real-provider test. The three mocked cases separately test password
confirmation/visibility, QR/manual setup, activity and policy/password-change UI.

Built localhost HTTP headers and both callback failure routes also passed.
Callback success/redirect/cookie paths are covered with mocked upstream responses;
no live Google/Postmaster grant was attempted. Windows Playwright teardown hung
after all three assertions passed; only its positively identified server PID
20716 was stopped using the native fallback, after which the runner exited 0.
No existing user service was killed. This teardown limitation is not hidden as a
browser performance result. Current screenshot inspection and protected source
hashes are recorded; independent historical pixel-diff remains unperformed.

Public activation remains **NO-GO**: unresolved Safe Browsing warning; deployed
header gap; production email/MFA reported unavailable; production backup/migration/
ingress/key-store and dependency-risk acceptance not verified. Next actions are
manual configuration and explicit production release/migration approval after
those gates, not another local reset or a blanket main push.
