# Company & Team Campaign Sending: release package

Prepared on 2026-12-13 for branch `company/phase-a` (HEAD `ee0678d`) plus the uncommitted work. **Nothing in this package has been executed.** Every step marked 🔒 needs explicit owner approval, given separately for that step. Merging to `main` deploys and migrates production.

| Part | Where |
|---|---|
| A. Final engineering report | `production-readiness-report.md` (verdict, decisions, security, test results) |
| B. Staging package | §B below, with `phase-c-staging-execution-package.md` and `staging-verification-execution-plan.md` |
| C. Production pre-deployment checklist | §C below |
| D. Release runbook and rollback | §D below |
| E. Outstanding external criteria | §E below |

The verdict is **CONDITIONALLY READY — EXTERNAL VERIFICATION REMAINS**.

---

## B. Staging package

The detailed steps are in `phase-c-staging-execution-package.md` (§1–§15) and `staging-verification-execution-plan.md`. In order:

1. 🔒 **Commit.**
   - Stage each file by name, never with `git add -A`.
   - Exclude `frontend/tsconfig.tsbuildinfo`, `docs/phase-6/` and `docs/phase-8/`.
   - Then push `company/phase-a`, which updates PR #11. **Do not merge it.**
2. **GitHub CI** must be green on the pushed commit. The CI job runs:
   - the runner suites, asserting 29 migrations and 95 tables;
   - the ui, dispatch and company Playwright configs.
3. 🔒 **Back up staging** (encrypted) with matching pg_dump tools, 18.7 or later (`PG_BIN`).
4. 🔒 **Deploy and migrate (S-j).**
   - Make a one-off CLI deploy of the commit to `email-campaign-staging`.
   - The four migrations run in this order: `20261212120000`, `20261213120000`, `20261214120000`, `20261215120000`.
   - Expect `migrate status` to show 29/29, and 95 tables.
5. **Checks after the migration** (package §7):
   - roles and column defaults;
   - `Suppression.addedBy` is null on every existing row;
   - `/api/health` and `/api/health/ready` both return 200;
   - `staging-env-check` reports SAFE;
   - `CAMPAIGN_SENDING_SUSPENDED=true` still holds.
6. **Verification.**
   - Run V1–V16, V18–V23, V-M1, V-M3, V-D6a–g, V-D7a–c and V-F1. Run V17 last.
   - Use the capture path only. **No real sending.**
7. **Record each result.** Every FAIL becomes a defect, with a regression test, then a re-run.

**Rollback on staging:** restore the backup from step 3. The migrations are forward-only.

## C. Production pre-deployment checklist

Do all of these before the merge. They are read-only unless marked otherwise.

| # | Check | How | Pass condition |
|---|---|---|---|
| C1 | CI green on the exact commit to be merged | GitHub | All jobs pass |
| C2 | Staging verification complete | `staging-verification-execution-plan.md` | All required V-checks PASS, with evidence |
| C3 | Usability sessions held, or the owner explicitly accepts releasing without them | `phase-b-usability-test-plan.md` | Results recorded |
| C4 | Deployment branch confirmed | Railway and Vercel settings (read-only) | Production follows `main`; no other auto-deploy source |
| C5 | Production server version | `SELECT version()` (read-only) | Known. The local pg_dump/pg_restore are at least the same version |
| C6 | Row counts and sizes | `SELECT count(*)` on `Contact`, `Segment`, `Campaign`; `pg_total_relation_size` | Index build time for `20261209` and `20261210` estimated. Window planned |
| C7 | Long transactions at the planned time | `pg_stat_activity` | None that would hold locks over 5 s |
| C8 | Applied migrations | `prisma migrate status` (read-only) | Production at `20261206120000`, nothing failed |
| C9 | 🔒 Fresh encrypted backup | `db-backup.cjs` | Backup file exists, with its checksum recorded |
| C10 | 🔒 Restore verification of that backup | Restore into a disposable database, compare row counts | Counts match. **Without C9 and C10, backup readiness is not claimed** |
| C11 | Suspension state | Read `PlatformSendingControl` and the variable list | `suspended=true` and `CAMPAIGN_SENDING_SUSPENDED=true` |
| C12 | `COMPANY_MODULE_ENABLED` | Variable list (read-only) | Value recorded; it is not changed by this release |
| C13 | Monitoring | Uptime check on `/api/health/ready`, deploy-failure alert | 🔒 Set up, or the owner explicitly accepts the risk |
| C14 | Dependency decision | `npm audit --omit=dev` (6 high in the backend) | The owner decides: upgrade before release, or accept and schedule |

## D. Release runbook (production) 🔒

Prerequisites: everything in §C passes, and the owner has approved the release window in writing.

1. **Announce the window.** Sending is suspended throughout, and stays suspended afterwards.
2. **Merge PR to `main`.** Use the approved merge method, through the PR API. This is the deploy.
   - Railway runs the pre-deploy migration step, which applies eight migrations: `20261208` to `20261215`.
   - Vercel builds the frontend.
3. **Watch the deploy.**
   - Watch the Railway deploy logs for the migration output. Each company migration has a 5 s `lock_timeout`.
   - If a migration fails, go to D-R2 below.
4. **Verify after the deploy (read-only):**
   - `GET /api/health` and `GET /api/health/ready` return 200;
   - `migrate status` shows 29 applied;
   - there are 95 tables;
   - `PlatformSendingControl.suspended` is still `true`, and `CAMPAIGN_SENDING_SUSPENDED=true`;
   - `COMPANY_MODULE_ENABLED` is unchanged;
   - existing individual workspaces open; one existing campaign and its contacts are unchanged (compare the counts from C6);
   - `Workspace.kind='COMPANY'` returns no rows unless companies already existed.
5. **Record the result** in the readiness report: the commit, the deploy id and the time.
6. **Leave the company module and sending as they are** until each is approved separately. Real sending follows the controlled plan in report §S.

### Rollback

| Case | Action |
|---|---|
| **D-R1.** The code fails but the migrations succeeded | Revert the merge commit on `main` (through a PR). Railway redeploys the previous code. The new columns and tables are additive and unused by the old code, so they can stay |
| **D-R2.** A migration failed (lock timeout) | Prisma marks it failed. Do not retry blindly. Check `pg_stat_activity`. After the blocker has cleared, run `prisma migrate resolve --rolled-back <name>` 🔒 then redeploy. Before resolving, confirm read-only that the failed migration left no partial change (its columns, indexes or tables are absent). The company migrations are written as single DO blocks, so they should roll back whole, but check rather than assume |
| **D-R3.** Data damage is suspected | Stop. 🔒 Restore the backup from C9 into a new database, verify it, and switch over only with owner approval. Deliveries are suspended, so no sending state is lost |
| **D-R4.** The migration must be undone without a restore | Only `20261213` (`SET DEFAULT` back) and `20261215` (drop nullable columns) are simple to undo. The index migrations can be undone only while no rows conflict with the old keys. Prefer D-R3 |

The frontend rolls back together with the merge revert, because Vercel builds from `main`.

## E. Outstanding external criteria

| # | Criterion | Owner of the step | Status |
|---|---|---|---|
| E1 | Commit and push approved | Owner | NOT DONE 🔒 |
| E2 | GitHub CI green | CI | NOT RUN |
| E3 | Staging S-j and the V-checks | Engineering, after approval | NOT RUN |
| E4 | Usability sessions (P1–P8 and scenarios 1–7) | Research | NOT CONDUCTED (prepared) |
| E5 | Personal Playwright default config against a live environment | Engineering | NOT RUN (needs a running app) |
| E6 | Production pre-checks C4–C8 | Engineering, read-only, after approval | NOT RUN |
| E7 | Fresh backup and restore verification (C9, C10) | Owner and engineering | NOT DONE |
| E8 | PITR | Owner (plan decision) | NOT ENABLED |
| E9 | Monitoring, alerting and error reporting | Owner | NOT SET UP |
| E10 | Dependency upgrade decision (Prisma, exceljs) | Owner | OPEN |
| E11 | F3 campaign-use policy | Owner | DONE 2026-12-14 (implemented) |
| E12 | External penetration test | Owner | Not planned; none claimed |
| E13 | Release approval and window | Owner | NOT GIVEN |
| E14 | Controlled real-sending verification | Owner | NOT APPROVED |
