# CampaignOS — Milestone 4 implementation report

## Scope and baseline

Implemented in the existing `D:\campaign-os` application. The earlier implementation already provided authentication, workspace memberships/invitations, audience management, consent/suppression policies, verification workers, theme tokens, dialogs, and Prisma models for Campaign, SendingDomain, and SenderAddress. Campaigns were a sidebar placeholder; there was no campaign controller, editor, revision history, template library, approval, or scheduling workflow. Those existing models and shared conventions were extended.

There is no Git repository in this directory (`git status` fails). Before substantial edits, source, schema, tests, manifests, and documentation were copied to `.checkpoints/before-milestone-4-20261110-211027`. Existing records and environment files were preserved. No reset, Prisma upgrade, Docker, billing, external message delivery, or Milestone 5 worker was introduced.

## Database migration

`backend/prisma/migrations/20261110163000_campaign_builder/migration.sql` was generated from the checkpoint schema, reviewed, explained, and applied with `prisma migrate deploy`.

- Adds CampaignStatus values IN_REVIEW, CHANGES_REQUESTED, APPROVED, READY_TO_SEND, CANCELLED, SENT, and FAILED. All old enum values remain for compatibility.
- Adds campaign version, preheader, sender display name, reply-to, verification filter, template reference, approval metadata, and archive timestamp. Existing HTML and campaign rows are not rewritten.
- Adds `Workspace.campaignSeparationOfDuties`, default false.
- Creates CampaignContent, EmailTemplate, CampaignRevision, CampaignApproval, CampaignSchedule, and CampaignTestCapture.
- Adds tenant composite foreign keys, user actor relations, unique revision versions, and list/history indexes.

There are no drops, resets, customer-record deletions, or destructive data transformations. Prisma remains **6.19.3**. Validation, migration status, and database-to-schema comparison passed; the comparison produced an empty migration. Windows required stopping the known backend process to release the Prisma engine DLL before client generation.

A second reviewed additive migration, `20261110183000_campaign_authorship`, adds nullable Campaign `createdBy`/`updatedBy` user references and an approver foreign key. It backfills recorded first/latest revision actors where available; rows without revision evidence retain unknown ownership. New campaigns explicitly record the creator, and saves record the last content editor. Existing content, status, contacts, and credentials are preserved.

## Campaign and editor architecture

The existing sidebar now opens a real campaign dashboard with database counts, search, lifecycle filters, sorting, pagination, duplicate/archive actions, and empty states. A six-step workspace covers details, audience, sender, design, review, and scheduling. It reuses Inter, theme tokens, badges, buttons, tables, dialogs, and the existing session/API client.

The email studio uses **@dnd-kit/react 0.5.3** and **@dnd-kit/dom 0.5.3**, with pointer/keyboard sensors, clone feedback, stable element refs, nested column targets, and a canvas-end target. Desktop has palette/canvas/properties panels. Smaller screens use panel tabs. Blocks can be added, moved, duplicated, deleted, selected, and edited; undo/redo retains up to 50 in-memory states. Desktop/mobile canvas modes, width, zoom, typography, colors, spacing, borders, image configuration, links, and column spacing are editable. Remote images have a labeled placeholder on the authoring canvas and can be inspected in the isolated preview.

Supported blocks: heading, paragraph, image, button, divider, spacer, two/three columns, social link (repeatable), logo, footer, unsubscribe, and contact information. The document supports up to 100 blocks and three nesting levels. Unsupported properties and executable markup fields are rejected. Text is plain text with personalization; arbitrary raw HTML and JavaScript are not accepted.

Manual save and 1.2-second debounced autosave share the same version-checked PATCH API. The UI distinguishes unsaved/saving/saved states, warns on closing the page or navigating away with pending edits, and provides a reload action after conflicts. Every committed save creates one transactional revision; every keystroke does not. A previous revision can be restored as a new draft. Creation/last-edit ownership is recorded through revision actors and timestamps.

## Rendering and templates

The backend validates the JSON source of truth and deterministically generates table-based HTML with inline styles, a responsive column fallback, hidden preheader, and a plain-text alternative. It escapes text and attribute values, restricts fonts/colors/numeric styles, and validates URL protocols. Images require public-looking absolute HTTPS hostnames; links allow HTTP(S) or mailto. No image is fetched by the server. Credentialed, executable, data, relative, tokenized, and obvious private-host image URLs are rejected.

Previews run in an iframe with an empty sandbox, no same-origin permission, no referrer, and a restrictive content security policy. Remote images are blocked by default; the user can explicitly enable HTTPS images. Browser inspection is not a substitute for testing actual email clients. No Gmail, Outlook, or Apple Mail certification is claimed.

Eight original system templates are code-owned, not seeded as fake workspace data: newsletter, product announcement, promotional offer, welcome, event invitation, company update, educational content, and simple letter. Their structured blocks/layouts are editable copies. Workspace templates support category/search/pagination, preview, use, custom save, duplication, rename, version checks, and archive. Editors can change/delete only templates they own; system templates cannot be mutated through the workspace template API. Thumbnails are code-drawn previews, not screenshots of email-client rendering.

Personalization allowlists `first_name`, `last_name`, `company`, `email`, and `workspace_name`. Fallbacks are explicit document values. The UI can insert tokens and preview any searched workspace contact. Missing values produce warnings and fallbacks. Data is never recursively evaluated. Subject/preheader application limits are 300/500 characters; inbox length guidance is a soft recommendation, not a provider limit.

The unsubscribe block renders an explicitly reserved `https://unsubscribe.invalid/` placeholder. Readiness warns that a future delivery engine must resolve recipient-specific links. It is not a functioning public unsubscribe endpoint.

## Lifecycle, authorization, and concurrency

Normal lifecycle: DRAFT → IN_REVIEW → APPROVED → SCHEDULED. Review rejection yields CHANGES_REQUESTED. Cancel yields CANCELLED. Reserved future/historical statuses remain read-only. READY_TO_SEND is reserved; no worker moves scheduled campaigns to sending or sends messages when the time arrives.

All active workspace members may view campaigns, templates, previews, estimates, and history. Owner/Admin/Campaign Manager/Editor may create/edit drafts, restore/duplicate, request review, and prepare local captures. Only Owner/Admin/Campaign Manager may approve/reject, schedule/unschedule, cancel, or archive campaigns. Owner/Admin alone changes the separation-of-duties policy.

Approvals record the exact revision, requester, reviewer, comments, and timestamps. When separation is enabled, neither requester nor last editor may approve that work. Readiness rechecks the current policy. Editing content, subject, audience, or sender creates a new draft revision, invalidates approval, and cancels active schedules. State transitions, edits, revisions, and audit records use database transactions and a locked workspace campaign row. Stale save versions return HTTP 409 and a stable conflict code. Template updates use an atomic version predicate.

DELETE endpoints archive rather than physically delete campaigns/templates. Content, revisions, approvals, captures, and schedules remain in the database. Cancelled campaigns have explicit revision restoration in the UI. Archived records are intentionally hidden from normal lists; an archive recovery browser/API is not included.

## Audience, sender, readiness, and scheduling

Audience selection uses the existing tenant-scoped segment compiler. Eligibility requires SUBSCRIBED status, nonfuture consent timestamp, nonempty source, a recorded subscription consent event, and absence from the suppression list. Optional verification filtering does not grant permission. Estimates include matched/eligible counts, risky/unknown signals, and a ten-contact sample. Reads use bounded contact pages with suppression lookups. Counts and source data can change after review and must be recalculated immediately before future delivery.

Existing sender/domain models are reused. Scheduling requires a verified address, a VERIFIED domain with DNS verification evidence, and an address matching that domain. The app never marks customer identities verified. If none exist, the sender step correctly shows pending/unavailable. Only isolated test identities were marked verified in test schemas to exercise this gate. Customer DNS and address setup remain a future milestone.

Readiness returns structured errors/warnings, `contentReady`, `preparationReady`, `sendingReady: false`, and `deliveryEngineEnabled: false`. It checks subject, document, unsubscribe block, sender, segment, eligible estimate, exact approval revision/current policy, cancellation, and schedule time. The server reruns checks when scheduling.

Scheduling uses **@js-temporal/polyfill 0.5.1**. The API accepts a local date/time and IANA timezone, rejects invalid/past times and daylight-saving gaps/folds, and persists the UTC instant plus original local time/timezone. Ambiguous times must be changed or entered unambiguously in UTC. Rescheduling cancels the previous schedule record and retains its immutable snapshot. Unscheduling retains approval. Schedule snapshots include exact revision content, generated HTML/text, sender, segment filter, and estimated recipient count. Scheduled campaigns remain non-sending even after their timestamp passes; readiness then asks for review/rescheduling.

Local tests record a preview recipient, sample personalization, rendered subject/HTML/text, exact revision, actor, timestamp, and readiness results. History is labeled **Prepared locally — not sent**. No SMTP DATA, external delivery, relay, delivery-success event, or payment action is performed by campaign preparation.

## API

All routes are under `/api/workspaces/:workspaceId`. Existing signed session, active membership, origin checks, private/no-store responses, and structured errors are reused. Requests are validated at the boundary, with unknown properties rejected and individual field/document constraints enforced.

```text
GET/POST         /campaigns
GET/PATCH        /campaigns/settings
GET              /campaigns/senders
GET/PATCH/DELETE /campaigns/:id
POST             /campaigns/:id/duplicate
GET              /campaigns/:id/revisions?page=1
POST             /campaigns/:id/restore
GET              /campaigns/:id/history
GET              /campaigns/:id/audience
POST             /campaigns/:id/preview
POST             /campaigns/:id/validate
POST             /campaigns/:id/captures
POST             /campaigns/:id/request-approval
POST             /campaigns/:id/approve
POST             /campaigns/:id/reject
POST             /campaigns/:id/schedule
POST             /campaigns/:id/unschedule
POST             /campaigns/:id/cancel
GET/POST         /templates
POST             /templates/preview
PATCH/DELETE     /templates/:id
```

Campaign PATCH/DELETE, restore, capture, and workflow transitions require `version`. Restore also requires `revisionId`; scheduling requires `localDateTime` and `timezone`; rejection requires comments. Preview accepts optional `contactId`; local capture additionally requires `recipient`. Create/PATCH use name, subject, preheader, senderName, replyTo, senderAddressId, segmentId, templateId or systemTemplateKey, verificationFilter, and document. Templates use name/description/category/document; mutations of an existing template require its version. Campaign list query: search/status/sort/direction/page/pageSize (max 50). Template lists and revision history use pages of 20; campaign history bounds approval/schedule entries to 50 and captures to 20.

## Files

Created:

- `backend/src/campaigns/email-document.ts`
- `backend/src/campaigns/campaign.service.ts`
- `backend/src/campaigns/campaign.controller.ts`
- `backend/prisma/migrations/20261110163000_campaign_builder/migration.sql`
- `backend/prisma/migrations/20261110183000_campaign_authorship/migration.sql`
- `backend/test/campaign-renderer.test.cjs`
- `backend/test/campaign-scenarios.cjs`
- `backend/test/campaign-integration.cjs`
- `frontend/components/campaigns/document.ts`
- `frontend/components/campaigns/email-builder.tsx`
- `frontend/components/campaigns/campaigns-dashboard.tsx`
- `frontend/app/campaigns.css`
- `frontend/test/campaigns.spec.ts`
- `MILESTONE-4.md` and screenshots in `docs/evidence/milestone-4`.

Modified:

- `backend/prisma/schema.prisma`, `backend/src/module.ts`, and `backend/src/api-errors.ts`.
- `backend/test/integration.cjs`: includes campaign scenarios; the existing transient-retry test now waits for timestamp eligibility instead of assuming its first immediate tick claims a newly inserted record.
- Backend and frontend package manifests/lockfiles for the dependencies above and the focused campaign test command.
- `frontend/components/campaign-dashboard.tsx`, `frontend/app/layout.tsx`, and `frontend/hooks/use-focus-trap.ts`. Nested dialogs now give the topmost focus trap exclusive keyboard handling.
- `README.md`.

No environment variables were added. Existing `.env` and `.env.local` were not overwritten.

## Executed verification

- Prisma validation, generation, migration deploy/status, and empty schema diff: passed.
- Backend TypeScript/build and frontend TypeScript/production build: passed (final verification repeated after UI fixes).
- Unit/protocol suite: **34 passed**, including seven new renderer/personalization/scheduling cases and all existing contact/import/DNS/SMTP cases.
- Focused Milestone 4 HTTP suite: **10 passed** including its parent suite (nine scenarios).
- Full Milestone 1–4 PostgreSQL HTTP regression: **29 passed** including its parent suite, against retained isolated schema `campaignos_test_1794336955167`.
- The full suite’s 10,000-address synthetic verification job completed with consistent terminal counters in **282,517 ms** on the successful run. It uses invalid synthetic inputs and does not send or probe external recipients.
- Chromium browser suite: **8 passed** for audience workflows, verification, campaign creation/autosave, pointer reordering, property edits, undo/redo, templates, sandbox/plain-text preview, review request/history, themes, and desktop/tablet/mobile containment.
- Frontend npm audit after dependency installation: **0 published vulnerabilities**. Existing backend dependency advisories documented in the earlier milestone remain; no broad dependency upgrades or forced audit fix was performed.

The initial browser preview failed from running duplicate development servers on this memory-constrained machine. They were stopped and the tests rerun successfully with one isolated preview. Browser testing also led to explicit field labels, stable drag refs, clone feedback, centered pointer-test targets clear of the fixed header, separate tap-to-add/drag controls, and unique labels for nested confirmation dialogs. No failed run is counted as passing.

Screenshots include [desktop editor](docs/evidence/milestone-4/editor-desktop-dark.png), [light editor](docs/evidence/milestone-4/editor-desktop-light.png), [mobile editor](docs/evidence/milestone-4/editor-mobile.png), [tablet editor](docs/evidence/milestone-4/editor-tablet.png), [templates](docs/evidence/milestone-4/template-library.png), and [review](docs/evidence/milestone-4/review.png). All screenshots show isolated QA records.

## Run locally

```powershell
cd D:\campaign-os\backend
npm run dev

# Separate terminal
cd D:\campaign-os\frontend
npm run dev
```

Open http://localhost:3000. The API is http://127.0.0.1:4000. Keep the existing PostgreSQL configuration and a JWT_SECRET of at least 32 characters. Normal checks remain in README. `npm run test:campaigns` runs the focused isolated campaign suite. For browser testing use `test/serve-ui.cjs` with a retained isolated TEST_SCHEMA and a single separate frontend preview on port 3001, as documented in README.

## Practical limits and remaining scope

- Actual delivery, functioning public unsubscribe URLs, domain/address authentication setup, provider webhooks, sending analytics, payments, and subscriptions remain outside Milestone 4.
- Scheduling is persistence and preparation, not a sending scheduler. There is no automatic due-time status worker.
- The visual editor uses plain text blocks and safe properties, not arbitrary HTML or an unrestricted rich-text engine. Nested layouts are bounded; remote-image loading is explicit. Undo/redo is local to the mounted editor, while committed revisions are persistent.
- Browser previews and code-drawn thumbnails are available. Actual email-client rendering tests were not performed.
- Archive retention is implemented, with cancelled-campaign revision recovery; archive browsing/recovery and retention cleanup remain future administration work. Histories are bounded as described above.
- Consent/suppression and sender validity must be rechecked by any future delivery engine. An approved snapshot never grants permanent permission to send.
- Existing production-hardening limitations from Milestones 1–3 still apply. The app is a local development application.

Dependency review references: [dnd-kit React quickstart](https://dndkit.com/react/quickstart/), [collision detection](https://dndkit.com/react/guides/collision-detection/), [Temporal timezone handling](https://tc39.es/proposal-temporal/docs/timezone.html), and [Temporal polyfill](https://github.com/js-temporal/temporal-polyfill). Published dnd-kit peer dependencies were checked for React 19 compatibility before installation.
