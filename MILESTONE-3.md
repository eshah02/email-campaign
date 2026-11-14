# CampaignOS — Milestone 3 completion report

## Scope and preservation

Implemented directly in `D:\campaign-os`, extending Milestones 1–2. Git history was unavailable (`git status` reported no repository), so source/schema/tests/manifests were copied to `.checkpoints/before-milestone-3-20261110-192657` before substantial changes. The existing contact import parser, PostgreSQL job approach, authentication, membership roles, UI tokens, Inter font, dialogs, and table components were reused.

No working `.env` file or credential was overwritten. Existing accounts, workspaces, memberships, contacts, and suppression records were preserved. No reset, Docker, paid mailbox-verification API, payment processing, or campaign sending was added. Prisma remains 6.19.3.

## Architecture

`VerificationController` authenticates the existing signed session and active workspace membership, enforces role permissions and distributed API limits, and exposes private job/result/export routes. `VerificationService` validates sources, deduplicates, creates persistent records transactionally, coordinates bounded workers, commits evidence/counters/contact updates, and provides progress/control APIs.

The pipeline consists of:

1. Single-mailbox parsing; surrounding whitespace removed; local-part case preserved; IDNA domain normalization. Quoted ASCII local parts are supported. SMTPUTF8 local parts are explicitly `UNKNOWN` as unsupported, rather than declared invalid solely for being internationalized.
2. DNS/MX lookup with priority ordering, Null MX and implicit A/AAAA fallback, NXDOMAIN versus resolver/transport failures, short negative caching, and bounded TTL-based reuse.
3. Versioned local disposable-domain lookup and role-prefix signals.
4. Optional authorized SMTP: pinned public IP resolution, distributed capacity, greeting/EHLO, STARTTLS, certificate validation, MAIL FROM, RCPT TO, sequential RSET/QUIT, and guaranteed cleanup. No DATA or body.
5. Conservative classification with separate signals, explanations, sanitized attempt metadata, heuristic confidence, and verification timestamp.

The default DNS transport tries system DNS and falls back to the fixed Google Public DNS HTTPS endpoint on transport failures within the DNS budget. This machine refused system resolver connections; live HTTPS DNS checks succeeded. No recipient local parts are sent to DNS. HTTPS can be disabled or explicitly selected with `VERIFY_DNS_TRANSPORT`.

### Classification contract

| Result | Meaning |
| --- | --- |
| VALID | RCPT accepted, current operator-attested non-catch-all evidence, no disposable/role risk; never proof of delivery |
| INVALID | Malformed supported address, NXDOMAIN, Null MX, no mail route, or explicit RCPT recipient-not-found enhanced evidence |
| RISKY | Disposable domain, role address, or catch-all evidence; may still be deliverable |
| UNKNOWN | Insufficient evidence, basic routing-only checks, unsupported SMTPUTF8, policy restrictions, ambiguous SMTP, TLS or DNS uncertainty |
| ERROR | Internal engine failure after eligible retries; no mailbox conclusion |

Signals include syntax/domain/MX/Null MX, disposable/role flags, SMTP checked/accepted/code/enhanced-code/state, catch-all state, reason, confidence, and timestamp. Confidence scores measure evidence strength, not delivery probability. Catch-all is never inferred from a single acceptance. No random recipient probes occur. Owner/admin-attested external evidence requires a reference and expiry within seven days; it remains clearly labeled as operator attestation.

## Durable processing and network safeguards

- At most 10,000 input rows per job, 5 MB files, 100 columns, five unfinished jobs per workspace, bounded worker concurrency (default eight).
- PostgreSQL advisory locks and record leases coordinate claims across processes. Default record leases last 120 seconds, extended when configured network deadlines require it. Expired leases permit restart recovery.
- Results, attempt history, counters, and conditional contact updates commit together. Lease tokens reject stale worker commits. Job completion requires all records to reach terminal states.
- Pause prevents new claims; in-flight checks finish. Cancellation terminalizes pending records and cooperatively aborts active sessions through one-second job-state monitoring. Cancelled records do not receive a false verification timestamp.
- At most three eligible attempts use delayed exponential backoff and jitter. Capacity waits do not consume an attempt. Policy blocks are not automatically retried.
- Transient DNS failures are cached for only one second, shorter than the earliest retry delay, so a retry performs a fresh lookup rather than replaying the cached failure.
- Global SMTP connections default to ten; recipient-domain and MX-host connections to one each. Global starts are spaced by 500ms and domain/MX starts by five seconds. Database leases expire after crashes. Destination cooldowns and a three-failure circuit breaker prevent aggressive retries; explicit provider policy blocks persist for operator review.
- DNS 3s, TCP/greeting/command 5s, recipient 8s, session 20s by default. Sockets, listeners, timers, and capacity leases are released on ordinary success, failure, timeout, and cancellation.
- SMTP is disabled by default at both infrastructure and workspace levels. Operator-controlled EHLO/sender identity and exact authorized recipient domains are required before workspace admins can enable it.
- SMTP destinations must resolve exclusively to public IPs; private, loopback, link-local, mapped, documentation, multicast, transition, and other reserved ranges are rejected conservatively. Connections use the checked IP directly; TLS validates the MX hostname. No arbitrary destination ports or HTTPS resolver URLs come from API clients.
- SMTP evidence stores codes/state/reason, not raw protocol transcripts containing recipient text. No SMTP credentials are returned to clients. Result routes/exports use private, no-store cache headers.

Redis/BullMQ is unnecessary for this implementation. Workers run with the NestJS API and use the existing local PostgreSQL installation. No extra service or Docker setup is required.

## Database migration

Applied `backend/prisma/migrations/20261110150000_verification_engine/migration.sql` successfully. It is additive:

- Retains the existing `VerificationJob` and `EmailRecord` tables and all prior enum values.
- Adds VALID/INVALID/ERROR enum values, job provenance/counters/timestamps, per-record evidence, retry state and leases, and contact verification timestamps/evidence.
- Adds `VerificationAttempt`, `DomainVerificationCache`, `VerificationSetting`, `SmtpLease`, and `VerificationDestination`.
- Adds tenant-safe attempt/contact relations, a contact-workspace CHECK constraint, creator references, and claim/status/contact indexes. Deleted contacts detach optional verification references rather than deleting historical verification evidence.
- Database-to-schema diff is empty; migration status reports all four migrations applied. No rows or tables were deleted by the migration.

The domain cache and SMTP destination/lease tables contain shared public DNS/network scheduling data. Customer job/record/attempt/settings data retain workspace ownership. A verification result can update only a contact in the same workspace with its unchanged email, without changing consent or suppression.

## Interface

Email verification is an active sidebar module with workspace statistics, seven-day job-cohort activity, job history, source/depth wizard, progress/control cards, searchable/sortable/paginated results, filtered CSV/XLSX downloads, and a keyboard-accessible evidence drawer. SMTP limits and the future credit/billing placeholder are explicit. The new interface uses the existing dark/light design tokens and responsive shell.

Sources include pasted addresses, validated CSV/XLSX uploads with column mapping/preview, selected workspace contacts, whole segments, and contacts stale for 30 days. Contacts show verification status/date, filters, individual/bulk verification, and evidence; segments have a verification action. Engine settings are owner/admin-only. Counts come from the backend; no dashboard success data is hardcoded.

A pre-existing malformed contributors CSS class and misplaced suppression pagination markup were corrected while integrating the navigation. Milestone 1–2 browser workflows continue to pass.

## Permissions and APIs

All active members can view jobs/results. Owner/Admin/Campaign Manager can enqueue, pause/resume, and cancel. Owner/Admin/Campaign Manager/Analyst can export; Editor cannot. Only Owner/Admin can change SMTP/catch-all settings.

Prefix: `/api/workspaces/:workspaceId/verification`.

```text
GET   /summary
GET   /settings
PATCH /settings
POST  /preview
POST  /jobs
GET   /jobs
GET   /jobs/:jobId
GET   /jobs/:jobId/results
GET   /jobs/:jobId/results/:recordId
POST  /jobs/:jobId/pause
POST  /jobs/:jobId/resume
POST  /jobs/:jobId/cancel
GET   /jobs/:jobId/export
POST  /contacts
```

Read limits: 240 requests/minute per user/workspace. Mutation limits: 20/minute. Quotas are coordinated through PostgreSQL, not process memory. Cross-workspace resource access is rejected even when an ID is known. Exports use current search/status filters, backpressure, CSV formula neutralization, and typed XLSX strings.

## Environment and dataset

The `.env.example` lists every new optional variable. Defaults work for basic verification. Existing `backend/.env` is never replaced by the application or setup scripts.

```text
VERIFY_WORKERS
VERIFY_DNS_TIMEOUT_MS
VERIFY_DNS_TRANSPORT          auto | system | doh
VERIFY_DNS_SERVERS            optional system resolver IP list
VERIFY_MAX_ATTEMPTS
VERIFY_SMTP_ENABLED           false by default
VERIFY_SMTP_EHLO
VERIFY_SMTP_MAIL_FROM
VERIFY_SMTP_ALLOWED_DOMAINS
VERIFY_SMTP_BLOCKED_DOMAINS
VERIFY_SMTP_REQUIRE_TLS
VERIFY_SMTP_GLOBAL_LIMIT
VERIFY_SMTP_DOMAIN_LIMIT
VERIFY_SMTP_MX_LIMIT
VERIFY_SMTP_GLOBAL_INTERVAL_MS
VERIFY_SMTP_INTERVAL_MS
VERIFY_TCP_TIMEOUT_MS
VERIFY_GREETING_TIMEOUT_MS
VERIFY_COMMAND_TIMEOUT_MS
VERIFY_RECIPIENT_TIMEOUT_MS
VERIFY_SESSION_TIMEOUT_MS
```

The bundled disposable snapshot contains 10,181 exact-match domains from upstream commit `ba992a0b4c867db3ff39605696bb7de9fbb2e11f`; its SHA-256 and license are retained. Operator additions/removals are in `disposable-overrides.json`. `npm run verification:dataset` deliberately fetches a version-pinned replacement; it never runs automatically inside a verification job. Review changes and restart workers after updates. No new runtime dependency was added in Milestone 3.

## Verification executed

- Backend production compilation and frontend production build passed.
- Backend/frontend TypeScript checks passed.
- Prisma validation passed; all migrations applied; schema diff empty.
- **27 unit/protocol tests passed**, including existing contact/parser coverage, IDNA/case handling, malformed addresses, DNS/MX/Null MX/fallback/timeouts, dataset false positives, role signals, conservative classification, public-IP/DNS pinning, bounded HTTPS DNS parsing, mock SMTP 250/450/550/252/policy replies, refused/timeout connections, cancellation, multiline replies, STARTTLS failures, untrusted certificates, and no DATA commands.
- **19 isolated HTTP integration scenarios passed** (20 Node tests including the parent), covering Milestones 1–2 plus verification roles/isolation, uploads, safe CSV/XLSX exports, pause/resume/cancel, expired-record recovery, contact/segment consent preservation, connection leases/policy cooldowns, delayed retries, request limits, and a complete 10,000-record job.
- The initial full 10,000-record synthetic run completed in **222,093ms** on this Windows/PostgreSQL environment. Every row was a distinct invalid synthetic address processed by the real syntax pipeline, so no external DNS/SMTP batch traffic was generated. Counters and all 10,000 terminal rows were asserted. This measures local persistence/worker throughput, not remote SMTP throughput.
- The final full integration rerun also passed all 19 scenarios; its 10,000-record job completed in **221,376ms**.
- **Five Playwright tests passed**, including existing audience workflows, verification job creation/completion, evidence drawer, filtered CSV/XLSX downloads, dark/light themes, tablet 820px and mobile 390px viewport containment, upload preview, and keyboard Escape/focus behavior. Responsive overflow found during testing was fixed before the passing run.
- Small live DNS-only checks, outside sandbox restrictions, returned Gmail MX records, `example.com` Null MX, and NXDOMAIN for a nonexistent `.invalid` name. No real third-party recipient SMTP probes were performed.

Tests use unique `campaignos_test_<timestamp>` PostgreSQL schemas and leave them for inspection. No test customer data was inserted into the public application schema. Self-signed test certificates under `backend/test/fixtures` are deliberately untrusted loopback fixtures, not operator keys.

Screenshots of the explicitly isolated QA workspace:

- [Dark dashboard](docs/evidence/milestone-3/dashboard-dark.png)
- [New-job wizard](docs/evidence/milestone-3/job-wizard.png)
- [Evidence drawer](docs/evidence/milestone-3/result-evidence.png)
- [Light results](docs/evidence/milestone-3/results-light.png)
- [Tablet](docs/evidence/milestone-3/tablet-dashboard.png)
- [Mobile](docs/evidence/milestone-3/mobile-dashboard.png)

## Changed files

Modified:

```text
.env.example
README.md
backend/package.json
backend/prisma/schema.prisma
backend/src/module.ts
backend/src/saas.controller.ts
backend/test/integration.cjs
backend/test/serve-ui.cjs
frontend/app/layout.tsx
frontend/components/campaign-dashboard.tsx
frontend/components/ui/dialog.tsx
```

Added:

```text
MILESTONE-3.md
backend/prisma/migrations/20261110150000_verification_engine/migration.sql
backend/src/verification/dns-transport.ts
backend/src/verification/smtp.ts
backend/src/verification/verification-core.ts
backend/src/verification/verification.controller.ts
backend/src/verification/verification.service.ts
backend/data/disposable-domains.json
backend/data/disposable-overrides.json
backend/data/DISPOSABLE-LICENSE.txt
backend/scripts/update-disposable.cjs
backend/test/verification-core.test.cjs
backend/test/verification-doh.test.cjs
backend/test/verification-smtp.test.cjs
backend/test/fixtures/README.md
backend/test/fixtures/smtp-cert.pem
backend/test/fixtures/smtp-key.pem
frontend/app/verification.css
frontend/components/verification/verification-dashboard.tsx
frontend/test/verification.spec.ts
docs/evidence/milestone-3/dashboard-dark.png
docs/evidence/milestone-3/job-wizard.png
docs/evidence/milestone-3/result-evidence.png
docs/evidence/milestone-3/results-light.png
docs/evidence/milestone-3/tablet-dashboard.png
docs/evidence/milestone-3/mobile-dashboard.png
```

## Run without Docker

```powershell
cd D:\campaign-os\backend
npx prisma validate
npx prisma migrate deploy
npx prisma generate
npm run dev
```

```powershell
cd D:\campaign-os\frontend
npm run dev
```

Keep PostgreSQL running. Backend: http://127.0.0.1:4000. Frontend: http://localhost:3000. Stop the backend before Prisma generation if Windows reports a DLL lock. The README contains full test commands, isolated browser setup, all environment descriptions, role rules, and SMTP enablement instructions.

## Operational limits and remaining scope

- SMTP is intentionally off until the operator supplies authorized infrastructure and an owner/admin enables the workspace. No outside receiver was probed during verification of this milestone. Real-provider port-25 reachability and acceptance remain deployment-specific checks.
- Basic routing evidence cannot establish mailbox existence. Catch-all evidence is operator-attested and time-limited, not independently validated by random enumeration. SMTPUTF8 local-part probing is unsupported and clearly `UNKNOWN`.
- Disposable detection is a maintained risk list, not exhaustive proof. Exact matching deliberately avoids assuming every unlisted subdomain is disposable. Operator exclusions handle false positives.
- Worker processing runs with the API. There is no separate Redis service or worker dashboard, and process restarts wait for record lease expiry before reclaiming interrupted work. Pause/cancel controls are functional; in-flight cancellation is cooperative, not instantaneous across processes.
- Activity bars represent processed records grouped by job creation day, labeled as such. Large per-workspace history is paginated; the seven-day overview reads at most 1,000 job cohorts.
- Existing production-authentication hardening and dependency advisories documented in Milestone 2 remain. This work did not silently upgrade frameworks or Prisma.
- No payment processing, subscriptions, campaign sending, unsubscribe-link delivery, SMTP relay authentication service, or Milestone 4 work was added.

## Primary technical references

[SMTP semantics](https://www.rfc-editor.org/rfc/rfc5321.html), [Null MX](https://www.rfc-editor.org/info/rfc7505/), [IANA special IPv6 ranges](https://www.iana.org/assignments/iana-ipv6-special-registry), [Google Public DNS JSON API](https://developers.google.com/speed/public-dns/docs/doh/json), and the [upstream disposable-domain dataset](https://github.com/disposable-email-domains/disposable-email-domains).
