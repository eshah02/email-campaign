# Company & Team Campaign Sending: Phase C report (roles, O2, permission matrix)

Date: 2026-12-09. Branch `company/phase-a` (worktree `.tmp/phase-5`). Local work only:

- nothing in Phase C has been pushed, merged or deployed;
- no settings, DNS or environment variables were changed;
- no real email was sent.

Statuses use the same scale as `final-completion-report.md` (COMPLETE — VERIFIED LOCALLY, BLOCKED — REQUIRES APPROVAL, DEFERRED BY DECISION, and so on).

---

## 1. Inventory before Phase C (inspected first, at `bd18f8a`)

| Item | Status before Phase C | Evidence |
|---|---|---|
| Company tab visible to every signed-in user, locked experience without entitlement | COMPLETE | Playwright "every user sees the tab"; `locked` copy; `company-module-postgres` A1 |
| Two areas: Company Configuration and Company Campaign Sending | PARTIAL | One flat tab bar mixing both; configuration tabs hidden from employees |
| Roles | PARTIAL | Only Owner, Admin and "Employee" (stored as `EDITOR`). No Campaign Manager, Editor or Analyst behaviour |
| Owner protection (no one else may remove, demote or suspend the Owner) | PARTIAL | `MemberAdmin` keeps one Owner; company `manageable()` blocked Admin→Admin changes but had no explicit Owner rule; generic `/workspaces/:id/members` routes untested for company workspaces (they were in fact already refused, see §2.3) |
| Administrator subordinate to Owner (OD-14) | COMPLETE | Admin promotion/demotion owner-only |
| Campaign Manager runs the full lifecycle independently | PARTIAL | Possible as an "Employee" with `canSend` and no approval, but no named role |
| Editor (content only) and Analyst (read only) | MISSING | |
| Missing optional roles never block the company | COMPLETE (trivially) | No optional roles existed |
| Backend permission matrix | PARTIAL | `isAdmin` checks scattered through services; no capability table |
| IDOR, cross-company, owner-escalation tests | PARTIAL | Cross-company and member isolation covered (B3, B13); no role-escalation or generic-route tests |
| Owner company-wide contacts | MISSING | R-14 applied equally to Owner and Admins |
| Contact isolation between members | COMPLETE | B1–B10, B13 |
| Domain workflow | COMPLETE — VERIFIED LOCALLY (simulated) | B11, B14 |
| Campaign workflows (create, edit, preview, approve, schedule, send, pause, resume, cancel) | COMPLETE — VERIFIED LOCALLY | A5, B12, B15 |
| Delete a campaign from the company screens | MISSING | Engine archive existed, not exposed |
| Dashboard on real data | COMPLETE | `company-insights`, A6 |
| Reports | PARTIAL | Admins only; no per-person scope |
| Report export | NOT STARTED, not in approved scope | `02-requirements` has no export requirement |
| O2: member removal in one transaction | BLOCKED — REQUIRES APPROVAL (now approved by this Phase C prompt) | `phase-c-o2-plan.md` |
| O2: campaign creation in one transaction | BLOCKED — REQUIRES APPROVAL (now approved) | same |
| Usability (O3 import progress, preview, audit filter) | COMPLETE — VERIFIED LOCALLY | Playwright |

## 2. What Phase C implemented

### 2.1 Five roles and a backend permission matrix

`backend/src/company/company-access.ts` now holds one capability table (`CAPABILITIES`). Every company service checks it with `requireCapability()` or `can()`. The screens only follow what the server returns.

| Capability | Owner | Admin | Campaign Manager | Editor | Analyst |
|---|---|---|---|---|---|
| Company configuration (profile, domains, addresses, people, rules, activity, audit, dashboard) | ✅ | ✅ | ❌ | ❌ | ❌ |
| Manage Administrators (invite, promote, demote, suspend, remove) | ✅ | ❌ | ❌ | ❌ | ❌ |
| Manage Campaign Managers, Editors and Analysts | ✅ | ✅ | ❌ | ❌ | ❌ |
| Change, suspend or remove the Owner | nobody (Owner cannot change themself either) | ❌ | ❌ | ❌ | ❌ |
| See every campaign | ✅ | ✅ | own, assigned, company-visible | own, assigned, company-visible | company-visible only |
| Create campaigns; edit content of own/assigned | ✅ | ✅ | ✅ | ✅ | ❌ |
| Choose recipients and sender address | ✅ | ✅ | ✅ (own lists, admin-shared lists, granted addresses) | ❌ | ❌ |
| Ask for approval, send, schedule, pause, resume, cancel | ✅ | ✅ | ✅ within per-person settings | ❌ | ❌ |
| Approve any campaign | ✅ | ✅ | own only, when settings allow sending without approval | ❌ | ❌ |
| Delete (archive) a never-sent campaign | ✅ any | ✅ any | own | own | ❌ |
| Own contacts, imports, lists | ✅ | ✅ | ✅ | ❌ | ❌ |
| Every member's contacts (view, correct, remove; dispatch a member's own campaign to that member's own list) | ✅ (audited) | ❌ (R-14: read-only, only when the member shares) | ❌ | ❌ | ❌ |
| Reports | company-wide | company-wide | own and assigned campaigns | own and assigned campaigns | company-wide |
| Sender address grants | ✅ | ✅ | ✅ | refused (`ROLE_CANNOT_SEND`) | refused |
| Engine dispatch (`companyMayDispatch`) | ✅ | ✅ | only when settings allow | never | never |

Unknown or legacy role values are treated as Analyst (least privilege).

### 2.2 Data migration `20261212120000_company_roles`

Before Phase C, a company "Employee" was stored as `EDITOR`. Phase C gives `EDITOR` a new, narrower meaning. So that nobody's access changes, the migration rewrites every company `EDITOR` membership, and every pending company `EDITOR` invitation, to `CAMPAIGN_MANAGER`.

- It is forward-only, has no schema change, and runs as one DO block with a 5-second lock timeout.
- Individual (non-company) workspaces and accepted invitations are untouched.
- It is idempotent. Test C11 seeds legacy rows, runs it twice, and checks that the second run changes nothing.
- It carries the `destructive-change-reviewed` marker with its justification. `migration-check` passes (§6).
- **It must run before anyone is given the new Editor role.** Deploying the migration and the code together guarantees this.

The API still accepts `EMPLOYEE` as another name for `CAMPAIGN_MANAGER`, and older audit records that say `EMPLOYEE` read as "campaign manager".

### 2.3 Owner protection

- **Company routes.** `OWNER_PROTECTED` (403) applies when anyone tries to change, suspend, remove or set permissions for the Owner. `OWNER` is never an accepted role, so ownership transfer is not offered. The Owner cannot change their own role (`CANNOT_CHANGE_SELF`).
- **Generic routes (verified, unchanged).** The generic workspace member routes (`/workspaces/:id/members/...`, `/member-admin`) already refuse company workspaces through the existing `COMPANY_WORKSPACE_ROUTE` guard (404). So nobody can use them to get around Owner protection, O2 or the company audit trail. Test C8 now proves this for suspend, remove, role change and the overview.

### 2.4 O2: single transactions

- **Member removal.** One transaction covers: delete the membership; re-check the heir under the members lock; move contacts, campaigns and lists; cancel affected approvals; write the audit records (`MemberAdmin.remove(..., within, txOptions)`). Lock order: members, then list names, then the heir's contact lock.
- **Campaign creation.** One transaction covers the campaign with its owner, its visibility and the `campaign.created` record (`CampaignService.create(..., company)`).
- **Tests.** C9 and C10 inject a database failure with a temporary trigger and prove that nothing changes. Retrying then works.

### 2.5 Other changes

- **Owner company-wide contacts.** Every view by the Owner is recorded ("looked at the contacts of X" / "looked at everyone's contacts"). Edits are recorded as `contact.member_contact_updated`. Asking for a non-member returns 404.
- **Delete campaign.** The company screens can now delete (archive) a never-sent campaign, recorded as `campaign.deleted`. A sent campaign gives a plain 409.
- **Editor content-only enforcement.** Changing the recipients or the sender address returns 403. The campaign options return no lists or addresses for an Editor.
- **Screens.** The menu is split into two labelled areas: **Campaign sending** (Overview, Campaigns, Contacts, Recipient lists, Reports, My addresses) and **Company configuration** (Domains, Sender addresses, People, Sending rules, Activity, Audit log, Company settings).
  - Editors and Analysts get an explanation instead of the contact screens.
  - Editors see no recipient or sender fields and no send buttons.
  - Analysts see no "create campaign" form.
  - Reports state their scope.
  - The People screen has a role picker (four roles for the Owner, three for Admins) and the invite form offers the same roles. Sending settings appear only for Campaign Managers.
  - Contacts copy now tells members that the Owner can see their contacts.

## 3. Decisions and conflicts

| # | Decision | Why | Needs owner confirmation? |
|---|---|---|---|
| D-C1 | Employee becomes Campaign Manager via a data migration | No one's access changes on deploy; Editor gets its new narrow meaning | No (follows the Phase C prompt) |
| D-C2 | Owner overrides R-14 (contacts, and dispatch of a member's own campaign to that member's own list). Administrators keep R-14 | The prompt says the Owner has full access including company-wide contacts and supersedes conflicting role rules; it says nothing about Admins and contacts | **Yes**: this changes what members were told (the sharing text). The contacts copy now says "Only your company owner can see them" |
| D-C3 | Company policy defaults stay `defaultCanSend=false`, `defaultRequiresApproval=true` | Safe default. A Campaign Manager is independent once an admin turns on sending without approval (C5 proves the whole lifecycle with no admin involved) | **Yes**: if Campaign Managers should be independent by default, change the company default in Sending rules or the code default |
| D-C4 | Ownership transfer not offered | The prompt forbids anyone else from transferring ownership; the generic member routes were already closed to company workspaces | No |
| D-C5 | Report export deferred | Not in `02-requirements`, not in approved scope | Yes, if you want it (DEFERRED BY DECISION until then) |
| D-C6 | Any member may still add an address to the do-not-email list | It only ever stops email (safety action) | No |
| D-C7 | Sender grants are not revoked when someone becomes an Editor or Analyst | The engine refuses their dispatch anyway (`companyMayDispatch`, sender-grant roles); grants come back into use if the role is restored | No |
| D-C8 | An Editor's campaign can be sent to the owner's own lists or admin-shared lists only (Phase B list rule unchanged); an Editor has no lists, so in practice an Admin or Owner, or a Campaign Manager using an admin-shared list, finishes it | Keeps the Phase B privacy rule intact | No |
| D-C9 | The Owner can see every member's recipient lists (consistent with company-wide contacts) but still cannot share another member's list | Sharing stays the list owner's choice | No |

## 4. Files

**Backend, modified:**

- `src/company/company-access.ts`
- `company.service.ts`
- `addresses.service.ts`
- `employees.service.ts`
- `campaigns.service.ts`
- `contacts.service.ts`
- `contact-lists.ts`
- `insights.service.ts`
- `activity.ts`
- `copy.ts`
- `src/sending/company-rules.ts`
- `sending.service.ts`
- `sender-authorization.ts`
- `src/campaigns/campaign.service.ts`
- `src/members/member-admin.ts`
- `scripts/run-webhook-recovery-isolated.cjs`

**Backend, new:**

- `prisma/migrations/20261212120000_company_roles/migration.sql`
- `test/company-phase-c-postgres.cjs`

**Backend tests, modified:**

- `company-foundation.test.cjs`
- `company-addresses.test.cjs`
- `company-module-postgres.cjs`
- `company-phase-b-postgres.cjs`
- `disposable-postgres-guard.cjs`

**Frontend, modified:**

- `components/company/company-module.tsx`
- `employees.tsx`
- `campaigns.tsx`
- `contacts.tsx`
- `insights.tsx`
- `copy.ts`
- `app/company.css`
- `test/company-module.spec.ts`

## 5. Tests added

`company-phase-c-postgres` (11 subtests):

- **C1.** Roles are stored, and settings exist only for Campaign Managers.
- **C2.** Owner protection, and Admins against Admins.
- **C3.** Configuration is closed to the three member roles.
- **C4.** Contacts: Owner company-wide, Admin R-14, Editor and Analyst refused.
- **C5.** The Campaign Manager lifecycle with no Admin involved, the engine dispatch rule, approval still enforced by settings, and delete.
- **C6.** Editor content-only, Analyst read-only, report scopes.
- **C7.** A company with no Editors or Analysts works.
- **C8.** IDOR and cross-company checks, generic member routes refused (existing guard), no self-promotion, body-field smuggling refused.
- **C9.** O2: an injected failure during removal changes nothing; the retry works.
- **C10.** O2: an injected failure during campaign creation leaves no orphan campaign.
- **C11.** The role migration: company-only, idempotent, accepted invitations untouched.

Playwright adds "Phase C roles": the two menu areas; Editors prepare content only (no recipient or sender fields, no send buttons, delete works); Analysts only read.

Unit tests: the role matrix, visibility and context tests were rewritten for five roles, and a test checks that no copy text shows role tokens.

## 6. Results

All runs were on this computer on 2026-12-09, against disposable PostgreSQL instances and mocked APIs. No staging or production system was used.

| Check | Result |
|---|---|
| Backend unit tests (`npm test`) | **472/472 pass** |
| Backend typecheck (`tsc --noEmit`) | pass |
| `migration-check` (PowerShell) | pass; `20261212120000_company_roles` flagged "rewrites existing rows", reviewed, not blocking; 93 tables |
| `company-phase-c-postgres` (new) | **12/12** (11 subtests + parent) |
| `company-module-postgres` | **14/14** |
| `company-phase-b-postgres` | **16/16** |
| `member-admin-postgres` | **9/9** |
| `sender-authorization-postgres` | **22/22** (run on its own; an earlier run timed out while a Next build and Playwright were using the machine, then passed unchanged) |
| `sending-controls-postgres` | **18/18** |
| `sending-integration` | **17/17** |
| Frontend typecheck | pass |
| `next build` | pass |
| Company Playwright suite | **31/31** (30 updated + 1 new) |

**Failures found and fixed during this work:**

- The role change broke old-model assertions: Reports were admin-only, the Owner was bound by R-14, and the feed said "employee". The tests were updated to the Phase C rules, and R-14 for Admins is still asserted.
- Asking for a non-member's contacts gave the Owner a "has not shared" message. It now returns 404 `PERSON_NOT_FOUND`.
- Activity sentences now use lowercase role names, for example "a campaign manager".
- One defect in the test suite itself: a GET request with a body.

`sending-controls` and `sending-integration` ran before the last test-only fixes and the activity wording change. Neither depends on them.

**Not run in this pass:**

- the full `all` runner list (the other 11 suites do not touch company code; risk-based selection);
- the GitHub CI (nothing was pushed).

## 7. Percentage method (Phase C)

Phase C has a fixed base of 16 items. Each counts once.

1. five roles stored;
2. the permission matrix enforced on the backend;
3. Owner protection (company routes);
4. Owner protection (generic routes, verified by test);
5. the Campaign Manager lifecycle;
6. Editor content-only;
7. Analyst read-only;
8. optional roles never block;
9. Owner company-wide contacts;
10. IDOR, cross-company and escalation tests;
11. O2 removal;
12. O2 creation;
13. the role migration;
14. the two-area navigation;
15. the role-aware screens (people, invite, campaign editor, contacts, reports);
16. delete campaign.

- **"Built"** is the share of items that exist in code.
- **"Verified locally"** is the share with a passing automated test.
- **"Verified in staging"** is 0 for every item: nothing was deployed.
- Report export is outside the base (deferred by decision).

**Result: 16/16 built, 16/16 verified locally, 0/16 verified in staging.**

## 8. What remains

**Needs your approval:**

- push;
- staging deploy;
- running the migration in staging;
- V1–V17 plus new role checks in staging (V18: Editor and Analyst; V19: Owner contacts);
- usability sessions.

**Needs your decision:**

- D-C2 (the Owner overrides contact privacy);
- D-C3 (whether Campaign Managers should be independent by default);
- D-C5 (report export).

**Known limitations:**

- The Owner can correct a member's contacts through the API, but the contacts screen still shows other people's contacts read-only. That is a small screen addition if wanted.
- Pause from the company screens is tested at the engine level only (unchanged from Phase B).
