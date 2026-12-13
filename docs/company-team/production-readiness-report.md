# Company & Team Campaign Sending: production-readiness report

Date: 2026-12-13 (final readiness and security closure). Branch `company/phase-a`, HEAD `ee0678d` plus uncommitted work.

- Nothing in this report was committed, pushed, merged, deployed or migrated remotely.
- No real email was sent.
- The global sending suspension was not touched.
- No environment variable, DNS record, credential or account setting was changed.

Legend: ✅ done and verified locally · 🟡 prepared, waiting for an approved external step · 🔒 needs owner approval · ❌ open defect or decision · NOT RUN: not executed, with the reason.

The release package that goes with this report is `release-package.md`. It contains the staging package, the production pre-deployment checklist, the release runbook with rollback, and the outstanding external criteria.

---

## A. Verdict

**CONDITIONALLY READY — EXTERNAL VERIFICATION REMAINS**

What this means:
- **Locally:** no Critical, High or Medium security finding remains open in the code, and every engineering decision in scope is implemented and tested:
  - D-C6-A to D-C6-D;
  - D-C7.
- **Externally, still to verify:**
  - GitHub CI on the pushed branch;
  - staging (S-j, V1–V23, V-M1, V-M3, V-D6a–g, V-D7a–c, V-F1);
  - usability sessions (none held);
  - the production pre-checks (§O, §P), with a fresh verified backup;
  - monitoring setup (§Q);
  - the owner approvals in §U.

The verdict cannot become "PRODUCTION READY — AWAITING OWNER RELEASE APPROVAL" until those are done.

## B. Scope and repository state

- **Worktree:** `D:\campaign-os\.tmp\phase-5`, branch `company/phase-a`.
  - HEAD is `ee0678d`. Its upstream `origin/company/phase-a` is `879a710`, the head of PR #11.
  - Every change in this report is uncommitted, and nothing is staged.
- **Remote state:** `origin/main` = `a374d44`. PR #11 is open and must not be merged: merging deploys production (§N).
- **Excluded from any future commit:** `frontend/tsconfig.tsbuildinfo` (generated), `docs/phase-6/` and `docs/phase-8/` (unrelated, untouched).
- **Module scope:**
  - backend: `src/company/*`, `src/sending/company-rules.ts`, the company parts of `sending.service.ts`, `saas.controller.ts` (invitations and the new readiness endpoint), the auth guard;
  - frontend: `components/company/*`;
  - schema and migrations `20261208`–`20261215`.

## C. Decisions recorded

| Decision | Value | Where it is enforced |
|---|---|---|
| D-C2 Owner/Admin automatic access to member contacts | **NO.** Nobody, the Owner included, sees, sends to, exports or counts a member's private contacts unless the member shares them. This still holds after the member leaves | `contacts.service.ts`; `company-rules.ts` `companyListAccess`; D-C6 lock |
| D-C3 Campaign Managers send without approval by default | **YES** | Defaults migration `20261213120000` |
| D-C5 Report export | **YES, CSV only**, counts only | `report-export.ts` |
| Max domains per company | **3** (preview) | `PREVIEW_LIMITS.maxDomains` |
| D-C6 Contacts of a removed member | **Option A**: contacts move only if the member was sharing. Otherwise they are locked, nothing is deleted, and only the Owner can release them | `contact-lists.ts`, `employees.service.ts`, migration `20261214120000`; C16, C17 |
| **D-C6-A** Addresses the receiver already had | **Owner-only "resolve duplicates"**, explicit, audited, transactional, run once. Originals the receiver no longer has are moved, within the receiver's limit. For the rest, the receiver's own contact is kept and receives the stricter unsubscribe or bounce status, the do-not-email flag and the manual-list memberships. The original stays locked. Consent and suppression are never weakened | `resolveLockDuplicates` (`contact-lists.ts`), `resolveContactLockDuplicates` (`employees.service.ts`), `POST company/:c/contact-locks/:id/resolve-duplicates`, migration `20261215120000`; C18 |
| **D-C6-B** Receiver's contact limit | Checked inside the release or transfer transaction, under the receiver's contacts lock, before any write. A release that would exceed the limit is refused whole (409), with no partial release | `requireContactRoom` (`contact-lists.ts`); C18 (refusal, concurrent race, shared path) |
| **D-C6-C** Admin's company-shared list when the admin's contacts are not shared | The list is locked with the contacts, because its members are private addresses. Other people's campaigns that used it go back to Draft and show a plain explanation (`listLockedNotice`). Campaigns on other lists are not touched. Finished campaigns keep their status | `stopCampaignsUsing`, campaign detail notice (`campaigns.service.ts`); C18 |
| **D-C6-D** Who can receive a removed member's work | **Owner, Admin and Campaign Manager only**, on both the sharing and the locked path. Checked before the transaction (400) and re-checked inside it (409) | `eligibleSuccessor` (`contact-lists.ts`), `employees.service.ts`; UI heir list filtered; C18 |
| **D-C7** Do-not-email visibility | **Privacy-preserving.** Owner and Admin see the total and the counts by reason. Full addresses are shown only within the person's own scope: their own contacts, contacts shared with them, and entries they added. Analysts and Editors see counts only and cannot add entries. Suppression is always enforced company-wide by the engine, including after removal, re-invitation, transfer and merge | `contacts.service.ts` (`suppressions`, `suppress`, `unsuppress`), `Suppression.addedBy`; C19, module and phase-b DNE tests |

## D. Architecture checks

| Check | Result | Evidence |
|---|---|---|
| Company module separate from personal sending; no Gmail dependency | ✅ | `/api/company/*` routes. `/api/workspaces/:id/*` is closed to company workspaces (`auth.guard.ts`) |
| Company-level domain management | ✅ | Owner and Admin only |
| Entitlements | ✅ partly | **Gap:** no campaign-count limit (subscription phase) |
| Preview grants | ✅ | Platform staff only, ≤90 days, audited |
| Owner and Admin can do everything narrower roles can | ✅, with these deliberate exceptions | **D-C2/D-C7:** private contacts and their addresses stay private. **F1/F2:** the sender and reply-to of a campaign whose owner holds the contacts can be changed only by that owner |

## E. Implementation audit

**Backend:**
- every query is scoped by company;
- ACTIVE membership is required;
- unknown body fields are refused;
- raw SQL uses tagged templates only;
- every write is origin-checked.

**New in this closure:**
- `GET company/:c/employees/:userId/removal-impact`: counts only; Owner and Admin; no addresses.
- `POST company/:c/contact-locks/:id/resolve-duplicates`: Owner only; requires `confirm: true`.
- `GET /api/health/ready`: runs `SELECT 1`, then answers 200 or 503. It reveals no internal detail.
- The do-not-email scope, enforced in SQL (`addedBy` or a visible contact with the same normalized address).

**Frontend:**
- **Remove dialog:** shows the impact counts and offers only eligible receivers.
- **Locked contacts panel:** adds the resolve step with confirmation.
- **Do-not-email panel:** shows the totals, the counts by reason and the scope note.
- **Campaign editor:** disables the sender and reply-to with an explanation (`canChangeSender`).

**Database:** 29 migrations, 95 tables, no drift (§I).

## F. Gap inventory

| Gap | Severity | Status |
|---|---|---|
| H1 removal moved private contacts to the admin | High | ✅ fixed (D-C6 Option A) |
| M2 admins saw do-not-email addresses from members' private campaigns | Medium | ✅ fixed (D-C7) |
| D-C6 follow-ups L5 (duplicates with no release path), L6 (release over the limit), I1 (admin shared lists), I2 (successor role), I4 (dialog did not say if the person shares) | Low/Info | ✅ fixed (D-C6-A, B, C, D; removal-impact) |
| I3 Only the latest 100 locks are listed | Info | Recorded (pagination later) |
| No campaign-count limit in entitlements | Product gap | Deferred (subscription phase) |
| Readiness endpoint | Ops | ✅ `GET /api/health/ready` added (not deployed) |
| No uptime monitor, no error reporting, no alerting | Ops | 🔒 §Q |
| PITR not enabled | Ops | 🔒 §P |
| Local pg_dump 18.6 older than staging 18.7 | Ops tooling | 🟡 §P |
| npm audit: backend production dependencies 6 high, 10 moderate (prisma toolchain, exceljs/unzipper) | Dependency | 🔒 needs an upgrade decision (§H-3); not changed in this mission |
| L2 stale actor checks; L4 audit gaps; L5 missing rate limits; L6 Admin can change Owner/Admin sender access | Low | Recorded |

## G. Changes made in this closure (all with tests)

| Change | Files | Tests |
|---|---|---|
| D-C6-A resolve duplicates | `contact-lists.ts`, `employees.service.ts`, `company.controller.ts`, `copy.ts`, `activity.ts`, `schema.prisma`, migration `20261215120000`, `employees.tsx`, frontend `copy.ts` | C18: refusals for non-owners, missing confirmation, unreleased lock and other company; concurrent double resolve gives exactly one success; merge semantics; original stays locked; suppression count unchanged; audit record without addresses; Playwright Owner flow |
| D-C6-B limit checked in the transaction | `contact-lists.ts` | C18: refusal leaves everything unchanged; two concurrent releases → exactly one `LOCK_RECIPIENT_LIMIT`; shared path `SUCCESSOR_CONTACT_LIMIT` |
| D-C6-C notice, no extra cancellations | `campaigns.service.ts`, `contact-lists.ts` | C18 |
| D-C6-D successor roles | `contact-lists.ts`, `employees.service.ts`, `employees.tsx` | C18: Editor and Analyst refused on both paths |
| Removal impact (counts only) | `employees.service.ts`, controller, `employees.tsx` | C18 (403 cm/editor/analyst, 404 outsider); Playwright |
| D-C7 do-not-email scope | `contacts.service.ts`, `sending.service.ts`, `schema.prisma`, `contacts.tsx`, frontend `copy.ts` | C19 (every access path); company-module and phase-b DNE tests updated (see below); Playwright |
| F1/F2 sender and reply-to redirect by a non-owner | `campaigns.service.ts`, `campaigns.tsx` | C18; C5/C6 rights |
| F4 Analyst/Editor could add do-not-email entries | `contacts.service.ts` | C19 |
| F6 Owner path with a suspended list owner | `company-rules.ts` | C18 |
| F7 crash-window reset of a finished campaign | `contact-lists.ts` | C18; phase-b B9 |
| Readiness endpoint | `saas.controller.ts` (CRLF kept) | C19 |
| Upgrade test | `scripts/ops/upgrade-check.cjs` (new) | §I |
| Runner | `run-webhook-recovery-isolated.cjs`: migration count 29; personal integration suites selectable with `--suite` | §I |

**Tests changed because they asserted the old policy:**
- **company-module `DNE`:** the old test expected admins to see every address and employees none. It now checks D-C7. Each role's visible addresses are computed from its scope. An out-of-scope remove answers 404, exactly like an unknown address.
- **company-phase-b B5 and the final view:** the Owner's removal of an out-of-scope entry now gives 404 and the entry remains. The employee sees their own scope.
- **C5/C6:** rights objects include the new `canChangeSender` field.

No test was deleted or weakened. Every change asserts the approved, stricter policy.

## Release closure (2026-12-14)

- **F3 fixed:** see §H-1.
- **Dependencies:** `npm audit` overrides on the same Prisma 6.19.3 line. No major upgrades. Changes:

  | Override | Change |
  |---|---|
  | `@prisma/config` › `effect` | 3.21.0 → 3.22.6 |
  | `@prisma/config` › `deepmerge-ts` | 7.1.5 → 8.0.2 |
  | `exceljs` › `unzipper` | 0.10.14 → 0.12.5 |
  | `exceljs` › `uuid` | 8.3.2 → 11.1.1 |
  | `@nestjs/common` › `file-type` | 20.4.1 → 21.3.4 |
  | `cross-spawn` (dev, via `npm audit fix` without force) | 7.0.6 → 7.1.2 |

  Results:
  - production dependencies went from 16 findings (6 high) to **7 moderate, 0 high**;
  - all dependencies went from 26 (1 critical, 6 high) to **15 (14 moderate, 1 low)**.

  Remaining moderates:
  - `@nestjs/core` GHSA-36xv-jgw5-4q75: fixed only in Nest 12, a major upgrade;
  - `exceljs` › `archiver` › `glob`/`zip-stream`: write path only, and the glob CLI is not used;
  - dev-only build tooling.

  Unit tests 474/474, including the xlsx import tests.
- **Production, read-only:**
  - PostgreSQL 18.7;
  - 21 migrations applied, 0 failed, so the pending ones are `20261208`–`20261216` (9);
  - 87 tables, `Contact` 1 row, database 15 MB. The `20261209` index build is instant at this size;
  - `PlatformSendingControl` global suspended = true; 0 open send jobs.
- **Backup:**
  - **Tools:** PostgreSQL 18.7-2 client tools (EnterpriseDB signature valid) installed side by side at `D:\DevTools\pgsql-18.7`, used through `PG_BIN`.
  - **Backup:** `emailgenz-production-20261213T211135Z`, encrypted, 87 tables, 546 rows.
  - **Restore check passed:** checksum, decryption, single-transaction restore, 21 migrations, every table's row count, 890 constraints.
- **Local checks:**
  - company suites 21/21, 16/16, 14/14;
  - company Playwright 37/37;
  - `next build` and the backend build pass;
  - `migration-check` passes: 30 migrations, 96 tables, no drift;
  - `upgrade-check` passes: 9 on top of 21.

## H. Security review

**H-1. Five-role and dispatch audit (Opus, read-only, 2026-12-13).** This is a code review: no penetration test was done, and no certification is claimed.

| ID | Finding | Before | After |
|---|---|---|---|
| F1/F2 | A non-owner (Owner/Admin) could change the sender or reply-to on a campaign whose owner holds the contacts, redirecting replies | Medium, open | ✅ fixed (403 `COMPANY_SENDER_OWNER_ONLY`; Editors' campaigns exempt so Admins can finish them) |
| F3 | Sharing contacts lets others dispatch to them | Medium (auditor) | ✅ fixed 2026-12-14: sharing is view only; dispatch by others needs an explicit, list- and person-scoped, revocable campaign-use permission re-checked by the engine (migration `20261216120000`; C20, B13, B15, Playwright F3) |
| F4 | Analyst/Editor could add do-not-email entries | Medium | ✅ fixed |
| F5 | A removal can race at most one in-flight message per worker | Low | Documented; the engine re-checks at every step |
| F6 | Owner path accepted a list whose owner is suspended | Low | ✅ fixed |
| F7 | Crash window could reset a finished campaign to Draft | Low | ✅ fixed |
| F8 | Misleading comment | Info | ✅ fixed |
| F9 | Resumed sends charge quota to the original dispatcher | Info | Documented |
| M2 | Do-not-email addresses visible beyond scope | Medium | ✅ fixed (D-C7) |
| H1 | Removal disclosed private contacts | High | ✅ fixed (D-C6) |

**Verified correct by the audit:**
- the legacy guard covers every workspace route;
- dispatch is re-authorized at every step (prepare, claim, gate, capture);
- locked lists cannot be selected;
- the global suspension is enforced in `problems()`;
- suppression is checked at prepare, claim and send;
- cancelled jobs cannot resume;
- exports are counts only with `safeCell`;
- no cross-company path was found.

**H-2. Earlier findings:**
- M1, M3, L1 and L3 of 2026-12-13 remain fixed.
- R-M1 and R-L1 to R-L4 of the D-C6 review remain fixed.
- L2, L4, L5 and L6 are recorded, not fixed.

**H-3. Dependencies** (`npm audit`, 2026-12-13; dependencies were **not** changed):
- **Backend, all dependencies:** 26 findings (1 critical, `cross-spawn`, dev-only).
- **Backend, production dependencies only:** 16 findings: 6 high (prisma, @prisma/config, deepmerge-ts, effect, exceljs, unzipper) and 10 moderate.
- **Frontend:** 0.

🔒 Upgrading Prisma and exceljs needs its own change and test cycle.

**H-4. Infrastructure security (code review):**
- **Requests and sessions:**
  - same-origin through the Next rewrite, with no CORS;
  - `protectOrigin` checks the origin on writes (CSRF);
  - cookies are httpOnly, SameSite=Lax, Secure in production, and last 8 h;
  - rate limits are backed by the database for auth and webhooks.
- **Webhooks and secrets:**
  - webhooks are verified with a Svix HMAC;
  - stored credentials use AES-256-GCM.
- **Gap:** no helmet/HSTS header set. Recommended, not implemented here.

## I. Test inventory and results (this machine, final code)

Commands run from `backend/` or `frontend/` in the worktree. Isolated PostgreSQL suites run through `node scripts/run-webhook-recovery-isolated.cjs` from PowerShell with `$env:CAMPAIGNOS_QA_RUNNER_PORT='57432'`.

| # | Check | Command | Exit | Result |
|---|---|---|---|---|
| 1 | Lint | — | — | NOT AVAILABLE: no lint or format script in either package |
| 2 | Typecheck backend | `npx tsc --noEmit -p tsconfig.json` | 0 | pass |
| 2 | Typecheck frontend | `npx tsc --noEmit` | 0 | pass |
| 3 | Unit | `node --test test/*.test.cjs` | 0 | 474 pass, 0 fail, 0 skip |
| 4 | Integration (personal) | runner `--suite integration` | 0 | 29/29 |
| 4 | Google | runner `--suite google-integration` | 0 | 18/18 |
| 4 | Analytics | runner `--suite analytics-integration` | 0 | 20/20 |
| 4 | Automation | runner `--suite automation-integration` | 0 | 22/22 |
| 4 | Experiments | runner `--suite experiments-integration` | 0 | 21/21 |
| 5 | Company suites | runner `--suite company-phase-c-postgres` / `company-module-postgres` / `company-phase-b-postgres` | 0 | 20/20 (C1–C19), 14/14, 16/16 |
| 6 | Dispatch | full runner: sending-integration, dispatch-activation, scheduled-dispatch, sending-controls, sender-authorization, resend-campaign | 0 | 17/17, 11/11, 11/11, 18/18, 22/22, 15/15 |
| 7 | Auth | full runner `auth-integration`; auth unit tests in row 3; auth Playwright in row 14 | 0 | 11/11 |
| 8 | Migration, fresh | `node scripts/ops/migration-check.cjs` | 0 | deploy, status and drift pass; 29 migrations; 95 tables; no blocking destructive step |
| 8 | Migration, upgrade | `node scripts/ops/upgrade-check.cjs` (PowerShell) | 0 | 21 production-level migrations plus seed, then the 8 new ones: existing rows unchanged, suspensions kept, no access widened, no drift |
| 9 | Frontend build | `npx next build` | 0 | pass |
| 10 | Backend build | `npm run build` | 0 | pass |
| 11 | Company Playwright | `npx playwright test -c playwright.company.config.ts` | 0 | 36/36 |
| 12 | UI Playwright | `npx playwright test -c playwright.ui.config.ts` | 0 | 89/89 |
| 13 | Dispatch Playwright | `npx playwright test -c playwright.dispatch.config.ts` | 0 | 58/58 |
| 14 | Auth Playwright | `npx playwright test -c playwright.auth.config.ts` | 0 | 18/18 |
| 15 | Personal Playwright (default config: analytics, audience, automation, campaigns, experiments, google, sending, verification) | `npx playwright test` | — | **NOT RUN (environment):** the config has no webServer and needs a live app on localhost:3001 with a seeded backend; ERR_CONNECTION_REFUSED. The personal backend suites in row 4 passed |
| 16 | Dependency scans | `npm audit` / `npm audit --omit=dev` | 1 (findings) | §H-3 |
| 17 | Full isolated runner, uninterrupted, final code | `node scripts/run-webhook-recovery-isolated.cjs` | 0 | **PASSED: migrate + status, 18 suites, 268/268 tests, 0 failed, 0 skipped** (2026-12-14, ~24 min). It includes sending-integration 17/17, sender-authorization 22/22, sending-controls 18/18, dispatch-activation 11/11, scheduled-dispatch 11/11, auth-integration 11/11, member-admin 9/9 and the company suites 14/14, 16/16 and 20/20. An earlier pass was cut off when the laptop slept (Kernel-Power event 42, 23:58–00:16, low battery) during the 10,000-recipient test; it is superseded |
| — | GitHub CI | — | — | NOT RUN: pushing is not approved |

**Final code:**
- After the UI, dispatch and auth Playwright runs, the frontend changed by one unused copy string (`dneEmployeeNote`, reworded to match D-C7). After that change, `tsc` passed, `next build` passed and company Playwright was re-run: 36/36.
- After the company suites ran, the backend changed only by adding `GET /api/health/ready` and a C19 assertion. Both are covered by the full runner (row 17) and the unit run (row 3, run after the change).

## J. Performance (measured only)

| Measurement | Result | Conditions |
|---|---|---|
| 10,000-recipient capture | 711 s (≈14/s) | Loaded laptop, isolated PostgreSQL |
| CSV export, 10,000 deliveries | 451 queries, 332 ms, heap +8.7 MB | In-memory counting fake |
| Concurrent membership changes (B1) | 0.9 s | Isolated PostgreSQL |
| Import (B2) | 6.2 s | Isolated PostgreSQL |

No production or staging load test was run. Production throughput is not claimed.

## K. CI package (not pushed)

After approval, one commit on `company/phase-a`, containing the closure work and the docs.

Excluded:
- `frontend/tsconfig.tsbuildinfo`;
- `docs/phase-6/`;
- `docs/phase-8/`.

Files are staged by name (never `git add -A`). PR #11 is never merged as is.

## L. Staging

`release-package.md` §B lists the steps.
- **Staging state:** 25 migrations.
- **This code needs:** 29, so four more must be applied: `20261212`, `20261213`, `20261214`, `20261215`.
- **Checks:**
  - S-j;
  - V1–V23;
  - V-M1, V-M3;
  - V-D6a–g (lock, release, return, resolve, limits, successor roles, list notice);
  - V-D7a–c (do-not-email scope);
  - V-F1 (sender owner rule);
  - `/api/health/ready`.

**Nothing was executed on staging.**

## M. Usability

**Status: PREPARED, NOT CONDUCTED. No sessions are claimed.**

The materials are ready:
- the plan, `phase-b-usability-test-plan.md`, covering scenarios 1–7, P1–P6, and the new P7 (removal and locked contacts) and P8 (do-not-email scope);
- the kit in `usability-testing/`: consent form, observation sheet, task cards, results template.

## N. Infrastructure review

| Component | State | Risk |
|---|---|---|
| Railway `email-campaign` (production API) | Follows `main`; pre-deploy runs the migrations | **Merging to main deploys and migrates production.** Eight company migrations would run: `20261208`–`20261215` |
| Railway `email-campaign-staging` | Follows `main`; branch deploys need the CLI | 🔒 |
| Vercel (frontend) | Production builds on merge; previews skipped | Frontend and API ship together |
| PostgreSQL production | Railway; encrypted backup/restore procedure verified 2026-12-01 | No PITR (§P) |
| Workers | Sending poller inside the API process | Global suspension `PlatformSendingControl.suspended=true` and `CAMPAIGN_SENDING_SUSPENDED=true` hold all sending; unchanged |
| Repo configuration | No `railway.json`, `vercel.json` or Dockerfile; settings documented in `docs/operations/recovery-and-rollback.md` §7 | Docs disagree on whether Railway auto-deploys from main; treat it as automatic (observed behaviour) |
| CI | `.github/workflows/ci.yml`, with no deploy step | — |

## O. Production migration risk

| Migration | What it does | Lock risk |
|---|---|---|
| `20261208` | Workspace.kind; Segment/Campaign ownership; CHECK constraints; indexes | CHECK validation and index builds on `Segment`, `Campaign` |
| `20261209` | Contact `ownerKey`; **non-concurrent** unique index | Writes to `Contact` wait for the whole build. **Highest risk:** size this from the row count |
| `20261210` | Segment `ownerKey`; UPDATE of company rows; non-concurrent unique index | Same, on `Segment` |
| `20261211` | Contact sharing | Small |
| `20261212` | Roles (company rows only) | Small |
| `20261213` | Six `SET DEFAULT` | Metadata only |
| `20261214` | Two new empty tables | Brief lock on `Workspace` (foreign key) |
| `20261215` | Nullable columns on `Suppression`, `CompanyContactLock`, `CompanyContactLockItem` | Metadata only (nullable, no default) |

Every company migration uses a 5 s `lock_timeout`: a blocked migration fails instead of waiting. Recovery is `migrate resolve` and a retry (see `release-package.md` §D).

**Upgrade evidence:** `upgrade-check.cjs` seeds a production-like database at `20261206120000` and applies the eight migrations on top. The checks pass:
- existing rows unchanged;
- no company workspaces created;
- no owner keys assigned;
- the suspensions kept;
- no drift.

## P. Backup, restore, PITR and pg_dump

- **Backup:** the procedure was verified on 2026-12-01 (S5). **No backup readiness is claimed for this release:** a fresh backup and a restore verification are required right before the migration.
- **PITR:** not enabled (needs the Railway Pro plan) 🔒.
- **pg_dump:**
  - locally the client tools are 18.6 and staging runs 18.7. `db-backup.cjs` refuses an older client;
  - **fix:** install the 18.7+ client tools side by side and set `PG_BIN`;
  - check the production server version read-only first.

## Q. Monitoring

| Item | State |
|---|---|
| Liveness `GET /api/health` | Exists (no DB check) |
| Readiness `GET /api/health/ready` | ✅ implemented and tested locally (C19); deployed only with this release |
| External uptime monitor | None 🔒 |
| Error reporting (backend and frontend) | None 🔒 |
| Alerting on deploy failure | None 🔒 |
| Audit log | Company audit for every write; platform audit for grants |

**Recommended before real company sending:**
- an uptime monitor on `/api/health/ready`;
- deploy-failure alerts;
- error reporting.

Each of these is an external change 🔒.

## R. Production deployment package

See `release-package.md` §C (pre-deployment checklist) and §D (release runbook and rollback). Nothing was executed.

## S. Controlled sending plan (not executed, not approved)

Unchanged:
- one test company;
- internal addresses only;
- at most 3 recipients;
- the suspension lifted only for that window, by the owner, under the Phase 7D requirements;
- the suspension restored immediately afterwards.

## T. Completion percentages

| Area | % | Basis |
|---|---|---|
| Implementation (local) | 99 | All decisions in scope implemented, including D-C6-A–D and D-C7. Still open: the campaign-count limit and lock pagination |
| Local automated verification | 97 | Every runnable check run (§I); the personal Playwright config was not run (needs a live environment) |
| Security (code review) | 97 | No Critical, High or Medium open (F3 fixed 2026-12-14); `npm audit`: no high or critical left; no penetration test |
| GitHub CI | 0 | Not pushed |
| Staging verification | 0 | Not executed |
| Usability | 0 | Prepared; no sessions |
| Production operations readiness | 45 | Readiness endpoint added. Still open: backup refresh, PITR, monitoring, pre-checks |

## U. Blockers and approvals

**Engineering blockers:** none open locally.

**External verification still required:**
- GitHub CI;
- staging (§L);
- usability;
- the production pre-checks and a fresh verified backup (§O, §P);
- monitoring (§Q).

**Owner decisions recorded, not implemented differently:**
- **F3:** resolved 2026-12-14 by the owner's policy (explicit campaign-use permission).
- **Dependencies:** whether to schedule the Prisma/exceljs upgrades before or after this release. Recommendation: before real company sending, as a separate change.

**Approvals needed (none given):**
- commit, then push `company/phase-a`;
- a staging deploy, and the four staging migrations;
- the production read-only pre-checks;
- a production backup and a restore verification;
- merging to main (this deploys and migrates production);
- the monitoring setup;
- any real sending.
