# Company & Team Campaign Sending: Phase C finalization

Date: 2026-12-09. Branch `company/phase-a` (worktree `.tmp/phase-5`). Everything in this document is uncommitted local work on top of `ee0678d`/`00f16dd`.

- Nothing was pushed, merged or deployed.
- No staging migration was run.
- No settings, DNS or environment variables were changed.
- No email was sent.
- No suspension was removed. Tests lift `CAMPAIGN_SENDING_SUSPENDED` only inside their own local process, where the provider fake refuses every campaign email.

This document records the owner's three final decisions and how each is built and tested:

- **D-C2 = NO.** No automatic Owner access to members' contacts.
- **D-C3 = YES.** Campaign Managers send independently by default.
- **D-C5 = YES.** Reports can be downloaded as CSV.

---

## 1. Roles and permissions (final)

The capability table is in `backend/src/company/company-access.ts` (`CAPABILITIES`). Every company service checks it on the server, and the screens only follow it.

| Capability | Owner | Admin | Campaign Manager | Editor | Analyst |
|---|---|---|---|---|---|
| Company configuration (profile, domains, addresses, people, rules, activity, audit, dashboard) | ✅ | ✅ | ❌ | ❌ | ❌ |
| Manage Administrators | ✅ | ❌ | ❌ | ❌ | ❌ |
| Manage Campaign Managers, Editors, Analysts | ✅ | ✅ | ❌ | ❌ | ❌ |
| Change, suspend or remove the Owner | nobody | ❌ | ❌ | ❌ | ❌ |
| Own contacts, imports, lists (`contacts.use`) | ✅ | ✅ | ✅ | ❌ | ❌ |
| Another member's contacts and lists (`contacts.viewShared`) | read-only while shared, audited | read-only while shared, audited | ❌ | ❌ | ❌ |
| Edit or delete another member's contacts | ❌ | ❌ | ❌ | ❌ | ❌ |
| Create campaigns, edit content (own or assigned) | ✅ | ✅ | ✅ | ✅ | ❌ |
| Choose recipients and sender address | ✅ | ✅ | ✅ (own lists, admin-shared lists, granted addresses) | ❌ | ❌ |
| Get ready (approve own), schedule, send, pause, resume, cancel | ✅ | ✅ | ✅ **by default** | ❌ | ❌ |
| Approve someone else's campaign | ✅ | ✅ | ❌ | ❌ | ❌ |
| Dispatch a member's own campaign to that member's own list without sharing | ✅ (list contents never shown) | ❌ | ❌ | ❌ | ❌ |
| Dispatch a member's own campaign to one of that member's lists with the member's explicit campaign-use permission for that list and person (F3, 2026-12-14) | ✅ if granted | ✅ if granted | ✅ if granted | ❌ | ❌ |
| Give and withdraw campaign-use permission for one's own lists (F3) | ✅ | ✅ | ✅ | ❌ | ❌ |
| Reports on screen | company-wide | company-wide | own and assigned | own and assigned | company-wide |
| **Download reports as CSV (`reports.export`)** | company-wide | company-wide | own and assigned | ❌ | company-wide |
| Delete (archive) a never-sent campaign | any | any | own | own | ❌ |
| Change the sender or reply-to of someone else's campaign whose owner holds the contacts (F1/F2, 2026-12-13) | ❌ (owner of the campaign only) | ❌ | ❌ | ❌ | ❌ |
| Do-not-email list (D-C7, 2026-12-13) | total and counts by reason; addresses in own scope only | total and counts by reason; addresses in own scope only | addresses in own scope | counts only | counts only |
| Add a do-not-email entry | ✅ | ✅ | ✅ | ❌ | ❌ |
| Receive a removed member's work (D-C6-D) | ✅ | ✅ | ✅ | ❌ | ❌ |
| Release locked contacts; resolve duplicates (D-C6-A) | ✅ | ❌ | ❌ | ❌ | ❌ |

"Own scope" means the person's own contacts, contacts shared with them, and entries they added. Suppression itself is enforced company-wide by the engine whatever the viewer can see.

Unknown or legacy role values are treated as Analyst (least privilege). Tests: unit matrix test (`company-foundation.test.cjs`), PostgreSQL C1–C12.

## 2. Contact privacy (D-C2 = NO)

**Rule.** Nobody, the Owner included, sees another member's private contacts or recipient lists automatically.

- A member may choose to share (R-14). While they share, the Owner and Administrators get a **read-only** view. Every look is recorded as `company.contact.private_viewed`.
- **F3 (2026-12-14): sharing never lets anyone send.** Sending a member's campaign to the member's list by someone else needs the member's separate, explicit campaign-use permission: one list, one named person (Owner, Admin or Campaign Manager), confirmed, audited, revocable. The engine re-checks it at every dispatch step, so a withdrawal stops scheduled and running sends at their next step. Only the version the member saved may be sent (M1). Permissions end when either person leaves; nothing was converted from existing sharing.
- Stopping sharing takes effect on the next request.
- Campaign Managers, Editors and Analysts never see anyone else's contacts.
- Cross-company access is never possible.
- Aggregate numbers (counts on the dashboard, report totals) remain visible to the Owner and Admins. The dashboard contact count includes only current members' contacts.
- **Removal (D-C6, Option A, 2026-12-13):** a removed member's contacts move only if they were sharing. Otherwise they are locked: nobody, the Owner included, can see or use them, and nothing is deleted. Only the Owner can release them to one named member, explicitly and with an audit record. See `07-company-contacts.md` §6 and §13 below. Duplicates, limits, list notices and successor roles were closed on the same day (D-C6-A to D-C6-D, §14).
- **Do-not-email (D-C7, 2026-12-13):** the Owner and Admins see the total and counts by reason; addresses only within their own scope. An address from a member's private contacts is never shown to them, but it stays blocked for the whole company (§14).

**What changed from the Phase C draft:**

- removed the Owner's company-wide capability (`contacts.companyWide`);
- removed the Owner's ability to edit or remove other members' contacts;
- removed the Owner's view of every member's lists;
- the `member_contact_updated` audit action and the Owner-specific copy were removed;
- members are told: "Nobody else in your company, not even the owner, can see them unless you choose to share them."

**Where it is enforced, and the proof (C4 in `company-phase-c-postgres`):**

| Surface | Unshared member, as Owner/Admin | Proof |
|---|---|---|
| `GET /contacts?owner=<member>` | 403 `PRIVATE_CONTACTS_NOT_SHARED` | C4 |
| `GET /contacts?owner=all` | own contacts only | C4 |
| Search `?q=` | no private results | C4 |
| Counts (`total`) | private contacts excluded | C4 |
| `PATCH /contacts/:id`, `POST /contacts/:id/remove` | 404 (also while shared) | C4 |
| `GET /lists` | member list hidden | C4 |
| `GET /campaign-options` (recipient picker) | member list hidden | C4 |
| Any API response body | private address never present | C4 (raw response scan) |
| Import, export | import writes only to the caller's own contacts; export contains no contact data at all | C4, C12 |
| Audit | each shared view of contacts **and of lists** recorded; nothing recorded when nothing was viewed | C4 |
| Revoke | refused again on the next request | C4 |
| Cross-company | 404 for another company's routes; a non-member id looks like an unshared member (no membership leak) | C4, C8 |
| Editors and Analysts | 403 `COMPANY_ROLE_NOT_ALLOWED` on every contact and list route | C4 |

**The Owner's dispatch right (Section 5).** The Owner may send a member's own campaign to that member's own authorized list without the member sharing it (`companyListAccess`). The Owner still cannot open the list or see its contacts. Phase B suite B13 (engine dispatch) and B15 (resume) assert this; Administrators and other members are still refused.

## 3. Sending policy (D-C3 = YES)

**Defaults.** A new Campaign Manager can send, schedule and approve their own campaigns with no Administrator step.

- Code: `company.service.ts` sets the policy default; `employees.service.ts` sets the fallbacks.
- Schema: `@default(true)` for `canSend`/`defaultCanSend` and `@default(false)` for `requiresApproval`/`defaultRequiresApproval`.
- Migration: `20261213120000_company_independent_sending` changes the database column defaults.

**"Get ready to send".** When the person who owns the campaign may approve it, asking for approval approves it immediately. When the workspace has separation of duties switched on, it never does: the request waits for a second person (C5).

- It applies when the person is the Owner, an Admin, or a Campaign Manager whose settings do not require approval.
- It is recorded as `campaign.approve` with `selfApproved: true`.
- The engine still requires a valid approval of the current version, so editing after approval still needs a new "Get ready".
- The screen shows **Get ready to send** instead of **Ask for approval** in that case.

**Administrators can still restrict a person** (Sending rules or People). They can switch off sending or scheduling, require approval, or set daily and monthly limits. Tests: C5 (approval-required path), module A5, Phase B B9.

**Safety controls stay in force for independent senders.** None were changed:

- global suspension (`CAMPAIGN_SENDING_SUSPENDED`, platform switch);
- company or workspace suspension;
- platform approval of the company (K-S3);
- domain verification;
- sender confirmation and grants;
- company and per-person limits and rate limits;
- suppression and unsubscribe;
- content and audience validation.

C5 proves a Campaign Manager's send is refused by the suspension, not by role, while sending is suspended. Phase B B12 (paused schedules create no delivery), C5 (no platform approval: `SEND_BLOCKED`, no job), and the `sending-controls` and `sender-authorization` suites prove the rest.

**Proof that a Campaign Manager sends alone.** C7 uses a new company that has only an Owner and a Campaign Manager:

1. The Owner does one-time setup: sending permission, domain, address, and giving the address to the Campaign Manager.
2. The Campaign Manager, with untouched default settings, adds a contact and creates a list, writes the campaign and previews it.
3. "Get ready" approves it at once. The Campaign Manager schedules it, unschedules it, then sends it.
4. A delivery job is created with the Campaign Manager as actor.
5. Every campaign audit record belongs to the Campaign Manager.

C5 proves the same inside the five-role company. The send happens with the suspension lifted only in the test process, and the provider fake refuses all campaign email. C5 asserts that no recipient was ever accepted or delivered.

**Existing companies.** The migration changes column defaults only. Policy and member rows that already exist keep their stored values, because an admin may have chosen them. For existing companies to behave like new ones, an admin changes the defaults in Sending rules, with approval. This is listed in §8.

## 4. CSV report export (D-C5 = YES)

**Route.** `GET /api/company/:companyId/reports/export?type=campaigns|people|campaign&days=7|30|90|365&campaignId=<uuid>`. Implemented in `backend/src/company/report-export.ts`. No new dependencies.

| Type | Contents |
|---|---|
| `campaigns` | One row per delivery in the period: Campaign, Campaign ID, Campaign status, Owner, Sent by, Started (UTC), Delivery state, Recipients, Accepted, Delivered, Bounced, Complaints, Unsubscribed, Delivery rate (%), Open events (where tracked), Click events (where tracked) |
| `campaign` | The same columns for one campaign (all its deliveries) |
| `people` | Per person who sent: deliveries, recipients, delivered, bounced, complaints, unsubscribed, delivery rate |

**Who can export.** Server-side `requireCapability('reports.export')` plus the `company.reports` plan feature.

- Owner, Admin and Analyst export company-wide.
- A Campaign Manager exports only their own and assigned campaigns.
- Editors get 403.
- A campaign outside the caller's scope, or in another company, gives 404.

**Quality:**

- **No contact data and no email addresses.** No recipient address, domain or name appears. Members are shown by display name only ("Member without a name" if none is set), never by account email. Per-person rows are grouped by account, not by name. C12 scans the output.
- **Escaping.** Every field is quoted, and quotes are doubled. Commas and newlines stay inside the field. The `safeCell` formula guard prefixes `'` to values starting with `= + - @`, tab or CR (C12 uses a `=HYPERLINK(...)` campaign name; there is also a unit test).
- **Encoding.** UTF-8 with BOM, so spreadsheet apps detect it. CRLF line endings.
- **Dates.** ISO 8601 UTC. Empty values are empty fields. Rates have one decimal place.
- **Large data.** Deliveries are paged 200 at a time with an id cursor and streamed to the response. Recipient counts use `groupBy` per page, not row loads.
- **Headers.** `text/csv; charset=utf-8`, `Content-Disposition: attachment` with a dated filename, `Cache-Control: private, no-store`, `nosniff`.
- **Cross-site requests.** A download started by another website (`Sec-Fetch-Site` other than `same-origin`/`none`) is refused with 403 `CROSS_SITE_REFUSED` and is not recorded (C12).
- **Abuse limits.** 30 exports per person per hour. Days outside 7/30/90/365 fall back to 30. An unknown type gives 400 `EXPORT_TYPE_INVALID`. Unauthenticated requests get 401.
- **Audit.** `company.report.exported` with type, scope and period or campaign id. It appears in the activity feed ("… downloaded a campaign report as a CSV file."). Refused requests are not recorded as downloads.
- **Errors.** Authorization and validation run before any byte is sent. A failure mid-stream ends the response instead of sending a partial "success".
- **Screens.** The Reports page has "Download campaign report", "Download per-person report", and a CSV button per campaign row. They show "Preparing…" while busy, a success status ("Downloaded <file>.") and a plain error alert. They are hidden for Editors. (Playwright D-C5 test.)

**Not included, by decision:** PDF export, scheduled or emailed exports, and contact-level exports.

## 5. Migrations

| Migration | What | Rows changed | Reversible | Notes |
|---|---|---|---|---|
| `20261212120000_company_roles` | Company `EDITOR` memberships and pending invitations become `CAMPAIGN_MANAGER` | yes (company only) | forward-only | Unchanged from Phase C. Idempotent (C11). Reviewed marker |
| `20261213120000_company_independent_sending` (new) | Column defaults: `CompanySendingPolicy.defaultCanSend=true`, `defaultRequiresApproval=false`; `CompanyMemberSettings.canSend=true`, `requiresApproval=false`; `CompanyInvitationTerms.canSend=true`, `requiresApproval=false` | **none** | forward-only (set the old defaults back to undo) | `ALTER COLUMN … SET DEFAULT` only, one DO block, 5 s lock timeout, metadata-only and instant; idempotent |
| O2 | No migration. Transactions in code only | n/a | n/a | C9, C10 |

The isolated runner asserts 27 migrations and 93 tables. `migration-check` results are in the final report.

## 6. Staging checks added

See `staging-verification-execution-plan.md`:

- V18: Editor and Analyst;
- V19: contact privacy, Owner included;
- V20: CSV export;
- V21: Campaign Manager sends independently in an Owner + Campaign Manager company;
- V22: existing-company defaults unchanged.

## 7. Usability

See `phase-b-usability-test-plan.md` §"Phase C personas". It has six personas: Owner, Admin, Campaign Manager, Editor, Analyst, and an employee without a plan.

## 8. Deferred or open (separate from completed work)

| Item | Status |
|---|---|
| PDF export | DEFERRED BY DECISION |
| Scheduled or emailed reports | DEFERRED BY DECISION |
| Changing existing companies' stored policy to the new defaults | NEEDS OWNER/ADMIN ACTION per company (not automatic) |
| Ownership transfer | NOT OFFERED (D-C4) |
| Pause from company screens tested at the engine level only | KNOWN LIMITATION (unchanged) |
| Open/click columns depend on tracking being enabled | KNOWN LIMITATION, labelled "(where tracked)" |

## 9. Security review (independent, Opus, read-only)

No critical or high findings. Every finding was fixed and has a regression test:

| # | Finding | Fix | Test |
|---|---|---|---|
| M1 | Owner/Admin listing a sharing member's private recipient lists was not audited | `lists()` records `contact.private_viewed` with `lists: true` per member whose private lists are shown; activity says "looked at the shared recipient lists of …" | C4 |
| L1 | Auto-approve failed after saving the request when separation of duties is on | Auto-approve is skipped under separation of duties; the campaign waits for a second person | C5 |
| L2 | Another site could start an export by navigation (quota use, audit noise, file in Downloads; data not readable) | `Sec-Fetch-Site` check, 403 `CROSS_SITE_REFUSED`, not audited | C12 |
| I1 | Member email used when no display name | "Member without a name"; no email in any report | C12 |
| I2 | Per-person rows merged namesakes | Grouped by account id | C12 (people export) |
| I4 | Stale "Owner manages every member's contacts" comment in `company-rules.ts` | Comment corrected to Section 5 / D-C2 | n/a |

Checked and sound, according to the reviewer, with file references:

- no `contacts.companyWide` anywhere;
- shared views are read-only, and update and remove are own-only;
- every export query is scoped by `workspaceId`, with uniform 404s;
- the filename cannot be used for header injection;
- the auto-approve path needs the campaign owner, `canApprove` and no admin-approval requirement, and approves only the requested version;
- the engine re-checks the approver, suspension, entitlement, list access and quotas at dispatch;
- the migration changes defaults only.

Open info items, not fixed by design: deleted campaigns appear in reports (I3, same as the screen), and open/click counts are per campaign and repeat on each delivery row of that campaign (labelled "where tracked").

## 10. Test results (final)

| Check | Command | Result | Duration |
|---|---|---|---|
| Backend unit | `npm test` (backend) | **473/473** pass, 0 skipped | 49 s |
| Backend typecheck | `npx tsc --noEmit` | pass | — |
| Frontend typecheck | `npx tsc --noEmit` | pass | 18 s |
| `migration-check` | `node scripts/ops/migration-check.cjs` | pass; 27 migrations, 93 tables, no blocking risk (`20261213120000` defaults only) | 25 s |
| company-phase-c-postgres | `node scripts/run-webhook-recovery-isolated.cjs --suite company-phase-c-postgres` (PowerShell, `CAMPAIGNOS_QA_RUNNER_PORT=57432`) | **13/13** (12 subtests + parent) | 55 s |
| company-module-postgres | same runner, `--suite company-module-postgres` | **14/14** | 43 s |
| company-phase-b-postgres | `--suite company-phase-b-postgres` | **16/16** | 77 s |
| member-admin-postgres | `--suite member-admin-postgres` | **9/9** | 28 s |
| sending-controls-postgres | `--suite sending-controls-postgres` | **18/18** | 31 s |
| sender-authorization-postgres | `--suite sender-authorization-postgres` (alone) | **22/22** | 146 s |
| dispatch-activation-postgres | `--suite dispatch-activation-postgres` | **11/11** | 26 s |
| scheduled-dispatch-postgres | `--suite scheduled-dispatch-postgres` | **11/11** | 19 s |
| resend-campaign-postgres | `--suite resend-campaign-postgres` | **15/15** | 29 s |
| phase7c-review-postgres | `--suite phase7c-review-postgres` | **7/7** | 15 s |
| Next build | `npx next build` | pass | 92 s |
| Company Playwright | `npx playwright test -c playwright.company.config.ts` | **33/33** (31 + 2 new) | 46 s |

All runs were sequential, on 2026-12-09, on this computer (disposable PostgreSQL, mocked browser APIs). The suites from member-admin down to phase7c-review ran before the security-review fixes. Those fixes touch only company code: list-view audit, auto-approve under separation of duties, and export. The company suites, unit tests, build and Playwright ran again after the fixes.

**Not run:** the other runner suites (domain-*, failed-domain-reconciliation, managed-webhook-recovery), which do not touch the changed code; `sending-integration`; and GitHub CI (nothing pushed). CI already runs the whole runner list (`ci.yml` "API integration suites"), so it picks up company-phase-c-postgres and migration 27 with no workflow change.

**Failures found and how they were fixed (code, not assertions, unless the rule changed):**
- old Phase C assertions for Owner company-wide contacts were replaced with D-C2 assertions;
- old default assertions (`defaultCanSend=false`) were updated to the D-C3 decision;
- three tests that depended on the old defaults now set their settings explicitly (module A5 collaborator, Phase B B9 admin re-approval, C5 approval-required path);
- the C8 "non-member" check now expects the same 403 as an unshared member, so membership is not revealed;
- C12 test bugs: rows are matched by campaign id (not job id), the rate is formatted `50.0`, and a live Editor is used (C9 removes the original one);
- the send tests needed the platform-approval precondition, and its refusal is now asserted;
- security findings M1, L1, L2, I1 and I2 were fixed in code.

## 11. Final local audit (2026-12-10)

**Repository.** Branch `company/phase-a`, HEAD `ee0678d`, linear `bd18f8a → 5f53265 → 00f16dd → ee0678d` on top of the last pushed `879a710`. Nothing is staged and nothing was committed or pushed. The only generated file in the diff is `frontend/tsconfig.tsbuildinfo` (never commit). `docs/phase-6/` and `docs/phase-8/` are untracked and unrelated (left alone).

**Migrations:**
- The timestamps (12 and 13 December) are intentional sequence slots and must not be renamed. The reasons are in `phase-c-staging-execution-package.md` §6.
- No duplicate timestamps. Both sort after `20261211120000`, the last migration in staging; `main` ends at `20261206120000`.
- Prisma and `migration-check` both order migrations by name.
- New test **C13** proves the defaults migration changes exactly the six column defaults and no stored row. It leaves the global suspension and separation of duties alone, is idempotent, and new companies get the new defaults.
- C11 already covers the roles migration (company-only, idempotent).

**Changes made during the audit:**
- **Auto-approve race:** if a concurrent edit wins, the request stays saved and waiting, with no error after the fact (`campaigns.service.ts`).
- **Sharing text:** it now names the owner and admins. "Sharing off" no longer says "only you can send to your lists", which contradicted the Owner's Section 5 dispatch right.
- **Security documentation:** the matrix in `05-security-and-permissions.md` was corrected.
- **Migration documentation:** `03-data-architecture.md` now gives the new defaults, and the migration plan has a Phase C note.
- **Staging and usability documents:** V23 (campaign deletion) and the staging execution package were added. Each usability persona now lists the observations to collect and the critical issues to watch.

**Results on the final code (run one at a time):**

| Suite | Command | Result | Duration |
|---|---|---|---|
| Full runner list, first 13 suites | `node scripts/run-webhook-recovery-isolated.cjs` (PowerShell, port 57432) | all passed: managed-webhook-recovery 27/27, domain-onboarding 26/26, domain-setup 12/12, resend-campaign 15/15, dispatch-activation 11/11, scheduled-dispatch 11/11, sender-authorization 22/22, member-admin 9/9, auth-integration 11/11, sending-controls 18/18, domain-authentication 8/8 | 34 min in total |
| failed-domain-reconciliation (full run) | same | **ETIMEDOUT**, no test started. It hung in its blocking `migrate deploy` during severe disk stalls (Postgres checkpoint write 1711 s). The runner stops at the first failure | 26 min |
| failed-domain-reconciliation (alone) | `--suite failed-domain-reconciliation-postgres` | **14/14** | 12 s |
| phase7c-review | `--suite phase7c-review-postgres` | 7/7 | 18 s |
| campaign-integration | `--suite campaign-integration` | 10/10 | 30 s |
| sending-integration (in sequence) | `--suite sending-integration` | **13/17**: one HTTP 500 at test 4, then 3 dependent failures; no database error logged; last test 634 s | 695 s |
| sending-integration (alone, no other load) | same | **17/17** | 780 s |
| company-module | `--suite company-module-postgres` | 14/14 | 47 s |
| company-phase-b | `--suite company-phase-b-postgres` | 16/16 | 67 s |
| company-phase-c | `--suite company-phase-c-postgres` | **14/14** (13 subtests including C13, plus the parent) | 55 s |
| Backend unit | `npm test` | 473/473, 0 skipped | 67 s |
| Frontend typecheck | `npx tsc --noEmit` | pass | — |
| Next build | `npx next build` | pass | 111 s |
| Company Playwright | `npx playwright test -c playwright.company.config.ts` | 33/33 | 53 s |
| migration-check | `node scripts/ops/migration-check.cjs` | pass: deploy, status, count 27, no drift, nothing blocking, 93 tables | 43 s |

**How to read these results:**
- The 13 suites at the top of the table ran before the last two source edits (the auto-approve conflict handling and the copy). Both edits are company-only code. Everything from failed-domain-reconciliation down ran after the final rebuild.
- The two failures did not reproduce in isolation, and neither suite reaches code changed in Phase C: they use personal workspaces and managed-domain code. I classify them as **environment limitations (machine load), not defects**, but say so with that caveat. sending-integration had one earlier transient P1001 as well (Phase B notes).
- Every suite in the runner list now has a passing run on the final company code. No single uninterrupted full-list run has passed on this machine tonight. GitHub CI, which runs the whole list, would provide that once a push is approved.

## 12. Production-readiness mission (2026-12-13)

See `production-readiness-report.md` (sections A–U). Summary:
- **Whole-module security review:** no Critical findings.
- **Fixed, with tests:**
  - M1: the Owner sends a member's private-list campaign only as the member saved it (C14).
  - M3: Editors cannot change the sender name or reply-to (C6).
  - L1: reconnect shares the domain-add guard (company-module).
  - L3: a missing settings row follows the company policy (C15).
  - Session expiry shows a sign-in link (Playwright).
  - Export scale test: 10,000 rows, 451 queries.
- **Open at the time:** H1 (member removal moved unshared contacts to the admin), which needed D-C6, and M2, which needs D-C7. H1 is now fixed; see §13.
- **Results:**
  - company-module 14/14, company-phase-b 16/16, company-phase-c 16/16;
  - unit 474/474;
  - Playwright company 34/34; tsc and next build pass;
  - full runner: the first 15 suites passed in one pass (242 tests).

## 13. D-C6 = Option A: contacts of a removed member (2026-12-13)

**Owner decision:**
- Shared contacts move under the existing sharing rules.
- Private contacts stay locked when an employee is removed. Neither the Owner nor an Admin gains access, and nothing is deleted.
- The Owner may release them to a designated successor in a separate, audited operation.
- M2 was a separate decision (D-C7); it was decided and implemented later the same day (§14).

**Implementation** (`contact-lists.ts`, `employees.service.ts`, `member-admin.ts` `prepare` hook, `contacts.service.ts`, `campaigns.service.ts`, `insights.service.ts`, `company.controller.ts`, migration `20261214120000_company_contact_locks`, `frontend/components/company/employees.tsx`):
- **Which path:** shared or not is read under the members lock, before the membership (and with it the settings row) is deleted. `setSharing` takes the same lock.
- **Not sharing:** contacts and lists are keyed to a new lock id; lists lose their owner. Campaigns move to the successor. Campaigns on locked lists are stopped (`CONTACTS_LOCKED`), and finished campaigns keep their status.
- **Release:** Owner only, re-checked inside the transaction. The receiver must be an active Owner, Admin or Campaign Manager of the same company. Confirmation is required, the lock row is locked during the release, and a repeat gets 409. Addresses the receiver already has stay locked and are counted; the Owner can now resolve them (D-C6-A, §14).
- **Records:** lock row, lock items and the audit events listed in `production-readiness-report.md` §G-1.
- **Second review (Opus):** its Medium (an import during removal) and four Lows were fixed; the remaining Lows and Info items are recorded in the report §F.

**Tests:**
- **C16:** removal by an Admin with the default successor; every access path for the Owner, Admins, the successor and Analysts; the engine; export; activity; a returning member; refused releases; cross-company; concurrent double release; records.
- **C17:** an import in flight during removal; finished campaigns; a removed member writes nothing.
- **Shared path:** company-module and company-phase-b. Those removal tests now have the leaver share first, so they still test the transfer they were written for.
- **Playwright:** two D-C6 tests.

**Results (final build):**
- company-phase-c 18/18, company-module 14/14, company-phase-b 16/16;
- unit 474/474;
- company Playwright 36/36;
- migration-check: 28 migrations, no drift, 95 tables;
- full runner: see `production-readiness-report.md` §I.

## 14. Final closure: D-C6-A to D-C6-D and D-C7 (2026-12-13)

| Decision | Final behaviour | Tests |
|---|---|---|
| D-C6-A duplicates | Owner-only `POST /company/:c/contact-locks/:id/resolve-duplicates`, after a release, with `confirm: true`, once per lock. Originals the receiver no longer has move (within the limit). For the rest the receiver's contact is kept and takes the stricter of unsubscribed/bounced/complained (with a consent event), the do-not-email flag and the receiver's manual-list memberships; the original stays locked. Audited as `company.contacts.lock_duplicates_resolved` with counts only | C18; Playwright |
| D-C6-B limits | The receiver's contact limit (Owner/Admin: the company cap; others: the per-person limit) is checked inside the transaction before any write, on release, resolve and the shared transfer. Refused whole with 409 | C18 (refusal, two concurrent releases, shared path) |
| D-C6-C admin shared lists | Locked with the contacts. Other people's campaigns using them go back to Draft with a plain notice; nothing else is cancelled | C18 |
| D-C6-D successors | Owner, Admin, Campaign Manager only, on both paths; checked again in the transaction | C18; UI filter |
| D-C7 do-not-email | Counts for Owner/Admin; addresses in own scope only; Editors and Analysts counts only and cannot add; out-of-scope remove answers 404 like an unknown address; enforcement unchanged and company-wide | C19; company-module and phase-b DNE tests |

Also fixed from the five-role audit: F1/F2 (sender/reply-to redirect), F4, F6, F7, F8. Migration `20261215120000_company_privacy_closure` adds nullable columns only. Results and commands: `production-readiness-report.md` §I; release steps: `release-package.md`.

