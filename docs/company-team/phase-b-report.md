# Company Campaign Sending: Phase B Report (Comprehensive Testing)

**Date:** 2026-12-07 · **Branch:** `company/phase-a` (draft PR #11, not merged) · **Scope:** local and CI testing only.
No staging or production change was made, no migration was applied outside disposable test databases, no real email was sent, and sending holds are unchanged.

## 1. Verdict

| Question | Verdict |
|---|---|
| **Phase B (comprehensive testing)** | **CONDITIONAL.** Testing is complete. Every defect found was fixed and retested, and all suites pass. The remaining conditions are listed in §11 and need owner decisions or staging access. |
| Ready for staging verification | **Yes, once approved.** The plan is ready ([phase-b-migration-and-staging-plan.md](phase-b-migration-and-staging-plan.md)). |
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

## 3. Test results (final run, after all fixes)

| Suite | Result | Before Phase B |
|---|---|---|
| Backend unit tests | **437 / 437** | 437 |
| Isolated PostgreSQL runner | **17 suites, 240 / 240** (23 migrations, 93 tables) | 16 suites, 232 |
| · new `company-phase-b-postgres` | **8 / 8** | — |
| · `company-module-postgres` | 14 / 14 | 14 |
| Migration check | **pass** (no drift, no unreviewed destructive statements) | pass |
| Playwright: company screens | **23 / 23** (new phone-size test) | 22 |
| Playwright: UI | **89 / 89** | 89 |
| Playwright: dispatch | **58 / 58** | 58 |
| Frontend typecheck and production build | pass | pass |
| GitHub CI on PR #11 (run 47836619888) | **Backend, Frontend, Database, PostgreSQL integration: all pass** | pass |

Failures seen during Phase B and how each was resolved:

| Run | Failure | Cause | Resolution |
|---|---|---|---|
| Phase B suite, run 1 | 5 of 8 failed: concurrent adds returned 500 | **Product defect PB-5** (§4) | Fixed, then retested |
| Phase B suite, run 1 | CSV refused | Test file had an unquoted `"` inside a cell. The reader correctly refuses this as malformed CSV. | Test corrected (spreadsheet programs quote such cells) |
| Phase B suite, run 1 | Dispatch-eligibility check failed | Test-created contact had no agreement record, so the engine correctly refused it | Test now adds the contact through the API |
| Phase B suite, run 2 | 10,001-row file got 413, not 400 | Test harness used Nest's 100 KB body default; production uses 8 MB (`http-parsers.ts`) | Suite now uses the production body parsers. A full 10,000-row file is now tested end to end. |
| Phone walkthrough | 3 company flows failed at 390 px | **Product defect PB-9** (2 flows). The third test expects the desktop sidebar, which phones hide behind "Open navigation" by design. | Fixed, and a regression test added (failed at 80 px overflow, passes after the fix) |

### 3a. CI

Run 47836619888 on commit 5f253a7: Backend ✔, Frontend ✔, Database ✔, PostgreSQL integration ✔. GitHub shows **no deployment** for this commit. PR #11 is still a draft and not merged.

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

## 7. List naming recommendation

**Today:** list names are unique across the whole company (the database key `Segment(workspaceId, name)`). Employee B cannot create "Newsletter" if employee A already has one, and the refusal tells B the name is in use.

**Recommendation: names unique per owner, with shared lists unique among shared lists.**
- **Better experience.** Each person names lists freely. Nobody is blocked by a colleague they cannot see.
- **Better isolation.** A refusal only ever concerns your own lists, so it reveals nothing about anyone else's. The current rule reveals that a colleague's list name exists.
- **No ambiguity when sending.** When an admin shares a list, its name must not match another shared list. The campaign picker labels shared lists "(shared by <name>)", so a private "Newsletter" and a shared "Newsletter" can be told apart.
- **Implementation.** Add `Segment.ownerKey TEXT NOT NULL DEFAULT ''`, the same pattern as `Contact.ownerKey`, and replace the unique key with `(workspaceId, ownerKey, name)`. Individual workspaces keep `''`, so their behaviour is unchanged. This is Prisma-native: no `NULLS NOT DISTINCT` and no schema drift. On member removal, a moved list whose name clashes with one of the new owner's lists gets " (from <former member>)" added.
- **Needs approval:** a schema change (a third migration). It is not implemented in Phase B.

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
| O1 | Approved dynamic lists include contacts added or moved after approval (audit finding 5). Removal can add a former member's contacts to the new owner's approved "All my contacts" campaign. Per-message limits still apply. | Design decision | Owner decision: either accept (current engine behaviour for every list), or invalidate the new owner's approved, not-yet-started campaigns on removal. |
| O2 | Member removal is two steps (membership, then transfer). If the transfer fails, items stay with a non-member and are visible to admins. Campaign create is also two writes. (Audit findings 9 and 10.) | Low, robustness | Make each step one transaction in Phase C. |
| O3 | 10,000-row imports take about 19 s in one request; other adds by the same member wait | Performance | Progress text, then a background import job |
| O4 | List names unique company-wide (§7) | UX / schema | Approve the per-owner key (migration) |
| O5 | No sessions with real non-technical users | Process | 3 to 5 moderated sessions in staging |
| O6 | Vercel preview builds fail on every PR | **Infrastructure, not the app.** Reproduced locally: `next.config.ts` → `apiOrigin()` throws "API_PROXY_ORIGIN is required on Vercel" when `VERCEL` is set and the variable is missing. Production builds pass, so the variable is set for Production only. | Owner: either turn off previews for this project, or set a Preview-scoped `API_PROXY_ORIGIN` pointing at a non-production API. Never point previews at the production API. |
| O7 | Railway PR Environments setting not yet checked | Owner action | Manual check. No new PRs until then. GitHub shows Railway deployments only for `main` commits and none for any PR #11 commit. |
| O8 | Staging verification | Needs approval | Plan ready |
| O9 | Production backups absent (2026-11-29) | Needs approval | Before any production migration |

## 12. Documentation updated

- `07-company-contacts.md`: new privacy rules (list rule, demotion, removal, schedules, authenticator) and updated limitations.
- `phase-b-migration-and-staging-plan.md` (new).
- `phase-a-ui-copy.txt` regenerated (3 new strings).
- This report.

**CI:** run 47836619888, all four jobs pass (§3a).
