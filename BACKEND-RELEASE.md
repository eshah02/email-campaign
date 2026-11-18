# CampaignOS — backend-first release preparation, November 19, 2026

**Preparation PASS; production deployment awaits separate approval.** This is a
backend-only change set based on `origin/main` `384d41651ba7b40bd457a259814ee3317ac76b4c`.
No staging, commit, push, deployment, database write or environment change was
performed. Google clearance is still unresolved: public signup/full SaaS launch
remain NO-GO. Actual production login and provider delivery remain unverified.

## Git preservation and reconciliation

Starting working tree: 25 modified tracked files, 24 untracked files, zero staged;
local main `8c72c12` is one commit behind the owner-confirmed GitHub main `384d416`.
All 49 pending files were copied with SHA-256 manifest/status to
`.checkpoints/backend-release-1795031816386/` before preparation. No stash/reset,
checkout, merge, rebase or original-file replacement was used.

The upstream commit changes only four frontend files: auth-api, auth-portal,
account-security and next.config. There are **no backend changes** between those
commits. A fresh candidate was exported from origin/main and overlaid with exactly
the 24 backend paths below. Its frontend is the committed upstream version, with
none of the pending frontend work. This validates the release against the actual
upstream baseline without disturbing local work. The manual commands use a new
worktree/branch based on that same commit, rather than merging into a dirty tree.
The remote ref was not fetched during this run; the pinned cached ref agrees with
the owner's confirmed SHA. The manual remote check stops if GitHub has advanced.

## Exact release scope

The smallest complete reviewed implementation/test set has 24 backend files plus
this release record and AUTH-RECOVERY-RUNBOOK.md: **26 files**. Keep the package
manifest/lock and Prisma schema/migration together. Dependency changes retain
Prisma 6 and include previously tested compatible multipart/CLI transitive fixes.

```text
backend/auth.env.example
backend/package.json
backend/package-lock.json
backend/prisma/schema.prisma
backend/prisma/migrations/20261116130000_auth_completion/migration.sql
backend/scripts/auth-retention.cjs
backend/src/main.ts
backend/src/auth/auth.controller.ts
backend/src/auth/auth.guard.ts
backend/src/auth/auth.service.ts
backend/src/auth/crypto.ts
backend/src/auth/security-settings.ts
backend/src/auth/transactional-email.ts
backend/test/auth-fixtures.cjs
backend/test/local-qa-only.cjs
backend/test/auth-integration.cjs
backend/test/auth-security.test.cjs
backend/test/auth-availability.test.cjs
backend/test/auth-completion-api.cjs
backend/test/auth-completion-postgres.cjs
backend/test/auth-completion.test.cjs
backend/test/auth-memory.cjs
backend/test/auth-public-readiness.test.cjs
backend/test/dependency-regression.test.cjs
AUTH-RECOVERY-RUNBOOK.md
BACKEND-RELEASE.md
```

Implementation includes persistent encrypted mail idempotency, change-password/
password-history, account activity, opt-in workspace MFA policy, bounded password
work/throttling, safe auth availability errors and an operator-approved retention
tool. The retention script is not wired to a startup task or schedule.

The other pending frontend files, frontend browser/transport test additions,
browser-launch scripts, analytics-only fixture correction and broader launch
documentation/tools stay in the original working tree for a later reviewed
release. In particular, the new untracked auth-transport.test.cjs depends on new
frontend forms and belongs to that later release. It is not deleted or weakened.
Every existing tracked unit test remains in the backend candidate and runs.
AUTH-RECOVERY-RUNBOOK.md provides the operational recovery/ambiguous-mail policy.
No environment file, secret, backup, generated output or QA fixture data belongs
in this commit.

## Validation and preservation

Current working-tree backend/frontend builds and TypeScript checks passed;
Prisma validation passed. All 142 local unit/security tests and eight synthetic
HTTP parent/child checks passed, with zero failures/skips and no production calls.
The isolated backend candidate passed its entire 139-test unit/security suite
and eight synthetic HTTP parent/child checks, zero failures/skips, against the
unchanged origin/main frontend. Its build, TypeScript and Prisma validation also
passed. The three-test count difference is the new frontend-only transport suite
deferred above, not skipped or weakened existing tests. Installed dependency trees
were reused; a clean npm ci was not claimed. Logs: `.tmp/backend-release-unit.log`,
`.tmp/backend-release-auth-http.log`, `.tmp/backend-release-candidate-unit.log`,
`.tmp/backend-release-candidate-http.log` and
`.tmp/backend-release-frontend-build.log`.

The prior fresh PostgreSQL rehearsal passed 11 authentication and 10 persistence
tests plus six real-proxy browser flows; it is not rerun or represented as a new
database test here. Source/backup preservation was reconfirmed read-only. The
production-snapshot rehearsal retains 15 migrations/82 public tables. Its
original restored source remains 14/79 and unchanged. Production counts/backup
and deployment settings in this report are owner-confirmed, not private-control-
plane observations. The empty archive does not establish historical user data.

All 14 prior SQL files match origin/main byte-for-byte. Migration 15 is the only
additional migration; reviewed SHA-256:
`b4a3973e6b040c3c5fbe4831920def1f6a38cc457a443e531d3a0398b040cd25`.
It creates only AuthMailEnvelope, AuthPasswordHistory and WorkspaceAuthPolicy,
with primary keys, one secondary index and three RESTRICT-delete foreign keys.
There is no existing-row update/delete, column removal or credential rewrite.
Foreign key creation needs brief locks on referenced tables. The migration's
transaction has lock_timeout=5s and statement_timeout=30s; avoid busy periods.
Prior isolated migration command wall time was 7.972 seconds, not a production SLA.

### Existing Dashboard and Milestones 1–8 Preservation Audit

All 37 protected files match the saved baseline and HEAD. The clean backend
candidate also matches all 37. No dashboard/shared/frontend file is in its diff
from origin/main. Existing API contracts and business data models are retained;
workspace policy enforcement returns immediately with extensions disabled.
No dashboard redesign or business-workflow change was made. Current backend
unit/security regressions run; historical responsive browser/navigation coverage
does not prove all populated business workflows, live integrations or production
visuals. Those are not claimed as newly reverified by builds alone.

## Confirmed Railway behavior and migration execution

Owner-confirmed pre-deploy: `npx prisma migrate deploy`, provider timeout: none;
start: `node dist/main.js`. Verify backend root and build generate the Prisma 6
Linux client and compile dist before starting; do not copy Windows QA overrides.
Pre-deploy receives the production environment. Therefore a backend deployment
of this commit **will apply Migration 15 to production before starting the new
backend**, even though extensions and signup are disabled. A GitHub push can
trigger this automatically. Pushing is therefore a production migration action,
requiring explicit approval and coordinated Vercel/Railway auto-deploy ordering.
No pre-deploy or start setting was changed here.

Prisma deploy consults _prisma_migrations and uses its migration locking; with
the confirmed 14 completed migrations/checksums, only Migration 15 is pending.
After successful completion, future deploys see it applied and do not rerun its
SQL. This is history-based idempotence, not a promise of exactly-once execution
under every infrastructure failure. Keep one deployment/migration job in flight;
do not also run a manual migration or add a second migration to start. A crash or
lock failure must stop release and trigger inspection of history/DDL; never
blindly retry, migrate reset/db push or falsely mark a failed migration applied.
The provider's unlimited pre-deploy timeout does not override SQL lock/statement
timeouts, Prisma's lock behavior or an operator's finite monitoring window.

Keep existing production security flags unchanged and verify privately before
approval that signup is closed, delivery/extensions are disabled and marketing
flags remain held. If effective flags differ, stop for owner review; do not
silently change settings. With extensions disabled, startup skips the new-table
readiness query, mail stays off, history writes/workspace policy checks are gated.
Existing bcrypt/scrypt login, TOTP/recovery and session checks remain enabled.
Safe OFF defaults in the example do not alter actual deployment variables.

## Manual staging and commit — NOT executed

Do not run this until the reviewed diff is accepted. These commands create a new
release worktree/branch and leave D:\campaign-os and all its pending files alone.
Use the prepared hash manifest; stop if it is missing or any file changed. Do not
copy .env or node_modules into the release. The worktree needs its own npm ci and
Prisma generation for an independent clean install/build before a push approval.

```powershell
$ErrorActionPreference = 'Stop'
Set-Location D:\campaign-os
$expectedBase = '384d41651ba7b40bd457a259814ee3317ac76b4c'
$remoteLine = git ls-remote origin refs/heads/main
if ($LASTEXITCODE -ne 0 -or !$remoteLine) { throw 'Cannot verify remote main' }
if (($remoteLine -split '\s+')[0] -ne $expectedBase) { throw 'Remote advanced; stop and re-review' }
if ((git rev-parse origin/main).Trim() -ne $expectedBase) { throw 'Unexpected local origin ref' }
if (git diff --cached --name-only) { throw 'Unexpected staged files in original workspace' }
$manifest = Get-Content -Raw .tmp\backend-release-manifest.json | ConvertFrom-Json
if ($manifest.base -ne $expectedBase -or $manifest.files.Count -ne 26) { throw 'Unexpected release manifest' }
foreach ($entry in $manifest.files) {
  $source = Join-Path 'D:\campaign-os' $entry.file
  if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256) { throw "Reviewed file changed: $($entry.file)" }
}
$releasePath = 'D:\campaign-os\.tmp\backend-release-worktree'
if (Test-Path -LiteralPath $releasePath) { throw 'Release directory already exists; do not overwrite' }
git worktree add -b release/auth15-backend $releasePath $expectedBase
if ($LASTEXITCODE -ne 0) { throw 'Worktree creation failed' }
foreach ($entry in $manifest.files) {
  $target = Join-Path $releasePath $entry.file
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
  Copy-Item -LiteralPath (Join-Path 'D:\campaign-os' $entry.file) -Destination $target
}
Set-Location $releasePath
$releaseFiles = @($manifest.files | ForEach-Object { $_.file })
git add -- $releaseFiles
if ($LASTEXITCODE -ne 0) { throw 'Staging failed' }
git diff --cached --check
if ($LASTEXITCODE -ne 0) { throw 'Diff check failed' }
$staged = @(git diff --cached --name-only)
if (Compare-Object ($releaseFiles | Sort-Object) ($staged | Sort-Object)) { throw 'Staged files differ from manifest' }
if ($staged | Where-Object { $_ -like 'frontend/*' }) { throw 'Unexpected frontend modification' }
git diff --cached --stat
# Privately review the full staged diff; no secrets should be shared in chat.
git diff --cached
# STOP here if any path, migration, secret scan or scope is unexpected.
# Only after the human review above:
git commit -m "Complete backend authentication security and additive migration 15"
if ($LASTEXITCODE -ne 0) { throw 'Commit failed' }
git log -1 --oneline
# No push, merge to main or deployment is authorized by these commands.
```

The release branch is based on current GitHub main, without any frontend patch.
Its existence/commit does not itself deploy. Do not push it to an auto-deploying
branch or merge it before explicit production migration/deployment approval.
The other launch docs describe the broader combined frontend/backend candidate;
their blanket staging list is **not** the backend-only release list.

## Approved deployment sequence and stop conditions

1. Separately approve the exact backend commit, Migration 15 and coordinated
   auto-deploy behavior; record the previous backend deployment/image SHA. Confirm
   current backup age/provenance/restore result, correct production database
   binding and application-role CREATE/schema/table privileges privately.
2. Verify existing closed-signup, delivery-off/extensions-off and marketing holds;
   preserve key rings, JWT and database credentials. Do not change flags in this
   release. Do not automatically redeploy Vercel merely because it shares the repo.
3. Build backend with locked dependencies, Prisma 6 generation and dist output.
   Release backend only. Monitor the one configured pre-deploy migration job.
4. If migration fails/blocks, stop rollout: capture sanitized error code, migration
   name and duration. Inspect actual DDL/history/lock state read-only. Do not start
   new code against an uncertain schema or repeatedly restart a failing migration.
5. After successful pre-deploy, verify 15 completed migrations (previous checksums
   unchanged), 82 public tables if baseline remains 79, three expected new tables/
   constraints and preserved pre-release aggregate counts. Use operator-controlled
   read-only queries; do not expose rows, credential hashes or connection strings.
6. Verify node dist/main.js healthy, /api/health direct and via Vercel return 200,
   config still registrationMode=closed/emailDeliveryAvailable=false/
   workspaceMfaPolicyAvailable=false, and unsigned /auth/me returns 401. Confirm
   SHA, no migration/query errors or secret-bearing logs. Callback non-credentialed
   checks must retain validated same-origin routing; never send real OAuth codes.
7. Successful production account login is a later explicitly approved browser
   smoke using an existing dedicated account: login writes sessions, activity and
   throttle records. Check Secure/HttpOnly/Lax host-only cookie, refresh, MFA and
   logout; never treat anonymous health as proof of login. Stop for DB/session
   errors, redirects or sensitive logging. Do not bypass Google's warning to test.
8. Keep signup/mail/extensions/marketing held. Frontend remediation, actual inbox
   delivery, Google review/clearance and public activation are separate releases/
   approvals. No campaign or automation smoke sends are part of this release.

## Rollback and remaining risks

Before migration: cancel the deployment, retain prior running backend. During an
uncertain failure: inspect transaction/history before any operator-reviewed
recovery. Migration SQL is transactional but a failed Prisma record can remain.
After success: rollback only to the recorded compatible backend image/commit;
leave all three additive tables and migration history in place. Preserve original
records, new accounts, mail/jobs/envelopes and historical key IDs. Keep transactional
delivery off when rolling back to the older retry adapter. Never restore over the
live database, down-migrate/drop tables or mark failed SQL applied automatically.
The production backup is recovery evidence, not an automatic rollback command.

The current known dependency audit still has three high findings in deepmerge-ts,
@prisma/config and Prisma; no automatic major upgrade/force fix is authorized.
Earlier import-graph evidence found none loaded by the server module, but CLI/build
exposure remains and requires explicit risk acceptance or reviewed remediation
before deployment approval. Google clearance is mandatory for public activation,
not claimed by this backend preparation. Current private flags/role rights and
production login/delivery cannot be certified from local tests.

**Single next action:** review this 26-file backend candidate and explicitly
approve (or decline) its production Migration 15 plus backend deployment with all
activation flags held, including a decision on the three residual high findings.
No production action follows without that separate approval.
