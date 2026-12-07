# Company Campaign Sending: Migration, Backup and Staging Plan (Phase B)

**Status:** plan only, prepared 2026-12-07. **Nothing in this document has been run against staging or production.** Every step marked *Approval* needs the owner's explicit approval at the time it is run.

Migrations in scope (both on branch `company/phase-a`, never applied outside disposable test databases):

| Migration | What it does | Lock impact |
|---|---|---|
| `20261208120000_company_campaign_sending` | New company tables and nullable columns (Phase A1–A7) | New tables need no lock on existing data. Nullable `ADD COLUMN` takes a short metadata-only lock. |
| `20261209120000_company_contacts` | `Contact.ownerKey`, `CompanySendingPolicy.personContactLimit`, two new `Contact` indexes, drops the old contact unique index | Blocks writes and reads on `Contact` while it runs (see §1). |
| `20261210120000_company_list_names_reassignment` (Phase B, owner decisions O1 and O4) | `Segment.ownerKey` and `Segment.audienceChangedAt`; fills `ownerKey` for company lists; replaces the segment name key `(workspaceId, name)` with `(workspaceId, ownerKey, name)` | Blocks reads and writes on `Segment` briefly (see §1a). |

## 1. `20261209120000_company_contacts` in detail

```sql
ALTER TABLE "Contact" ADD COLUMN "ownerKey" TEXT NOT NULL DEFAULT '';
ALTER TABLE "CompanySendingPolicy" ADD COLUMN "personContactLimit" INTEGER;
CREATE UNIQUE INDEX "Contact_workspaceId_normalizedEmail_ownerKey_key" ON "Contact"("workspaceId","normalizedEmail","ownerKey");
CREATE INDEX "Contact_workspaceId_ownerKey_createdAt_idx" ON "Contact"("workspaceId","ownerKey","createdAt");
DROP INDEX "Contact_workspaceId_normalizedEmail_key";
```

### 1.1 Locks

| Statement | Lock on `Contact` | Effect if run alone |
|---|---|---|
| `ADD COLUMN ... NOT NULL DEFAULT ''` | ACCESS EXCLUSIVE | Metadata-only on PostgreSQL 11+ (constant default, no table rewrite). Very short, but it must wait for every running query on `Contact`, and every new query queues behind it. |
| `CREATE UNIQUE INDEX` / `CREATE INDEX` (not `CONCURRENTLY`) | SHARE | Reads continue. Inserts, updates and deletes wait until the build finishes. |
| `DROP INDEX` | ACCESS EXCLUSIVE | Very short. |

**Transaction behaviour.** Prisma sends each migration file as one script. PostgreSQL runs a multi-statement script as a single implicit transaction, which is why `CREATE INDEX CONCURRENTLY` cannot be placed in a multi-statement Prisma migration. So the ACCESS EXCLUSIVE lock from the first statement is **held until the whole migration commits**. For the full duration (column + two index builds + drop), **reads and writes on `Contact` both wait.** This should be confirmed in the staging rehearsal (§4, step S6) by watching `pg_locks`.

### 1.2 Measured duration (disposable local PostgreSQL 18, synthetic data)

Measured 2026-12-07 on a throwaway local cluster (port 55498, deleted afterwards) with a `Contact`-shaped table spread across 200 workspaces. Timings include about 150 ms of `psql` start-up per statement.

| Statement | 100,000 contacts (26 MB) | 1,000,000 contacts (263 MB) |
|---|---|---|
| `ADD COLUMN ownerKey` | 0.2 s | 0.2 s |
| `CREATE UNIQUE INDEX` (workspace, email, ownerKey) | 1.2 s | 7.1 s |
| `CREATE INDEX` (workspace, ownerKey, createdAt) | 0.6 s | 2.8 s |
| `DROP INDEX` old unique | 0.2 s | 0.2 s |
| **Whole migration (estimate: `Contact` unavailable)** | **about 2 s** | **about 10 s** |
| `CONCURRENTLY` alternative (both indexes) | 1.9 s, writes not blocked | 12.1 s, writes not blocked |

Lock behaviour was checked while the unique index built: a concurrent `SELECT` finished normally, and a concurrent `INSERT` was **blocked** (it hit a 200 ms `lock_timeout`).

**Expected production impact.** On 2026-11-29 the whole production database was 234 MB (see [backup-and-restore.md](../operations/backup-and-restore.md)). `Contact` is therefore well under the 1,000,000-row case, so the expected unavailability of `Contact` is **a few seconds at most**. The exact row count can be read through the read-only role *(Approval)* before the window:
`SELECT count(*), pg_size_pretty(pg_total_relation_size('"Contact"')) FROM "Contact";`

Sending is suspended on the platform, so no campaign traffic is affected. During the window, contact screens, imports, unsubscribes (`Contact` status update) and webhooks that update contacts wait for a few seconds and then continue. They are not lost: they wait on the lock and do not fail, unless a request's own timeout is shorter than the window.

### 1.3 Options

| Option | Downtime on `Contact` | Change needed | Recommendation |
|---|---|---|---|
| **A. Apply as written** in a quiet window, with sending suspended | A few seconds (estimate) | None | **Recommended** at the current data size. |
| B. Add `SET lock_timeout = '5s';` as the first line of the migration | Same. The migration fails fast instead of queueing behind a long query. | Edit the migration file. It has never been applied anywhere, so its checksum can still change. | Recommended addition if the owner agrees. If the timeout fires, nothing is applied and the deploy is simply repeated. |
| C. Split out the indexes: build both with `CREATE INDEX CONCURRENTLY` in two single-statement migrations first, then a third migration adds the column and drops the old index | Near zero (only the short ACCESS EXCLUSIVE steps) | Re-cut the migration into 3 files. The new unique index includes `ownerKey`, so the column must exist first: column, then concurrent index, then concurrent index, then drop. | Only needed if `Contact` grows past roughly 1M rows before release. |

### 1.4 Data safety

- No row is updated or deleted. Every existing contact gets `ownerKey = ''`.
- The new unique key `(workspaceId, normalizedEmail, ownerKey)` accepts exactly the rows the old `(workspaceId, normalizedEmail)` key accepted while every `ownerKey` is `''`. **The unique index build cannot fail on existing data**, because existing rows are already unique on the narrower key.
- The application code from this branch requires the migration. The current production code does not use `ownerKey`. It does use the old index name through the Prisma compound key `workspaceId_normalizedEmail`, so **the migration and the new code must be released together.** Old code against the new schema fails on contact upserts that use the old compound key (see §2, rollback).

## 1a. `20261210120000_company_list_names_reassignment`

```sql
ALTER TABLE "Segment" ADD COLUMN "audienceChangedAt" TIMESTAMP(3), ADD COLUMN "ownerKey" TEXT NOT NULL DEFAULT '';
UPDATE "Segment" s SET "ownerKey" = s."ownerUserId" FROM "Workspace" w
  WHERE w."id" = s."workspaceId" AND w."kind" = 'COMPANY' AND s."ownerUserId" IS NOT NULL;
CREATE UNIQUE INDEX "Segment_workspaceId_ownerKey_name_key" ON "Segment"("workspaceId","ownerKey","name");
DROP INDEX "Segment_workspaceId_name_key";
```

- **Locks:** same pattern as §1. One implicit transaction; ACCESS EXCLUSIVE on `Segment` until commit. `Segment` (recipient lists) is far smaller than `Contact`: one row per list, not per person. The window is expected to be well under a second.
- **Data change:** the `UPDATE` touches only lists in COMPANY workspaces that have an owner. The company module has never run in production, so it is expected to update **0 rows** there. Check before the window with `SELECT count(*) FROM "Segment" s JOIN "Workspace" w ON w.id = s."workspaceId" WHERE w.kind = 'COMPANY';` *(read-only, Approval)*.
- **Cannot fail on existing data:** every non-company list keeps `ownerKey = ''`, so the new key accepts exactly the rows the old key accepted. Company lists were already unique by name per workspace, so they are also unique per owner.
- **Shared-list names** are unique among shared lists by an application check under a per-company lock. A database partial index is not used, because Prisma cannot describe it and the migration check would report drift.
- **Rollback** (only while no two lists in one workspace share a name): `CREATE UNIQUE INDEX "Segment_workspaceId_name_key" ON "Segment"("workspaceId","name"); DROP INDEX "Segment_workspaceId_ownerKey_name_key"; ALTER TABLE "Segment" DROP COLUMN "ownerKey", DROP COLUMN "audienceChangedAt";` After per-owner names are in use, fix forward instead.
- Tested on disposable databases only: the isolated runner applies all 24 migrations, and the migration check passes (no drift).

## 2. Backup and recovery

### 2.1 Before the window *(each Approval)*

Production had **no backup of any kind** when last inspected (2026-11-29, [backup-and-restore.md](../operations/backup-and-restore.md)). Before any migration:

1. **Layer C off-platform encrypted backup** with `scripts/ops/db-backup.cjs` through the read-only `emailgenz_backup` role, then the documented **restore test** into a disposable database. Record the manifest (row counts, migration list).
2. If available on the plan, a **Railway on-demand backup** (`railway postgres pitr backup create --name pre-company-contacts ...`), and PITR if it has been enabled.
3. Record the starting state: `_prisma_migrations` list, `Contact` row count and size, the deployed commit.

### 2.2 Rollback and recovery options

| Situation | Action |
|---|---|
| Migration fails part-way (for example `lock_timeout`) | The implicit transaction rolls back, so nothing is applied. `_prisma_migrations` records a failed row. Run `prisma migrate resolve --rolled-back 20261209120000_company_contacts` *(Approval)*, fix the cause and deploy again. |
| Migration applied, new code misbehaves; the company module is still off (`COMPANY_MODULE_ENABLED=false`) | **Preferred:** keep the schema and fix forward. The schema is additive, and with the module off no company contact exists. |
| Migration applied, schema must be reversed (only while no company contact exists, i.e. every `ownerKey = ''`) | Reverse migration *(Approval)*: `CREATE UNIQUE INDEX "Contact_workspaceId_normalizedEmail_key" ON "Contact"("workspaceId","normalizedEmail");` (succeeds only while no two rows share workspace + email), then `DROP INDEX "Contact_workspaceId_ownerKey_createdAt_idx"; DROP INDEX "Contact_workspaceId_normalizedEmail_ownerKey_key"; ALTER TABLE "Contact" DROP COLUMN "ownerKey"; ALTER TABLE "CompanySendingPolicy" DROP COLUMN "personContactLimit";` Then redeploy the previous code and mark the migration rolled back. Check first: `SELECT count(*) FROM "Contact" WHERE "ownerKey" <> '';` must be 0. |
| Company contacts already exist | A reverse migration would collapse private contacts. **Do not reverse.** Fix forward, or restore from the pre-window backup into a new service and compare. |
| Data loss or corruption | Restore the Layer C backup into a **new** database (never over the live one), verify the manifest, then switch over with the owner. Use PITR to a point before the window if it is enabled. |

## 3. Staging deployment plan *(every step needs Approval; nothing has been done)*

Staging is the `staging` environment of the Railway project (seen with `railway environment list`). Staging deploys and migrations are **not** authorised by the Phase B approval.

> **Staging readiness review (2026-12-07):** see [staging-readiness-report.md](staging-readiness-report.md). It records read-only evidence that staging has its own database, secrets and origins, and no provider keys (§3 there). It also lists blockers B1–B7 found in this review, which are reflected below. Most important: staging currently deploys from `main`, its app has never built, and domain connection cannot finish without decision D1.

**Prerequisites**
- P1. The owner manually confirms that Railway **PR Environments** are off. That check is pending; no new PRs are opened until then.
- P2. The owner chooses how the branch reaches staging, for example a one-off `railway up` from the branch checkout, or a dedicated staging branch. Production must stay on `main`. **Finding:** the staging app service currently follows `main` too (same commit and time as production). A merge to `main` deploys both (readiness report B1).
- P2a. Fix the staging app service: root directory `backend`, start command `node dist/main.js`. All 7 recent builds failed at the repository root (B2). Add a staging-only Railway domain (B4).
- P2b. Staging frontend whose `API_PROXY_ORIGIN` is the staging domain, **never production** (B5).
- P2c. Decide how a test domain reaches *Connected* without a real provider (D1).
- P3. Confirm that staging uses its own database, and not production's. **Verified read-only on 2026-12-07** (readiness report §3.1). Re-run `scripts/ops/staging-env-check.cjs` before deploying; it must print SAFE.
- P4. Staging variables: `COMPANY_MODULE_ENABLED=true` (staging only), `CAMPAIGN_SENDING_SUSPENDED=true` (unchanged), `SENDER_CONFIRMATION_DURING_SUSPENSION=false` (unchanged), `COMPANY_STAFF_SENDER_CONFIRMATION=true` (staging only, **never production**), no real provider sending keys unless approved. `PLATFORM_ADMIN_USER_IDS` lists only the moderators.

**Steps**
- S1. Back up the staging database (Layer C script against staging) **and run the restore test**: readiness report §4, steps R1–R5. Not done; no evidence yet.
- S2. Record `_prisma_migrations`, `Contact` row count and size, and the deployed commit.
- S3. Deploy the branch commit to staging. `prisma migrate deploy` applies `20261208120000`, `20261209120000`, then `20261210120000`.
- S4. Watch the migration: duration, and `pg_locks` on `Contact` from a second read-only session. This confirms §1.1.
- S5. Confirm `_prisma_migrations` shows both migrations finished, and that `prisma migrate status` reports no drift.
- S6. Smoke test with the module **off**: legacy workspace contacts, imports, segments and campaigns behave as before. Legacy contact upserts use `ownerKey = ''`.
- S7. Turn the module **on** in staging only, then run the verification checklist (§4).
- S8. Leave the sending hold on throughout. No real campaign is sent.

## 4. Staging verification checklist

| # | Check | Expected |
|---|---|---|
| V1 | Platform staff grant early access to a test company | Company tabs unlock. Grant visible in the audit log. |
| V2 | Connect a test domain (DNS records shown, checks run) | Connected after the records are published. No sending. |
| V3 | Create and confirm a sender address; give it to an employee | The employee sees it as usable. |
| V4 | Invite an employee with permissions and limits; accept | Settings match the invitation. |
| V5 | Employee adds a contact, imports a CSV (BOM, quotes, duplicates) and an XLSX | Counts and skipped-row reasons match the file. Agreement recorded. |
| V6 | Second employee: cannot see the first employee's contacts, lists or campaigns | 404 / not listed. |
| V7 | Admin "everyone's contacts" view is read-only. The admin cannot pick an employee's private list for a campaign. | `LIST_NOT_VISIBLE`. |
| V8 | Do-not-email: add (employee), view and remove manual entries (admin); a test unsubscribe cannot be removed | `SUPPRESSION_PERMANENT`. |
| V9 | Campaign: write, request approval, approve, attempt to send | Refused with the platform hold message. **No job is created.** |
| V10 | Demote an admin who shares a list | The list becomes private. |
| V11 | Remove a member with reassignment | Contacts and lists move; moved lists are private and renamed if the name is taken. Approved and scheduled campaigns on the new owner's lists go back to draft with an explanation. |
| V11a | Two employees create private lists with the same name; an admin tries to share a list whose name another shared list uses | Both private lists allowed; sharing refused with a plain message |
| V12 | Workspace "require an authenticator" policy on the company | Members without an authenticator are refused on company screens. |
| V13 | Phone-size check of the Contacts and Lists screens | No sideways scrolling. |
| V14 | Turn the module off again | Company routes report the module is unavailable. Legacy screens are unchanged. |
| V15 | Schedule a campaign while sending is paused | Saved with the "sending is paused" explanation; no error; **no delivery job** (`CampaignSendJob` count unchanged) |
| V16 | Platform staff confirm a shared and a personal address (`POST /api/platform/company-addresses/:id/confirm`) | Both *Ready*; no email sent; entries in the company activity and the platform audit log. With `COMPANY_STAFF_SENDER_CONFIRMATION` unset, refused. |
| V17 | Re-run the isolation checks (readiness report §3.6) after deployment | `staging-env-check` SAFE; production deployment, variables and holds unchanged |

## 5. Production *(out of scope for Phase B)*

No production deployment, migration, real customer campaign, real sending or change to sending holds is part of Phase B. A production plan will follow the owner's production-ready rule (checklist plus a READY / NOT READY / CONDITIONAL verdict, then approval). It will reuse §1–§2 with the measured staging numbers.
