# Company Campaign Sending — Phase A Development Report

**Branch:** `company/phase-a` (base `a374d44`, pushed to `origin`, **not merged**)
**Date:** 2026-12-07
**Verdict:** **NOT READY for production.** Phase A is a complete development build behind `COMPANY_MODULE_ENABLED=false`. It must not be deployed, migrated or enabled anywhere until the open items in §8 are resolved and the owner approves.

Per-part details, test lists and self-review notes are in [`phase-a-checkpoints.md`](phase-a-checkpoints.md). All user-facing English is in [`phase-a-ui-copy.txt`](phase-a-ui-copy.txt).

---

## 1. Completed features

| Part | Feature |
|---|---|
| A1 | Company = workspace with `kind=COMPANY`, hidden from the regular switcher; "Company Campaign Sending" tab for every user; create-company wizard (max 5 per owner); company profile (versioned); roles Owner/Admin/Employee; early-access grants by platform staff (≤ 90 days, ≤ 3 domains); module switch; legacy workspace routes closed to company workspaces for every role. |
| A2 | Domain Connection over the existing managed-domain engine (EmailGenZ-managed sending only, OD-13): add (≤ 3), step-by-step status, records with plain explanations, copyable IT instructions, check, disconnect (blocked while addresses use the domain, OD-10), reconnect, "allow company sending". |
| A3 | Company sender addresses on connected domains: shared (with reason) and personal (confirmed by the employee themselves), confirmation emails through the existing engine, per-employee access, turn off/on. |
| A4 | Employees: invitations with starting permissions, limits and shared addresses; joining by invitation code; per-employee permissions (send, approval, schedule, import flag, daily/30-day limits); owner-only admin management (OD-14); suspend, reactivate, remove with reassignment of campaigns and lists; company sending rules; plain activity feed. |
| A5 | Company campaigns and recipient lists (private by default for employees, OD-3; shared contact base, OD-6); collaborators; simple editor (heading + message on the standard layout); in-app approvals (U-5) with employee self-approval only when trusted; **engine company rule** at every dispatch step; employee and company limits in the engine's rate buckets; plain explanations when a send is blocked. |
| A6 | Admin overview (live setup checklist, counts, limit usage), reports (per campaign, per person), paginated audit log. |
| A7 | Employee dashboard, plain-language safety net for reused-engine messages, accessibility sweep, copy file. |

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
| *(A7 commit — see `git log`)* | A7 Employee dashboard, copy review, accessibility, this report |

Scope versus base: 47 files outside `docs/`, +5,159 / −22 lines (A7 adds a little more).

## 3. CI results

**No CI run exists for this branch.** The repository's workflows run only on pull requests, pushes to `main`, or manual dispatch. Pushing `company/phase-a` triggers nothing, and no pull request was opened (opening one is an outward-facing step that needs your approval; merging to `main` deploys production). The equivalent checks were run locally, all on disposable databases:

| Check | Result |
|---|---|
| Backend build (`nest build`) | Pass |
| Backend unit tests (`npm test`) | 428/428 |
| Full isolated PostgreSQL runner (18 suites incl. `company-module-postgres` 13/13) | 271/271, see §3a |
| Frontend `tsc --noEmit` and `next build` | Pass |
| Playwright: company smoke 20/20, UI regression 89/89, dispatch 58/58 | Pass |

**§3a Full runner (final, after A7, 2026-12-07):** pass — 18 suites, 271 tests, 0 failures: managed-webhook-recovery 27, domain-onboarding 26, domain-setup 12, resend-campaign 15, dispatch-activation 11, scheduled-dispatch 11, sender-authorization 22, member-admin 9, auth-integration 11, sending-controls 18, domain-authentication 8, failed-domain-reconciliation 14, phase7c-review 7, campaign-integration 10, sending-integration 17, company-module 13. Migrations: 22 applied to a disposable cluster, which was stopped afterwards.

**Recommended next step:** with your approval, open a draft PR from `company/phase-a` (no merge) so CI runs the same suites remotely.

## 4. Migrations

| Migration | Contents | Where applied |
|---|---|---|
| `20261208120000_company_campaign_sending` | **Additive only.** Enum `WorkspaceKind` + `Workspace.kind` (default `INDIVIDUAL`); `Campaign.ownerUserId`, `Campaign.visibility`; `Segment.ownerUserId`, `Segment.visibility` (nullable / defaulted); new tables `CompanyProfile`, `CompanySendingPolicy`, `CompanyMemberSettings`, `CompanyEntitlementGrant`, `CompanyInvitationTerms`, `CampaignAssignment`; check constraint on campaign visibility; cascading foreign keys. No existing row is changed except receiving defaults. | **Disposable local test databases only** (isolated runner, schemas `company_module_<timestamp>`). Never applied to production or staging. |

The runner now expects 22 migrations and 93 tables. Applying this migration anywhere real requires your explicit approval.

## 5. Backend changes

New module `src/company/`: `copy.ts`, `entitlement.ts`, `company-access.ts`, `validate.ts`, `legacy-guard.ts`, `company.service.ts`, `company.controller.ts`, `domain-catalogue.ts`, `domains.service.ts`, `addresses.service.ts`, `employees.service.ts`, `activity.ts`, `campaigns.service.ts`, `insights.service.ts`, `plain-errors.ts`.

Changes to existing files (13 files, +279 / −21):

| File | Change |
|---|---|
| `sending/company-rules.ts` (new) + `sending/sending.service.ts` (+12/−3) | Company rule in `problems()`; company limit buckets in `reserve()`; audience-versus-allowance check in `start()`. Individual workspaces: one extra lookup, otherwise unchanged. |
| `sending/sender-authorization.ts` (+4/−2) | Sender grants also allowed for EDITOR **in a COMPANY workspace**. Role list, send-time checks unchanged. |
| `sending/dispatch-readiness.ts` (+5) | Guidance for the 5 new company codes. |
| `saas.controller.ts` (+6/−2 net) | Invitation accept applies company terms in the same transaction; `GET /workspaces` reports `kind`. CRLF endings preserved. |
| `auth/auth.guard.ts` | Legacy-route guard for company workspaces. |
| `module.ts` | Registers the company providers and controller. |
| `prisma/schema.prisma` | Models for the migration above. |
| `campaign.env.example` | `COMPANY_MODULE_ENABLED=false`. |
| Test infrastructure | Runner counts (22/93) and suite list; disposable-guard schema allowlist. |

## 6. Frontend changes

New `components/company/`: `company-api.ts`, `copy.ts`, `company-module.tsx`, `domains.tsx`, `addresses.tsx`, `employees.tsx`, `campaigns.tsx`, `insights.tsx`; new `app/company.css`. Existing files: `campaign-dashboard.tsx` (company navigation group, company page, companies hidden from the switcher), `layout.tsx` (stylesheet import), one fixture line in `test/ui-followup.spec.ts`. New Playwright config `playwright.company.config.ts` and `test/company-module.spec.ts`. The main menu and all individual-workspace screens are unchanged (UI regression 89/89).

## 7. Security and compatibility findings

| # | Finding | Status |
|---|---|---|
| S1 | Company data is reachable only through `/api/company/:c/*`; every legacy `/api/workspaces/:companyId/*` route returns 404 for every role. | Tested |
| S2 | Non-members get 404 for every company route; another company's IDs never resolve (tested on domains, addresses, people, campaigns, overview). | Tested |
| S3 | The legacy-route 404 (`COMPANY_WORKSPACE_ROUTE`) tells an authenticated user who already holds a company ID that it is a company. | Accepted (low) |
| S4 | Employees see only their own or shared campaigns and lists and only their own addresses; admin-only routes return 403. | Tested |
| S5 | The engine enforces the company rule at **every dispatch step**: revoking send permission, approval trust, membership or the plan feature, or filling a limit, stops the next message. | Tested directly against `problems()` / `reserve()` |
| S6 | Invited addresses are granted with the inviter's authority only if the inviter is still an active admin and the address is still shared and confirmed. | Tested |
| S7 | Removal order fixed in review: membership is removed first, then work is reassigned. | Fixed, tested |
| S8 | Every write checks the request origin; unknown request fields are rejected; versioned updates refuse stale edits. | Tested |
| S9 | Platform sending hold untouched: `CAMPAIGN_SENDING_SUSPENDED=true` in every test; a company send stops at the hold with **no job created**. | Tested |
| S10 | Plain-language interceptor drops the engine's technical `errors` list from rewritten responses (no internal codes to company users). | Tested |
| C1 | Individual workspaces: full isolated runner and both Playwright regressions pass; legacy invitation accept unchanged (`member-admin` 9/9, `auth-integration` 11/11). | Tested |
| C2 | Per-message overhead for company jobs: a few extra small queries per dispatch step (settings, grant, policy, buckets). Not load-tested. | Open |

No secrets, tokens or connection strings are logged, returned or committed.

## 8. Known limitations and unresolved issues

**Must resolve before any pilot:**
1. **Companies cannot add contacts.** Contact and import routes are workspace routes, which are closed to company workspaces, and Phase A built no company contact or import screen. Recipient lists therefore have no contacts to match, and `canImportRecipients` is stored but not used yet. → Phase B: company contacts and import under `/api/company/:c/*`, enforcing `canImportRecipients`.
2. **No CI run** (see §3).
3. **Real sending never exercised.** All provider, DNS and email traffic was faked; the platform hold stayed on. A controlled staging verification is required before enabling.
4. **Migration not applied anywhere real** (by design). It needs approval, a backup and the owner-only migration step.

**Product limitations (Phase A scope):**
5. The editor is heading + message only (no designer, templates or images).
6. "30-day" limits are fixed 30-day windows starting at the first message after a reset, not a true rolling window.
7. Reports are verified only with seeded records; there is no export.
8. Engine events in the audit log have mechanical names ("Sending job created."), marked "Technical event".
9. No email notifications for approvals (U-5: in-app only).
10. The "coming soon" screen says "Back to my workspace" (the individual product's term).
11. Accessibility is checked by an automated sweep only; no axe engine and no manual screen-reader pass.
12. No load testing of the company rule's per-message lookups.

**Pre-existing (not introduced by Phase A):**
13. `CampaignService.audience()` counts the whole workspace for static segments.
14. Local `main` ref in the worktree is stale (branch is based on `origin/main` = `a374d44`).
15. `frontend/tsconfig.tsbuildinfo` has unrelated local changes and was never staged.

## 9. User-facing copy

`docs/company-team/phase-a-ui-copy.txt`, about 825 entries, generated from the source files. Placeholders appear in `{braces}`, and example numbers appear as 7. Every company API message, activity sentence and send-blocked reason is covered by tests that reject technical wording.

## 10. Confirmations

- **No production or staging changes.** Nothing was deployed. No production or staging database was read, migrated or written. No environment variables were changed anywhere real.
- **No real sending was activated.** Sending holds were not changed, and every test kept `CAMPAIGN_SENDING_SUSPENDED=true`.
- **Nothing was merged to `main`, and no pull request was opened.** Only `company/phase-a` was pushed.
- **All database work ran on disposable local PostgreSQL clusters** (never port 5432), and each was stopped after its run.
- **Phase 6 and Phase 8 documentation, and all unrelated working-tree changes, were left untouched.**
- **Phase A is not marked production-ready.** Phase B will not start until you approve this report.
