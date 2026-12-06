# Managed Resend webhook recovery — local release, 2026-11-21

Base: `e997d851ac03e9541a83ba7bde4ab68874796f95`, independently verified against GitHub main. Worktree: `D:\campaign-os\.tmp\managed-webhook-recovery`; branch: `release/managed-webhook-recovery`.

## Decision

**Local code release: GO after the final checks below. Production deployment/recovery: separate explicit approval required.** PostgreSQL validation passed on an attested disposable cluster; recovery of the original stuck local cluster is not required for these tests. No production connection or mutation, real provider resource creation, email or production flag change occurred. The local commit is identifiable with `git log -1` on this release branch; no push or deployment is authorized.

## Diagnosis

Source-confirmed interacting guards:

1. `DomainOnboardingService.sharedWebhook` uses `SendRateBucket.key = managed-shared-webhook` as a durable global fence. Count 1 means an unresolved creation; `resetAt` expiration does not authorize a second creation. The original implementation raises `SHARED_WEBHOOK_RECONCILIATION_REQUIRED` after abandonment. This is intentional protection against ambiguous provider success.
2. The old path persisted `WEBHOOK_IN_FLIGHT` and the reservation before validating `publicBase('RESEND')`. A missing/invalid HTTPS base can throw a non-provider exception, retain the fence and result in `SUPPORT_REQUIRED / SETUP_CHECK_FAILED` without a provider POST. This is a reproduced source path, **not proof of the exact historical production exception**. A later local database failure could also produce the generic error. The operator-reported state is consistent with this path.
3. `check()` returns immediately on `SUPPORT_REQUIRED`; repeated wizard checks cannot recover it. This must remain true for ambiguous provider creation.
4. Activation accepts only an `UNTESTED` relay. Testing the incomplete relay sets `RESEND_WEBHOOK_CONFIGURATION_REQUIRED`; merely clearing the phase/fence would subsequently fail activation. No-send testing cannot succeed without a valid webhook ID and signing secret.

The production facts supplied by the operator (verified ownership/provider domain; existing restricted key/relay; no webhook; abandoned reservation; failed relay test) were not rechecked against production in this local implementation task.

## Local changes

Seventeen files only; no frontend, protected dashboard/shared file, schema, migration, dependency or environment-file change:

| File | Purpose |
| --- | --- |
| `backend/src/sending/domain-onboarding.service.ts` | Validate HTTPS endpoint before setting an in-flight checkpoint; inventory provider webhooks before ordinary creation; retain uncertainty fencing. |
| `backend/src/sending/managed-provider.ts` | Allow bounded GET-only webhook inventory pagination on the fixed Resend origin. |
| `backend/src/sending/managed-webhook-recovery.ts` | Administrative, plan-bound recovery; read-only preview, strict resource/ownership guards, durable audited reservation, single create or validated adoption, atomic encrypted checkpoint completion. |
| `backend/scripts/recover-managed-webhook.cjs` | Default-read-only production operator tool, scoped to one workspace and domain by a recorded platform-admin approval (`--approval-id`; no customer identifier is compiled in); explicit apply/creation/evidence options; separate no-send test. Never loads `.env`, starts workers or prints secrets. |
| `backend/test/managed-webhook-recovery.test.cjs` | Inventory completeness, pagination, failures, HTTPS and provider-operation restrictions. |
| `backend/test/managed-webhook-recovery-postgres.cjs` | New isolated PostgreSQL recovery, concurrency, rollback, encryption preservation, ambiguity and retest cases. |
| `backend/test/domain-onboarding-postgres.cjs` | Extend the mock for read-only webhook inventory; existing assertions retained. |
| `backend/scripts/run-webhook-recovery-isolated.cjs` | Bootstrap only a new private PostgreSQL 18 cluster under `D:\campaign-os.tmp`, verify identity, run mocked suites and normally stop only that instance. |
| `backend/test/disposable-postgres-guard.cjs` | Attest URL, port, directory, system identifier, database and process token, with read-only native SQL verification. |
| `backend/test/disposable-postgres-preload.cjs` | Block environment-file loading and external/port-5432 network access; classify errors safely; redirect generated evidence away from source baselines. |
| `backend/test/disposable-postgres-guard.test.cjs` | Eleven positive/negative target-guard tests. |
| `backend/test/auth-integration.cjs` | Require the attested disposable directory in explicit disposable mode instead of loading `.env` or accepting the original cluster. |
| `backend/test/local-qa-only.cjs` | Verify disposable identity instead of loading `.env` in explicit disposable mode; retain legacy guards. |
| `backend/test/resend-campaign-postgres.cjs` | Bind port assertion to the attested port in disposable mode; preserve behavior assertions. |
| `backend/test/dispatch-activation-postgres.cjs` | Same strict attested-port selection for dispatch regression. |
| `backend/test/managed-webhook-recovery-cli.test.cjs` | Read-only default and successful/failed no-send test process-exit semantics. |
| `MANAGED-WEBHOOK-RECOVERY.md` | Evidence, limits and separately approved production procedure. |

The administrative recovery intentionally requires:

- Effective `CAMPAIGN_SENDING_SUSPENDED=true` at preview, reservation, provider mutation and commit.
- Fresh independent DNS TXT ownership evidence, current database ownership/challenge, enabled exact single-domain managed relay, verified exact provider domain read using the management account.
- Same existing restricted API key in both encrypted checkpoints, a valid persisted API-key ID, no unexpected webhook references or credentials, no jobs/submission references, no competing provider claim or provisioning lease.
- Only the known incomplete phase/error/relay states, and a durable reservation at least ten minutes past its expiration. That age is a quiet-period guard, **not evidence of provider non-creation**.
- A complete bounded provider inventory; zero matching hooks for creation, or exactly one enabled expected-endpoint hook with all required subscriptions and retrievable valid signing secret for adoption. Partial inventory, duplicate endpoints, unexpected IDs/status/secret or missing subscriptions fail closed. No provider updates/deletes occur.
- A SHA-256 reviewed plan binding the domain, tenant, endpoint, provider ID, complete database checkpoint fingerprint, subscriptions and proposed webhook ID. The digest contains no printed credential material. A changed checkpoint requires a new review.
- For legacy zero-inventory `SETUP_CHECK_FAILED`, explicit evidence that no prior create was submitted **and** separate permission to create exactly one webhook. The tool records an opaque evidence/change-ticket reference, not logs or secrets. The reference is an operator attestation; code cannot establish the historical fact. Do not supply it without verified evidence. If that evidence cannot be obtained, recovery remains blocked for provider-assisted investigation.
- For `PROVIDER_UNAVAILABLE`, prior recovery intent, or any other ambiguous create, zero inventory cannot authorize another POST, even with that attestation. Resolve provider outcome; a single verified existing hook can later be adopted under a freshly reviewed plan.

Reservation/audit commit happens before network mutation. PostgreSQL advisory and row locks serialize recovery with the ordinary shared fence; checkpoint and resource checks repeat at commit. No database transaction spans provider network calls. Failed post-claim operations retain the durable fence and intent; never blindly rerun `--apply`. Successful recovery atomically updates both encrypted envelopes with the webhook, keeps all previous credential fields/key/relay/domain IDs, resets only the known incomplete relay to `UNTESTED`, clears tested-version/failure, records one completion audit and advances to `ACTIVE`. It does **not** mark the connection connected or authorize sending. A real existing adapter test must subsequently verify the domain and webhook using GET-only requests. SMTP/provider acceptance remains separate from confirmed delivery. Svix verification is unchanged.

## Final validation evidence

The operator authorized a separate disposable PostgreSQL instance. The runner never reads existing `.env` files or credentials, connects to port 5432, controls PID 5800, or accesses `D:\PostgreSQL\18\data`. Original-cluster preservation in this run means no access/write, not fresh verification of its internal integrity.

| Check | Actual result |
| --- | --- |
| Installed binaries | PostgreSQL **18.6**, existing PostgreSQL 18 tools; no installation or upgrade |
| Final instance | `127.0.0.1:55432`, database `campaignos_launch_1795265513782_6ef782c161` |
| Data directory | `D:\campaign-os.tmp\webhook-qa-1795265513781-132c3f9852f6\data` |
| System identifier | `7710606673188391212`, different from the forbidden original cluster |
| Migration chain | **17 completed**, **84 public tables**, new database only |
| Webhook recovery | **17/17** PostgreSQL checks |
| Managed onboarding | **21/21** PostgreSQL checks |
| Resend lifecycle | **14/14** PostgreSQL checks |
| Dispatch activation | **11/11** PostgreSQL checks |
| Authentication | **11/11** PostgreSQL checks |
| PostgreSQL total | **74 passed, 0 failed, 0 skipped**; public baseline stayed empty |
| Final unit/security | **225 passed, 0 failed, 0 skipped**, including 11 target-guard and 3 CLI tests |
| Build / TypeScript | Passed |
| Prisma generation / validation | Passed, Prisma **6.19.3**, no upgrade |
| New-instance lifecycle | Normally stopped only the disposable instance; data and logs retained; no forced termination |
| Production / original-cluster connections | **0 / 0** by target construction and guards |

Artifacts: `D:\campaign-os.tmp\webhook-qa-1795265513781-132c3f9852f6\result.json` and sanitized suite logs. Final unit evidence: `D:\campaign-os\.tmp\managed-webhook-recovery-validation\unit-release-final.log`. The new directory is private to its owner, Administrators and SYSTEM. Bootstrap uses SCRAM-SHA-256 and data checksums; its generated synthetic password file is removed immediately. Runtime credentials remain in memory, not manifests/logs. App tests use a nonsuperuser role owning only this disposable database. Read-only native identity checks attest port, directory and system identifier before tests and Prisma CLI children. Providers stay mocked; external/port-5432 networking and app `.env` loading are blocked. There is no fallback to a legacy target within this runner.

Historical failures are retained, not retried away:

- Original-cluster preflight failed in recovery mode before a test database was created. The operator later reported that cluster stuck in shutdown; that separate administration issue is not diagnosed or repaired here.
- Initial disposable bootstrap used `initdb --pwfile=-`, unsupported by this Windows binary. It failed before startup. The corrected runner uses a private generated QA password file and immediately removes it. Failed artifacts: `D:\campaign-os.tmp\webhook-qa-1795265057089-251ab8d18872`.
- First real PostgreSQL webhook run: **14 passed / 3 failed**, comprising two subcases and their parent. The GET mock incorrectly required an explicit method rather than HTTP's default GET. The audit-failure proxy omitted delegates and failed before reaching the transaction. Both fixtures were corrected while preserving expected outcomes. Failed logs remain at `D:\campaign-os.tmp\webhook-qa-1795265177330-1aa96ae8f254`. Corrected targeted run passed **17/17**, followed by the complete **74/74** run.
- No P1001 appeared in the final isolated run. No failures were automatically retried, timeouts increased or assertions skipped. Earlier unrelated automation/P1001 and 9,999/10,000 capture observations are not declared resolved; no throughput claim is made.
- QA `pg_ctl` uses private output files to avoid Windows child-held pipes; this is runner transport handling, not a timeout increase or application change.
- CLI review caught a failed no-send test returning process exit 0 despite `passed:false`; it now exits 1, with focused tests. Default CLI mode remains read-only.

QA-only variables: `CAMPAIGNOS_DISPOSABLE_QA`, `CAMPAIGNOS_QA_PORT`, `CAMPAIGNOS_QA_ATTESTATION`, `CAMPAIGNOS_QA_TOKEN`, `CAMPAIGNOS_ISOLATED_DATABASE`, plus existing QA approval/simulation/evidence switches. **No new production variable is required.** Do not configure QA flags in Railway/Vercel. Reproduce with `node scripts/run-webhook-recovery-isolated.cjs`; each run creates a new cluster and stops at the first failure.

All frontend files remain unchanged versus the base, covering the protected dashboard/shared files. Existing auth/security/sending behavior has source, unit and PostgreSQL evidence above; browser/dashboard end-to-end preservation was not retested. Existing dependency risks are unchanged; no new dependency or migration is introduced. Exact staged scope and secrets/artifact review are required before committing.

### Earlier validation evidence (historical, superseded by disposable run)

- Clean locked backend `npm ci --prefer-offline --no-audit --no-fund`: passed, 584 packages; no lockfile/dependency changes. Existing package deprecation/script notices remain.
- Prisma client generation: passed, Prisma 6.19.3. No upgrade performed.
- Backend build and TypeScript: passed, including final rerun after the final TypeScript guard changes. Operator script and new test JavaScript syntax checks passed.
- Prisma schema validation: passed using an inert local validation URL, without connecting to a database.
- Backend unit/security tests: **211 passed, 0 failed, 0 skipped** (includes five new webhook tests and existing authentication, encryption, tenant/origin, redirect, sending and signature tests).
- PostgreSQL runner: **BLOCKED before any test database or role was created**, exit 2 during native read-only identity inspection. Direct native `psql` confirmed `FATAL: the database system is in recovery mode` at local `127.0.0.1:5432`. Windows `postgresql-x64-18` is Running. Logs contain the two matching FATAL entries; the underlying recovery cause was not established. No restart/reset/data-directory change attempted. This is distinct from an intermittent Prisma P1001; it was a direct PostgreSQL refusal, not retried away.
- At diagnostic time C: had approximately 2.61 GB free and D: 98.61 GB. Disk exhaustion is not established as the cause.
- Artifact: `D:\campaign-os\.tmp\managed-webhook-recovery-validation\result.json` records failure before database creation, no production connections and no completed suite. The original database received only failed read-only connection attempts; original record integrity could not be queried while it rejected connections. No application database writes were issued.
- The 16 new PostgreSQL subcases, existing onboarding/Resend/dispatch-activation/auth integration suites **have not passed for this candidate**. They remain required. The isolated runner is prepared to run them once local PostgreSQL health is restored; it must not silently retry failures or point to production/original application schemas.
- No UI changes or browser validation claimed. Protected files are unchanged by this candidate; builds alone are not an end-to-end dashboard preservation audit.
- Final unit/security rerun: **211 passed, 0 failed, 0 skipped**, artifact `D:\campaign-os\.tmp\managed-webhook-recovery-validation\unit-final.log`. Exact eight-file scope, whitespace check and artifact/dependency/migration/frontend exclusions passed. Credential-pattern review found only pre-existing synthetic mock values in the original onboarding test; no new real credentials found.

### Earlier local PostgreSQL diagnosis (historical; not re-inspected in disposable run)

Read-only Windows/native inspection confirms `postgresql-x64-18` is Running, service PID 4100, managed postmaster PID 5800, and both IPv4/IPv6 port 5432 listeners belong to that postmaster, not SSH. Service command uses installed PostgreSQL 18 `pg_ctl.exe` and `D:\PostgreSQL\18\data`; the PID file agrees. Native `pg_isready` reports **rejecting connections**. No credentials were used for that readiness probe.

`pg_controldata` reports cluster state `in production`, last checkpoint time 2026-11-21 12:13:35 PKT / completion log 12:16:56 PKT, checkpoint LSN `2/3356F680`, minimum recovery ending location `0/0`, and no backup start/end location. There is no `recovery.signal`, `standby.signal` or `backup_label`; no configured standby/restore command was found in the inspected safe setting metadata. These are observations, not proof that WAL replay is currently progressing or that the database is corrupt.

The inspected recent PostgreSQL logs show the connection-rejection FATALs but no contemporaneous startup/redo progress, PANIC, missing-WAL or disk-write error explaining them. Windows event metadata showed no matching PostgreSQL application crash; the queried recent storage-error event IDs returned none. Available physical memory was approximately 1.27 GiB and free virtual memory approximately 2.66 GiB, so exhaustion was not established. Postmaster threads were waiting; privileged process paths/start times were unavailable through this session. `pg_ctl status` incorrectly appeared to report no running server relative to the independently observed live listener/PID; access restrictions are a possible explanation, not a proven service outage.

**Confirmed immediate blocker:** the actual local postmaster rejects new clients as in recovery. **Underlying root cause and replay progress remain unconfirmed** from available read-only evidence; do not attribute it to corruption, Prisma, a tunnel, or storage exhaustion. No restart, service stop, WAL operation, database write, environment/config change or production connection was performed. Tests must not substitute another target or silently retry around this failure.

The next proposed recovery action requires operator approval: one controlled local PostgreSQL service stop/start (no force-kill, resets or file deletion), followed by read-only readiness/identity checks. First ensure local applications can tolerate a connection interruption and existing backups are retained. A restart is a proposed normal recovery action, **not a confirmed fix for the unestablished underlying cause**. If an orderly stop does not complete or startup reports a specific WAL/storage error, stop for PostgreSQL administration; do not escalate to forceful/destructive repair. Once health and identity are restored, resume the isolated runner and retain the initial failed result as evidence.

## Separately approved production procedure (do not execute yet)

1. Review the final disposable validation evidence, exact diff and local commit. Recovery of the original local database is not needed for these tests. No production migration or new environment variable is required: existing encrypted JSON/checkpoint/audit storage is reused. Existing 17 migrations suffice.
2. Obtain approval to push and deploy this backend-only code. Keep production sending suspended and automated workers held under existing controls; verify active release SHA, health, production backup and database identity. Code deployment alone does not repair the existing binding or create provider resources. Ordinary wizard actions remain stopped at `SUPPORT_REQUIRED`.
3. Run only default read-only preflight **inside the active backend environment**, using its existing credentials (not a locally copied URL):

   ```powershell
   node scripts/recover-managed-webhook.cjs --workspace-id <reviewed-workspace-uuid> --domain marketing.rootsmultimedia.com --approval-id <approval-uuid>
   ```

   Phase 7C review: the recovery scope is not compiled into the application, and it no longer comes from an operator-written file. Before running the CLI, a platform administrator (a user in `PLATFORM_ADMIN_USER_IDS`) records the approval through the authenticated API: `POST /api/platform/sending/recovery-approvals` with `workspaceId`, `domain`, `providerDomainId`, `ticket` and a required `reason`. The API checks that the workspace's managed binding matches that domain and provider domain ID, writes a `PlatformAuditEvent` (`sending.platform.managed_webhook_recovery_approved`) with the approver and time taken from the session and the server clock, and returns `approvalId` and `expiresAt` (7 days). The CLI loads that row read-only and refuses to continue unless the approver is still a platform administrator in the CLI's environment, the approval is not older than 7 days or more than 60 s in the future (a small clock-skew tolerance), the workspace name still matches, and `--workspace-id` and `--domain` match the approval exactly. `--scope-file` is no longer accepted. Residual risk: anyone with direct write access to the production database could insert such a row; that access is the production trust boundary (application-role separation is still pending).

   Review exact verified provider domain ID `1138d725-66ed-4d8e-94b4-ae38a625e4b7`, existing relay preservation, plan digest, endpoint and inventory result. Verify active environment/release separately. The CLI validates internal Railway host/database and read-only database identity, but does not independently prove deployment provenance.
4. If no matching hook exists, obtain historical evidence proving the old create request was never submitted (sanitized provider/server evidence with a change-ticket reference). An empty list and generic error alone are insufficient. If the outcome remains ambiguous, stop and ask provider support to resolve it; do not manufacture evidence or clear the fence manually.
5. Obtain **separate explicit approvals** for the exact plan's database reservation/checkpoint/audit changes and the one external webhook creation. No approval is implied by code review or deployment. Only after both approvals and a fresh matching plan:

   ```powershell
   node scripts/recover-managed-webhook.cjs --workspace-id <reviewed-workspace-uuid> --domain marketing.rootsmultimedia.com --approval-id <approval-uuid> --apply --approved-plan <reviewed-digest> --allow-one-webhook-create --no-prior-create-evidence <reviewed-evidence-ticket>
   ```

   If the preflight instead finds one valid existing hook, separately approve its adoption/checkpoint change; omit creation/evidence flags. Never create a second hook to replace an uncertain one. Never delete either provider domain, an API key, relay or webhook as part of this recovery.
6. After success, rerun the default command read-only. Require `alreadyApplied=true`, `changed=false`, exact webhook/relay/domain IDs and suspended sending. Inspect aggregate audit confirmation (one recovery completion), no new key/domain/relay and no unexpected binding changes. If apply fails/appears ambiguous, **stop**; do not repeat it blindly. Database completion may have rolled back after provider success. Fresh read-only investigation and a newly approved adoption plan are required once lease/quiet-period guards permit it.
7. Separately approve a no-send connection test (it writes a connection-test/audit record, so it is **not read-only**):

   ```powershell
   node scripts/recover-managed-webhook.cjs --workspace-id <reviewed-workspace-uuid> --domain marketing.rootsmultimedia.com --approval-id <approval-uuid> --test-connection
   ```

   Require `CONNECTED`, correct enabled HTTPS endpoint and exact subscriptions: `email.sent`, `email.delivered`, `email.bounced`, `email.complained`, `email.delivery_delayed`, `email.failed`, `email.suppressed`. Signing secret stays encrypted/server-only; normal Svix checks remain mandatory. This test sends no messages and grants no sender confirmation, campaign approval, consent or quota exemption.
8. Re-run read-only validation, verify suspension still effective, health and unchanged authentication/workspace behavior. Production sending activation remains a separate gate, including provider quotas, sender mailbox verification, consent/suppression, approved revisions, queue safety and signed event handling. Do not claim actual delivery from a connection test.

## Recovery/rollback limits

The provider POST and database commit cannot form one transaction. An interrupted/ambiguous creation deliberately requires reconciliation; no retry timeout or automatic fence reset can make that safe. Provider webhook creation is not assumed to support idempotency keys: the documented create API does not specify them. See [Resend create webhook](https://resend.com/docs/api-reference/webhooks/create-webhook), [list webhooks](https://resend.com/docs/api-reference/webhooks/list-webhooks) and [Resend webhook reference](https://github.com/resend/resend-skills/blob/main/skills/resend/references/webhooks.md) for read-back signing-secret behavior.

Before any production apply, retain a verified production backup and approve any narrowly scoped checkpoint recovery separately. A pre-POST transaction failure makes no provider request. A post-POST transaction failure preserves the old database credential envelopes and an unresolved durable intent; investigate/adopt rather than create again. Do not erase the intent/audit or rewind checkpoints to retry creation. Code rollback to `e997d851` requires no down migration, but must retain sending suspension and must not reverse a completed encrypted webhook checkpoint or delete external resources automatically. Stop for an explicitly reviewed recovery plan if post-apply verification differs.

### Earlier approved restart attempt — blocked by Windows permissions (historical)

The operator explicitly approved one normal service restart. The service command was revalidated as targeting D:\PostgreSQL\18\data. One Restart-Service invocation failed before it could stop the service: Cannot open postgresql-x64-18 service on computer '.'. This command session lacks the necessary Windows service-control access; sandbox escalation does not grant an Administrator Windows token. No actual stop/restart completed and no further restart was attempted. Subsequent read-only checks show the service still Running and localhost:5432 still rejecting connections; recent PostgreSQL log entries still report recovery mode. No files, databases, environment values or production resources were changed. Isolated PostgreSQL tests remain blocked and no local release commit was created. An operator must execute the authorized normal restart from an Administrator PowerShell, then report readiness; do not repeat restarts if recovery persists.

## Follow-up hardening (release/managed-webhook-recovery-v2, 2026-11-21)

Base: `924713abe807c424424b0c3dcde160533ae3d10e`. Backend only; no frontend, schema, migration, dependency or environment-variable change.

Production diagnosis from source plus the operator's dashboard screenshots (no production access):

- The Connections card renders `{settings.publicOrigin}/api/webhooks/email-provider/{provider}?relayId=…` in the frontend. `settings.publicOrigin` is computed live per request as `publicBase('CAPTURE')`, which returns `http://localhost:3000` only when `SENDING_PUBLIC_BASE_URL` is unset or empty in the serving backend process. The localhost value is therefore current runtime evidence, not history. The path shown is the unmanaged relay path for every relay; managed relays actually use `/api/webhooks/email-provider/resend-managed` (frontend display defect, unchanged here).
- The connection test shows `0 ms`, which matches the pre-network return at `resend-campaign.ts:27`: the relay credentials hold no webhook ID/secret.
- With the variable not effective, e997d85 throws from `publicBase('RESEND')` after `WEBHOOK_IN_FLIGHT` and the shared fence are persisted and before the POST argument is evaluated, so the fence is retained and the binding becomes `SUPPORT_REQUIRED / SETUP_CHECK_FAILED`. Exact historical exception remains UNVERIFIED.

Changes:

| Area | Change |
| --- | --- |
| Recovery ambiguity | A `managed-webhook-create-submitted` audit row is committed immediately before the only POST; ambiguity counts those rows, minus ones resolved by a definite provider rejection (`managed-webhook-create-rejected`, 4xx/429 only). Pre-POST stops record `managed-webhook-recovery-stopped-before-submit` and no longer block a freshly reviewed retry. Claim markers without `markerVersion: 2` (924713a format) remain ambiguous. |
| Signed events | `receiveManagedResend` authenticates and correlates by the recorded shared webhook, workspace and relay, not by `phase: ACTIVE`, so bounces/complaints are not discarded when a provider-domain recheck moves a binding to `DNS_REQUIRED`. |
| Re-activation | A binding whose relay already holds the identical shared webhook re-activates without a credential rewrite; a relay whose only failure was `RESEND_WEBHOOK_CONFIGURATION_REQUIRED` (same key, no hook) receives the recorded hook by exact compare-and-set and returns to `UNTESTED`. |
| Shared-fence tenants | `SUPPORT_REQUIRED / SHARED_WEBHOOK_RECONCILIATION_REQUIRED` (raised only before that binding issued any webhook request) may resume solely into reuse of an already recorded shared webhook, with key/relay already present; audited as `sending.managed-shared-webhook-reuse-resumed`. All other support states remain stopped. The shared-hook source no longer depends on binding phase. |

Validation (isolated only): backend TypeScript and build passed; unit/security **225/225**; disposable PostgreSQL 18.6 on 127.0.0.1:55432 (new cluster `D:/campaign-os.tmp/webhook-qa-1795272430313-38e8dfac25cb`, original cluster not accessed, instance stopped): 17 migrations; webhook recovery **22/22**, managed onboarding **23/23**, Resend lifecycle **14/14**, dispatch activation **11/11**, authentication **11/11**, total **81/81**. Prior run on this candidate: onboarding 21/23 from a test assertion that omitted the `sending.` audit prefix (product code unchanged; assertion corrected). The first runner launch from Git Bash stopped before initdb because GNU `whoami` shadowed Windows `whoami.exe`; the runner was then launched from PowerShell unchanged.
