# Company & Team Campaign Sending: Phase C report (roles, O2, permission matrix)

Date: 2026-12-09. Branch `company/phase-a` (worktree `.tmp/phase-5`). Local work only:

- nothing in Phase C has been pushed, merged or deployed;
- no settings, DNS or environment variables were changed;
- no real email was sent.

> **Finalization (2026-12-09, later the same day).** The owner decided D-C2 = NO (the Owner gets no automatic access to members' contacts), D-C3 = YES (Campaign Managers send independently by default) and D-C5 = YES (CSV report export). Those decisions are implemented and override the earlier text below where they differ. The matrix and decision rows below have been updated. Full details: `phase-c-finalization.md`.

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
| Ask for approval, send, schedule, pause, resume, cancel | ✅ | ✅ | ✅ by default (D-C3); an admin can still restrict a person | ❌ | ❌ |
| Approve any campaign | ✅ | ✅ | own only; automatic on "Get ready to send" unless an admin requires approval (D-C3) | ❌ | ❌ |
| Delete (archive) a never-sent campaign | ✅ any | ✅ any | own | own | ❌ |
| Own contacts, imports, lists | ✅ | ✅ | ✅ | ❌ | ❌ |
| Another member's contacts and lists | read-only, only while that member shares (R-14), audited (D-C2) | same as Owner | ❌ | ❌ | ❌ |
| Dispatch a member's own campaign to that member's own list without sharing (Section 5) | ✅ (contacts never shown) | ❌ | ❌ | ❌ | ❌ |
| Download reports as CSV (D-C5) | company-wide | company-wide | own and assigned campaigns | ❌ | company-wide |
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

- ~~Owner company-wide contacts~~ **Withdrawn by D-C2 = NO.** The Owner, like Administrators, sees a member's contacts only while that member shares them, read only, and every look is audited. The Owner cannot edit or delete them.
- **Delete campaign.** The company screens can now delete (archive) a never-sent campaign, recorded as `campaign.deleted`. A sent campaign gives a plain 409.
- **Editor content-only enforcement.** Changing the recipients or the sender address returns 403. The campaign options return no lists or addresses for an Editor.
- **Screens.** The menu is split into two labelled areas: **Campaign sending** (Overview, Campaigns, Contacts, Recipient lists, Reports, My addresses) and **Company configuration** (Domains, Sender addresses, People, Sending rules, Activity, Audit log, Company settings).
  - Editors and Analysts get an explanation instead of the contact screens.
  - Editors see no recipient or sender fields and no send buttons.
  - Analysts see no "create campaign" form.
  - Reports state their scope.
  - The People screen has a role picker (four roles for the Owner, three for Admins) and the invite form offers the same roles. Sending settings appear only for Campaign Managers.
  - Contacts copy tells members that nobody, not even the Owner, sees their contacts unless they share them (D-C2 final).

## 3. Decisions and conflicts

| # | Decision | Why | Needs owner confirmation? |
|---|---|---|---|
| D-C1 | Employee becomes Campaign Manager via a data migration | No one's access changes on deploy; Editor gets its new narrow meaning | No (follows the Phase C prompt) |
| D-C2 | **Decided NO.** Nobody, the Owner included, sees another member's private contacts or lists automatically. R-14 sharing applies to Owner and Admins alike (read-only, audited, revocable at once). The Owner keeps dispatch of a member's own campaign to that member's own list (Section 5), without seeing it | Owner decision, Phase C finalization | Decided |
| D-C3 | **Decided YES.** Defaults are now `canSend=true`, `requiresApproval=false` (code, schema, migration `20261213120000_company_independent_sending`). "Get ready to send" approves the person's own campaign at once. Every safety control still applies | Owner decision, Phase C finalization | Decided |
| D-C4 | Ownership transfer not offered | The prompt forbids anyone else from transferring ownership; the generic member routes were already closed to company workspaces | No |
| D-C5 | **Decided YES.** CSV export of campaign, per-person and single-campaign reports; no contact data; no PDF | Owner decision, Phase C finalization | Decided |
| D-C6 | Any member may still add an address to the do-not-email list | It only ever stops email (safety action) | No |
| D-C7 | Sender grants are not revoked when someone becomes an Editor or Analyst | The engine refuses their dispatch anyway (`companyMayDispatch`, sender-grant roles); grants come back into use if the role is restored | No |
| D-C8 | An Editor's campaign can be sent to the owner's own lists or admin-shared lists only (Phase B list rule unchanged); an Editor has no lists, so in practice an Admin or Owner, or a Campaign Manager using an admin-shared list, finishes it | Keeps the Phase B privacy rule intact | No |
| D-C9 | ~~The Owner can see every member's recipient lists~~ Withdrawn with D-C2: lists follow contacts (visible to Owner and Admins only while the member shares) | Consistency with D-C2 | Decided |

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

> **Superseded by the finalization run:** see `phase-c-finalization.md` §10 (unit 473/473, phase-c 13/13, Playwright 33/33, and others). The table below is the earlier Phase C run.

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
9. ~~Owner company-wide contacts~~ contact privacy for every role (D-C2 final);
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
- Report export was outside this base; it was added in the finalization (D-C5), which uses a 19-item base (`phase-c-finalization.md`).

**Result: 16/16 built, 16/16 verified locally, 0/16 verified in staging.**

## 8. What remains

**Needs your approval:**

- push;
- staging deploy;
- running the migration in staging;
- S-j (both Phase C migrations in staging), then V1–V22 in staging;
- usability sessions.

**Decisions:** D-C2, D-C3 and D-C5 were decided and implemented in the finalization (`phase-c-finalization.md`).

**Known limitations:**

- Pause from the company screens is tested at the engine level only (unchanged from Phase B).
