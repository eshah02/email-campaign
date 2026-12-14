# Rotating the production `postgres` password

Used on 2026-12-14 after `railway connect Postgres --ssh --tunnel-only` printed the password into
a local log. Never use that command: it prints the password even when it refuses to open a tunnel.

## Who depends on the password

Only these Railway variables (checked by comparing values in memory, never printing them):

- service `Postgres`: `POSTGRES_PASSWORD`, `PGPASSWORD`, `DATABASE_URL`
- service `email-campaign`: `DATABASE_URL` (a reference to `Postgres.DATABASE_URL`)

The database has no public TCP proxy (`DATABASE_PUBLIC_URL` is absent), so password logins are
only possible from inside the Railway private network. `emailgenz_backup`, `emailgenz_readonly`
and `emailgenz_app` have their own passwords and are unaffected. Staging has its own database.

## Recovery path that does not depend on any password

The OpenSSH tunnel to `localhost` inside the Postgres container uses `trust` authentication
(pg_hba lines for 127.0.0.1/::1), so an administrator can always connect and set any password:

```
ssh -i ~/.ssh/railway_emailgenz_ops_ed25519 -o IdentitiesOnly=yes \
  -L 127.0.0.1:6543:localhost:5432 <postgres-service-instance-id>@ssh.railway.com "sleep 3600"
```

A second tunnel to `postgres.railway.internal:5432` arrives from a non-local address and is
checked with scram-sha-256: use it to prove that a password works or is refused.

## Procedure

1. Take an encrypted backup and restore-verify it (`scripts/ops/db-backup.cjs`,
   `db-restore-verify.cjs`).
2. Generate the new password locally and store it first as a DPAPI SecureString
   (`C:\Users\CP\EmailGenZ-Secrets\postgres_password.xml`).
3. Pre-check over the scram tunnel: the old password logs in, a wrong one and the new one do not.
4. `ALTER ROLE postgres PASSWORD '<SCRAM-SHA-256 verifier>'` through the trust tunnel, with the
   SQL on stdin (the plaintext never reaches the server, its logs or a command line).
5. Over the scram tunnel: the new password logs in, the old one is refused. On failure, set the
   old password back the same way.
6. `railway variable set POSTGRES_PASSWORD --stdin --skip-deploys -e production -s Postgres`
   (value on stdin). Confirm `PGPASSWORD` and both `DATABASE_URL`s now carry the new value.
7. `railway redeploy -s email-campaign -e production -y` (same commit, new variables).
8. Verify: deployment SUCCESS, pre-deploy log "No pending migrations", `/api/health/ready` 200
   through Vercel and directly, all application connections come from the new container, no
   `password authentication failed` lines after the redeploy, sending suspension unchanged.
9. Take a fresh backup and restore-verify it.

Between steps 4 and 7 the running container keeps its open connections; only new pool
connections fail (on 2026-12-14: four refused at 16:15:03 UTC, no request affected).

## Result on 2026-12-14

Rotated 16:14:57 UTC; deployment `868bd8ac` (commit `756c6f9`) SUCCESS 16:16:43 UTC; readiness 200;
old password refused; backups before (`20261214T161123Z`) and after (`20261214T163414Z`) rotation
restore-verified. Remaining copies of the old (now useless) password: this session's Claude Code
transcript; the task log that held it was deleted. It was never in git history.
