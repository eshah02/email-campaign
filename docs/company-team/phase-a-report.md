# Company Campaign Sending — Phase A Development Report (revision 2)

**Branch:** `company/phase-a` (base `a374d44`, pushed to `origin`, **not merged**)
**Date:** 2026-12-07
**Verdict:** **NOT READY for production.** Phase A is a complete development build behind `COMPANY_MODULE_ENABLED=false`. It must not be deployed, migrated or enabled anywhere until the open items in §8 are resolved and the owner approves.

**What changed since revision 1.** The owner did not approve revision 1 because company contact management and CSV import were missing. Revision 2 adds part **A8**: private contacts for every member, file import, manual contacts, personal lists, admin oversight, privacy between employees and a company-wide do-not-email list. The engine now refuses any company send that is not limited to one member's contacts. A draft PR was opened so CI could run.

Per-part details, test lists and self-review notes are in [`phase-a-checkpoints.md`](phase-a-checkpoints.md). The contacts design is in [`07-company-contacts.md`](07-company-contacts.md). All user-facing English is in [`phase-a-ui-copy.txt`](phase-a-ui-copy.txt).

---

## 1. Completed features

| Part | Feature |
|---|---|
| A1 | Company = workspace with `kind=COMPANY`, hidden from the regular switcher; "Company Campaign Sending" tab for every user; create-company wizard (max 5 per owner); company profile (versioned); roles Owner/Admin/Employee; early-access grants by platform staff (≤ 90 days, ≤ 3 domains); module switch; legacy workspace routes closed to company workspaces for every role. |
| A2 | Domain Connection over the existing managed-domain engine (EmailGenZ-managed sending only, OD-13): add (≤ 3), step-by-step status, records with plain explanations, copyable IT instructions, check, disconnect (blocked while addresses use the domain, OD-10), reconnect, "allow company sending". |
| A3 | Company sender addresses on connected domains: shared (with reason) and personal (confirmed by the employee themselves), confirmation emails through the existing engine, per-employee access, turn off/on. |
| A4 | Employees: invitations with starting permissions, limits and shared addresses; joining by invitation code; per-employee permissions (send, approval, schedule, add/import contacts, daily/30-day limits); owner-only admin management (OD-14); suspend, reactivate, remove with reassignment of campaigns, lists **and contacts**; company sending rules; plain activity feed. |
| A5 | Company campaigns (private by default for employees, OD-3); collaborators; simple editor (heading + message on the standard layout); in-app approvals (U-5) with employee self-approval only when trusted; **engine company rule** at every dispatch step; employee and company limits in the engine's rate buckets; plain explanations when a send is blocked. |
| A6 | Admin overview (live setup checklist, counts, limit usage), reports (per campaign, per person), paginated audit log. |
| A7 | Employee dashboard, plain-language safety net for reused-engine messages, accessibility sweep, copy file. |
| **A8** | **Contacts (new).** Every member has their own private contacts. Members can add contacts one at a time or import a CSV/Excel file (preview, column choice, recorded agreement, optional list, plain reasons for skipped rows) and delete them. Personal lists come in two kinds: all my contacts, or only the people I choose. Employees need "Can add and import contacts" and have an optional per-person contact limit. Admins have the same personal workflow plus a read-only view of everyone's contacts. Only admins can share lists, and only their own. The company-wide do-not-email list: anyone adds, admins view and remove company-added entries. **Engine privacy rule** `COMPANY_LIST_UNSCOPED`. |

### How the owner's requirements are met

| Requirement | Where |
|---|---|
| Each employee can upload CSV files, add contacts, manage personal lists and run their own campaigns, within permissions and limits | A8 Contacts and Lists tabs; `canImportRecipients`; `personContactLimit`; A5 campaigns with send/approval/schedule permissions and limits |
| The Company Admin has the same independent contact and campaign functionality | Admins have their own contacts (`ownerKey` = admin), lists and campaigns, with no company contact limit |
| The Admin can monitor and manage all employee campaigns, approve or reject, manage company-wide settings | A5 (admins see and act on every campaign, approval inbox), A4 sending rules and permissions, A6 overview, reports and audit; A8 read-only contact oversight and do-not-email management |
| Employees cannot see each other's private contacts, lists or campaigns | Contacts filtered by owner (404 otherwise); lists always private for employees and always limited to their owner's contacts; private campaigns hidden (A5); tested end to end |
| Company-wide suppression applies to everyone | One do-not-email list per company; one entry stops every member's copy of the address; checked before every message by the existing engine; tested across two employees |

## 2. Commits

| Commit | Part |
|---|---|
| `9e6bf1d` | Architecture (rev. 3) |
| `2bd9e62` | A1 Foundation |
| `f96dfd3` | A2 Domain Connection |
| `64a6366` | A3 Sender addresses |
| `0ace78e` | A4 Employees and permissions |
| `0531569` | A5 Campaigns, lists, approvals and sending rules |
| `ad8bdb2` | A6 Admin overview, reports and audit log |
| `b2d2ec0` | A7 Employee dashboard, copy review, accessibility |
| `f29e57a` | Report: A7 commit hash |
| `2709406` | A8 Company contacts, import, personal lists, do-not-email list; report revision 2 |
| *(next commit)* | Report: CI results |

## 3. Test and CI results

### 3a. Local (all on disposable databases)

| Check | Result |
|---|---|
| Backend build (`nest build`), `prisma validate` | Pass |
| Backend unit tests (`npm test`) | **437/437** |
| Migration check (`scripts/ops/migration-check.cjs`: applies all migrations on a disposable cluster, checks drift and unreviewed destructive SQL) | Pass; 93 tables, nothing blocking |
| Full isolated PostgreSQL runner | **Pass: 16 suites, 232 tests, 0 failures**, 23 migrations, 93 tables. managed-webhook-recovery 27, domain-onboarding 26, domain-setup 12, resend-campaign 15, dispatch-activation 11, scheduled-dispatch 11, sender-authorization 22, member-admin 9, auth-integration 11, sending-controls 18, domain-authentication 8, failed-domain-reconciliation 14, phase7c-review 7, campaign-integration 10, sending-integration 17, company-module 14. The cluster was stopped afterwards. |
| Frontend `tsc --noEmit` and `next build` | Pass |
| Playwright: company smoke | **22/22** |
| Playwright: UI regression, dispatch regression | **89/89, 58/58** |

**Correction to revision 1:** it reported the full runner as "18 suites, 271 tests". Its own per-suite list added up to 16 suites and 231 tests (plus two migration checks). The run did pass; only the total was wrong.

### 3b. GitHub CI (draft PR #11, commit `2709406`)

Draft PR: https://github.com/eshah02/email-campaign/pull/11. CI run: https://github.com/eshah02/email-campaign/actions/runs/47810879610.

| CI job | Result | Duration | What it runs |
|---|---|---|---|
| Backend | **Pass** | 1 min 20 s | `prisma validate`, `prisma generate`, typecheck, `npm test` |
| Frontend | **Pass** | 4 min 15 s | typecheck, `next build`, Playwright UI and dispatch regressions |
| Database | **Pass** | 1 min 18 s | migration check (drift, destructive SQL), read-only role drill, app-role drill, backup drill |
| PostgreSQL integration | **Pass** | 11 min 50 s | full isolated runner (`CAMPAIGNOS_QA_PROFILE=linux-ci`), all suites including `company-module-postgres` |

No CI failures needed fixing. Other checks on the PR:
- **"Vercel Preview Comments": success.** This is a comment bot, not a deployment.
- **Vercel preview build: failed.** This is the known existing issue (every PR preview fails). It is a preview, not production.

**PR deployment verification.**
- **GitHub Actions:** the only workflow (`ci.yml`) has `permissions: contents: read`, references no secrets and has no deploy steps. It cannot deploy anywhere.
- **Railway:** production and staging deploy from `main` (dashboard setting). The CLI lists only `production` and `staging`, with no PR environments, after the PR was opened. The backend start command (`node dist/main.js`) runs no migrations.
- **Not verified:** Railway's PR-environment toggle (§8 item 3).
- The Playwright company smoke suite (22/22) is not part of CI. It was run locally.

## 4. Migrations

| Migration | Contents | Where applied |
|---|---|---|
| `20261208120000_company_campaign_sending` | **Additive only.** Enum `WorkspaceKind` + `Workspace.kind` (default `INDIVIDUAL`); `Campaign.ownerUserId`, `Campaign.visibility`; `Segment.ownerUserId`, `Segment.visibility`; new tables `CompanyProfile`, `CompanySendingPolicy`, `CompanyMemberSettings`, `CompanyEntitlementGrant`, `CompanyInvitationTerms`, `CampaignAssignment`; check constraint; cascading foreign keys. | Disposable local test databases only |
| `20261209120000_company_contacts` (new) | `Contact.ownerKey TEXT NOT NULL DEFAULT ''`; `CompanySendingPolicy.personContactLimit INTEGER`; unique index `(workspaceId, normalizedEmail, ownerKey)` **replaces** `Contact_workspaceId_normalizedEmail_key`; index `(workspaceId, ownerKey, createdAt)`. No row is updated or deleted. While every `ownerKey` is `''` (all existing data), the new unique key accepts exactly the rows the old one did. | Disposable local test databases only |

**Operational note for a future real migration:** creating the new unique index on a large `Contact` table blocks writes to that table until it finishes. Prisma runs it in a transaction, so `CONCURRENTLY` is not used. Plan a quiet window, or build the index concurrently by hand before applying the migration. Never applied to production or staging; applying either migration anywhere real needs your explicit approval, a backup and the owner-only migration step.

## 5. Backend changes

New module `src/company/`: `copy.ts`, `entitlement.ts`, `company-access.ts`, `validate.ts`, `legacy-guard.ts`, `company.service.ts`, `company.controller.ts`, `domain-catalogue.ts`, `domains.service.ts`, `addresses.service.ts`, `employees.service.ts`, `activity.ts`, `campaigns.service.ts`, `insights.service.ts`, `plain-errors.ts`, and **A8:** `contacts.service.ts`, `contact-lists.ts`.

Changes to existing files outside `src/company/`:

| File | Change |
|---|---|
| `sending/company-rules.ts` (new in A5) + `sending/sending.service.ts` | Company rule in `problems()`; company limit buckets in `reserve()`; audience-versus-allowance check in `start()`. **A8:** `companyListOwner()` and `COMPANY_LIST_UNSCOPED`. Individual workspaces: one extra lookup, otherwise unchanged. |
| `audience/rules.ts` (**A8**, +2) | New rule `owner = <user id>` → `ownerKey`. Not used by individual workspaces. |
| `saas.controller.ts` (**A8**, 3 lines), `contact-import.service.ts` (**A8**, 1 line) | Contact lookups use the new unique key with `ownerKey: ''`. Behaviour unchanged. CRLF endings preserved. |
| `sending/sender-authorization.ts` | Sender grants also allowed for EDITOR in a COMPANY workspace. |
| `sending/dispatch-readiness.ts` | Guidance for the 6 company codes. |
| `saas.controller.ts` (A4) | Invitation accept applies company terms; `GET /workspaces` reports `kind`. |
| `auth/auth.guard.ts` | Legacy-route guard for company workspaces. |
| `module.ts` | Registers the company providers and controller. |
| `prisma/schema.prisma` | Models for both migrations. |
| `campaign.env.example` | `COMPANY_MODULE_ENABLED=false`. |
| Tests | Runner counts (23/93) and suite list; three legacy tests read contacts by `ownerKey: ''`. |

## 6. Frontend changes

New `components/company/`: `company-api.ts`, `copy.ts`, `company-module.tsx`, `domains.tsx`, `addresses.tsx`, `employees.tsx`, `campaigns.tsx`, `insights.tsx`, **`contacts.tsx` (A8)**; `app/company.css`. A8 also rewrote the Lists screen, added the contact limit to Sending rules, added contact counts to both dashboards and renamed the permission "Can add and import contacts". Existing individual screens are unchanged (UI regression 89/89, dispatch 58/58).

## 7. Security and compatibility findings

| # | Finding | Status |
|---|---|---|
| S1 | Company data is reachable only through `/api/company/:c/*`; every legacy `/api/workspaces/:companyId/*` route (including contacts, imports, segments) returns 404 for every role. | Tested |
| S2 | Non-members get 404 for every company route; another company's IDs never resolve. | Tested |
| S3 | The legacy-route 404 (`COMPANY_WORKSPACE_ROUTE`) tells an authenticated user who already holds a company ID that it is a company. | Accepted (low) |
| S4 | Employees see only their own or shared campaigns, their own lists and admin-shared lists, their own addresses and **only their own contacts**; admin-only routes return 403. | Tested |
| S5 | The engine enforces the company rule at every dispatch step (permission, approval trust, membership, plan feature, limits). | Tested |
| **S11** | **A company send can only reach one member's contacts.** Lists are created with the owner rule; the engine refuses any company audience without it (`COMPANY_LIST_UNSCOPED`); the owner rule is frozen into the approved revision. | Tested (unit + PostgreSQL) |
| **S12** | **Admin contact oversight is read-only**; every write uses `ownerKey = caller`. | Tested |
| **S13** | **Company-wide do-not-email list**: one entry stops every member's copy; new contacts on the list are created unsubscribed; unsubscribes, bounces and spam reports cannot be removed; the full list is admin-only; contact activity sentences contain no addresses. | Tested |
| **S14** | **Agreement is mandatory** for every company contact and is recorded (source text + consent event). | Tested |
| **S15** | List names are unique across the company (existing database key). A refused name shows that someone already uses it, but nothing else. | Accepted (low); Phase B candidate |
| S6–S10 | Invitation address grants, removal order, origin checks and versioning, platform hold untouched, plain errors drop technical lists (unchanged from revision 1). | Tested |
| C1 | Individual workspaces: unique-key change verified by the full runner (contacts, imports, unsubscribes, bounces, automation) and both UI regressions. | Tested |
| C2 | Per-message overhead for company jobs; import of 10,000 rows runs inside one request. Neither is load-tested. | Open |

No secrets, tokens or connection strings are logged, returned or committed.

## 8. Known limitations and unresolved issues

**Must resolve before any pilot:**
1. **Real sending never exercised.** All provider, DNS and email traffic was faked and the platform hold stayed on. A controlled staging verification is required before enabling.
2. **Migrations not applied anywhere real** (by design). They need approval, a backup, the owner-only migration step and a plan for the unique-index build (§4).
3. **Railway PR-environment toggle not read directly.** Reading Railway's project setting through its API was blocked by the permission system. Indirect evidence says it is off: after draft PR #11 had been open for more than 15 minutes and CI had finished, `railway environment list` still showed only `production` and `staging`. Railway creates PR environments when a PR opens. Please confirm in the Railway dashboard (Project → Settings → Environments → PR Environments) before opening further PRs.

**Product limitations (Phase A scope):**
4. The editor is heading + message only (no designer, templates or images).
5. "30-day" limits are fixed 30-day windows, not a true rolling window.
6. Reports are verified only with seeded records; there is no export.
7. Engine events in the audit log have mechanical names, marked "Technical event".
8. No email notifications for approvals (U-5: in-app only).
9. The "coming soon" screen says "Back to my workspace".
10. Accessibility is checked by an automated sweep only (no axe engine, no manual screen-reader pass).
11. Contacts: email, first and last name only (no custom fields or tags); admins cannot edit employees' contacts; imports are not a background job; list names are unique company-wide; removing an address from the do-not-email list does not resubscribe anyone.

**Pre-existing (not introduced by Phase A):**
12. `CampaignService.audience()` counts the whole workspace for static segments (company lists never use static segments).
13. Local `main` ref in the worktree is stale (branch is based on `origin/main` = `a374d44`).
14. `frontend/tsconfig.tsbuildinfo` has unrelated local changes and was never staged.

## 9. User-facing copy

`docs/company-team/phase-a-ui-copy.txt`, about 980 entries, is generated from the source files and includes all A8 screens, messages, statuses and activity sentences. Tests reject technical wording in every company API message, activity sentence, contact status and file-import rewrite.

## 10. Confirmations

- **No production or staging changes.** Nothing was deployed. No production or staging database was read, migrated or written. No environment variables were changed anywhere real. Railway was only queried read-only (status and environment list).
- **No real sending was activated.** Sending holds were not changed, and every test kept `CAMPAIGN_SENDING_SUSPENDED=true`.
- **Nothing was merged to `main`.** A **draft** pull request was opened for CI only, as approved.
- **All database work ran on disposable local PostgreSQL clusters** (never port 5432), each stopped after its run.
- **Phase 6 and Phase 8 documentation, and all unrelated working-tree changes, were left untouched.**
- **Phase A is not marked production-ready.** Phase B will not start until you approve this report.
