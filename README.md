# CampaignOS

**November 19 — remaining authentication release:** backend commit `ef00387` and
Migration 15 are reported successfully deployed by the owner. This candidate is
based on that exact GitHub main SHA; it adds the remaining authentication UI and
tests without backend runtime/schema changes. Use
[FRONTEND-AUTH-RELEASE.md](FRONTEND-AUTH-RELEASE.md) for the current file scope,
validation and controlled deployment impact. Older pending-backend/migration
statements below are historical. Signup, delivery and extensions are not enabled
by this release. Google clearance remains unresolved; public launch stays NO-GO.

**Current status — November 19: local public-auth readiness passed; production
activation remains NO-GO.** [PUBLIC-AUTH-READINESS.md](PUBLIC-AUTH-READINESS.md)
supersedes historical counts below and contains the exact existing signup/email
gates, changed files, backend-first release and rollback instructions. Signup now
collects no credentials until policy and delivery are ready. Current results:
142 unit/security, 11 PostgreSQL auth, 10 persistence, 13 focused browser tests and
six real-proxy PostgreSQL browser flows passed; builds/types/Prisma passed.
A fresh retained isolated rehearsal passed Migration 15 (15 migrations/82 tables),
with public records unchanged. All 37 protected files match the baseline/HEAD.
Production login and real Resend inbox delivery remain unverified. Signup is closed,
Google's phishing warning unresolved, and three high backend dependency findings
remain. No production settings, records, migrations or deployment were changed.

**Launch status (November 18): NO-GO for production release/public signup.** See
[LAUNCH-READINESS.md](LAUNCH-READINESS.md) for the final release/configuration plan,
Safe Browsing and dependency gates, manual Git/deployment ordering and the
**Existing Dashboard and Milestones1–8 Preservation Audit**. Protected dashboard
source is unchanged. Current checks passed: 133 unit/security, 8 synthetic HTTP,
11 PostgreSQL auth, 10 persistence, 9 focused browser checks and 6 real-proxy
PostgreSQL browser flows; builds/types/schema validation pass. The full automation
suite passed 22/22 including 10,000 contacts, but later P1001 reproductions and an
earlier browser timeout remain recorded. Production login's root cause is still
unconfirmed pending private read-only Railway evidence. Original databases retain
14 migrations; the Migration 15 rehearsal is retained locally. Its public schema
contains synthetic fixtures from a corrected diagnostic isolation error and is
no longer pristine. Original databases, backups and environment files remain
unchanged. Production signup is closed, email delivery unavailable and MFA
configuration available; successful account login and Google clearance are
unverified. No production push, migration or deployment was performed.

## Authentication and account security — Milestone 7.5

Core authentication is tracked in main at `0038c96` (introduced by `a281823`).
The owner reports 14 migrations applied locally/on Railway and a passing Vercel
API health proxy; do not repeat that setup. The current local completion work adds
security headers, persistent Resend retry handling, signed-in password changes,
password confirmation/visibility, local authenticator QR rendering, login activity,
optional workspace MFA policy and bounded password work/progressive throttling.
Auth-only database availability errors now return a safe 503 without automatic
write retries or logging exception details. Existing Railway variable names and
password-hash/session/MFA protections are preserved.

**Do not activate the new extensions yet.** The new
`20261116130000_auth_completion` migration is prepared for separate review only.
Keep `AUTH_SECURITY_EXTENSIONS_ENABLED=false`, public registration closed and
live email/campaign/probe/automation/experiment features off. Resend now requires
the approved migration plus a dedicated outbox key ring; it has no unsafe fallback.
Backend settings are documented in [backend/auth.env.example](backend/auth.env.example).
Never replace `.env` or put secret values in `NEXT_PUBLIC_*` variables.

See [MILESTONE-7.5.md](MILESTONE-7.5.md) for current tests, changed files and
migration/release gates; [SECURITY-INVESTIGATION.md](SECURITY-INVESTIGATION.md) for
unresolved findings; and [AUTH-RECOVERY-RUNBOOK.md](AUTH-RECOVERY-RUNBOOK.md) for
support recovery, ambiguous-email handling and operator-reviewed retention.

Safe checks after building backend: `node --test test/*.test.cjs` and
`node --test test/auth-completion-api.cjs` (synthetic repository, no PostgreSQL).
The responsive mock-only browser suite uses
`node node_modules/@playwright/test/cli.js test --config=playwright.auth.config.ts`
from frontend after a production build. Existing PostgreSQL integration/regression
suites create schemas and apply migrations; **do not run them without separate
reviewed approval**. The common QA gate is `AUTH_QA_SCHEMA_MIGRATIONS_APPROVED`;
setting it is not approval by itself. Historical test totals are not current results.

## Google email connection and customer onboarding

Open **Getting started** for the resumable six-step workspace setup: Google authorization, sender details, existing contact importer, eight original templates, and campaign readiness. Personal Gmail and Google Workspace share a secure code/PKCE flow. The Gmail API adapter uses the existing approval, consent, suppression, scheduling and delivery queue; API acceptance is explicitly separate from confirmed delivery. Custom SMTP remains available.

**Live Google authorization is unverified and Gmail sending is disabled by default.** Supply your own backend-only OAuth credentials and configure Google's test users and exact callback URI before testing. The default callback is `http://localhost:3000/api/integrations/google/callback`, through Next's same-origin API proxy. Preserve `backend/.env`. See [GOOGLE-INTEGRATION.md](GOOGLE-INTEGRATION.md) for Cloud setup, sensitive-scope verification, safe migration, key rotation, API routes, limits, tests and evidence. New examples are in [.env.example](.env.example). Run `npm run test:google` in backend for mocked Google checks; no real email is sent by automated tests.

## Milestone 8 - Audience intelligence and controlled experiments

Open **Audience intelligence** for nested AND/OR rules, typed contact/consent/verification filters, observed campaign/journey activity, real paginated previews, static membership, duplication and history. The original audience page remains available. **Experiments** adds a resumable nine-step wizard, five A/B variables, the existing block editor/templates, immutable approvals, stable persisted assignments, shared delivery controls and evidence comparison reports. **Optimization** shows actual audience distributions, growth and explainable recommendations.

The tested additive migration preserves existing records and initializes an indexed suppression flag from the suppression table. PostgreSQL remains at `D:/PostgreSQL/18/data`; actual `backend/.env` is untouched. Experiment processing defaults off (`EXPERIMENT_ENGINE_ENABLED=false`) and never enables external SMTP/Gmail sending. Local capture is explicitly a simulation. Automatic winner selection is unavailable because complete outcome coverage cannot be guaranteed. Manual post-horizon decisions preserve their evidence and never send a winner automatically.

See [MILESTONE-8.md](MILESTONE-8.md) for APIs, migration details, rule support, randomization/statistics, actual unit/API/browser/load results, screenshots and limits. Run `npm run test:experiments` in backend for the isolated suite including 10,000 contacts and restart recovery. Keep real delivery disabled until authorized live verification.

## Milestone 7 - Visual automations and customer journeys

Open **Automations** for the journey dashboard, six starter templates and a React Flow canvas with drag/connect, undo/redo, autosave, validation and responsive settings panels. Published releases are immutable. Contact events create real enrollments; PostgreSQL stores scheduled waits, branches, actions and activity. Approved email actions reuse the existing delivery queue and current consent/suppression/provider checks. Workflow analytics and CSV/XLSX exports use persisted records.

The two reviewed migrations add automation data and UTC-safe scheduling defaults while retaining existing records. PostgreSQL was verified at `D:/PostgreSQL/18/data`; its service/location and `backend/.env` were not changed. Automation execution defaults off: set `AUTOMATION_ENGINE_ENABLED=true` deliberately and restart the backend to run non-sending journeys. External SMTP/Gmail sending, tracking and Postmaster remain separately gated. Lists are explicitly unavailable in the current data model; tags and dynamic segments are supported.

See [MILESTONE-7.md](MILESTONE-7.md) for architecture, setup, APIs, actual tests/load results, screenshots and remaining limits. Run `npm run test:automations` in backend for new unit/integration checks including 10,000 persisted enrollments and restart recovery. Root [.env.example](.env.example) documents the implemented limits. Existing local start commands remain valid.

## Milestone 6 — Analytics and deliverability intelligence

Open **Analytics**, **Deliverability center**, **Sender reputation**, or **Health alerts**. Campaign studio also has an Analytics step. Reports use durable, deduplicated evidence and cached aggregates, distinguish SMTP/Gmail acceptance from confirmed delivery, and show unavailable sources explicitly. Domain checks retain SPF, provider-specific DKIM, DMARC, ownership and MX evidence. Alerts support thresholds, sample gates, acknowledgment and resolved history. CSV/XLSX exports are tenant-authorized and formula-safe.

The reviewed additive `20261111190000_deliverability_intelligence` migration is applied locally; it preserves original users, workspaces, contacts, recipients and provider events. No database reset, environment overwrite or Prisma upgrade was performed. Optional Postmaster v2 authorization and engagement tracking remain off until explicitly configured. Gmail authorization is not reused for Postmaster; observed tracking never proves a human read.

See [MILESTONE-6.md](MILESTONE-6.md) for exact setup, API and metric definitions, security controls, screenshots, completed tests, the recovered disk-space failure and remaining operational limits. Run `npm run test:analytics` in `backend` for the isolated integration and 10,000-recipient aggregation suite. Environment examples are in [.env.example](.env.example).

## Milestone 5 — Authorized SMTP delivery

Open **Sending infrastructure** to verify owned domains, configure encrypted customer SMTP connections and sender confirmations, and review health/limits. Campaigns now include a seventh **Delivery** step with approved-revision dispatch, explicit schedule arming, pause/resume/cancel, live consent/suppression checks, per-recipient attempts, signed provider events, and public one-click unsubscribe. Local capture stays distinct from relay acceptance and confirmed delivery.

**External sending is disabled by default** (`ENABLE_CAMPAIGN_SENDING=false`). Existing `backend/.env`, credentials and customer data are preserved. Configure keys, HTTPS unsubscribe routing, provider authorization, real DNS/mailbox checks, workspace opt-in, and campaign approval before deliberate SMTP use. No Docker, Redis, Prisma upgrade, or payment processing was introduced.

Apply the two reviewed additive delivery migrations using `npx prisma migrate deploy`. See [MILESTONE-5.md](MILESTONE-5.md) for setup, key rotation, queue/crash behavior, APIs, unsubscribe/webhook contracts, tests, screenshots and remaining limits. New variables are documented in the root [.env.example](.env.example). In backend, `npm run test:sending` runs the isolated sending suite including 10,000 local captures; `node scripts/sending-status.cjs` reads operational health.

## Milestone 4 — Campaign studio

Open **Campaigns** for a searchable campaign dashboard and six-step workflow: details, consent-aware audience, sender identity, visual design, revision-specific approval, and timezone-aware scheduling. The responsive editor supports reusable blocks, nested columns, drag/reorder, properties, undo/redo, autosave, history/restore, personalization, and eight original system templates plus workspace templates. HTML and plain-text previews run locally in a sandbox. Test captures are explicitly **not sent**.

Approvals and schedules are invalidated by edits. Saves use optimistic versions to prevent silent overwrites. A verified existing sender/domain and eligible consented, non-suppressed audience are required to schedule. If no verified identity exists, the sender step shows pending/unavailable. No sender verification is fabricated. Schedules retain approved snapshots; Milestone 5 adds a separate explicit dispatch/arming step.

The additive `20261110163000_campaign_builder` and `20261110183000_campaign_authorship` migrations preserve existing records and lifecycle values. Apply with `npx prisma migrate deploy`; never reset the database. No new environment variables, Docker, payment processing, or Prisma upgrade is required. Runtime dependencies added: backend `@js-temporal/polyfill@0.5.1`; frontend `@dnd-kit/react@0.5.3` and `@dnd-kit/dom@0.5.3`.

Run `npm run test:campaigns` in `backend` for the focused isolated PostgreSQL suite. `npm run test:integration` now covers Milestones 1–4, including the 10,000-record verification regression. `npm run test:e2e` covers audience, verification, and the campaign editor at desktop/tablet/mobile sizes. See [MILESTONE-4.md](MILESTONE-4.md) for the file list, migration, APIs, rendering/approval policies, scheduling behavior, screenshots, actual test results, and limits. Existing local start commands below remain valid.

Local multi-tenant contacts, audiences, bulk email verification, and visual email campaigns using Next.js, NestJS, PostgreSQL, and **Prisma 6.19.3**. Milestone 1–2 features are preserved. Milestone 3 adds independent verification with optional authorized SMTP checking. Milestone 5 adds opt-in customer SMTP delivery. No Docker or billing is introduced.

## Local startup and migrations

Requirements: Node.js 22+, PostgreSQL, and PowerShell. Keep existing credentials in `backend/.env`: `DATABASE_URL` and a `JWT_SECRET` of at least 32 characters. The API loads this file automatically. Use the root `.env.example` only for a fresh setup; never replace working credentials.

```powershell
cd D:\campaign-os\backend
npm ci
npx prisma validate
npx prisma migrate deploy
npx prisma generate
npm run dev
```

In another terminal:

```powershell
cd D:\campaign-os\frontend
npm ci
npm run dev
```

Open http://localhost:3000. Next.js proxies `/api/*` to http://127.0.0.1:4000/api/*. If Windows reports a Prisma engine DLL lock, stop the backend before generating, then restart it.

Both audience migrations were applied successfully to the local database during completion. They preserve existing records. The original audience migration adds profile fields, tags, consent history, and imports. `20261110140000_import_progress` adds staged import data, progress, a contact date index, and a composite workspace foreign key for import errors. Never reset the database to apply this milestone.

## Features

- Responsive collapsible sidebar, mobile drawer, URL hash navigation, workspace selector, breadcrumbs, search shortcut, account/logout menu, persistent dark/light themes, locally bundled Inter, keyboard focus trapping, reduced-motion support, and loading states.
- Real dashboard counts and recent contacts/imports. Milestone 6 adds real analytics, deliverability diagnostics, sender reports and persisted health alerts. Campaigns now has a complete preparation workspace. Email verification has its own complete workspace module.
- Contacts: profile fields, country/source, JSON custom fields, consent evidence/history, tags, statuses, search, filters, sorting, server pagination, individual deletion with confirmation, bulk tags, and CSV export.
- Tags: color, counts, create/rename/delete, bulk assignment/removal, and tenant-safe many-to-many relationships.
- Dynamic saved AND/OR segments: visual builder, edit/delete, live counts and sample contacts. Fields include status, tags, company, country, source, first/last name, creation date, and string custom fields. All rules become allowlisted Prisma queries.
- Paginated suppression management for unsubscribe, hard bounce, complaint, and manual suppression. Ordinary edits/imports cannot remove suppression, change a protected email to bypass it, or resubscribe a suppressed contact. Recreating a deleted contact restores suppression status.

Email normalization trims and lowercases the entire address. Uniqueness is `(workspaceId, normalizedEmail)`; no provider-specific dot or plus-address transformations are used. New/imported contacts default to `PENDING`. Subscription requires a consent source and a valid, nonfuture timestamp; proof/reference is optional.

## Imports and export

Upload the actual CSV/XLSX file, map columns, review duplicate/invalid-row counts, explicitly confirm, then follow persisted processing progress. Reports remain accessible in import history.

Limits: **5 MB**, **10,000 data rows**, **100 columns**, **10,000 characters per cell**. CSV must be UTF-8 with valid quoting. XLSX archive metadata and actual bounded decompression are checked before parsing; expanded workbooks are capped at 20 MB. Formulas, encrypted archives, macros, misleading extensions, malformed rows, and duplicate headers are rejected.

The worker runs inside the API process and commits batches of at most 100 rows in serializable transactions. PostgreSQL advisory locks prevent simultaneous processing of a batch. Pending jobs resume from the last committed batch after restart. Upload parsing/staging memory is bounded by the file limits; this is not an unbounded streaming upload pipeline. Completed row payloads are cleared. Abandoned previews and failed jobs are retained.

Skip mode preserves existing profiles. Update mode changes mapped, nonempty profile fields only. Imports never grant consent or change existing subscription/suppression state. Preview estimates are recalculated against current contacts during processing. `duplicates` overlaps `updated`/`skipped`; report columns are not all additive.

CSV export reads 500 contacts per database page, respects response backpressure, and neutralizes formula-leading cells. It exports all workspace contacts, independent of the current table filters.

## Server-enforced permissions

| Capability | Owner/Admin | Campaign manager | Editor | Analyst |
| --- | --- | --- | --- | --- |
| View audience and reports | Yes | Yes | Yes | Yes |
| Add/edit contacts, tags, segments; bulk tags | Yes | Yes | Yes | No |
| Import; delete records; manage suppression | Yes | Yes | No | No |
| Invite contributors | Yes | No | No | No |

Only the owner can invite another admin. Invitations remain time-limited, single-use, and bound to the invited account's email. Every workspace endpoint checks active membership.

## APIs

All routes use the `/api` prefix:

```text
GET/POST         /workspaces/:workspaceId/contacts
GET/PATCH/DELETE /workspaces/:workspaceId/contacts/:contactId
GET              /workspaces/:workspaceId/contacts/export
POST             /workspaces/:workspaceId/contacts/bulk-tags
POST             /workspaces/:workspaceId/contacts/import
GET              /workspaces/:workspaceId/contacts/imports
GET              /workspaces/:workspaceId/contacts/imports/:jobId
POST             /workspaces/:workspaceId/contacts/imports/:jobId/preview
POST             /workspaces/:workspaceId/contacts/imports/:jobId/confirm
GET/POST         /workspaces/:workspaceId/tags
PATCH/DELETE     /workspaces/:workspaceId/tags/:tagId
GET/POST         /workspaces/:workspaceId/segments
POST             /workspaces/:workspaceId/segments/preview
PATCH/DELETE     /workspaces/:workspaceId/segments/:segmentId
GET/POST         /workspaces/:workspaceId/suppressions
```

Upload: `{ filename, file }`, where `file` is base64 file content. Preview: `{ mapping: { email: "Email column", firstName: "Name column" }, mode: "skip" | "update" }`. Confirm has no body. Reports never return staged row payloads. Errors use HTTP status codes and `message`; uniqueness/concurrency conflicts return 409.

## Checks

```powershell
cd D:\campaign-os\backend
npx prisma validate
npx prisma migrate status
npm run typecheck
npm test
npm run test:integration

cd D:\campaign-os\frontend
npm run typecheck
npm run build
npx playwright install chromium
```

Integration tests create a unique `campaignos_test_<timestamp>` PostgreSQL schema and apply migrations there. They never seed or delete public-schema customer data. Test schemas are retained for inspection; the database account must allow schema creation.

For browser tests, use the schema name printed by a successful integration run. Start the isolated API:

```powershell
cd D:\campaign-os\backend
$env:TEST_SCHEMA='campaignos_test_<timestamp>'
node test/serve-ui.cjs
```

Start a separate preview in another terminal:

```powershell
cd D:\campaign-os\frontend
$env:NEXT_DIST_DIR='.next-qa'
npm run dev -- --port 3001
```

Then run `npm run test:e2e` in the frontend directory. The browser harness routes requests to the isolated API on port 4011. Screenshots contain explicitly isolated QA records and are saved under `frontend/test-results/evidence`. Stop QA servers afterward. Run checks sequentially on memory-constrained Windows machines.

Dependencies added: backend ExcelJS for server-side workbook parsing; frontend `@fontsource-variable/inter`; development-only `@playwright/test`. ExcelJS was removed from the frontend.

## Remaining scope

- Authentication now implements ownership verification, recovery, MFA, revocable sessions and throttling. Production key/email/proxy verification, the reviewed completion migration, remaining dependency remediation and Safe Browsing investigation remain release gates. Invitation email delivery is separate; development invitations return their token to the authorized inviter.
- Backend audit findings remain in the existing NestJS/Prisma stack and ExcelJS dependency tree. Broad upgrades were not performed. Review `npm audit` before public deployment. The frontend dependency audit was clean after installation.
- No separate queue service, import cancellation, retry of permanent failures, or scheduled cleanup of abandoned previews. Successful batches survive failure; use skip/update when reimporting.
- Custom-field segment rules target strings. Rule editing uses remove/add. Import mapping covers standard profile fields, not tags/custom JSON.
- Navigation retains the existing application component using URL hashes. Settings show workspace details and creation controls; workspace renaming is outside this milestone.
- No suppression removal, contact archive state, or bulk deletion. Individual deletion preserves email suppression evidence.
- Billing and payment processing remain outside scope. Milestone 5 adds authorized campaign sending, signed delivery events, and unsubscribe processing; optional SMTP verification remains a separate switch.

See [MILESTONE-2.md](MILESTONE-2.md) for the baseline audit, changed files, safety checkpoint, and executed verification results.

## Milestone 3 — Bulk email verification

Open **Email verification** in the sidebar. Paste addresses, upload a CSV/XLSX and map its email column, select contacts, choose an audience segment, or reverify contacts older than 30 days. A job accepts at most 10,000 input addresses. Verification normalization preserves local-part case and lowercases/IDNA-encodes domains; duplicate detection is exact after that normalization. This differs intentionally from Milestone 2 contact uniqueness, whose existing lowercase policy remains unchanged.

The engine checks syntax, DNS, MX preference order, Null MX, implicit A/AAAA mail routing, disposable domains, and role addresses. Each record preserves signals, explanations, attempt history, confidence, and the verification timestamp. Internationalized local parts needing SMTPUTF8 are reported as `UNKNOWN`, not invalidated merely because probing them is unsupported.

Final statuses are `VALID`, `INVALID`, `RISKY`, `UNKNOWN`, and `ERROR`. In basic mode, a mail route alone yields `UNKNOWN` for mailbox validity. `VALID` requires SMTP recipient acceptance, current operator-attested non-catch-all evidence, and no disposable/role risk. Confidence is an evidence-strength score, not a calibrated delivery probability. A successful RCPT response never proves inbox delivery.

Jobs run asynchronously in bounded workers inside the API process. PostgreSQL record leases, connection leases, advisory locks, delayed retries, and destination cooldowns coordinate workers across processes. No Redis or separate queue service is required. Pause prevents new claims while current checks finish; cancellation marks remaining records cancelled and aborts in-flight sessions cooperatively (checked at most once per second). Expired record leases are reclaimed after 120 seconds following a crash. Completion requires all records to be terminal. Counters are committed with results and contact updates, so a replay cannot double count.

Contact integration updates only `verificationStatus`, `verifiedAt`, and verification evidence, scoped to the same workspace and unchanged email. It never changes marketing consent, subscription status, or suppression records. Newer contact evidence is protected from older jobs finishing late. Contacts display verification status/date, support filtering and individual/bulk verification, and expose evidence in the edit dialog. Segments include a verification action.

### DNS configuration

The default `VERIFY_DNS_TRANSPORT=auto` tries system DNS, then Google Public DNS over HTTPS on transport/resolver failure within the overall DNS budget. Only domains are sent to DNS infrastructure, never recipient local parts. HTTPS uses certificate verification, a fixed endpoint, bounded response size, and no redirects. Use `system` to disable HTTPS fallback or `doh` for HTTPS directly. `VERIFY_DNS_SERVERS` optionally sets operator-selected system DNS servers. System MX results use a conservative five-minute cache cap because Node's MX API does not return TTLs; HTTPS results honor the returned TTL up to that cap. Negative and transient results have shorter caches. TTL expiry always triggers a new lookup.

This local machine refused system DNS during testing; the HTTPS fallback returned real MX, Null MX, and NXDOMAIN evidence successfully. DNS failures remain `UNKNOWN` with controlled retries, not automatic invalidity.

### Optional SMTP setup

Keep `VERIFY_SMTP_ENABLED=false` until infrastructure and probing authorization are in place. Configure these **in your own environment**; the implementation does not modify working `.env` files or credentials:

```text
VERIFY_SMTP_ENABLED=true
VERIFY_SMTP_EHLO=<DNS domain controlled by the operator>
VERIFY_SMTP_MAIL_FROM=<authorized envelope sender>
VERIFY_SMTP_ALLOWED_DOMAINS=<comma-separated exact authorized recipient domains>
VERIFY_SMTP_BLOCKED_DOMAINS=<comma-separated policy exclusions>
VERIFY_SMTP_REQUIRE_TLS=true
```

An owner/admin must then enable SMTP under **Engine settings** and explicitly attest authorization. Infrastructure enablement alone cannot turn on SMTP for an existing workspace. No SMTP passwords are required or returned to the frontend. The application connects directly to authorized receiving MX services on port 25, never relays a message, and never sends DATA or a body. It does not rotate IPs or evade restrictions. Outbound port 25 may be blocked by a host or ISP; basic mode remains usable.

The state machine parses bounded multiline replies, uses controlled EHLO/MAIL identities, negotiates STARTTLS, validates the receiving certificate, and never downgrades after TLS failure. Recipient 250/251 acceptance, temporary replies, 252 uncertainty, policy blocks, and explicit enhanced `5.1.1` rejections are handled separately. Bare 550, forwarding, quota, syntax/policy replies, and timeouts do not establish a missing mailbox.

Defaults: global SMTP connections 10, per-domain and per-MX 1, global start interval 500ms, domain/MX start interval 5s. DNS timeout 3s; TCP/greeting/command 5s; RCPT 8s; entire SMTP session 20s. At most three eligible attempts use exponential backoff with jitter. Capacity waits do not consume an attempt. Transient destinations cool down for one minute; three repeated failures open a 15-minute circuit. Explicit policy blocks persist and are not retried automatically; an operator must review the restriction before clearing a destination's internal policy state. Lease expiry covers crashed processes. All sockets, timers, and leases are cleaned up normally.

Catch-all states are YES/NO/UNKNOWN/NOT_TESTED. No random recipient probes occur. Authorized admins can record externally obtained evidence in Engine settings as JSON:

```json
{
  "authorized-domain.tld": {
    "status": "NO",
    "reference": "Operator reference to independently obtained evidence",
    "expiresAt": "<ISO timestamp no more than seven days in the future>"
  }
}
```

This is explicitly operator-attested evidence, not a claim that the engine independently tested catch-all behavior. Expired evidence is ignored. Changes require explicit authorization confirmation.

### Verification API

All below use `/api/workspaces/:workspaceId/verification`:

```text
GET   /summary
GET   /settings
PATCH /settings                     Owner/Admin only
POST  /preview                      File content validation and first-row preview
POST  /jobs                         Paste, file, contact, segment, or stale selection
GET   /jobs
GET   /jobs/:jobId
GET   /jobs/:jobId/results           Search, status, sorting, server pagination
GET   /jobs/:jobId/results/:recordId Evidence and sanitized attempt metadata
POST  /jobs/:jobId/pause
POST  /jobs/:jobId/resume
POST  /jobs/:jobId/cancel
GET   /jobs/:jobId/export            format=csv or xlsx; current search/status filters
POST  /contacts                     Contact IDs, segment ID, or staleBefore
```

Create bodies use `depth: "basic" | "deep"` and one source: `emails: string[]`; `filename/file/emailColumn` (file is base64); `contactIds: string[]`; `segmentId`; or `staleBefore` as an ISO date. The server revalidates files before enqueueing. Jobs/history/results are private and workspace-authorized. Read limits are 240 requests/minute per user/workspace; writes are 20/minute; each workspace may have at most five unfinished jobs. Exports respect backpressure and CSV formula safety; XLSX cells are string values rather than formulas.

All active members can view jobs/results. Owner/Admin/Campaign Manager can start and control jobs. Owner/Admin/Campaign Manager/Analyst can export; Editor cannot. Only Owner/Admin can manage SMTP/catch-all settings.

### Disposable-domain updates

The bundled local snapshot contains 10,181 domains from the [upstream list](https://github.com/disposable-email-domains/disposable-email-domains), pinned by commit and SHA-256 with its license retained in `backend/data`. Lookups are conservative exact matches; unlisted subdomains are not automatically assumed disposable. Add/remove entries in `disposable-overrides.json`, increment its version, and restart workers. Removals override the upstream list. To deliberately fetch a new version:

```powershell
cd D:\campaign-os\backend
npm run verification:dataset
```

Review the changed dataset before deploying; the updater never runs inside verification jobs. No paid verification API is used. No new runtime package was needed for Milestone 3; the implementation reuses ExcelJS and Node networking/crypto/DNS/TLS libraries.

See [MILESTONE-3.md](MILESTONE-3.md) for the exact migration, changed files, safeguards, load-test results, screenshots, and operational limits. The existing build/test/start commands above remain valid.
