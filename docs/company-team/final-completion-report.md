# Company & Team Campaign Sending: final completion report

Date: 2026-12-09. Branch `company/phase-a` (worktree `.tmp/phase-5`), draft PR #11.
Starting point of this work: `6b31d2e` (Phase B rev 6). All commits listed in §9 were pushed to `company/phase-a` on 2026-12-09 with your approval. None has been merged or deployed.

## Phase C update (2026-12-09, local only, not pushed)

Phase C, with its finalization, is **development complete and verified locally**. It delivers:

- five company roles and one backend permission matrix;
- Owner protection;
- O2 (member removal and campaign creation each run in one transaction);
- two migrations: the role rename, and the D-C3 column defaults;
- a two-area menu, role-aware screens and campaign delete;
- the owner's final decisions:
  - **D-C2 = NO.** Nobody, not even the Owner, sees members' contacts unless they share. Shared access is read-only and audited.
  - **D-C3 = YES.** Campaign Managers send on their own by default, and every safety control stays on.
  - **D-C5 = YES.** CSV report export, with no contact data.

Details are in **`phase-c-finalization.md`** (permissions, privacy, sending policy, export, migrations, security review, tests) and **`phase-c-report.md`**.

**Updates to the sections below:**

- §3: report export is now COMPLETE — VERIFIED LOCALLY (no longer deferred).
- §4 backend and database: 100% built and verified locally. Staging is unchanged at 23%; usability is 0%.
- §10: unit tests 473/473; phase-c 13/13; module 14/14; phase-b 16/16; member-admin 9/9; sender-authorization 22/22; sending-controls 18/18; dispatch-activation 11/11; scheduled-dispatch 11/11; resend-campaign 15/15; phase7c-review 7/7; migration-check passes (27 migrations, 93 tables).
- §12: company Playwright 33/33.
- §14: the independent security review found no critical or high issues. M1, L1, L2, I1 and I2 are fixed, with tests.
- §20 approvals: push; staging deploy; S-j (both Phase C migrations in staging); V1–V22 in staging; usability sessions (six personas). For existing companies to get the new sending defaults, each needs an admin change (the migration does not rewrite stored rows).

**Final local audit, 2026-12-10.** See `phase-c-finalization.md` §11 and `phase-c-staging-execution-package.md`.
- All 18 runner suites have a passing run on the final code: company-phase-c 14/14 with the new C13 migration test, unit 473/473 and Playwright 33/33.
- failed-domain-reconciliation timed out once and sending-integration failed 4/17 once, both under machine load. Both passed alone (14/14 and 17/17). Neither touches the code Phase C changed.
- Staging is unchanged (not started) and usability is 0%.

**Production verdict is unchanged: NOT READY.** No staging verification and no usability session has happened. Nothing has been pushed.

## How to read the statuses

| Status | Meaning in this report |
|---|---|
| COMPLETE | Built, and no test applies (for example a document). |
| COMPLETE — VERIFIED LOCALLY | Built and passing automated tests on this computer: unit tests, the disposable PostgreSQL suites, or Playwright against a production build with a mocked API. |
| COMPLETE — VERIFIED IN STAGING | Exercised on the staging service. **Nothing in the company workflows has this status yet.** |
| IN PROGRESS | Partly built. |
| BLOCKED — REQUIRES APPROVAL | Ready to start or run, but needs an owner decision first. |
| DEFERRED BY DECISION | Out of scope by an earlier owner decision. |
| NOT STARTED | Not begun. |
| FAILED | A check that ran and did not pass. |

"Simulated" means the staging provider simulator or a mocked API, never a real provider. **No real email has been sent at any point.** `CAMPAIGN_SENDING_SUSPENDED=true`, the database kill switch and the staging simulator were not touched.

---

## 1. Executive summary

The company module is fully built for every requirement in scope and passes its automated tests on this computer. This work closed the remaining in-scope gaps:

- campaign preview;
- an audit-log date filter;
- import progress text (O3);
- one security fix (M1: an admin's resume could get around the contact-sharing rule);
- a clearer contact-sharing consent text (M2);
- two staging-tool hardening fixes (L2, L3);
- regression tests for seven workflows that had none;
- CI now runs the company screen tests.

**Production verdict: NOT READY.** The product is not broken. What is missing is evidence beyond this computer:

- none of the 17 staging verification records (V1–V17) has been run;
- no usability session has been held;
- O2 (removing a member in one transaction) is waiting for your Phase C authorisation.

None of these can be done without approvals that are listed in §20.

## 2. Initial implementation status (audit at `6b31d2e`, start of this work)

| Area | Built | Tested locally | Verified in staging |
|---|---|---|---|
| Overall | ~90% | ~85% | ~15% |
| Backend | ~92% | ~90% | 0% (deployed, module off) |
| Frontend (22 screens) | ~90% | ~90% | 0% |
| Database and architecture | ~92% | ~92% | ~70% (25/25 migrations applied, backups restore-verified) |
| Permissions | ~95% | ~95% | 0% |
| Campaign sending workflow | ~90% | ~85% | 0% |

Known gaps at the start:

- **O2:** removal plus reassignment, and campaign creation, are each two separate writes.
- **O3:** no feedback during long imports.
- **Preview:** there was no campaign preview.
- **Audit filter:** the audit log could not be filtered by date.
- **Untested workflows:** double approval, editing after approval, cancel, a failed domain, and an expired invitation had no automated tests.
- **CI:** the company Playwright suite did not run in CI.

**Correction to the first audit.** The audit described staging checklist "steps 1–14" as done. That overstated it. Only these have evidence:

- the deploy of `599ab2e` (deployment `674d7a46`);
- 25/25 migrations;
- backups that were restore-verified;
- `staging-env-check` reporting SAFE;
- the module being off.

B4, B5 and B7, and the staging deploy mode (D2: whether staging deploys automatically from this branch), are **unconfirmed**.

## 3. Final implementation status

| Area | Status |
|---|---|
| Company workspace, roles, switcher, entitlement gating | COMPLETE — VERIFIED LOCALLY |
| Domains and DNS wizard (managed provider) | COMPLETE — VERIFIED LOCALLY (simulated provider) |
| Sender addresses and assignment | COMPLETE — VERIFIED LOCALLY |
| Invitations, permissions, suspend, remove | COMPLETE — VERIFIED LOCALLY; O2 robustness change BLOCKED — REQUIRES APPROVAL |
| Contacts, imports, lists, sharing (R-14) | COMPLETE — VERIFIED LOCALLY |
| Campaigns, preview, approvals, engine rules | COMPLETE — VERIFIED LOCALLY |
| Limits, do-not-email list | COMPLETE — VERIFIED LOCALLY |
| Overview, reports, audit log (with date filter) | COMPLETE — VERIFIED LOCALLY |
| Report export | NOT STARTED: optional, not a requirement (§18) |
| Billing (Phase D), customer SMTP (OD-13), approval emails (U-5) | DEFERRED BY DECISION |
| Staging verification V1–V17 | BLOCKED — REQUIRES APPROVAL |
| Usability sessions | BLOCKED — REQUIRES APPROVAL (package ready; needs real participants) |

## 4. Completion percentages

**Method.** Each area has a fixed list of items, given below. Each item counts once.

- **"Built"** is the share of in-scope items that exist in code.
- **"Verified"** is the share whose required evidence exists at the level named.
- Items that are deferred by decision are left out of the base.
- Items that are blocked by approval stay in the base and count as not done.

| Area | Items in the base | Done | % | Notes |
|---|---|---|---|---|
| Backend development | 14 functional areas (workspace, entitlement, domains, addresses, invitations, permissions, removal, contacts, imports, lists, campaigns, approvals, insights, audit) plus O2 | 14 built, O2 blocked | **93%** (14/15) | Export is not in the base, because it is not a requirement |
| Frontend development | 22 screens, plus preview, the audit filter and import progress (25) | 25 | **100%** built and tested locally | Every screen has a mocked-API Playwright test |
| Database and architecture | 4 applied migrations, isolation rules, engine company rule, lock order, O2 single transaction (5) | 4 | **80%** | O2 is blocked. This work needed **no new migration**. |
| Permissions and security | 12 permission rules from `05-security`, plus findings M1, M2, L1, L2, L3 (17) | 16 fixed or verified; L1 documented as residual | **94%** | No Critical or High findings |
| Campaign sending | Creation, edit, preview, approval, re-approval after edit, schedule, send, pause, resume, cancel, engine refusals, quotas (12) | 12 built; 11 tested (pause from company routes is engine-tested only) | **100% built, 92% tested** | No real send ever made (holds on, by your rule) |
| Testing and CI | Unit, PostgreSQL company suites, Playwright company, Playwright in CI, CI run green on GitHub (5) | 5 | **100%** | The Vercel preview failure is configuration (O6), not a test |
| Staging verification | 5 infrastructure checks, plus V1–V17 (22) | 5 | **23%** | V1–V17 not run |
| Usability validation | Package, admin tasks, employee tasks, 5 sessions, findings fixed (5) | 3 | **60% prepared, 0% validated** | No session held; none fabricated |
| Operational readiness | Backups restore-verified, env-check, runbooks, kill switches, simulator, monitoring of company workflows in staging, rollback rehearsed (7) | 5 | **71%** | Monitoring and rollback rehearsal need staging access |
| **Overall project readiness** | Average of the nine areas above, using the verified figure for each (campaign sending 92%, usability 0%) | | **73%** | (93+100+80+94+92+100+23+0+71)/9 = 72.6%. Counting usability as "prepared" (60%) would give 79%, but preparation is not validation. |

## 5. Requirement-by-requirement status

| Requirement | Status | Evidence | Remaining |
|---|---|---|---|
| PR-1.1/1.2 Company workspace, roles, module tab, switcher | COMPLETE — VERIFIED LOCALLY | `company-module-postgres`; Playwright | V1 |
| PR-1.3–1.5 Entitlement, early-access grants, module switch | COMPLETE — VERIFIED LOCALLY | Unit and PostgreSQL tests | Turn the module on in staging (S-c), V1 |
| PR-7 Subscriptions and billing | DEFERRED BY DECISION (Phase D) | Roadmap | Phase D |
| PR-2 Domains, DNS checks, plain-language errors | COMPLETE — VERIFIED LOCALLY (simulated) | `company-domains`; B14; new B15 failed-domain check | V2 |
| Provider: customer SMTP / bring-your-own key | DEFERRED BY DECISION (OD-13) | | |
| PR-3 Sender addresses and assignment | COMPLETE — VERIFIED LOCALLY | `company-addresses` | V3, V16 |
| PR-4/W5/W8 Invitations and member management | COMPLETE — VERIFIED LOCALLY | `company-employees`; B9; **B15: expired invitation refused** | O2 (Phase C), V10 |
| A8/R-14 Contacts, imports, lists, sharing | COMPLETE — VERIFIED LOCALLY | B1–B10; 10,000-row load; O3 Playwright test | V5–V8 |
| PR-5/W6/W7 Campaigns and approvals | COMPLETE — VERIFIED LOCALLY | **B15: preview, double approval refused, edit after approval returns to draft, cancel**; Playwright | V3, V4, V9 |
| Campaign preview | COMPLETE — VERIFIED LOCALLY (new) | B15 API checks; Playwright sandbox test | V4 |
| Limits and do-not-email list | COMPLETE — VERIFIED LOCALLY | B5, B6 | V9, V15 |
| A6 Overview, reports, audit log | COMPLETE — VERIFIED LOCALLY | `company-insights`; **B15 date range**; Playwright date filter test | V11 |
| Report export | NOT STARTED: optional enhancement | Not in `02-requirements` | Owner decision (§18) |
| Approval email notifications | DEFERRED BY DECISION (U-5) | | |
| Feature flags, production refusals | COMPLETE — VERIFIED LOCALLY | env-check unit tests | |
| Individual (non-company) campaign sending preserved | COMPLETE — VERIFIED LOCALLY | Full PostgreSQL run, all non-company suites (§10) | |

## 6. All modified files (this work)

| File | Change |
|---|---|
| `backend/src/company/campaigns.service.ts` | `preview()`: renders the saved campaign with no contact, so no recipient data can appear; lists the personal fields that are left blank |
| `backend/src/company/company.controller.ts` | `GET company/:c/campaigns/:id/preview`, with the same visibility rules as opening the campaign |
| `backend/src/company/insights.service.ts` | Audit log: optional `from` (inclusive) and `to` (exclusive), strict ISO format, `from` must be before `to`; plain 400 otherwise |
| `backend/src/company/copy.ts` | Two plain-language date messages |
| `backend/src/sending/sending.service.ts` | **M1 fix:** an administrative resume of a company campaign is refused with `COMPANY_PRIVATE_CONTACTS_NOT_SHARED` when the list belongs to a member who has stopped sharing |
| `backend/src/sending/staging-provider-simulator.ts` | **L2:** comment corrected. The simulator covers the managed provider only, not SMTP relays or Gmail. |
| `backend/scripts/ops/staging-seed-accounts.cjs` | **L3:** `--target-file` now requires `--production-file`, so the production comparison can't be skipped |
| `backend/test/company-phase-b-postgres.cjs` | New test B15 (see §10) |
| `frontend/components/company/campaigns.tsx` | Preview panel: From, Subject, a note about blank personal fields, an "unsaved changes" note, and the email shown in a fully sandboxed frame |
| `frontend/components/company/insights.tsx` | Audit log From/To date pickers in local days, plus "Show all dates" |
| `frontend/components/company/contacts.tsx` | **O3:** import progress message (`aria-live`) and a busy button |
| `frontend/components/company/copy.ts` | Copy for the above, and the **M2** consent text |
| `frontend/app/company.css` | Preview styles |
| `frontend/test/company-module.spec.ts` | Tests for O3, preview and the audit date filter |
| `.github/workflows/ci.yml` | New step that runs the company Playwright suite (mocked API, no network) |
| `docs/company-team/usability-testing/tasks-admin.md`, `tasks-employee.md` | Tasks A10, A11, R1, R2, E6a, R3, R4 |

## 7. All new files

- `docs/company-team/phase-c-o2-plan.md`: the O2 design. It is a plan only.
- `docs/company-team/staging-verification-execution-plan.md`: changes S-a–S-i with rollback steps, and records V1–V17.
- `docs/company-team/final-completion-report.md`: this report.

## 8. All database changes

**None.** No migration was added, and the four applied company migrations and their checksums are unchanged. The audit date filter uses the existing `AuditEvent @@index([workspaceId, createdAt])`. Preview reads only.

O2, if you authorise it, needs **no** schema change either. It is a transaction-boundary change (see `phase-c-o2-plan.md`).

## 9. All commits and PRs

| Commit | Subject |
|---|---|
| `e23026c` | Company contacts (O3): say what is happening during long imports |
| `79a9d6e` | CI: run the company Campaign Sending Playwright suite |
| `3b2271b` | Company docs: Phase C (O2) plan, staging verification plan, more usability tasks |
| `2d2a7be` | Sending (M1): an admin resume respects a member's contact sharing |
| `00ac16e` | Company: campaign preview, audit-log date filter, clearer sharing consent (M2) |
| `236db34` | Staging tools (L2, L3): honest simulator scope; seed always compares production |
| `a1125b5` | Company tests: B15 workflow regressions, preview and audit-date Playwright tests |
| (next) | This report |

PR #11 is still a draft and has not been merged. The 8 code and doc commits were pushed with your approval; any later report-only commits are local. Pushing did **not** deploy staging (D2 answered: staging deploys only on merges to `main`).

## 10. Backend test results

| Run | Result | Where |
|---|---|---|
| Typecheck (`tsc --noEmit`), with all changes | Pass | Local |
| Unit tests, at `79a9d6e` | 471/471 | Local |
| Unit tests, final code | **471/471** | Local |
| Full disposable-PostgreSQL run, all 17 suites | 14 suites passed, `sending-integration` **FAILED** 3 of 16 subtests, and the 2 company suites did not run (the runner stops at the first failure). See the note below. | Local, isolated cluster |
| Targeted rerun on the final code: `sending-integration` | **17/17 pass** | Local, isolated cluster |
| Targeted rerun on the final code: `sending-controls-postgres` | **18/18 pass** | Local, isolated cluster |
| Targeted rerun on the final code: `company-module-postgres` | **14/14 pass** | Local, isolated cluster |
| `company-phase-b-postgres` including B15, rebuilt from final code | **16/16 pass** | Local, isolated cluster |

Note on the failed full run. The full run built the backend at 01:42. The M1, preview and audit changes were saved after that, between 01:46 and 01:52, so that run tested older code.

- The failure was in subtest 4 (approved snapshot, pause and resume). The app got Prisma error `P1001` ("can't reach the database server") and returned a 500. Subtests 5 and 6 depend on subtest 4 and failed with it.
- The PostgreSQL log shows no crash, restart or connection error at that moment.
- After rebuilding from the final code, the same suite passed 17/17.
- The cause was not identified. It is recorded as a **transient failure that did not reproduce**, and it should be watched for in CI.
- The other 13 suites in the full run passed against older code. The only shared code changed after the build is the M1 resume check, which only adds a refusal for company workspaces. The two suites that exercise resume (`sending-integration`, `sending-controls-postgres`) were rerun on the final code and pass.
- A complete 17-suite run on the final code **passed in CI** (job "PostgreSQL integration", `009925c`).

What B15 covers:

- **Preview:** owner, admin and employee can see it; another employee and an outsider get 404; no contact data appears; the blank personal fields are listed.
- **Approvals:** a second approval, and a rejection after approval, are both refused, and exactly one approval record exists.
- **M1:** for a company campaign that uses a member's list while that member doesn't share contacts, an owner or admin resume is refused with `COMPANY_PRIVATE_CONTACTS_NOT_SHARED`. The member's own resume is not refused for this reason. Once the member shares again, the admin is not refused. The job stays paused throughout.
- **Failed domain:** blocks dispatch with `DOMAIN_NOT_OWNED`.
- **Edit after approval:** returns the campaign to draft.
- **Cancel:** another employee gets 404, and the owner can cancel after re-approval.
- **Audit date range:** a range that includes the events, one in the future and one in the past; three malformed inputs are refused, and so is a request from an employee.
- **Invitations:** an expired invitation is refused and creates no membership.

## 11. Frontend test results

- Typecheck: pass.
- Production build (`next build`): pass.
- **Lint: none configured.** `frontend/package.json` has no lint script. This is recorded as a gap. No tooling was added, to avoid unrequested changes.

## 12. Playwright results

| Suite | Result |
|---|---|
| Company module (`playwright.company.config.ts`) | **30/30**, final (28 before, plus preview and audit date filter) |
| UI suite, at `79a9d6e` | 89/89 |
| Dispatch suite, at `79a9d6e` | 58/58 |
| UI and dispatch suites, final | Not rerun: this work changed only company files, which those suites don't load. The `79a9d6e` results stand. |

All Playwright runs use a production build and a mocked API that can't reach the network (`API_PROXY_ORIGIN=http://127.0.0.1:9`).

## 13. CI results

Pushed with your approval on 2026-12-09. These are the GitHub Actions results for `009925c` on PR #11, taken from your screenshot of the PR checks:

| Job | What it runs | Result |
|---|---|---|
| CI / Backend | Prisma validate, typecheck, build, unit tests | **Pass** (1 min) |
| CI / Database | Migration check, role drills, backup and restore drill, D7 lock drill, D6 seed drill (covers L3) | **Pass** (1 min) |
| CI / Frontend | Typecheck, production build, Playwright UI, dispatch and **company** suites | **Pass** (4 min) |
| CI / PostgreSQL integration | The **full 17-suite** isolated run, including both company suites | **Pass** (12 min) |
| Vercel Preview Comments | Comment feature only | Pass |
| Vercel (preview deployment) | Preview build | **FAILED**: configuration, not code (see below) |

The Vercel preview failure was reproduced locally at `009925c`. `next.config.ts` stops on purpose with "API_PROXY_ORIGIN is required on Vercel", because that variable is set for Production only (O6). Previews have failed on every PR since #3. You approved Option A (turn off preview builds); it is a Vercel dashboard setting, and it is yours to make.

Staging was **not** deployed by the push. It stays on `599ab2e`, because staging deploys automatically only on merges to `main`. Production stays on `a374d44`.

**O6 resolved (2026-12-09).** You turned off Vercel preview builds yourself in the dashboard, with Option A approved: Build and Deployment → Ignored Build Step → "Only build production" (`if [ "$VERCEL_ENV" == "production" ]; then exit 1; else exit 0; fi`). No environment variable, domain, DNS or Railway setting was changed. Verified with a test push of `879a710`, approved by you:

| Evidence | Result | Source |
|---|---|---|
| PR #11 Merge status at `879a710` | "All checks have passed — **6 successful checks**". At `009925c` it was "1 failing, 5 successful", so the Vercel deployment check went from failed to passing. | Your screenshot |
| CI at `879a710` | Backend, Frontend, Database, PostgreSQL integration: all pass | Your screenshot, Checks tab with `879a710` selected |
| Vercel preview deployment for `879a710` | Reported to GitHub as successful (skipped by the Ignored Build Step). The row in Vercel's deployment list was not captured. | Indirect: Vercel's status on GitHub |
| Vercel production | Before the push: `3GFzNYdUC` (`a374d44`). After the push: no new deployment. Production is now `y6gzNz1di`, which **you** redeployed by hand from the same commit `a374d44`. It built normally (50 s) with the setting on and is healthy: the site returns 200 with security headers, `/api/health` through the proxy returns `{"ok":true}`, and `-five` still redirects (307). | Your screenshots; read-only HTTP checks |
| `API_PROXY_ORIGIN` (Production) | Unchanged: Production scope, "Added Nov 16" | Your screenshots before and after |
| Railway staging and production | Unchanged: `674d7a46`/`599ab2e` and `4bdd912d`/`a374d44`, 3 minutes after the push | Railway CLI, read-only |

From now on, preview builds are skipped for every branch, and production still builds on merges to `main`. The dashboard redeploy is strong evidence that production builds still work. The next merge to `main` will be the final proof.

## 14. Security audit findings

An independent review of `1f8b550..HEAD` found **no Critical and no High issues.**

| ID | Finding | Status |
|---|---|---|
| M1 | An admin's resume of a paused company campaign skipped the private-contacts sharing check | COMPLETE — VERIFIED LOCALLY (fix plus B15) |
| M2 | The consent text understated who can send to a member's shared lists | Copy fixed. The behaviour matches the approved R-14 policy. **Narrowing the behaviour is your decision (§20).** |
| L1 | Turning sharing off does not stop a batch that is already running. After an admin resume while sharing is on, later batches continue under the member's identity. | Residual, documented. Low impact: the member chose to share when the campaign was approved. |
| L2 | The simulator comment claimed it covers every provider | Fixed. The staging plan now says SMTP relays and Gmail stay off by configuration. |
| L3 | The seed script could compare a target file without checking production | Fixed |
| Note | Removing a member reassigns their contacts to an admin by default | Intended offboarding behaviour, already in the requirements |

## 15. Performance findings

- **Import:** 10,000 rows in one request takes about 18.8 s locally. O3 now tells the user it is working. A background import job remains a later improvement and is not required.
- **Audit log:** the date filter uses the existing composite index, and pages are 50 rows.
- **Preview:** one render per click, with no contact lookup.
- **Not measured:** no staging load test has been run.

## 16. Staging verification results

**No company workflow has been verified in staging.**

| Check | Status |
|---|---|
| Deploy `599ab2e` (deployment `674d7a46`) | Done (evidence in `staging-readiness-report.md`) |
| 25/25 migrations, 93 tables | Done |
| Backups taken and restore-verified | Done |
| `staging-env-check` SAFE (29/29) | Done |
| Module off | Done |
| D2 deploy mode, B4, B5, B7 | Unconfirmed |
| V1–V17 | NOT RUN (BLOCKED — REQUIRES APPROVAL) |

The exact steps, expected results and rollback for each change are in `staging-verification-execution-plan.md`.

## 17. Usability testing results

**No sessions have been held, and none were fabricated.** The package is ready:

- `phase-b-usability-test-plan.md`;
- the admin tasks (A1–A11, R1–R2);
- the employee tasks (E1–E6a, R3–R4).

Sessions need real participants and an approved staging environment (or a local build with the simulator).

## 18. Remaining deferred features

| Item | Decision |
|---|---|
| Billing and subscriptions | Phase D, deferred by you |
| Customer SMTP / bring-your-own provider | OD-13, deferred |
| Approval email notifications | U-5, deferred |
| **Report export** | Classified as an **optional enhancement**. `02-requirements` (PR-4, Reports) does not list an export. Building it would add a new data-leaving path that needs its own permission review. Recommendation: decide after the usability sessions show whether admins ask for it. |
| Background import job | Later improvement. O3 covers the immediate usability problem. |

## 19. Known limitations

- No real email has ever been sent through the company module. The first real send will happen when the holds are lifted, which is a separate approval.
- The staging simulator covers the managed provider only. SMTP relays and Gmail sending must stay switched off by configuration (L2).
- L1 residual (§14).
- O2: until Phase C, a failure between the removal step and the reassignment step can leave a removed member's work unassigned. An admin can reassign it again. No data is lost.
- The frontend has no lint step.
- Pausing from company screens is covered by the engine's pause tests, not by a company-route test.
- No test covers a scheduled campaign of a member who is later suspended. The engine's dispatch check refuses a suspended member, but this exact path is untested.

## 20. Outstanding approval requirements

| # | Decision you need to make | Evidence ready |
|---|---|---|
| 1 | ~~Push~~: done 2026-12-09. ~~Vercel previews~~: Option A done and verified (O6 resolved, §13). | CI green at `879a710`; 6/6 PR checks |
| 2 | **Authorise Phase C** (O2) | `phase-c-o2-plan.md` |
| 3 | Approve each staging change S-a–S-i, separately | `staging-verification-execution-plan.md` |
| 4 | Approve running V1–V17 after those changes | Same document |
| 5 | Usability sessions: participants and environment | Usability package |
| 6 | M2: keep the R-14 behaviour (admins and collaborators may send a member's own campaign to the member's shared lists), or narrow it | §14 |
| 7 | Report export: build it or not | §18 |
| 8 | Production: merge, deploy, migrations, lifting the sending holds | Not requested. Each needs its own approval later. |

## 21. Production-readiness checklist

| Check | Result |
|---|---|
| All in-scope features built | Yes, except O2 (blocked) |
| Unit, PostgreSQL and Playwright suites pass locally | Yes. Unit 471/471, company Playwright 30/30, company PostgreSQL 16/16 and 14/14, sending 17/17 and 18/18 on the final code. One transient failure did not reproduce (§10). |
| Individual campaign sending unaffected | Yes, locally. All non-company suites passed (13 against the 01:42 build; the 2 sending suites rerun on the final code). |
| Security review: no Critical or High findings open | Yes |
| No new migrations; applied migrations unchanged | Yes |
| CI green on GitHub | Yes: all 4 CI jobs pass at `009925c`. The Vercel preview fails (configuration, O6). |
| Staging V1–V17 passed | No (not run) |
| Usability sessions held, findings addressed | No |
| Real-provider send verified | No (holds on by rule) |
| Backups and restore verified | Yes (staging) |
| Rollback documented | Yes (staging plan) |
| Owner approval | Not given |

**Verdict: NOT READY** for production.

The code is ready for staging verification, and is **CONDITIONAL** on approvals 1, 3 and 4 for that step.

## 22. Final recommendation

1. Done: the branch is pushed, CI is green, and Vercel preview builds are turned off (O6 resolved). Getting this code onto staging needs a separate approved one-off deploy, because staging deploys automatically only from `main`.
2. Approve the staging changes S-a–S-i one at a time, and run V1–V17 using the records in the staging plan.
3. Authorise Phase C, so O2 can be built and tested before the pilot. It is small and needs no schema change.
4. Run the five usability sessions on staging. Fix what they find, and decide on report export.
5. Only then plan the production release, as separate approvals for each step: merge, deploy, module on for named pilots, and finally lifting the sending holds.
