# Managed Resend domain reuse and roots reconciliation

Base: b8ac61eac80ab2d434085d9a7692d4fdf412188f. Branch: release/managed-domain-reuse. Local implementation; no production mutation, provider resource creation/deletion, DNS change, email, push or deployment authorized in this task.

## Confirmed cause

The previous create-first path looked for an existing domain only after a definite create refusal. Resend accepted another identity in a different region, bypassing that lookup. A separate stale-checkpoint race was found in source: the upsert result was consumed after acquiring a lease, although another caller could have completed between those operations.

Production read-only evidence from the preceding investigation:

- roots independently verified CampaignOS TXT ownership for marketing.rootsmultimedia.com.
- Original verified identity: 1138d725-66ed-4d8e-94b4-ae38a625e4b7, ap-northeast-1, created November 20 at 14:08:54 UTC.
- Incorrect managed identity: afa69acc-8047-4431-88bf-69af8b8189bd, us-east-1, created November 20 at 21:30:16 UTC immediately after the binding; status not_started.
- Stored managed requirements matched the incorrect identity's API response. not_started maps to Waiting for verification; this was not a fabricated status.
- Live DNS matched the original DKIM TXT and both sending CNAMEs. The new identity demanded different DKIM/CNAME values and MX/TXT where send.marketing.rootsmultimedia.com already has a CNAME. Do not publish the new conflicting requirements.
- No original provider-ID relay references or tenant claims; incorrect checkpoint had no encryptedSetup, relay or webhook. These are historical observations, not permission to skip fresh checks.

## Permanent fix

1. Fresh workspace TXT proof and current stored ownership are required before discovery. Ownership challenge/status is checked again after network discovery and before binding.
2. Fully enumerate the management credential's domain inventory (bounded five pages). Missing permissions, malformed/incomplete inventory or unavailable API stop provisioning; they never authorize creation.
3. Match exact canonical DNS names, including case/trailing-dot normalization. A parent/suffix/lookalike never matches.
4. Prefer one uniquely verified identity across regions. Multiple verified identities, or multiple unverified identities without a unique verified choice, require administrator reconciliation. Region is not tenant ownership.
5. Read the chosen ID through the same authenticated management account and validate ID, canonical domain and listed region. The API does not expose a stable account ID here; authenticated inventory/detail membership is the implemented account check, not a claim to an unavailable account UUID.
6. Reject other-workspace provider-ID relay references and managed claims. Existing workspace-domain ownership remains globally exclusive.
7. Only a completed empty inventory permits a domain POST. The durable DOMAIN_IN_FLIGHT fence remains before creation. An uncertain creation is never blindly retried. A definite refusal permits one read-only rediscovery, not another creation attempt.
8. Reload the checkpoint after lease acquisition. Concurrent application callers cannot act on a pre-lease provider ID/phase. Existing domain-restricted sending-key creation, encrypted storage and shared signed webhook safeguards are unchanged.

This does not give atomic exclusivity against unrelated external administrators/apps creating a domain between inventory and POST. No provider-wide conditional-create guarantee is assumed. Keep CampaignOS as the single managed-domain provisioner; ambiguous external races require reconciliation rather than repeated creates.

No frontend/protected files, API routes, dependencies, environment variables, Prisma models or migrations change. Existing 17 migrations are sufficient. Existing incorrect bindings are deliberately not silently rewritten.

## Separately approved production reconciliation

Tools: backend/scripts/reconcile-roots-managed-domain.cjs and the administrative-only managed-domain-reconciliation module. No HTTP endpoint is introduced. Default mode is read-only; do not run apply without separate explicit operator authorization.

1. Review/approve this code release separately. Deploy backend only through the normal controlled process, leaving CAMPAIGN_SENDING_SUSPENDED=true and Auto Deploy controlled. No migration is added. Preserve the verified backup and confirm a current backup before any write.
2. Schedule an operator window: do not click wizard Check status or run other provisioning tools during reconciliation. Do not alter DNS or either provider identity.
3. In the active backend environment, from its application/backend directory, run:

   node scripts/reconcile-roots-managed-domain.cjs

   Use the already authenticated Railway CLI SSH method; credentials remain in the backend environment. Do not export DATABASE_URL or use local credentials against production.
4. The preflight checks a local-to-backend private Railway database target, read-only database identity, effective sending hold, exact roots ownership/binding, both Resend IDs/names/regions, original verified sending status/records, current public DKIM/CNAME/MX/TXT values and the current CampaignOS TXT challenge. It returns only safe status metadata and a plan digest. DNS/account failures stop it. It does not call /verify, create resources or invoke the application's mutating status/check controller.
5. The transactional helper also checks no relay references to either ID, no competing managed claim, DNS_REQUIRED phase, null encryptedSetup/relay/webhook, no active lease, matching challenge and expected checkpoint timestamp. If any progressed, stop for a new plan; never clear it automatically.
6. Share the safe preflight outcome/plan digest for separate explicit production reconciliation approval. Approval for this local development task does not authorize step 7.
7. Only after approval, run in the same active backend environment:

   node scripts/reconcile-roots-managed-domain.cjs --apply --approved-plan <REVIEWED_PLAN_DIGEST>

   This repeats all provider/DNS checks. The serializable transaction locks the managed/domain rows, revalidates guards, switches only providerDomainId and public provider records, retains DNS_REQUIRED and clears only inactive lease bookkeeping. A single audit event records old/new IDs and previous public records/phase. Audit failure rolls back the change. A repeated already-applied operation makes no further write or duplicate audit. No credential, key, webhook, provider resource or DNS is created/deleted by this tool.
8. Rerun default read-only preflight: alreadyApplied=true, changed=false. Independently verify binding references the original ID, sending suspension remains true and exactly one reconciliation audit exists. Do not call wizard Check status until separately approving subsequent managed provisioning: that action can create the domain-restricted key and shared webhook even while campaign sending is suspended.

## Recovery and rollback

- Before commit, SQL/guard/audit failures roll back atomically. No retry loop hides failures or serialization conflicts. Investigate/review before a rerun.
- Code rollback to b8ac61e does not require database rollback: it already supports a valid existing providerDomainId. Prefer retaining the corrected binding and DNS.
- If separately authorizing a database reversal, first repeat ownership/provider/reference/lease/resource checks. Lock the same rows in a serializable transaction. Require that the target is still the original ID, phase remains DNS_REQUIRED and credentials/relay/webhook are still null. Restore the prior provider ID/public records/phase from the managed-domain-reconciled audit, insert a separate reversal audit, and commit together. If provisioning has progressed, do not reverse IDs or restore the whole database; stop for a new recovery plan.
- Neither identity is deleted. Removing the unused duplicate is a separate provider-resource approval after successful onboarding and reference checks.

## Approvals and release decision

Required separately: reviewed Git push/deployment; production reconciliation apply with a fresh plan digest/current backup; subsequent provider key/webhook provisioning; any duplicate-domain deletion; any sending activation/live test. None is authorized or performed automatically here.

Production reconciliation is NO-GO until explicit approval and fresh successful preflight. Campaign sending remains NO-GO/suspended. Local validation results and release manifest are recorded below after completion.

## Validation

Final local validation PASS. Clean backend npm ci, Prisma generation, backend build, TypeScript, Prisma schema validation and operator-script syntax checks passed. Final unit/security suite: 201/201, zero failures/skips. Fresh isolated PostgreSQL: provider authentication 8/8, managed onboarding 21/21, Resend 14/14, dispatch activation 11/11 and authentication integration 11/11. The 21 onboarding checks include duplicate/region selection, concurrent HTTP requests, tenant exclusion, ownership rotation, default-read-only reconciliation, progressed-credential/stale-checkpoint guards, audit-failure transactional rollback and idempotent application. Early validation caught a duplicate ownership guard after an interrupted filesystem patch; it was corrected, and build/TypeScript/schema validation plus the nine discovery tests passed. C: is full; the sandbox setup logger failed with Windows error 112. Approved external command execution continued using D: TEMP/cache/output paths (about 99 GB free). No system files or database files were deleted. The storage problem is not represented as fixed.


The first PostgreSQL run failed: 10/21 passed, 11 failed including the parent test and cascading setup failures. The new inventory GET consumed the existing provider budget, so the immediately following POST was refused by the application rate limiter. The fix uses the existing provider spacing before creation; no timeout or quota was increased. The expanded fixture also exhausted its shared API write quota; reset now clears that isolated per-case bucket alongside its existing managed/relay test buckets. Assertions and production throttles remain intact. Failed evidence remains at D:/campaign-os/.tmp/managed-domain-reuse-validation. Corrected evidence is separately retained at D:/campaign-os/.tmp/managed-domain-reuse-validation-corrected.

Corrected isolated database: campaignos_launch_1795241434000_0687c24223, 17 migrations/84 public tables, retained. The runner confirmed full normal email_saas table counts/digests and environment bytes unchanged, test public baseline unchanged, and zero production connections. Unit logs: D:/campaign-os/.tmp/managed-domain-reuse-unit-final.log. No real provider or email was used. No frontend/browser tests were rerun because this is backend-only; passing source/security tests do not prove every production dashboard action. All protected frontend files are unchanged from the reviewed base.

Exact seven-file release: MANAGED-DOMAIN-REUSE.md; backend/src/sending/domain-onboarding.service.ts; backend/src/sending/managed-domain-discovery.ts; backend/src/sending/managed-domain-reconciliation.ts; backend/scripts/reconcile-roots-managed-domain.cjs; backend/test/managed-domain-discovery.test.cjs; backend/test/domain-onboarding-postgres.cjs. Dependency lockfiles, schemas, migrations, environment files and frontend files are unchanged. Secret review found no new credentials/artifacts; one scanner match was an unchanged synthetic test fixture already present in b8ac61e. GitHub main was rechecked as b8ac61e before local commit preparation.

Code release: GO for review/controlled deployment with sending held. Reconciliation: NO-GO until separate explicit authorization and fresh successful preflight. Sending activation: NO-GO. External administrators/apps must not provision the same name concurrently: this API flow cannot promise a provider-wide atomic uniqueness guarantee. No push/deployment or production apply occurred.
