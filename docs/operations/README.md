# EmailGenZ operations

Runbooks for operating EmailGenZ safely. They were written in Phase 5 (Production Foundation).

| Document | Use it when |
| --- | --- |
| [backup-and-restore.md](backup-and-restore.md) | Setting up backups, taking an off-platform backup, proving a backup can be restored |
| [readonly-database-access.md](readonly-database-access.md) | Inspecting production data safely; creating or rotating the read-only roles |
| [application-role.md](application-role.md) | The application's least-privilege database role; switching `DATABASE_URL`; migrations on a separate owner connection |
| [sending-kill-switch.md](sending-kill-switch.md) | The database-level campaign-sending hold (`PlatformSendingControl`) |
| [staging.md](staging.md) | Creating or checking the staging environment |
| [ci.md](ci.md) | Understanding CI failures; deploying (deploy gate) |
| [recovery-and-rollback.md](recovery-and-rollback.md) | Anything is broken in production; the release checklist |
| [production-approval-plan.md](production-approval-plan.md) | Authorising and executing the Phase 5 production steps one by one |

## Tools (`backend/scripts/ops/`)

None of these tools changes production:

- The drills run only against disposable local clusters.
- The live tools hold read-only credentials and open read-only transactions.

| Script | Touches | Purpose |
| --- | --- | --- |
| `db-backup.cjs` | Live DB, read-only | Encrypted, snapshot-consistent logical backup |
| `db-restore-verify.cjs` | Local disposable cluster | Restore a backup and prove it is complete (`--check-keys`: prove the keys decrypt all of it) |
| `key-check.cjs` | Restored copy only, in memory | Decrypt every encrypted value with given keys; counts and fingerprints only |
| `readonly-verify.cjs` | Live DB, read-only, rolled back | Prove the read-only role cannot write or read secrets |
| `staging-env-check.cjs` | Railway variables, read | Prove staging cannot send mail or share production secrets |
| `env-snapshot.cjs` | Railway variables, read | Variable snapshot for recovery (no secret values) |
| `deploy-gate.cjs` | GitHub API, read | Allow a deploy only for a commit on `main` with green CI |
| `migration-check.cjs` | Local disposable cluster | Migrations apply cleanly, no drift, destructive SQL scan |
| `app-role-drill.cjs` | Local disposable cluster | Prove `sql/app-role.sql`: the app role can do everything the app does and nothing administrative; migrations use the owner |
| `readonly-role-drill.cjs` | Local disposable cluster | 48-check proof of `sql/readonly-roles.sql` |
| `backup-drill.cjs` | Local disposable cluster | End-to-end backup and restore drill with failure cases |

Local disposable clusters use ports 55433 and 55434, in private directories under
`D:\campaign-os.tmp` on Windows or `/tmp/campaign-os.tmp` on Linux. They never use port 5432
and are deleted after each run. PostgreSQL 18 binaries are expected in the default location;
set `PG_BIN` to use another.
