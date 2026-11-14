# Milestone 8 — Audience intelligence and controlled experiments

Implemented in the existing CampaignOS checkout on 2026-11-13. The original audience page remains available; **Audience intelligence**, **Experiments**, and **Optimization** use the existing workspace shell and themes. No billing, Docker, new application, or Prisma upgrade was introduced.

## Safety and inspection

There is no Git repository in this checkout. The source-only recovery checkpoint is `.checkpoints/before-milestone-8-20261113`; it contains the previous source, migrations, test helpers, manifests, lockfiles, environment example, README and milestone reports. It excludes actual environment files, credentials, database storage, dependencies and build output.

The baseline has functioning M1–7 modules: flat saved filters; contact/consent/suppression data; verification; campaign documents, revisions and approvals; leased delivery queues; owned SMTP/Gmail adapters; attributed analytics; immutable automation releases. This milestone extends those components instead of replacing them. Milestone 7.5 authentication/account-security work was not present in the inspected source and is not implemented by this milestone.

PostgreSQL health was verified with `SELECT 1`, `current_setting('data_directory')` and storage checks. It uses `D:/PostgreSQL/18/data`. No PostgreSQL service configuration, credential or actual `.env` file is written by this implementation. No reset, database recreation, destructive migration, real Gmail send or external SMTP campaign occurs in testing. Existing test schemas are retained; this milestone uses bounded synthetic schemas rather than customer fixtures.

## Architecture

1. `audience/rules.ts` compiles validated nested rules into parameterized Prisma `ContactWhereInput` predicates. Existing campaign, delivery, verification and automation callers reuse its exported compatibility function.
2. `AudienceService` supplies scoped CRUD, explicit static membership, reference validation, count/sample previews and bounded population observations.
3. `ExperimentService` owns drafts, review, approved snapshots, deterministic assignments, lifecycle controls and evidence-based decisions. PostgreSQL transactions serialize launches and persist assignments before delivery becomes visible.
4. `SendingService` remains the only dispatcher. Experiment jobs use a distinct dispatch scope and the existing provider adapters, quotas, consent mutex, suppression lookup, signed events, retry rules and UNKNOWN handling.
5. Results aggregate durable assignments, recipients and attributed analytics events. Optimization reads actual health alerts and audience/journey records. No predictions or invented engagement are generated.

## Additive migration

`20261113010000_audience_experiments` adds:

- `Experiment`: workspace/campaign, lifecycle, draft version, analysis plan, server seed, author/reviewer and timestamps.
- `ExperimentVariant`: two labeled allocations with immutable content/sender/audience snapshots and optional explicit send times.
- `ExperimentAssignment`: unique `(experimentId, contactId)` assignment, variant, recipient reference and consent evidence at assignment.
- `ExperimentDecision`: immutable reviewer, rationale, method and complete evidence snapshot.
- Nullable `CampaignSendJob.experimentVariantId` and composite tenant-safe foreign keys/indexes. Existing jobs retain their original dispatch scope.
- `Contact.suppressed`, an indexed derived boolean. Insert/update contact and insert/delete suppression triggers maintain it in the same transaction. Existing suppression records initialize only this derived column; profiles and consent evidence are preserved. Actual dispatch still checks the suppression table directly.
- Contact update-date and consent-event date indexes for supported filters/insights.
- Triggers reject edits/deletions of published variants, persisted assignments and decisions, and changes to an approved experiment's plan/seed/snapshot. A planned horizon cannot change after launch.

The migration is transactional. An isolated migration test caught malformed SQL delimiters before applying it to the existing schema; that isolated attempt rolled back. The delimiter was corrected and the complete isolated suite subsequently passed. No reset or destructive migration recovery was used. The migration was applied successfully to the existing schema. Before/after counts match: 4 users, 2 workspaces, 3 memberships, 2 invitations, 1 campaign and 1 revision, with every other inspected record count preserved. The derived suppression check found zero inconsistencies. `backend/.env` remained unchanged. Full counts are in `docs/evidence/milestone-8/migration.json`.

## Segments

Dynamic rules support nested AND/OR groups. Defaults: 50 total nodes (groups count toward the bound), depth 5, bounded values, no executable expressions, allowlisted operators and fields. Environment limits are clamped to safe maxima. Workspace scope remains an outer predicate. References to campaigns, workflows and static segments are checked against active workspace data in the advanced APIs.

| Data | Supported predicates |
| --- | --- |
| Email, first/last name, company, country, source, consent source | Case-insensitive equals, contains, starts-with, not-equals |
| Status | SUBSCRIBED, UNSUBSCRIBED, PENDING, BOUNCED, COMPLAINED |
| Suppression | Exact boolean derived from actual suppression records |
| Created/updated, consent and verification dates | Before/after valid ISO dates; nullable consent/verification dates also support explicit existence in the API |
| Custom fields | String equals/contains; numeric greater/less; boolean equality; bounded safe top-level JSON keys |
| Tags | Has / does not have / any / all selected normalized names |
| Static segments | Member / not member using existing SegmentMember relations |
| Verification | Classification/date, observed syntax, MX, disposable and role booleans; missing JSON evidence is not false |
| Campaign activity | Actually targeted, submitted, provider/relay accepted, delivered, hard bounce, unsubscribed, observed open/click; scoped recipient/event relations |
| Automation activity | Enrolled, completed, failed, completed supported step, successful add-tag step using M7 records |

No independent list model is invented: explicit static segments use the existing membership table. A successful add-tag step is the definition of “tagged by automation,” including an idempotent upsert of an existing tag. Negative engagement rules are intentionally absent: missing tracking is not proof of non-engagement.

Previews use database counts and stable `(createdAt DESC, id ASC)` pagination with 25 contacts per page, a five-second PostgreSQL statement timeout and a bounded transaction. Only the page's suppression reasons are fetched. No entire contact table is loaded and filtered in memory. Lists return 25 saved segments per page without per-segment count queries. Previews are uncached and display their calculation time; current counts are never guaranteed final recipients. Saved-segment population observations are added to the audit trail at most once every five minutes on preview. Earlier history is not backfilled or inferred.

Static membership supports add/remove batches of up to 500 workspace contact IDs, duplicate-safe insertion, preview, rename, duplicate and guarded deletion. Campaign revision snapshots now preserve static membership predicates instead of treating a static segment as the whole workspace. Campaign-linked segments cannot be deleted through the advanced endpoint.

## Experiments and delivery

The nine-step wizard saves/resumes drafts and supports subject, preheader, content, sender display name and explicit send-time comparisons. Content variants reuse the existing block editor and canonical renderer. Backend-rendered side-by-side desktop/mobile previews use sandboxed iframes and sample personalization. Only the chosen variable changes; other content/sender metadata comes from the approved source revision.

Lifecycle:

```text
DRAFT → IN_REVIEW → APPROVED → RUNNING or SCHEDULED
RUNNING / SCHEDULED ⇄ PAUSED
active → CANCELLED
after the prespecified horizon: active → COMPLETED or INCONCLUSIVE by manual review
```

Editing an unpublished draft invalidates review and increments an optimistic version. Approval freezes both variants and the analysis plan; editing a published experiment requires duplication and fresh review. Source revision approval, source approver authority, experiment approver authority, workspace separation of duties, sender/relay versions and sending readiness remain enforced. Only two variants are implemented; schema relations can represent additional variants later, but no untested multivariate logic exists.

The server generates 32 random bytes per experiment. HMAC-SHA256 keyed by that seed hashes each contact UUID. The first unsigned 32-bit word divided by `2^32` is compared with the prespecified A allocation; otherwise the contact receives B. This is independent Bernoulli assignment, so actual group counts need not exactly equal requested percentages. Seed values are withheld from API responses. A workspace launch mutex and experiment mutex protect concurrent starts. Unique assignment and variant-job constraints make retries idempotent.

Launch freezes a bounded population (maximum 10,000, additionally bounded by workspace/provider limits), filters current consent/suppression, and stores assignments plus recipient records and variant jobs in one transaction. Consent/suppression can exclude someone later; retries never reassign them. Approval freezes dynamic rule JSON. Static membership is evaluated at launch. A cancelled experiment cannot be restarted to send another variant.

Approved experiment snapshots are queued through the existing `CampaignSendJob`/`CampaignRecipient` infrastructure. Regular campaign controls and finalization do not overwrite the source campaign lifecycle for experiment jobs. Transport submission holds the experiment mutex before the existing consent mutex, and rechecks experiment state immediately before submission. Pause/cancel stops future submissions after the control transaction takes that mutex; already submitted messages cannot be recalled. Horizon expiry blocks new dispatch. Provider limits, Gmail account quotas, suppression, one-click unsubscribe, signed provider events and conservative crash recovery remain shared. Possible acceptance becomes UNKNOWN and is not blindly resent.

`EXPERIMENT_ENGINE_ENABLED` never enables real sending. External modes require the existing platform/provider switches and readiness checks. CAPTURE requires `{ simulation: true }` explicitly and all UI/results identify it as local testing. A capture is not delivery, acceptance, open or click performance.

## Measurement and statistics

One binary primary metric is prespecified: DELIVERED, CLICKED, OPENED, HARD_BOUNCE, UNSUBSCRIBED or COMPLAINT. All other metrics are descriptive. The assigned population is the intention-to-treat denominator. Source analytics events are deduplicated per recipient/type by the M6 pipeline, scoped through each experiment variant job, and bounded by the planned outcome horizon. Recipient submission-start timestamps are distinct from acceptance; Gmail send success is never delivery.

Wilson score intervals use z = 1.959963984540054. The difference interval combines the individual Wilson distances using Newcombe's uncorrected method for independent proportions. See [Newcombe's original paper](https://pubmed.ncbi.nlm.nih.gov/9595617/). The report includes sample sizes, observed rates, B–A absolute difference, relative difference (undefined at zero A baseline), and 95% difference bounds where data exists. Zero-event and unequal-allocation cases are covered in unit tests.

The sample gate (30–10,000 assigned per variant) and window (1–2160 hours after the final planned send time) are declared before approval. The minimum sample gate is not a power calculation. Intervals shown while collecting data are descriptive, with no repeated-peeking winner declaration. Additional metrics are exploratory and receive no independent “significance” claims.

This installation cannot attest complete downstream outcome coverage for every provider. Therefore automatic winner selection is unavailable. Even when observed events permit descriptive intervals, the dashboard withholds a statistical winner and identifies unverified coverage. No-event sources show Data unavailable; missing tracking never proves no human engagement. Opens can include privacy proxies/cache; clicks can include security scanners.

After the horizon, an authorized manager may record A, B or INCONCLUSIVE manually with a substantive rationale and explicit confirmation. This is an auditable business decision, not a claim of statistical significance. The exact evidence is persisted immutably; the decision stops future dispatch and never fans a winning variant out to remaining recipients.

## API

All paths below are prefixed `/api/workspaces/:workspaceId`. Authentication and active membership are required. Reads set `Cache-Control: private, no-store`. Mutations use existing exact-origin protection. Per-actor/workspace limits are 300 reads or 80 writes per minute; CSV exports have an additional four-per-minute gate.

| Method | Path | Purpose |
| --- | --- | --- |
| GET, POST | `/segments/advanced` | Paginated list / dynamic or static create |
| GET | `/segments/advanced/options` | Scoped rule references |
| POST | `/segments/advanced/preview` | Real count, eligibility, samples, reasons, pagination |
| PATCH, DELETE | `/segments/advanced/:id` | Edit / delete when unused |
| POST | `/segments/advanced/:id/duplicate` | Copy rules or managed membership |
| POST | `/segments/advanced/:id/members` | Explicit static add/remove |
| GET | `/segments/advanced/:id/history` | Last 50 scoped audit observations |
| GET, POST | `/experiments` | Paginated list / create draft |
| GET | `/experiments/options` | Campaign, segment, metric and type options |
| POST | `/experiments/preview` | Canonical safe variant rendering |
| GET, PATCH | `/experiments/:id` | Detail / optimistic draft save |
| POST | `/experiments/:id/duplicate` | New draft and seed |
| POST | `/experiments/:id/validate` | Saved-draft validation |
| POST | `/experiments/:id/request-approval`, `/approve` | Review lifecycle |
| POST | `/experiments/:id/start` | Atomic launch / explicit capture confirmation |
| POST | `/experiments/:id/pause`, `/resume`, `/cancel` | Shared dispatcher controls |
| GET | `/experiments/:id/results`, `/export` | Real outcomes / formula-safe aggregate CSV |
| POST | `/experiments/:id/decision` | Manual post-horizon decision |
| GET | `/optimization/recommendations` | Explainable, timestamped evidence/actions |
| GET | `/optimization/audience?days=30` | Current distributions and bounded history |

OWNER/ADMIN manage all features. CAMPAIGN_MANAGER can manage audiences/experiments and approve/start/review using the existing campaign policy. EDITOR can manage audience data and experiment drafts/request review, but cannot approve/start/control/decide/delete protected records. ANALYST is read-only apart from a rate-limited calculation/preview request. Backend enforcement is independent of UI visibility.

## Configuration

Only implemented settings are added to `.env.example`; actual `.env` remains untouched:

```dotenv
EXPERIMENT_ENGINE_ENABLED=false
EXPERIMENT_MAX_VARIANTS=2
EXPERIMENT_MAX_ACTIVE_PER_WORKSPACE=10
SEGMENT_MAX_RULES=50
SEGMENT_MAX_DEPTH=5
```

Deliberately configure the experiment flag and restart to process approved experiments. Keep external SMTP/Gmail switches independent and off until authorized live testing. Scheduled send-time variants use explicit ISO offsets; geography/timezone differences can confound interpretation and are explained in the UI.

## Validation and evidence

Current verified results:

- 93 unit tests passed (12 new segmentation/statistics tests).
- 21 M8 integration checks passed (20 scenarios plus parent), including all five variant types, review, tenant/role/origin denial, immutable snapshots/decisions, external flags, queue controls, post-assignment unsubscribe, UNKNOWN recovery and restart durability.
- 112 API regression checks passed across Milestones 1–7. Their separate legacy 10,000-record loads were excluded; M8's dedicated load ran independently.
- Backend/frontend TypeScript checks passed on the final source; both production builds passed. The frontend root is 98.3 kB / 201 kB first load, with new studios loaded lazily. Prisma 6.19.3 validation passed, 13 migrations are current and the live schema diff returned ?No difference detected.?
- Final focused rerun: 48 API checks passed after the compatibility and UI-support changes (M8 plus core M1?4; the already-passed large load was excluded from this rerun).
- All 25 browser checks passed: 21 existing M1?7 checks and 4 M8 checks, covering nested groups/real previews, approval and explicit capture launch, pause/resume, unavailable outcomes, content editor/templates/draft resume, sandboxed mobile comparison, optimization, desktop/tablet/phone and dark/light themes. The browser confirms premature manual decisions are disabled; the integration test advances a controlled application clock to verify post-horizon decision persistence without changing database timestamps.
- Dedicated 10,000 fixture: schema `campaignos_test_1794560237037`; 10,000 matched, 10,000 assigned; A 4,914 / B 5,086; segment preview 247 ms; concurrent idempotent assignment 18,982 ms; report aggregation 89 ms; 10,000 recovered after application restart; zero duplicate assignments and zero external emails. Disk checked immediately before the fixture: C 806,412,288 bytes, D 117,509,652,480 bytes. This is a local functional load measurement, not a production throughput guarantee.

Files under `docs/evidence/milestone-8` contain actual load, migration and validation JSON, source-change hashes and synthetic screenshots. Browser tests use the real isolated API on 4015 and production-build Next preview on 3001. Initial browser tests exposed a grid min-content overflow and an overly broad synthetic test audience. The layout and test targeting were corrected; the final full browser suite passed with no horizontal page overflow at 1440, 820 or 390 px. No application console errors occurred in the new desktop lifecycle test.

Reproduce:

```powershell
cd D:\campaign-os\backend
npm run test:experiments
npm run typecheck
npm test
npx --no-install prisma validate
npx --no-install prisma migrate status

cd D:\campaign-os\frontend
npm run typecheck
npm run build
npx --no-install playwright test test/experiments.spec.ts --output=test-results/m8-check
```

The integration runner creates an explicitly named synthetic schema, deploys migrations there and disables real sending. The browser helper requires `TEST_SCHEMA=campaignos_test_<digits>` and refuses the public/customer schema. QA records and screenshots contain synthetic example.test addresses only.

## Remaining operational limits

- Live SMTP/Gmail experimentation is unverified; tests never send real campaigns. Provider delivery/engagement coverage is not guaranteed and automatic winner selection stays unavailable.
- No sequential stopping rule, automatic sample-size/power estimator, multivariate test or automatic winner rollout is implemented. Manual selection does not establish statistical significance.
- Audience references/options are bounded; static membership uses contact IDs rather than a separate list product. Population history starts with actual saved-segment previews; no historical growth is invented.
- Assignment uses a single bounded launch transaction, up to 10,000 contacts. Larger populations require a separately designed resumable population materializer. This implementation never silently truncates a launched population.
- Existing retention, provider authorization and background queue constraints from M5–7 still apply. Late-arriving attributed events can refine live reports; persisted decision evidence remains reproducible and immutable.
- No customer-record cleanup or PostgreSQL relocation occurs. C: free space remains limited; test artifacts and temporary browser profiles are directed to D:. Unneeded QA processes were stopped after their suites, reducing memory pressure. The normal app was restored at http://localhost:3000 and http://127.0.0.1:4000 with HTTP 200 responses; no QA listeners remain. Experiment/automation execution and external sending remain off in the restored process configuration.
- Milestone 9 and billing are not started.

## Final artifacts and changed files

Final verification: both local services return HTTP 200; PostgreSQL is healthy at D:/PostgreSQL/18/data with its Asia/Karachi server timezone preserved. Final storage check: C: 1,193,689,088 bytes free; D: 117,422,653,440 bytes free. QA listeners were stopped. External sending and experiment execution remain disabled. See [validation.json](docs/evidence/milestone-8/validation.json), [migration.json](docs/evidence/milestone-8/migration.json), [load.json](docs/evidence/milestone-8/load.json), and [source hashes](docs/evidence/milestone-8/source-changes.json).

18 screenshots contain only synthetic QA data. Representative views: [audience dark](docs/evidence/milestone-8/audience-dark.png), [audience light](docs/evidence/milestone-8/audience-light.png), [approved comparison](docs/evidence/milestone-8/approved-comparison.png), [content editor](docs/evidence/milestone-8/content-editor.png), [mobile content preview](docs/evidence/milestone-8/content-mobile-comparison.png), [results](docs/evidence/milestone-8/results-dark.png), [optimization dark](docs/evidence/milestone-8/optimization-dark.png), [optimization light](docs/evidence/milestone-8/optimization-light.png), [phone wizard](docs/evidence/milestone-8/phone-wizard.png), [tablet audience](docs/evidence/milestone-8/tablet-audience.png).

Source inventory: 23 new files and 12 modified files. Actual environment files, dependencies, generated clients, build output, caches and retained database fixtures are excluded from this source list. No dependency versions changed. The existing contact-policy unit test now checks an unsupported secret field because email filtering is an intentional new supported feature.

| Status | File |
| --- | --- |
| new | [backend/src/audience/audience.service.ts](backend/src/audience/audience.service.ts) |
| new | [backend/src/audience/rules.ts](backend/src/audience/rules.ts) |
| modified | [backend/src/campaigns/campaign.service.ts](backend/src/campaigns/campaign.service.ts) |
| new | [backend/src/experiments/experiment.controller.ts](backend/src/experiments/experiment.controller.ts) |
| new | [backend/src/experiments/experiment.service.ts](backend/src/experiments/experiment.service.ts) |
| new | [backend/src/experiments/intelligence.service.ts](backend/src/experiments/intelligence.service.ts) |
| new | [backend/src/experiments/statistics.ts](backend/src/experiments/statistics.ts) |
| modified | [backend/src/module.ts](backend/src/module.ts) |
| modified | [backend/src/saas.controller.ts](backend/src/saas.controller.ts) |
| modified | [backend/src/sending/sending.service.ts](backend/src/sending/sending.service.ts) |
| modified | [backend/src/verification/verification.service.ts](backend/src/verification/verification.service.ts) |
| new | [backend/prisma/migrations/20261113010000_audience_experiments/migration.sql](backend/prisma/migrations/20261113010000_audience_experiments/migration.sql) |
| modified | [backend/prisma/schema.prisma](backend/prisma/schema.prisma) |
| modified | [backend/test/contact-policy.test.cjs](backend/test/contact-policy.test.cjs) |
| new | [backend/test/experiments-extra.cjs](backend/test/experiments-extra.cjs) |
| new | [backend/test/experiments-integration.cjs](backend/test/experiments-integration.cjs) |
| new | [backend/test/experiments.test.cjs](backend/test/experiments.test.cjs) |
| new | [backend/test/serve-experiments-ui.cjs](backend/test/serve-experiments-ui.cjs) |
| new | [backend/scripts/apply-m8-safe.cjs](backend/scripts/apply-m8-safe.cjs) |
| new | [backend/scripts/m8-qa-servers.ps1](backend/scripts/m8-qa-servers.ps1) |
| new | [backend/scripts/prepare-m8-regression-ui.cjs](backend/scripts/prepare-m8-regression-ui.cjs) |
| new | [backend/scripts/record-m8-evidence.cjs](backend/scripts/record-m8-evidence.cjs) |
| new | [backend/scripts/verify-m8-final.cjs](backend/scripts/verify-m8-final.cjs) |
| new | [frontend/app/experiments.css](frontend/app/experiments.css) |
| modified | [frontend/app/layout.tsx](frontend/app/layout.tsx) |
| modified | [frontend/components/campaign-dashboard.tsx](frontend/components/campaign-dashboard.tsx) |
| new | [frontend/components/experiments/audience-studio.tsx](frontend/components/experiments/audience-studio.tsx) |
| new | [frontend/components/experiments/experiment-studio.tsx](frontend/components/experiments/experiment-studio.tsx) |
| new | [frontend/components/experiments/optimization-center.tsx](frontend/components/experiments/optimization-center.tsx) |
| new | [frontend/components/experiments/rule-value.tsx](frontend/components/experiments/rule-value.tsx) |
| new | [frontend/test/experiments.spec.ts](frontend/test/experiments.spec.ts) |
| modified | [backend/package.json](backend/package.json) |
| modified | [README.md](README.md) |
| modified | [.env.example](.env.example) |
| new | [MILESTONE-8.md](MILESTONE-8.md) |
