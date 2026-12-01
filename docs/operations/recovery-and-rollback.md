# Production recovery and rollback

Application recovery and database recovery are **separate decisions**:

- Rolling back code never changes data.
- Restoring data always loses everything written after the restore point.

Prefer the smallest action that ends the incident.

## 1. Last known healthy release

| Part | Version | Evidence |
| --- | --- | --- |
| Backend (Railway `email-campaign`) | commit `671cdabfd664ec4d0269d673ae4233809c848df6` (merge of Phase 5, PR #1), deployment `066593ac-4cb0-4280-8b39-db54143b76d9`, 2026-11-30 19:29 UTC | Deploy gate DEPLOY ALLOWED; pre-deploy "No pending migrations to apply"; app started with no errors; `GET /api/health` 200 directly and through Vercel; variables unchanged (snapshot compare, 0 differences) |
| Previous backend release | commit `c74b67f3fc28d03a612089053a19e40706b3cb3a`, deployment `e9b66dff` (removed; roll back with `railway redeploy -s email-campaign -e production --commit c74b67f3fc28d03a612089053a19e40706b3cb3a`) | Same application code as `671cdab` (Phase 5 changed no runtime code) |
| Database schema | 19 migrations, up to `20261127180000_sender_mailbox_classification` | Matches both commits above |
| Frontend (Vercel) | The production deployment built from `671cdab` (GitHub status "Deployment has completed", 2026-11-30 19:20 UTC) | Healthy through the proxy. The Vercel deployment id must be recorded from the Vercel dashboard (no Vercel access during Phase 5) |
| Sending | `CAMPAIGN_SENDING_SUSPENDED=true` | Railway variables, 2026-11-30 after the deploy |

Update this table after every production release; the deploy gate output belongs in the
release notes.

## 2. Application rollback

### Backend (Railway)

| Situation | Action |
| --- | --- |
| Bad deploy, previous deployment less than 72 hours old | Railway dashboard → `email-campaign` → Deployments → previous successful deployment → **Redeploy**. Uses the stored image; no rebuild. |
| Previous image older than 72 hours (Hobby keeps images 72 hours) | `railway redeploy -s email-campaign -e production --commit <last healthy sha>` rebuilds from source. Takes a few minutes. |

Before rolling code back across a migration, read section 4. Prisma migrations are forward-only,
so old code will run against the newer schema. That is safe when the migration only added
things, and unsafe when it removed or renamed something the old code uses.

### Frontend (Vercel)

Vercel dashboard → Deployments → last good production deployment → **Instant Rollback**. This
is immediate and independent of the backend. If an API contract changed, roll back the backend
first.

## 3. Database restore

Use this only when data is wrong or lost. Code problems are handled in section 2.

1. **Freeze.**
   - Confirm `CAMPAIGN_SENDING_SUSPENDED=true`. If it is not, set it (owner approval) and
     redeploy.
   - Also set the database-level hold: the row `PlatformSendingControl` with id `global` has
     `suspended = true`.
   - Announce a deploy freeze.
2. **Choose the restore point:** the last moment the data was known to be correct.
   - PITR covers any second in about the last 4 weeks.
   - Scheduled backups are daily, weekly or monthly.
   - Layer C files are off-platform.
3. **Restore into a NEW service, never over the live one.**
   - PITR: `railway postgres pitr restore -s Postgres -e production --at "<UTC time>" --new-service-name postgres-restored`
   - Layer C file: create a new Postgres service, open a tunnel to it, then
     `pg_restore --exit-on-error --no-owner --no-acl -d railway <decrypted dump>`. Decrypt and
     verify first with `db-restore-verify.cjs --keep`.
   - Railway scheduled backups restore by remounting a volume on the **same** service. Use them
     only when the two options above are unavailable, and only after taking a fresh on-demand
     backup of the current state.
4. **Verify the new database** with the read-only role: row counts of the key tables, latest
   timestamps, migration list.
5. **Switch the app.**
   - Set `email-campaign`'s `DATABASE_URL` to reference the restored service, then redeploy.
     This is a variable change and needs owner approval.
   - Keep the old service untouched for forensics until the incident is closed.
6. **Reconcile** (see section 6) before any sending resumes.
7. **Re-run the read-only grants** on the new database (`readonly-roles.sql`) and take a fresh
   Layer C backup.

Data written between the restore point and the incident is lost from the new database. It
still exists on the old service and can be copied across selectively.

## 4. Migration risks

- Every deploy runs `npx prisma migrate deploy` as Railway's **pre-deploy** step.
- **A migration that fails stops the deploy** and the previous deployment keeps serving. The
  database may then hold a partially applied migration:
  1. Inspect `_prisma_migrations` with the read-only role.
  2. Fix forward with a corrected migration, or restore.
  3. Use `prisma migrate resolve --rolled-back <name>` only after confirming nothing from it
     was applied.
- There is no automatic down-migration. To undo a migration, write a new forward migration, or
  restore the database.
- CI's **Database** job blocks drift and unreviewed destructive SQL. Before any production
  migration:
  1. Take a Layer C backup and verify it.
  2. Note the restore point.
  3. Read the migration SQL.
  4. Check that the previous code release still works with the new schema (additive changes
     only), so that a code rollback stays possible.
- After a migration, re-run `readonly-roles.sql` so the read-only role sees new tables.

## 5. Environment variable recovery

Railway keeps a history of variable changes in the environment's change history. Separately,
take a snapshot after every approved change:

```powershell
node backend/scripts/ops/env-snapshot.cjs --project <id> --environment production > production-env-<date>.json
node backend/scripts/ops/env-snapshot.cjs --project <id> --environment production --compare production-env-<previous>.json
```

The snapshot holds every name and every non-secret value: flags, modes, origins and key ids.
For secrets it holds only a 12-character fingerprint, which confirms a restored secret is the
original without revealing it. Store snapshots with the backups.

**Secrets that cannot be regenerated without customer impact** must also be in the team
password manager:

| Secret | If lost or changed |
| --- | --- |
| `SMTP_CREDENTIAL_KEYS` | Every stored SMTP password and Google token becomes undecryptable; customers must reconnect their senders |
| `AUTH_MFA_KEYS` | Users' two-step verification secrets become undecryptable; MFA users are locked out until reset |
| `UNSUBSCRIBE_SIGNING_KEY` | Unsubscribe links in already-sent email stop working. This is a compliance problem. |
| `AUTH_EMAIL_KEYS` | Queued account emails cannot be decrypted |
| `JWT_SECRET` | Everyone is signed out (recoverable) |
| `DATABASE_URL` | Reference to the Postgres service (recoverable from Railway) |
| `AUTH_EMAIL_API_KEY`, `CAMPAIGN_RESEND_MANAGEMENT_KEY`, `GOOGLE_OAUTH_CLIENT_SECRET` | Re-issue from the provider dashboards |

Phase 5 found **no record of where these secrets are kept outside Railway.** Copying the first
four into the password manager is an owner action of the highest priority.

## 6. Sending queue recovery

- **Kill switches.** There are two, and either one stops the worker:
  - the environment variable `CAMPAIGN_SENDING_SUSPENDED=true`;
  - the database row `PlatformSendingControl` (id `global`) with `suspended = true`.
  While suspended, the worker claims nothing and the dispatch evidence refresh is skipped.
- **State.** The queue lives in PostgreSQL:
  - `CampaignSendJob`: `state`, `dueAt`, `leaseToken`, `leaseUntil`;
  - `CampaignRecipient`: `state`, `attemptCount`, `leaseUntil`, `acceptedAt`, `providerMessageId`.
- **Stuck work.** A lease that expires (`leaseUntil` in the past) is reclaimed by the worker when
  sending resumes. Do not edit queue rows by hand.
- **After a database restore, risk of duplicate sends and lost opt-outs.** Recipients sent after
  the restore point look unsent again, and unsubscribes or suppressions from that gap are
  missing. Follow the step-by-step reconciliation in
  [production-approval-plan.md, section 9](production-approval-plan.md#9-preventing-duplicate-campaign-emails-after-a-database-restore)
  before any sending resumes.
- **Resuming sending** is a separate, explicitly approved change. Phase 5 does not lift the hold.

## 7. Failed deployment handling

| Failure | What happens | Action |
| --- | --- | --- |
| Build fails | The deployment never starts; the previous one keeps serving | Fix and redeploy |
| Pre-deploy migration fails | The deploy stops; the previous one keeps serving; the schema may be partially migrated | Section 4 |
| New deploy never becomes healthy | Health check `/api/health` fails, so Railway does not switch traffic and the previous deployment keeps serving | Fix and redeploy |
| App crashes after it went live | Restart policy `ON_FAILURE` (up to 10 retries); repeated crashes leave the service down | Roll back (section 2) |
| App healthy but misbehaves | `/api/health` only proves the process answers; nothing detects wrong behaviour | Roll back |

Service settings confirmed from the deployment manifest:

- build `npm ci && npx prisma generate && npm run build`;
- pre-deploy `npx prisma migrate deploy`;
- start `node dist/main.js`;
- health check path `/api/health`;
- 1 replica.

`/api/health` does not check the database. A deploy that cannot reach PostgreSQL can therefore
pass the health check, so check that sign-in works after every deploy.

## 8. Incident response

1. **Detect.** Health check failing, user report, provider complaint or bounce alert.
2. **Contain.**
   - Anything involving email: confirm or set the sending hold first.
   - Security: rotate the affected secret and revoke sessions (`JWT_SECRET` rotation signs
     everyone out).
3. **Freeze** deploys and variable changes, except the fix.
4. **Decide:** code rollback (section 2) or data restore (section 3). Never both at once without
   a written plan.
5. **Record** times, the deployment ids, the commit hashes and the commands used, in the incident
   note.
6. **Recover, verify.**
   - Run the health check.
   - Run the read-only checks.
   - Run `staging-env-check` if variables were touched.
   - Take a fresh Layer C backup.
7. **Review** within 48 hours: cause, what detected it, and what change prevents it.

## 9. Release checklist (every production deploy)

1. CI is green; `deploy-gate.cjs --sha <commit>` prints **DEPLOY ALLOWED**.
2. The same commit is deployed to staging and passes the staging acceptance checks.
3. If the release contains migrations: a fresh Layer C backup exists and is verified, and the
   restore point is noted.
4. Take an environment snapshot before and after any variable change.
5. Deploy. Check `GET /api/health` and sign in.
6. Re-run `readonly-roles.sql` if the schema changed.
7. Update section 1 of this document.

## Recovery tests performed in Phase 5

| Test | Where | Result |
| --- | --- | --- |
| Backup → encrypted restore into a new cluster, every table's row count matches, integrity failures detected | Local disposable clusters (synthetic data) | 15/15 passed (including key check) |
| Migrations rebuild the full schema from empty, no drift, destructive scan | Local disposable cluster | Passed; drift detection proven to fail on a mismatched schema |
| Read-only and backup roles deny every write | Local disposable cluster | 48/48 passed |
| Production backup restore | Not run | Needs approval: backup setup plus either a local restore of a production dump or a PITR sibling restore |
| Application rollback | Not run | Needs a staging environment (no safe target exists) |
