# Company & Team Campaign Sending: Phase C staging execution package

**Status: PREPARED, NOT EXECUTED.** Prepared on 2026-12-09.

Nothing in this document has been run against staging or production:

- no push, deploy, migration, Railway, Vercel, DNS or environment-variable change;
- no email sent;
- no suspension lifted.

Every step marked 🔒 needs your separate, explicit approval. The approval wording is in §14.

---

## 1. Where the code is

| Item | Value |
|---|---|
| Repository / branch | `eshah02/email-campaign`, `company/phase-a`, local worktree `D:\campaign-os\.tmp\phase-5` |
| Local HEAD | `ee0678d` (linear history `bd18f8a` → `5f53265` → `00f16dd` → `ee0678d`) |
| Last pushed head (last fetched `origin/company/phase-a`) | `879a710` |
| Uncommitted on top of `ee0678d` | Phase C finalization (D-C2, D-C3, D-C5, security fixes, tests, docs). The file list is in the final audit report |
| Staging today | Backend `599ab2e` (deployment `674d7a46`), 25/25 migrations, 93 tables, company module **off**, `CAMPAIGN_SENDING_SUSPENDED=true` |
| Production today | `a374d44`, unchanged. Not part of this package |

## 2. Commits that would need to be pushed 🔒

1. `bd18f8a`: O6 report (docs only).
2. `5f53265`: Phase C backend (roles, matrix, Owner protection, O2, migration `20261212120000`).
3. `00f16dd`: Phase C screens.
4. `ee0678d`: Phase C report.
5. **A new commit, not yet created** 🔒, holding the finalization. It must include:
   - migration `20261213120000_company_independent_sending`;
   - migration `20261214120000_company_contact_locks` (D-C6);
   - migration `20261215120000_company_privacy_closure` (D-C6-A, D-C7; nullable columns only);
   - `backend/scripts/ops/upgrade-check.cjs`;
   - `backend/src/company/report-export.ts`;
   - all modified source, test and doc files.

   It must **not** include `frontend/tsconfig.tsbuildinfo`, `docs/phase-6/` or `docs/phase-8/`.

Pushing updates draft PR #11. **PR #11 must never be merged**: merging to `main` deploys production. As of D2 (2026-12-09), pushing `company/phase-a` does not deploy staging, because staging only follows `main`. A staging deploy is therefore a separate one-off action (§5).

## 3. Dependencies and build

- **No new dependencies.** `package.json` and the lock files are unchanged by Phase C.
- **Backend:** `npm ci`, `npx prisma generate`, `npm run build` (Nest).
- **Frontend:** `npm ci`, `npx next build`.
- **Node version:** same as the current staging deploy.
- **CI job "PostgreSQL integration":** runs all 18 runner suites, asserts 29 migrations and 95 tables, and needs no workflow change. CI has not run on this code because nothing has been pushed.

## 4. Database backup (before any migration) 🔒

1. Take an encrypted logical backup of the staging database with `scripts/ops/db-backup.cjs`, following `docs/operations/backup-and-restore.md`. The key comes from the password manager.
2. Verify the restore into a new local disposable cluster with `scripts/ops/db-restore-verify.cjs --manifest <manifest>`. All checks must pass.
3. **Tooling precondition:** `db-backup.cjs` refuses when pg_dump is older than the server. This machine has pg_dump 18.6 and staging runs 18.7, so 18.7 or later client tools must be installed first. This guard was added on 2026-12-09.
4. Record the manifest name and the checks result as evidence. Without a verified backup, stop.

## 5. Deployment (staging only) 🔒

Use the same method as `599ab2e`: a one-off deploy of the pushed head to service `email-campaign-staging` in environment `staging`, never `production`.

- The Railway CLI is linked to production. Always pass `-e staging -s email-campaign-staging`, and never relink.
- A one-off deploy is replaced by the next deploy from the branch staging follows (`main`), so no merge to `main` may happen while staging verification runs.

The code and the migrations must go out **together** (§6). `20261212120000` must run before anyone is given the new Editor role.

## 6. Migration order and execution 🔒

| Order | Migration | Effect | Rows changed | Lock |
|---|---|---|---|---|
| 1 | `20261212120000_company_roles` | Company `EDITOR` memberships and pending company `EDITOR` invitations become `CAMPAIGN_MANAGER` | company rows only (expected: the existing QA companies' employees, if any) | 5 s `lock_timeout`, one DO block |
| 2 | `20261213120000_company_independent_sending` | Six column defaults (`CompanySendingPolicy.defaultCanSend/defaultRequiresApproval`, `CompanyMemberSettings.canSend/requiresApproval`, `CompanyInvitationTerms.canSend/requiresApproval`) | **none** | metadata only, 5 s `lock_timeout` |
| 3 | `20261214120000_company_contact_locks` | Two new empty tables `CompanyContactLock`, `CompanyContactLockItem` (D-C6) and their foreign keys | **none** | brief lock on `Workspace` for the foreign key, 5 s `lock_timeout` |
| 4 | `20261215120000_company_privacy_closure` | Nullable columns: `Suppression.addedBy`; `CompanyContactLock.duplicatesResolvedBy/At`, `resolvedContacts`, `mergedContacts`; `CompanyContactLockItem.outcome`, `mergedInto`, `resolvedAt` (D-C6-A, D-C7) | **none** | metadata only, 5 s `lock_timeout` |

**Execution:** run `npx prisma migrate deploy` against the staging `DATABASE_URL` (migration role), as was done for the 25 existing migrations.

**Timestamps:** the dates (12 and 13 December) are later than today on purpose.

- This repository numbers migrations as consecutive `YYYYMMDD120000` "slots", not as wall-clock dates. The earlier slots were also committed ahead of their dates: `20261208…` through `20261210…` were committed on 2026-12-07.
- Prisma applies migrations in name order and never compares names with the clock. `migration-check` sorts by name too, and treats anything newer than its baseline as new, so these must be reviewed. They are.
- The new names sort after `20261211120000`, the last migration already applied in staging. A wall-clock rename (for example `20261209…`) would sort *before* applied migrations and break the order. **So they must not be renamed.**
- **Rule for every later migration, on any branch, including `main`:** its name must sort after `20261215120000`.

## 7. Verification after migration

1. `npx prisma migrate status` shows 29/29, with nothing pending or failed.
2. Read-only SQL on staging:
   - `SELECT count(*) FROM pg_tables WHERE schemaname='public'` gives 95 (93 today plus the two D-C6 tables);
   - `SELECT count(*) FROM "Suppression" WHERE "addedBy" IS NOT NULL` gives 0 (no existing row changed);
   - `SELECT column_name, column_default FROM information_schema.columns WHERE table_name IN ('CompanySendingPolicy','CompanyMemberSettings','CompanyInvitationTerms') AND column_name IN ('defaultCanSend','defaultRequiresApproval','canSend','requiresApproval')` gives `true`/`false` as expected;
   - `SELECT count(*) FROM "Membership" m JOIN "Workspace" w ON w.id=m."workspaceId" WHERE w.kind='COMPANY' AND m.role='EDITOR'` gives 0.
3. `staging-env-check` reports SAFE, and `CAMPAIGN_SENDING_SUSPENDED=true` still holds.
4. `GET /api/health` and `GET /api/health/ready` are 200 (`database: ok`). The company module stays **off** until S-h.
5. Compare stored `CompanySendingPolicy` and `CompanyMemberSettings` rows before and after: they must be identical. Export them read-only before step 6.

## 8. Rollback and recovery

- Both migrations are forward-only.
- **Defaults migration:** to revert it, set the six defaults back (`false`/`true`). No data is involved.
- **Roles migration:** to revert it, run the reverse `UPDATE` for company workspaces only (`CAMPAIGN_MANAGER` → `EDITOR`). This is exact only if nobody has yet been given the Campaign Manager or Editor role through the new screens. Otherwise, restore the §4 backup.
- **Code:** redeploy `599ab2e` (one-off deploy). `599ab2e` does not understand `CAMPAIGN_MANAGER`, `EDITOR` or `ANALYST` company roles, so roll back the roles migration first, or restore the backup.
- **Production** is never part of a rollback.

## 9. Environment prerequisites (unchanged from the staging readiness report, still 🔒)

These are steps S-a to S-i in `staging-verification-execution-plan.md`:

- the staging-only provider simulator and onboarding flags (S-c);
- holds asserted (S-d);
- `staging-env-check` (S-e);
- seeded test accounts (S-f), now also an Editor, an Analyst, and an Owner and Campaign Manager for "Solo QA";
- `PLATFORM_ADMIN_USER_IDS` (S-g);
- module on (S-h);
- second backup (S-i).

Still unconfirmed: the staging frontend and public API address (B4, B5) and Railway PR environments (B7).

## 10. Sending suspension (must hold throughout)

- `CAMPAIGN_SENDING_SUSPENDED=true` and `ENABLE_CAMPAIGN_SENDING=false` stay in place for the whole of V1–V22.
- **Nothing in V1–V22 needs real sending.** Every "send" check expects the plain *sending is paused* refusal, with no `CampaignSendJob` created.
- **Two different gates are tested, and they must not be confused:**
  - **Campaign approval** is a company workflow step: "Get ready to send" or "Ask for approval". It decides whether this version of this campaign may go out. D-C3 makes it automatic for independent Campaign Managers.
  - **Technical sending authorization** is platform and engine controls: global and company suspension, platform approval of the company (K-S3), domain verification, sender confirmation and grants, limits, suppression. It decides whether anything can leave the platform at all. D-C3 changes none of these.

  V21 shows that the approval gate is open while the technical gate stays closed.

## 11. Execution sequence

1. **S-a** (read-only confirmation).
2. **§4 backup** 🔒.
3. **Deploy and migrate together** 🔒 (§5–§7, step S-j).
4. **S-c to S-e** 🔒.
5. **S-f, S-g** 🔒.
6. **S-h** 🔒 (module on).
7. **V1–V16** in order. Phase C variants:
   - V4 still invites Employee A *with* "needs approval", which is an explicit restriction;
   - V7 now covers the Owner as well as Admin.
8. **V18–V22.**
9. **S-i** 🔒.
10. **V17** (re-check isolation and production, last).

Each FAIL stops the sequence. It is logged as a defect, fixed locally with a regression test, and the affected V-checks are re-run after a new approval.

## 12. Coverage map (required areas → checks)

| Area | Checks |
|---|---|
| Existing workspace compatibility | V14 (module off, legacy screens), V17, V22 |
| Domain setup | V2 |
| Team onboarding | V1, V4, V18, V21 |
| All five roles | V1–V4 (Owner, Admin, Campaign Manager as Employee A/B), V18 (Editor, Analyst) |
| Contact privacy | V6, V7 |
| Sharing and revocation | V7a, V19 |
| Campaign Manager independent sending | V21 |
| Campaign approvals | V9 (admin approval for a restricted person), V21 (self-approval) |
| Scheduling | V15, V21 |
| Sending authorization (technical) | V3, V9, V16, V21 (suspension), V14 (engine refuses with module off) |
| Campaign deletion | V23 (below) |
| CSV export | V20 |
| Audit logging | V1, V11, V16, V19, V20 |
| Cross-company security | V6, V12, V20 |
| Existing company defaults | V22 |
| Migration execution and validation | S-j and §7 |

**Added V23 (campaign deletion), part of this package:**

- **Preconditions:** V21.
- **Account:** Campaign Manager C.
- **Steps:** delete a never-sent draft; try to delete the campaign from V21; as Analyst N, try to delete any campaign.
- **Expected:**
  - the draft is gone from every screen, and an "… deleted the campaign" entry appears in activity;
  - the sent or attempted campaign is refused with a plain message;
  - the Analyst gets no delete button, and the API returns 403.
- **Evidence:** screenshots, activity entry.
- **Cleanup:** none needed.
- **Real sending:** prohibited.

## 13. Evidence and cleanup

**Evidence, per check:**

- screenshots;
- API status and code for every refusal;
- activity and audit-log entries;
- `CampaignSendJob` and `CampaignRecipient` counts before and after any send attempt (they must be unchanged);
- downloaded CSV files, kept outside the repository and deleted after review;
- the §7 SQL output.

Results go only into the "Actual" and "Evidence" columns of `staging-verification-execution-plan.md`, never from local runs.

**Per-check cleanup and real-sending status:**

| Check | Cleanup | Real sending |
|---|---|---|
| V1–V5 | Keep (later checks reuse the data) | Prohibited |
| V6–V8 | Keep; restore any do-not-email test entries | Prohibited |
| V9, V15 | Cancel the test campaigns | Prohibited; refusal expected |
| V10, V11, V11a | Keep the audit trail; nothing to undo | Prohibited |
| V12 | Turn the authenticator requirement off again | Prohibited |
| V13 | None | Prohibited |
| V14 | Set `COMPANY_MODULE_ENABLED` back (🔒, its own approval) | Prohibited |
| V16 | Leave addresses confirmed. Before any future lifting of the hold, reset the staff confirmations (L2 caveat) | Prohibited |
| V18–V23 | Listed in `staging-verification-execution-plan.md` ("Accounts and cleanup for V18–V22") and above | Prohibited |
| V17 | None (read-only) | Prohibited |

## 14. If real sending is ever needed (NOT part of this package, NOT approved)

If you later want proof of actual delivery, a separate plan would need all of the following, each approved separately:

- an approved test provider account, not the production Resend account;
- a dedicated test subdomain;
- a single controlled recipient mailbox you own;
- the hold lifted on staging only, for a fixed window;
- a one-recipient campaign;
- the hold restored, and staff confirmations reset (L2) afterwards.

It is not prepared in detail here and must not run as part of V1–V23.

## 15. Approval wording

1. "Approved: commit the Phase C finalization (excluding `frontend/tsconfig.tsbuildinfo`)."
2. "Approved: push `company/phase-a` (updates draft PR #11; do not merge)."
3. "Approved: staging backup (§4), then a one-off deploy of `<sha>` to `email-campaign-staging` with the four Phase C migrations (S-j)."
4. "Approved: S-c to S-i as listed."
5. "Approved: run V1–V23 in staging."
6. "Approved: usability sessions with the six Phase C personas."
7. Decision: "Existing companies keep their stored sending settings" **or** "Admins of existing companies switch to the new defaults (per company, through Sending rules)."
