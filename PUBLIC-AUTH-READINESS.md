# CampaignOS public authentication — November 19, 2026

**Current release update:** backend commit `ef00387` and Migration 15 are now
owner-confirmed deployed. The original sections below describe the earlier local
readiness run. For the remaining frontend changes, fresh validation and deployment
impact, use [FRONTEND-AUTH-RELEASE.md](FRONTEND-AUTH-RELEASE.md). This candidate
introduces no migration, backend runtime update or activation flag change. The
Google warning remains unresolved; public activation is still NO-GO. Earlier
pending-production-migration instructions are historical and must not be rerun.

**Local readiness PASS; production activation NO-GO.** No production variables,
users, sessions, migrations, email delivery, signup flags, deployments or Git
history were changed. This is the current auth-specific release plan; older test
and dependency counts in historical reports are superseded by this dated result.

## Exact signup and delivery gates

Public registration is supported without invitations or an email allowlist:

```text
AUTH_REGISTRATION_MODE=open
AUTH_SECURITY_REVIEW_APPROVED=true
```

Both names already exist in source. In production, `open` alone stays closed
unless the review flag is exactly `true`. Missing/invalid registration modes also
default closed. Do not set the review flag merely to bypass Google's warning.
The owner must first obtain actual clearance and explicitly approve activation.
`AUTH_REGISTRATION_EMAILS` applies only to allowlist mode and can remain unchanged.

The current deployed config was inspected anonymously on November 19 Pakistan
time: frontend and Railway both return `registrationMode: closed`,
`emailDeliveryAvailable: false`, `mfaAvailable: true`. That establishes two separate
effective blockers, not a broken password/login implementation. Private Railway
values are unavailable here: it is not established whether mode is unset/closed,
or `open` is rejected by the review gate. Likewise, the precise failing live mail
gate cannot be determined from a public boolean or an unverified deployment SHA.

The latest local Resend adapter independently requires all of: extensions enabled,
reviewed Migration 15 tables, a valid outbox key ring, mode `resend`, delivery flag
`true`, nonempty provider key, valid bare sender address and exact frontend origin.
Production may still run the older adapter; its identity needs operator verification.

## Local fix and exact changed files

The signup portal previously rendered email/password fields while configuration
was pending and accepted input when email delivery was unavailable. It now renders
a readiness message until both policy and delivery are available. Closed, offline
or unreachable configuration collects no signup credentials and submits no signup
request. Existing-user login remains available independently of signup status.
The built signup HTML now contains zero password fields; the sampled deployed
signup still has one before hydration. No dashboard styling/layout was changed.

Changes in this execution:

- `frontend/components/auth/auth-portal.tsx`: fail-closed signup readiness state.
- `frontend/test/auth-security.spec.ts`: four new pending/closed/offline/unreachable
  browser checks; existing assertions retained.
- `backend/test/auth-public-readiness.test.cjs`: production-mode HTTP signup,
  review/delivery gates, mocked Resend, duplicate neutrality, verification,
  sessions/logout/recovery and legacy bcrypt compatibility. No real database/mail.
- `backend/auth.env.example`: comments explaining existing gates; defaults stay off.
- This file, `README.md`, `MILESTONE-7.5.md`, `SECURITY-INVESTIGATION.md` and
  `LAUNCH-READINESS.md`: current results and release instructions.

Existing uncommitted Milestone 7.5 work was preserved and is not attributed to
this execution. No backend auth rewrite, new provider, variable rename, package
update or protected dashboard/shared-file modification was necessary. Pre-edit
copies and Git status are retained under `.checkpoints/signup-readiness-1795029740884/`.

Final source review passed: all 49 pending release-candidate files are explicitly
listed in LAUNCH-READINESS.md, zero files staged, no new credential-pattern
findings, and both lockfiles contain only expected registry resolutions with
integrity metadata. `git diff --check` passed. Pattern scanning is not proof that
every secret is absent; review the full release diff privately before approval.

## Current test evidence

| Check | Actual result / boundary |
|---|---|
| Backend unit/security | 142 passed, zero skipped, including nine new public-readiness parent/child checks and existing MFA, rate limits, origin, tenant/guard, callback/proxy, session and database-failure tests |
| Production-mode public HTTP | Mock storage and mocked Resend only; arbitrary non-allowlisted signup, neutral duplicates, correct sender/frontend links, unverified rejection, verification, new-user/legacy login, Secure/HttpOnly/Lax cookies, logout and recovery passed |
| PostgreSQL authentication | 11 passed in a separate QA schema, including verification, MFA/recovery, tenant/role isolation and throttling |
| PostgreSQL persistence | 10 passed in another QA schema, including retries/concurrency, encrypted envelopes, password history and workspace MFA policy |
| Focused frontend browser | 13 passed; all old tests plus four new signup readiness checks |
| Real-proxy PostgreSQL browser | Six complete flows passed: 1440/820/390px, both themes; signup, captured verification, login, refresh, workspace creation, 20 navigation destinations, MFA/recovery and signout; zero external requests/page errors |
| Builds and TypeScript | Backend/frontend builds and both TypeScript checks passed |
| Prisma | Validation and fresh rehearsal migration status passed |
| Actual production | Anonymous public GET inspection and offline captured-asset checks only; no real signup/login, provider send or inbox delivery verified |

The real-proxy browser suite used the built Next rewrite to localhost:4000 and the
existing test backend on that same port via an in-memory test-port adapter. API
interception was disabled and assertions were unchanged. All fixture writes stayed
in the new database's QA schema. Synthetic public mode/capture settings were
process-local; no live email, campaign delivery or automation was activated.

Fresh evidence: `.tmp/public-signup-rehearsal/1795029901733-64513cbdb1/`;
read its migration/report files, `browser-security/`, `real-browser-*` and
`public-artifacts/`. Historical P1001 failures are retained separately; these
passing runs do not establish a root-cause fix or a Railway failure.

## Migration 15 and preservation

Verified archive:
`.checkpoints/railway-production/railway_before_migration15_20261118_155008.dump`.
Its 257,373 bytes and SHA-256
`93aec95c98a5f822c7195137a3c7feed334cef4fa26c1f7c53195c17352c4849`
matched the previous verified archive. Native PostgreSQL 18.6 on localhost:5432
restored it into a new database `campaignos_launch_1795029936395_6b3d5557ac`.
Pre-migration schema/counts/digests and 14 migration records matched the original
restored backup. Only reviewed `20261116130000_auth_completion` was pending.

Migration 15 passed there: 15 successful migrations, 82 public tables, three new
tables, four indexes and the expected FK/PK/NOT NULL constraints. Migration command
wall time was 7.972 seconds. Existing public records remained identical; fixtures
were confined to separate schemas. The new rehearsal is retained for inspection.
The original restored database, environment files, backup and previous migrations
remain unchanged. Production is only owner-reported as 14/79; it was not queried.

The archive contains no application records. Its empty snapshot does not prove
current or historical production emptiness; migration of populated customer data
is not established by those zero counts. Obtain current production provenance,
read-only counts/history and a current verified backup before release approval.
Do not reuse the older rehearsal's public data as a pristine baseline: its known
synthetic fixture contamination is documented in the November 18 report.

SQL remains additive: no existing row/column/table removal. It uses a transaction,
5-second lock timeout and 30-second statement timeout; FK creation briefly locks
referenced tables. Actual production lock/load and application-role permissions
remain operator checks. **No Railway migration is authorized by this report.**

## Existing Dashboard and Milestones 1–8 Preservation Audit

Final verification confirmed all 37 protected files match the saved sprint baseline
and HEAD.
No dashboard/shared implementation, business API contract, theme or layout was
edited. The real local browser exercised all 20 existing navigation destinations,
both themes and three widths, with overflow checks and saved screenshots. This is
not a pixel-diff guarantee or complete revalidation of populated campaign/analytics
workflows, external integrations or live sending. All Milestones 1–8 business API
suites were not rerun: current changes are confined to signup presentation/tests.

## Railway/Vercel settings — future operator actions only

Do not replace an environment file or bulk overwrite Railway variables. Verify
the active service is `campaignos-production` / `email-campaign`, referencing its
intended `Postgres` service. Preserve all existing secret values and historical
encryption key IDs. None of the settings below was applied here.

| Service / existing name | Required value or format / activation condition |
|---|---|
| Railway `NODE_ENV` | `production` |
| Railway `APP_ORIGIN` | `https://email-campaign-five.vercel.app`, no path/query/credentials |
| Railway `DATABASE_URL`, `JWT_SECRET` | Existing verified private values; do not replace or rotate. JWT secret retains existing minimum 32 characters. |
| Railway `AUTH_SECURITY_EXTENSIONS_ENABLED` | `true` only after approved Migration 15 and matching backend deployment |
| Railway `AUTH_EMAIL_MODE` | `resend` |
| Railway `AUTH_EMAIL_DELIVERY_ENABLED` | `true` only for separately approved transactional delivery verification/activation |
| Railway `AUTH_EMAIL_API_KEY` | Existing valid Resend key with sending permission for the verified subdomain; never public |
| Railway `AUTH_EMAIL_FROM` | `security@notify.rootsmultimedia.com` (bare address matches current validator) |
| Railway `AUTH_EMAIL_KEYS` | Strict JSON object mapping retained key IDs to base64-encoded 32-byte keys; private dedicated outbox keys |
| Railway `AUTH_EMAIL_ACTIVE_KEY_ID` | Existing ring entry; 1–40 letters/digits/underscore/hyphen |
| Railway `AUTH_EMAIL_CAPTURE_ENABLED` | `false` in production; capture is local-test-only |
| Railway `AUTH_MFA_KEYS`, `AUTH_MFA_ACTIVE_KEY_ID` | Preserve valid existing key ring/active ID and old IDs needed by enrolled users |
| Railway `AUTH_REGISTRATION_MODE` | Keep `closed` during release/review; set `open` only after clearance and explicit activation approval |
| Railway `AUTH_SECURITY_REVIEW_APPROVED` | Keep false/unapproved until real security clearance; then exactly `true` with activation approval |
| Railway `AUTH_REGISTRATION_EMAILS` | Irrelevant in open mode; no invitations/allowlist needed, no removal required |
| Railway `AUTH_TRUST_PROXY_HOPS` | Verify existing 0–2 value against actual proxy chain; do not guess or weaken origin checks |
| Vercel `API_PROXY_ORIGIN` | Existing `https://email-campaign-production-0b690c2e.up.railway.app`; no `/api` suffix or secrets |

Resend is implemented, not merely SMTP/test capture. The user reports a previously
verified `notify.rootsmultimedia.com`; current provider/domain/key status and inbox
delivery are unverified here. An authorized owner must privately check that exact
subdomain's current sending status/DNS and key scope in Resend, plus quotas and a
controlled approved inbox-delivery test. Mock provider acceptance is not delivery.
[Resend domain guidance](https://resend.com/docs/dashboard/domains/introduction).

## Google and dependency status

Fresh public inspection captured seven pages and 24 assets with validated TLS,
no unexpected embedded origins and security headers present. Offline desktop/mobile
tests of those deployed assets sent synthetic credentials only to same-origin auth,
ignored foreign return parameters, showed no unsigned Account Security credential
fields and kept signup closed after hydration. No production auth POST occurred.
The local signup readiness fix addresses an observed collection/presentation
weakness; it is not proven to be the cause of Google's classification.

The owner's Search Console warning remains Possible phishing detected on user
login, sample URLs N/A, no successful review/clearance. Do not bypass browser
warnings or activate public signup. After approved remediation deployment, the
owner selects the correct Search Console property → Security & Manual Actions →
Security issues; inspect any examples with desktop/mobile URL Inspection, verify
all fixes and deployment access, then manually Request Review with actual findings,
deployed changes and evidence. Wait for Google's decision; submission or absent
samples is not clearance. No review was submitted.
[Official review guidance](https://support.google.com/webmasters/answer/9044101?hl=en#phishguard).

Fresh audits: frontend zero; backend full tree 18 (3 high, 14 moderate, 1 low),
omit-dev tree 9 (3 high, 6 moderate). The high chain is deepmerge-ts → @prisma/config
→ Prisma CLI. These modules were not loaded by the earlier inspected application
import graph, but build/config exposure remains for reviewed resolution; this is
not a zero-risk declaration. No force fix or Prisma upgrade occurred. The earlier
picomatch advisory is now marked withdrawn and registry metadata returned 404 for
the proposed 4.0.8 patch; no speculative package edit was made. Old 10-high counts
are historical, not current. [Advisory status](https://github.com/advisories/GHSA-fc5q-39xc-vjpf).

## Exact backend-first release sequence — separate approvals required

1. Owner supplies non-secret active Railway/Vercel SHAs, source/root/build/start/
   pre-deploy settings, current 14-migration status and database provenance/counts.
   Reconcile origin/main and all pending local changes, privately review secrets,
   and obtain a current validated production backup. Do not infer production data
   from the empty November 18 archive or silently stage the dirty working tree.
2. Coordinate GitHub auto-deploys before any push. Obtain explicit production
   Migration 15 and deployment approval. If Railway pre-deploy runs
   `npx prisma migrate deploy`, deploying the commit containing Migration 15 will
   apply it before the new backend starts. It must not happen accidentally.
   [Railway pre-deploy behavior](https://docs.railway.com/deployments/pre-deploy-command).
3. Approved backend release first: keep registration closed and delivery/extensions
   disabled through migration; apply only reviewed pending Migration 15 using the
   verified production target. Never migrate reset/db push. Verify 15 completed
   migrations, previous checksums/data, new constraints and application-role rights.
   Start the matching backend; verify health/config and existing-account compatibility.
4. After separate configuration/delivery approval, enable extensions and validate
   the existing Resend/outbox/MFA settings privately. Keep signup closed. Perform
   an explicitly approved controlled login/transactional-email test, observing only
   sanitized statuses/events/cookie attributes. No campaign or automation activation.
5. Deploy the reviewed frontend readiness fix after backend validation. Verify
   same-origin proxy/callbacks, TLS, Secure/HttpOnly/Lax host-only eight-hour cookies,
   login refresh/logout, blocked redirects and closed-signup behavior. Verify SHAs.
6. Complete Google remediation/review and obtain actual clearance. Only then,
   with explicit public-activation approval, set `AUTH_REGISTRATION_MODE=open` and
   `AUTH_SECURITY_REVIEW_APPROVED=true`. Self-register a controlled new account,
   verify inbox/link/login/refresh/own-workspace isolation and recovery, then monitor
   provider delivery errors, throttle events and database failures. No invitation
   or manually created production account is part of the public signup product.

## Rollback and decisions

On signup, provider, database or cookie failures, stop testing and avoid retries
after ambiguous writes. Under operator approval, close registration first; pause
transactional delivery with the existing flag if delivery is affected. Preserve
queued jobs, envelopes, accounts, sessions, key rings and event history.

Rollback the reviewed frontend/backend to known compatible images only after
checking flags. If returning to the older email adapter, delivery must remain
disabled to avoid its unsafe retry behavior. The additive tables and migration
record stay in place: no automatic down migration, table deletion, reseed or backup
restore. Investigate failed migration history/actual DDL privately before any
operator-reviewed recovery; do not falsely mark a failed migration applied.

| Decision | Current result |
|---|---|
| Production login | NOT VERIFIED / no release GO: live account, cookie and active deployment identity evidence still missing; do not disable existing login |
| Public signup | NO-GO: unresolved Google warning, production Migration 15/delivery/configuration and real inbox verification pending |
| Full SaaS public launch | NO-GO: same gates plus dependency risk resolution/acceptance and production operational evidence |

**Next owner action:** provide read-only active deployment/configuration/database
facts and review this release, then separately approve Migration 15 plus the
backend-first remediation deployment with signup still closed. Public activation
approval must wait for verified Google clearance. No secrets need to be shared.
