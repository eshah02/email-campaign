# Company Campaign Sending: Staging Verification Execution Plan (V1–V17)

**Status:** BLOCKED — REQUIRES APPROVAL. Prepared 2026-12-09. No staging change has been made for this plan. It turns the V-list in [phase-b-migration-and-staging-plan.md](phase-b-migration-and-staging-plan.md) §4 into executable records, and keeps the step order of [staging-readiness-report.md](staging-readiness-report.md) §9.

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
| S-i | Second encrypted backup and restore test, after test data exists | Staging database (read) and a local disposable cluster | Restore rehearsal with real schema and data | n/a |

**Caveat (security review L2):** the simulator blocks only the managed provider. SMTP relays and Gmail stay off through their own flags (S-d) and the sending hold. Addresses that staff confirm in staging stay *Ready*. Before any future step lifts the staging sending hold, reset those confirmations, or the addresses could send through an SMTP relay without proof of mailbox control.

Database settings involved: none beyond the data the seeding script and the tests create. No migration runs (25/25 are applied). Production is not touched at any step.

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
| V7 | V5 | Admin opens "everyone's contacts"; tries to edit; tries to choose Employee A's private list on a campaign | Read-only view; list choice refused with `LIST_NOT_VISIBLE` and plain copy | | | NOT RUN |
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
| V17 | After all of the above | Re-run `staging-env-check` and the isolation checks (readiness §3.6); read production deployment, variables and holds | SAFE; production unchanged | | | NOT RUN |

## 3. Approval wording

1. "Confirmed: staging source branch is `<branch>`; automatic deploys are `<on/off>`; PR environments are off; the staging frontend is `<url or none>`." (S-a, B4, B5, B7)
2. "Approved: S-b deploy current head `<sha>` of `company/phase-a` to staging only." *(optional)*
3. "Approved: S-c to S-e in staging only." (Readiness approval 1)
4. "Approved: S-f for these addresses: … ; S-g with the moderator ids." (Readiness approvals 7, 10)
5. "Approved: S-h and S-i; then run V1–V17." (Readiness approvals 7, 8, 5)

Each FAIL becomes a defect with a fix, a regression test and a re-run of the affected V-tests.
