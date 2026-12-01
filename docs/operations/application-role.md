# Application database role (least privilege)

Until this change, the running backend connects to PostgreSQL as `postgres`, the superuser that
also owns the schema and runs migrations. A bug or an injection in the application could
therefore alter or drop tables, create roles, or read server files. This change separates the two:

| Connection | Variable | Role | Used by |
| --- | --- | --- | --- |
| Application | `DATABASE_URL` | `emailgenz_app` | The running backend (Prisma client) |
| Migrations | `MIGRATION_DATABASE_URL` | `postgres` (owner) | The pre-deploy step only (`node scripts/migrate-deploy.cjs`) |
| Inspection / backups | (operator only) | `emailgenz_readonly` / `emailgenz_backup` | People and `db-backup.cjs` ([readonly-database-access.md](readonly-database-access.md)) |

## What `emailgenz_app` can and cannot do

Defined in `backend/scripts/ops/sql/app-role.sql` (idempotent; run as the owner).

**Can** (everything the application does):

- `SELECT, INSERT, UPDATE, DELETE` on every application table (84 today);
- `SELECT` only on `_prisma_migrations` (read by the startup and readiness checks);
- `USAGE, SELECT` on the id sequence(s) (`nextval`, not `setval`);
- `EXECUTE` on the schema's 9 trigger functions. They run with the caller's rights (none is
  `SECURITY DEFINER`), and they write to other tables (analytics outbox, automation events,
  contact suppression sync), which the table grants cover;
- row locks (`FOR UPDATE`, `SKIP LOCKED`), advisory locks, `SET LOCAL` timeouts, `LISTEN`;
- tables created by future migrations: granted automatically (default privileges for the owner).

**Cannot** (verified by `app-role-drill.cjs`, 47 checks, and in CI):

- create, alter or drop tables, indexes, triggers, functions or schemas; `TRUNCATE`;
- write `_prisma_migrations`; `setval`;
- create roles or databases, make itself superuser, `SET ROLE` to the owner;
- run programs (`COPY … PROGRAM`) or read server files;
- own anything; it has no `CREATE` on the database or the schema.

The drill also runs the real Prisma client as `emailgenz_app` (create, update, transaction with
`SET LOCAL` and an advisory lock, delete) and proves the migration wrapper uses the owner connection
while the app uses `emailgenz_app`.

## How migrations keep the owner

The pre-deploy command becomes `node scripts/migrate-deploy.cjs`:

- With `MIGRATION_DATABASE_URL` set, it runs `prisma migrate deploy` with that connection.
- Without it, it uses `DATABASE_URL`, exactly as `npx prisma migrate deploy` did. Other
  environments, CI and local development are unchanged.
- It refuses to migrate as `emailgenz_app` (that would fail on the first DDL statement).
- It never prints a connection string; it logs the variable used and the role name.

## Production change

### Variables (service `email-campaign`, environment `production`)

| Variable | Before | After |
| --- | --- | --- |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (reference to the owner connection) | `postgresql://emailgenz_app:${{EMAILGENZ_APP_DB_PASSWORD}}@${{Postgres.PGHOST}}:${{Postgres.PGPORT}}/${{Postgres.PGDATABASE}}` |
| `MIGRATION_DATABASE_URL` | not set | `${{Postgres.DATABASE_URL}}` (the same owner reference) |
| `EMAILGENZ_APP_DB_PASSWORD` | not set | 40 random URL-safe characters, generated and set through stdin; never printed |

Nothing else changes. The owner credentials stay where they are (Postgres service variables), and
are now referenced only by `MIGRATION_DATABASE_URL`. The owner URL has no query parameters, so the
new URL keeps the same host, port and database with no options lost.

Service setting: pre-deploy command `npx prisma migrate deploy` → `node scripts/migrate-deploy.cjs`.

### Sequence

Each step is verified before the next; any failure stops the sequence (rollback below).

1. **Pre-checks.** CI green on the release commit (deploy gate DEPLOY ALLOWED); `/api/health`
   200; environment snapshot taken; `CAMPAIGN_SENDING_SUSPENDED=true`.
2. **Fresh encrypted backup** (S5 procedure) and restore verification with the key check.
3. **Create the role** through the tunnel as the owner: `app-role.sql`, then set the password as a
   SCRAM verifier (the password is generated locally, stored DPAPI-encrypted with the other ops
   secrets, never sent in clear text). Verify in production with zero-row probes inside
   rolled-back transactions: privileges allowed and denied as in the drill. **Network login test:**
   from inside the `email-campaign` container (Railway private network, password authentication
   enforced there), connect as `emailgenz_app` with the password piped on stdin and read
   `current_user`. No application change yet.
4. **Release the code** (this pull request, merged and deployed by commit after the deploy gate).
   Variables unchanged, so the app still runs as `postgres`. No behaviour change.
5. **Switch the pre-deploy command** to `node scripts/migrate-deploy.cjs` and deploy. Expect
   `migrate-deploy: running prisma migrate deploy using DATABASE_URL (role postgres)` and
   "No pending migrations". Still no behaviour change.
6. **Switch the variables** in one batch with `--skip-deploys` (`EMAILGENZ_APP_DB_PASSWORD`, then
   `MIGRATION_DATABASE_URL`, then `DATABASE_URL`), then deploy the same commit once.
   Railway keeps the previous deployment serving until the new one is healthy; the new one cannot
   start if `emailgenz_app` cannot connect (startup connects and checks the auth tables).
7. **Verify:**
   - deployment SUCCESS; pre-deploy logged `using MIGRATION_DATABASE_URL (role postgres)` and
     "No pending migrations"; no errors in the runtime log;
   - `/api/health` 200 directly and through Vercel; `/api/auth/config` unchanged; unauthenticated
     requests 401;
   - `pg_stat_activity` shows the backend's connections as `emailgenz_app` and none from the app
     as `postgres`;
   - snapshot comparison shows exactly the three variable changes; `CAMPAIGN_SENDING_SUSPENDED=true`;
   - owner signs in and opens workspaces, contacts and campaigns.

Expected downtime: none (rolling deploy; a failing deploy never receives traffic).

### Rollback

If step 6 or 7 fails, restore the previous connection and redeploy:

```powershell
# exact previous value; it is a reference, not a secret
'${{Postgres.DATABASE_URL}}' | railway variable set DATABASE_URL --stdin -s email-campaign -e production
```

This triggers a redeploy with the owner connection. `MIGRATION_DATABASE_URL`,
`EMAILGENZ_APP_DB_PASSWORD` and the wrapper can stay (the wrapper works with or without them). If a
deploy did not start automatically: `railway redeploy -s email-campaign -e production --commit <release sha> --yes`.

To undo step 5: set the pre-deploy command back to `npx prisma migrate deploy`.
To undo step 4: `railway redeploy -s email-campaign -e production --commit 671cdabfd664ec4d0269d673ae4233809c848df6 --yes`.
To remove the role (only after `DATABASE_URL` no longer uses it), as the owner:

```sql
REASSIGN OWNED BY emailgenz_app TO postgres; DROP OWNED BY emailgenz_app;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM emailgenz_app;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM emailgenz_app;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM emailgenz_app;
DROP ROLE emailgenz_app;
```

No database restore is part of this rollback: the switch changes no data or schema.

## Note on local connections in the Railway Postgres image

The image trusts connections from the container itself (`local`, `127.0.0.1`, `::1`) without a
password; every other address requires SCRAM passwords (`pg_hba` line 128). The SSH tunnel lands
on `localhost` inside the container, so tunnel sessions authenticate by SSH key and Railway
account, not by the database password. The application connects over the private network and
always uses its password.
