# Company Campaign Sending: Migration, Backup and Staging Plan (Phase B)

> **Phase C (2026-12-09).** Two further migrations follow the four above: `20261212120000_company_roles` (company `EDITOR` → `CAMPAIGN_MANAGER`, company rows only, idempotent, test C11) and `20261213120000_company_independent_sending` (six column defaults, no rows, idempotent, test C13). Repository total 27. Their timestamps are sequence slots, intentionally later than the calendar, and must not be renamed (they must sort after `20261211120000`, already applied in staging). Order, execution, verification and rollback: [phase-c-staging-execution-package.md](phase-c-staging-execution-package.md) §4–§8.

**Status:** plan only, prepared 2026-12-07, revised 2026-12-08. **Nothing in this document has been run against staging or production.** Every step marked *Approval* needs the owner's explicit approval at the time it is run. Staging is not deployed; no backup or restore test has been done.

Migrations in scope (all on branch `company/phase-a`, never applied outside disposable test databases):

| # | Migration | What it does | Tables locked (ACCESS EXCLUSIVE until commit) |
|---|---|---|---|
| 1 | `20261208120000_company_campaign_sending` | Enum `WorkspaceKind`; `Workspace.kind`; ownership and visibility columns on `Segment` and `Campaign`; six new company tables; indexes; foreign keys; CHECK constraints (Phase A1–A7) | `Workspace`, `Segment`, `Campaign` (plus write-blocking locks on `Membership`, `Invitation`) |
| 2 | `20261209120000_company_contacts` | `Contact.ownerKey`, `CompanySendingPolicy.personContactLimit`, two new `Contact` indexes, drops the old contact unique index | `Contact`, `CompanySendingPolicy` |
| 3 | `20261210120000_company_list_names_reassignment` (owner decisions O1 and O4) | `Segment.ownerKey`, `Segment.audienceChangedAt`; fills `ownerKey` for company lists; replaces the segment name key `(workspaceId, name)` with `(workspaceId, ownerKey, name)` | `Segment` |
| 4 | `20261211120000_company_private_contact_sharing` (PR review R-14; in the working tree, not yet committed) | `CompanyMemberSettings.contactsShared BOOLEAN NOT NULL DEFAULT false`, `contactsSharedAt TIMESTAMP(3)` | `CompanyMemberSettings` (company-only, empty in production) |

With all four, the repository has **25 migrations and 93 tables** (isolated runner and `migration-check.cjs`). Re-run both on the final commit; CI job **Database** runs the migration check.

## 0. Ordering and dependencies

`prisma migrate deploy` applies pending migrations in folder-name order, **each in its own transaction**, and stops at the first failure. Checked against the SQL:

| Migration | Uses objects created by | Verified from the SQL |
|---|---|---|
| `20261208120000` | Only pre-existing tables (`Workspace`, `Segment`, `Campaign`, `Membership`, `Invitation`) | FKs reference `Workspace(id)`, `Membership(workspaceId,userId)`, `Invitation(id)`, `Campaign(id,workspaceId)` |
| `20261209120000` | `20261208` (`CompanySendingPolicy`) | `ALTER TABLE "CompanySendingPolicy"`; `Contact` is pre-existing; drops pre-existing `Contact_workspaceId_normalizedEmail_key` |
| `20261210120000` | `20261208` (`Workspace.kind`, `Segment.ownerUserId`) | The `UPDATE` reads `w."kind"` and `s."ownerUserId"`; drops pre-existing `Segment_workspaceId_name_key` |
| `20261211120000` | `20261208` (`CompanyMemberSettings`) | `ALTER TABLE "CompanyMemberSettings"` only |

Every later migration depends only on earlier ones. Migrations 2, 3 and 4 do not depend on each other. The `20261211120000` file in the working tree matches the SQL above (checked 2026-12-08).

## 1. Locking per statement

General rules (PostgreSQL 11+; production and staging run `postgres-ssl:18`):
- `ADD COLUMN` with a constant default, or nullable, is metadata-only (no rewrite), but takes ACCESS EXCLUSIVE: it waits for every running query on the table, and every new query queues behind it.
- Prisma sends each migration file as one script, which PostgreSQL runs as one implicit transaction. So every lock is **held until that migration commits**. Confirm this in the staging rehearsal by watching `pg_locks`.
- Locks are released between migrations.

### 1.1 `20261208120000_company_campaign_sending`

| Statement | Lock | Cost |
|---|---|---|
| `CREATE TYPE "WorkspaceKind"` | None on tables | Instant |
| `ALTER TABLE "Workspace" ADD COLUMN "kind" … NOT NULL DEFAULT 'INDIVIDUAL'` | ACCESS EXCLUSIVE on `Workspace` | Metadata-only. **Almost every request reads `Workspace`, so most of the API waits until this migration commits.** |
| `ALTER TABLE "Segment"` / `"Campaign"` `ADD COLUMN ownerUserId, visibility DEFAULT 'COMPANY'` | ACCESS EXCLUSIVE on `Segment`, `Campaign` | Metadata-only |
| Six `CREATE TABLE` and their indexes | New objects only | Instant |
| `CREATE INDEX` on `Segment(workspaceId, ownerUserId)` and `Campaign(workspaceId, ownerUserId)` | SHARE (already covered by ACCESS EXCLUSIVE) | Full scan of each table |
| `ADD FOREIGN KEY` on the new tables | SHARE ROW EXCLUSIVE on the new table and on `Workspace`, `Membership`, `Invitation`, `Campaign` (blocks writes to them) | Validation scans only the new, empty tables: instant |
| `ADD CONSTRAINT … CHECK` on `Campaign` (`visibility`) and `Segment` (`visibility`) | ACCESS EXCLUSIVE | **Full scan of `Campaign` and of `Segment` to validate** (PR review R-3). Every existing row has `visibility='COMPANY'`, so validation cannot fail. |
| CHECKs on `CampaignAssignment`, `CompanyEntitlementGrant` | ACCESS EXCLUSIVE on new, empty tables | Instant |

Duration is driven by the two index builds and the two CHECK scans on `Campaign` and `Segment`. **Not measured.** Both tables hold one row per campaign or list, far fewer than `Contact`; read their row counts before the window (§2.1).

### 1.2 `20261209120000_company_contacts`

```sql
ALTER TABLE "Contact" ADD COLUMN "ownerKey" TEXT NOT NULL DEFAULT '';
ALTER TABLE "CompanySendingPolicy" ADD COLUMN "personContactLimit" INTEGER;
CREATE UNIQUE INDEX "Contact_workspaceId_normalizedEmail_ownerKey_key" ON "Contact"("workspaceId","normalizedEmail","ownerKey");
CREATE INDEX "Contact_workspaceId_ownerKey_createdAt_idx" ON "Contact"("workspaceId","ownerKey","createdAt");
DROP INDEX "Contact_workspaceId_normalizedEmail_key";
```

| Statement | Lock on `Contact` | Effect |
|---|---|---|
| `ADD COLUMN ... NOT NULL DEFAULT ''` | ACCESS EXCLUSIVE | Metadata-only; held to commit, so **reads and writes on `Contact` wait for the whole migration** |
| `CREATE UNIQUE INDEX` / `CREATE INDEX` (not `CONCURRENTLY`) | SHARE | Full scan and sort; the dominant cost |
| `DROP INDEX` | ACCESS EXCLUSIVE | Very short |
| `ALTER TABLE "CompanySendingPolicy"` | ACCESS EXCLUSIVE on a company-only table (empty in production) | Instant |

**Measured** (2026-12-07, disposable local PostgreSQL 18, synthetic `Contact`-shaped table across 200 workspaces; timings include about 150 ms of `psql` start-up per statement; Phase B report §10):

| Statement | 100,000 contacts (26 MB) | 1,000,000 contacts (263 MB) |
|---|---|---|
| `ADD COLUMN ownerKey` | 0.2 s | 0.2 s |
| `CREATE UNIQUE INDEX` (workspace, email, ownerKey) | 1.2 s | 7.1 s |
| `CREATE INDEX` (workspace, ownerKey, createdAt) | 0.6 s | 2.8 s |
| `DROP INDEX` old unique | 0.2 s | 0.2 s |
| **Whole migration (`Contact` unavailable)** | **about 2 s** | **about 10 s** |
| `CONCURRENTLY` alternative (both indexes) | 1.9 s, writes not blocked | 12.1 s, writes not blocked |

A concurrent `SELECT` finished during the unique index build; a concurrent `INSERT` was blocked (it hit a 200 ms `lock_timeout`).

**Production row counts are not known.** The only recorded figure is the whole production database at 234 MB on 2026-11-29 ([backup-and-restore.md](../operations/backup-and-restore.md)). Do not assume a `Contact` count: read it first (§2.1). Rule of thumb from the measurement: about 2 s per 100,000 contacts.

Options:

| Option | Downtime on `Contact` | Recommendation |
|---|---|---|
| **A. Apply as written** in a quiet window, with sending suspended | About 2 s per 100,000 contacts | **Recommended** while `Contact` is well under 1M rows |
| B. 5-second lock timeout | Same; fails fast instead of queueing behind a long query | **Implemented (D7, 2026-12-08)** in all four files: each migration is one `DO` block with `set_config('lock_timeout', '5s', true)`, so it is atomic and PostgreSQL's error reaches Prisma (staging-readiness §5.6). Combined with A. |
| C. Split into column, then `CREATE INDEX CONCURRENTLY` ×2 (single-statement migrations), then drop | Near zero | Only if `Contact` approaches 1M rows before release |

## 1a. `20261210120000_company_list_names_reassignment`

```sql
ALTER TABLE "Segment" ADD COLUMN "audienceChangedAt" TIMESTAMP(3), ADD COLUMN "ownerKey" TEXT NOT NULL DEFAULT '';
UPDATE "Segment" s SET "ownerKey" = s."ownerUserId" FROM "Workspace" w
  WHERE w."id" = s."workspaceId" AND w."kind" = 'COMPANY' AND s."ownerUserId" IS NOT NULL;
CREATE UNIQUE INDEX "Segment_workspaceId_ownerKey_name_key" ON "Segment"("workspaceId","ownerKey","name");
DROP INDEX "Segment_workspaceId_name_key";
```

- **Locks:** ACCESS EXCLUSIVE on `Segment` until commit; ACCESS SHARE on `Workspace` (read in the `UPDATE`). One unique index build over `Segment`. Expected well under a second at list-table sizes; not measured.
- **Data change:** only lists in COMPANY workspaces with an owner. The company module has never run in production, so it is expected to update **0 rows** there. Check first (§2.1).
- **Cannot fail on existing data:** non-company lists keep `ownerKey = ''`, so the new key accepts exactly what the old key accepted; company lists were already unique per workspace.
- **Shared-list names** are unique by an application check under a per-company lock (a partial index would show as drift).

## 1b. `20261211120000_company_private_contact_sharing`

```sql
ALTER TABLE "CompanyMemberSettings" ADD COLUMN "contactsShared" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "contactsSharedAt" TIMESTAMP(3);
```

- ACCESS EXCLUSIVE on `CompanyMemberSettings`, metadata-only (constant default, nullable column). The table is company-only and empty in production. Milliseconds; nothing outside the company module uses it.
- No data change; cannot fail on existing data.

## 2. Deployment, backup and recovery

### 2.1 Pre-checks *(read-only; Approval for database access)*

Run against the target database (staging over the tunnel; production through the read-only role):

```sql
SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY started_at;
SELECT 'Contact' t, count(*) FROM "Contact" UNION ALL SELECT 'Campaign', count(*) FROM "Campaign"
 UNION ALL SELECT 'Segment', count(*) FROM "Segment" UNION ALL SELECT 'Workspace', count(*) FROM "Workspace"
 UNION ALL SELECT 'Membership', count(*) FROM "Membership" UNION ALL SELECT 'Invitation', count(*) FROM "Invitation";
SELECT pg_size_pretty(pg_total_relation_size('"Contact"')), pg_size_pretty(pg_database_size(current_database()));
SELECT indexname FROM pg_indexes WHERE indexname IN ('Contact_workspaceId_normalizedEmail_key','Segment_workspaceId_name_key');  -- both must exist
```

- Expected pending: exactly the four migrations, with all 21 earlier ones finished (an empty staging database instead gets all 25, readiness report D-6).
- Estimate the window: about 2 s per 100,000 `Contact` rows, plus the `Campaign`/`Segment` scans. If `Contact` is near 1M rows, stop and reconsider option C.
- After `20261208` exists (staging rehearsal), also run `SELECT count(*) FROM "Segment" s JOIN "Workspace" w ON w.id = s."workspaceId" WHERE w.kind = 'COMPANY';` (expected 0 in production).

### 2.2 Quiet-window steps *(each Approval)*

1. **Pre-migration backup** (§2.4): encrypted Layer C backup **and a verified restore** completed, manifest recorded. No backup, no migration.
2. Record the starting state: `_prisma_migrations`, row counts of every table (from the manifest), deployed commit, holds (`CAMPAIGN_SENDING_SUSPENDED=true`, `PlatformSendingControl` global row).
3. Choose a low-traffic time. Sending stays suspended. In production, remember the trigger is the merge to `main` (Phase B report §16.5); production is **out of scope** here.
4. D7 is in the files (5-second lock timeout, staging-readiness §5.6). Use `node scripts/migrate-deploy.cjs` as the pre-deploy command so a failure is named and the recovery steps are printed.
5. Trigger the deploy. The pre-deploy step (`npx prisma migrate deploy`) applies the pending migrations; the new code starts only if they all succeed.
6. Watch from a second, read-only session:
   `SELECT pid, wait_event_type, state, now()-query_start AS age, left(query,80) FROM pg_stat_activity WHERE datname = current_database() AND state <> 'idle';`
   `SELECT relation::regclass, mode, granted FROM pg_locks WHERE relation IS NOT NULL ORDER BY relation;`
7. Run the post-migration checks (§2.3), then health and smoke tests.

**Abort criteria**

| Situation | Action |
|---|---|
| `lock_timeout` fires, or any migration errors | Its transaction rolls back; Prisma records a failed row; the deploy stops and the previous deployment keeps serving ([recovery-and-rollback.md](../operations/recovery-and-rollback.md)). Do not retry blindly. Confirm nothing of that migration was applied, then `prisma migrate resolve --rolled-back <name>` *(Approval)*, fix the cause, and redeploy in a later window. |
| A migration runs longer than about 60 s (several times the estimate) or a long-running blocker appears in `pg_stat_activity` | Owner decides: wait, or cancel the migration's backend (`pg_cancel_backend(pid)`), which rolls that migration back. Never `migrate reset` or `db push`. |
| Health check fails after start | Keep the schema; roll the code back (§2.6) or fix forward. |
| Any pre-existing table's row count changes unexpectedly | Stop; compare with the manifest; evaluate a restore into a **new** database. |
| A partial run (for example 1 and 2 applied, 3 failed) | The new code does not start; the old code keeps serving on the partly migrated schema, which it tolerates (§2.6). Resolve the failed one as above. |

### 2.3 Post-migration verification

`migration-check.cjs` runs only on disposable clusters, so on the target run its checks as queries:

| Check | Expected |
|---|---|
| `npx prisma migrate status` (target connection) | "Database schema is up to date", no failed or modified migration |
| `SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;` | **25**; the four new rows finished, none rolled back |
| `SELECT count(*) FROM pg_tables WHERE schemaname='public';` | **93** (including `_prisma_migrations`, as in `migration-check.cjs`) |
| `SELECT conname, convalidated FROM pg_constraint WHERE conname IN ('Campaign_visibility_check','Segment_visibility_check','CampaignAssignment_role_check','CompanyEntitlementGrant_source_check','CompanyEntitlementGrant_window_check');` | 5 rows, all validated |
| New indexes present: `Contact_workspaceId_normalizedEmail_ownerKey_key`, `Contact_workspaceId_ownerKey_createdAt_idx`, `Segment_workspaceId_ownerKey_name_key`, `Segment_workspaceId_ownerUserId_idx`, `Campaign_workspaceId_ownerUserId_idx`, `CampaignAssignment_campaignId_userId_key` | All present |
| Old indexes absent: `Contact_workspaceId_normalizedEmail_key`, `Segment_workspaceId_name_key` | Both absent |
| `information_schema.columns` for `CompanyMemberSettings.contactsShared`, `contactsSharedAt`, `Contact.ownerKey`, `Segment.ownerKey`, `Workspace.kind` | Present |
| Row counts of every pre-existing table | Equal to the pre-window manifest |
| `SELECT count(*) FROM "Contact" WHERE "ownerKey" <> '';` | 0 |
| `SELECT count(*) FROM "Segment" WHERE "ownerKey" <> '';` | Equals the company-list count from §2.1 (0 in production) |
| `GET /api/health` | `{"ok":true,"service":"email-saas-api"}` |
| Holds | `CAMPAIGN_SENDING_SUSPENDED=true`; `PlatformSendingControl` unchanged; in production `COMPANY_MODULE_ENABLED` and `COMPANY_STAFF_SENDER_CONFIRMATION` unset; `staging-env-check` **SAFE** |

### 2.4 Backup before the window *(each Approval)*

Production had **no backup of any kind** when last inspected (2026-11-29, [backup-and-restore.md](../operations/backup-and-restore.md)). Before any migration, in any environment:

1. **Layer C off-platform encrypted backup** with `scripts/ops/db-backup.cjs` (read-only `emailgenz_backup` role, or the owner credentials over the tunnel where the role does not exist), then the **restore test** with `db-restore-verify.cjs` into a disposable database. All five checks must pass (checksum, decryption, `pg_restore`, migrations and row counts, constraints). Record the manifest.
2. If available on the plan, a **Railway manual backup** of the database service, and PITR if it has been enabled.
3. Keep the encrypted file and manifest outside the repository.

### 2.5 What can and cannot be undone

| Situation | Action |
|---|---|
| Migration fails part-way | Automatic: that migration's transaction rolls back (§2.2). |
| Applied; new code misbehaves; company module still off | **Preferred: keep the schema and fix forward.** All four migrations are additive for existing data. |
| `20261211` must be reversed | `ALTER TABLE "CompanyMemberSettings" DROP COLUMN "contactsShared", DROP COLUMN "contactsSharedAt";` Loses members' sharing choices; harmless while the table is empty. |
| `20261210` must be reversed (only while no two lists in one workspace share a name) | `CREATE UNIQUE INDEX "Segment_workspaceId_name_key" ON "Segment"("workspaceId","name"); DROP INDEX "Segment_workspaceId_ownerKey_name_key"; ALTER TABLE "Segment" DROP COLUMN "ownerKey", DROP COLUMN "audienceChangedAt";` After per-owner names are in use, fix forward. |
| `20261209` must be reversed (only while `SELECT count(*) FROM "Contact" WHERE "ownerKey" <> ''` is 0) | `CREATE UNIQUE INDEX "Contact_workspaceId_normalizedEmail_key" ON "Contact"("workspaceId","normalizedEmail"); DROP INDEX "Contact_workspaceId_ownerKey_createdAt_idx"; DROP INDEX "Contact_workspaceId_normalizedEmail_ownerKey_key"; ALTER TABLE "Contact" DROP COLUMN "ownerKey"; ALTER TABLE "CompanySendingPolicy" DROP COLUMN "personContactLimit";` |
| `20261208` must be reversed (only after 2–4 are reversed and no company data exists) | Drop the six company tables, the CHECKs, `Segment`/`Campaign` `ownerUserId` and `visibility`, `Workspace.kind`, then `DROP TYPE "WorkspaceKind"`. Write and review the exact script at the time. |
| Company contacts or lists already exist | **Do not reverse**: it would collapse private contacts and per-owner list names. Fix forward, or restore the pre-window backup into a new service and compare. |
| Data loss or corruption | Restore the Layer C backup into a **new** database (never over the live one), verify the manifest, then switch over with the owner. PITR if enabled. |

Every reversal also needs `prisma migrate resolve --rolled-back <name>` and the previous code redeployed. Each is a separate *Approval*.

### 2.6 Code and schema compatibility

- **New code requires all four migrations.** Its Prisma client selects the new columns, so it must never start on an unmigrated database. The pre-deploy step guarantees the order.
- **Old code (`main`) on the migrated schema is expected to work.** New columns are nullable or defaulted; the dropped unique indexes are replaced by indexes with the same leading columns; `git grep` on `main` finds no `upsert` or `ON CONFLICT` on `Contact` or `Segment` and no use of a Prisma error's index name; `findUnique` on `workspaceId_normalizedEmail` runs as an ordinary indexed query. This **corrects** the earlier statement in this plan that old code fails on contact upserts. It is based on reading the code, **not tested**: confirm it in staging by redeploying the previous commit after migration *(Approval, optional rehearsal)*.
- So a code rollback does not require a schema rollback. Prefer it over reversing migrations.

## 3. Staging deployment plan *(every step needs Approval; nothing has been done)*

Staging is the `staging` environment of the Railway project. Staging deploys and migrations are **not** authorised by the Phase B approval. The ordered, approval-gated checklist is in [staging-readiness-report.md](staging-readiness-report.md) §9; blockers B1–B8 and decisions D1–D8 are in §2, §2a and §6 there.

**Prerequisites**
- P1. Owner confirms Railway **PR Environments** are off (B7).
- P2. Staging source branch `company/phase-a` (D2). Production stays on `main`. Staging currently follows `main` (B1).
- P2a. Staging service: root directory `backend`, build `npm run build`, start `node dist/main.js`, pre-deploy `npx prisma migrate deploy` (production's confirmed value); staging-only Railway domain (B2, B4).
- P2b. Staging frontend whose `API_PROXY_ORIGIN` is the staging domain, **never production** (B5, D3).
- P2c. Domain connection without a real provider (D1); test accounts without account email (B8, D6).
- P2d. Migration files final: done (D7 `DO` blocks, 2026-12-08). They must not change after any environment applies them.
- P3. `staging-env-check.cjs` prints **SAFE** immediately before deploying.
- P4. Staging variables per readiness report §2a, including `COMPANY_STAFF_SENDER_CONFIRMATION=true` (staging only; the server refuses it in production).

**Steps**
- S1. Back up the staging database and run the restore test (readiness report §4, R1–R5). Not done.
- S2. Record `_prisma_migrations`, row counts, size and deployed commit (§2.1). If the database is empty, all 25 migrations will apply.
- S3. Deploy the recorded branch commit to staging. `prisma migrate deploy` applies `20261208120000`, `20261209120000`, `20261210120000`, `20261211120000` in that order.
- S4. Watch duration and `pg_locks` (§2.2 step 6); this confirms §1.
- S5. Post-migration verification (§2.3).
- S6. Smoke test with the module **off**: legacy contacts, imports, segments and campaigns behave as before (`ownerKey = ''`).
- S7. Turn the module **on** in staging only, then run the verification checklist (§4).
- S8. Leave the sending hold on throughout. No real campaign is sent.
- S9. Second backup and restore test with data (readiness report §9, step 17).

## 4. Staging verification checklist

| # | Check | Expected |
|---|---|---|
| V1 | Platform staff grant early access to a test company | Company tabs unlock. Grant visible in the audit log. |
| V2 | Connect a test domain (DNS records shown, checks run) | Connected after the records are published (ownership, DMARC and the two simulator records). No sending. Needs the D1 simulator enabled in staging. |
| V3 | Create and confirm a sender address; give it to an employee | The employee sees it as usable. |
| V4 | Invite an employee with permissions and limits; accept | Settings match the invitation. |
| V5 | Employee adds a contact, imports a CSV (BOM, quotes, duplicates) and an XLSX | Counts and skipped-row reasons match the file. Agreement recorded. |
| V6 | Second employee: cannot see the first employee's contacts, lists or campaigns | 404 / not listed. |
| V7 | Admin "everyone's contacts" view is read-only. The admin cannot pick an employee's private list for a campaign. | `LIST_NOT_VISIBLE`. |
| V7a | Employee private-contact sharing (`contactsShared`, migration 4, R-14) | Off by default: admins cannot see the employee's private contacts, and admins or collaborators cannot send the employee's campaigns to the employee's private lists. After the employee turns sharing on: admins see them read-only, and that dispatch is allowed. |
| V8 | Do-not-email: add (employee), view and remove manual entries (admin); a test unsubscribe cannot be removed | `SUPPRESSION_PERMANENT`. |
| V9 | Campaign: write, request approval, approve, attempt to send | Refused with the platform hold message. **No job is created.** |
| V10 | Demote an admin who shares a list | The list becomes private. |
| V11 | Remove a member with reassignment | Contacts and lists move; moved lists are private and renamed if the name is taken. Approved and scheduled campaigns on the new owner's lists go back to draft with an explanation. |
| V11a | Two employees create private lists with the same name; an admin tries to share a list whose name another shared list uses | Both private lists allowed; sharing refused with a plain message |
| V12 | Workspace "require an authenticator" policy on the company | Members without an authenticator are refused on company screens, including percent-encoded ids (R-1). |
| V13 | Phone-size check of the Contacts and Lists screens | No sideways scrolling. |
| V14 | Turn the module off again | Company routes report the module is unavailable; the engine refuses company dispatch (R-2). Legacy screens are unchanged. |
| V15 | Schedule a campaign while sending is paused | Saved with the "sending is paused" explanation; no error; **no delivery job** (`CampaignSendJob` count unchanged) |
| V16 | Platform staff confirm a shared and a personal address (`POST /api/platform/company-addresses/:id/confirm`) | Both *Ready*; no email sent; entries in the company activity and the platform audit log. With `COMPANY_STAFF_SENDER_CONFIRMATION` unset, refused. |
| V17 | Re-run the isolation checks (readiness report §3.6) after deployment | `staging-env-check` SAFE; production deployment, variables and holds unchanged |

## 5. Production *(out of scope for Phase B)*

No production deployment, migration, real customer campaign, real sending or change to sending holds is part of Phase B. A production plan will follow the owner's production-ready rule (checklist plus a READY / NOT READY / CONDITIONAL verdict, then approval). It will reuse §0–§2 with the measured staging numbers and production row counts read under approval.
