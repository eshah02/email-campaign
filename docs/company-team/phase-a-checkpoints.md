# Company Campaign Sending — Phase A developer checkpoints

Branch: `company/phase-a` (never merged to `main` without owner approval).
Every database operation in this phase ran against **disposable local PostgreSQL clusters only**: the
isolated runner on port 55432, a fresh cluster each run, stopped afterwards. Production, staging and
local port 5432 were never touched. No email was sent, and no provider, DNS or production setting was changed.

Checkpoint procedure (roadmap §3.2): builds → `npm test` → `company-module-postgres` (plus touched
suites) through the isolated runner → Playwright smoke test with mocked APIs → self-review → docs.

---

## A1 — Foundation

### Delivered
| Area | What was built |
|---|---|
| Migration A | `20261208120000_company_campaign_sending` (additive only): `WorkspaceKind` enum and `Workspace.kind` (default `INDIVIDUAL`); `Campaign` and `Segment` `ownerUserId` and `visibility` (default `COMPANY`, so existing rows behave as before); new tables `CompanyProfile`, `CompanySendingPolicy`, `CompanyMemberSettings`, `CompanyEntitlementGrant`, `CompanyInvitationTerms`, `CampaignAssignment`. CHECK constraints on visibility, assignment role, grant source and grant window. |
| Backfill | **Not needed.** Every new column has a default that keeps current behaviour, and new tables start empty. No backfill script was written, so none can be run by mistake. |
| Switch | `COMPANY_MODULE_ENABLED` (off unless exactly `true`; documented in `backend/campaign.env.example`). Off: the context reports `enabled:false`, and every other `/api/company` route returns 503 `COMPANY_MODULE_DISABLED`. |
| Entitlements | `src/company/entitlement.ts`: resolves the newest unrevoked, unexpired grant; feature keys `company.access`, `company.domains`, `company.identities`, `company.employees`, `company.sending`, `company.reports`; `requireFeature` → 403 `COMPANY_PLAN_REQUIRED`. Preview limits: 3 domains, 90 days, 25 people by default. Members see a summary only, never the staff reason or the grant id. |
| Access | `src/company/company-access.ts`: company context (role mapping Owner=OWNER, Admin=ADMIN, Employee=EDITOR); `requireAdmin` and `requireOwner`; visibility `where` helpers for campaigns (own + assigned), lists (own + shared) and sender addresses (granted). A non-member, a suspended member, an individual workspace and a malformed id all get the same 404. |
| Legacy-route guard | `src/company/legacy-guard.ts` + `AuthGuard`: **every** `/api/workspaces/:id/...` route returns 404 `COMPANY_WORKSPACE_ROUTE` for a company workspace, for every role (stricter than "employees only" in the roadmap; admins also work only through `/api/company`, so the plan gates cannot be bypassed). The kind never changes, so lookups are cached (at most 5,000 entries). Individual workspaces are unchanged. |
| API | `GET /api/company/context`, `POST /api/company` (at most 5 owned companies; 10 creations per hour per user), `GET /api/company/:c`, `PATCH /api/company/:c/profile` (admin only; optimistic `version`). Staff only: `GET`/`POST /api/platform/company-grants` and `POST /api/platform/company-grants/:id/revoke` (reason required; one active grant per company; 1–90 days; workspace `AuditEvent` + `PlatformAuditEvent`, both written in the same transaction). |
| Audit actions | `company.created`, `company.profile.updated` (changed field names only), `company.preview.granted`, `company.preview.revoked`. |
| `GET /api/workspaces` | Now includes `workspace.kind`. The regular workspace switcher hides company workspaces. |
| UI | A new sidebar group "COMPANY" with the **Company Campaign Sending** tab, shown to everyone (main menu unchanged at 7 sections). Module shell with these states: coming soon (switch off), landing, three-step create-company wizard, locked (no Company Plan, with separate admin and employee wording), company switcher, Overview with a setup checklist, Company settings (read-only for employees), and Early access (staff) for granting and revoking. A user whose only memberships are companies reaches the module from the create-workspace screen. |
| Copy | All API text is in `backend/src/company/copy.ts` and all UI text in `frontend/components/company/copy.ts` (to be compiled into the Phase A copy file). |

### Checkpoint results (2026-12-07)
| Check | Result |
|---|---|
| Backend `npm run build` | Pass |
| Frontend `tsc --noEmit` and `next build` | Pass |
| Backend `npm test` | 412/412 pass (403 existing + 9 new in `company-foundation.test.cjs`) |
| `company-module-postgres` (isolated runner) | 7/7 subtests pass |
| Full isolated runner (all 16 suites; migration count 22, public tables 93) | All pass. The first full run hit the known Windows P1001 flake in `sending-integration` (13/17: one lost connection, then two dependent failures). Re-run alone: 17/17. `company-module-postgres`, which the stopped run had not reached, was re-run after the final build: 7/7. |
| Playwright `playwright.company.config.ts` (new, mocked APIs) | 5/5 pass |
| Playwright UI regression (`playwright.ui.config.ts`) | 89/89 pass. One fixture line was added to `ui-followup.spec.ts`: its strict route list rejected the new `/api/company/context` call once the drawer's last button became the company tab. |
| Playwright dispatch and auth (`playwright.dispatch.config.ts`) | 58/58 pass |
| Playwright default config (`analytics`, `audience`, `campaigns`, …) | Not run: these need a live seeded backend on :4011, which is outside the mocked-API checkpoint. Unchanged from before. |

### Self-review notes
- Authorization: every company route resolves membership first; profile writes are admin-only; staff routes check `PLATFORM_ADMIN_USER_IDS` and are rate-limited; writes use `protectOrigin` (a foreign Origin gets 403; a missing Origin is allowed, as on every existing route).
- No secrets in responses or logs. Grant reasons are visible to staff only.
- Backward compatibility: additive migration; existing rows keep `visibility='COMPANY'` and `ownerUserId=null`; the individual-workspace API and UI behave as before (verified by the regression suites).
- Known and accepted: the legacy guard's 404 tells an authenticated non-member that an id belongs to a company. Ids are random UUIDs; previously a non-member got a 403 for any existing workspace, so this reveals no more than before.
- Isolated runner: assertions updated to 22 migrations and 93 public tables; the `company_module_<ts>` schema was added to the disposable-database guard allowlist.

---

## A2 — Domain Connection

### Delivered
| Area | What was built |
|---|---|
| API (admins only) | `GET/POST /api/company/:c/domains`, `GET /api/company/:c/domains/:id`, `POST …/:id/check`, `POST …/:id/disconnect`, `POST …/:id/reconnect`, `POST /api/company/:c/sending-permission`. Add, check, reconnect and sending permission need the `company.domains` feature (403 `COMPANY_PLAN_REQUIRED`). Employees get 403 `COMPANY_ADMIN_REQUIRED` on every domain route. |
| Engine reuse | Thin wrappers over the existing managed-domain engine (`DomainOnboardingService.start/status/check`, `SendingSetupService.domains/domainAction/updateSettings`). Company domains use only EmailGenZ's managed sending account (OD-13): the add request accepts only `domain`. No engine code changed. |
| Limits | The domain limit comes from the entitlement (`maxDomains`, preview default 3); disconnected domains don't count. Adds are serialised per company so simultaneous adds cannot pass the limit check together. |
| Disconnect | Blocked with 409 `DOMAIN_IN_USE` while any active sender address uses the domain (OD-10). Reconnect respects the limit. |
| Simplified status | `CONNECTED`, `CHECK_DUE`, `WAITING`, `ACTION_NEEDED`, `NOT_STARTED`, `NEEDS_SUPPORT`, `DISCONNECTED`, mapped from the engine stage. A domain is usable for addresses when `CONNECTED` or `CHECK_DUE`. |
| Plain-language catalogue | `backend/src/company/domain-catalogue.ts` covers every check code and every blocker code the engine produces, each with a title, an explanation and a fix. A unit test parses `domain-setup-readiness.ts`, so a new engine code without an entry fails the build's tests. |
| Wizard data | Four steps (ownership → email records → email policy → connected) with states; record cards (type, full and short host, value, priority, plain purpose); provider guidance (name and link); suggested combined record; "send instructions to my IT person" (copyable text containing only the public records); a technical details panel (engine stage, phase, check and blocker codes). |
| Company-wide items | "Company sending not allowed yet" (the admin ticks a consent box → engine sending authorization), "Waiting for EmailGenZ approval" (the existing platform approval), the sending service being off, and pauses. |
| Audit actions | `company.domain.added`, `company.domain.checked`, `company.domain.disconnected`, `company.domain.reconnected`, `company.sending.allowed` (plus the engine's own audit events). |
| UI | Domains tab (admins only): list with status badges and limits; add form; company-wide items with the consent checkbox; domain detail with status, Check now, stepper, problems with fixes, record cards with copy buttons, provider link, IT instructions with copy, technical details, disconnect (disabled while addresses exist) and reconnect. |

### Checkpoint results (2026-12-07)
| Check | Result |
|---|---|
| Backend build, frontend `tsc` and `next build` | Pass |
| Backend `npm test` | 417/417 (5 new in `company-domains.test.cjs`) |
| `company-module-postgres` | 8/8, with a fake DNS and fake provider walking add → ownership not found → ownership confirmed → records → Connected; covers disconnect blocking, limit, cross-company isolation and audit |
| `domain-onboarding-postgres` (engine regression) | 26/26 |
| Playwright company smoke | 7/7 (2 new: full wizard with clipboard checks; employee has no Domains tab, and disconnect is blocked while addresses exist) |
| Playwright UI regression | 89/89 |

### Self-review notes
- No secrets: the records shown are public DNS values; provider keys and webhook secrets never leave the engine.
- Engine error messages that pass through (for example "Ask your workspace administrator…") still use individual-workspace wording in a few rare 409 cases. To be covered in the A7 copy review.
- The test suite sets `CAMPAIGN_SENDING_SUSPENDED=true`; the platform hold stays on throughout.

---

## A3 — Sender Addresses

### Delivered
| Area | What was built |
|---|---|
| API | `GET /api/company/:c/addresses` (admins: every address, the people list, connected domains; employees: only addresses they can use, plus their own personal address while it awaits their confirmation). Admin only: `POST …/addresses`, `POST …/:id/send-confirmation`, `POST …/:id/assign`, `POST …/:id/unassign`, `POST …/:id/disable`, `POST …/:id/enable`. Create, confirmation, assign and enable need `company.identities`. |
| Engine reuse | Existing identity creation (`saveIdentity`), classification (`SenderGrants.classify`), mailbox confirmation (`requestConfirmation` and the existing public and personal confirmation links), grants and revocation. Addresses are created only on a **connected** company domain, using that domain's EmailGenZ-managed connection (OD-13). Gmail never appears (OD-9). |
| Shared and personal | Shared: the admin gives a reason (who controls the mailbox), the mailbox holder confirms through the "shared mailbox" link, then the admin gives employees access. Personal: assigned to one employee, who confirms it themselves while signed in (an admin cannot confirm it for them), and only that employee can be given access. |
| Engine change (one line, reviewed) | `SenderGrants.grant` previously allowed grants only for OWNER, ADMIN and CAMPAIGN_MANAGER. It now also allows **EDITOR in a COMPANY workspace** (company employees). The role list itself, every other rule, and send-time authorization (`senderAuthorizationIssues`, which never checked roles) are unchanged. `sender-authorization-postgres` 22/22. |
| Rules | Postal address required (from Company settings); default sender name = legal company name; default reply address from the profile; duplicate addresses get a plain message; a failed classification removes the half-created address; turning an address off and back on requires a new confirmation (engine behaviour). |
| Status | `READY`, `WAITING_FOR_CONFIRMATION`, `NEEDS_CONFIRMATION`, `OFF`, using the same confirmation rules the sending engine enforces. |
| Audit actions | `company.address.created`, `company.address.confirmation_sent`, `company.address.assigned`, `company.address.unassigned`, `company.address.disabled`, `company.address.enabled` (plus the engine's own `sending.*` events). |
| UI | Admin "Sender addresses": catalogue with status, kind, people with access (removable chips), send confirmation, give access (dialog), turn off and on, and a create form (address @ connected domain, sender name, reply address, shared or personal, person or reason) with plain explanations when creation is not possible. Employee "My addresses": usable addresses only, plus a hint for their own unconfirmed personal address. |

### Checkpoint results (2026-12-07)
| Check | Result |
|---|---|
| Backend build, frontend `tsc` and `next build` | Pass |
| Backend `npm test` | 419/419 (2 new in `company-addresses.test.cjs`) |
| `company-module-postgres` | 9/9. A3 covers: employee denied; only connected domains; duplicate; EmailGenZ approval still required before any confirmation email; shared confirmation via the public link; personal confirmation only by the employee; assignment; the sending engine authorizes the employee and refuses an unassigned admin; unassign; turn off; domain disconnect still blocked; cross-company isolation; audit |
| `sender-authorization-postgres` (engine regression) | 22/22 |
| Playwright company smoke | 10/10 (3 new) |
| Playwright UI regression | 89/89 |

### Self-review notes
- Confirmation emails go through the existing engine, which still requires EmailGenZ platform approval and respects every pause. In tests the provider is fake and captures the link; the suite enables `SENDER_CONFIRMATION_DURING_SUSPENSION` only inside the disposable test process.
- Employees never receive the people list or other people's access lists.
- Some engine refusal messages that pass through (for example "Confirm this sender mailbox before granting access to it.") use the engine's wording. To be covered in the A7 copy review.

---

## A4 — Employees and Permissions

### Delivered
| Area | What was built |
|---|---|
| API (admins) | `GET /api/company/:c/employees` (people with role, status, permissions, campaign and address counts; open invitations with their terms; places used). `POST …/invitations`, `POST …/invitations/:id/cancel`, `PATCH …/employees/:userId/permissions` (versioned), `POST …/employees/:userId/role`, `…/suspend`, `…/reactivate`, `…/remove` (`confirm: true`, `reassignTo`). `GET/PATCH …/policy` (versioned). `GET …/activity`. Invitations need `company.employees`. |
| Invitations | Email, role (Employee, or Admin for the owner only), starting permissions (defaults from the sending rules), personal quotas and up to 20 **shared, ready** addresses. Stored in `CompanyInvitationTerms`. Places = members + open invitations, capped by the access limit (preview: 25) under an advisory lock. Duplicate, existing-member and unavailable-address cases have plain messages. In development and test the response carries the invitation code; elsewhere the existing invitation email queue is used (no new email type, U-5). |
| Accepting | The existing `POST /api/invitations/accept` (email must match, single use, expiry, no reactivation of a suspended membership). For company workspaces the same transaction now creates `CompanyMemberSettings` from the invitation terms (or the policy) and records `company.employee.joined`. After the transaction the invited shared addresses are given, using the inviter's authority, **only if the inviter is still an active admin** and each address is still shared and confirmed; skipped addresses are counted and recorded. Response gains `kind`. Individual-workspace invitations are unchanged (`member-admin-postgres` 9/9, `auth-integration` 11/11). |
| OD-14 and safety | Reuses `MemberAdmin`: at least one active owner, nobody changes their own access, and only the owner invites, promotes, demotes, suspends or removes admins. Admins manage employees. Employees cannot reach any people, rules or activity route. |
| Permissions | `canSend` (default off), `requiresApproval` (default on), `canSchedule`, `canImportRecipients`, daily and monthly personal quotas. A personal quota can never exceed the company limit or the access limit. Settings apply to employees only. A demoted admin starts from the policy defaults. Enforcement at send time arrives in A5. |
| Removal | The membership is removed first (engine rules), then the person's campaigns and recipient lists move to an active member of the admin's choice (default: the admin). Address access ends with the membership. |
| Sending rules | Starting permissions for new employees, default personal quotas, company daily and monthly limits (never above the access limit). |
| Activity feed | `src/company/activity.ts`: every `company.*` audit action has a plain sentence ("Jane joined the company as an employee."). Engine technical events are not shown. A unit test fails if a new company audit action has no sentence. |
| UI | Admin tabs **People** (list, edit permissions dialog, make admin or employee for the owner, suspend and reactivate, remove dialog with "move their work to" and an explicit confirmation; open invitations with cancel; invite form with permissions, quotas and shared ready addresses), **Sending rules**, **Activity**. "Have an invitation code?" on the landing page and in the company top bar. |
| Audit actions | `company.employee.invited`, `…invitation_cancelled`, `…joined`, `…addresses_applied`, `…permissions_changed`, `…role_changed`, `…suspended`, `…reactivated`, `…removed`, `company.policy.updated`. |

### Checkpoint results (2026-12-07)
| Check | Result |
|---|---|
| Backend build, frontend `tsc` and `next build` | Pass |
| Backend `npm test` | 422/422 (3 new in `company-employees.test.cjs`) |
| `company-module-postgres` | 10/10. A4 covers: employee and outsider denied; policy limits within access, stale version refused; invite validation, quota ceiling, unavailable address, existing member, duplicate; only the invited person can accept; terms become settings; invited address given on joining; employees cannot change their own settings; stale permission edits refused; nobody changes their own access; OD-14 (admin cannot invite admins, promote, or suspend the owner); admin edits an employee without settings; suspend and reactivate; demotion uses policy defaults and removes admin access; last owner protected; removal confirmation, invalid heir, reassignment of campaigns and lists, no remaining address access; people limit and cancellation; activity sentences; audit |
| `member-admin-postgres`, `auth-integration` (regression) | 9/9, 11/11 |
| Playwright company smoke | 13/13 (3 new) |
| Playwright UI and dispatch regression | 89/89, 58/58 |

### Self-review notes
- Fixed during review: removal originally moved campaigns before the engine removal ran; if the removal was refused, work would already have moved. The order is now removal first.
- Demoting an admin to employee revokes their address access (engine rule for non-sending roles); the owner must give addresses again.
- The existing accept route's refusal message ("Invalid, expired or mismatched invitation") is replaced in the company UI by a plain explanation; the API message itself is unchanged to keep the individual flow identical.
- Previously stored employee settings are kept if a person is demoted, promoted and demoted again.

---

## A5 — Company Campaigns, Recipient Lists, Approvals and Sending Rules

### Delivered
| Area | What was built |
|---|---|
| API (every member; rights per campaign) | `GET/POST /api/company/:c/campaigns`, `GET/PATCH …/campaigns/:id`, `POST …/:id/visibility`, `POST …/:id/collaborators`, `POST …/:id/collaborators/remove`, `POST …/:id/{request-approval,approve,reject,schedule,unschedule,send,pause,resume,cancel}`, `GET …/campaign-options`, `GET …/approvals`, `GET/POST …/lists`, `POST …/lists/:id/visibility`. |
| Visibility | Admins see every campaign and list. Employees see their own, those they work on (collaborators) and those shared with the whole company. Employee campaigns and lists are **private by default** (OD-3); admin ones default to the whole company. Shared contact base with owned lists (OD-6). |
| Rights | Edit: owner, collaborators, admins. Visibility and collaborators: owner or admin. Approve: admins; an employee only for **their own** request and only with `canSend` and `requiresApproval = false`. Ask for changes: admins. Send/resume: admins, or employees with `canSend` (plus `company.sending`). Schedule: admins, or employees with `canSend` and `canSchedule`. Employees can only choose addresses given to them and lists they can see. |
| Simple editor | Heading + message on top of the standard validated email layout (unsubscribe block and company address always included). Sender name starts as the legal company name. |
| Approvals | In-app only (U-5): admins have a "Waiting for your approval" list; employees see their own waiting campaigns. Uses the existing approval records, so any edit after approval needs a new approval. |
| Engine company rule (`src/sending/company-rules.ts`, called from `SendingService.problems()` at every dispatch step) | For COMPANY workspaces only: an employee dispatcher must be active with `canSend`; an employee approver is accepted only for their own request with `canSend` and no approval requirement; the company must hold `company.sending` (`COMPANY_PLAN_REQUIRED`); full company or employee limits stop the next step. Individual workspaces: one extra lookup, otherwise unchanged. |
| Limits (`reserve()`) | Buckets in the existing `SendRateBucket` table: employee daily, employee 30-day, company daily, company 30-day (company limits capped by the access limits). Admins have no personal limit. A send whose audience exceeds the allowance left is refused before a job is created. |
| Plain language | Engine refusals are translated (`DISPATCH_TEXT` in `copy.ts`): codes and workspace wording never reach company users. New codes also have engine guidance entries. |
| UI | **Campaigns** tab (all members): waiting-for-approval list (admins), filters (All, Mine, Waiting), create, editor (details, address, list, save), actions by status and rights, sharing and collaborators, approval history. **Recipient lists** tab: list, create (optional tag), share or make private. |
| Audit actions | `company.campaign.{created,visibility_changed,collaborator_added,collaborator_removed,request_approval,approve,reject,schedule,unschedule,send,pause,resume,cancel}`, `company.list.{created,visibility_changed}`; all have activity sentences. |

### Checkpoint results (2026-12-07)
| Check | Result |
|---|---|
| Backend build, frontend `tsc` and `next build` | Pass |
| Backend `npm test` | 425/425 (3 new in `company-campaigns.test.cjs`; activity test extended) |
| `company-module-postgres` | 11/11. A5 covers: private by default and hidden from other employees; admin sees all; outsider denied; employee address options; private and shared lists; sender and list restrictions; stale edit refused; message size; collaborators; visibility owner-only; approval request, self-approval refused when approval is required, employee cannot approve others or reject, approval inbox scoping, reject needs comments, approve; send refused without permission; send blocked by the platform hold with a plain message and **no job created**; engine rule (dispatcher permission, permission turned off, self-approval allowed only when trusted and only for own request, plan feature); limit buckets reserved, room calculation, full personal and company limits stop the next step; shared campaign read-only for others; activity and audit |
| Full isolated runner (all suites, engine regression) | Pass: 18 suites, 0 failures (managed-webhook-recovery 27, domain-onboarding 26, domain-setup 12, resend-campaign 15, dispatch-activation 11, scheduled-dispatch 11, sender-authorization 22, member-admin 9, auth-integration 11, sending-controls 18, domain-authentication 8, failed-domain-reconciliation 14, phase7c-review 7, campaign-integration 10, sending-integration 17, company-module 11); 22 migrations, disposable cluster only |
| Playwright company smoke | 16/16 (3 new) |
| Playwright UI and dispatch regression | 89/89, 58/58 |

### Self-review notes
- Real sending was never exercised: `CAMPAIGN_SENDING_SUSPENDED=true` throughout, so every company send in tests stops at the platform hold. The company rule, limits and approvals were verified directly against `problems()`, `reserve()` and `companyRoom()`.
- The "30-day" limits are fixed 30-day windows that start with the first message after a reset, not a true rolling window.
- Company limit buckets are checked and reserved per message like the existing workspace and connection limits; a full limit pauses the job with a plain reason, and resuming needs the limit to reset.
- Scheduling in the UI is two calls (save the schedule, then arm it); if arming is refused, the campaign stays scheduled-but-not-armed exactly as in the individual product, and the screen shows the reason.
- Accessibility fix during review: every "Open" button has a name that includes the campaign name.

---

## A6 — Admin Overview, Reports and Audit Log

### Delivered
| Area | What was built |
|---|---|
| API (admins) | `GET /api/company/:c/overview`, `GET …/reports?days=7|30|90` (needs `company.reports`), `GET …/audit?page=&kind=company&person=`. |
| Overview | Live setup checklist (company, connected domain, sending allowed, EmailGenZ approval, ready address, team invited); counts (people, suspended, open invitations, connected domains, ready addresses, campaigns waiting); campaigns by status; sending this period (company today and 30-day usage against the effective limit, pause notice) and per-employee usage against personal limits, read from the same limit buckets the engine enforces. |
| Reports | Per campaign (sent by, recipients, delivered, could not be delivered, unsubscribed) and per person, plus totals, from recorded recipient timestamps. Read-only; no new tracking. |
| Audit log | Every audit event of the company, 50 per page, newest first. Company events in plain sentences (shared with the activity feed); engine events get a readable name and are marked "Technical event". Filters: company changes only, by person. |
| UI | Admin **Overview** replaced by the live overview (employees keep the simple welcome); new admin tabs **Reports** (period switch, totals, two tables with row headers) and **Audit log** (filter, pager with live page status). |

### Checkpoint results (2026-12-07)
| Check | Result |
|---|---|
| Backend build, frontend `tsc` and `next build` | Pass |
| Backend `npm test` | 426/426 (1 new in `company-insights.test.cjs`) |
| `company-module-postgres` | 12/12. A6 covers: employee and outsider denied; checklist all done after A2–A4; counts and effective limits (500/day, 10,000 per 30 days); per-employee usage; a seeded delivery record appears in overview usage and in reports (totals, per campaign, per person); reports locked without `company.reports`; audit pagination, company-only filter, readable engine events, person filter and validation |
| Playwright company smoke | 18/18 (2 new; fixture gained a default overview) |
| Playwright UI regression | 89/89 |

### Self-review notes
- Report numbers come only from data the engine already records; in Phase A no real campaign is sent, so reports were verified with a seeded record that the test removes afterwards.
- Engine audit names are mechanical ("Sending job created."); they are shown only in the admin audit log and marked as technical.
- No export (CSV) in Phase A.

---

## A7 — Employee Dashboard, Copy Review and Accessibility

### Delivered
| Area | What was built |
|---|---|
| Employee dashboard | `GET /api/company/:c/me` (any member): own permissions, ready addresses, campaigns needing attention (changes requested, waiting, approved or scheduled, drafts), personal usage against personal limits, whether sending is included. Employees with active access see it as their Overview. |
| Copy review | `src/company/plain-errors.ts`: an interceptor on the company controller only. Any refusal from the reused engines that still uses workspace or technical wording is rewritten into plain company language (25 specific rewrites plus a safe generic sentence). Company messages pass through unchanged. A unit test parses every refusal message in the reused engine files and fails if one would reach company users with technical wording. Duplicate list names now get a plain 409 instead of a server error. |
| Accessibility | Playwright sweep over every admin tab, the campaign editor and a dialog: every input, select and textarea has a label; every button has a name; dialogs are named; ids are unique; no empty headings; tabs expose `aria-current`; the dialog closes with Escape. Earlier fixes: named "Open" buttons, table row headers, live pager status. |
| Copy file | `docs/company-team/phase-a-ui-copy.txt`, generated from the source files (screens, API messages, send-blocked reasons, domain texts, statuses, activity sentences, safety-net rewrites, connection errors). |

### Checkpoint results (2026-12-07)
| Check | Result |
|---|---|
| Backend build, frontend `tsc` and `next build` | Pass |
| Backend `npm test` | 428/428 (2 new in `company-plain-errors.test.cjs`) |
| `company-module-postgres` | 13/13. A7 covers: employee and owner dashboards, outsider denied; campaign not ready, reject without comment, repeated approval request and unschedule all return plain messages through the live interceptor; duplicate and over-long list names |
| Full isolated runner | Pass: 18 suites, 271 tests, 0 failures |
| Playwright company smoke | 20/20 (2 new: employee dashboard, accessibility sweep) |
| Playwright UI and dispatch regression | 89/89, 58/58 |

### Self-review notes
- The interceptor removes the engine's technical `errors` list from rewritten responses; the original message is not returned to company users.
- No automated accessibility engine (axe) is installed and none was added, to keep dependencies unchanged; the sweep checks the most common failures only. A manual screen-reader pass is still recommended.

---

## A8 — Company Contacts, File Import, Personal Lists and the Do-Not-Email List (Phase A completion)

Added after the owner did not approve the first Phase A report (2026-12-07). The owner's requirement: employees and admins each have independent contacts, CSV import, manual contacts, personal lists and campaigns; admins additionally oversee all campaigns, approvals and company settings; employees never see each other's private contacts, lists or campaigns; company-wide suppression applies to everyone. Design: [07-company-contacts.md](07-company-contacts.md). This supersedes OD-6.

### Delivered
| Area | What was built |
|---|---|
| Data | Migration `20261209120000_company_contacts`: `Contact.ownerKey` (member id for company contacts, `''` elsewhere), unique key `(workspaceId, normalizedEmail, ownerKey)` replacing `(workspaceId, normalizedEmail)`, index `(workspaceId, ownerKey, createdAt)`, `CompanySendingPolicy.personContactLimit`. No row updated or deleted. The 4 legacy lookups in `saas.controller.ts` / `contact-import.service.ts` use `ownerKey: ''`. |
| Contacts API | `src/company/contacts.service.ts` + `contact-lists.ts`: list/search/paginate own contacts; admin read-only view of one person or everyone; add one contact; edit names; delete; two-step CSV/XLSX import (preview with suggested columns, then import with column mapping, recorded agreement and optional list); limits per person; `canImportRecipients` enforced for employees. |
| Lists | Lists always start with the rule `owner = <creator>`. Kinds: "All of my contacts" and "Only the people I choose" (internal `list:<uuid>` tag). Add or remove own contacts on own lists. Only admins can share, and only their own lists. List rows show how many people can receive emails. |
| Engine | `compileRules` supports `owner`. `companyDispatchRule` adds `COMPANY_LIST_UNSCOPED`: a company send whose frozen audience is not limited to one member is refused at every dispatch step. |
| Do-not-email list | Company-wide (existing `Suppression`): any member can add; admins can view and remove company-added entries only. New contacts on the list are created unsubscribed. `SendingService.suppress()` already stops every member's copy of the address. |
| Removal | Removing a member moves their contacts (except addresses the new owner already has) to the person taking over and re-points their lists. |
| Screens | New Contacts tab: count and limit, search, list filter, admin "Show contacts of" (read-only), select and add to or remove from a list, delete with confirmation, add-contact form with agreement, file import with preview table, column choice, agreement and results, do-not-email section. Lists tab rewritten. Sending rules: contact limit. Dashboards: contact counts. Permission renamed "Can add and import contacts". |
| Copy | About 160 new entries; the copy file regenerated; new plain rewrites for every file-reader message. |

### Checkpoint results (2026-12-07)
| Check | Result |
|---|---|
| Backend build, `prisma validate`, frontend `tsc` and `next build` | Pass |
| Backend `npm test` | 437/437 (9 new in `company-contacts.test.cjs`) |
| `company-module-postgres` | 14/14 (new subtest: permission, agreement, two employees holding the same address privately, cross-employee 403/404, admin oversight read-only, file import into a list with skipped-row reasons, list membership limited to own lists and contacts, the owner rule reaches only the owner's contacts, `COMPANY_LIST_UNSCOPED`, approved revision keeps the owner rule, send still stopped by the platform hold with no job, company-wide do-not-email across owners, permanent entries cannot be removed, contact limit, removal transfer without duplicates, database refuses a duplicate per owner, dashboards, activity and audit) |
| Migration check (`scripts/ops/migration-check.cjs`, disposable cluster) | Pass: no drift, no blocking statements, 93 tables |
| Full isolated runner | Pass: 16 suites, 232 tests, 0 failures; 23 migrations, 93 tables |
| Playwright company smoke | 22/22 (lists test rewritten; 2 new contacts tests with accessibility checks) |
| Playwright UI and dispatch regression | 89/89, 58/58 |

### Self-review notes
- Line endings: Python text-mode writes had converted six LF files to CRLF during development. This was found with a byte count against `HEAD` and reverted, and the diffs are minimal.
- A circular import (`employees.service` → `contacts.service` → `SendingService`) stopped the app from starting. The shared helpers now live in `contact-lists.ts`, which imports no services. A boot check confirmed the fix.
- Correction: the A7 entry and the first report gave the full-runner total as "18 suites, 271 tests". Their own per-suite numbers add up to 16 suites and 231 tests, plus two migration checks. The A7 runner did pass; only the total was wrong.
- List names remain unique across the company (existing `Segment` key). The refusal is worded neutrally, but it still shows that a name is taken.
