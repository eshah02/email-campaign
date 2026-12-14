# Company Campaign Sending: Staging Verification Execution Plan (V1–V23)

**Status:** BLOCKED — REQUIRES APPROVAL. Prepared 2026-12-09; updated for the Phase C finalization (D-C2 = NO, D-C3 = YES, D-C5 = YES; V7 corrected, V18–V22 added, migrations S-j). No staging change has been made for this plan. It turns the V-list in [phase-b-migration-and-staging-plan.md](phase-b-migration-and-staging-plan.md) §4 into executable records, and keeps the step order of [staging-readiness-report.md](staging-readiness-report.md) §9.

## 0. Where staging stands (evidence)

| Item | State | Evidence |
|---|---|---|
| Staging backend | Commit `599ab2e` deployed (deployment `674d7a46`), health 200 | Readiness report, 2026-12-08 update |
| Migrations | 25/25 applied, 93 tables | Same |
| Backups | Before and after migration, both restore-verified | Same, §4a |
| `staging-env-check` | SAFE 29/29 | Same |
| Company module | **Off** | Same |
| Staging frontend (D3/B5) and public API domain (B4) | **Not confirmed** in any document | Needs your confirmation |
| Railway PR environments off (B7) | **Not confirmed** in any document | Needs your confirmation |
| Staging source branch / automatic deploys (D2) | **Not confirmed.** If staging follows `company/phase-a` with automatic deploys, every push redeploys staging. | Needs your confirmation. This is why commits `e23026c` and `79a9d6e` are still unpushed. |
| Branch head vs staging | Local head is 5 commits past `599ab2e`: backup tooling (3), O3 import feedback (1), CI (1) | `git log 599ab2e..HEAD` |

## 1. Staging changes required (each needs your approval, in this order)

| # | Change | Where | Expected effect | Rollback |
|---|---|---|---|---|
| S-a | Confirm D2: staging source branch and whether automatic deploys are on | Railway dashboard (read-only) | Tells us whether pushing is a deploy | None (read-only) |
| S-b | *(optional)* Deploy the current head to staging so V5 shows the O3 import message | Railway, staging service only | Staging runs the new head; no new migrations (still 25) | Redeploy `599ab2e` |
| S-c | Set `STAGING_PROVIDER_SIMULATOR=true`, `ENABLE_MANAGED_SENDING_ONBOARDING=true`, `ENABLE_RESEND_CAMPAIGNS=true`; staging-only `SMTP_CREDENTIAL_KEYS` and `SMTP_ACTIVE_KEY_ID` | Staging variables | Domains can reach *Connected* through the simulator. The simulator refuses every email (403, no retry). No provider key is present. | Unset the three flags (back to `false`/absent) |
| S-d | Keep `CAMPAIGN_SENDING_SUSPENDED=true`; keep `ENABLE_CAMPAIGN_SENDING`, `ENABLE_SMTP_VERIFICATION`, `ENABLE_ENGAGEMENT_TRACKING`, `ENABLE_POSTMASTER`, `GOOGLE_GMAIL_SENDING_ENABLED` at `false` | Staging variables | No change (assertion) | n/a |
| S-e | Run `staging-env-check` | Read-only | Must report SAFE before continuing | n/a |
| S-f | Run `staging-seed-accounts.cjs`: dry run, then the real run, for the agreed test addresses | Staging database only | Verified test accounts; passwords written to a file outside the repository, then moved to the password manager | Delete the seeded users (all audited); the script never changes existing accounts |
| S-g | Set `PLATFORM_ADMIN_USER_IDS` to the moderator user ids | Staging variables | Moderators can grant early access and use staff confirmation | Unset |
| S-h | Smoke test with the module off (plan S6), then set `COMPANY_MODULE_ENABLED=true` | Staging variables | Company tab works in staging | Unset (V14 tests this path) |
| S-j | Encrypted backup, then `prisma migrate deploy` in staging for the four Phase C migrations `20261212120000_company_roles` (company `EDITOR` → `CAMPAIGN_MANAGER`), `20261213120000_company_independent_sending` (column defaults only), `20261214120000_company_contact_locks` (two new empty tables, D-C6) and `20261215120000_company_privacy_closure` (nullable columns only, D-C6-A and D-C7); then `migrate status` (29/29) and `staging-env-check` | Staging database | Five roles available; new companies default to independent Campaign Managers; existing rows unchanged except the role rename | Restore the pre-migration backup (both are forward-only) |
| S-i | Second encrypted backup and restore test, after test data exists | Staging database (read) and a local disposable cluster | Restore rehearsal with real schema and data | n/a |

**Caveat (security review L2):** the simulator blocks only the managed provider. SMTP relays and Gmail stay off through their own flags (S-d) and the sending hold. Addresses that staff confirm in staging stay *Ready*. Before any future step lifts the staging sending hold, reset those confirmations, or the addresses could send through an SMTP relay without proof of mailbox control.

Database settings involved: none beyond the data the seeding script and the tests create, plus the four Phase C migrations in S-j (25/25 applied today; 29/29 after S-j). S-j must happen together with deploying the Phase C code (the role rename must run before anyone is given the new Editor role). Production is not touched at any step.

## 2. Test records

Status values: NOT RUN · PASS · FAIL · BLOCKED. "Actual" and "Evidence" are filled in only from what is observed in staging, never from local runs.

Common preconditions for V1–V16: S-a to S-h done; accounts **Owner** (company creator), **Admin**, **Employee A**, **Employee B**, **Staff** (in `PLATFORM_ADMIN_USER_IDS`); a test domain on a subdomain the owner controls; controlled test recipient addresses only.

| ID | Preconditions | Steps | Expected result | Actual | Evidence | Status |
|---|---|---|---|---|---|---|
| V1 | Owner has created company "QA Co" (draft, locked) | Staff grants early access to QA Co for 30 days with a reason | Company tabs unlock for Owner; the grant appears in the company audit log and the platform audit log | | | NOT RUN |
| V2 | V1; S-c | Owner adds the test domain; publishes the ownership TXT, DMARC and the two simulator records at the DNS host; presses "Check now" | Statuses move *Waiting for DNS → Connected*; no provider call; no email; plain explanation at each step | | | NOT RUN |
| V3 | V2 | Owner creates shared `sales@` (with reason) and personal `employee-a@`; Staff confirms both (V16 path) or the mailbox confirms; Owner gives `sales@` to Employee A | Employee A sees `sales@` as usable; Employee B does not | | | NOT RUN |
| V4 | V1 | Owner invites Employee A (can schedule, needs approval, daily limit 50, `sales@`); Employee A accepts | Employee A's permissions and limits match the invitation; lands on My Dashboard with `sales@` | | | NOT RUN |
| V5 | V4 | Employee A adds one contact with agreement; imports `customers-messy.csv` (BOM, quotes, duplicates) and `market-signups.xlsx` from `usability-testing/test-data/` | Counts and per-row skipped reasons match the files; agreement source recorded; during import the "Importing N people…" message shows (only if S-b deployed) | | | NOT RUN |
| V6 | V5; Employee B invited and joined | Employee B opens Contacts, Lists, Campaigns; requests Employee A's contact, list and campaign ids directly | Not listed; direct ids return 404 | | | NOT RUN |
| V7 | V5; Employee A not sharing | **Owner and Admin** each open Contacts → everyone, search for A's contact, call `/contacts?owner=<A>`, try to edit A's contact id, open Lists and the campaign recipient picker | D-C2: nothing of A's is shown to either (403 `PRIVATE_CONTACTS_NOT_SHARED`, 404 on edit, A's list absent from Lists and picker); no `private_viewed` audit entry | | | NOT RUN |
| V7a | V5 | With sharing off: Admin views and tries to send to A's private list; A turns sharing on; repeat; A turns it off | Off by default: no view, no send. On: allowed. Off again: refused again, including for an already-approved campaign | | | NOT RUN |
| V8 | V5 | Employee A adds an address to do-not-email; Admin views and removes a manual entry; Admin tries to remove an unsubscribe entry | Manual entry removed; unsubscribe refused with `SUPPRESSION_PERMANENT` | | | NOT RUN |
| V9 | V3–V5 | Employee A writes a campaign to own list from `sales@`, requests approval; Admin approves; Employee A presses Send | Send refused with the platform hold message; `CampaignSendJob` count unchanged | | | NOT RUN |
| V10 | Admin shares a list | Owner demotes Admin to Employee | The list becomes private | | | NOT RUN |
| V11 | Employee B has contacts, a list and an approved campaign | Owner removes Employee B, reassigning to Employee A | Contacts and lists move; moved lists private and renamed if the name is taken; the approved campaign goes back to draft with the explanation; audit records present | | | NOT RUN |
| V11a | V4, Employee B | Both employees create a private list "Spring"; Admin tries to share a list whose name another shared list uses | Both private lists allowed; sharing refused with plain message | | | NOT RUN |
| V12 | Owner turns on "require an authenticator" | A member without an authenticator opens company screens and calls `/api/company/<ID-in-upper-case-or-%-encoded>/…` | Refused everywhere, including encoded ids | | | NOT RUN |
| V13 | V5 | Open Contacts and Lists at 390 px width | No sideways scrolling; tables scroll in their own box | | | NOT RUN |
| V14 | V9 | Unset `COMPANY_MODULE_ENABLED` (approval), reload; try a company dispatch | Company routes say the module is unavailable; engine refuses company dispatch; legacy screens unchanged; then set it back | | | NOT RUN |
| V15 | V9 | Employee A schedules a campaign for tomorrow | Saved with the "sending is paused" explanation; no error; no delivery job | | | NOT RUN |
| V16 | S-g | Staff confirms a shared and a personal address with a reason; then with `COMPANY_STAFF_SENDER_CONFIRMATION` unset (approval), retries | Both *Ready*, no email, entries in company activity and platform audit; refused when the variable is unset | | | NOT RUN |
| V18 | S-j; Owner invites **Editor E** (role Editor) and **Analyst N** (role Analyst) | E: open Campaigns, create a draft, write content, try to choose recipients or sender, try Send; open Contacts and Lists. N: open Campaigns, Reports, try to create a campaign, try any contact route | E edits content only; no recipient/sender fields or send buttons; contact screens explain the role; N reads only; every write refused with plain copy (`COMPANY_ROLE_NOT_ALLOWED`) | | | NOT RUN |
| V19 | V5; V7 done | A turns sharing on; Owner and Admin open A's contacts, try to edit; A turns sharing off; Owner and Admin retry | While shared: read-only view for both, edit refused, each look listed in the activity feed ("… looked at the shared contacts of A."). After revoke: refused on the next request | | | NOT RUN |
| V20 | S-j; at least one delivery job exists in QA Co (staging test data only; no real send) | Owner, Admin, Analyst: Reports → "Download campaign report", "Download per-person report", one campaign CSV. Campaign Manager: same. Editor: open Reports. Open each file in a spreadsheet app | Files download as `company-report-<type>-<date>.csv`; columns as documented; no recipient email or domain anywhere; a campaign named `=1+1` shows as text; Campaign Manager's file has only own/assigned campaigns; Editor sees no download buttons and `/reports/export` returns 403; each download appears in the activity feed | | | NOT RUN |
| V21 | S-j; a **new** company "Solo QA" with only its Owner and **Campaign Manager C** (invited with default settings); Staff grants early access and platform approval; Owner connects a test domain (simulator) and gives C a confirmed address | C adds one controlled test contact, creates a list, writes a campaign, previews, presses **Get ready to send**, schedules for tomorrow, unschedules, presses Send | C's settings show "can send, no approval" without anyone changing them; "Get ready" approves at once (no admin step); schedule saved; **Send is refused by the sending hold** (`CAMPAIGN_SENDING_SUSPENDED=true`, plain "sending is paused" message, no job); no role or approval refusal at any step | | | NOT RUN |
| V22 | S-j; QA Co existed before S-j | Admin opens Sending rules and People for Employee A | Stored values unchanged by the migration (still the values set in V4); Admin can change them; a newly invited Campaign Manager gets the company's stored defaults | | | NOT RUN |
| V23 | V21 | Campaign Manager C deletes a never-sent draft; tries to delete the V21 campaign; Analyst N tries to delete any campaign | Draft gone from every screen with an activity entry; the attempted campaign is refused with a plain message; no delete for the Analyst (API 403). No real sending | | | NOT RUN |
| V-M1 | V21 | Campaign Manager C saves a campaign to their own private list (not sharing); the Owner edits its message, approves and tries to send; then C saves it again and the Owner sends to the capture path only | First attempt refused with "was last saved by someone else" (engine code `COMPANY_PRIVATE_SEND_EDITED`); after C re-saves, readiness clears. No real sending | | | NOT RUN |
| V-M3 | V21 | Editor E, as a collaborator, tries to change the sender name and the reply-to of C's campaign; then saves content only | Both refused (API 403 `COMPANY_ROLE_NOT_ALLOWED`); content save works | | | NOT RUN |
| V-D6a | V21 | Campaign Manager L (not sharing) has contacts, a list, an approved scheduled campaign on it; an Admin removes L (default successor) | Response shows contacts locked; Admin, Owner and the successor see none of L's contacts or the list on any screen or export; the scheduled campaign is back in Draft without a list; the Locked contacts panel shows counts only; activity says the contacts were locked. No real sending | | | NOT RUN |
| V-D6b | V-D6a | Admin tries to release; Owner releases without the confirmation box, then to an Analyst, then properly to a Campaign Manager; then tries again | Admin sees no Release button (API 403); the first two are refused with plain messages; the proper release moves the contacts to that Campaign Manager only; the repeat is refused (already released); one release record in activity | | | NOT RUN |
| V-D6c | V-D6a | Re-invite L; L signs in | L sees none of the locked contacts or lists | | | NOT RUN |
| V-D6d | V-D6b, with 2 of L's addresses already in the receiver's contacts (one of them unsubscribed in L's copy) | Owner opens Locked contacts and resolves duplicates, first without the confirmation box, then properly; then tries again; Admin tries | Refused without confirmation; the resolve keeps the receiver's own names, marks the receiver's copy unsubscribed, and leaves the originals locked; repeat refused; Admin sees no button (API 403); activity shows counts only | | | NOT RUN |
| V-D6e | V21; Campaign Manager R with a per-person contact limit just above their current count | Owner releases a lock larger than R's remaining room to R | Refused with "would go over the contact limit"; nothing moved; release to an Admin works | | | NOT RUN |
| V-D6f | V18 | Admin removes a member and tries to pick Editor E or Analyst N as the receiver (screen and API) | Not offered on screen; API 400 `REASSIGN_ROLE_INVALID`; remove dialog shows counts only (contacts, lists, campaigns, whether shared) | | | NOT RUN |
| V-D6g | V21; an Admin A2 (not sharing contacts) has a company-shared list used by C's draft campaign | Owner removes A2 | C's campaign is back in Draft with the plain "list was locked" explanation; C's other campaigns are untouched; the list is not offered to C | | | NOT RUN |
| V-D7a | V21; C (not sharing) has a contact who unsubscribes through the capture path (no real send) | Owner and Admin open Do-not-email | They see the total and counts by reason, not the address; searching for it finds nothing; C sees it | | | NOT RUN |
| V-D7b | V18 | Editor E and Analyst N open Do-not-email and try to add an address (screen and API) | Counts only; add refused (API 403) | | | NOT RUN |
| V-D7c | V-D7a, V-D6c | Remove C, re-invite C, release C's lock to the Owner; then try to prepare a campaign to the unsubscribed address | The address stays blocked at every step (`DO_NOT_EMAIL`); never sent to | | | NOT RUN |
| V-F1 | V21 | Owner and Admin try to change the sender or reply-to of C's campaign on C's private list; then change only the content | Sender and reply-to refused (API 403 `COMPANY_SENDER_OWNER_ONLY`, select disabled with explanation); content change works | | | NOT RUN |
| V17 | After all of the above (run last, after V18–V23) | Re-run `staging-env-check` and the isolation checks (readiness §3.6); read production deployment, variables and holds | SAFE; production unchanged | | | NOT RUN |

### Accounts and cleanup for V18–V23

Full execution package (backup, deploy, migration order, post-migration checks, rollback, evidence, per-check cleanup, approval vs technical sending authorization): [phase-c-staging-execution-package.md](phase-c-staging-execution-package.md). **Real sending is prohibited in every check; every send attempt must end in the sending-hold refusal with no delivery job.**

- **Accounts:** QA Co Owner, Admin, Employee A (from V4), Editor E, Analyst N (new seeded accounts, S-f), Solo QA Owner and Campaign Manager C (new seeded accounts), Staff. Controlled test recipient addresses only.
- **Evidence:** screenshots of each screen; downloaded CSV files (kept outside the repository); activity-feed and audit-log entries; `CampaignSendJob` counts before and after V21 (must be unchanged).
- **Cleanup:** stop sharing for Employee A; delete the V20 CSV files after review; remove Editor E, Analyst N and Campaign Manager C from their companies; leave Solo QA locked (revoke the grant). Platform approval of Solo QA is revoked by Staff. No suspension is lifted at any point.

## 3. Approval wording

1. "Confirmed: staging source branch is `<branch>`; automatic deploys are `<on/off>`; PR environments are off; the staging frontend is `<url or none>`." (S-a, B4, B5, B7)
2. "Approved: S-b deploy current head `<sha>` of `company/phase-a` to staging only." *(optional)*
3. "Approved: S-c to S-e in staging only." (Readiness approval 1)
4. "Approved: S-f for these addresses: … ; S-g with the moderator ids." (Readiness approvals 7, 10)
5. "Approved: S-j (backup, then the four Phase C migrations in staging)."
6. "Approved: S-h and S-i; then run V1–V16 and V18–V23, then V17." (Readiness approvals 7, 8, 5)

Each FAIL becomes a defect with a fix, a regression test and a re-run of the affected V-tests.
