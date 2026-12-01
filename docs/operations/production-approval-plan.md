# Production approval and execution plan (Phase 5)

Prepared 2026-11-30 for the EmailGenZ owner. Every production action below needs its own
explicit approval: a single "yes" does not cover any other step. **What has been executed, and
what is blocked, is recorded in the [execution log](#execution-log) at the end.**

- Code basis: branch `phase-5/production-foundation`. Commit `776f3de` is preserved; this plan
  adds one further local commit. Nothing is pushed.
- Production state when the plan was written: backend `c74b67f` (deployment `e9b66dff`),
  database 19 migrations, `CAMPAIGN_SENDING_SUSPENDED=true`.
- Production backups: none exist.

## Ground rules for every step

1. **One step at a time,** in the order below. Do not batch steps into one session.
2. **Sending stays suspended** throughout. No step lifts `CAMPAIGN_SENDING_SUSPENDED` or the
   database hold (`PlatformSendingControl` id `global`).
3. **Before each step:** take an environment snapshot
   (`node backend/scripts/ops/env-snapshot.cjs --project $P --environment production`) and
   record the time (UTC).
4. **After each step:** run its verification and record the result in the execution log at the
   end of this file. If verification fails, run that step's rollback and stop.
5. **No secret goes into a terminal argument, chat, ticket, screenshot, document or AI tool.**
   Secrets move only between the Railway dashboard, the password manager and environment
   variables of a single shell session that is closed afterwards.

In commands, `$P` is the Railway project id, copied from the Railway dashboard (project
settings).

## Recommended order and summary

| Step | Action | Production change | Downtime | Reversible |
| --- | --- | --- | --- | --- |
| **S1** | Save the four encryption keys in the password manager | None (read only) | No | n/a |
| **S2** | Railway on-demand backup | Adds a backup | No | Yes (delete backup) |
| **S3** | Railway automatic backup schedule | Backup schedule | No | Yes |
| **S4** | Create the read-only database roles | 2 roles + grants | No | Yes |
| **S5** | Encrypted off-platform backup + local restore and key check | None (read only); copies encrypted data off Railway | No | Yes (delete files) |
| **S6** | Enable PITR (maintenance window) | Bucket, variables, Postgres redeploy | **Yes, about 1–3 minutes** | Yes (disable) |
| **S7** | PITR test restore into a temporary service | Temporary extra service | No | Yes (delete service) |
| **S8** | GitHub: push branch, open pull request (CI first run) | Repository only | No | Yes |
| **S9** | GitHub: branch protection, deploy-gate token, merge | Repository settings | No | Yes |
| **S10** | Staging environment on Railway | New environment | No | Yes (delete environment) |
| **S11** | Staging frontend on Vercel | Preview variables | No | Yes |
| **S12** | Tidy `API_PROXY_ORIGIN` (optional, with the next backend deploy) | Remove one unused variable | No | Yes |
| **S13** | Database readiness check (a later code release) | App code + health check path | No | Yes |

S1 → S2 → S3 come first because production currently has **no backup**. S4 is needed by S5.
S5 must succeed **before** S6 restarts the database.

---

## S1. Save the four encryption keys in the password manager

**Why first:** these keys are the only way to decrypt data already stored in production. If
they were lost, the effects would be:

- **`SMTP_CREDENTIAL_KEYS`:** saved SMTP passwords, Google sender tokens, managed-domain
  settings and queued Campaign API payloads become unreadable, so customers must reconnect.
- **`AUTH_MFA_KEYS`:** users with two-step verification are locked out.
- **`UNSUBSCRIBE_SIGNING_KEY`:** unsubscribe links in emails already sent stop working. This is
  a compliance problem.
- **`AUTH_EMAIL_KEYS`:** queued account emails can no longer be sent.

| | |
| --- | --- |
| **Exact action** | Copy the 4 values from the Railway dashboard (project → environment `production` → service `email-campaign` → Variables) into a restricted password-manager vault, with their active key ids. Procedure below. |
| **Expected impact** | None on production. Railway is only read. |
| **Risks** | The secret is exposed while copying: clipboard history, screen sharing, a wrong paste target. A truncated copy or one with extra whitespace would look saved but fail when needed. |
| **Pre-checks** | Password manager vault **EmailGenZ – Production critical keys** exists, shared with the owner plus one named backup person only, with two-factor login enforced. No screen sharing or recording. Windows clipboard history off (Settings → System → Clipboard). |
| **Verification** | Fingerprint match for all 4 (procedure below). Full proof that the copies decrypt real data happens in S5 (key check on the restored backup). |
| **Rollback** | Nothing to roll back in production. If a value was pasted anywhere else, delete it there. If it may have been exposed to a third party, treat the key as compromised; rotation is a separate planned change (see Key safety). |
| **Downtime** | None. |

### Procedure

1. Open the vault and create one item per key with these fields:

   | Field | Content |
   | --- | --- |
   | Name | `EmailGenZ prod – SMTP_CREDENTIAL_KEYS`, and so on for the other three |
   | Value | Concealed field (secret) |
   | Active key id | The matching `*_ACTIVE_KEY_ID` value. It is not secret, but it is needed for recovery. `UNSUBSCRIBE_SIGNING_KEY` has none. |
   | Railway variable | Variable name, service `email-campaign`, environment `production` |
   | Fingerprint | 12 hex characters (step 3) |
   | Copied on | Date and the name of the person who copied it |
   | Note | "Never replace this key. Rotation = add a new key id, keep old ids. See docs/operations/production-approval-plan.md." |

2. For each key: in the Railway dashboard, reveal the variable, copy it, paste it **directly**
   into the password-manager field, save. Then clear the clipboard:
   - PowerShell: `Set-Clipboard -Value $null`
   - Clipboard history (if it was on): Win + V → Clear all

3. Fingerprint check, which proves the saved copy is byte-for-byte identical:

   a. Fingerprints of the Railway values (no values printed):

   ```powershell
   node backend/scripts/ops/env-snapshot.cjs --project $P --environment production > production-env-S1.json
   # fingerprints are under variables.<NAME>.fingerprint
   ```

   b. Fingerprint of the password-manager copy, entered through a hidden prompt (never on the
   command line, never in history):

   ```powershell
   $name = 'SMTP_CREDENTIAL_KEYS'
   $s = Read-Host -AsSecureString "Paste $name from the password manager"
   $env:FP_VALUE = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
   $env:FP_NAME = $name
   node -e "console.log(require('crypto').createHash('sha256').update('emailgenz-env:'+process.env.FP_NAME+':'+process.env.FP_VALUE).digest('hex').slice(0,12))"
   Remove-Item Env:FP_VALUE, Env:FP_NAME; Remove-Variable s; Set-Clipboard -Value $null
   ```

   c. The two 12-character fingerprints must be identical. Write the fingerprint into the item.
   If they differ, the copy is wrong (usually truncated or with whitespace added): copy again.

4. Also save in the same vault, while you are there:
   - `JWT_SECRET` (losing it only signs everyone out, but it saves a scramble);
   - the new **backup encryption key** created in S5;
   - the two read-only role passwords created in S4.

5. Store the vault's emergency access / recovery kit offline, per the password manager's
   instructions, so the keys survive the loss of one person's account.

### Key safety rule (all future work)

**Never replace a key value in Railway.** To rotate:

1. Add a new key id to the JSON keyring.
2. Point `*_ACTIVE_KEY_ID` at the new id.
3. Keep the old ids for as long as any stored value still uses them.

`UNSUBSCRIBE_SIGNING_KEY` is a single key: changing it breaks every unsubscribe link already
sent, so treat it as permanent.

After any key change, run the S5 key check against a fresh backup before the old copy is
discarded.

---

## S2. Railway on-demand backup

| | |
| --- | --- |
| **Exact action** | `railway postgres pitr backup create --name pre-phase5 -p $P -e production -s Postgres` |
| **Expected impact** | A volume backup appears in the Postgres service's Backups list. |
| **Risks** | The Hobby plan may not include backups (the command then fails; nothing changes). Brief extra disk I/O while the snapshot is taken (234 MB, seconds). |
| **Pre-checks** | `railway postgres pitr backup list ...` shows "No backups found" (current state). `GET /api/health` returns 200. |
| **Verification** | `railway postgres pitr backup list -p $P -e production -s Postgres` shows `pre-phase5` with a size and timestamp. `GET /api/health` still returns 200. |
| **Rollback** | `railway postgres pitr backup delete ...` for that backup (only if wanted; keeping it is harmless). |
| **Downtime** | None expected. |

If the plan does not allow backups, choose between upgrading the Railway plan and relying on S5
(off-platform) alone. This needs an owner decision.

---

## S3. Railway automatic backup schedule

| | |
| --- | --- |
| **Exact action** | `railway postgres pitr schedule set --daily --weekly --monthly -p $P -e production -s Postgres` |
| **Expected impact** | Daily backups kept 6 days, weekly kept 27 days, monthly kept 89 days. |
| **Risks** | Storage cost (small: the database is 234 MB). These backups restore by **remounting a volume on the same service**, so they are a last resort and cannot be restore-tested safely. Wiping the volume deletes them. That is why S5 and S6 exist. |
| **Pre-checks** | S2 succeeded (proves the plan supports backups). |
| **Verification** | `railway postgres pitr schedule list ...` shows daily, weekly and monthly. Next day: `backup list` shows the first automatic backup. |
| **Rollback** | `railway postgres pitr schedule set --none ...` (existing backups are kept). |
| **Downtime** | None. |

---

## S4. Create the read-only database roles

| | |
| --- | --- |
| **Exact action** | Through a private SSH tunnel, run `backend/scripts/ops/sql/readonly-roles.sql` as the `postgres` owner, set the two passwords interactively, then run `readonly-verify.cjs`. Procedure below. |
| **Expected impact** | Two new login roles, `emailgenz_readonly` and `emailgenz_backup`, and SELECT grants for them. No application role, table, row or setting changes. |
| **Risks** | (1) `GRANT` briefly locks each table. The script sets `lock_timeout = 3s`, so it fails rather than queue behind a long lock and hold up the app. On failure nothing is applied (single transaction); re-run later. (2) A weak or leaked role password: generate passwords in the password manager. (3) Typing in the owner psql session: paste only the `\i` line. |
| **Pre-checks** | S1 done. The tunnel opens (backup-and-restore.md, "Opening a private tunnel"). No migration or deploy running. Passwords generated (32+ random characters) and saved in the vault. |
| **Verification** | Script output lists both roles with `can_login = t` and the expected settings. `readonly-verify.cjs` prints `VERIFIED: 21/21`. Every probe matches zero rows inside a rolled-back transaction, so it cannot change data. `GET /api/health` 200; sign-in works. |
| **Rollback** | As owner: `REASSIGN OWNED BY emailgenz_readonly, emailgenz_backup TO postgres; DROP OWNED BY emailgenz_readonly, emailgenz_backup; DROP ROLE emailgenz_readonly; DROP ROLE emailgenz_backup;` The roles own nothing, so this only removes their grants. |
| **Downtime** | None. |

### Procedure

```powershell
# tunnel first (backup-and-restore.md, "Opening a private tunnel"), then:
psql -h 127.0.0.1 -p 6543 -U postgres -d railway        # owner password at the prompt
```

```sql
\i backend/scripts/ops/sql/readonly-roles.sql
\password emailgenz_readonly
\password emailgenz_backup
\q
```

Then verify from a second terminal:

```powershell
# tunnel on 127.0.0.1:6543 (backup-and-restore.md, "Opening a private tunnel")
$s = Read-Host -AsSecureString 'emailgenz_readonly password'
$pw = [Uri]::EscapeDataString([Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)))
$env:READONLY_DATABASE_URL = "postgresql://emailgenz_readonly:$pw@127.0.0.1:6543/railway"
node backend/scripts/ops/readonly-verify.cjs
Remove-Item Env:READONLY_DATABASE_URL; Remove-Variable s, pw
```

---

## S5. Encrypted off-platform backup, local restore test and key check

| | |
| --- | --- |
| **Exact action** | Through the SSH tunnel, as `emailgenz_backup`: `db-backup.cjs --label production` writes an AES-256-GCM encrypted dump. Then on the operator machine: `db-restore-verify.cjs --manifest ... --check-keys` restores it into a private disposable cluster, checks it, decrypts every encrypted value with the password-manager keys, and deletes the restored copy. |
| **Expected impact** | Production is only read, in one read-only transaction. Two files leave Railway: the encrypted dump and its manifest. |
| **Risks** | This is a **data-handling decision**: customer data, encrypted, exists outside Railway. During the restore test, decrypted database files exist briefly on the operator's disk. Mitigations are in "Restoring without exposing customer data" below. The extra read load is one sequential read of 234 MB. |
| **Pre-checks** | S1 and S4 done. Backup encryption key generated and saved in the vault. Operator machine has full-disk encryption (BitLocker on the drive holding `D:\campaign-os.tmp`; check with `manage-bde -status` as administrator). PostgreSQL 18 client tools installed. Off-site storage location chosen and access-restricted. |
| **Verification** | The backup prints `ok:true` with a table count of 85 and a row count. `db-restore-verify` prints `passed:true`: checksum, decryption, `pg_restore`, 19 migrations, every table's row count equal to the manifest, all constraints valid. **Key check `passed:true`**: every encrypted value decrypts, every unsubscribe token hash re-creates, no missing key ids, and the fingerprints equal S1. The restored copy reads "deleted". |
| **Rollback** | Delete the dump and manifest wherever they were copied. Production is unchanged in any case. |
| **Downtime** | None. |

### Procedure

```powershell
# terminal 1: tunnel on 127.0.0.1:6543 (backup-and-restore.md, "Opening a private tunnel")
# terminal 2. Each Read-Host is a hidden prompt; values come from the password manager.
function Read-Secret($p) { $s = Read-Host -AsSecureString $p; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)) }
$pw = [Uri]::EscapeDataString((Read-Secret 'emailgenz_backup password'))
$env:BACKUP_DATABASE_URL   = "postgresql://emailgenz_backup:$pw@127.0.0.1:6543/railway"
$env:BACKUP_ENCRYPTION_KEY = Read-Secret 'Backup encryption key'
cd backend
node scripts/ops/db-backup.cjs --out D:\EmailGenZ-Backups --label production
Remove-Item Env:BACKUP_DATABASE_URL; Remove-Variable pw
# (close terminal 1: the tunnel is no longer needed)

foreach ($n in 'SMTP_CREDENTIAL_KEYS','AUTH_MFA_KEYS','AUTH_EMAIL_KEYS','UNSUBSCRIBE_SIGNING_KEY') { Set-Item "Env:KEYCHECK_$n" (Read-Secret $n) }
$env:KEYCHECK_SMTP_ACTIVE_KEY_ID = '<active id from vault>'; $env:KEYCHECK_AUTH_MFA_ACTIVE_KEY_ID = '<…>'; $env:KEYCHECK_AUTH_EMAIL_ACTIVE_KEY_ID = '<…>'
node scripts/ops/db-restore-verify.cjs --manifest D:\EmailGenZ-Backups\emailgenz-production-<time>.manifest.json --check-keys
Get-ChildItem Env:KEYCHECK_*, Env:BACKUP_ENCRYPTION_KEY | Remove-Item
```

Copy the `.dump.enc` and `.manifest.json` files, and the restore-verify report, to the off-site
location. Delete the local copies afterwards if the operator machine is not the agreed storage
location.

---

## S6. Enable point-in-time recovery (maintenance window)

| | |
| --- | --- |
| **Exact action** | `railway postgres pitr enable -p $P -e production -s Postgres`, inside the maintenance window below. |
| **Expected impact** | Railway creates a storage bucket (`Postgres-PITR`), adds `WAL_ARCHIVE_*` variables to the Postgres service, and **redeploys Postgres**. Continuous archiving then starts: weekly full backup, daily differential, about a 4-week restore window counted from the first backup after enabling. |
| **Risks** | Database restart (details below). The Postgres image is re-pulled, so a **minor version update** within PostgreSQL 18 may happen; these updates are binary-compatible. Bucket storage and upload traffic cost. If enabling fails mid-way, the data volume is unaffected. |
| **Pre-checks** | S5 succeeded within the last 24 hours (a verified off-platform copy exists). S2 backup exists. Sending suspended (it is). No deploy or migration in progress. Owner and operator both available for the window. Note the pre-change state: `railway postgres pitr status` reports "disabled". |
| **Verification** | `railway postgres pitr status ...` shows enabled and the bucket wired. The Postgres deployment is SUCCESS. `GET /api/health` 200 directly and via Vercel. Sign-in works. In the app, the Contacts and Campaigns lists load (proves database reads). `railway logs -s email-campaign` shows no ongoing database errors after the restart. Later, `pitr status` (coverage) shows the first base backup. |
| **Rollback** | `railway postgres pitr disable -p $P -e production -s Postgres --yes`. This also redeploys Postgres, so it is a second short restart; do it inside the window. If the backend does not reconnect after the restart: `railway redeploy -s email-campaign -e production` (redeploys the existing image). |
| **Downtime** | **Yes: the database is unavailable for roughly 1–3 minutes.** |

### Restart impact

- **What restarts:** only the Postgres service. The backend keeps running but cannot reach the
  database while Postgres is down.
- **How long:**
  - Railway stops the old Postgres container, then starts the new one on the same volume. Two
    containers cannot mount one volume, so there is a gap.
  - The drain allowance is `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=60`.
  - Startup of a 234 MB database with crash recovery takes seconds.
  - Expect about 1–3 minutes without a database, and plan for up to 10.
- **Effect on users during the gap:**
  - Pages and API calls that touch the database fail with errors.
  - Sign-in and sign-up fail.
  - The frontend itself stays up, as does `GET /api/health` (it does not check the database;
    see S13).
- **Effect on background work:**
  - Campaign sending is suspended, so no mail can be affected.
  - The automation and experiment engines are enabled; their loops log connection errors and
    retry on the next tick. Leased work whose lease expires is picked up again.
- **Data safety:** committed transactions are durable on the volume, and Postgres replays its
  WAL on start. In-flight requests at that moment fail and are not half-applied.
- **Reconnection:** Prisma reconnects automatically once Postgres accepts connections. If errors
  continue for more than 2 minutes after Postgres is back, redeploy the backend (rollback
  section above).

### Recommended maintenance window

- A **weekday early morning, Pakistan time**, for example **02:00–02:30 PKT (21:00–21:30 UTC
  the previous day)**, avoiding Friday and the weekend.
- Confirm the quietest hour first from Railway → `email-campaign` → Metrics (HTTP requests,
  last 14 days). Pick the lowest hour there if it differs.
- Duration: book 30 minutes.
- Before: post a short notice to active workspace owners ("up to 10 minutes of interruption").
- During: start the command, watch `railway logs -s Postgres` and `-s email-campaign`, then run
  the verification checks.

---

## S7. PITR test restore into a temporary service

| | |
| --- | --- |
| **Exact action** | `railway postgres pitr restore -p $P -e production -s Postgres --at 1h --new-service-name postgres-restore-test`. Verify it, then delete the service `postgres-restore-test`. |
| **Expected impact** | A temporary Postgres service, with its own volume and credentials, appears beside production. It is not connected to the app. The source database is never touched (per Railway). |
| **Risks** | A temporary second copy of production data inside Railway's private network (it does not leave Railway). Accidentally repointing the app to it is avoided by never editing `email-campaign` variables in this step. Cost for the hours it exists. |
| **Pre-checks** | S6 done and `pitr status` shows a base backup covering the chosen time. S4 roles exist (they are restored with the data). |
| **Verification** | Through an SSH tunnel to `postgres-restore-test` on port 6544 (same method as backup-and-restore.md, "Opening a private tunnel"), run `readonly-verify.cjs` against port 6544 (expect 21/21). Compare row counts of key tables (`User`, `Workspace`, `Contact`, `Campaign`, `_prisma_migrations`) with production at the same moment, using the read-only role. Counts only; no row content is viewed. |
| **Rollback** | Delete the `postgres-restore-test` service (Railway dashboard → service → Settings → Delete). This is also the normal end of the step. |
| **Downtime** | None. |

---

## Restoring without exposing customer data

| Option | Where the data goes | Use for |
| --- | --- | --- |
| **A. PITR restore to a sibling service (preferred)** | Stays inside Railway's private network; verified through an SSH tunnel with the read-only role (secret columns hidden), counts only | Routine restore tests (S7); real incidents |
| **B. Encrypted off-platform backup restored locally** | Encrypted end to end until a private, ACL-protected, disposable cluster on a full-disk-encrypted machine; deleted automatically | Proving the off-platform copy and the keys (S5); disaster recovery if Railway itself is lost |

Rules that keep exposure minimal:

- The dump is encrypted while it streams. No plaintext dump file is ever written, and
  plaintext output is refused.
- Verification compares counts, migration names and checksums. Nobody browses restored rows.
  The key check decrypts in memory and prints counts and fingerprints only.
- Restored copies are deleted when verification ends (`--keep` only for an active incident).
  They live in a directory only the operator account can read.
- Never restore production data into staging, local development or shared machines. Never
  attach dumps to tickets or chat.
- Off-site storage is restricted to the owner plus one backup person. The backup encryption key
  is stored separately from the backup files.
- A real incident uses option A plus the repoint procedure in
  [recovery-and-rollback.md](recovery-and-rollback.md#3-database-restore), and then the
  duplicate-email procedure (section 9 below).

---

## S8. GitHub: push the branch and open a pull request (first CI run)

| | |
| --- | --- |
| **Exact action** | `git push -u origin phase-5/production-foundation`, then open a pull request into `main`. **Do not merge in this step.** |
| **Expected impact** | GitHub Actions runs the four CI jobs for the first time. No production effect: Railway does not auto-deploy, and the workflow holds no secrets and only read permission. |
| **Risks** | The Linux CI path has never run (Docker was unavailable locally); a first-run fix may be needed. Actions minutes: about 60–80 runner-minutes per run. A private repository on a free plan includes 2,000 minutes a month. If the repository is public, the workflow and docs are visible (they contain no secrets or project ids). |
| **Pre-checks** | Repository Settings → Actions → General allows these actions: `actions/checkout`, `actions/setup-node`, `actions/upload-artifact`. Branch is up to date with `main`. |
| **Verification** | All four checks (Backend, Frontend, Database, PostgreSQL integration) green on the pull request. If one fails, read its log artifact, fix on the branch, push again. |
| **Rollback** | Close the pull request and delete the remote branch. |
| **Downtime** | None. |

## S9. GitHub: branch protection, deploy-gate token, merge

| | |
| --- | --- |
| **Exact action** | (1) Settings → Branches (or Rules) → protect `main`: require a pull request, require status checks `Backend`, `Frontend`, `Database`, `PostgreSQL integration`, block force pushes and deletion. (2) Create a fine-grained token for this repository only: Contents read, Checks read, Metadata read, 90-day expiry; store it in the vault. (3) Merge the Phase 5 pull request. |
| **Expected impact** | Broken code can no longer reach `main`. The deploy gate can confirm green CI before each deploy. Merging adds docs, tools and CI to `main`; there is **no application change and no deploy**. |
| **Risks** | A misnamed required check blocks every merge (names must match exactly). The token can leak: it is read-only and repository-scoped, so the impact is limited. |
| **Pre-checks** | S8 green. |
| **Verification** | `node backend/scripts/ops/deploy-gate.cjs --sha <merge commit>` prints DEPLOY ALLOWED. A test pull request without green checks cannot be merged. |
| **Rollback** | Remove or relax the protection rule; revoke the token; revert the merge commit if needed. |
| **Downtime** | None. |

Deploying the merge commit to production is **not needed**: Phase 5 changes no runtime code.
Production stays on `c74b67f` until the next real release.

## S10. Staging environment on Railway

| | |
| --- | --- |
| **Exact action** | `railway environment new staging` (empty, **not** a duplicate). Add a Postgres service (`postgres-ssl:18`) and the `email-campaign` service from the same repository. Set the variables listed in [staging.md](staging.md) with freshly generated secrets. Run `staging-env-check.cjs`. Deploy `c74b67f` to staging. |
| **Expected impact** | A separate environment with its own database, variables and private network. No production change. |
| **Risks** | Copying a production value by mistake; the safety check catches this. Real account emails from staging if account email delivery is enabled (only to allowlisted test addresses, with a separate staging API key). Cost: one more small service and database. The Hobby plan may limit environments. |
| **Pre-checks** | Test addresses chosen. A separate staging Resend key exists if account emails will be delivered. Secrets generated locally. |
| **Verification** | `staging-env-check.cjs` prints **SAFE**. Staging `/api/health` 200. Test owner signs in. Workspace, contacts and campaign draft created. Sending is shown as suspended. Production row counts unchanged. |
| **Rollback** | Delete the `staging` environment (Railway → project settings → environments). Production is unaffected. |
| **Downtime** | None for production. |

## S11. Staging frontend on Vercel

| | |
| --- | --- |
| **Exact action** | Create and push Git branch `staging`. In Vercel → Project → Settings → Environment Variables, add `API_PROXY_ORIGIN` = staging backend URL, scope **Preview**, branch `staging`. Set the staging backend's `APP_ORIGIN` and `CORS_ORIGIN` to the stable `staging` branch URL. Keep Deployment Protection on. |
| **Expected impact** | The `staging` preview talks to the staging backend. Production and other previews are unchanged. |
| **Risks** | Scoping the variable to Production by mistake would point production at staging. Review the scope before saving. |
| **Pre-checks** | S10 done. Vercel access (see access list). |
| **Verification** | The staging URL loads, and its sign-in hits the staging backend: a test account exists only there. The production site still works and its variable is unchanged. |
| **Rollback** | Delete the Preview-scoped variable. |
| **Downtime** | None. |

---

## S12. `API_PROXY_ORIGIN` leading tab (investigation and fix)

**Findings:**

- The production **backend** (Railway `email-campaign`) has a variable `API_PROXY_ORIGIN` whose
  value starts with a tab character, followed by the Railway backend URL.
- The backend never reads this variable. Repository search: it appears only in the frontend's
  `frontend/lib/server/api-origin.cjs` and in test helpers. It is a frontend (Vercel) setting
  that was also copied into Railway.
- Even where it is read, the tab is harmless today. The frontend validates it with `new URL()`,
  which strips leading and trailing whitespace and control characters. Tested with the app's
  own function: a leading tab, a trailing newline and a leading space all resolve to
  `https://email-campaign-production-0b690c2e.up.railway.app`.
- The Vercel copy could not be inspected (no Vercel access). Its exact value, including any
  whitespace, is unknown, but the site works, so it resolves to the correct origin.

**Correct configuration:**

| Where | Variable | Value |
| --- | --- | --- |
| Vercel, Production scope | `API_PROXY_ORIGIN` | `https://email-campaign-production-0b690c2e.up.railway.app`, exactly: no leading or trailing whitespace, no trailing slash, no path |
| Vercel, Preview (`staging` branch) | `API_PROXY_ORIGIN` | the staging backend origin (S11) |
| Railway `email-campaign` | `API_PROXY_ORIGIN` | **not needed**; remove it |

| | |
| --- | --- |
| **Exact action** | Railway → `email-campaign` → Variables → delete `API_PROXY_ORIGIN`. Apply it **together with the next planned backend deploy** (Alt + Deploy commits without redeploying). In Vercel: open the Production variable and confirm it has no whitespace; if it has, re-enter the exact value and redeploy the frontend. |
| **Expected impact** | None functionally. Configuration becomes clean. |
| **Risks** | A Railway variable change triggers a backend redeploy if deployed alone: a normal rolling deploy, health-checked, no downtime expected. |
| **Pre-checks** | Env snapshot. Confirm again: `grep -r API_PROXY_ORIGIN backend/src` finds nothing. |
| **Verification** | Backend `/api/health` 200. Site works via Vercel. The env snapshot shows the variable removed. |
| **Rollback** | Re-add the variable with the exact URL above (without the tab). |
| **Downtime** | None. |

---

## S13. Proposed database readiness check (future code release, not part of Phase 5)

Today `/api/health` returns `{"ok":true}` without touching the database. Railway's deploy health
check therefore passes even if the new deployment cannot reach PostgreSQL, or if the schema is
behind the code.

**Proposal:** keep `/api/health` as the liveness check, and add `GET /api/health/ready`.

- **Database:** runs `SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL
  AND rolled_back_at IS NULL` inside a transaction with `SET LOCAL statement_timeout = '2s'`.
- **Schema:** compares the latest applied migration name with the newest folder in
  `prisma/migrations` (read once at startup; the folder ships with the deployed app).
- **Response:**
  - `200 {"ok":true,"database":"ok","schema":"current"}`;
  - otherwise `503`, with `database: "unavailable"` or `schema: "behind"`.
  - No versions, names, hosts or error text appear in the response.
- **Load:** the result is cached for 5 seconds, so a probe cannot load the database. No
  authentication is needed, because it reveals nothing.
- **Tests:** unit tests for the 200 / 503 states; one case in a PostgreSQL integration suite.

**Rollout, as its own approval later:**

1. Ship it in a normal release through CI and staging.
2. Then change Railway's health check path from `/api/health` to `/api/health/ready`. Deploys
   that cannot reach the database, or that run against a schema behind the code, will never
   receive traffic.
3. Add an external uptime monitor (for example a 1-minute check) on `/api/health/ready` with
   alerts, because Railway checks health only during deploys.

---

## 9. Preventing duplicate campaign emails after a database restore

Restoring to time **T₀** while the incident happened at **T₁** brings back queue state from T₀:

- recipients sent between T₀ and T₁ look unsent again;
- unsubscribes, bounces and complaints recorded between T₀ and T₁ are missing.

Both must be repaired **before** sending resumes. Provider-side protection is partial:

- Resend calls carry a per-recipient idempotency key (`campaign/<hash of workspace, relay,
  recipient>`), which Resend honours for about 24 hours.
- SMTP and Gmail have no such protection.

**Procedure:**

1. **Hold.** Keep `CAMPAIGN_SENDING_SUSPENDED=true`, and set `PlatformSendingControl` (id
   `global`) to suspended on the restored database before the app is pointed at it.
2. **Keep the old database.** The pre-restore service stays untouched; it is the record of what
   happened between T₀ and T₁.
3. **List what happened in the gap,** using the read-only role on the **old** database:

   | What | Source |
   | --- | --- |
   | Sent | `CampaignRecipient` rows with `acceptedAt` between T₀ and T₁, or `state` in (`ACCEPTED_BY_PROVIDER`, `ACCEPTED_BY_RELAY`, `SENDING`, `UNKNOWN`) and updated in the gap; plus `DeliveryAttempt` and `DeliveryEvent` rows in the gap |
   | Opt-outs and suppressions | `UnsubscribeToken.usedAt`, `Suppression` rows and `Contact.status = 'UNSUBSCRIBED'` / `suppressed` changes in the gap |
   | Provider evidence | Resend dashboard / event export and Gmail "Sent" for the gap, matched by `providerMessageId` |

4. **Compare** with the restored database. The recipients that would be sent again are those
   that are queued, sending, unknown or retryable on the restored database but accepted in the
   old database or the provider log.
5. **Repair the restored database** with a reviewed, one-off SQL script, approved separately and
   run in one transaction:
   - copy `state`, `acceptedAt` and `providerMessageId` for those recipients;
   - insert the missing suppressions and unsubscribes;
   - mark affected jobs paused.
   Never hand-edit rows ad hoc. Opt-outs come first: they are a legal obligation.
6. **Check again.**
   - Zero restored recipients remain in a sendable state that the old database or the provider
     shows as sent.
   - Every gap unsubscribe or suppression is present.
7. **Resume deliberately,** in a separately approved change: lift the database hold, then the
   variable, one campaign at a time, watching the first minutes of sending.

If the old database is not available (total loss), use the provider logs as the only source. Do
not resume a campaign whose gap cannot be reconciled; pause it and contact the workspace owner.

---

## 10. Required access

| System | Who | Access needed | For |
| --- | --- | --- | --- |
| Password manager | Owner + 1 named backup | Vault **EmailGenZ – Production critical keys**, 2FA, emergency kit stored offline | S1, S4, S5, S9 |
| Railway | Operator (existing CLI login) | Project admin on `campaignos-production` (create environments, services, buckets; manage backups and variables) | S2–S7, S10, S12 |
| GitHub | Owner (`eshah02`) | Repository admin: Actions settings, branch protection, merge | S8, S9 |
| GitHub | Operator | Write (push branch, open pull request) | S8 |
| GitHub | Deploy gate | Fine-grained token: this repository only, Contents read, Checks read, Metadata read, 90-day expiry | S9 and every deploy |
| GitHub | Billing view | Actions minutes usage (if the repository is private) | S8 onwards |
| Vercel | Owner | Project member able to edit environment variables (Production and Preview) and Deployment Protection; Instant Rollback | S11, S12, rollback |
| Vercel | Operator | At least Viewer: read the current production deployment id and the `API_PROXY_ORIGIN` value | Recovery runbook, S12 |
| Vercel | Optional | Team-scoped token with expiry, for CLI use instead of the dashboard | S11 |
| Resend | Owner | Create a separate, sending-only API key restricted to a staging sender (only if staging delivers account emails) | S10 |
| Operator machine | Operator | Administrator, to confirm BitLocker; PostgreSQL 18 client tools | S5 |

---

## Final approval checklist

Approve each line separately. Record the approver, the date and time, and the result.

| ✔ | Step | Approve | Downtime | Approved by / when | Result |
| --- | --- | --- | --- | --- | --- |
| ☐ | **S1** | Copy 4 encryption keys (+ active key ids, `JWT_SECRET`) into the restricted vault; fingerprint-verify | None | | |
| ☐ | **S2** | Railway on-demand backup `pre-phase5` | None | | |
| ☐ | **S3** | Railway daily/weekly/monthly backup schedule | None | | |
| ☐ | **S4** | Create `emailgenz_readonly` + `emailgenz_backup` roles; verify 21/21 | None | | |
| ☐ | **S5** | Encrypted off-platform backup; local restore test + key check; off-site storage location: ______ | None | | |
| ☐ | **S6** | Enable PITR in window: date ______ 02:00–02:30 PKT | **1–3 min (plan 10)** | | |
| ☐ | **S7** | PITR test restore to `postgres-restore-test`, verify, delete | None | | |
| ☐ | **S8** | Push `phase-5/production-foundation`, open pull request (no merge) | None | | |
| ☐ | **S9** | Branch protection on `main`, deploy-gate token, merge pull request (no deploy) | None | | |
| ☐ | **S10** | Create Railway `staging` environment (empty) and deploy `c74b67f` | None | | |
| ☐ | **S11** | Vercel Preview `API_PROXY_ORIGIN` for branch `staging` | None | | |
| ☐ | **S12** | Remove unused backend `API_PROXY_ORIGIN` with the next backend deploy; check the Vercel value | None | | |
| ☐ | **S13** | (Later release) Build `/api/health/ready`, then switch the Railway health check path | None | | |

Standing approvals that are **not** requested here:

- lifting the sending hold;
- any production data change, including the queue repair in section 9;
- deploying new application code;
- rotating any key.

## Execution log

| Step | Started (UTC) | Finished (UTC) | Operator | Verification result | Notes |
| --- | --- | --- | --- | --- | --- |
| S8 | 2026-11-30 18:57 | 2026-11-30 19:05 | Claude Code (owner-approved D1) | PR #1 opened; CI run 46490000454: all 4 jobs green on ubuntu-24.04 | The branch preview on Vercel failed in 7 s; Vercel production builds were unaffected |
| S9 | 2026-11-30 19:19 | 2026-11-30 19:28 | Claude Code (owner-approved) | Merge commit `671cdab` (parents `c74b67f`, `5b96229`); CI run 46494031730 green; deploy gate DEPLOY ALLOWED | Branch protection and rulesets **blocked**: GitHub returns "Upgrade to GitHub Pro or make this repository public". No deploy-gate token created (the stored Git login was used in-process) |
| Deploy | 2026-11-30 19:29 | 2026-11-30 19:31 | Claude Code (owner-approved) | Railway deployment `066593ac` SUCCESS; no pending migrations; health 200 directly and via Vercel; variables unchanged | Railway did not auto-deploy on merge; deployed by commit. Vercel production build of `671cdab` succeeded |
| S2 | 2026-11-30 19:20 | 2026-11-30 19:20 | Claude Code | **Blocked**, nothing created | Railway: "Manual backups and backup schedules are only available for Pro workspaces" |
| S3 | — | — | — | **Blocked** (same restriction as S2) | Needs Railway Pro |
| S4 | 2026-12-01 18:38 | 2026-12-01 18:39 | Claude Code (owner-approved) | **Verified.** `emailgenz_readonly` and `emailgenz_backup` created; `readonly-verify` 21/21; backup role read-only (write denied); health 200, no app errors | Via OpenSSH forward with a remote command (registered key). Passwords: random, SCRAM verifiers only, stored DPAPI-encrypted in `C:\Users\CP\EmailGenZ-Secrets\` pending the vault. App still connects as `postgres` (separate change) |
| S5 | 2026-12-01 18:40 | 2026-12-01 18:43 | Claude Code (owner-approved) | **Verified.** Backup 85 tables / 518 rows / 19 migrations, AES-256-GCM; restore check passed (checksum, decryption, restore, migrations, row counts, 880 constraints); key check passed; restored copy deleted | Files in `D:\EmailGenZ-Backups\` (owner's choice); backup key on C: (DPAPI). BitLocker not confirmed (no admin rights); owner noted the database holds no important customer data. Off-site copy still to be made |
| S4 (first attempt) | 2026-11-30 19:23 | — | Claude Code | **Blocked**, no role created | `railway connect --ssh` port forwarding refused by Railway's SSH gateway ("run ssh -L … with a shell or command, not -N"); `railway ssh` requires a registered SSH key (the local private key is missing). A dedicated key was generated locally but registering it needs the owner |
| S6, S7 | — | — | — | Not started | S6 (PITR) needs its own approval and a maintenance window; Hobby-plan eligibility is unknown until tried. S7 requires S6 |
| S10 | 2026-11-30 19:35 | — | Claude Code | **Partial.** Environment `staging` (empty, not duplicated), `Postgres-lJpR`, service `email-campaign-staging`, variables and fresh secrets set; staging safety check **SAFE 27/27** | Service settings (root directory `/backend`, build, start, pre-deploy, health check) could not be applied with Railway CLI 5.77.1 (`environment edit` reports "No changes"); set them in the dashboard, then deploy. No staging domain yet. Sign-in acceptance needs test addresses and a staging Resend key (or a seeded account) |
| S11 | — | — | — | **Blocked** | No Vercel access |
| S13 | 2026-11-30 19:40 | — | Claude Code | PR #2 opened: `/api/health/ready`; unit 308/308, integration 132/132 locally | Separate review; not merged or deployed |
