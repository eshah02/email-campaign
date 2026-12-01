# Read-only production database access

This guide gives EmailGenZ operators a safe way to inspect the production database.

## Roles

| Role | For | Can | Cannot |
| --- | --- | --- | --- |
| `emailgenz_readonly` | People inspecting production | `SELECT` on every public table and column except secrets; read the schema and the migration history | Read password hashes, MFA secrets, session, invitation or unsubscribe token hashes, OAuth tokens, SMTP credentials or encrypted payloads; INSERT, UPDATE, DELETE, TRUNCATE, CREATE, ALTER, DROP, GRANT, COPY FROM PROGRAM, SET ROLE |
| `emailgenz_backup` | `db-backup.cjs` only | Read everything (`pg_read_all_data`), so backups are complete | Any write or schema change |

The read-only role is protected in two independent layers:

1. **No write privileges.** It holds no write or schema privileges at all.
2. **Read-only sessions.** Every session starts with `default_transaction_read_only = on`.

Limits:

- `emailgenz_readonly` also has short timeouts: 30 s per statement, 1 s waiting on a lock, and
  60 s idle inside a transaction. A careless query cannot hold locks against the application.
- Connection limits are 3 for `emailgenz_readonly` and 2 for `emailgenz_backup`.

A column counts as secret, and stays hidden, if its name contains any of: `hash`, `secret`,
`token`, `password`, `ciphertext`, `encrypted`, `credential`, `verifier`. `SELECT *` on a table
with such a column is refused; list the columns you need instead (`\d "User"` in psql shows them).

The application's own role, tables and privileges are not changed.

## Status

**Created and verified in production on 2026-12-01** (18:39 UTC): both roles exist, log in, are
not superusers and default to read-only sessions; `emailgenz_readonly` hides sensitive columns in
23 tables; `readonly-verify.cjs` printed `VERIFIED: 21/21`; `emailgenz_backup` logged in and a
write probe was denied. Health checks stayed 200 and the application logged no errors. The role
passwords were generated randomly (40 characters) and set as SCRAM verifiers, so the server never
received them in clear text. They are stored DPAPI-encrypted for the operator's Windows account in
`C:\Users\CP\EmailGenZ-Secrets\` until moved into the password manager.

The application itself still connects as `postgres` (also used for migrations). Moving it to a
least-privilege role is a separate, approved change (it changes `DATABASE_URL` and the pre-deploy
command).

## One-time setup (needs owner approval: it creates two roles in production)

Run this as the `postgres` owner through a private tunnel (see
[Opening a private tunnel](backup-and-restore.md#opening-a-private-tunnel-to-the-database)). No
public endpoint is created.

```powershell
psql -h 127.0.0.1 -p 6543 -U postgres -d railway   # owner password from the Railway dashboard, at the prompt
```

```sql
\i backend/scripts/ops/sql/readonly-roles.sql
\password emailgenz_readonly
\password emailgenz_backup
```

- Generate each password in the password manager, at least 32 random characters.
- `\password` never shows or logs the password.
- Neither role can log in until its password is set.

Then verify against the live database:

```powershell
# terminal 1: the tunnel (backup-and-restore.md, "Opening a private tunnel")
$env:READONLY_DATABASE_URL = "postgresql://emailgenz_readonly:<password>@127.0.0.1:6543/railway"
node backend/scripts/ops/readonly-verify.cjs; Remove-Item Env:READONLY_DATABASE_URL
```

`readonly-verify.cjs` runs 21 checks. Every write probe matches zero rows and runs inside a
transaction that is always rolled back, so it cannot change production data even if a privilege
had been granted by mistake. Expected result: `VERIFIED: 21/21`.

## Connecting for inspection

```powershell
# with the tunnel open (backup-and-restore.md, "Opening a private tunnel")
psql "postgresql://emailgenz_readonly@127.0.0.1:6543/railway"      # psql asks for the password
```

GUI tools such as TablePlus, DBeaver or pgAdmin work the same way: point them at
`127.0.0.1:6543`, user `emailgenz_readonly`.

The tunnel needs an SSH key registered on a Railway account with access to the project, so
database access additionally requires Railway project access.

## Credential rules

- Passwords live only in the team password manager. Never put them in the repository, `.env`
  files, chat, tickets, screenshots or shell history. Prefer the password prompt to a URL
  containing the password.
- Give each person their own Railway project access. Remove Railway access when someone leaves,
  and rotate both passwords (`\password emailgenz_readonly`).
- Rotate both passwords every 90 days.
- Emergency revoke: `ALTER ROLE emailgenz_readonly NOLOGIN;` (as owner). Re-enable with `LOGIN`.

## After every schema migration

New tables and columns are invisible to `emailgenz_readonly` until the grants are refreshed.
This is deliberate: it means a new secret column is never exposed automatically. After each
production migration, re-run:

```sql
\i backend/scripts/ops/sql/readonly-roles.sql
```

The script is idempotent. It is part of the release checklist in
[recovery-and-rollback.md](recovery-and-rollback.md).

## Evidence

`backend/scripts/ops/readonly-role-drill.cjs` (CI job **Database**) applies the script to the
full schema on a disposable cluster. Local result on 2026-11-29: **48/48 checks passed**,
covering:

- no login before a password is set;
- re-running the script is safe;
- schema inspection works;
- 8 secret columns are hidden, and `SELECT *` is refused on tables with secrets;
- writes are blocked by the read-only setting, and again with that setting switched off;
- the backup role can dump everything but write nothing;
- new tables stay hidden until the script is re-run, and new secret columns stay hidden after it;
- the live verifier passes;
- application data is unchanged afterwards.
