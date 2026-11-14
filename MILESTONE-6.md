# CampaignOS Milestone 6

Implemented and validated locally on 12 November 2026. Source/Prisma checkpoint: `.checkpoints/before-milestone-6-20261111`. No Git repository is present. Existing SMTP, signed/SendGrid provider events, Gmail OAuth, consent, suppression and campaign approval/queue features were inspected and extended. Working environment files and customer records are preserved.

## Research before implementation

Reviewed current official Google documentation on 11 November 2026. Postmaster **v2** uses `domains.domainStats:query` with explicit metric definitions and date queries; compliance is a separate domain endpoint. Domain metadata needs `postmaster.domain`, while traffic/compliance use `postmaster.traffic.readonly`. This is a separate explicit OAuth grant from Gmail sending. Current v2 standard metrics include spam rate, authentication success and delivery errors; direct universal domain/IP reputation scores are not listed. Missing reports do not mean a good reputation.

References: [v2 query](https://developers.google.com/workspace/gmail/postmaster/reference/rest/v2/domains.domainStats/query), [metric definitions](https://developers.google.com/workspace/gmail/postmaster/reference/rest/v2/MetricDefinition), [date queries](https://developers.google.com/workspace/gmail/postmaster/reference/rest/v2/TimeQuery), [response schema](https://developers.google.com/workspace/gmail/postmaster/reference/rest/v2/QueryDomainStatsResponse), [domain authorization](https://developers.google.com/workspace/gmail/postmaster/reference/rest/v2/domains/get), [compliance](https://developers.google.com/workspace/gmail/postmaster/reference/rest/v2/domains/getComplianceStatus), [OAuth setup](https://developers.google.com/workspace/gmail/postmaster/guides/setup).

Google's [sender guidance](https://support.google.com/mail/answer/81126) recommends keeping its Postmaster spam rate below 0.1% and avoiding 0.3% or higher. That aggregate Gmail metric is different from CampaignOS recipient-specific complaint counts and denominators. Pixels cannot verify human reads, and API/SMTP acceptance does not prove recipient delivery or inbox placement.

## Delivered implementation (12 November 2026)

Continued the existing Next.js/NestJS/PostgreSQL application. The existing contact, consent, suppression, verification, campaign editor/revision/approval, SMTP queue and Google/Gmail implementations were already working; Milestone 6 analytics was previously a placeholder. Added the reporting pipeline and screens without replacing those modules. The checkpoint above preserves the pre-edit source and Prisma files; there is no Git history in this checkout. No payment processing, Docker, Prisma upgrade, environment overwrite, or customer-data reset was introduced.

The five user surfaces are Overview (executive panel), Analytics (workspace/campaign detail), Deliverability center, Sender reputation and Health alerts. Campaign studio has an eighth Analytics step. Desktop, tablet and phone layouts include dark/light themes, accessible dialogs and focus states, date/timezone/provider filters, cohort trend lines, current-state donut, failure/domain bars, evidence drilldowns, source definitions, pagination, real exports and explicit empty/unavailable states.

### Database and processing

The reviewed **additive** migration `20261111190000_deliverability_intelligence` is applied. All ten migrations are current. It adds analytics enums and eleven tables: `AnalyticsOutbox`, `AnalyticsSetting`, `AnalyticsEvent`, `AnalyticsRecipientProjection`, `CampaignAnalyticsAggregate`, `DomainHealthSnapshot`, `DeliverabilityAlert`, `TrackingLink`, `PostmasterConnection`, `PostmasterOAuthState`, and `ReputationSnapshot`. Tenant foreign keys, unique deduplication keys and reporting indexes are included. Lightweight triggers enqueue changed campaign recipients/attempts/provider events; existing recipients are enqueued for backfill. Original users, workspaces, contacts, recipient rows and provider/attempt evidence are retained.

One advisory-locked projector processes at most 250 outbox rows per transaction every two seconds. A transaction commits normalized facts, recipient projections, hourly aggregate deltas and outbox acknowledgment together. Retries and repeated provider events cannot increase unique-recipient totals. Each canonical recipient/type fact retains its earliest evidence timestamp, provider/message reference, source, confidence and sanitized evidence. Original provider events and attempts remain independently available. Hourly aggregate updates are combined per batch; dashboards read these aggregates, with only boundary-hour projections consulted for fractional timezone offsets. Queue lag and a safe projection error are visible. Owner/Admin reconciliation rebuilds derived projections and aggregates from preserved source evidence.

Reports select recipient cohorts by **queued date**, inclusive local calendar dates and an exclusive end converted with an IANA timezone. Defaults are 30 days UTC; the maximum is 366 days. Trend dates use the same cohort basis. A campaign event timeline instead filters actual occurrence dates. Outcomes overlap: a recipient can be deferred, accepted and later unsubscribed. The current-state donut is exclusive. These are deliberately different views.

### Exact metric definitions

Each API metric includes source, note, availability, numerator, denominator count and rate. Null/unavailable differs from supported zero. All counts are distinct recipients per fact, never retry counts.

| Metric | Definition | Displayed denominator |
| --- | --- | --- |
| Targeted | Durable prepared queue recipients in selected cohort; historical larger segment membership is not inferred | None |
| Eligible at preparation | Prepared recipients passed eligibility checks then; submission still rechecks current consent/suppression | Targeted |
| Queued now | Cohort recipients currently QUEUED | Targeted |
| Submitted | Durable submission marker or recorded transport response; includes uncertain attempts, excludes local capture | Targeted |
| SMTP accepted | SMTP success response with acceptance timestamp | All submitted; provider filter can restrict it |
| Gmail API accepted | Successful Gmail send response/message ID | All submitted; provider filter can restrict it |
| Confirmed delivered | Authenticated supported provider delivery event | SMTP accepted count; rate withheld because source coverage can be incomplete |
| Deferred | Ever deferred by transport or trusted provider | Submitted |
| Hard bounce | Explicit SMTP 5.1.1 or authenticated provider hard bounce | Submitted |
| Soft bounce | Explicit temporary mailbox code or authenticated soft bounce | Submitted |
| Rejected | Explicit provider/API/SMTP rejection, not necessarily invalid mailbox | Submitted |
| Failed | Durable failed attempt, including pre-submission or subsequently recovered attempts | Targeted |
| Confirmed complaint | Authenticated recipient-associated provider complaint | SMTP accepted count; rate withheld because coverage can be incomplete |
| Unsubscribed | Valid unsubscribe capability or authenticated provider event | Combined SMTP/Gmail accepted |
| Observed open/click | First non-obvious-bot tracking request per recipient/kind when explicitly opted in | Combined accepted; observation only |
| Local capture | Locally rendered MIME, no external submission | Targeted |
| Rate limited | Observed rate/quota/throttling response | Submitted |
| Uncertain outcome | Possible submission without definitive acceptance/failure | Submitted |

Rates are omitted for zero denominators, unsupported sources and counts larger than their denominator. Internal diagnostic bounce rate uses SMTP submissions; complaint rate uses SMTP acceptance, so Gmail acceptance cannot dilute it. Diagnostics apply configured minimum sample sizes. These are operational signals, not a universal reputation or inbox-placement score.

### Provider evidence, failures and DNS

Existing authenticated signed/SendGrid events provide delivery, complaint, unsubscribe and deferral evidence. Unknown source events cannot fabricate verified outcomes. Gmail send-only access proves API acceptance, not recipient delivery, complaints or inbox placement. Postmaster aggregate spam rates never become recipient complaint events or suppress specific contacts. Existing hard-bounce, complaint, consent and suppression protections remain active.

Failure categories distinguish explicit invalid recipient, temporary mailbox, mailbox full, authentication, throttling, DNS, content, policy and unknown failures. The UI includes distinct affected destination domains and a persisted suppression reason/source audit without recipient addresses. Ambiguous 5xx policy failures do not prove an invalid mailbox.

Domain rechecks use real bounded DNS queries in normal operation and persist one-hour snapshots/history: ownership TXT, SPF syntax/duplicates/direct lookup budget, configured provider-specific DKIM selectors and actual public-key validity, DMARC policy/alignment syntax, and inbound MX. DNS timeout/failure is UNKNOWN, never a fabricated failure or pass. Ownership loss pauses dependent jobs through existing readiness safeguards. Managers may recheck at most once per minute. Optional scheduled checks are off by default.

Limits: this is a publication check, not a full recursive SPF evaluator against a sending IP; nested lookup budgets and organizational-domain/PSL DMARC fallback are not inferred. Published DKIM keys do not prove that a message was signed or aligned. MX concerns inbound mail. Message alignment and inbox placement remain unavailable without corresponding evidence.

### Diagnostics and alerts

Evidence-based checks cover DNS missing/invalid/unknown/stale, relay connection/test version, Google reauthorization, supported event-source gaps, bounce/complaint/rejection thresholds, suspension, recorded sending health failures, seven-calendar-day volume changes and reported Google aggregate spam rate. Every diagnostic has severity, evidence, affected entity, explanation, checked time and a practical next action.

Persisted alerts deduplicate by workspace and issue key, retain first/last occurrence and occurrence count, support acknowledgment, resolve when evidence clears and reopen on recurrence. Active/resolved history and exports are available. Owner/Admin preferences configure thresholds, minimum samples, cooldown and tracking privacy policy. Notifications are in-app; no outbound alert email, push or external paging service is configured. History stores lifecycle timestamps/counts rather than a separate row for every evaluation.

### API routes

All workspace routes start with `/api/workspaces/:w`. Active tenant membership is required. Reports are available to active contributors; managers handle rechecks/evaluation/acknowledgment; only Owner/Admin change preferences, reconcile or authorize/disconnect Postmaster. Mutations validate origin. Per-actor/workspace read/write limits, bounded filters, strict settings and tenant lookups apply.

```text
GET   /analytics/overview
GET   /analytics/failures
GET   /analytics/campaigns/:id
GET   /analytics/campaigns/:id/events
GET   /analytics/settings
PATCH /analytics/settings
POST  /analytics/reconcile
GET   /analytics/exports?type=campaigns|events|bounces|domains|alerts&format=csv|xlsx
GET   /deliverability/domains
GET   /deliverability/domains/:id/health
POST  /deliverability/domains/:id/recheck
GET   /deliverability/diagnostics
GET   /deliverability/alerts
POST  /deliverability/alerts/evaluate
POST  /deliverability/alerts/:id/acknowledge
GET   /deliverability/reputation
POST  /deliverability/postmaster/:domainId/connect
POST  /deliverability/postmaster/:domainId/sync
POST  /deliverability/postmaster/:domainId/disconnect
```

Public routes are `GET /api/integrations/postmaster/callback` and `GET /api/public/tracking/:kind/:token`. Callback returns only a safe result and workspace reference. Tracking uses signed, expiring, server-stored capabilities. Exports are bounded at 10,000 rows (larger requests return 413), rate limited to four/minute, formula-neutralized for CSV/XLSX and omit recipient email addresses and credentials. Event pagination is bounded; large exports must be narrowed by date/provider/campaign.

### Optional Postmaster setup and limitations

Keep `ENABLE_POSTMASTER=false` until deliberately configured. Enable the Postmaster Tools API in the operator's Google Cloud project, configure the OAuth consent screen and authorized test users/verification as appropriate, and register the exact redirect URI below in a web OAuth client. The Google account must separately enroll/verify the domain in Postmaster and have permission to view its reports. CampaignOS also requires its existing enabled, verified sender domain.

Set these backend-only values through normal operator configuration (the implementation did not edit `backend/.env`):

```dotenv
ENABLE_POSTMASTER=true
POSTMASTER_OAUTH_CLIENT_ID=<operator-provided-client-id>
POSTMASTER_OAUTH_CLIENT_SECRET=<operator-provided-client-secret>
POSTMASTER_OAUTH_REDIRECT_URI=http://localhost:3000/api/integrations/postmaster/callback
```

Use the actual HTTPS application origin/callback in production. The existing `SMTP_CREDENTIAL_KEYS` / `SMTP_ACTIVE_KEY_ID` keyring must be configured and old keys retained during rotation. Restart backend after configuration, open Sender reputation as Owner/Admin, choose the verified domain and explicitly authorize Postmaster. Scopes are `openid`, `email`, `https://www.googleapis.com/auth/postmaster.domain`, and `https://www.googleapis.com/auth/postmaster.traffic.readonly`. No `gmail.send` or mailbox-reading permission is requested or reused.

Authorization uses single-use ten-minute state, PKCE S256, nonce, current session/browser/user/workspace/domain binding, verified identity and Google domain verification. Tokens are encrypted with tenant-bound authenticated encryption, redacted from responses and refreshed under a lock. Disconnect clears this connection's credentials and pending states, attempts remote revocation and retains reporting history. It does not disconnect Gmail sending.

Sync is explicit/manual with a one-hour cooldown, a bounded seven-day date query ending yesterday and at most five pages. Reports store actual v2 spam rate, SPF/DKIM/DMARC success, delivery-error metrics and available compliance data. Delayed/low-volume/missing reports, missing permissions, reauthorization, API errors and cooldown have explicit states. Direct domain/IP reputation scores are unavailable in the implemented v2 metric surface; there is no invented score. Production Google authorization and external report availability were **not live-tested** without customer credentials; mocked protocol and real local persistence/API flows were tested.

### Optional tracking, privacy and security

Tracking defaults off globally and per workspace. It requires all of: `ENABLE_ENGAGEMENT_TRACKING=true`, a separate random 32-byte base64 `TRACKING_SIGNING_KEY`, public HTTPS `TRACKING_PUBLIC_BASE_URL`, workspace privacy acknowledgment, explicit open/click flags, exact public destination-host allowlist and a newly saved/approved campaign revision containing the policy. Old approvals are never silently instrumented. Disabling policy takes effect immediately. Local capture is never instrumented.

Public capability URLs contain no plaintext recipient address; redirect targets are stored server-side and validated as HTTPS public hosts without credentials, sensitive token/email parameters or unsafe ports. Tokens bind the link ID and kind. Obvious scanners, prefetch and HEAD requests are excluded; sophisticated scanners/proxies remain possible. Requests prove neither human readership nor inbox placement. No raw IP or user-agent is stored. Optional tracking evidence/links expire using workspace retention (7ï¿½90 days, default 30) and bounded maintenance; signed provider history is retained. Derived counts are repaired after expiration. Public valid-token requests are rate limited without persisting IPs.

Normal analytics maintenance defaults on (`ANALYTICS_AUTOMATIC_ENABLED=true`). `ANALYTICS_DNS_RECHECK_ENABLED=false` leaves DNS polling off; manual rechecks remain available. Pause automatic processing only for controlled isolated tests/maintenance, since reports then require manual projection. No new runtime dependency was required; existing ExcelJS, Temporal and Google libraries were reused. Prisma remains 6.19.3.

## Validation results and disk-space incident

Validation used real local PostgreSQL with isolated `campaignos_test_*` schemas, actual Nest HTTP routes and Next production builds. DNS/Google/provider responses were controlled fixtures; automated tests sent **no real email**. Tests did not reset or recreate the public database. Retained QA schemas are intentionally not automatically deleted; they consume storage.

| Check | Actual result |
| --- | --- |
| Backend TypeScript / Nest build | Passed |
| Frontend TypeScript / Next production build | Passed; Next 15.5.29, root 96 kB / 199 kB first load |
| Prisma validation / migration status | Passed; 10 migrations current, Prisma 6.19.3 |
| Unit suites (`node --test test/*.test.cjs`) | 65 passed, 0 failed |
| M6 complete HTTP integration, including tracking retention and 10,000-recipient aggregation | 20 passed, 0 failed |
| M1–4 full regression (`test/integration.cjs`) | 29 passed, 0 failed; includes signup/login/workspaces/invitations/roles, audience/import/consent/suppression, verification and campaign lifecycle |
| M4 focused + Google/Gmail HTTP regression | 28 passed, 0 failed (10 campaign + 18 Google, including parent tests) |
| M5 focused sending HTTP regression | 16 passed, 0 failed; 10,000-capture subtest deliberately excluded from this run |
| Full browser regression | 18 passed, 0 failed: analytics 3, audience 2, campaigns 3, Google 4, sending 3, verification 3 |
| Retained disk-failed analytics fixture recovery | 1 passed; all 10,002 source recipient rows and 5 source events retained |

Node's integration totals above include their parent test. Do not add focused reruns to these totals as distinct coverage. Focused M6 checks were rerun after final source-availability presentation fixes; their final result is recorded below.

### Failed run, recovery and successful load tests

The original 10,000-recipient run **failed**, with PostgreSQL error `53100: No space left on device` when C: had zero bytes free. It is not recorded as a passing run. Its schema `campaignos_test_1794421107078` was retained without reset or source deletion. The operator freed disk space; subsequent checks confirmed 3,480,743,936 free bytes on C:, 118,795,976,704 on D:, a responsive SQL connection and database size 334,255,807 bytes.

The recovery test processed the retained outbox and verified **10,002 recipients before and after, 10,000 local captures, 2 submitted, 1 confirmed delivery, 5 original events preserved and zero pending changes**. Recovery took **4,502 ms** and the cached service report **97 ms**. See [machine-readable recovery evidence](docs/evidence/milestone-6/recovered-load.json).

A subsequent complete run succeeded (19 tests before the retention test was added): projection **81,672 ms**, cached HTTP report **33 ms**. The later full suite with retention and reconciliation fixes succeeded with **20 tests**, projection **153,974 ms** and cached HTTP report **50 ms**, against `campaignos_test_1794425912277`. The longer run overlapped other regressions; these are measured local timings, not production throughput guarantees. Its campaign assertion verifies 10,001 prepared recipients (10,000 synthetic local captures plus one original SMTP recipient), one submitted and fewer than 100 aggregate rows. A separate Gmail fixture accounts for the other workspace recipient. No recipient was sent to an external provider.

The independent 10,000-record email-verification regression also passed in **333,405 ms**. The previously completed M5 10,000-capture sending load test was not repeated in this M6 regression pass; its focused safety/queue regressions were rerun instead.

### Reproduction and local startup

Keep the existing PostgreSQL instance and `backend/.env`. Never use reset or force-reset commands. The M6 migration has already been applied here; other installations should review its additive SQL and use `npx prisma migrate deploy` once with a backup and adequate disk space.

```powershell
cd D:\campaign-os\backend
npm run typecheck
npx prisma validate
npx prisma migrate status
npm run test:analytics
npm run test:integration
npm run test:google
npm run test:campaigns
# Focused sending regression; the dedicated full script also includes the older load test.
node --test --test-skip-pattern='10,000-recipient synthetic capture' test/sending-integration.cjs
```

Start normally in separate terminals:

```powershell
cd D:\campaign-os\backend
npm run dev
```

```powershell
cd D:\campaign-os\frontend
npm run dev
```

Open `http://localhost:3000`; backend health is `http://127.0.0.1:4000/api/health`. Optional integrations and production tracking stay off until deliberately configured. `npm run build` followed by `npm start` can be used for production-build local preview. No package install or Prisma upgrade is needed for M6.

Browser tests use a separate production preview at port 3001 and controlled isolated APIs at ports 4011 (earlier milestones), 4012 (Google fixture transport) and 4013 (M6). Supply an existing isolated test schema to `test/serve-ui.cjs`, `test/serve-google-ui.cjs` or `test/serve-analytics-ui.cjs`; the scripts refuse a public schema. Do not point QA fixtures at customer data. Then:

```powershell
cd D:\campaign-os\frontend
npm run build
npm run start -- -p 3001
# In another terminal, with isolated API helpers running:
npx playwright test --output=test-results/regression-run
```

`test/resume-analytics.cjs` is deliberately restricted to the retained failed fixture; it is recovery evidence, not a general production maintenance tool. Use the authorized reconciliation API for normal derived-data repair.

### Screenshots and changed files

See [dark analytics](docs/evidence/milestone-6/analytics-dark.png), [light analytics](docs/evidence/milestone-6/analytics-light.png), [campaign timeline](docs/evidence/milestone-6/campaign-analytics.png), [deliverability](docs/evidence/milestone-6/deliverability.png), [DNS evidence](docs/evidence/milestone-6/domain-evidence.png), [sender reports](docs/evidence/milestone-6/reputation.png), [alerts](docs/evidence/milestone-6/alerts.png), [privacy preferences](docs/evidence/milestone-6/preferences.png), and [phone analytics](docs/evidence/milestone-6/phone-analytics.png). Screenshots contain controlled synthetic QA data, not production-provider claims. Additional tablet/phone screenshots are in the same folder.

[Source inventory and hashes](docs/evidence/milestone-6/source-changes.json) compare the source-only checkpoint with the final files. Core additions are `backend/src/analytics/*`, the additive Prisma migration/models, M6 unit/integration/recovery tests, `frontend/components/analytics/analytics-dashboard.tsx`, `frontend/app/analytics.css`, the Postmaster callback proxy and responsive browser tests. Existing module wiring, campaign revision policy capture/review, sending instrumentation and provider normalization were extended. README and root `.env.example` document configuration; environment credentials were not replaced.

### Remaining limitations

- No live customer Google Postmaster authorization, real-provider sending, inbox-placement experiment or production DNS configuration was performed. Optional integrations need operator credentials, Google domain enrollment/access and production HTTPS routing.
- Delivery and complaints require a supported authenticated provider event source. Gmail send-only acceptance cannot supply those outcomes. Direct universal/IP reputation scores remain unavailable.
- DNS checks have the SPF/alignment/organizational-domain limits described above. Analytics describes observed evidence, not guaranteed inbox delivery.
- Postmaster synchronization is manual and delayed reports may be absent at low volume. No automatic background Postmaster sync is configured.
- Tracking is optional observation, subject to scanner/proxy bias; retention removes only this optional engagement evidence. No recipient identification is exported unnecessarily.
- Alerts are in-app with lifecycle timestamps/counts. No email/push paging or separate occurrence-by-occurrence evaluation ledger is implemented.
- Maintenance currently evaluates at most 100 workspaces per tick and expires bounded tracking batches; larger deployments need pagination/partition scheduling, storage monitoring and operational capacity testing. A single advisory-locked projector favors correctness over unbounded parallel throughput.
- Export size is deliberately bounded. Historical reports are limited to recorded preparation/evidence; no missing historical audience membership, human engagement or provider report is fabricated.
- The source checkpoint is not a PostgreSQL backup. QA schemas and source evidence are retained; the operator should schedule backups and monitor C: disk space. No customer records were deleted to solve the storage incident.

Final review results: **19/19 focused M6 API tests** passed after campaign/provider unavailable-value fixes, and **3/3 M6 browser tests** passed again against the rebuilt frontend. Two temporary assertion-placement mistakes in added tests were corrected before this final pass. Prisma live-database-to-model comparison returned **No difference detected**. Latest read-only health returned `healthy=1`, database size **468,645,567 bytes** including retained QA schemas, and zero pending public analytics changes. Latest free-space check: **2,491,371,520 bytes on C:** and **118,772,277,248 on D:**. No reset, environment overwrite or source-record deletion was used. [Structured validation results](docs/evidence/milestone-6/validation.json) retain these measurements separately from the failed disk-full run.

Local runtime restored after QA shutdown: frontend `http://localhost:3000` and backend `http://127.0.0.1:4000/api/health` both returned **HTTP 200**. Temporary QA listeners were stopped. Runtime processes explicitly keep external sending, Gmail live sending, Postmaster, engagement tracking and periodic DNS polling off; environment files were left unchanged. Normal analytics projection is enabled. The read-only `node scripts/analytics-status.cjs` command reports storage/connectivity, retained public recipient/event counts and pending analytics without exposing credentials.
