# Database backup and restore

Production data lives in one PostgreSQL 18 database: the Railway `Postgres` service in the
`campaignos-production` project. It is about 234 MB on a 5 GB volume and has no public endpoint.

## Current state (inspected 2026-11-29)

| Check | Result |
| --- | --- |
| Automatic backup schedule | None configured |
| Existing backups | None |
| Point-in-time recovery (PITR) | Disabled; no storage bucket |
| Off-platform copy | None |

**Production currently has no backup of any kind.** Until the steps below are approved and
completed, losing the volume or the project means losing all customer data.

## Backup design: three independent layers

| Layer | What | Protects against | Restore goes to | Retention |
| --- | --- | --- | --- | --- |
| A. Railway scheduled backups | Volume snapshots, daily + weekly + monthly | Bad migration, accidental deletion | The same service (remounts a new volume) | 6 days daily, 27 days weekly, 89 days monthly |
| B. Railway PITR | Continuous WAL archive: weekly full backup, daily differential | Mistakes that are noticed hours later; restore to any second | A **new** sibling service; the source is never touched | About 4 weeks |
| C. Off-platform encrypted logical backup | `pg_dump` through the read-only `emailgenz_backup` role, AES-256-GCM | Loss of the Railway project or account, or a mistake that wipes Railway backups ("wiping a volume deletes all backups") | Any PostgreSQL 18 server; verified locally | 7 daily, 4 weekly, 12 monthly, plus one before every production migration |

Layer A alone is not enough: its restore remounts the live service, so it cannot be tested
safely, and it disappears with the volume. Layer C is the only copy that lives outside Railway.

## One-time setup (each step needs owner approval)

1. **Take an on-demand backup now:**
   `railway postgres pitr backup create --name pre-phase5 -s Postgres -e production`
2. **Turn on the schedule:**
   `railway postgres pitr schedule set --daily --weekly --monthly -s Postgres -e production`
3. **Enable PITR.** This creates a Railway bucket, sets `WAL_ARCHIVE_*` variables and
   **redeploys Postgres, restarting the database for a short time.** Do it in a quiet period;
   campaign sending is already suspended.
   `railway postgres pitr enable -s Postgres -e production`
   The restore window starts at the first backup taken after enabling; it does not cover earlier
   history.
4. **Create the read-only roles.** See [readonly-database-access.md](readonly-database-access.md).
5. **Generate the backup encryption key once:**
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
   Store it in the team password manager as **EmailGenZ backup encryption key**. Without this key
   no Layer C backup can be restored, so store it in at least two places.

Hobby-plan eligibility for scheduled backups and PITR is not documented. The commands report an
error if the plan does not include them; in that case upgrade the plan or rely on Layer C.

## Taking an off-platform backup (Layer C)

From a machine with PostgreSQL 18 client tools (`PG_BIN` if they are not in the default location):

> **Client version guard (2026-12-09).** `db-backup.cjs` refuses to run when `pg_dump` is older than
> the server by major **or minor** version (for example pg_dump 18.6 against an 18.7 server); a newer
> `pg_dump` is accepted. There is no override, and nothing is written when it refuses. See the
> `pg_attver` note under "Verifying a backup" for why.

```powershell
# 1. Private tunnel to the database (no public endpoint is created). Leave it running.
railway connect Postgres -e production --ssh --tunnel-only --port 6543

# 2. In a second terminal: credentials come from the password manager, never typed into chat or docs.
$env:BACKUP_DATABASE_URL   = "postgresql://emailgenz_backup:<password>@127.0.0.1:6543/railway"
$env:BACKUP_ENCRYPTION_KEY = "<key from password manager>"
cd backend
node scripts/ops/db-backup.cjs --out D:\EmailGenZ-Backups --label production
Remove-Item Env:BACKUP_DATABASE_URL, Env:BACKUP_ENCRYPTION_KEY
```

This writes `emailgenz-production-<UTC time>.dump.enc` and a `.manifest.json` next to it.

- The script works in a single **read-only** transaction and writes nothing to production.
- Row counts, migration list and dump all come from one snapshot, so the manifest describes
  exactly what is in the file.
- It refuses to write unencrypted output, and refuses to write anywhere inside the git
  repository.

Copy both files to the off-site location the owner chooses, such as a company cloud drive
folder with restricted access. Never copy them into the repository, chat or e-mail.

## Verifying a backup (restore test)

Run this for **every** Layer C backup before trusting it, and at least monthly as a drill:

```powershell
$env:BACKUP_ENCRYPTION_KEY = "<key>"
node scripts/ops/db-restore-verify.cjs --manifest D:\EmailGenZ-Backups\emailgenz-production-<time>.manifest.json
```

This restores into a **new, private, local** PostgreSQL cluster on port 55433. It never
connects to production or to port 5432. It passes only if all of these hold:

1. The file checksum matches the manifest (no storage or transfer corruption).
2. Decryption authenticates (wrong key or any altered byte fails).
3. The dump converts to SQL (`pg_restore -f`) and that script runs into an empty database in
   **one transaction**, stopping at the first error (`psql -v ON_ERROR_STOP=1 --single-transaction`).
   A staging backup taken with this machine's pg_dump **18.6** against Railway's PostgreSQL
   **18.7** contained one `ALTER TABLE ONLY … ALTER COLUMN … SET (pg_attver=N);` per column (971),
   and PostgreSQL 18.6 rejects that option. What was observed: an 18.7 server accepts the option
   and appears to set its own value on columns; a backup taken with pg_dump 18.7 from an 18.7
   server (CI drill) contained none. The **likely** cause is therefore the older pg_dump minor
   version writing a setting that 18.7's own pg_dump leaves out; this is not confirmed, and the
   origin of `pg_attver` is **unconfirmed** (our migrations do not create it). New backups are
   protected by the client version guard above. To still verify backups made this way, only the
   exact statements
   `ALTER TABLE ONLY <table> ALTER COLUMN <column> SET (pg_attver=N);` are removed first, and only
   for tables the same script created; COPY data is never touched
   (`scripts/ops/restore-filter.cjs`). The report gives the number removed
   (`checks.excludedStatements.count`). Any other error, including any other column option,
   still fails. The encrypted backup file is never modified.
4. The applied migrations, the table set and **every table's row count** equal the manifest.
   `--expect-tables N` and `--expect-migrations N` also assert the totals.
5. Every constraint is restored and validated.
6. When the backup holds exactly the repository's migrations, the restored schema has no drift
   from `prisma/schema.prisma`.

It also lists any repository migrations the backup does not contain, which shows whether the
current code can run against it.

Add `--check-keys`, with the four application keys from the password manager in `KEYCHECK_*`
variables, to prove those keys still decrypt **every** encrypted value in the backup and
re-create every unsubscribe token. It also lists any key id that is used but missing. The
values are decrypted in memory, and only counts and fingerprints are printed. See
[production-approval-plan.md](production-approval-plan.md) step S5. The restored copy is deleted afterwards (`--keep` retains it
for investigation; delete it when done). A `.restore-verify-*.json` report, containing no
customer data, is written next to the manifest. Keep it as evidence.

Testing the PITR layer: restore to a sibling service, check it, then delete the sibling:

```powershell
railway postgres pitr restore -s Postgres -e production --at 1h --new-service-name postgres-restore-test
```

Check the sibling's row counts with the read-only role, then delete the sibling service. The
sibling service is created in the production environment but is not connected to the app. This
step needs approval because it adds a service.

## Restoring production (real incident)

Follow [recovery-and-rollback.md](recovery-and-rollback.md#3-database-restore). Short version:

1. Keep `CAMPAIGN_SENDING_SUSPENDED=true`.
2. Restore to a **new** service, either with PITR or by loading a Layer C file.
3. Verify it.
4. Repoint `DATABASE_URL`.
5. Redeploy.
6. Reconcile sending against provider logs before any send is resumed.

## Tooling and evidence

| File | Purpose |
| --- | --- |
| `backend/scripts/ops/db-backup.cjs` | Encrypted, snapshot-consistent logical backup |
| `backend/scripts/ops/db-restore-verify.cjs` | Restore into a new disposable cluster and prove completeness |
| `backend/scripts/ops/backup-format.cjs` | AES-256-GCM envelope (key fingerprint only in the manifest) |
| `backend/scripts/ops/backup-drill.cjs` | End-to-end drill on synthetic data; runs in CI (job **Database**) |

Local drill result on 2026-11-30: **15/15 checks passed.** The drill:

- backed up 85 tables through the read-only `emailgenz_backup` role, encrypted;
- restored into a second new cluster with 229 rows, every table matching and 880 constraints valid;
- decrypted every encrypted value in the restore with the right keys (SMTP credentials under two
  key generations, an MFA secret, a queued account email), and caught a wrong MFA key;
- showed that writes made after the backup were correctly absent from the restore;
- rejected a wrong key, a missing key, a single flipped bit, a flipped bit with a forged
  manifest, a plaintext output and an output inside the repository.
