# Company Campaign Sending: Phase B Report (Comprehensive Testing)

**Revision 5:** 2026-12-08 (R-13 staff confirmation enabled for testing with a production safeguard; R-14 private-contact sharing; migration procedure; staging readiness B1–B8; see §17) · **Revision 4:** 2026-12-08 (final PR #11 review: 1 High security fix, 9 other fixes, usability test plan; see §16) · **Revision 3:** 2026-12-07 (staging readiness preparation: paused scheduling, staff sender confirmation, isolation evidence; see §14; verification and CI in §15) · **Revision 2:** 2026-12-07 (owner decisions O1 and O4 implemented; usability sessions prepared) · **Branch:** `company/phase-a` (draft PR #11, not merged) · **Scope:** local and CI testing only.
No staging or production change was made, no migration was applied outside disposable test databases, no real email was sent, and sending holds are unchanged.

## 1. Verdict

| Question | Verdict |
|---|---|
| **Phase B (comprehensive testing)** | **CONDITIONAL.** Testing is complete. Every defect found was fixed and retested, owner decisions O1 and O4 are implemented and tested, and all suites pass. Moderated usability sessions are **prepared but not held**: usability is **not** yet validated. |
| Ready for staging verification | **Not yet.** Isolation is verified read-only, but blockers B1–B8 and decisions D1–D8 in [staging-readiness-report.md](staging-readiness-report.md) remain, and the encrypted backup and restore test has **not** been done. Awaiting your explicit approval. |
| Ready for production | **NOT READY.** It still needs staging verification, a production backup with a restore test, a moderated usability session with real non-technical users, and the owner's production checklist. |

Ten product defects were found and fixed (§4). The most serious: an **admin could attach an employee's private list to a campaign**, and the sending engine would have accepted it. Next most serious: **concurrent contact adds returned server errors**. Neither was caught by the Phase A tests, which shows why Phase B was needed.

## 2. What was tested and how

| Method | What it covered |
|---|---|
| **New PostgreSQL suite** `company-phase-b-postgres` (8 tests, disposable database, real API) | Concurrency, CSV/XLSX edge cases and a 10,000-row load, the isolation matrix, the engine list rule, do-not-email races and dispatch enforcement, quota reservations under the dispatch lock, expired access, authenticator policy, origin and unknown-field checks |
| **Independent security review** (separate reviewer, read-only, not given the expected answers) | Every company route, the engine rule, legacy-route closure. 10 findings: 9 fixed, 1 accepted (§5). |
| **Phone and desktop walkthroughs** (all 22 company screens at 1366 px and 390 px, screenshots reviewed) | Layout, readability, control sizes, plain language |
| **Index benchmark** (throwaway PostgreSQL 18 cluster, 100k and 1M synthetic contacts) | Lock type and duration of the contacts migration |
| **Full regression** | Backend unit tests, all 17 isolated PostgreSQL suites, migration check, 3 Playwright suites |

## 3. Test results (final run of revision 2, after all fixes)

| Suite | Revision 2 | Revision 1 | Before Phase B |
|---|---|---|---|
| Backend unit tests | **437 / 437** | 437 | 437 |
| Isolated PostgreSQL runner | **17 suites, 243 / 243** (24 migrations, 93 tables) | 240 | 16 suites, 232 |
| · `company-phase-b-postgres` | **11 / 11** (new: B8 list names, B9 reassignment approvals, B10 usability files) | 8 | — |
| · `company-module-postgres` | 14 / 14 | 14 | 14 |
| Migration check | **pass** (no drift, no unreviewed destructive statements) | pass | pass |
| Playwright: company screens | **24 / 24** (new: cancelled-approval notice, shared-by labels) | 23 | 22 |
| Playwright: UI | **89 / 89** | 89 | 89 |
| Playwright: dispatch | **58 / 58** | 58 | 58 |
| Frontend typecheck and production build | pass | pass | pass |
| GitHub CI on PR #11 | **Run 47852357635: Backend, Frontend, Database, PostgreSQL integration all pass** | run 47836619888: all pass | pass |

Failures seen during Phase B and how each was resolved:

| Run | Failure | Cause | Resolution |
|---|---|---|---|
| Phase B suite, run 1 | 5 of 8 failed: concurrent adds returned 500 | **Product defect PB-5** (§4) | Fixed, then retested |
| Phase B suite, run 1 | CSV refused | Test file had an unquoted `"` inside a cell. The reader correctly refuses this as malformed CSV. | Test corrected (spreadsheet programs quote such cells) |
| Phase B suite, run 1 | Dispatch-eligibility check failed | Test-created contact had no agreement record, so the engine correctly refused it | Test now adds the contact through the API |
| Phase B suite, run 2 | 10,001-row file got 413, not 400 | Test harness used Nest's 100 KB body default; production uses 8 MB (`http-parsers.ts`) | Suite now uses the production body parsers. A full 10,000-row file is now tested end to end. |
| Phone walkthrough | 3 company flows failed at 390 px | **Product defect PB-9** (2 flows). The third test expects the desktop sidebar, which phones hide behind "Open navigation" by design. | Fixed, and a regression test added (failed at 80 px overflow, passes after the fix) |
| Rev. 2, company suite | Invalid list name showed a generic message instead of "Enter a list name of up to 100 characters." | **Regression** introduced by the O4 change (lists now created directly) | Fixed: specific message restored |
| Rev. 2, unit tests | The new activity sentence did not start with the person who acted | **Copy rule violation** caught by the existing copy test | Fixed: "<Admin> moved contacts to <person>, so the approval of … was cancelled." |
| Rev. 2, Phase B suite | Legacy segment creation refused | Test sent an empty filter, which the legacy route correctly refuses | Test corrected |
| Rev. 2, Phase B suite | Re-approval request refused ("Add an email subject") | Test campaign had no content; normal validation | Test now has the owner review and edit before asking again |

### 3a. CI

Revision 2: run 47852357635 on commit f8eedee: Backend ✔, Frontend ✔, Database ✔, PostgreSQL integration ✔. No deployment for this commit; PR #11 still a draft and not merged. Revision 1: run 47836619888 on commit 5f253a7: Backend ✔, Frontend ✔, Database ✔, PostgreSQL integration ✔. GitHub shows **no deployment** for this commit. PR #11 is still a draft and not merged.

## 4. Defects found and fixed

| ID | Severity | Defect | Fix | Proof |
|---|---|---|---|---|
| PB-1 | **High** | An admin could set an employee's **private list** on their own campaign or on any employee's campaign. The engine only checked that *some* owner rule existed, so the employee's private contacts would have been emailed. | The editor accepts only the campaign owner's lists or lists an active admin shares. The engine adds `companyListAllowed()` at every dispatch step and refuses with `COMPANY_LIST_NOT_ALLOWED`. | B3, B4 |
| PB-2 | Medium | Demoting an admin left their shared lists shared, and the former admin could no longer unshare them. | Demotion makes their shared lists private. The engine counts a list as shared only if its owner is an active admin. | B4 |
| PB-3 | Medium | Removing a member pointed their shared lists at the new owner's contacts and kept them shared. | Moved lists become private. Revisions frozen before the move are refused. | B4 |
| PB-4 | Medium | The workspace "require an authenticator" policy was not enforced on company routes. | The auth guard enforces it on `/api/company/<id>/…` (case-insensitive id). | B7 |
| PB-5 | **High (reliability)** | Bursts of contact adds or imports by one member returned **HTTP 500**. The limit check used a second database connection inside the locked transaction, so the pool deadlocked, and Prisma's 2-second / 5-second defaults expired. | The limit check runs on the transaction's own connection, with longer wait limits for these writes. A Prisma "transaction busy" error (P2028) now returns 503 "try again", never 500. | B1: 8 concurrent adds give exactly 5 × 201 and 3 × 409. Duplicates: 1 × 201, 5 × 409. Imports: 1 × 201, 2 × 409. |
| PB-6 | Low | Unsharing a list did not stop campaigns already approved on it. | Covered by the PB-1 engine rule. | B4 |
| PB-7 | Low | An armed schedule still fired after the employee lost "can schedule". | Engine refuses with `COMPANY_SCHEDULE_NOT_ALLOWED` while the campaign is scheduled. | B4 |
| PB-8 | Low | Taking an address off the do-not-email list was read-then-delete without a lock. A spam report arriving at the same moment could be deleted. | Same per-address lock as `SendingService.suppress()`, and the delete re-checks `reason = manual`. | B5: 8 simultaneous removal + spam-report races; the spam report survived every time |
| PB-9 | Medium (usability) | On phones the Contacts screen scrolled sideways and was cut off on the left. Radio buttons and checkboxes were stretched to full width. | The grid lets items shrink. Table boxes contain their screen-reader labels. Controls keep their normal size. | New Playwright phone test |
| PB-10 | Low (usability) | When an admin edits an employee's campaign, the list picker showed "Choose a list" even though a list was set. | Shows "The list this campaign uses now (owned by someone else)". | Typecheck, company suite |

## 5. Security and permissions audit

**Method.** An independent reviewer read every company route, `company-access.ts`, the engine rule, the auth guard and the legacy controllers, without being told what to expect. I then turned each finding into a failing test before fixing it. The Phase B suite also tests negative permissions directly.

| Area | Result | Evidence |
|---|---|---|
| Company context on every route; non-members, suspended members and other companies get 404 | Correct | B3, A1 |
| IDs from another company (contacts, lists, campaigns) | 404 | B3 |
| Employees reading other members' contacts, lists, campaigns or list members | 403 / 404 | B3 |
| Admin oversight is read-only; write routes always use the caller as owner | Correct | B3, A8 |
| Admin attaching an employee's private list | **Was possible (PB-1); fixed** | B3, B4 |
| Shared-list lifecycle (share, unshare, demote, remove) | **Fixed (PB-2, PB-3, PB-6)** | B4 |
| Self-approval, OD-14 owner-only admin management, versioned edits | Correct (concurrent edits of one version: exactly one wins) | B6, A4, A5 |
| Origin protection and unknown-field rejection on every new contact route | Correct | B7 |
| Expired early access: no new contacts, imports or lists; do-not-email still works; engine refuses sending | Correct | B7 |
| Authenticator policy on company routes | **Fixed (PB-4)** | B7 |
| Legacy `/workspaces/<company>/…` routes (suppressions, contacts, imports, segments) | 404 `COMPANY_WORKSPACE_ROUTE` | B3, A1 |
| Platform grants | Staff-only, rate-limited | A1 |

**Accepted, not changed:**
- **Audit finding 6.** An employee who adds an address that is on the do-not-email list is told the contact cannot receive emails, so they can learn that the address is on the list. Hiding this would show a contact as sendable when it is not, which misleads more. The reason and who added it stay admin-only.
- **Audit finding 5.** See §11.

## 6. Contact management validation

| Requirement | Validation | Result |
|---|---|---|
| CSV import | BOM removed, CRLF, quoted commas and quotes, unicode names, blank lines, missing and invalid emails reported per row with plain reasons | Pass (B2) |
| Excel import | XLSX values import; formula cells refused | Pass (B2) |
| File limits | Headings-only, duplicate headings, broken quoting, non-UTF-8, more than 10,000 rows, wrong file type, bad encoding, empty and fake workbooks: each a plain 400, never a technical message | Pass (B2) |
| Load | 10,000 rows with names in one request: **18.8 s locally**; every contact has its agreement record | Pass, with a limitation (§11) |
| Duplicates | Case and whitespace variants in one file counted as repeated; re-importing adds nothing; concurrent duplicate adds give one contact (409 for the rest) | Pass (B1, B2) |
| Ownership | The same address held by another member is new for this member; the database refuses a duplicate per owner | Pass (B2, A8) |
| Consent evidence | `consentAt`, `consentSource` (the member's words), `source = import/manual`, a `SUBSCRIBED` ConsentEvent with proof text; import refused without the agreement wording | Pass (B2, A8) |
| Contact limit | Never exceeded under concurrent adds or imports; admins exempt | Pass (B1) |
| Reassignment | Contacts move to the new owner; manual list membership follows; addresses the new owner already has stay with the former member; moved lists become private | Pass (B4, A8) |
| Privacy boundaries | Lists, contacts, list membership and campaigns are private per member (§5) | Pass (B3) |
| Formula injection | Formula-like text is stored as plain text. Company contacts have no export, and the legacy export escapes cells. | Pass (B2) |

## 7. List naming recommendation (implemented in revision 2, §12.2)

**Today:** list names are unique across the whole company (the database key `Segment(workspaceId, name)`). Employee B cannot create "Newsletter" if employee A already has one, and the refusal tells B the name is in use.

**Recommendation: names unique per owner, with shared lists unique among shared lists.**
- **Better experience.** Each person names lists freely. Nobody is blocked by a colleague they cannot see.
- **Better isolation.** A refusal only ever concerns your own lists, so it reveals nothing about anyone else's. The current rule reveals that a colleague's list name exists.
- **No ambiguity when sending.** When an admin shares a list, its name must not match another shared list. The campaign picker labels shared lists "(shared by <name>)", so a private "Newsletter" and a shared "Newsletter" can be told apart.
- **Implementation.** Add `Segment.ownerKey TEXT NOT NULL DEFAULT ''`, the same pattern as `Contact.ownerKey`, and replace the unique key with `(workspaceId, ownerKey, name)`. Individual workspaces keep `''`, so their behaviour is unchanged. This is Prisma-native: no `NULLS NOT DISTINCT` and no schema drift. On member removal, a moved list whose name clashes with one of the new owner's lists gets " (from <former member>)" added.
- **Owner decision:** approved. Implemented in revision 2 (§12.2).

## 8. Sending reliability

| Area | Result | Evidence |
|---|---|---|
| Do-not-email enforced at dispatch | The `Suppression` table is checked at preparation, at every claim (`eligible()`) and at the final gate. An address on the list is refused even if its contact row still says subscribed. Another member's contact never matches a member's list. | B5 |
| Unsubscribes, bounces and spam reports cannot be removed | 409 `SUPPRESSION_PERMANENT` for each. Strength order manual < unsubscribed < bounce < spam report. A spam report is never downgraded by a later manual entry. The race with removal is fixed (PB-8). | B5 |
| Re-adding a blocked address | Delete and re-add, or import: the contact is created already blocked (`COMPLAINED` / `BOUNCED`) | B5 |
| Employee limit under concurrency | 15 simultaneous reservations with 1 message left: **exactly 1 succeeds**, and the bucket ends at the limit. At the limit: 0 of 15. | B6 |
| Company limit (also applies to admins) | 10 simultaneous reservations with 1 left: exactly 1 | B6 |
| Why it holds | Reservations happen only inside `claim()`, under the global advisory lock 718051. The per-campaign "allowance left" check when a send starts is only a pre-check; the per-message reservation is what limits. | Code review, B6 |
| Concurrent dispatch of one campaign | Covered by the shared engine: one job per revision, idempotency keys, campaign row lock. Already covered by the existing dispatch suites (`dispatch-activation`, `scheduled-dispatch`, `sending-integration`, all passing). Concurrent edits of one version: exactly one wins. | B6, runner |
| Permission changes mid-send | Plan, list rule, send permission, approver, schedule permission and limits are rechecked at every dispatch step | B4, A5 |
| Platform hold | Stayed on throughout. Company sends are refused, and no job is created. | A5, A8 |

**Not tested here (by rule):** real provider sending, webhooks from a real provider, and throughput. Those belong to staging or production readiness and need approval.

## 9. Usability findings (non-technical workflows)

**What was done.** Scripted walkthroughs of every company workflow (create company, domains, addresses, people, campaigns, approvals, lists, contacts, import, do-not-email, reports), as an owner, admin and employee, at desktop (1366 px) and phone (390 px) sizes. All 44 end screens were reviewed against plain-language and layout heuristics. **No sessions with real non-technical users were held.** That needs real people and is recommended for staging (§11).

| Finding | Status |
|---|---|
| Phone: Contacts screen scrolled sideways; controls stretched (PB-9) | Fixed, with a regression test |
| Editor showed no list when an admin opened an employee's campaign (PB-10) | Fixed |
| Plain language: refusals explain what happened and what to do (every API message and engine reason has plain copy; the new reasons too) | Good |
| Agreement step: "Add contact" stays disabled until agreement is confirmed and explained, with examples | Good |
| Import: preview, suggested columns, per-row skipped reasons ("Row 4 (bad): This is not a valid email address.") | Good |
| Long imports give no progress indicator during about 19 s for 10,000 rows | Recommendation: progress text now; background job later |
| Phone navigation is behind "Open navigation"; company tabs scroll sideways | Acceptable; matches the rest of the app |
| The confirmation message slides in from the right | Acceptable |

## 10. Migration and backup plan

Full plan: [phase-b-migration-and-staging-plan.md](phase-b-migration-and-staging-plan.md). Key points:
- **Locks.** `20261209120000_company_contacts` runs as one transaction. Its first statement takes ACCESS EXCLUSIVE on `Contact`, so `Contact` is unavailable (reads and writes wait) for the whole migration.
- **Measured.** About **2 s at 100,000 contacts** and about **10 s at 1,000,000** (PostgreSQL 18, local). The whole production database was 234 MB on 2026-11-29, so the expected window is a few seconds. A concurrent insert was confirmed to block while the index builds.
- **Data safety.** No row changes, and the unique index cannot fail on existing data. The migration and the new code must ship together.
- **Options.** Apply as written in a quiet window (recommended). Optionally add `SET lock_timeout = '5s'`. Use `CONCURRENTLY` split migrations only if `Contact` grows past roughly 1M rows.
- **Backup first.** Production had no backup when last inspected. A Layer C encrypted backup with a restore test is required before any migration. A reverse migration is possible only while no company contact exists. Otherwise fix forward, or restore into a new service.
- **Staging.** A step-by-step deployment and a 14-point verification checklist, all awaiting approval.

## 11. Outstanding items

| # | Item | Type | Proposed handling |
|---|---|---|---|
| O1 | Contacts moved to a member after a campaign was approved | **Resolved (owner decision: approved with change).** See §12.1. | Done |
| O2 | **Phase C issue (owner decision, revision 3).** Member removal: the transfer of contacts, campaigns and lists is now one transaction (O1 work), but the membership is still removed in a separate step first. Campaign create is two writes. (Audit findings 9 and 10.) | Low, robustness | Join both into one transaction in Phase C |
| O3 | 10,000-row imports take about 19 s in one request; other adds by the same member wait | Performance | Progress text, then a background import job |
| O4 | List names | **Resolved (owner decision: approved).** Per-owner names, shared names unique among shared lists. See §12.2. | Done |
| O5 | No sessions with real non-technical users | Process | **Prepared** (§12.3). Needs staging approval, then 3 to 5 sessions. |
| O6 | Vercel preview builds fail on every PR | **Infrastructure, not the app.** Reproduced locally: `next.config.ts` → `apiOrigin()` throws "API_PROXY_ORIGIN is required on Vercel" when `VERCEL` is set and the variable is missing. Production builds pass, so the variable is set for Production only. | Owner: either turn off previews for this project, or set a Preview-scoped `API_PROXY_ORIGIN` pointing at a non-production API. Never point previews at the production API. |
| O7 | Railway PR Environments setting not yet checked | Owner action | Manual check. No new PRs until then. GitHub shows Railway deployments only for `main` commits and none for any PR #11 commit. |
| O8 | Staging verification | Needs approval | Plan ready |
| O9 | Production backups absent (2026-11-29) | Needs approval | Before any production migration |
| O10 | Staging deploys from `main` like production; the staging app has never built (wrong root directory); it has no public domain | Infrastructure, owner action | Readiness report B1, B2, B4 |
| O11 | A test domain cannot reach *Connected* in staging without a provider | **Owner decision D1** | Recommended: a staff-only, switch-gated staging tool with no provider (not built) |
| O12 | Staging frontend and its API origin (Vercel) cannot be inspected from here | Owner check | Readiness report B5 |
| O13 | Encrypted staging backup and restore test | **Not done** | Readiness report §4 |
| O14 | Staff sender confirmation skips proof of mailbox control | Accepted for staging only | Two server switches, staff-only, audited. The production release checklist must confirm the switch is absent. |

## 12. Revision 2: owner decisions O1 and O4, and usability preparation

### 12.1 O1: approvals cancelled when contacts are reassigned

| Requirement | Implementation | Test |
|---|---|---|
| Previously approved campaigns must not silently include transferred contacts | Removal marks every list of the new owner `audienceChangedAt = now`. The **engine** refuses any approval older than that while recipients are not fixed (`COMPANY_AUDIENCE_CHANGED`) at start, preparation and every claim. | B9: old approval refused; fresh approval passes; already-prepared recipients unaffected |
| Cancel affected approvals | In the same transaction as the transfer (`reassignMember()`): campaigns on the new owner's lists that were waiting, approved, scheduled, or sending without prepared recipients have approvals marked `INVALIDATED`, schedules `CANCELLED`, unprepared jobs cancelled (`AUDIENCE_REASSIGNED`), and go back to Draft | B9: approved, scheduled, sending-unprepared and moved campaigns all reset; campaigns on other members' lists keep their approval |
| Owner reviews the updated recipient list | The campaign screen explains why the approval was cancelled; the activity feed says which campaign and to whom contacts moved | B9 (API), new Playwright test (screen) |
| Fresh admin approval where applicable | The owner edits and asks again; the normal approval rules apply (admin approval, or self-approval only where allowed) | B9: owner edits, asks again, admin approves, engine accepts |
| Preserve campaign history and audit records | Approval, revision and schedule rows are kept (status changes only). One `company.campaign.approval_cancelled` audit record per campaign, plus counts on `company.employee.removed`. | B9 |
| Backend and engine, not just the UI | Both, as above | B9 |

Campaigns whose recipients were fixed before the move (preparation finished) keep their approval: their recipient list cannot change, and stopping them would interrupt a send without reason. That path is enforced in code (`reassignMember()` skips them; the engine rule applies only while `preparedAt` is empty). In this branch it is tested at the engine level only, because a prepared job needs a confirmed sender. It is checklist item V11 for staging.

### 12.2 O4: per-owner list names

| Requirement | Implementation | Test |
|---|---|---|
| Employees may reuse a colleague's private list name | Database key `Segment(workspaceId, ownerKey, name)` replaces `(workspaceId, name)`; lists are created in one step with their owner | B8 |
| Admin-owned private lists follow the same rule | Same key | B8 |
| Shared names unique among shared lists | Checked when creating a shared list or sharing one, under a per-company lock (`SHARED_LIST_NAME_TAKEN`) | B8 |
| Data integrity | Database enforces per-owner uniqueness; 5 simultaneous creations of one name by one owner give exactly one list; individual workspaces keep one name per workspace (`ownerKey = ''`) | B8 |
| No exposure of private list information | Refusals mention only your own lists or shared lists; creating a list with a colleague's private name succeeds; the picker never offers other people's private lists and labels shared ones "(shared by <owner>)" | B8, Playwright |
| Removal | A moved list whose name the new owner already uses becomes "Name (from <former member>)" | B8 |

Migration `20261210120000_company_list_names_reassignment` is applied only to disposable test databases (isolated runner and migration check). Lock and rollback notes: [migration plan §1a](phase-b-migration-and-staging-plan.md).

### 12.3 Usability sessions: prepared, not held

The kit is in [usability-testing/](usability-testing/README.md):
- the session plan: 3 to 5 non-technical participants (2 admins, 2 to 3 employees), 60 minutes each, think-aloud, success targets;
- word-for-word task scripts for admins (A1–A9: company, domain, sender, invitation, CSV imports, contacts, do-not-email, lists, approval, reports) and employees (E0–E9: joining, addresses, Excel import, contacts, lists, campaign, approval, scheduling, dashboard, privacy);
- an observation sheet with SUS, a consent form, and a results template;
- test files, checked against the real import (test B10).

**No session has been held.** Usability is not claimed as validated.

**Pre-staging confirmations (none done; each needs you):**
1. Deployment plan: [phase-b-migration-and-staging-plan.md](phase-b-migration-and-staging-plan.md) §3–§4.
2. Backup and restore: back up the staging database and run a restore test into a disposable database before deploying.
3. Isolated data: confirm that the staging `DATABASE_URL` is the staging Postgres service.
4. Isolated sending credentials: staging must have its own restricted provider key or none. Never copy production keys.
5. No route to production: the staging frontend and API point only at staging; no production database URL, webhook secret or provider key is present; `CAMPAIGN_SENDING_SUSPENDED=true`.
6. Your explicit approval.

Decisions for you are listed in the kit, §7: test domain, sender confirmation emails in staging, how scheduling is shown while sending is paused, and recruitment.

## 13. Documentation updated

- `07-company-contacts.md`: new privacy rules (list rule, demotion, removal, schedules, authenticator) and updated limitations.
- `phase-b-migration-and-staging-plan.md` (new).
- `phase-a-ui-copy.txt` regenerated (3 new strings).
- `07-company-contacts.md`: O1 approval cancellation and O4 list naming (revision 2).
- `phase-b-migration-and-staging-plan.md` §1a: the new migration, and staging checks V11 and V11a (revision 2).
- `usability-testing/` (new, revision 2).
- This report.

**CI:** run 47836619888, all four jobs pass (§3a).

## 14. Revision 3: staging readiness preparation

Owner decisions recorded: the O1 and O4 implementations are accepted; O2 (one transaction for membership removal and ownership transfer) is an explicit **Phase C** issue; Phase B stays **CONDITIONAL** until the usability sessions are held and reviewed; production stays **NOT READY**.

| Item | Result |
|---|---|
| Plan review | Seven blockers and five decisions found. See [staging-readiness-report.md](staging-readiness-report.md) §2 and §6, and the updated plan §3–§4 (P2a–P2c, V15–V17). |
| Isolation checklist | Database, API, credentials, provider, secrets and network checked read-only; evidence in the readiness report §3. `staging-env-check`: **SAFE, 27/27**. Two items need the owner: the staging database contents, and the Vercel staging API origin. |
| Encrypted backup and restore test | **Not done.** Procedure R1–R5 documented (readiness report §4). |
| Sending | Still suspended. No email sent. No variable or hold changed. |
| Scheduling while paused | Fixed: the schedule is saved with a plain explanation, no delivery is created, and *Confirm schedule* arms it after sending resumes. Tests B12 and Playwright. |
| Platform-staff sender confirmation | Built: staff-only, off by default, requires the sending hold, no email, audited. Test B11. |
| Moderator-assisted DNS | Documented in the usability kit. Reaching *Connected* depends on D1. |
| Usability sessions | **Prepared, not held.** |

Code: `addresses.service.ts` (`staffConfirm`), `company.controller.ts` (staff route), `campaigns.service.ts` (`sendingPaused`, `schedule`), `copy.ts`, `activity.ts`, `campaigns.tsx`, frontend `copy.ts`, `company.css`, and `scripts/ops/staging-env-check.cjs` (`--staging-service`). Tests: `company-phase-b-postgres.cjs` B11 and B12, `company-module.spec.ts` (paused scheduling).

## 15. Revision 3 verification (PR #11)

**Commit:** `98b780192513b4f772aa494e0d19f3cd324cc430` pushed to `company/phase-a` (draft PR #11; open, not merged; no new PR). This section was added in a follow-up docs commit.

### 15.1 Local test results (2026-12-07, Windows, on the committed code)

| Suite | Result | Failed | Skipped | Exit |
|---|---|---|---|---|
| Backend unit (`npm test`, after build) | 437 / 437 | 0 | 0 | 0 |
| Backend typecheck (`tsc --noEmit`) | pass | 0 | n/a | 0 |
| PostgreSQL isolated runner (disposable PostgreSQL cluster; the original cluster was not accessed) | **17 suites, 245 / 245** | 0 | 0 | 0 |
| Migration check (`migration-check.cjs`) | pass: 24 migrations, 93 tables, no drift, 0 blocking findings (5 existing "rewrites rows" findings reported) | 0 | n/a | 0 |
| Frontend typecheck (`tsc --noEmit`) | pass after fix F-1 | 0 | n/a | 0 (first run: 2) |
| Frontend production build (`next build`) | pass | 0 | n/a | 0 |
| Playwright UI (`playwright.ui.config.ts`) | 89 / 89 | 0 | 0 | 0 |
| Playwright dispatch (`playwright.dispatch.config.ts`) | 58 / 58 | 0 | 0 | 0 |
| Playwright company module (`playwright.company.config.ts`, rerun after F-1) | 25 / 25 | 0 | 0 | 0 |

PostgreSQL suites, as tests passed / total: managed-webhook-recovery 27/27, domain-onboarding 26/26, domain-setup 12/12, resend-campaign 15/15, dispatch-activation 11/11, scheduled-dispatch 11/11, sender-authorization 22/22, member-admin 9/9, auth-integration 11/11, sending-controls 18/18, domain-authentication 8/8, failed-domain-reconciliation 14/14, phase7c-review 7/7, campaign-integration 10/10, sending-integration 17/17, company-module 14/14, **company-phase-b 13/13** (B11 staff confirmation and B12 paused scheduling included).

No lint or formatting tool is configured in this repository, so none was run. `git diff --check` reported only the 2 trailing-space lines already present in the generated `phase-a-ui-copy.txt`.

### 15.2 Failures and fixes

| # | Failure | Cause | Fix | Result |
|---|---|---|---|---|
| F-1 | Frontend typecheck: `company-module.spec.ts(429,103) TS2554` | The new paused-scheduling test passed its failure message to `toEqual()`. In Playwright the message belongs to `expect()`. At runtime the extra argument was ignored, so the test still passed. | Moved the message into `expect(value, message)`. | tsc exit 0; company Playwright 25/25 |
| F-2 | B12 (during development) "not ready to schedule" | The owner's test list had no contacts | The test adds an owner contact | 13/13 |

No failure was skipped or left open.

### 15.3 GitHub CI on the pushed commit

Workflow **CI**, run `47877083795` (event `pull_request`), head SHA `98b7801`: **completed / success**.

| Job | Result on `98b7801` | Counts from the job log |
|---|---|---|
| Backend | success | Prisma validate, typecheck, unit tests 437 / 437, 0 failed, 0 skipped |
| Frontend | success | typecheck, `next build`, Playwright UI 89 / 89, dispatch 58 / 58 |
| Database | success | migration check pass (24 migrations, 93 tables); read-only role, app role and encrypted backup drills pass (these drills run on a disposable CI cluster, not staging) |
| PostgreSQL integration | success | 17 suites, 245 / 245, 0 failed, 0 skipped (company-phase-b 13/13) |

CI does not run the company-module Playwright suite. It passed locally (25/25, §15.1).
The follow-up docs commit that adds this section gets its own CI run, recorded in the PR.

### 15.4 Still required before Phase B can be approved

- Hold the admin and employee usability sessions (kit in `usability-testing/`) and review the findings. **No session has been held.** Phase B stays **CONDITIONAL** until this is done.

### 15.5 Still required before production (production remains NOT READY)

- The staging blockers B1–B7 and the nine owner approvals in [staging-readiness-report.md](staging-readiness-report.md) §2 and §8. These include the staging build root directory, the staging branch and origin, decision D1 (provider), and the database contents.
- The encrypted backup and restore test on staging (R1–R5): **not done**.
- Applying migrations `20261208120000`, `20261209120000` and `20261210120000` outside disposable databases, under the plan, with approval.
- Phase C issue O2 (membership removal and ownership transfer in one transaction).
- Passing automated tests are not evidence of production readiness.

### 15.6 Workstation maintenance during verification (not part of the product)

- **Disk:** C: ran out of space during the work. With the owner's direction ("use Disk D"), the VS Code extension download cache (`AppData\Roaming\Code\CachedExtensionVSIXs`, 49 files, 2,991,009,728 bytes) was copied to `D:\relocated-from-C\`. Each file was verified by SHA-256 (manifest saved next to the copy) before its C: original was removed. Nothing else was deleted. The npm and pip caches were not cleaned, and the Recycle Bin was not emptied. C: free space was 4.81 GB when checked.
- **Assistant memory files:** two of the assistant's own notes files (not project files) were truncated to 0 bytes by the full disk. Both were restored to their exact earlier contents, then their size, front matter, final lines and index links were checked. The recovery copies are kept unchanged in `D:\campaign-os\.tmp\memory-restore\` until the owner confirms they can be removed.

## 16. Final PR #11 review (revision 4, 2026-12-08)

**Reviewed head before this revision:** `1f8b5503d223320d63619c5228b0d76018c1c613` (17 commits, 86 files, base `main` at `a374d44`). **Revision 4 commit:** recorded in the PR (this section is written in the same commit as the fixes).

**How it was reviewed.** Three independent read-only reviews of the complete PR diff (`origin/main...HEAD`). Each reviewer got the code and a scope, not the expected answers:
- backend API, authorization, tenant isolation and transactions (`backend/src/company/`, auth guard);
- sending engine, schema and migrations, and test and ops scripts;
- the frontend company module and its tests.

Every finding below was checked against the code before it was accepted. The security fix (R-1) was also proven by running the new regression test against the old code: it **failed** there (HTTP 200), and passes with the fix (HTTP 403).

**PR conversations.** The PR has no review comments, no reviews and no review requests. The only comment is the Vercel bot's preview notice. Branch protection is not available on this repository's plan, so GitHub enforces no required checks.

### 16.1 Findings and what was done

| # | Severity | Finding | Status |
|---|---|---|---|
| R-1 | **High (security)** | The company "require an authenticator" policy could be skipped by percent-encoding one character of the company id (`/api/company/%61bc…/contacts`). The guard matched the still-encoded `req.path`, while the route received the decoded id. A password-only member could read and change company data. | **Fixed.** `auth.guard.ts` decodes the segment before matching, like the legacy workspace branch. Regression test in B7: three encodings × two routes → 403. Proven to fail on the old code. |
| R-2 | Medium | `COMPANY_MODULE_ENABLED=false` closed the company screens but did not stop the sending engine. Jobs already armed or running would keep sending, and company users could no longer pause them. | **Fixed.** Engine rule `COMPANY_MODULE_DISABLED` at every dispatch step (`company-rules.ts`). Plain-language text added. Regression test in `company-module-postgres`. |
| R-3 | Medium (deployment) | The migrations run as one transaction each. `20261209120000` holds ACCESS EXCLUSIVE on `Contact` while two indexes build. `20261208120000` also validates CHECK constraints on `Campaign` and `Segment` under ACCESS EXCLUSIVE. | **Not changed. Known and measured** (§10: about 2 s at 100,000 contacts, about 10 s at 1,000,000). New detail: the Campaign and Segment CHECK scans. Applies at deployment, which means **at merge**. Recommendation unchanged: a quiet window, the `Contact` row count checked first, optionally `lock_timeout`. Owner decision; listed in §16.5. |
| R-4 | Medium | Removing a member commits, then reassigns their data in a second transaction. If the second fails, the data stays with the removed person and a retry returns 404. | **Not changed. This is O2,** an explicit **Phase C** issue by owner decision (§14). |
| R-5 | Medium | In the campaign editor, *Ask for approval*, *Approve*, *Send now* or *Schedule* clicked with unsaved edits acted on the last saved version and threw the edits away without warning. | **Fixed.** These actions are disabled while there are unsaved edits, with the note "You have unsaved changes. Save them before…". New Playwright test. |
| R-6 | Medium | A schedule could be saved when the plan lacks sending, but never confirmed. The editor then said "Sending has resumed", which could be untrue. | **Fixed.** Scheduling now requires the sending feature, like *Send now*. Neutral wording: "This schedule is not confirmed yet…". Regression tests (API and Playwright). |
| R-7 | Low–Medium | The company audit log showed the name or email of the EmailGenZ staff member behind staff actions (early access, staff sender confirmation). | **Fixed.** Shown as "EmailGenZ". Regression test in B11 checks that no staff identity appears. |
| R-8 | Low | `send` accepted a request without `version`, which skipped the "campaign changed since you looked" check. | **Fixed.** `version` is required (400 `VERSION_REQUIRED`). Regression test. |
| R-9 | Low | The editor's *paused* indicator ignored the company's own sending suspension. | **Fixed.** Workspace suspension counts as paused. Regression test in B12. |
| R-10 | Low | Reports and audit log: a failed reload (new period or page) left the old data on screen with no error. | **Fixed.** Data is cleared when the period or page changes, so an error is shown. |
| R-11 | Low | Contacts: deleting the last contact on the last page showed "No contacts yet", with no pager. | **Fixed.** The list steps back to the last page that has rows. |
| R-12 | Low | The import's required email-column dropdown said "Choose a list". | **Fixed.** Now "Choose a column". |
| R-13 | Low | A staff sender confirmation is stored as a normal mailbox confirmation. If sending were later resumed in the same environment, the address could send for real without anyone having proved control of the mailbox. | **Not changed in code.** The route is off by default and refused unless sending is suspended. It is intended for staging only. **Production requirement (§16.5):** `COMPANY_STAFF_SENDER_CONFIRMATION` must never be set in production, and staff-confirmed staging addresses must not carry over. |
| R-14 | Low (design question) | An admin can add employee B as a collaborator on employee A's private campaign. B (or the admin) can then send it to A's private contacts. | **Owner decision.** Is "admin oversight is read-only" meant to cover sending too? Listed in §16.5. |
| R-15 | Low | Creating a campaign sets owner and visibility in a second write. If that write failed, the campaign would have no owner. | Documented; not PR-blocking. |
| R-16 | Low | A signed-in non-member can tell whether a workspace id is a company (404 with a distinct code). Ids are random UUIDs. | Documented; minimal impact. |
| R-17 | Low | Several audit records are written after the change commits. If the audit insert failed, the change would stand without its record. | Documented; not PR-blocking. |
| R-18 | Low (performance) | Opening a draft company campaign looks up the audit log by a JSON field. That is not indexed. | Documented. Company workspaces only. |
| R-19 | Low | Some ownership links (`Campaign.ownerUserId`, `Segment.ownerUserId`, `Contact.ownerKey`, invitation terms' workspace) are enforced by the application, not by foreign keys. | Documented; the application keeps them consistent. |
| R-20 | Low (plausible) | A very fast double-click on *Next* in the company wizard could create the company without showing the review step. | Documented. |
| R-21 | Low (plausible) | *Approve* is shown to an employee owner whose campaign a collaborator submitted. The server refuses it with a plain message. | Documented. |
| R-22 | Low | The *Give access* dialog closes when the request fails. | **No change.** The error is shown in the page message, so it is not lost. |
| R-23 | Low (tests) | No test covered the overdue-schedule note. The accessibility sweep skips the Contacts tab. The delete-contact dialog has no focus management. | Overdue note: **test added**. The other two are documented. |

**Critical: none. High: 1, fixed. Medium: 5 (3 fixed; R-3 is a deployment decision; R-4 is Phase C by owner decision). Low: 17 (6 fixed, 1 test gap closed, 1 needed no change, 9 documented or left to owner decisions).**

Checked and found correct by the reviewers: every company route checks the caller's active membership and role, and returns 404 to non-members. Every lookup by id is also filtered by company. Private contacts can be changed only by their owner; admin oversight is read-only. The engine re-checks plan, list scope, list ownership, approval, send permission and quotas at every dispatch step. The platform and workspace kill switches are unchanged. Behaviour for individual (non-company) workspaces is unchanged. No `this.db` is used inside a transaction. The disposable-database guard is not weakened. There are no secrets and no debug output.

### 16.2 Code changed in revision 4

Backend:
- `auth/auth.guard.ts` (R-1)
- `sending/company-rules.ts`, `sending/dispatch-readiness.ts`, `company/copy.ts` (R-2)
- `company/campaigns.service.ts` (R-6, R-8, R-9)
- `company/insights.service.ts` (R-7)

Frontend:
- `company/campaigns.tsx` (R-5, R-6)
- `company/copy.ts`
- `company/insights.tsx` (R-10)
- `company/contacts.tsx` (R-11, R-12)

Tests:
- `company-module-postgres.cjs` (R-2, R-6, R-8)
- `company-phase-b-postgres.cjs` (R-1, R-7, R-9)
- `company-module.spec.ts`: a new test for R-5 and the overdue note; the R-6 wording updated

Docs:
- `phase-a-ui-copy.txt` (regenerated)
- new [phase-b-usability-test-plan.md](phase-b-usability-test-plan.md)
- this section

### 16.3 Test results (revision 4, local)

All runs on the revision 4 code (2026-12-08, Windows). PostgreSQL suites ran on throwaway PostgreSQL clusters only; the original database was never touched (`originalClusterAccessed:false`).

| Check | Result | Failed | Skipped | Exit |
|---|---|---|---|---|
| Backend typecheck | pass | 0 | n/a | 0 |
| Prisma schema validate | pass (with a placeholder `DATABASE_URL`; validate does not connect) | 0 | n/a | 0 |
| Backend unit tests (after build) | 437 / 437 | 0 | 0 | 0 |
| PostgreSQL isolated runner, full (rerun) | **17 suites, 245 / 245** | 0 | 0 | 0 |
| Migration check | pass: 24 migrations, 93 tables, no drift, 0 blocking findings | 0 | n/a | 0 |
| Frontend typecheck | pass | 0 | n/a | 0 |
| Frontend production build | pass | 0 | n/a | 0 |
| Playwright UI | 89 / 89 | 0 | 0 | 0 |
| Playwright dispatch | 58 / 58 | 0 | 0 | 0 |
| Playwright company module | **26 / 26** (one new test) | 0 | 0 | 0 |

PostgreSQL suites (passed / total): managed-webhook-recovery 27/27, domain-onboarding 26/26, domain-setup 12/12, resend-campaign 15/15, dispatch-activation 11/11, scheduled-dispatch 11/11, sender-authorization 22/22, member-admin 9/9, auth-integration 11/11, sending-controls 18/18, domain-authentication 8/8, failed-domain-reconciliation 14/14, phase7c-review 7/7, campaign-integration 10/10, sending-integration 17/17, **company-module 14/14** (R-2, R-6, R-8 tests included), **company-phase-b 13/13** (B7 with the R-1 test, B11 staff confirmation with R-7, B12 paused scheduling with R-9).

Coverage of the required areas:
- **Tenant isolation:** the Phase B isolation matrix and company-module suites.
- **Authorization:** the B7 authenticator policy, including the R-1 encodings, role gates and staff-only routes.
- **Security regression:** R-1 was proven to fail on the old code.
- **B11:** 13/13 suite.
- **B12:** 13/13 suite.

**Failures during verification and how they were resolved:**

| # | Failure | Investigation | Resolution |
|---|---|---|---|
| V-1 | First full PostgreSQL run: `sending-integration` 13/17. Four tests got HTTP 500, caused by Prisma error **P1001** ("can't reach database server"). Because the runner stops at the first failing suite, the two company suites did not run in that pass. | The disposable server's log shows no crash or restart. Its only ERROR lines are deliberate negative tests from other suites. The failing path is ordinary (non-company) sending, which returns before any revision 4 change runs. | Rerun alone: **17/17**. Then the full runner again: **245/245**. Treated as a transient local connection failure. Nothing was changed. |
| V-2 | `prisma validate` exit 1: "Environment variable not found: DATABASE_URL" | The local shell has no `DATABASE_URL`; CI sets one. | Rerun with a placeholder URL: valid. Nothing was changed. |
| V-3 | New Playwright test: wrong button name ("Save changes" instead of "Save campaign") | Test mistake | Test corrected → 26/26 |

### 16.4 GitHub CI

CI runs after the push, so its results for this commit are recorded in §16.7, added by a follow-up docs-only commit. That commit is verified by CI too.

### 16.5 Remaining blockers and owner decisions

**Usability (keeps Phase B CONDITIONAL):** no session has been held. The plan is in [phase-b-usability-test-plan.md](phase-b-usability-test-plan.md); all seven scenarios are **PENDING**.

**Before any merge (merging deploys production):**
1. Production is **NOT READY**. Merging `main` deploys the Railway production service and runs the three migrations on the production database. Staging also follows `main`.
2. R-3: choose the deployment window and check the `Contact` row count.
3. Staging blockers B1–B7, decision D1 and the encrypted backup and restore test ([staging-readiness-report.md](staging-readiness-report.md)).
4. R-13: confirm that `COMPANY_STAFF_SENDER_CONFIRMATION` is never set in production. `COMPANY_MODULE_ENABLED` stays unset (off) in production.
5. R-14: decide whether admins and collaborators may send to an employee's private contacts.
6. O2 (R-4) is Phase C.

### 16.6 Status

| Item | Status |
|---|---|
| Security review | Complete for this PR's code. 1 High found and fixed with a proven regression test. No open Critical or High. |
| PR review | No human review yet. No GitHub review comments exist. |
| Usability validation | **PENDING**: 0 sessions held. |
| Staging verification | **Not done.** |
| Merge readiness | Technically reviewed and verified (see §16.3–§16.4). **Not approved for merge.** Merging deploys production, which is NOT READY. The PR stays a draft until the owner decides. |
| Phase B verdict | **CONDITIONAL** |
| Production | **NOT READY** |

### 16.7 GitHub CI on the revision 4 commit

Workflow **CI**, run `47918810436` (event `pull_request`), head SHA `20de7ba326b4d3c40cacb48e9eb5c6acd4ea05e6`: **completed / success**.

| Job | Result on `20de7ba` | Counts from the job log |
|---|---|---|
| Backend | success | Prisma schema valid, typecheck, unit tests 437 / 437, 0 failed, 0 skipped |
| Frontend | success | typecheck, `next build`, Playwright UI 89 / 89, dispatch 58 / 58 |
| Database | success | migration check pass (24 migrations, 93 tables); read-only role, app role and encrypted backup drills pass on a disposable CI cluster |
| PostgreSQL integration | success | 17 suites, 245 / 245, 0 failed, 0 skipped (company-module 14/14, company-phase-b 13/13) |

**Not covered by CI:** the company-module Playwright suite (`playwright.company.config.ts`) is not in the workflow. It passed locally, 26/26 (§16.3).

**Not a required check:** the combined commit status includes Vercel's preview deployment, which fails for this repository on every branch. Branch protection is unavailable on the current plan, so GitHub enforces no required checks.

This docs-only commit gets its own CI run, recorded on the PR.


## 17. Revision 5: R-13, R-14, migration safety and staging readiness (2026-12-08)

Owner decisions applied:
- **R-13:** enable staff sender confirmation in the testing environment only, with a server-side production safeguard.
- **R-14:** private contacts stay private unless the employee explicitly shares them.
- **R-3:** prepare the migration deployment.
- **B1–B7 and D1:** resolve what the repository can establish.

Phase B stays **CONDITIONAL**. Production stays **NOT READY**.

### 17.1 R-13: staff sender confirmation (testing only)

| Item | Result |
|---|---|
| Testing environments | (1) The isolated test environment: disposable PostgreSQL plus the real API, where the whole workflow is exercised (B11). (2) Railway **staging**, service `email-campaign-staging` in environment `staging`. |
| Isolation check (staging) | Read-only `staging-env-check` on 2026-12-08, before any change: **SAFE, 28 passed, 0 failed, 0 warnings**. It identifies as non-production and has its own database. Every secret differs from production, every sending switch is off, there is no provider key, and the sending hold is on. Rule 28 is new: production must not have the flag. |
| Change made | `COMPANY_STAFF_SENDER_CONFIRMATION=true` set on **staging only** with `--skip-deploys`. Verified afterwards: staging `true`; production **not set**. Both sending holds are still on and `COMPANY_MODULE_ENABLED` is unset in both. The newest staging deployment is still the failed one from 2026-12-06, so nothing was deployed. The flag takes effect only once the company code is deployed to staging (approval-gated). |
| Production safeguard (server) | `staffSenderConfirmation()` in `company/entitlement.ts`. The route refuses with **403 `STAFF_CONFIRMATION_PRODUCTION_BLOCKED`** when `RAILWAY_ENVIRONMENT_NAME` is `production`, and also when a `NODE_ENV=production` process cannot show that it is in a non-production environment. This holds even if the flag is set there by mistake. The other gates are unchanged: platform staff only, the sending hold, a reason of 10+ characters, a conditional update, and dual audit. |
| Production safeguard (ops) | `staging-env-check` fails if production has the flag (unit test). |
| Tests | Unit: 7 cases for `staffSenderConfirmation` and 1 for the env-check rule. B11 (PostgreSQL, real API) covers: off by default; company people refused (owner, admin, employee, outsider: 403); refused in production; reason required; unknown fields refused; sending hold required; individual workspace refused; turned-off address refused; shared and personal confirmation without email; admins see *Ready* (and not ready before); **sending without confirmation is refused by the engine**; **revoked** (address turned off) can no longer send and needs a new confirmation; re-confirmation works; company and platform audit (3 events); audit log shows "EmailGenZ", never the staff member; activity sentence. |

### 17.2 R-14: employee private contacts

**Policy now enforced:**
- Each member's contacts are private by default.
- Company admins do **not** get access automatically, and neither do collaborators.
- The member alone can switch on **Share my contacts**: `POST /api/company/:c/contacts/sharing {shared}`, stored as `CompanyMemberSettings.contactsShared` with `contactsSharedAt`.
- While shared:
  - admins can look at that member's contacts, lists and per-person count, **read only**;
  - an admin or collaborator may dispatch the **member's own campaign** to the member's list.
- Sharing never lets an admin use the list in their own campaign (PB-1 still holds).
- Lists an admin deliberately shares with the company remain the company-managed contacts, usable by any campaign as before.
- Revoking applies at once: every request and every dispatch step reads the current setting.

| Where | Enforcement |
|---|---|
| Contacts API | `owner=<member>` returns 403 `PRIVATE_CONTACTS_NOT_SHARED` unless that member shares. `owner=all` and search cover only the admin's own contacts plus those of members who share. Per-person counts are only for members who share. |
| Lists API and campaign editor | Admins see other members' private lists only while those members share. Others cannot pick or re-share a private list. |
| Sending engine (every step) | A private list may be used only by its owner's own campaign. Dispatch by anyone else (admin or collaborator) needs the owner's sharing: `COMPANY_PRIVATE_CONTACTS_NOT_SHARED`. |
| Editor UI | `listBlocked` disables *Send now*, *Schedule* and *Confirm schedule*, with a plain note. |
| Contacts UI | The member's *Share my contacts* / *Stop sharing* control (with a confirmation). Admins see "Nobody has shared their contacts" when nobody has. |
| Audit | `company.contacts.sharing_changed`, and `company.contact.private_viewed` each time an admin looks at someone else's shared contacts. Both appear as plain sentences in the activity feed. Sending is audited as before. |
| Not exposed | Exports: legacy export routes stay closed to company workspaces. Reports carry no contacts. The overview shows only a company-wide total and the do-not-email count (aggregates, no contacts). |
| Database | New migration `20261211120000_company_private_contact_sharing`: two columns on the small company-only `CompanyMemberSettings` table, a metadata-only change. Migrations: **25**, tables: 93. |

**Tests (B13 and updated suites):**
- Admin and owner attempting access: direct, `all`, search, people and lists all blocked.
- Collaborator attempts are blocked (API and engine); `listBlocked` is shown.
- Owner may dispatch.
- Unauthorized requests: unknown fields, a non-boolean value and a non-member are refused, and a colleague cannot change someone else's sharing.
- After the employee shares: read-only access works, the collaborator may dispatch, and the admin still cannot use the list in their own campaign.
- Cross-company: refused while shared.
- Audit events and activity sentences are checked.
- After revoking: access is refused at once and the engine refuses at once.
- `company-module-postgres` A5 and the Contacts test were updated to the new policy.
- Playwright: two new tests (sharing control; collaborator blocked).

### 17.3 R-3: migration deployment safety

The complete procedure is in [phase-b-migration-and-staging-plan.md](phase-b-migration-and-staging-plan.md):
- all four migrations, with ordering and dependencies (2, 3 and 4 depend only on 1);
- per-statement locking, including `Workspace` held during `20261208`, the CHECK scans on `Campaign` and `Segment`, and the `Contact` index builds;
- the measured estimate: about 2 s per 100k contacts, about 10 s at 1M. Production row counts must be checked first; none are assumed.
- quiet-window steps and abort criteria;
- the required encrypted backup and verified restore beforehand;
- post-migration checks;
- rollback limits, with a preference for fixing forward.

**No migration was applied anywhere** except disposable test databases.

### 17.4 Staging readiness

[staging-readiness-report.md](staging-readiness-report.md) now covers each blocker and approval:
- what is already known, what the repository establishes, a recommendation, dependencies, and the exact approval wording;
- decisions D1–D8;
- 11 approvals;
- a 21-step, approval-gated staging deployment checklist.

New blocker **B8 (found in code):** nobody can create a staging account. Sign-up returns 503 while account email is off, and sign-in requires a verified email. The recommendation (D6) is a reviewed seeding script. **Staging is not deployed. The backup and restore test is not done.**

### 17.5 Usability

[phase-b-usability-test-plan.md](phase-b-usability-test-plan.md) is now the execution package: exact steps, expected results, **pass/fail criteria**, and fields for the actual results and for errors or confusion. It covers all seven scenarios, updated for R-14 (admin task A6, new employee task E10). **0 sessions held. All scenarios PENDING.**

### 17.6 Test results (revision 5)

All local runs on the revision 5 code (2026-12-08) exited 0. The PostgreSQL suites ran only on throwaway clusters; the original database was never accessed.

| Check | Result |
|---|---|
| Backend typecheck | pass |
| Prisma validate | pass (placeholder `DATABASE_URL`; validate does not connect) |
| Backend unit tests | **439 / 439** (2 new: R-13 safeguard, env-check rule), 0 skipped |
| PostgreSQL isolated runner | **17 suites, 246 / 246**, 0 failed, 0 skipped. Company-module 14/14 (R-14 policy); company-phase-b **14/14** (B11 R-13 scenarios, new B13 R-14) |
| Migration check | pass: **25** migrations, 93 tables, no drift, 0 blocking findings |
| Frontend typecheck and production build | pass |
| Playwright UI / dispatch / company | 89 / 89, 58 / 58, **28 / 28** (2 new R-14 tests) |
| `staging-env-check` (read-only, live) | SAFE 28 / 28 |

**Failures during development, both fixed:**
- `company-module-postgres` A5 still asserted the old rule that admins see employees' private lists (4 tests failed, one cause). It was updated to R-14 → 14/14.
- In B11, the first draft of the R-13 test counted the re-confirmation audit events in the wrong place. It was corrected before the run.

### 17.7 Decisions that need the owner

Full wording and dependencies: [staging-readiness-report.md](staging-readiness-report.md) §6 and §8. In the order they unblock work:

1. **B7:** check in the Railway dashboard that PR Environments are off. This gates any new PR.
2. **D2 + B1:** point the staging service at `company/phase-a` (not `main`), and turn auto-deploy off if Railway allows it.
3. **B2:** set the staging service root directory to `backend`, with build `npm run build`, start `node dist/main.js` and pre-deploy `npx prisma migrate deploy`. These are dashboard settings; the repository has no deploy config file.
4. **B4 + D3:** generate a Railway domain for staging, and create a separate Vercel project for the staging frontend.
5. **D4:** two encrypted backup and restore tests on staging, one before the deploy and one after migrations and test data.
6. **D1:** how a test domain reaches *Connected* without a real provider. Recommendation (b): a staging-only tool, gated like staff confirmation, about 1 day to build. This needs your go-ahead to build.
7. **D6 (B8):** how test accounts are created. Recommendation: a reviewed staging-only seeding script. This needs your go-ahead to build.
8. **D7:** add `SET lock_timeout = '5s';` to the migration files before any environment applies them. Editing an applied migration later breaks its checksum.
9. The staging variables (§8 item 7) and the list of controlled test recipient addresses.
10. **Then** explicit authorization of the staging deployment (§9 checklist), followed by staging validation.
11. Recruiting 3–5 participants and a moderator for the usability sessions (they need staging).

PR #11 stays a **draft**. Merging deploys production and needs separate authorization.

### 17.8 GitHub CI on revision 5

Workflow **CI**, run `47939533921`, head `bae7f1d05e80b7d552e5d4382c82076e71296693` (code commit `c2bf0c1`, plus its docs): **success**.

| Job | Result | Counts from the job log |
|---|---|---|
| Backend | success | Prisma schema valid, typecheck, unit tests 439 / 439, 0 failed, 0 skipped |
| Frontend | success | typecheck, `next build`, Playwright UI 89 / 89, dispatch 58 / 58 |
| Database | success | migration check pass (**25** migrations); read-only role, app role and backup drills pass on a disposable CI cluster |
| PostgreSQL integration | success | 17 suites, **246 / 246**, 0 failed, 0 skipped (company-module 14/14, company-phase-b 14/14) |

CI does not run the company Playwright suite. It passed locally, 28 / 28. This docs-only commit gets its own CI run, recorded on the PR.

## 18. Revision 6: staging tools D1, D6 and D7 (2026-12-08)

Owner-authorized development only. Nothing was deployed and no staging or production variable or database was touched. Details are in [staging-readiness-report.md](staging-readiness-report.md) §5.4–§5.6.

| Item | What was built | Verification |
|---|---|---|
| **D7** 5-second migration lock timeout | Each of the four company migrations is one `DO` block with a transaction-local `lock_timeout` of 5 s. `migrate-deploy.cjs` names lock-timeout and recorded-failure cases and prints the recovery steps. The first design (`BEGIN; SET LOCAL …; COMMIT;`) was rejected: the drill showed Prisma then lost PostgreSQL's real error. | `migration-lock-drill.cjs` 21/21 (fails after the timeout, no partial changes, failure recorded with SQLSTATE `55P03` in `_prisma_migrations`, blind retry refused, `migrate resolve` recovery, clean redeploy); `migrate-deploy` unit tests 9/9; `migration-check`: 25 migrations, 93 tables, no drift |
| **D1** staging provider simulator | `STAGING_PROVIDER_SIMULATOR`: provider calls answered in process, every email refused (403, no retry), SPF/DKIM records checked in public DNS; refused in production; `staging-env-check` allows the two provider flags in staging only with the simulator and fails if production enables it | PostgreSQL suite B14 (`company-phase-b-postgres` 15/15); env-check unit test |
| **D6** staging account seeding | `staging-seed-accounts.cjs`: verified accounts only, existing accounts never changed, staging target read from Railway and refused if it matches production, passwords only in a new file outside the repository, every creation audited | `staging-seed-drill.cjs` 17/17; target-decision unit test |
| Test tooling | Configurable loopback port for the isolated runner (`CAMPAIGNOS_QA_RUNNER_PORT`, default 55432; rejects 5432, privileged and Windows-reserved ports) and for ops drills (`OPS_DRILL_PORT`), because Windows reserves 55423–55522 on the development PC | Guard tests 24/24; runner suite on 57432 passed |

CI: the Database job now also runs `migration-lock-drill.cjs` and `staging-seed-drill.cjs`.

**Phase B: CONDITIONAL. Production: NOT READY.** Enabling D1 and running D6 in staging need the approvals in staging-readiness §8 (rows 1 and 10).
