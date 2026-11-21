# Case-specific failed duplicate reconciliation guard

Base: da245e6091aa4e17cbd9fc62ee41534b41d9d18f. Branch: release/failed-domain-reconciliation. This is a local-only administrative-tool fix. No production reconciliation, provider operation, DNS change, sending, push or deployment was performed.

## Root cause and decision

The original guard deliberately accepted only not_started/pending duplicate identities. Production read-only preflight later observed the unused duplicate as failed, so it stopped before opening the apply transaction. That was a conservative guard assumption, not evidence that the verified original domain or its DNS had failed.

A failed unused identity can be detached from this binding without changing either provider resource, provided every existing safeguard still passes. This release adds no general failed-domain adoption rule. The exception requires ALL of:

- marketing.rootsmultimedia.com exactly;
- verified target 1138d725-66ed-4d8e-94b4-ae38a625e4b7 in ap-northeast-1, verified sending enabled;
- failed duplicate afa69acc-8047-4431-88bf-69af8b8189bd in us-east-1;
- the verified domain's current owning workspace/binding, whose name or slug identifies roots;
- fresh provider, public DNS and independent CampaignOS TXT ownership proof through the unchanged reviewed operator script;
- matching current challenge, unchanged checkpoint, expected DNS_REQUIRED phase, no setup error and no active provisioning lease;
- no encrypted setup, relay or webhook, no relay references to either provider ID and no competing managed claim;
- additionally, no campaign job through this sending domain and no encrypted submission reference through either provider identity or this domain.

Unknown/verified/temporary_failure or other unexpected duplicate statuses still fail. Other failed domains/IDs/regions fail. Existing not_started/pending behavior is unchanged. No credential/key material is read or logged by the new checks. Provider identities are never deleted or edited.

## Apply safety and concurrency

Default script mode remains read-only. Apply still requires the separately reviewed plan digest and explicit operator authorization. The same serializable transaction locks the managed/domain records, repeats ownership/unused-state/reference checks, uses the optimistic checkpoint condition, updates only the intended binding/public records, and writes the audit atomically. An audit error rolls back. Repeated reconciliation is a no-op. Concurrent attempts must produce exactly one audit/change; a second caller may observe the already-applied state or receive an explicit PostgreSQL serialization conflict. Errors are not automatically retried or hidden.

The operator script remains unchanged: backend/scripts/reconcile-roots-managed-domain.cjs. It obtains both provider identities using GET only and validates the original domain records and ownership TXT against live DNS. No provisioning API or /verify request is introduced. The administrative helper has no HTTP endpoint or startup hook.

## Production procedure and approvals

1. Separately review/approve the code release and controlled deployment. Keep CAMPAIGN_SENDING_SUSPENDED=true; do not run wizard provisioning during reconciliation. No migration, dependency, frontend, API-contract or environment-variable change is required. Existing 17 migrations remain sufficient.
2. After the operator confirms the new release is active and healthy, repeat only the default read-only preflight inside the active backend:

   node scripts/reconcile-roots-managed-domain.cjs

3. Inspect its newly generated result/digest. A previously passed check is not a substitute for this fresh run. Any new credentials, relay, webhook, lease, reference, tenant claim, ownership/DNS/provider change must stop the operation.
4. Obtain separate explicit production reconciliation approval and confirm the backup before any apply. This local implementation task does not authorize it. The separately reviewed apply procedure remains in MANAGED-DOMAIN-REUSE.md.
5. No duplicate provider identity deletion, further key/webhook provisioning or sending activation is included. Each requires its own approval. Sending stays suspended.

Rollback: redeploy da245e6 while retaining the sending hold. No migration rollback is needed. If the binding has already been safely reconciled, code rollback does not require reverting it. Any database reversal remains separately reviewed under the original audit/unused-resource safeguards; never restore/delete provider resources automatically.

## Validation

Final local validation PASS. Clean locked backend npm ci, Prisma generation, backend build, TypeScript and Prisma schema validation passed. Unit/security suite: 206/206 passed, zero failures/skips. Targeted failed-domain PostgreSQL: 12/12; existing managed onboarding: 21/21; authentication integration: 11/11. All passed on the first test execution with no retry loop or timeout/assertion weakening. Only a new isolated local PostgreSQL database and synthetic fixtures may be written. The normal local database, original worktrees, backups, environment files and protected dashboards must remain unchanged. C: is still full; validation uses approved external command execution with D: TEMP/cache/log paths. No system files are removed.


Targeted tests cover failed-unused acceptance/read-only preflight, encrypted credentials, relay, webhook and lease rejection, competing tenant claim, changed provider identities/status/region, stale proof/checkpoint and rotated ownership, transactional audit-failure rollback, concurrent exactly-one audited change and repeated idempotent application. Unit tests additionally assert job/encrypted-submission-reference rejection and roots/workspace/region/domain scope. Explicit serialization aborts are allowed only by their P2034 or SQLSTATE 40001 identity; unrelated failures, including P1001, fail the test.

Evidence: D:/campaign-os/.tmp/failed-domain-reconciliation-unit.log and D:/campaign-os/.tmp/failed-domain-reconciliation-validation/result.json plus per-suite logs. Fresh retained isolated database: campaignos_launch_1795245035100_f1accd6b36; 17 migrations, 84 public tables. Full normal email_saas public counts/digests and original environment bytes remained unchanged. The test public baseline is unchanged; production connection count is zero. No provider/DNS/email calls were made by the new targeted tests. No frontend/browser tests were rerun because no frontend file changes.

Exact four-file release: backend/src/sending/managed-domain-reconciliation.ts; backend/test/failed-domain-reconciliation.test.cjs; backend/test/failed-domain-reconciliation-postgres.cjs; FAILED-DOMAIN-RECONCILIATION.md. The reviewed operator script, all protected dashboard files, dependency manifests/lockfiles, schemas/migrations and environment examples are unchanged. Secret/artifact review found no credentials or accidental files. GitHub main was reverified at da245e6091aa4e17cbd9fc62ee41534b41d9d18f before commit preparation.

GO for local release review/controlled code deployment with sending suspended. A fresh default read-only production preflight can safely be repeated after deployment; its success is not asserted in advance. Production reconciliation apply remains NO-GO until a fresh passing plan and separate explicit operator authorization. Sending activation remains NO-GO. No production records/resources/settings were changed, no reconciliation apply was run, and nothing was pushed/deployed.
