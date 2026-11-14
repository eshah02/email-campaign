# CampaignOS Milestone 7

Implementation and validation record, 12 November 2026 (Asia/Karachi).

## What existed and what changed

CampaignOS already had working authentication, workspace roles and invitations, contacts/imports/tags/dynamic segments, consent and suppression, verification, campaign content/revisions/approval, SMTP/Gmail delivery queues, and Milestone 6 reporting. The repository had no marketing automation engine or visual journey editor. There is no Git repository in this checkout. The source checkpoint is `.checkpoints/before-milestone-7-20261112`; it includes the pre-edit source, Prisma schema/migrations, tests, manifests and reports, excluding environment files and PostgreSQL records.

Milestone 7 adds real automation CRUD, six editable starter journeys, a React Flow canvas, validated publishing, immutable releases, event-driven enrollment, persisted waits, conditions/splits, contact actions, approved email queue integration, activity timelines, analytics and CSV/XLSX exports. Existing customer records and `backend/.env` were preserved. PostgreSQL was neither moved nor reconfigured by this implementation. No Docker, billing or separate transport/Redis queue was introduced.

## Storage and database verification

The updated brief superseded the earlier C: storage warning. A read-only PostgreSQL query confirmed `D:/PostgreSQL/18/data`, a healthy connection and approximately 117 GB available on D:. Temporary files, npm cache and browser profiles were directed to D: where supported. C: remained constrained; its final measurement is recorded with validation evidence. No records or unrelated schemas were deleted to recover space.

Two non-destructive migrations are applied; there are now 12 migrations:

1. `20261112010000_marketing_automation`: six new tables, tenant foreign keys, indexes, event-capture triggers, an immutable-release trigger, and nullable automation references on existing delivery jobs. `CampaignSendJob.dispatchScope` defaults to `CAMPAIGN` for every existing job. Its previous campaign/revision/provider unique index is replaced by the equivalent index including this scope. Ordinary campaign dispatch retains its one-job guard; each automation email step receives a separate explicit scope. This replaces index metadata without deleting rows.
2. `20261112013000_automation_utc_defaults`: UTC defaults for new automation timestamps and deferred-admission fields/index on trigger events. It updates the new contact-trigger function to compare UTC timestamps explicitly. Existing dates/records are not rewritten, and the PostgreSQL session/server timezone is unchanged.

The new tables are `AutomationWorkflow`, `AutomationWorkflowVersion`, `AutomationEvent`, `AutomationEnrollment`, `AutomationExecution`, and `AutomationActionLog`. Existing `AuditEvent`, `CampaignRevision`, `CampaignApproval`, `CampaignSendJob`, `CampaignRecipient`, `DeliveryAttempt`, `DeliveryEvent`, and Milestone 6 `AnalyticsEvent` are reused. A partial unique index prevents multiple unfinished enrollments for a workflow/contact. Unique event and step keys make replay safe. Published versions are protected against UPDATE/DELETE by PostgreSQL as well as the API.

A short-wait test exposed a timezone issue after the database move: SQL compared UTC timestamp columns with session-local `NOW()`. Both automation deadlines and the existing delivery queue's raw deadline comparisons now explicitly use UTC. The actual wait/subscription safety test passed after this correction. Prisma validation, generation and migration status are checked separately; the client remains **6.19.3**.

## Execution architecture

Contact/assignment/provider changes capture a minimal trigger event transactionally in PostgreSQL. This also covers imports and existing contact endpoints, without relying on a browser callback or an in-memory event bus. A bounded event coordinator reads committed events, evaluates active workspace workflows and admits eligible contacts under locks. Admission and the first executable step commit atomically with the completed trigger fact. Duplicate events cannot create a second enrollment, and duplicate unfinished contact enrollments are blocked by a database constraint.

Enrollment rules support once per contact, interval re-entry after completion, no concurrent duplicate, optional required tag, a frozen enrollment segment filter, maximum concurrent enrollments, and UTC start/end boundaries for **new enrollments**. Events blocked by capacity remain pending with a recorded reason and a later admission attempt; they are not silently dropped. Events that occur while a workflow is paused do not retroactively start it on resume. Creation of a workflow does not enroll its historical audience automatically; date triggers deliberately scan an existing cohort.

Steps use a persistent PostgreSQL queue, bounded concurrency, leases, transactional mutations, exponential retry backoff and retained failed states. Expired leases recover from committed state. Simple waits are armed in batches of at most 100 records per transaction; email steps never use the wait-batching path. UTC deadlines live in the database. A process restart does not remove or restart a multi-day wait.

The worker uses workspace/workflow locks to coordinate quotas, controls and mutations. Its schema-scoped event/date coordinators and per-workflow action serialization favor correctness; this is not an unbounded parallel engine. Database actions either commit their state/action/history together or roll back and retry. External sending inherits the existing conservative UNKNOWN outcome behavior; exactly-once external delivery is not claimed.

Automation-originated contact/tag mutations are marked within their transaction so they do not recursively start other automations. This deliberate policy prevents loops spanning several otherwise acyclic workflows. Operators who need cascading cross-journey triggers will need a separately bounded design.

## Triggers and actions

Supported starts:

- Contact created.
- Contact gains subscribed status with valid consent fields.
- Selected tag assigned.
- A supported profile/custom field actually changes.
- Configured local date/time reached, using an explicit IANA timezone and a saved scan cursor.
- Authorized observed open/click received, only while the corresponding optional tracking source is enabled.

There is no independent list-membership model in this checkout. List triggers/actions are explicitly unavailable; tags and dynamic segments are supported. Gmail API acceptance never creates an engagement trigger.

Supported actions:

- Send an exact approved campaign revision through the existing SMTP/Gmail/local-capture delivery queue.
- Add/remove a workspace-owned tag.
- Update allowlisted profile fields or a scalar custom field.
- Wait minutes/hours/calendar days/weeks, until a local date/time, or until a supported custom contact date.
- If/Else with an explicit unavailable-signal policy.
- Deterministic percentage paths with the selected path persisted.
- Complete or exit a journey.

Profile actions cannot change email addresses, consent, subscription or verification classifications. Prototype-related custom field names are rejected. No JavaScript, SQL, general expression, arbitrary HTTP action or public execution webhook is exposed.

Conditions cover tag/segment membership, subscription state, profile/custom fields, verification classification and supported observed delivery/engagement facts. Operators are type-checked: equals/not-equals, contains/not-contains, exists/not-exists, numeric greater/less and bounded text membership. Missing values fail ordinary comparisons, including negative comparisons; existence has explicit behavior. Referenced segment rules are frozen in a release, while contact values are evaluated when the step runs. A deleted required segment or unavailable event source returns UNKNOWN, which takes a configured separate path or exits with a reason.

Minutes and hours represent elapsed time. Days and weeks follow the selected local calendar, including 23/25-hour DST days. Explicit local dates reject nonexistent or ambiguous times. A date-only custom field is interpreted at 09:00 in the selected timezone. Missing contact dates follow an explicit skip/exit policy. Waits are bounded by the configured maximum journey duration.

## Releases, review and controls

Draft saves use optimistic `draftRevision` checks. Editing an active workflow changes only its draft. Publishing requires an authorized manager, server graph/reference/content validation and a new immutable release. Existing enrollments keep their original `versionId`. Activating a newer or older published release affects new enrollments; it does not migrate contacts already in progress.

Editors can create/edit and request review. Owner/Admin/Campaign Manager can publish, activate, pause, resume, archive and cancel unfinished enrollments. Analyst is read-only. The existing workspace separation-of-duties policy also requires a different authorized publisher when enabled. Email content independently retains its existing campaign approval requirements. Permissions and active membership are checked on the server, including activation authority during execution and delivery authorization before submission.

Pause prevents new workflow actions and queued email dispatch. Wait deadlines are retained, so an overdue step can continue immediately after resume. Archive cancels unfinished enrollments, waits and queued recipients; published releases, prior actions and audit evidence remain. Individual enrollments can be cancelled through the activity timeline. A submission already in progress may finish before the pause response; workflow submission locks establish the cutoff and a submitted email cannot be recalled.

## Sending safety and existing queue integration

An email node selects a workspace campaign revision that has approval for that exact content. The existing campaign studio supplies templates, subject/preheader, authorized sender, personalization and desktop/mobile/contact preview. The node can create an automation-specific campaign draft from a starting design and open that studio. After review, return to select the approved revision. Starter journeys contain no live sender or credentials and never auto-activate.

Publishing/activation validates sender/provider readiness. The release stores the approved document and sender snapshot plus approval/revision references. A queued action has one normal `CampaignSendJob` and `CampaignRecipient`, with a unique automation execution scope. It uses the original renderer, MIME builder, provider router, unsubscribe mechanism, quotas, rate limits, leases, consent mutex and verified delivery-event handling. Ordinary campaign controls do not operate on automation jobs, and automation completion does not overwrite the source campaign's lifecycle.

Current contact ownership, subscription, consent evidence and suppression are checked before queue creation and again by the existing submission gate. Unsubscribe while waiting produces a recorded skip. A later unsubscribe can cancel an already queued recipient. Verification is never consent. Provider restrictions and shared Gmail rolling limits remain enforced. Automation list-health safeguards aggregate recent automation recipients rather than allowing many single-recipient jobs to bypass the existing threshold.

`ENABLE_CAMPAIGN_SENDING`, the Gmail switches, platform/workspace suspensions, authorization, provider quotas and HTTPS unsubscribe requirements remain in force. Tests use explicit local capture or existing isolated provider mocks. They send no real email. A provider-accepted-or-unknown crash is never blindly retried by automation.

## Visual editor and templates

Added **Automations** to the existing sidebar. The dashboard shows real workflow/enrollment/completion/failure counts, recent activity, search, lifecycle filters, sorting, pagination and controls. The canvas uses pinned **@xyflow/react 12.12.1**, loaded only when the Automation section opens. The existing dark/light tokens, dialogs, icons and workspace/session client are reused.

The editor has a searchable draggable block library, connected node cards, validation badges, right-side settings, pan/zoom/fit/minimap, selection, duplication, deletion, copy/paste of nodes, undo/redo and version-aware autosave. Keyboard connection controls provide an alternative to dragging; connections can be removed in the same panel. Backend validation checks supported configurations, one start, reachable nodes, ports, required branches, references, cycles and terminal paths. Tablet/phone layouts use overlay panels and a full-width canvas.

Six original editable starters are Welcome sequence, New subscriber education, Product announcement, Event reminder, Customer re-engagement and Lead nurturing. Announcement/nurturing place their qualified follow-up on a conditional path. Announcement and re-engagement require an explicitly chosen enrollment segment. Users must configure approved email content, relevant tags/date/segment and review before publishing.

Node copy/paste duplicates steps; connections are deliberately reconnected rather than importing ambiguous edge references. Percentage splits are stable assignments, not a full A/B testing/significance product. The canvas is the workflow preview; no invented simulation outcomes are presented.

## Reports and evidence semantics

Workflow analytics uses enrollment-date cohorts with inclusive local calendar dates, an exclusive UTC end and validated IANA timezone. Defaults are 30 days UTC; ranges are bounded to 366 days. Metrics include total/active/completed/exited/failed/cancelled enrollments, completion rate, mean duration for completed enrollments, step outcomes, enrollment trend and saved branch counts.

Email metrics count durable recipient/action records, not retries or unique people across every enrollment. Queued email is distinct from SMTP/Gmail acceptance. Confirmed delivery/complaint/bounce/engagement metrics use recorded Milestone 6 facts and source coverage. Unsupported sources remain null/unavailable. Observed tracking requests do not establish human readership. Pending analytics projection is disclosed. Analytics exports include enrollment/completion/duration statistics as well as email metrics.

Activity reports show contact references, version, trigger, current step, saved deadline, attempts, outcomes, reasons and timeline logs. They omit credentials and unnecessary recipient addresses. Date-bounded CSV/XLSX exports are tenant-authorized, rate-limited, formula-neutralized and capped at 10,000 records; larger requests require a narrower period.

## API

All routes start `/api/workspaces/:w/automations`, require active workspace membership and use bounded queries. Writes enforce origin and roles. General limits are 300 reads or 80 writes/minute per actor/workspace; exports have a separate four/minute limit.

```text
GET    /                         Dashboard/search/filter/sort/page
POST   /                         Create draft or instantiate starter
GET    /templates                Original starter graphs and unsupported capabilities
GET    /options                  Workspace tags/segments/approved email revisions
GET    /worker                   Enabled state, backlog, failed steps, last tick/error
GET    /:id                      Current draft and release metadata
PATCH  /:id                      Optimistic draft save
POST   /:id/duplicate             Independent draft copy
POST   /:id/validate              Backend graph/reference validation
POST   /:id/request-review        Audited editor review request
POST   /:id/publish               Immutable release from current draft revision
POST   /:id/activate              Activate a validated published release
POST   /:id/pause
POST   /:id/resume
POST   /:id/archive               Requires confirm=true
GET    /:id/versions              Paginated release history
GET    /:id/enrollments           Search reference/status/page
GET    /:id/enrollments/:entryId   Redacted step/activity timeline
POST   /:id/enrollments/:entryId/cancel   Requires confirm=true
GET    /:id/executions            Paginated step records
GET    /:id/analytics             Cohort report
GET    /:id/export                type=enrollments|executions|analytics, format=csv|xlsx
```

Create accepts `name`, optional `description`, and a `graph` or starter `templateKey`. A graph contains supported nodes, labeled port edges and enrollment settings. Draft saves require `draftRevision`; publishing requires that same current revision. Activation may specify a positive published `version`. There is no public arbitrary-event or arbitrary-step execution endpoint.

## Configuration and local setup

Working environment files were not overwritten. Only root `.env.example` was extended. The operator can add these values deliberately when ready:

```dotenv
AUTOMATION_ENGINE_ENABLED=false
AUTOMATION_MAX_NODES=100
AUTOMATION_MAX_RETRIES=3
AUTOMATION_MAX_ACTIVE_WORKFLOWS=25
AUTOMATION_MAX_ENROLLMENTS=10000
AUTOMATION_MAX_PARALLEL_STEPS=4
AUTOMATION_WORKSPACE_CONCURRENCY=2
AUTOMATION_MAX_DURATION_DAYS=365
AUTOMATION_MAX_SCHEDULED_WAITS=20000
```

All are read by implemented code. Limits have server ceilings. A workspace may retain up to 100 non-archived drafts/workflows; active workflow and unfinished enrollment caps are separate. Failed actions remain inspectable after their bounded retries. Admission waits retry after 60 seconds. The worker polls once/second with bounded work and a single in-process tick at a time.

To execute real non-sending journeys, the operator sets `AUTOMATION_ENGINE_ENABLED=true` and restarts the backend. This does not enable SMTP, Gmail sending, Postmaster or engagement tracking. Explicit local capture still requires approved content and the existing capture sender setup. Leave external switches off until independently authorized and configured.

For an already installed checkout:

```powershell
cd D:\campaign-os\backend
npx prisma validate
npx prisma migrate status
# The two reviewed migrations are already applied locally.
# On another installation, review them and deploy normally; never reset:
npx prisma migrate deploy
npx prisma generate
npm run dev
```

```powershell
cd D:\campaign-os\frontend
npm run dev
```

Open `http://localhost:3000`; backend health is `http://127.0.0.1:4000/api/health`. Stop an existing backend watcher before client generation to avoid a Windows DLL lock. The existing source checkpoint is not a PostgreSQL backup; continue normal database backups on the operator's chosen storage.

## Validation record

Completed local validation is recorded below. Focused reruns overlap the full suites and are not additional unique coverage.

- Backend unit suites: **81 passed**, including 16 new workflow/condition/timezone/split/trigger/template/retry tests.
- Full M7 HTTP integration: **22 passed**, including the 10,000-enrollment load/restart case. Node totals include the parent test.
- Earlier-milestone API regressions: **91 passed**, covering M1-4 (28, legacy verification load excluded), focused campaigns (10), Google/Gmail (18), M5 sending (16, legacy capture load excluded) and M6 analytics (19, legacy aggregation load excluded).
- Frontend/backend production builds and TypeScript checks: passed during implementation; final checks are recorded below.
- Prisma client generation succeeded after stopping the restarting watcher; schema validation and migration status passed with 12 migrations. Final live-schema comparison is recorded below.
- Combined browser regression: **21 passed**, covering M7 automations (3), M6 analytics (3), audience (2), campaigns (3), Google (4), sending (3) and verification (3). A final M7-only rerun also passed **3/3**, including immediate archived-editor read-only behavior.

### Measured 10,000-enrollment test

The initial full run passed using an additional bounded wait-scheduling worker during optimization. The fresh finalized scheduler then passed independently in schema `campaignos_test_1794506230057`:

| Measurement | Actual result |
| --- | --- |
| Persisted enrollments | 10,000 |
| Saved scheduled waits | 10,000 |
| Waits retained after closing/restarting Nest | 10,000 |
| Expired-lease sample recovered and completed | 1 |
| Event capture/enrollment phase | 222,931 ms |
| Wait scheduling phase | 28,034 ms |
| HTTP analytics report | 1,274 ms |
| Whole-database growth during measured interval | 82,845,696 bytes |
| Real external emails sent | 0 |

Growth includes concurrent isolated regression schemas; it is an upper bound rather than an isolated-schema disk estimate. The full M7 suite took 333,796 ms in that run. These are local measurements under concurrent checks, not a production SLA. [Machine-readable load evidence](docs/evidence/milestone-7/load.json) records actual results. No failed or unrun test is counted as passed.

Reproduce the new checks from backend with `npm run test:automations` (build, unit and full isolated integration). For a focused rerun that intentionally omits the large fixture, use `node --test --test-skip-pattern='10,000 real contact' test/automation-integration.cjs`. Other existing test scripts remain available. The integrated full check creates a unique retained `campaignos_test_*` schema and verifies PostgreSQL is on D: with at least 5 GB free before the load stage. It never points its fixtures at the public customer schema.

Browser QA uses a separate production preview on 3001 and scoped APIs: 4011 for prior audience/campaign/sending checks, 4012 for Google mocks, 4013 for M6, and 4014 for M7 real automation workers with external sending off. Helpers require an explicit isolated `TEST_SCHEMA`. Run `npx playwright test --output=test-results/regression-run` only with these controlled APIs running. Direct temporary files/browser profiles to D: using TEMP/TMP as appropriate. QA schemas are retained rather than automatically deleting source evidence.

## Screenshots, source inventory and limitations

Final screenshots and a checkpoint comparison with source hashes are saved under `docs/evidence/milestone-7`. They show controlled QA records, including dark/light dashboard and builder, template preview, mobile/tablet panels, analytics, enrollment history/timeline and versions. They do not claim live provider authorization or external delivery.

Core additions are `backend/src/automation/*`, the two Prisma migrations/models, M7 tests/helpers, `frontend/components/automation/*` and `frontend/app/automation.css`. Existing changes are limited to module registration, sending queue integration/UTC comparisons, dashboard navigation/lazy loading, theme/icon integration, dependency manifests, root environment examples, README and this report. A final exact list is linked in source evidence.

Remaining limits:

- Production Gmail/SMTP/Postmaster authorization and real external automation delivery were not live-tested. Existing Google/provider regression transports are controlled mocks; the M7 email action test uses explicit local MIME capture.
- The automation worker defaults off pending operator configuration. External sending and optional tracking remain separately gated.
- Independent audience lists are unavailable in the current schema. Tag/segment blocks are functional. Engagement starts require authorized optional tracking; Gmail send-only acceptance supplies no open/click feed.
- Date triggers are one-time cohort scans. Recurring birthdays, time-of-day business calendars, enrollment migrations, unrestricted webhooks/HTTP nodes and arbitrary code are outside this implementation.
- There is no email notification service for review requests or worker failures. Review requests and lifecycle controls are audited in-app; worker health is available through its authorized API.
- Publishing new email content does not silently update an existing journey. Changed/deleted sender or approval references can block old email actions; deliberately review and publish a new release.
- Graphs are acyclic with one trigger, bounded nodes and one chosen path at each branch. No parallel forks/joins or full statistical A/B testing suite is supplied.
- Automatic mutations intentionally do not trigger another automation. Larger installations will need partitioned/fair queue scheduling, capacity monitoring and a retention policy. Source events, versions and audit history are retained rather than silently deleted.
- Provider uncertainty cannot guarantee exactly-once external delivery. UNKNOWN outcomes are retained for review without blind resend.
## Final validation and evidence

- Final focused M7 API reruns: **21 passed, 0 failed**, after explicit-offset window validation, schema-scoped coordinator locking, paused-email recovery and complete analytics metric exports. The coordinator test verifies that a held same-schema coordinator lock prevents a second admission pass. An earlier manual rerun collided with a different isolated schema before lock scoping was corrected; that failed rerun is not counted as a pass.
- Frontend and backend TypeScript checks and production builds passed. Next.js remains 15.5.29; initial route size is 98.2 kB with 201 kB first load. React Flow is loaded separately when Automations opens.
- Prisma validation and client generation passed at 6.19.3. All **12 migrations** are applied, and the live database/model comparison returned **No difference detected**.
- The final browser rerun includes persisted graph edits, accessible connections, validation, publishing/activation, pause/resume, real contact enrollment, waiting-step inspection, cancellation, version history and archived read-only controls. Desktop, tablet and phone checks passed. Earlier failures prompted the documented selection/tab-state fixes.
- Automation local-capture MIME samples are bounded to 20 per workspace; ordinary campaign samples retain their existing per-job bound. All recipient/action metadata remains retained. Resume revalidates up to 100 paused automation email jobs per control request and releases only eligible jobs; larger blocked backlogs require additional controlled resume cycles.

Screenshots: [dashboard dark](docs/evidence/milestone-7/dashboard-dark.png), [dashboard light](docs/evidence/milestone-7/dashboard-light.png), [builder dark](docs/evidence/milestone-7/builder-dark.png), [builder light](docs/evidence/milestone-7/builder-light.png), [starter library](docs/evidence/milestone-7/templates.png), [analytics](docs/evidence/milestone-7/analytics.png), [activity](docs/evidence/milestone-7/activity.png), [real enrollment timeline](docs/evidence/milestone-7/enrollment-timeline.png), [releases](docs/evidence/milestone-7/versions.png), [phone canvas](docs/evidence/milestone-7/phone-canvas.png), and [phone properties](docs/evidence/milestone-7/phone-properties.png). Tablet variants are in the same directory.

The exact created/modified file list and hashes are in [source-changes.json](docs/evidence/milestone-7/source-changes.json). [validation.json](docs/evidence/milestone-7/validation.json) records the final checks, storage/health measurements and test counts. Unit output is retained at `.logs/m7-unit-final.txt`.

React Flow implementation references reviewed for this work: [official quick start](https://reactflow.dev/learn), [custom nodes](https://reactflow.dev/learn/customization/custom-nodes), and [drag/drop](https://reactflow.dev/examples/interaction/drag-and-drop). This is a local Next.js/NestJS implementation; no hosted site was published.
Final runtime: frontend `http://localhost:3000` and backend `http://127.0.0.1:4000/api/health` both returned **HTTP 200** after QA servers were stopped. Normal analytics projection is enabled; automation execution, external sending, Gmail live sending, Postmaster, engagement tracking and periodic DNS polling remain off in these restored runtime processes. Environment files remain unchanged. Enable automation deliberately as described above to execute customer journeys.

The final storage/health query returned `healthy=1`, `D:/PostgreSQL/18/data`, unchanged database timezone `Asia/Karachi`, and database size **695,506,623 bytes**, including retained QA schemas. Free space was **2,166,013,952 bytes on C:** and **117,595,996,160 bytes on D:**. No customer records or unrelated schemas were removed. The last focused automation-plus-sending rerun passed **37/37** tests (21 M7 + 16 M5); it overlaps the previously reported suites. Startup stderr logs were empty.
