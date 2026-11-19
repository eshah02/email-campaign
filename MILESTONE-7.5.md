# Milestone 7.5 — Authentication, account recovery and security

## November 19 — frontend completion after backend deployment

The owner confirms `ef00387` (including Migration 15) deployed successfully to
Railway; origin/main was independently verified at its full SHA. Pending-backend
and pending-production-migration statements in older dated sections are historical.
[FRONTEND-AUTH-RELEASE.md](FRONTEND-AUTH-RELEASE.md) is the current narrow release
record. It adds password confirmation/visibility, signup readiness gating, local
TOTP QR/manual setup, change-password and activity UI plus server-gated workspace
MFA policy. It preserves all 37 protected files, the existing same-origin transport
and proxy, and all deployed Prisma SQL/runtime backend code. No new migration or
production configuration change is included. Tests and limitations are recorded in
the release report; local mock verification is separate from production activation.

## November 19 — public authentication readiness

This dated result supersedes earlier current-status/test/dependency assertions.
See [PUBLIC-AUTH-READINESS.md](PUBLIC-AUTH-READINESS.md) for exact gates, evidence,
configuration, changed files, release ordering and rollback. Existing public mode
is `AUTH_REGISTRATION_MODE=open`; production also requires
`AUTH_SECURITY_REVIEW_APPROVED=true`. Neither was activated. Private live values
are unavailable, so the exact reason the effective mode is closed is unconfirmed.

The signup portal now withholds credential controls while configuration is pending,
closed, unreachable or email delivery unavailable. Four browser checks and nine
production-mode HTTP parent/child checks were added without weakening existing
tests. Mocked Resend proves sender/link/encrypted-outbox/duplicate behavior, not
actual inbox delivery. Current results: 142 unit/security, 11 PostgreSQL auth,
10 persistence, 13 focused browser and six real-proxy PostgreSQL browser flows
passed; both builds/typechecks and Prisma validation/status passed.

The verified production archive was restored into a fresh isolated database,
`campaignos_launch_1795029936395_6b3d5557ac`. Migration 15 passed in 7.972 seconds:
15 completed migrations/82 public tables. Final native checks confirm original
restored database 14/79 unchanged, rehearsal public records unchanged, archive and
environment unchanged. It is retained, with fixtures in separate QA schemas.
The empty archive does not establish production historical/current account counts.
Production was not queried or migrated. All 37 protected files match baseline/HEAD;
20-route browser coverage does not certify all populated business workflows.

Fresh audits: frontend zero; backend 18 total (three high), omit-dev nine (three
high). The older picomatch advisory is withdrawn; no speculative patch or Prisma
upgrade was applied. Google clearance, production deployment identity/database
provenance, real login/email evidence and separately approved production migration
remain blockers. No push/deployment/production activation occurred.

## November 18 — current authentication repair status

**Production activation/release: NO-GO.** See the latest sections of
LAUNCH-READINESS.md and SECURITY-INVESTIGATION.md for authoritative evidence.
The actual production login failure is not diagnosed: private Railway logs,
active database/user aggregates, APP_ORIGIN and deployment SHA remain unavailable.
No production POST, settings change, database write, migration or deployment was
performed. Authentication was not rebuilt and no provider/variable was introduced.

Minimal local changes add safe auth-controller availability reporting (503 for
allowlisted connection errors, code-only diagnostics, no automatic write retries),
real HTTP failure/recovery tests, browser session-refresh checks and test-only
failure diagnostics. Persistence fixtures now require a separate QA schema; the
validation driver selects that schema explicitly. Password/hash compatibility,
verification/MFA requirements, origin checks and cookie protections remain intact.

Fresh evidence: 133 unit/security tests, builds/typechecks and Prisma validation
passed. Corrected isolated suites passed 11 PostgreSQL auth, 10 persistence and
eight synthetic HTTP checks. Six PostgreSQL-backed browser flows passed through
the real local Next proxy (no API interception), across three widths/both themes,
including refresh and 20 dashboard destinations. Nine focused Playwright tests
passed; Windows teardown needed the owned test server stopped before clean exit.
An earlier browser timeout and a later P1001 auth-suite preflight failure remain
recorded. A clean full automation run passed 22/22, zero skips, including 10,000
contacts, but read-only connection probes still intermittently fail. P1001's
underlying cause and relevance to Railway login remain unconfirmed.

The diagnostic driver initially added synthetic fixtures to disposable rehearsal
public tables; the preservation check failed correctly. Fixtures are retained,
not deleted, and the original baseline is unchanged. The corrected run isolates
fixtures in QA schemas. Native checks confirm email_saas and the original restored
backup retain unchanged public records and 14 migrations/79 tables each. Both
verified backups/environment files are unchanged. Rehearsal retains 15/82 but its
public data is no longer pristine. No original migration was applied.

All 37 protected dashboard files match the baseline. No dashboard design,
navigation, business workflow or shared UI source was changed. Browser navigation
does not certify populated customer workflows or live provider operations.

Fresh production captures now demonstrate security headers, unsigned-account
credential gating and 307/308 replay rejection; old pending-deployment/header
claims are historical. Seven pages/24 assets and offline desktop/mobile tests
found no observed credential forwarding, but do not certify the entire deployment
or clear Google's unresolved phishing warning. Backend dependency audits now show
10 high findings in the full tree and three high in omit-dev; no automatic Prisma
upgrade/force fix was attempted. Existing AUTH_* / APP_ORIGIN names remain intact.

Required next gates: operator read-only production inspection and exact login
symptom, connection/browser reliability diagnosis, dependency review, verified
current backup/provenance, explicit release/Migration 15 approval, deployment
integrity/operator login verification and Google clearance before public launch.

## Launch sprint verification — November 16, 2026

This is the current status and supersedes older "no database connection" and
pending-test statements below. **No public launch approval, production deployment
or original-database migration is implied.** Full plan and preservation audit:
[LAUNCH-READINESS.md](LAUNCH-READINESS.md).

- Original positively verified localhost:5432/email_saas, PostgreSQL18.6,
  D:/PostgreSQL/18/data: **14** completed matching migrations; migration
  `20261116130000_auth_completion` remains pending there. Railway was not connected
  to or migrated. Its 14-migration state remains owner-reported.
- The complete **15**-migration chain passed in temporary database
  `campaignos_launch_1794841209223_ace7415617`, under a generated role with no
  original public-table write privileges. All three new tables, 13 columns,
  six PK/FK constraints and four indexes were inspected. The pending migration
  is additive/backward compatible with extensions held off. Separate approval
  is still required for original-local or Railway application.
- **Fresh results:** 123 unit tests; 8 synthetic HTTP auth checks; 20 real
  PostgreSQL auth/persistence tests; 137 Milestones1–8 API/load tests; 3 mocked
  responsive browser cases; 6 PostgreSQL-backed browser flows. Final counts:
  zero failures/skips. Node totals include parent containers. Both builds,
  TypeScript checks, Prisma validation and built header/callback checks pass.
  All five 10,000-record workloads actually passed, including analytics repair.
- Durable email restart/lease concurrency, failure/rollback, encrypted envelopes,
  working links, history/current-password protection, login activity, session
  revocation and owner-MFA grace/recovery were exercised against PostgreSQL.
  Mail was captured/mocked only. Browser flows covered signup/verification,
  workspace creation, all 20 dashboard destinations, MFA/recovery/session flows
  at 1440/820/390px in both themes. Populated customer browser workflows and
  real external delivery/provider grants remain unverified.
- The original all-schema canonical DDL, history and all 79 public-table counts/
  digests match preflight. Environment hashes and the 66,629,640-byte verified
  backup are unchanged. Temporary DB/role were removed only after verified
  successful tests and positive cleanup identity checks.
- Test-only fixes address role inheritance, SQL RESTRICT error classification,
  valid workspace-role fixtures, password-reuse-aware recovery cases and precise
  browser selectors/capture bounds. A transient sending HTTP500 plus dependent
  failures occurred in an intermediate attempt; repeated serial/full-load runs
  passed without changing protected sending code. Cause remains unconfirmed.
  Earlier failed attempts are retained, not relabeled as passes.
- **Dashboard preservation:** all 37 protected tracked frontend files match
  sprint-start and HEAD; no protected dashboard/shared component was changed.
  Dedicated auth additions and global-header/config diffs predate this sprint.
  No independent historical screenshot pixel-diff is claimed.
- Fresh audits: frontend0; backend20 (3high/14moderate/3low), production-only9
  (3high/6moderate). Prisma/deepmerge risk remains; omitting dev dependencies alone
  does not remove it. See launch plan for reachability evidence and acceptance gate.
- Anonymous production GET inspection reconfirms both health endpoints200 and
  registration closed, email/MFA unavailable. Deployed security headers are still
  missing; local fixes have not been pushed. Safe Browsing clearance remains
  unresolved and **public launch is NO-GO**.

Evidence: `.tmp/launch-readiness/isolated-1794840864699-82fe5cb378/report.json`,
its attempt/test logs and `evidence/browser.json`; `public-review.json`,
`source-review.json` and full/production audit JSON under `.tmp/launch-readiness/`.
No commit, push, production activation, environment edit or real email occurred.

## Completion follow-up — November 16, 2026

This section supersedes older completion/readiness statements below. The starting
tree was clean at `0038c96`; a source archive is preserved under the ignored D:
`.tmp/auth75-completion/` directory. No commit, push, deployment, database connection,
migration, customer write, real email or feature activation was performed. The
owner's 14-migration/proxied-health confirmations are accepted context, not newly
measured production results. Existing `.env` files and verified backups are intact.

### Completed code

- Restored nosniff, frame denial, no-referrer, permissions policy and restrictive
  base/object/frame/form CSP headers. The failing tracked test was reproduced
  (`config.headers is not a function`) and now passes without removing assertions.
  No rewrite/origin/callback logic was changed by the header fix. Nonce-based
  script CSP remains separate hardening: an untested `script-src` would break
  Next's inline hydration. Built-page and both callback fallback HTTP checks pass.
- Replaced per-attempt token/key generation with an encrypted, persistent outbox.
  One job prepares one token and sender/recipient/body snapshot atomically, then
  reuses `campaignos-auth/<job-id>` across processes/leases/retries. Earlier links
  are not invalidated by retries or another resend. The 256-bit token hash remains
  in AuthToken; the recoverable link exists only inside authenticated encrypted
  payload storage, test memory, browser confirmation and provider transport.
- Resend requests retain redirect rejection and a 10-second timeout. Permanent
  errors stop; 429/5xx retries are bounded with Retry-After handling. Acceptance
  followed by metadata failure retries the same payload/key. Unresolved ambiguity
  or idempotency conflict becomes `UNCERTAIN`, never a fresh-key resend. Provider
  IDs are recorded when available; `DONE` is acceptance, not inbox delivery.
  At most three attempts run within 23 hours of job creation (reset jobs 30 minutes),
  inside Resend's 24-hour deduplication window. Verification expiry is now at most
  23 hours. Distinct explicit user requests can create distinct logical jobs.
  [Resend's idempotency contract](https://resend.com/docs/dashboard/emails/idempotency-keys).
- Added signed-in `POST /api/auth/change-password` with current password, required
  confirmation, enrolled second factor, account lock, current-password reuse
  rejection, session/token revocation and queued security notice in one transaction.
  Policy deliberately signs out **every** device, including the current one.
  Reset also rejects current/recent password reuse. With extensions enabled,
  checks include five previous hashes; history begins on subsequent rotations,
  without rewriting existing hashes or backfilling unverifiable password history.
- Added password confirmation/show-hide controls; local `qrcode.react` SVG MFA
  rendering alongside the manual key; recent account sign-in/security activity
  (`GET /api/auth/security`), scoped to the authenticated user with no returned
  email/IP/subject hashes. Unknown-email responses remain neutral.
- Added optional owner-managed workspace policy at
  `GET/POST /api/auth/workspaces/:id/policy`. It defaults absent/optional. Changes
  require owner membership, password plus MFA, all active owners enrolled and
  seven days of grace. Policy blocks workspace access without MFA after grace,
  preserves account/recovery/settings access, and prevents removing a required
  authenticator until an enrolled owner changes policy. Guard tests cover mixed
  case and percent-encoded paths. Google/Postmaster ownership checks also cover
  case-insensitive Express routes. Workspace policy locks coordinate with MFA
  disabling. Encourage two enrolled owners; no support bypass was introduced.
- Added progressive temporary login delays, a larger local common-password list
  and bounded scrypt work (two active operations, 16 waiting, overflow 503).
  Existing per-subject/network buckets, exact origins, cookie security and tenant
  permissions remain. The denylist is not an exhaustive breached-password service.
- Defined 90-day security activity visibility/retention policy (30–365 configurable),
  with latest 50 events shown. The dry-run offline retention tool needs a separate
  deletion approval to apply; neither mode was executed. There is no automatic
  deletion of auth/customer data. See [recovery runbook](AUTH-RECOVERY-RUNBOOK.md)
  for lost-factor/key incidents, independent support verification and legal holds.

### Pending migration and actual configuration

`20261116130000_auth_completion` is a **new, unapplied** transaction creating only
`AuthMailEnvelope`, `AuthPasswordHistory`, `WorkspaceAuthPolicy`, one history index
and three restrictive foreign keys. It contains no existing-row update, drop,
reset, credential change or backfill. Offline Prisma schema diff agrees with these
objects; validation passes. New empty-table indexes are regular indexes. Foreign
key metadata can briefly lock referenced AuthMail/User/Workspace tables; the SQL
uses 5-second lock and 30-second statement limits. Structural review is not a
PostgreSQL apply/restore/locking rehearsal. **Separate reviewed migration approval
is required even for a new QA schema.** Both existing databases remain at their
reported 14 migrations; the repository now contains 15 migration directories.

The default-off extension gate avoids querying new tables on the existing schema.
Startup checks table availability before serving if an operator enables it. Basic
password change/current-password reuse/activity/headers need no new tables;
persisted mail, historical passwords and workspace policies need the new migration.
There is no unsafe legacy delivery fallback. Capture also requires extension/key
configuration in isolated tests. Old queued jobs have no envelope until first
preparation: do not enable them blindly after release. Previously attempted jobs
without an envelope are quarantined UNCERTAIN, never regenerated. Review or reconcile
pre-existing attempted jobs against provider records under separate approval,
because the former per-attempt implementation cannot retroactively establish
whether those jobs were accepted or recover their exact payloads.

New Railway-only settings (examples, not active configuration):

| Variable | Purpose / format / safe setting |
| --- | --- |
| `AUTH_SECURITY_EXTENSIONS_ENABLED` | Boolean string; **false** until migration, rehearsal and release approval |
| `AUTH_EMAIL_KEYS` | Dedicated JSON key-ID → standard base64 32-byte AES key ring; **{}** placeholder; retain old IDs and protect backups |
| `AUTH_EMAIL_ACTIVE_KEY_ID` | Existing key ID, 1–40 `[A-Za-z0-9_-]`; blank until privately provisioned |
| `AUTH_SECURITY_RETENTION_DAYS` | Integer 30–365; default **90**; activity window and operator-approved purge policy |

Existing `AUTH_EMAIL_MODE=off`, `AUTH_EMAIL_DELIVERY_ENABLED=false`,
`AUTH_EMAIL_CAPTURE_ENABLED=false`, registration closed/review false, dedicated
MFA keys, APP_ORIGIN, verified proxy trust and all campaign/probe/automation holds
remain required. No secret belongs in Vercel or NEXT_PUBLIC variables. Preserve
the already-working Vercel API origin and Google/Postmaster callback configuration;
do not repeat proxy setup. `AUTH_RETENTION_DELETE_APPROVED` is an offline operator
guard, deliberately absent from the application example. QA gates and engine
overrides must never be copied into production.

### Dependency results

Fresh official-registry audit before changes: frontend **0**; backend **24**
(8 high, 11 moderate, 5 low). Scoped overrides update Multer to patched 2.5.0,
glob's 10.x chain to 10.5.0, and external-editor's tmp to 0.2.7. Regression tests
exercise normal/rejected/aborted multipart handling and CLI temp-file lifecycle.
Prisma/client remain **6.19.3**; no forced audit fix or Prisma upgrade occurred.

After updates: frontend **0**; backend **20** (3 high, 14 moderate, 3 low, 0 critical).
The three high package findings are **deepmerge-ts 7.1.5 → @prisma/config → prisma**;
the published patch is 8.0.0, a major dependency change needing compatibility
review or an upstream backport. Moderate findings remain in Nest, glob/minimatch,
ExcelJS/uuid, file-type, Angular tooling and ajv; low findings include webpack and
deepmerge. Do not equate fewer high findings with a clean runtime/build supply
chain. No exploit of the Prisma configuration path was demonstrated, and the
unchanged version is not declared safe. A clean production-pruned/Linux audit
and resolved release risk assessment are still needed.

### Actual validation and skipped work

Current evidence is under `.tmp/auth75-completion/`; browser screenshots are
synthetic fixtures in `frontend/test-results/auth-security/`.

| Check | Result |
| --- | --- |
| Backend unit/security/dependency suite | **123 passed**, 0 failed/skipped; includes restored header/proxy/callback assertions, outbox retry/concurrency/ambiguity/rollback, policy/ownership path boundaries, KDF capacity and throttle tests |
| Synthetic HTTP auth integration | **8 passed**, 0 failed/skipped (7 subtests plus container); real Nest routes/guard/service/crypto and synthetic repository: signup/verification, password change, MFA enrollment/replay/recovery, reset with MFA/reuse checks, activity, sessions and origin/registration gates; no Prisma connection |
| Responsive mock-only auth flows | **3 passed**: 1440 dark, 820 light, 390 dark; confirmation/show-hide, QR/manual key, activity, policy, password change, no horizontal overflow; external requests blocked |
| Built HTTP smoke | Headers and both OAuth/Postmaster fallback routes passed, deliberately unreachable local backend; no provider callback exchange |
| Backend/frontend builds and TypeScript | **Passed** |
| Prisma validation and offline schema diff | **Passed**, no database connection |
| Existing PostgreSQL auth integration + 132 API regressions/load/database browser suite | **NOT RUN**: these helpers create schemas/apply migrations or write data, requiring separate approval; historical totals are not reused as current passes |
| Live provider/cookies/OAuth, Linux production build, database restore/preservation rehearsal | **NOT RUN / unverified**; requires approved staging/infrastructure and migration |

Initial browser runs failed due to the Next route-announcer alert matching a broad
locator and a label selector including option text. Assertions were scoped to the
auth region/combobox; no product behavior was weakened. Windows sandbox cleanup
stalled; only the identified server started by that test was terminated, then the
successful rerun used a separately managed loopback server. Normal Prisma client
generation hit a locked Windows query DLL even outside the sandbox. Generation
then succeeded with an identical D: engine copy under a different filename; native
engine mode was verified restored (no-engine generation was temporary). No running
backend/database process was stopped or original DLL replaced. Production must
regenerate its own Linux engines without Windows overrides.

### Changed files and release gate

| Area | Files |
| --- | --- |
| Backend | `src/auth/auth.controller.ts`, `auth.guard.ts`, `auth.service.ts`, `crypto.ts`, `transactional-email.ts`, new `security-settings.ts`, `src/main.ts` |
| Data/config | `prisma/schema.prisma`, new auth_completion migration, `auth.env.example`, package manifest/lock; no `.env` |
| Frontend | `next.config.ts`, `app/auth.css`, auth portal/account security, new password-field/change-password/workspace-mfa-policy components, package manifest/lock |
| Tests/tools | new `auth-completion.test.cjs`, `auth-memory.cjs`, `auth-completion-api.cjs`, `dependency-regression.test.cjs`; updated auth security/fixtures/integration/QA guard/browser harness; new auth Playwright config/spec and offline `scripts/auth-retention.cjs` |
| Docs | this file, `SECURITY-INVESTIGATION.md`, `README.md`, new `AUTH-RECOVERY-RUNBOOK.md` |

Before activation: review these local changes and unresolved dependencies, approve
and rehearse only the new migration with a fresh tested backup in isolation, run
the real PostgreSQL regressions and preservation comparisons, provision dedicated
outbox/MFA keys, verify exact-origin cookies/proxy ingress and support/key recovery,
review old mail jobs, then obtain explicit release and controlled-delivery approval.
Keep signup and unrelated sending/engines closed. Roll back application/config
without dropping additive tables or deleting customer records. Google Safe Browsing
still needs its own evidence-based investigation/review; no clearance is claimed.

Core implementation was committed in **a281823** and is included in **0038c96**. The owner confirms both local and Railway databases have 14 completed migrations and Vercel `/api/health` reaches Railway. Those completed steps were not repeated. The completion changes below are local working-tree changes, not pushed or deployed.

**Current status — November 16, 2026:** headers, retry safety, password change/history, QR setup, activity and optional workspace MFA code are implemented locally. **A new three-table additive migration is prepared but NOT applied, pending separate approval.** Persistent mail, password history and workspace policies remain off by default behind `AUTH_SECURITY_EXTENSIONS_ENABLED`. No database, `.env`, signup setting, external delivery, campaign feature, deployment or backup was changed. **Production activation remains blocked.** See **Completion follow-up** at the start for current validation and remaining gates. Earlier 104/11/132 test totals, pending-migration entries, untracked-file statements and HTTP snapshots are historical evidence, not current test or production assertions.

## Implemented behavior

### Registration and email ownership

- Server validates email, display-name length, and 12–128-character passwords, with a small common-password denylist. Password spaces are preserved. New hashes use scrypt with random 16-byte salts, a 32-byte derived key, `N=32768`, `r=8`, `p=3`, and a 64 MiB implementation limit. Existing bcrypt hashes remain supported without rewriting stored hashes.
- Registration defaults **closed in every environment**. `allowlist` permits explicitly listed addresses; a neutral response conceals whether an address qualifies. Production `open` additionally requires an explicit security-review setting. Nothing sets these switches automatically.
- Duplicate registrations return the same neutral response as accepted registrations; no provisional session is issued. Registration fails safely if account email delivery is unavailable.
- New accounts must verify email before login. Verification tokens are random 256-bit values, hashed in PostgreSQL, purpose-bound, valid for 24 hours, and consumed atomically once. Resend is throttled and invalidates older links when the replacement is issued.
- Existing users receive `legacyAccount=true` and `emailVerifiedAt=NULL` through additive defaults. Their password hashes, memberships, roles and invitations are preserved. Legacy users can continue to sign in, but actual verification is required before adding MFA or granting a new Google/Postmaster connection. Legacy status is never presented as verified ownership.

### Password recovery

- Visible “Forgot password?” navigation, request form and reset-confirmation page are implemented.
- Known and unknown addresses receive the same response. Public auth responses use minimum timing floors plus jitter; email delivery runs outside the request. This reduces timing differences but is not a claim of mathematically constant response times under arbitrary database load.
- Reset tokens are random 256-bit values, stored only as hashes, purpose-bound and valid for 30 minutes. Expired, reused, wrong-purpose and concurrently consumed tokens are rejected. Password update, consumption and session revocation are one transaction.
- Recovery requires an existing MFA factor/recovery code when MFA is enabled. Email recovery never silently disables MFA. No automatic login occurs after reset.
- Successful password reset increments the account authentication version and revokes every session. Password-reset and MFA changes enqueue security notices.
- Links use a fragment, not a query parameter: the browser removes the fragment into component memory, then sends the single-use token only in an explicit confirmation POST. Tokens therefore do not enter ordinary request paths/referrers. Opening a link alone makes no account change. Passwords, session JWTs, TOTP values and encryption keys are not placed in URLs or logs.

### Transactional email

- A platform-owned adapter targets the fixed HTTPS Resend email API, with TLS defaults retained, redirects rejected, a request timeout, and no provider response-body logging. It does not use customer SMTP/Gmail credentials or the campaign queue.
- Default mode is **off**. Live delivery requires explicit provider mode, delivery enablement, sender and API-key configuration. An isolated memory-only capture sink requires explicit non-production test settings; capture mode cannot run in production. There is no capture HTTP endpoint or plaintext token file.
- Durable `AuthMail` records contain user/purpose/delivery state, not link tokens or plaintext message payloads. The worker generates the token immediately before delivery and stores its hash. Plaintext link material exists only in the provider request or bounded local capture memory.
- Jobs use atomic claims, leases, three bounded attempts and generic failure events. Old reset requests expire after 30 minutes; other queued messages after 24 hours. Shutdown waits for the active automatic delivery task. Failed delivery does not return credentials or account existence to the requester.
- Live provider acceptance, domain configuration, inbox delivery and real security-notice receipt remain unverified; no live email was sent.

### MFA

- Optional authenticator-app TOTP uses RFC 6238 SHA-1, six digits, 30-second periods and a ±1-step clock window. RFC reference vectors are tested. A persisted last-accepted step prevents replay across processes.
- Setup requires the current password, verified email and an authenticated session. A pending secret expires after ten minutes; MFA is enabled only after the user confirms a code and reauthenticates.
- Users add the displayed setup key manually to an authenticator app. No external QR-generation service receives the secret. The provisioning URI is generated server-side for standard authenticator compatibility.
- Secrets are encrypted with AES-256-GCM, random 96-bit IVs, authenticated user/purpose binding, a versioned dedicated key ring and key IDs. There is no fallback to JWT/SMTP secrets or a generated production key. Missing/invalid key configuration disables setup and fails closed.
- Ten random 80-bit recovery codes are displayed once, stored only as user-bound hashes and consumed atomically. Recovery codes plus a password work even during an MFA encryption-key outage. Losing both the authenticator and recovery codes requires a separately verified manual support process; no email-only MFA bypass was added.
- Disabling MFA or replacing recovery codes requires the password plus a current authenticator/recovery code. The change revokes other sessions, replaces the current session and sends a security notice. Old codes remain consumed rather than being deleted.
- Dedicated production key provisioning, secret-store access controls, backup and recovery drills require owner configuration. Local encryption tests do not attest Railway's actual key management.

### Sessions, CSRF and abuse controls

- Session JWTs retain HS256, issuer, purpose and eight-hour expiry checks. They now bind to a random server-side session ID and a stored token hash; every authenticated request checks expiry, revocation, user binding and authentication version in PostgreSQL.
- Existing stateless JWT cookies intentionally require a fresh login after deployment. Existing passwords and JWT secrets are not rotated.
- New logins rotate session IDs. At most 20 active sessions are retained per account; older sessions are revoked without deleting their records. Users can view/revoke their sessions and sign out every device. Password reset and MFA changes revoke sessions atomically with their account change.
- Session cookies remain HttpOnly, SameSite=Lax, path `/`, and Secure in production. Authenticated responses are private/no-store. Workspace roles continue to come from database membership checks.
- Auth mutations require an Origin and exact-origin validation; cross-site mutation checks remain enforced. Browser calls remain same-origin through `/api`; no wildcard CORS was introduced. Existing Google/Postmaster callback proxies and their redirect validation remain intact.
- Durable atomic rate buckets survive backend restarts and work across replicas. Login is limited to 10 attempts per address per 15 minutes. Signup/recovery/resend/MFA operations use five per subject per 15 minutes. Network limits are 60 requests/minute per auth operation in production (higher only in test/development). Buckets expire; no permanent lockout is created.
- Suspicious login failures, rejected authentication, throttling, account changes and email failures create account-security events without passwords, tokens or raw email/IP values in event metadata. Network/email rate identifiers are hashed.
- Auth JSON bodies are limited to 16 KiB. Compression remains rejected across request parsers. Forwarded headers are untrusted by default; an operator may configure verified proxy hops. A fixed hop count is not safe for an unverified topology or differing direct/proxied ingress paths.

## API and screens

| Method | API path | Purpose |
| --- | --- | --- |
| GET | `/api/auth/config` | Public, non-secret availability/policy flags |
| POST | `/api/auth/signup` | Restricted registration; neutral 201 response |
| POST | `/api/auth/login` | Password and optional required MFA/recovery code; cookie only |
| GET | `/api/auth/me` | Safe account summary; no password/MFA-secret fields |
| POST | `/api/auth/logout` | Revoke current session and clear cookie |
| POST | `/api/auth/forgot-password` | Neutral, throttled recovery request |
| POST | `/api/auth/resend-verification` | Neutral, throttled verification resend |
| POST | `/api/auth/reset-password` | Explicit single-use reset confirmation |
| POST | `/api/auth/verify-email` | Explicit single-use ownership confirmation |
| GET / DELETE | `/api/auth/sessions` / `/api/auth/sessions/:id` | View/revoke own sessions only |
| POST | `/api/auth/logout-all` | Revoke all devices |
| POST | `/api/auth/mfa/setup` | Reauthenticated pending enrollment |
| POST | `/api/auth/mfa/enable`, `/disable`, `/recover` | Confirm, disable, or replace recovery codes |

Frontend routes: `/auth/login`, `/auth/signup`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/verify-email`, and `/account/security`. Account security is also available in workspace settings and before creating a first workspace. Forms use accessible labels, validation, status/error feedback, password autocomplete and light/dark styling. Session/recovery-code panels adapt to desktop, tablet and mobile.

## Changed implementation files

| Area | Files |
| --- | --- |
| Backend auth | `backend/src/auth/auth.controller.ts`, `auth.service.ts`, `auth.guard.ts`, `crypto.ts`, `request-security.ts`, `transactional-email.ts` |
| Existing integration | `backend/src/saas.controller.ts`, `module.ts`, `main.ts`, `http-parsers.ts`; existing controllers keep importing the compatible `session`/`protectOrigin` exports |
| Database | `backend/prisma/schema.prisma`, `backend/prisma/migrations/20261115140000_auth_security/migration.sql` |
| Frontend | `frontend/components/auth/*`, the six new account/auth page files, `frontend/components/campaign-dashboard.tsx`, `frontend/app/auth.css`, `frontend/app/layout.tsx` |
| Dependency fixes | `backend/package.json`, `backend/package-lock.json` |
| Tests/tooling | `backend/test/auth-security.test.cjs`, `auth-integration.cjs`, `auth-fixtures.cjs`, `local-qa-only.cjs`, updated milestone API/browser login fixtures, `backend/scripts/test-auth-browser.cjs`, `apply-auth-local.cjs` |
| Configuration/docs | `backend/auth.env.example`, `.gitignore`, this document and `SECURITY-INVESTIGATION.md` |

The earlier security investigation's local API-origin validation, safe OAuth callback proxy, error handling and response-header changes were preserved. Its original checkpoint remains intact. A second checkpoint preserves the starting auth-related files at `.checkpoints/auth-7.5-20261115/`.

## Additive migration and preservation

Reviewed SQL adds eight `User` fields and six tables: `AuthSession`, `AuthToken`, `AuthRecoveryCode`, `AuthRateBucket`, `AuthMail`, `AuthSecurityEvent`, with indexes and restrictive user foreign keys. Existing user fields and encrypted credentials are not rewritten. There is no DROP, DELETE, TRUNCATE, reset, credential rotation or verification backfill.

The migration applied successfully through `prisma migrate deploy` in newly created, uniquely named **local QA schemas**. The helper rejects remote databases and verifies PostgreSQL remains at `D:\PostgreSQL\18\data`. Existing public user/workspace/membership/contact/campaign counts matched before and after the auth integration run. QA schemas and their records were retained.

Read-only application-database preflight confirmed 13 applied migrations, no failed migration, and only `20261115140000_auth_security` pending. Applying it locally was attempted after review, but the helper stopped **before database access** because `backend/.env` no longer matched the starting safety fingerprint. Its modification timestamp was `2026-11-15T13:31:15Z` (6:31 PM Pakistan time). `frontend/.env.local` still matched. No environment file was restored, overwritten or printed, and no local application-schema migration was applied. The configuration change's origin is not established. The owner replied that they were unsure and explicitly instructed us to leave migration pending. Both local application and Railway migrations remain pending at the owner's request; no further application attempt was made.

Railway was never migrated. Before applying this migration to any application database, privately review the current target/configuration, obtain a current backup, inspect migration status and SQL, and use `prisma migrate deploy`. Do not run `migrate reset`, `db push --force-reset`, `migrate dev` against production, or automatic failed-migration resolution. DDL may briefly lock the User table; plan the release accordingly. Until application migration is applied, the new auth code must not replace the running backend against that unmigrated schema.

## Local migration preparation outcome — November 15, 2026, 9:10–9:12 PM Pakistan time

The owner authorized local application migration only after positive target verification, additive SQL review and a tested backup, with an explicit instruction to stop if any safety check failed. **No application migration was applied.** No database writes, backup/restore operations, service restarts, environment edits or Railway connections were performed in this preparation run.

Read-only observations:

| Check | Observed result |
| --- | --- |
| Candidate ports | Loopback TCP 5431 and 5436 both refused connections; **5432 accepted**. PostgreSQL's `pg_isready` also reported 5432 accepting connections. |
| Configured target | Local loopback, database **email_saas**, public schema, port **5432**. No connection string or credentials were printed. |
| Server identity | SQL returned `email_saas`, loopback `127.0.0.1`, port 5432, PostgreSQL **18.6**, data directory **D:/PostgreSQL/18/data**, not in recovery. Cluster system identifier **7611277419541852576**. This identifies a local instance, not Railway. |
| Migration records returned | **13 completed, 0 failed**; all 13 recorded checksums matched the corresponding repository SQL bytes. Only `20261115140000_auth_security` is pending. These rows were returned before the later read-only transaction failed; a successful final Prisma status check remains pending. |
| Storage | Native drive check: C: **0 bytes free**, D: **116,545,822,720 bytes free**. Temp variables pointed to D:. `Get-Volume` was denied, so the native DriveInfo check was used. PostgreSQL binaries were found under `C:/Program Files/PostgreSQL/18/bin`; database files remain on D:. |
| Preflight blocker | Prisma **P2028** (transaction API error) occurred at the `pg_database_size(current_database())` step, after identity/history queries returned. The read-only transaction had a **15,000 ms** limit. Expiry is suspected; the detailed engine error was not retained, so no stronger diagnosis is claimed. Database size and active-session checks did not complete. |
| Backup / migration / new tests | No backup was created or restore-tested. No application migration, post-migration Prisma validation/status or new integration/regression run occurred. Earlier passing test results above remain historical results. |

The earlier preparation message described this as transaction expiry. The retained evidence proves P2028 at the database-size step with the configured transaction limit, rather than an independently confirmed cause. Per the owner's stop condition, no apply attempt followed. Server identity is positively identified, but **the overall preparation and backup gates have not passed**. Port 5432 differs from both candidate ports in the request; `.env` was left unchanged.

SQL review covers the entire new migration, SHA-256 `8f7abb8cc56da7f34d51c867b2190606b9e775c4287f1e8fc52a62aa44ec81f0`:

- Eight additive User columns and six new tables, ten indexes and five restrictive foreign keys; no destructive statements, existing-column type changes, credential changes or data backfills. Existing users, workspaces, memberships/roles, campaigns, password hashes and encrypted credential columns are not targeted for modification or removal. This is a SQL-level preservation review, not a post-migration data comparison.
- `ALTER TABLE User ADD COLUMN` takes an ACCESS EXCLUSIVE lock. Constant defaults (0, true, -1) avoid rewriting every existing row on PostgreSQL 18, but lock acquisition can still wait behind application transactions. Foreign-key creation also locks the referenced User table. Indexes are on new empty tables. Future apply must use bounded lock/statement waits and check active sessions rather than terminating them automatically. See [PostgreSQL ALTER TABLE](https://www.postgresql.org/docs/18/sql-altertable.html) and [constant defaults](https://www.postgresql.org/docs/18/ddl-alter.html).
- The added columns preserve old-schema CRUD compatibility, but the new backend requires the migration first. New auth code invalidates old stateless login cookies; accounts must sign in again. Existing accounts default to legacy, unverified status. RESTRICT foreign keys can prevent future user deletion once auth records reference an account; no users are deleted by this migration. Do not remove the new schema during an application rollback.

Required backup and recovery plan before a future apply (documented, **not yet executed or tested**):

1. Resolve the read-only preflight error with a bounded diagnostic; recheck current local identity, migration checksums, database size, D: capacity and active transactions. Investigate C: exhaustion separately without deleting system/PostgreSQL files. The historical `.env` fingerprint is not a current authorization gate: any revised apply helper must pin the privately reviewed current configuration and verified cluster/database identity, without changing `.env` or silently bypassing the old helper's checks.
2. Take a PostgreSQL 18 custom-format logical backup of the verified local `email_saas` into a unique, access-restricted, git-ignored D: backup directory. Include all database schemas, migration records, data, sequences and object metadata. Keep credentials out of command arguments, logs and the repository. Preserve the existing external configuration/key material in place; a database dump does not back it up. Record archive size/checksum and check the archive listing.
3. Restore that archive with `pg_restore --exit-on-error` into a **new uniquely named local recovery-test database**, never into or over `email_saas`. Confirm sufficient capacity and CREATE DATABASE privileges first. Compare table counts and deterministic row-content digests, including User password hashes, membership roles, workspace/campaign data and encrypted credential records, without printing any values. Validate sequences, migration history and schema objects. A dump listing alone is not a tested backup. Retain the recovery database/archive for inspection; do not drop customer databases or roles. See [PostgreSQL restore behavior](https://www.postgresql.org/docs/18/app-pgrestore.html).
4. Before apply, record fresh read-only counts/digests and configuration fingerprints. Apply only the reviewed pending migration to the same positively verified local database. Stop on any failure; do not reset, auto-resolve failed migrations, or retry blindly. Recheck all existing-data digests and default values afterward, then run Prisma validation/status and isolated authentication/regression tests with real sending disabled.
5. For an application regression, stop the affected new local application and roll back application code while retaining additive tables/data; old cookies may require fresh login. For migration/data failure, preserve the failed state and diagnose first. Recovery means restoring the validated archive into a **new local recovery database** and verifying it before any separately authorized connection switch. Do not overwrite the source, drop columns/tables, edit migration history or restore over existing customer records automatically. New writes after backup would need reconciliation; there is no claim of zero-loss recovery for such later writes.

Local diagnostic evidence: `.tmp/auth75-migration/preflight.json` and `review.json` (git-ignored, D:). No secrets or customer row contents are included. Further database operations are stopped pending resolution of the preflight blocker; Railway remains out of scope.

## Native backup and restore verification — November 15, 2026, 11:39–11:47 PM Pakistan time

**Outcome: backup/recovery rehearsal passed; no migration applied.** This run used PostgreSQL native tools rather than Prisma interactive transactions. The owner explicitly withheld migration approval for this run. Local migration is ready for a separately approved apply, subject to fresh identity/configuration/checksum/lock checks and backup freshness at that time. This is not production readiness or authorization to migrate Railway.

| Item | Actual result |
| --- | --- |
| Original identity | `email_saas`, local `127.0.0.1:5432`, PostgreSQL **18.6**, data directory **D:/PostgreSQL/18/data**, cluster identifier **7611277419541852576**, not in recovery |
| Native tools | Installed `C:/Program Files/PostgreSQL/18/bin/psql.exe`, `pg_dump.exe`, `pg_restore.exe`; each reports **18.6** |
| Space before work | D: **116,517,466,112 bytes free**, versus database size **1,064,949,439 bytes**. The backup gate required three times database size plus 5 GiB. D: had **115,810,205,696 bytes free** after cleanup. C: exhaustion remains an operational risk; no C: cleanup or configuration change was attempted. |
| Backup | `.checkpoints/auth75-native-1794767975259-0404f346e920/email_saas_before_auth75.dump`, **66,629,640 bytes**, custom format; successful `pg_dump` exit 0 (~27.8 seconds) |
| Backup SHA-256 | `5bcf8551435b4315127bb3e0291f3294efe931742be7fd22c81d4bbd77638bb4` |
| Archive check | `pg_restore --list` exit 0. Includes **5,362 table-data entries** and all application/retained QA schemas; 88 user schemas total (87 explicit schema entries plus the public schema in the target template). |
| Full restore | New collision-checked database `campaignos_auth75_restore_1794767975752_5ef778fbda71`, created from `template0` on the same verified local cluster. Full `pg_restore --exit-on-error`, no schema/table filters, exit 0 (~230.9 seconds). No `--clean`, source reset, or source overwrite. |
| Schema comparison | Canonical schema-only dump hashes match across original/restored databases. Comparison removes random psql restrict tokens and version comments and excludes ownership/ACL text; the actual full archive/restore retained ownership/ACL statements and completed without errors. |
| History comparison | All **13 completed migrations**, names, checksums and completion/rollback fields match. All historical SQL checksums match repository files. Only `20261115140000_auth_security` remains pending. |
| Record comparisons | **417** representative table counts match, including every public application table and User/Workspace/Campaign/migration tables in retained QA schemas. Additional whole-row digests match for User, Workspace, Membership, Invitation, Campaign, CampaignRevision, SmtpRelayConnection and GoogleEmailConnection. No row contents, password hashes or encrypted values were printed. |
| Original preservation | Original record digests and all 417 checked counts match again after cleanup; migration history remains unchanged. Public records include **4 users, 2 workspaces, 3 memberships, 2 invitations, 1 campaign and 1 campaign revision**. Credential-table counts were zero for SMTP/Gmail, so this rehearsal does not prove decryption of non-empty connector credentials; user password hashes were included in whole-row comparisons. |
| Cleanup | Only the positively identified temporary database was dropped, **after** all verification checks passed. Cleanup rechecked its generated name and cluster identity and required zero active sessions; no forced termination or source-database drop was used. Confirmed absent afterward. Archive and evidence retained. |
| Configuration/security | `backend/.env` fingerprint unchanged throughout. Credentials stayed in child-process environment variables, not arguments or logs. Backup directory has inheritance disabled with exactly two allow rules: current Windows account and SYSTEM. Child files inherit these restrictions; directory is git-ignored. Temp variables use D:. No Railway access, deployment, live email or migration. |

### P2028 investigation

The old preflight used **one Prisma interactive transaction** around several sequential inspection queries, with `timeout:15000`. Prisma's [v6 transaction documentation](https://www.prisma.io/docs/orm/v6/prisma-client/queries/transactions) defines this as the maximum duration of the whole transaction before cancellation/rollback; [P2028](https://docs.prisma.io/docs/orm/reference/error-reference) is a transaction API error, not a corruption diagnosis.

Native execution of the same database-size query succeeded in **24,090 ms**, exceeding that old 15-second total transaction budget even before counting the preceding queries. Client transaction expiry is therefore the **strongly supported explanation**, rather than a reason to assume corruption. The exact original engine message was not retained, so it cannot be proven retrospectively. Inspection of the old callback found each query awaited sequentially, no transaction client escaping the callback, and awaited disconnect in `finally` after the callback finished. Identity/history had already returned, so initial connection acquisition had succeeded; there is no retained evidence of a connection-pool acquisition failure or premature manual disconnect.

Server `transaction_timeout` and `idle_in_transaction_session_timeout` were both **0**, from defaults; no timeout entries were found in the parsed PostgreSQL configuration files. Native diagnostic sessions explicitly used a **120,000 ms client statement timeout** and 5,000 ms lock timeout; these were process/session options, not edits to server configuration or `.env`. Source inspections were read-only, independent `psql` operations, with no Prisma interactive transaction.

Reviewed **203 PostgreSQL log files / 288,502 bytes** without copying raw statements or credentials into the report. Logging collector was enabled, log timezone Asia/Karachi, statement logging `none`, duration logging disabled. For the relevant day the retained logs contained six error-severity lines, zero timeout markers and zero checked corruption markers; two error lines matched duplicate-key errors. The remaining lines were not fully attributed by the redacted classifier. No database-size statements were present in these logs. This limited log evidence cannot establish the precise earlier client failure or certify the absence of corruption. Successful full native export/restore and matching comparisons provide positive logical-recovery evidence; a physical checksum scan was not performed.

An initial read-only count collector mistakenly emitted generated SELECT text before its results; this caused a local JSON parser error after successful SQL execution. The collector was corrected to use `\gexec` without prematurely executing the generator query, then inspection passed. It did not change the original database. This tooling error is separate from P2028.

### Retained evidence and recovery limits

Tool: `backend/scripts/auth-native-backup.cjs` supports separate inspect/diagnostics/backup/restore/verify/cleanup stages and contains **no migration apply operation**. Syntax and whitespace checks passed. Protected evidence directory: `.checkpoints/auth75-native-1794767975259-0404f346e920/`, including `manifest.json`, archive listing, original/restored schema dumps, backup, and redacted log review. The manifest records timings, comparison results, unchanged configuration and source preservation; private record digests remain inside this protected directory.

The archive is a complete logical backup of **this database**, including retained QA schemas; it is not a cluster-level role/password, external `.env`/encryption-key, physical/WAL or point-in-time backup. Restoration reused existing roles on the same cluster. Application roles/memberships were included and matched. Preserve existing external keys/configuration separately; do not publish the archive. The recovery procedure is now tested: restore to a new local database, verify it, and only consider a connection switch with separate authorization. Never restore over `email_saas` automatically. New writes after this backup would require backup refresh/reconciliation before a later apply. The additive migration's locking/backward-compatibility review above still applies.

**Approval boundary:** stop here. Do not run `prisma migrate deploy` or any application migration until the owner separately approves the local apply. Keep Railway and production deployments out of scope.

## Approved local apply attempt — November 16, 2026

**Outcome: stopped before migration; migration NOT applied.** The owner explicitly approved the local apply, conditional on all critical safety checks passing, and required an immediate stop on failure. No additional approval was requested, no reset or migration-history repair was attempted, and the migration command was never invoked.

The new `backend/scripts/apply-auth-approved-local.cjs` helper uses native read-only preflight queries and pins the approved loopback database for any eventual Prisma subprocess. It leaves the earlier fingerprint-guarded helper intact. The new helper rejects unexpected datasource overrides, pins the exact reviewed SQL checksum and the successful backup-rehearsal configuration fingerprint, and uses process-only timeouts. It was invoked with **`--preflight` only**.

Checks completed before the stop:

- The current backend configuration fingerprint matched the successful backup rehearsal; `.env` was read without printing or editing it.
- Native SQL again identified local `email_saas`, `127.0.0.1:5432`, PostgreSQL **18.6**, `D:/PostgreSQL/18/data`, cluster **7611277419541852576**, not in recovery.
- The original **66,629,640-byte** custom-format backup was readable and matched its retained SHA-256. `pg_restore --list` succeeded again. The successful restore verification and temporary-database cleanup evidence remain present; the backup was not replaced.
- All **13 completed migration records** remained successful and their SQL checksums matched repository files. The exact pending list contained only **`20261115140000_auth_security`**. Its SQL still matched the reviewed checksum `8f7abb8cc56da7f34d51c867b2190606b9e775c4287f1e8fc52a62aa44ec81f0`; destructive-statement checks found none. Installed Prisma remained **6.19.3**.
- Native D: check reported **115,870,085,120 bytes free** before this attempt.

**Critical blocker:** a new native schema-only dump, captured from stdout, did not match the retained canonical schema hash from the backup rehearsal's file-based dump. This comparison excludes owner/ACL text and removes version comments and random restrict tokens. The fresh dump body and calculated hash were not retained by this initial helper version, so the exact differing objects or formatting cannot be determined from this run's evidence. This is a **comparison failure**, not a confirmed finding of database schema drift or corruption. Line endings, output encoding/format and actual schema changes must be distinguished in a later read-only diagnostic before considering another apply.

Per the owner's explicit safety condition, execution stopped at this check. Fresh record-count/digest comparisons, active-transaction checks, migration application, post-migration validation/status, new-field/table checks, builds, TypeScript checks and auth/regression tests were **not run in this attempt**. The earlier passing test results in this document remain historical and are not represented as post-migration results. Source inspection used read-only native sessions; no application-record writes or schema changes were issued by this attempt. No Railway access, deployment, live email, public-registration enablement, campaign sending, automation enablement, secret rotation or environment edits occurred.

Protected evidence: `.checkpoints/auth75-native-1794767975259-0404f346e920/approved-local-migration.json`. The helper records `preflightPassed` only after every gate passes and `migrationApplied` only after a successful deploy; this attempt records a blocker and `migrationApplied=false`. Resolve the schema comparison with read-only, retained original/fresh dump evidence before any subsequent application attempt; do not reset or silently alter the database to make hashes agree.

## Schema mismatch investigation — November 16, 2026

**Root cause confirmed:** the new apply helper compared PostgreSQL plain-schema output captured from **Windows stdout (CRLF)** with the backup rehearsal's **`--file` output (LF)**. Its hash calculation removed version comments and random psql restrict tokens but did **not** normalize line endings. The mismatch was introduced by this preflight implementation. Its earlier message, “Original schema changed since backup,” overstated what the failed comparison proved; the diagnostic now says to inspect a retained dump before concluding drift.

This investigation used the same installed PostgreSQL **18.6** `pg_dump`, `pg_restore`, and `psql` binaries. Source inspection remained read-only on local `email_saas`, `127.0.0.1:5432`, cluster **7611277419541852576**, data directory `D:/PostgreSQL/18/data`. No temporary database was needed: `pg_restore --schema-only` extracted the archive's SQL to a protected D: file without connecting to or executing SQL against a database.

### Reproduced comparison and exact differences

All captures used `--schema-only --no-owner --no-privileges`. The primary comparison explicitly used `PGCLIENTENCODING=UTF8` and `--file`, matching the original rehearsal. Separate UTF-8 stdout and default-client-encoding stdout captures reproduced the failed capture path.

| Capture | Bytes | LF-only lines | CRLF lines | Existing preflight hash after metadata removal |
| --- | ---: | ---: | ---: | --- |
| Retained original schema file | 11,489,697 | 305,665 | 0 | `64bcf1afeba008fc67c880f138f448e42a25b079af6ff4654990a65cf5f46bbd` |
| Fresh identical-settings schema file | 11,489,697 | 305,665 | 0 | Same as original |
| Schema extracted from custom archive | 11,489,697 | 305,665 | 0 | Same as original |
| Fresh stdout, including reproduced failed settings | 11,795,362 | 0 | 305,665 | `22c1c8e68b881198b3b3b158d7248f62c06b7000b553521819798e70fbddd632` |

The stdout byte increase is exactly **305,665 carriage returns**, one for every newline. Converting CRLF to LF and removing the same metadata makes **all five captures byte-for-byte equal**. Both explicit and default client-encoding captures reported `SET client_encoding = 'UTF8'`; encoding was not the cause. Fresh raw dumps also have different random `\restrict`/`\unrestrict` tokens, which were already excluded by the old calculation. No additional ordering, metadata or SQL-definition difference remains after those known non-schema differences are accounted for.

### Structural and Prisma comparisons

The retained original and fresh dump were split by named PostgreSQL TOC definition blocks and compared by object identity/type and complete SQL definition. Both contain **31,589 blocks**, with **zero added, missing or changed definitions**. The schema extracted directly from the checksum-verified custom archive also has the exact same canonical SQL as the original and current files, independently tying the current schema to the actual backup.

| Definition category | Matching blocks across original/current |
| --- | ---: |
| Explicit schema definitions | 87; public is supplied by the database template |
| Types, including enums | 814 |
| Tables, including all column/default definitions | 5,362 |
| Functions | 355 |
| Sequences | 59 |
| Sequence ownership / default blocks | 59 / 59 |
| Primary/other explicit constraints | 5,362 |
| Foreign-key constraints | 8,466 |
| Standalone indexes | 10,437 |
| User triggers | 529 |

An independent read-only catalog query retained the current tables, ordered columns/types/defaults/nullability, constraint definitions/validation, index definitions/readiness, enum labels/order, sequence definitions, user-trigger definitions/enabled status and function signatures/bodies. Inventory covers **55,417 columns**, **15,799 total indexes** including constraint indexes, **55,358 catalog constraints** including PostgreSQL 18's NOT NULL entries, and **5,333 enum labels**. Public alone contains 73 tables, 775 columns, 225 indexes, 778 catalog constraints, 68 enum labels, 1 sequence, 13 user triggers and 9 functions. These are current catalog inventory counts, not a claim that a historical catalog JSON existed; historical/current definition equality is established by the complete retained/extracted/current SQL comparisons above. Function and trigger bodies, column clauses, enum labels and sequence options are included in those matching definitions. There are **no observed semantic differences in the requested object categories**.

Migration history still exactly matches the backup: **13 completed, 0 failed**, all repository SQL checksums matching; only `20261115140000_auth_security` pending. Read-only Prisma **6.19.3** `migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --script --output ...` succeeded using a pinned local read-only connection. Its normalized SQL is **exactly the reviewed pending auth migration**, not merely a similar object list. Therefore there is **no additional Prisma-representable drift** relative to the checked-in datamodel. The expected six auth tables and eight User fields are absent until the pending migration runs; that expected difference is not unexplained drift. Prisma does not model every PostgreSQL function/trigger, so the broader native SQL comparisons remain necessary and passed.

### Preflight correction, evidence and readiness

`backend/scripts/apply-auth-approved-local.cjs` now uses the same explicit UTF-8 **`pg_dump --file` capture** as the successful rehearsal, reads that file for comparison, and records the dump path plus expected/actual hashes **before** rejecting a mismatch. The semantic gate was not removed or weakened. No migration SQL, checksum, `.env`, credential, database object or customer record was changed to obtain a passing result.

The corrected helper was run with **`--preflight` only** and passed: exact local identity, readable backup/checksum/archive listing, all historical checksums, sole intended pending migration, matching schema hash, all **417** backup representative counts, the **eight retained backup whole-row digests**, configuration fingerprint, free-space and concurrent-transaction checks. It also computed current row digests for all **72 existing application tables** for a future before/after comparison; historical whole-row digests were available for eight of those tables. The earlier blocked-attempt JSON was copied into the protected investigation directory before writing the new passing preflight evidence. No `--apply-reviewed-local`, migration deploy/status-changing command, application regression/write test, reset, Railway connection or deployment occurred.

Evidence directory, on D: with inherited backup-directory access restrictions:
`.checkpoints/auth75-native-1794767975259-0404f346e920/schema-investigation-1794773906385/`

- `report.json`: identities, versions, byte/line-ending/hash comparisons, object-block comparison, catalog inventory, history and unchanged-configuration result.
- `current-utf8-file.sql`, `current-utf8-stdout.sql`, `current-default-stdout.sql`, `archive-schema.sql`: retained comparison inputs; original remains in the parent directory.
- `current-catalog.json`: protected structural definitions; no application-row query or secret output.
- `live-to-current-model.sql`, `prisma-diff-result.json`: read-only Prisma diff and exact-pending-migration match.
- `blocked-apply-attempt.json`: preserved earlier failure evidence. Parent `approved-local-migration.json` now records the corrected passing read-only preflight and still records `migrationApplied=false`.

New investigation tooling: `backend/scripts/investigate-auth-schema.cjs` and its read-only catalog SQL. Syntax checks and `git diff --check` passed. No application builds or auth tests were needed for this diagnostic-only change; earlier product test results remain historical. Ownership/ACL text was excluded consistently by the schema-dump settings; this is not a new role/privilege audit or a physical corruption scan.

**Readiness:** the schema-mismatch blocker is resolved and the **local migration preflight is ready for separate approval**. Preserve the verified backup and rerun the safety gates immediately before any approved future apply. Stop here as requested; do not apply migrations in this investigation run. No database remediation is indicated by these results. C: free-space exhaustion and the separate production/security limitations remain operational concerns.

## Completed LOCAL migration — November 16, 2026, 1:25–1:39 AM Pakistan time

**Outcome: succeeded, with all final selected tests/checks passing.** The latest owner instruction authorized completing the local apply without another approval once non-semantic comparison issues and every genuine safety gate passed. Only `20261115140000_auth_security` was applied, using the installed `npx --no-install prisma migrate deploy` entry point from `D:/campaign-os/backend`. Offline/no-install settings retained Prisma **6.19.3**. No reset, db push, failed-migration resolution, customer-data deletion, schema force operation, Railway access or deployment occurred.

Before apply, native checks reconfirmed **PostgreSQL 18.6**, local **127.0.0.1:5432/email_saas**, public schema, data directory **D:/PostgreSQL/18/data**, cluster **7611277419541852576**, 13 successful migrations with matching checksums and exactly the intended pending auth migration. The exact reviewed SQL checksum matched. The **66,629,640-byte** archive remained readable, its SHA-256 unchanged and `pg_restore --list` passed; prior full isolated restore verification remained available. All 417 retained backup representative counts matched. Identical UTF-8 file capture reproduced the matching canonical schema hash; no structural mismatch was bypassed. No concurrent active transaction was found by the gate. Command-only connection options bounded lock wait to 5 seconds and statements to 120 seconds; `.env` and server configuration were not edited.

The migration completed at **1:25:55 AM Pakistan time**. Native history/checksums and `prisma migrate status` confirmed **14 completed migrations, no pending migration**; `prisma validate` succeeded. All six tables (`AuthMail`, `AuthRateBucket`, `AuthRecoveryCode`, `AuthSecurityEvent`, `AuthSession`, `AuthToken`) and all eight User fields exist. Existing accounts received the expected defaults: authVersion 0, legacyAccount true, emailVerifiedAt/MFA fields null, mfaLastStep -1. No existing account was automatically verified or enrolled into MFA.

Whole-row counts/digests of **all 72 pre-existing application tables** matched immediately before/after migration and again after every test. The User comparison excludes only the eight intentionally added columns; their default values were separately checked. Public data retained **4 users, 2 workspaces, 3 memberships, 2 invitations, 0 contacts, 1 campaign and 1 campaign revision**, along with all other application rows and credential columns. Public auth tables were empty immediately after migration and remained empty after QA tests, confirming the tests did not enroll application accounts or create public sessions/tokens. SMTP/Gmail connector tables were empty before/after, so this does not claim decryption validation for non-empty production connector credentials.

### Final post-migration results

| Check | Actual final result |
| --- | --- |
| Prisma migration status / validation | Passed; up to date, 14 migrations, schema valid |
| Live local schema vs current Prisma model | Read-only `migrate diff --exit-code`: **exit 0, empty schema diff** |
| Backend production build / explicit TypeScript check | Both passed |
| Frontend production build / explicit TypeScript check | Both passed; isolated `.next-auth75`, proxy pinned to local QA backend |
| Unit suite | **104 passed, 0 failed** |
| Auth HTTP/PostgreSQL integration | **11 passed, 0 failed** in the final run |
| Existing M1–8 + Google API regressions | **137 reported tests: 132 passed, 0 failed, 5 skipped** |
| Browser authentication | Passed at **1440/dark, 820/light, 390/dark**; signup/verification/login, MFA/recovery codes, sign-out-all and password recovery; no page errors, horizontal overflow or external browser requests |
| Final preservation | All existing application rows/digests unchanged; auth defaults correct; public auth tables empty; `.env` fingerprint unchanged; backup checksum unchanged |
| Source/artifact hygiene | `git diff --check` and changed CJS syntax checks passed; tracked frontend generated configuration restored byte-for-byte to its pre-build snapshot |

Tests used fresh retained **local QA schemas**, synthetic passwords/keys, memory-only email capture and mocked provider adapters. Public application registration/email/sending/automation settings were not enabled or altered. Process-only simulation flags exercise queue/automation policy inside isolated tests without live delivery. The five skipped 10,000-record cases cover verification, sending, analytics, automation and experimentation; this run does **not** certify those load cases or turn the older failed sending load test into a pass. The separate historical 25-case dashboard browser matrix was not rerun; the relevant auth browser flows and all seven API regression groups were run.

### Failures investigated and resolved without database repair

1. **Command launcher returned no output:** the first PowerShell-wrapped invocation reported exit 0 with empty output. A native read-only check established **13 completed migrations, zero unfinished auth migrations and zero auth tables**, proving no apply had occurred. The old helper prematurely labeled this as applied from the exit code; that flag was not reliable evidence. The launcher now invokes the installed npx Node entry directly, requires nonempty output and confirms successful 14-row history **before** setting `migrationApplied=true`. The actual cause of the shell's empty-output behavior was not conclusively established. The retry occurred only after proving no first migration change or partial record existed; no blind retry, reset or history repair was used. The direct npx execution and all subsequent history checks succeeded.
2. **Evidence-file permission failure:** all ten auth scenarios passed on the first suite run, but its parent failed while writing the legacy external `D:/campaign-os.logs/auth-7.5/integration.json` path (`EPERM`). The auth integration/browser scripts now accept `AUTH_QA_EVIDENCE_DIR`; the rerun used the protected workspace checkpoint directory on D:. This changes test evidence routing only.
3. **MFA replay fixture crossed a TOTP window:** the next run regenerated a code for the replay assertion, which could be a fresh valid code after a 30-second boundary. It received 201 where the fixture expected 401. The test now retains and resubmits the **exact enrollment code**, correctly checking replay rejection across boundaries. Production MFA validation was not changed. The final auth run passed all 11 tests, including this replay check, password-reset MFA enforcement, one-use recovery codes and recovery during MFA-key unavailability.

Earlier failed suite logs are retained rather than marked passed. Final selected runs passed after the two test-harness corrections. No product auth behavior, password policy or security control was weakened to obtain passing results.

### Evidence, limits and current release state

Protected D: evidence:

- `.checkpoints/auth75-native-1794767975259-0404f346e920/approved-local-migration.json`: native identity, before/after row comparisons, 14 successful checksummed migrations, auth object/default checks and final post-test preservation.
- Same parent: `migrate-deploy.txt`, `migrate-status.txt`, `prisma-validate.txt`, retained preflight SQL and original verified archive/restore evidence.
- `post-migration-1794774437931/`: `results.json`, `final-results.json`, both build/typecheck logs, unit suite, initial and retry auth logs, `auth-integration-retry-3.txt`, `api-regressions.txt`, `browser-auth.txt`, `integration.json`, `browser.json`, `final-diff-result.json` and `post-migration-diff.sql` (no DDL).
- `wrapper-noop-attempt.json` / `wrapper-noop-output.txt` retain the initial launcher failure. Interpret the old applied flag using the native recheck described above, not in isolation.

Final read-only checks completed at **1:39 AM Pakistan time**. D: had **115,662,393,344 bytes free**. Configurable temp/cache/build/log/browser output stayed on D:, with final evidence inside the writable protected workspace. The original backup was preserved without modification. No actual password/token/key values were printed or persisted as test evidence. Local QA schemas were retained; no customer or test schema was reset or removed in this run.

**Local database migration has no remaining blocker.** Real transactional delivery/domain verification, production MFA-key provisioning/recovery, trusted proxy deployment configuration and Railway migration/release remain separate manual work. Existing backend dependency findings (24, including 8 high at the last audit), C: exhaustion, the Vercel API routing defect and unresolved Google warning still limit production readiness. No production clearance, live provider validation, deployment or permission for a Railway migration is implied by this local success.

## Configuration and deployment checklist

`backend/auth.env.example` is documentation only; merge selected settings manually and never replace `.env` with it.

| Variable | Required policy / default |
| --- | --- |
| Existing `DATABASE_URL` | Keep local/Railway separate; do not copy QA URLs to production |
| Existing `JWT_SECRET` | Preserve current strong secret; startup still requires ≥32 characters |
| `APP_ORIGIN` | Exact HTTPS frontend origin in production, no path/query/credentials |
| `AUTH_REGISTRATION_MODE` | `closed` by default; optional `allowlist` or explicitly reviewed `open` |
| `AUTH_REGISTRATION_EMAILS` | Private comma-separated allowed addresses for allowlist mode |
| `AUTH_SECURITY_REVIEW_APPROVED` | Defaults false; production open mode requires explicit true after real review |
| `AUTH_EMAIL_MODE` | `off` default; `resend` only after manual setup; `capture` only non-production |
| `AUTH_EMAIL_DELIVERY_ENABLED` | Must explicitly be true for live transactional email; unchanged/off here |
| `AUTH_EMAIL_API_KEY`, `AUTH_EMAIL_FROM` | Backend-only platform provider key and verified sender address |
| `AUTH_EMAIL_CAPTURE_ENABLED` | Explicit local-test opt-in; cannot enable production capture |
| `AUTH_MFA_KEYS`, `AUTH_MFA_ACTIVE_KEY_ID` | Dedicated JSON map of key IDs to random 32-byte base64 keys and active ID; keep prior IDs for decryption |
| `AUTH_TRUST_PROXY_HOPS` | Default 0; allowed 0–2 only after verifying actual trusted ingress topology |
| Frontend `API_PROXY_ORIGIN` | Server-only Railway HTTPS origin, **without `/api`**, available at Vercel build and callback runtime |

1. **Keep the Google warning unresolved and registration closed.** Obtain Search Console Security Issues sample URLs, review actual deployment history/access and correct the production routing problem independently.
2. Privately review the changed local configuration and deployment target. Review the additive SQL, backup and pending migrations. Apply only to the intended database after review; do not reset or copy production data into tests.
3. Provision the platform Resend account/key and verified sender domain with appropriate SPF/DKIM/domain ownership. Configure backend-only secrets, bounded provider quotas and delivery monitoring. Actual API delivery/domain verification requires an authorized manual test later; none occurred here.
4. Provision dedicated MFA keys through backend secret management, with restricted access and protected backups. Verify decryption/recovery procedures before offering enrollment. Do not reuse SMTP keys, publish keys to the frontend, remove retained key IDs, or rotate existing secrets automatically.
5. Railway: review the production environment, `NODE_ENV=production`, exact APP_ORIGIN, proxy topology and feature switches. Keep campaign sending, probing, automations and experiments disabled. Apply the reviewed migration before releasing code that requires its tables.
6. Vercel: verify project root/build commit and set `API_PROXY_ORIGIN=https://email-campaign-production-0b690c2e.up.railway.app` in the appropriate scope. Build a new deployment only when separately authorized; an old build is not updated by editing environment settings alone. Preserve both OAuth callback routes.
7. Google: exact callbacks remain the frontend `/api/integrations/google/callback` and `/api/integrations/postmaster/callback`; review authorized origins, callback allowlists and required consent/scopes. No Google console settings or live grants were changed.
8. After an authorized deployment, check frontend-proxied health, unauthenticated session rejection, closed signup, headers, secure cookies, revocation and provider readiness using safe diagnostics. Existing users must sign in again. Do not submit a Google review until the actual flagged content/root cause has been addressed and evidence is ready.

## Earlier implementation validation — November 15, 2026

| Check | Result |
| --- | --- |
| Prisma | Schema valid; client generated successfully at **6.19.3**; no Prisma upgrade |
| Backend build | Passed |
| Frontend production build | Passed, including all new pages and existing callback routes; isolated `.next-auth75` output |
| Unit suite | **104 passed, 0 failed** |
| New auth integration | **11 passed, 0 failed**, including replay/expiry, concurrent reset, MFA-key-outage recovery, origin/size controls, legacy access and tenant/session isolation |
| Existing API regressions | M1–4 and M6 groups passed in the initial run; targeted M5/Google/M7/M8 rerun: **75 passed, 0 failed, 3 large cases skipped** |
| Real browser auth flows | Passed at **1440/dark, 820/light, 390/dark**: signup → captured verification → login → MFA/recovery codes → sign-out-all → password recovery; no page errors, overflow or external browser requests |
| TypeScript/final diff | Frontend and backend explicit TypeScript checks passed; Prisma validation passed again; `git diff --check` passed after generated-file cleanup |
| Live provider / production | Not tested with credentials and not deployed; Safe Browsing clearance not verified |

The initial regression run had **117 reported tests: 93 passed, 24 failed**. Most failures cascaded from an inherited platform sending suspension in isolated fixtures; M8 also required C: free space despite PostgreSQL/temp being on D:. Fixture-only corrections require an explicit QA simulation setting, never modify `.env`, and do not enable real adapters. The failures were retained in evidence and the affected non-load groups passed on rerun.

A Node name filter failed to exclude nested load tests. Consequently, three **isolated QA** 10,000-record cases actually ran and passed: cached analytics aggregation (~134.8 seconds), automation durability (~262.9 seconds), and synthetic verification (~224.1 seconds). The initial 10,000-recipient sending case failed behind the inherited suspension; it was **not** subsequently marked passed. The M8 large assignment case did not run initially because its storage precondition failed. Explicit skip flags now exclude those large cases in the scoped rerun. They are not counted as current load-test passes. The unrelated generated M7 load artifact was preserved in investigation logs and its tracked source artifact restored.

Browser testing first found a real password-label ambiguity, which was corrected. A subsequent harness initialization error accessed the document too early; it was corrected, then all three full browser flows passed. Existing browser login fixtures were updated for default-login behavior; the separate full 25-case historical dashboard browser matrix was not rerun. The existing broad API/logic regressions and the new real authentication browser paths were run instead.

Evidence: `D:\campaign-os.logs\auth-7.5\` contains unit, auth integration, initial/targeted regression and browser logs; `integration.json`, `browser.json`, `regression-summary.json`, and `dependency-audit.json`. Synthetic credentials/tokens are used only inside test processes; no real customer credentials are used. Old and new QA schemas are retained rather than deleted.

## Remaining risks and limitations

- **Production is not certified ready.** Google Safe Browsing's specific cause and flagged URLs remain unavailable. Anonymous checks at `2026-11-15T15:29:11Z` again returned Vercel `/api/health` and `/api/auth/me` **404**, versus Railway **200** and **401** respectively. This confirms the routing symptom, not its precise deployment cause or the cause of Google's warning. No signup POST or credentials were submitted. Evidence: `public-routing.json`. Cloud build/environment/access records and actual deployed versions are not attested.
- Three compatible transitive fixes were applied: body-parser **1.20.9**, qs **6.16.1**, picomatch **4.0.4** (scoped to existing major versions). The backend audit fell from **27 findings / 10 high** to **24 findings / 8 high** (11 moderate, 5 low, no critical). Nest/multer, Prisma-tooling and other findings remain. Do not blindly apply suggested major upgrades or ExcelJS downgrades. Prisma/client remain 6.19.3. The request decompression workaround remains enabled.
- The local application migration is completed and verified as documented above. Railway migration and production key/email configuration remain pending separate review. Provider delivery, production TLS/proxy/cookie topology, distributed production load and key backup recovery have not been validated live.
- No external compromised-password service, phishing-resistant passkeys, verified manual-support recovery process, complete nonce-based script CSP, or automatic auth-record retention deletion was added. A policy for retaining expired session/rate/mail/audit records needs owner review; records are retained to honor data-preservation constraints.
- Default untrusted proxy headers can group clients behind the Railway/Vercel ingress under one network throttle. Correct trusted ingress configuration is a release requirement; do not increase trust or disable throttling blindly.
- C: remained **0 bytes free**; D: had about **117 GB free** at the native check. Configurable temp/cache/log/build/browser paths use D:. Windows runner setup can still fail with error 112 before a command starts; this is outside process TEMP configuration. No system/PostgreSQL files were moved, deleted or reset.

References: [OWASP password recovery guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html), [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238), [Resend HTTPS API](https://resend.com/docs/api-reference/emails/send-email).

## Production release checklist

Prepared **November 16, 2026** from the implemented source, all 14 migration files, fresh npm audits and anonymous public GETs. **This is a future release plan, not permission to execute it.** No cloud environment/console access was available, so actual Railway/Vercel secret values, database history, deployment commit and provider verification remain **unverified**. Local `.env` presence is not evidence of cloud configuration.

| Area | Ready | Blocked / owner action |
| --- | --- | --- |
| Local implementation | Auth flows, local schema/migration, preservation checks, builds/types and final tests passed | Reproduce release build/tests in the target Linux/runtime environment; five large load cases remain unvalidated in this run |
| Transactional email | **Resend HTTPS adapter is implemented**, plus a non-production memory sink | Provision sender/key/domain, fix retry semantics, review queued jobs, then separately authorize a controlled live-delivery test |
| Frontend routing | Relative `/api` client, validated rewrite origin and callback proxy exist locally | Current deployed rewrite resolves privately; configure the public backend origin and deploy a reviewed new build later |
| Dependencies | Frontend fresh audit: 0 findings; prior body-parser/qs/picomatch fixes retained | Backend fresh audit: **24 findings: 8 high, 11 moderate, 5 low, 0 critical**; remediation below |
| Railway migration | PostgreSQL SQL reviewed; all 14 ran successfully locally on 18.6 | Actual production server/version/history/data, backup/restore, ownership and locks must be checked privately before separately approved migration |
| Production security | Restricted registration, revocable sessions and MFA implemented locally | Proxy/cookie topology, sender delivery, MFA keys/recovery, WAF limits and actual deployed controls not attested; Google warning unresolved |

### Implemented adapter and missing configuration

`backend/src/auth/transactional-email.ts` directly calls **POST `https://api.resend.com/emails`** with Bearer authentication and JSON `from`, `to`, `subject`, `text`. It is a real Resend integration through native `fetch`, not an SMTP-only placeholder and not dependent on installing a Resend SDK. Auth email has **no SMTP fallback** and does not use customer Gmail/relay credentials. The other backend SMTP/Gmail adapters serve campaigns, not account recovery.

`mode()` enables Resend only when **all** of the following hold: mode `resend`, delivery enabled exactly `true`, nonempty API key, a valid bare sender address, and valid `APP_ORIGIN`. Otherwise it falls back to **off**. Capture additionally requires non-production mode and explicit capture enablement; it is memory-only. Merely adding `RESEND_API_KEY`, `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD` or `NEXT_PUBLIC_API_URL` does not configure this auth adapter.

**Confirmed local-file gaps:** all 11 inspected `AUTH_*` variables in the backend table below are absent from `backend/.env`; `frontend/.env.local` lacks `API_PROXY_ORIGIN` and contains an unused `NEXT_PUBLIC_API_URL`. Existing backend NODE_ENV/DATABASE_URL/JWT_SECRET/APP_ORIGIN/PORT are nonempty, but values were not displayed. Thus local account mail defaults off and MFA setup has no dedicated key ring outside the explicit QA process settings. **Production gaps cannot be inferred from these local files**; the owner must check every cloud setting below privately. No file was modified to fill them.

### Exact environment contract

Every backend row belongs to the **Railway backend service**, not Vercel. Boolean comparisons require lowercase strings `true`/`false`. Secrets stay in backend secret management and must never use `NEXT_PUBLIC_*` names. “Hold” means the setting to retain before a separately authorized live rollout, not a change made here.

| Railway name | Purpose / exact format | Release policy |
| --- | --- | --- |
| `NODE_ENV` | String `production`; controls Secure cookies and prohibits capture | Required; never copy QA's `test` value |
| `DATABASE_URL` | Existing production PostgreSQL connection URI, URL-encoded credentials, intended database/schema; preserve privately | Railway database reference within the appropriate environment; do not copy localhost/email_saas credentials or assume the Railway database has the same name |
| `JWT_SECRET` | Existing stable strong signing secret, **at least 32 characters**; startup enforces length | Preserve across replicas; do not rotate during this release or put in Vercel |
| `APP_ORIGIN` | Exact frontend HTTPS origin, currently `https://email-campaign-five.vercel.app`; no credentials/path/query/fragment | Must match browser Origin, link host and OAuth callback origin; a later custom-domain switch requires coordinated review |
| `PORT` | Positive numeric port supplied by Railway | Use platform injection; app binds `0.0.0.0`; do not hardcode a local port |
| `AUTH_REGISTRATION_MODE` | `closed`, `allowlist` or `open`; default closed | **Hold `closed`**. No production signup enablement is authorized |
| `AUTH_SECURITY_REVIEW_APPROVED` | Boolean string; additional gate for production `open` | **Hold `false`**; this flag is not evidence of actual security review |
| `AUTH_REGISTRATION_EMAILS` | Comma-separated email addresses, normalized lowercase; used only by allowlist mode | Empty while closed; do not introduce an allowlist/open mode during this task |
| `AUTH_EMAIL_MODE` | `off`, `resend`, or non-production-only `capture` | **Hold `off`** until an approved controlled email rollout; later `resend` |
| `AUTH_EMAIL_DELIVERY_ENABLED` | Boolean string, independent live-delivery gate | **Hold `false`**; later true only under the authorized live-mail step |
| `AUTH_EMAIL_API_KEY` | Nonempty, valid **Resend sending API key**, preferably least-privilege/domain-scoped | Missing in local file; owner provisions privately in Railway. Code does not read `RESEND_API_KEY` |
| `AUTH_EMAIL_FROM` | **Bare email address** at the verified owned sending domain, e.g. `no-reply@auth.example.com` | Example only; choose an actual owned domain. `CampaignOS <address>` is rejected by the implemented validator |
| `AUTH_EMAIL_CAPTURE_ENABLED` | Boolean string enabling memory sink only outside production | Explicit **false** in production; no production capture endpoint exists |
| `AUTH_MFA_KEYS` | JSON object mapping IDs to **standard base64 strings decoding to 32 random bytes**; shape `{"v1":"<32-byte-base64-key>"}` | Owner provisions dedicated AES-256-GCM material privately; placeholder is not a usable key. Retain all IDs needed by existing ciphertext |
| `AUTH_MFA_ACTIVE_KEY_ID` | ID present in that map, **1–40** characters from `[A-Za-z0-9_-]` | Must identify a valid 32-byte key; preserve old keys. No automatic rotation |
| `AUTH_TRUST_PROXY_HOPS` | Integer string **0, 1 or 2**; 0 means no forwarded-header trust | Default 0 is safe from spoofed headers but may group clients. Determine a verified ingress policy before changing it; never blindly set 2 |

| Vercel / build name | Purpose / format | Required action |
| --- | --- | --- |
| `API_PROXY_ORIGIN` | Server-only public backend HTTPS origin: **`https://email-campaign-production-0b690c2e.up.railway.app`** | Set in the correct project's **Production** scope for build and callback runtime. No `/api`, internal hostname, localhost, database URI or credentials |
| `NODE_ENV` | Normal Next production build/runtime mode | Use the platform's production behavior; never force `development` to relax checks |
| `VERCEL` | Platform-injected marker consumed by origin validation | Leave platform-managed; it must not be unset to permit loopback fallback |
| `NEXT_DIST_DIR` | Optional build-output directory, defaults `.next` | Normally unset on Vercel. Do not deploy the local `.next-auth75` override |
| `NEXT_PUBLIC_API_URL` | **Not consumed** by the relative API helper or validated rewrite | It does not fix routing; do not add any secret to it. No public API URL variable is required |

The API origin is read while evaluating `next.config.ts`; editing a dashboard variable alone does not modify an existing immutable deployment. Preview scope must use its own approved staging backend/origin rather than silently sharing production auth. No backend secret belongs in Vercel. [Vercel environment configuration](https://vercel.com/docs/environment-variables).

Preserve existing backend feature secrets without displaying or rotating them: `SMTP_CREDENTIAL_KEYS` (versioned 32-byte base64 JSON ring) / `SMTP_ACTIVE_KEY_ID` encrypt campaign SMTP, Gmail and Postmaster credentials; `UNSUBSCRIBE_SIGNING_KEY` and `TRACKING_SIGNING_KEY` are 32-byte base64 signing keys; existing `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI`, `POSTMASTER_OAUTH_CLIENT_ID`, `POSTMASTER_OAUTH_CLIENT_SECRET`, `POSTMASTER_OAUTH_REDIRECT_URI` remain Railway-only configuration for those optional integrations. Callback URIs, if those features are retained, must be the exact frontend `/api/integrations/google/callback` and `/api/integrations/postmaster/callback` HTTPS URLs. These do **not** replace the dedicated auth-email or auth-MFA configuration.

For an auth-only rollout, explicitly retain these **Railway** feature holds: `ENABLE_CAMPAIGN_SENDING=false`, `GOOGLE_GMAIL_SENDING_ENABLED=false`, `GOOGLE_GMAIL_TEST_MODE=true`, **`VERIFY_SMTP_ENABLED=false`**, `AUTOMATION_ENGINE_ENABLED=false`, `EXPERIMENT_ENGINE_ENABLED=false`, `ENABLE_ENGAGEMENT_TRACKING=false`, `ENABLE_POSTMASTER=false`, `ANALYTICS_DNS_RECHECK_ENABLED=false`, and `CAMPAIGN_SENDING_SUSPENDED=true`. `VERIFY_SMTP_ENABLED` is the actual probe gate in source; the similarly named test-era `ENABLE_SMTP_PROBING`/`SMTP_PROBING_ENABLED` are not that gate. Set `ANALYTICS_AUTOMATIC_ENABLED=false` during the release window until existing retention policy is reviewed: its default-on worker can delete expired tracking links/events. Sending polling starts unconditionally, so review existing jobs and suspension state; a false external-send switch alone does not stop every local queue/maintenance action. Do not copy `CAMPAIGNOS_QA_SIMULATION`, `AUTH_QA_EVIDENCE_DIR`, local engine binary overrides or synthetic test keys into production.

### Current Vercel 404: precise diagnosis and fix

Anonymous GETs at **November 16, 2026, 11:55 AM Pakistan time** produced:

| Route | Vercel frontend | Direct public Railway API |
| --- | --- | --- |
| `/` | 200 | Not probed |
| `/auth/login` | 404, `x-matched-path: /404` | Not applicable |
| `/api/health` | **404, `x-vercel-error: DNS_HOSTNAME_RESOLVED_PRIVATE`** | 200, health |
| `/api/auth/me` | Same Vercel error | 401, unauthenticated |
| `/api/auth/config` | Same Vercel error | 404, Nest JSON route-not-found |

Vercel documents this error as an **external rewrite trying to connect to a private IP**. This is a confirmed rewrite-destination/network classification, not a Nest route error, database problem or browser CORS diagnosis. The exact configured destination is still unknown without dashboard/build-log access: an old loopback fallback or a Railway internal API hostname are plausible causes, not proven values. Direct public Railway health succeeds; `/auth/login` and `/api/auth/config` being absent also show the new auth routes are not exposed by the currently observed deployments. Expected local security headers were absent in these frontend samples, consistent with older configuration; deployed commit/version still needs owner verification. [Vercel error definition](https://vercel.com/docs/errors/dns_hostname_resolved_private).

**Precise owner fix, for a later authorized release:** select the Vercel project/production alias serving this hostname, verify repository/branch/commit, **Root Directory `frontend`**, Next.js framework and the actual executed `next.config.ts`. Set Production `API_PROXY_ORIGIN` to the public HTTPS Railway API origin above. The intended rewrite is `/api/:path*` → that origin + `/api/:path*`. Audit dashboard redirects/rewrites, any output-directory override and build output for stale loopback/private targets; no `vercel.json`/`railway.json` override was found in this checkout. Include the reviewed validated origin/callback changes in a new build; keep both explicit OAuth callback routes. Do not disable Vercel's private-address protection, add wildcard CORS, publish database ports, or point Vercel at `*.railway.internal`. After separately authorized backend migration/release, verify proxied health 200, session 401, auth config 200 with registration closed and login page 200. The cloud setting/build changes are recommendations only; none were made here.

### High-severity dependency remediation before release

Fresh official-registry audit: **backend 8 high / 11 moderate / 5 low / 0 critical (24 affected-package findings); frontend 0**. The eight high package rows are `@nestjs/cli`, `@nestjs/platform-express`, `@prisma/config`, `deepmerge-ts`, `glob`, `multer`, `prisma`, `tmp`; these include inherited chains, not eight independent exploits. No install, audit-fix or dependency change was made in this readiness review.

| Root issue / locked chain | Required fix path / reachability |
| --- | --- |
| **multer 2.0.2 → @nestjs/platform-express 10.4.22** | Published high DoS advisories extend through `<2.5.0`; target **2.5.0 or a newer verified patched compatible 2.x**. Platform-express currently pins 2.0.2. Evaluate a **scoped override** and multipart-negative regression tests, or a coordinated supported Nest upgrade. No Multer interceptor/upload route was found in `src`, so direct exploit reachability is unproven, but the runtime dependency remains vulnerable. [Latest advisory/patch](https://github.com/advisories/GHSA-q7qp-rjg7-q26m) |
| **deepmerge-ts 7.1.5 → @prisma/config 6.19.3 → prisma 6.19.3** | Stack exhaustion on recursive input; patched **8.0.0**. Select a maintainer backport or explicitly reviewed, API-tested scoped override. **Do not automatically upgrade Prisma/client** or force a major library override. Lock metadata does not mark these nodes dev-only; verify the actual pruned artifact and migration-job dependencies. No user-controlled recursive Prisma configuration was found, but build/migration exposure remains. [Advisory](https://github.com/advisories/GHSA-ggr8-5vv4-36mx) |
| **glob 10.4.5 → @nestjs/cli 10.4.9** | CLI `-c/--cmd` command injection; **10.5.0** fixes that high advisory on the same major (11.1.0 on major 11). Other moderate glob/minimatch advisories remain and need independent resolution. Build/dev path, not a demonstrated API attack. Do not run glob CLI command mode over untrusted checkout/file names. [Advisory](https://github.com/advisories/GHSA-5j98-mcp5-4vw2) |
| **tmp 0.0.33 → external-editor/inquirer → Nest CLI** | Path traversal; patched **0.2.6**. Upgrade the compatible parent chain or test a carefully scoped override; do not blanket override legacy consumers across majors. Build/dev threat depends on attacker-influenced prefix/postfix/dir inputs. [Advisory](https://github.com/advisories/GHSA-ph9p-34f9-6g65) |

Npm suggests Nest 12.x for some parent-chain fixes, but that is a **major migration, not an automatic release step**. Track a small reviewed remediation change, regenerate lock intentionally, run clean locked installs, builds/types, auth/API security regressions and a fresh audit of both build and pruned runtime artifacts. Verify the resulting installed transitive versions, not just top-level declarations. Preserve Prisma/client 6.19.3 unless separately approved; if a compatible high fix cannot be established, record the exact blocker and reachability rather than calling the release patched. Moderate Nest SSE injection and the rest of the 24 findings still require triage. Do not accept npm's suggested ExcelJS downgrade blindly. Earlier body-parser 1.20.9, qs 6.16.1 and picomatch 4.0.4 fixes and `inflate:false` remain; they do not fix these other chains.

### Review of every migration for Railway PostgreSQL

Reviewed **14 SQL files / 2,368 lines**. No Railway-specific SQL syntax or Windows filesystem dependency was found. All succeeded locally on PostgreSQL 18.6, but actual Railway version/history/ownership/data were **not queried**. PostgreSQL JSONB, partial indexes, PL/pgSQL, triggers and advisory locks are used. `gen_random_uuid()` is a core function from PostgreSQL 13 onward; require a **supported** PostgreSQL release with that function (13 is a feature floor, not a recommended/EOL production target). Do not assume extension privileges or add extensions automatically. [PostgreSQL UUID functions](https://www.postgresql.org/docs/13/functions-uuid.html).

| Migration | Production compatibility / data and lock review |
| --- | --- |
| `20261110084155_initial_saas` | PostgreSQL enums, 20 tables, unique indexes/FKs. Requires a genuinely empty matching baseline; never replay over existing objects. Existing duplicate/orphan rows complicate any manual baseline. |
| `20261110123000_contacts_audience` | Five new tables and consent/tag/import relations; composite FKs/indexes need expected parent keys and owner permissions. |
| `20261110140000_import_progress` | **Backfills** import progress/workspace ownership, sets NOT NULL, replaces an FK and creates indexes. Orphan errors/null ownership can fail; not a pure metadata-only addition. |
| `20261110150000_verification_engine` | Five tables and `VerificationStatus` enum additions. Enum values are not idempotent; preserve exact migration history/statement boundaries. |
| `20261110163000_campaign_builder` | Six tables and `CampaignStatus` enum additions; unique/tenant constraints must match expected state. Ordinary index creation can block writes. |
| `20261110183000_campaign_authorship` | Adds nullable ownership fields, **backfills** from revision actors and adds User FKs. Invalid legacy actor references can fail; no invented owner or row deletion. |
| `20261111010000_delivery_infrastructure` | Ten tables; **replaces delivery FK**, relaxes contact nullability and backfills tenant references. Preserves delivery history by changed delete semantics; validates existing references. |
| `20261111020000_delivery_queue_guards` | Two ordinary partial indexes and tenant CHECK constraints. Existing tenant violations fail validation; indexes/scans can hold locks on populated recipient/event tables. |
| `20261111170000_google_integration` | Five tables and nullable sender-domain association. Existing credential ciphertext is not rotated; owner/constraint/index expectations apply. |
| `20261111190000_deliverability_intelligence` | Eleven tables, two enums, indexes and PL/pgSQL dirty-projection triggers on existing delivery tables. Requires function/trigger privileges and controlled search_path; triggers affect later writes. |
| `20261112010000_marketing_automation` | Explicit transaction; six tables; **drops/replaces dispatch uniqueness index**, adds partial indexes and event/immutability triggers using UUID generation. Review real dispatch scopes and trigger side effects; not globally “add-only.” |
| `20261112013000_automation_utc_defaults` | Explicit transaction; changes defaults to UTC, adds retry fields/index and **replaces a function**. Existing timestamps are not rewritten; session timezone/search_path and trigger behavior need rehearsal. |
| `20261113010000_audience_experiments` | Explicit transaction; four tables, constraints and immutable-evidence/suppression-sync triggers; **backfills Contact.suppressed**. Data updates may lock rows; old records and trigger semantics must be checked. |
| `20261115140000_auth_security` | Eight User columns, six tables, ten indexes, five RESTRICT User FKs. No existing-column rewrite/backfill/drop; constant defaults preserve legacy users. ALTER User takes a strong lock; later user deletion may be restricted once auth rows exist. |

The **auth migration is additive; the entire historical chain is not purely additive**. There are no top-level customer-row DELETE/TRUNCATE/table-drop statements, but there are real backfills, constraint drops/replacements, an index drop/replacement and function changes. Existing CASCADE/SET NULL actions and immutable triggers affect future deletes; none should be changed to force a migration through. The deploy role must own/alter relevant objects and create schema tables/types/functions/triggers/indexes; the runtime role should not grant untrusted users schema creation. Ordinary indexes are not concurrent and some files have no explicit transaction, so failure may leave partial schema state. Never rerun raw SQL, auto-mark failed migrations applied, or replay all 14 on a populated Railway database.

Before any production apply, privately verify its exact environment/service/database/schema, supported server version, UUID/PLpgSQL availability, ownership/permissions and **every** `_prisma_migrations` checksum/finished state. If a populated database lacks accurate migration history or has drift, stop for a reviewed baseline/remediation plan and production-snapshot rehearsal. If history matches the expected first 13 and only auth is pending, review/apply **only that pending range** through Prisma. The local backup is not a Railway production backup: obtain and restore-test a fresh production backup with authorized operator access first. Rehearse existing records, pending queues, large-table locks and failure recovery on an isolated restored database. Keep schema on application rollback; no destructive down migration or source overwrite. Railway's [pre-deploy phase](https://docs.railway.com/deployments/pre-deploy-command) can run a reviewed one-shot migration with private network/env access before the new API starts; configure/execute it only under a separately approved release, not as an unreviewed change here.

### Remaining auth, mail and deployment risks

- **Cookie/origin topology:** cookie is `saas_session`, HttpOnly, Secure only under NODE_ENV=production, SameSite=Lax, Path=/, no Domain; 8-hour lifetime and 20-session cap are code constants. Browser traffic should remain same-origin at Vercel `/api`, with Set-Cookie/Cookie preserved by the rewrite. Verify actual secure host-only cookie, no-store on auth/session responses, exact Origin checks, logout/reset/all-session revocation and expiry on a controlled account after release. There is **no enabled CORS policy**; same-origin proxying does not require one. Direct credentialed cross-origin browser calls are unsupported. Do not change SameSite to None, remove Secure/Origin checks or add wildcard credentialed CORS to fix a DNS rewrite error.
- **Client IP trust:** default hop count 0 can put all customers in a shared 60/minute network bucket; the subject limits remain separate. Blind hop count 2 can trust spoofed X-Forwarded-For on a shorter direct-Railway route. Verify ingress/header provenance on both direct and Vercel paths; if a uniform safe hop policy cannot be established, implement restricted trusted-proxy/header handling rather than disabling throttles. Current code supports only hop counts 0–2, not a trusted-CIDR allowlist. Add edge/body/CPU abuse controls; scrypt and recovery requests have real resource/provider costs.
- **Mail retry semantics — confirmed code issue:** each retry generates a fresh token, invalidates previous links and uses **`job.id + '-' + attempt`** as idempotency key. A timeout after provider acceptance can therefore send another message with a different payload/key, confusing users with an invalid earlier link. Stable logical-delivery idempotency requires **the same key and payload**, not just the presence of a header. Design and test secure recoverable outbox/token payload handling before broad release; do not store plaintext tokens or simply reuse a key with changed content. Fixed three attempts/60-second retries do not distinguish permanent failures or honor Retry-After. [Resend idempotency behavior](https://resend.com/docs/dashboard/emails/idempotency-keys).
- **Delivery is not proven:** `DONE` means the request succeeded or a redundant verify job was skipped, not inbox delivery. Response bodies/Resend message IDs are discarded; no Resend-specific authenticated delivery/bounce webhook or queue admin/requeue API is implemented. `/api/webhooks/email-provider` is an existing campaign-provider path, not proof of a Resend auth webhook. Review job states/cost budgets, add operational visibility, monitor provider dashboard and verify actual owned-mailbox delivery. Before enabling the worker, inspect queued VERIFY/RESET/SECURITY jobs; it will begin processing existing eligible jobs immediately. Forgotten-password requests can queue while delivery is off and still return a neutral response.
- **MFA recovery/key lifecycle:** dedicated key ring and active ID must be valid on every replica, with retained old key IDs and secure backups. Loss of keys breaks TOTP; stored recovery codes remain an alternative, but users who lose both factors need a separately designed identity-verified support procedure. No automatic email-only MFA bypass or admin reset exists. Test encryption/decryption, skew/replay and key restoration in staging; do not rotate keys or publish QR seeds/recovery codes/logs.
- **Account/security policy:** old stateless JWT cookies will require fresh login; communicate this. Legacy users can log in unverified but must actually verify before MFA enrollment/new Google grants. Keep registration closed; no CAPTCHA, broad compromised-password corpus or phishing-resistant passkeys are implemented. Retention/cleanup for auth session/token/mail/rate/audit rows is not implemented and needs a reviewed policy; do not purge customer records automatically. New UI's delivery/MFA availability reports configuration, not an end-to-end provider health check.
- **Frontend trust and Google warning:** local CSP restricts base/object/framing/form targets but is not a complete nonce-based script CSP. Validate script-policy hardening without breaking Next. Obtain Search Console Security Issues sample URLs and inspect actual deployed content/assets/access history; the routing defect does not establish why Google flagged deceptive content. Keep public signup closed and do not submit a review or claim clearance automatically.

### Ordered owner release plan — do not execute during this preparation

1. **Establish the release artifact.** Review and commit the tested local source, including currently untracked auth files and exact migration SQL; verify ignored `.env`, dumps, test keys and backup artifacts stay out of Git. Record commit and locked dependency versions. Current HEAD alone is not the completed working-tree implementation. Resolve the high advisory chains and mail retry issue in isolated changes; re-run relevant tests/audits after changes.
2. **Verify the cloud projects privately.** Check Vercel production alias/project root/branch/build settings and Railway service/environment/root `backend`; record actual deployed commits without printing secrets. Obtain Search Console examples and treat the warning as unresolved. No new public signup or live campaign features.
3. **Prepare staging and Linux builds.** Use a separate protected staging environment/database; never point integration helpers at production. Match a supported Node runtime that provides the tested APIs (`process.loadEnvFile`, native fetch); local validation used Node 24.18.0. Reproduce Linux Prisma generation (`npx prisma generate`) and backend build, then Next production build from `frontend` with its scoped API origin. Do not copy Windows query-engine DLL paths or QA build overrides. Keep locked Prisma/client 6.19.3; ensure the migration runner still has the CLI after any dependency pruning.
4. **Provision backend secrets/settings.** Manually configure the Railway table, preserving existing DB/JWT/connector keys and keeping all holds. Create dedicated MFA keys through secret management with documented recovery access. Verify proxy topology before altering hop trust. Protect environment/URL-bearing logs and ensure all replicas share required keys.
5. **Provision Resend without enabling delivery.** Owner creates a least-privilege sending key, verifies an owned auth subdomain and its provider-specified DNS records, chooses the bare sender, reviews SPF/DKIM/DMARC and disables provider open/click tracking for password/verification links. Keep auth reputation separate from campaign mail. Set key/sender privately while mode remains off/delivery false. No example domain or Resend sandbox sender is a production identity. [Resend domain requirements](https://resend.com/docs/dashboard/domains/introduction).
6. **Rehearse the production pending range.** Privately inspect Railway DB identity/version/history/checksums/roles and take a fresh verified production backup. Restore into isolation and rehearse exactly the pending migrations, app compatibility and record preservation; verify queued jobs and retention policies. Stop on drift, unfinished migrations, invalid constraints or unknown baseline. Never use local email_saas backup/credentials as a production substitute.
7. **Approve the concrete release window.** Review artifact, dependency evidence, mail-retry tests, DB rehearsal, preservation fingerprints/counts, backup operator access, rollback approach and signed-off pending range. This checklist is not that approval. Hold campaigns, automations, experiments, probes, analytics retention and transactional sending throughout the change window.
8. **Apply only the approved Railway migration, later.** Use a one-shot controlled migration/pre-deploy job in Railway's private network with verified production configuration and bounded waits, before starting the new auth API. Use `npx prisma migrate deploy`, never reset/db push/migrate dev or blind resolve. Stop on failure and preserve evidence; do not retry partial migrations blindly. This step was **not run** here.
9. **Release the API, then corrected frontend, later.** Backend start is `npm run start` (`node dist/main.js`) with NODE_ENV/PORT correct and delivery/registration holds intact. Configure Vercel's public `API_PROXY_ORIGIN` and build/promote the reviewed frontend only after authorization; editing variables on an old deployment is insufficient. Preserve exact OAuth callback routes and registered origins. No automatic deployment was done here.
10. **Smoke-test safely.** Anonymous checks should show proxied health 200, auth config 200/closed, unauthenticated session 401, auth login UI 200, correct headers and no private-DNS error. Then use only an owner-controlled existing/staged account to verify HTTPS cookies, CSRF/origin denial, verification/recovery expiry/replay, MFA/recovery and session revocation. Keep secrets/codes out of screenshots/chat/logs and avoid real customer resets.
11. **Separately authorize transactional canary.** First fix/rehearse ambiguous-send retries and review queued jobs. Only then enable `resend` + delivery true for the expressly approved controlled-mail test, with registration still closed, budget/queue monitoring and a rollback to off. Confirm actual provider acceptance and mailbox receipt, links return to the exact frontend and fragments are removed. Check SPF/DKIM/DMARC results. Do not mistake capture tests for live delivery or enable customer campaigns alongside auth email.
12. **Observe and retain rollback evidence.** Monitor auth 5xx/429s, shared-network throttling, queue FAILED/EXPIRED/leases, provider rejection/quota, DB locks/pool load, cookies and key availability. Roll back application code/config if necessary while retaining additive schema and new records; restore a backup into a **new** recovery database before any separately approved switch. Keep registration closed until the distinct security review and Google issue investigation are complete. No automated Google review submission.

Readiness evidence: `.tmp/production-readiness/production-readiness-1794812082005/` contains fresh audit JSON, public-routing statuses/error headers, redacted local configuration-presence inventory and migration inventory. These files contain no secret values; scripts used D: for configurable temp/cache/output. No new builds or application tests were needed for this documentation-only task; prior local test results remain the release baseline and must be rerun after actual remediation changes. A first sandbox advisory query failed, and the read-only network checks were retried with tool permission; an inaccessible protected-checkpoint output path was replaced by workspace temp output without changing its ACL or any backup. No source/dependency/configuration or database data was changed during this preparation.
