# Managed sending-domain onboarding

Base: 2056498dee209e6f0549c797b0637d1966a4d61e. This feature is local only. No production access, provider provisioning, email, push, deployment or configuration change was performed. The original dirty tree and all prior releases are preserved.

## Customer flow

Sending infrastructure has one approved additive entry point, **Set up sending domain**, opening a dedicated wizard. Legacy domain, SMTP, Gmail and CAPTURE controls remain available. An Owner/Admin enters the business domain, receives guided record instructions with Copy controls and provider hints, checks verification, saves an existing sender mailbox and legitimate business postal address, and explicitly requests mailbox confirmation only when sending is authorized. No customer API key, webhook secret, encryption key or DNS-provider password is collected by this wizard.

Nameserver hints identify Cloudflare, GoDaddy, Route 53, Namecheap and Vercel; other hosts have a neutral guided fallback. Detection is a hint, not an ownership proof. Links are a fixed HTTPS allowlist, never a URL discovered from untrusted DNS. Preserve website/MX records and existing SPF/DMARC policies. Receiving is disabled on newly provisioned provider domains; inbound-mail records are not suggested.

The states distinguish ownership/setup required, DNS checking, verified, sender setup required, completed sender setup and administrator reconciliation. A global sending hold remains visible even when DNS and provider setup succeed. The wizard does not declare an unselected campaign ready: current revision approval, consenting recipients, suppressions, limits, roles and dispatch readiness remain enforced by the existing Delivery flow. API acceptance remains distinct from signed delivery evidence.

## Automatic DNS capability findings

Resend documents Domain Connect for Cloudflare within its own authenticated dashboard. The reviewed public API/OpenAPI exposes domain registration, DNS records and verification, but no supported CampaignOS-embedded Domain Connect authorization URL/endpoint. Consequently **no DNS provider is advertised as automatically connected by this release**. Every provider uses the working guided fallback in CampaignOS. Do not reuse undocumented Resend internal endpoints, invent provider support or redirect customers into the platform's provider account. A future approved DNS integration requires its own supported authorization flow/template and security review.

Ownership TXT and provider verification are coordinated in the same wizard but not conflated. First publish the unique `_campaignos.<domain>` proof; only after a fresh successful workspace proof is provider provisioning allowed. Then the wizard supplies the returned email-authentication records. This can require two visits to the DNS console. A pre-existing provider-verified domain does not prove workspace ownership. Removing this extra proof would weaken tenant isolation.

## Platform provisioning and isolation

The approved model uses one platform-managed **campaign** provider account. `CAMPAIGN_RESEND_MANAGEMENT_KEY` is a backend-only full-access management credential. It is never written to a relay, sent to a browser or reused from `AUTH_EMAIL_*`. Each verified workspace domain gets a separately created `sending_access` key with `domain_id` fixed to its provider UUID. That restricted key alone submits campaign/confirmation messages. Verification reads use the management key only after checking the tenant, domain, relay, stored credential and provider binding. Existing unmanaged Resend connections keep their existing key/verification behavior.

The existing globally unique SendingDomain already prevents cross-workspace duplicate ownership. The new ManagedSendingDomain additionally binds provider UUIDs and relay UUIDs to that domain/workspace with composite foreign keys. Customers cannot replace managed connection credentials through the legacy configuration endpoint. Setup is Owner/Admin-only, origin/session protected and throttled. Provider calls use a fixed HTTPS host, refuse redirects, have a ten-second timeout and a shared conservative request budget.

One signed **platform webhook is shared** across managed customer domains, avoiding a webhook per domain. Its endpoint is `SENDING_PUBLIC_BASE_URL/api/webhooks/email-provider/resend-managed`. The first setup creates it automatically; later setups reuse it without returning its secret. Global persistent fencing serializes creation. The signing secret is encrypted under each binding's workspace AAD; each relay contains only its own scoped sending key plus encrypted webhook material. Incoming requests are authenticated before resolving recipient tags, then use the existing receiver's signature, provider-message, immutable From/To, submission, tenant and deduplication checks. Authentication mail/confirmation events cannot mutate campaign records. Unmanaged Resend webhook URLs remain unchanged.

Provisioning persists encrypted checkpoints. Definite 429 refusals can be retried after throttling. A timeout, 5xx or crash during resource creation requires reconciliation; it never blindly creates another key/webhook. If every binding holding the shared secret is removed, the persistent shared marker prevents silently creating an additional endpoint. No automatic resource deletion, account/domain transfer, secret rotation or reconciliation write is implemented.

Shared account residual risk: compromise of the management credential affects every domain in that provider account. Sending keys are domain-restricted but account quotas, suppressions and reputation infrastructure remain shared. Keep campaigns separate from authentication provider credentials and preferably in a separate provider account. Operator approval of this model does not remove its blast radius. Verify actual provider account capacity/permissions; standard provider plans do not offer unlimited domains or webhook endpoints. Existing unmanaged endpoints also consume the account's webhook quota.

The existing globally unique domain registry also reserves unverified domains. A reservation in another workspace can therefore block a rightful owner's self-service setup; this is an availability/support risk inherited from the existing model. This release preserves that rule and returns a dispute/support error rather than automatically taking over another workspace. Disputes require fresh independent ownership proof and a separately reviewed recovery decision; no database reassignment or deletion is automated. A broader pending-claim/expiry redesign is outside this compatible release. Existing sender addresses already attached to a legacy connection are likewise not silently rebound; an administrator must review any such change and its effect on approvals/jobs.

The shared webhook's reserved `managed-shared-webhook` SendRateBucket entry is a durable provisioning fence, not expiring rate history. Do not prune it. State 1 represents unresolved/in-flight creation and state 2 records creation even if its last workspace binding is later removed. Keep it and encrypted binding history in backups. At the reviewed pricing, provider domains are limited to 3/10/1,000 on Free/Pro/Scale, and webhook endpoints to 1/5/10; confirm the actual account's allowances before activation. A shared endpoint avoids per-customer webhook exhaustion but cannot remove domain/email/account limits.

An already registered domain can be linked after a definite registration refusal only when fresh workspace ownership proof succeeds, an exact domain-name match exists in the configured campaign account, and neither a managed binding nor a legacy Resend connection assigns its provider UUID to another workspace. Discovery is server-only and bounded to five pages of 100 domains; nothing about other customer domains is returned. No provider-domain configuration, DNS, legacy connection or existing sender is changed. This supports the already provider-verified marketing.rootsmultimedia.com after its fresh workspace proof, subject to those checks. Ambiguous registration, cross-workspace conflicts, missing matches, account capacity and discovery beyond that bound require support; domains are never transferred, deleted or recreated to bypass a conflict.

## Migration and configuration

Migration **17**, `20261120190000_managed_domain_onboarding`, creates one empty checkpoint table, its indexes and two workspace-bound foreign keys. It does not update existing rows or alter prior migration files. Domain and relay deletion cascade to the new dependent checkpoint only. Adding foreign keys briefly locks referenced tables. Production remains at migration 16 until separate approval. Test migration 17 only in new isolated databases; no reset/db push is needed. Retain the new table on code rollback.

Native catalog verification confirmed 14 columns, eight indexes, two validated cascading composite foreign keys and ciphertext TEXT storage. The applied migration checksum matches the reviewed SQL. Prisma's read-only schema comparison against the isolated 17-migration database returned an empty diff. All 16 previously released SQL migration files remain byte-identical. Storage availability is checked before onboarding can create a domain or contact the provider; Prisma connection/transaction availability failures are not relabeled as provider throttling.

New backend-only Railway settings:

| Name | Purpose |
| --- | --- |
| `ENABLE_MANAGED_SENDING_ONBOARDING` | Exact `true` enables managed setup and managed submission. Default is disabled. |
| `CAMPAIGN_RESEND_MANAGEMENT_KEY` | Dedicated campaign-account full-access `re_...` key for resource provisioning and verification, never a frontend setting. |

Existing `ENABLE_RESEND_CAMPAIGNS`, `ENABLE_CAMPAIGN_SENDING`, `CAMPAIGN_SENDING_SUSPENDED`, `SMTP_CREDENTIAL_KEYS`, `SMTP_ACTIVE_KEY_ID`, `UNSUBSCRIBE_SIGNING_KEY`, `SENDING_PUBLIC_BASE_URL`, workspace authorization/suspension and quotas still apply. Preserve existing values and historical encryption keys. No Vercel variable or authentication-mail change is required. Missing new configuration fails closed without querying the new table for ordinary unmanaged sending. Shared webhook creation is automatic; no customer webhook variables are required. Do not move the management key to NEXT_PUBLIC_* or an ordinary connection.

## Safe rollout and recovery

1. Obtain separate code/migration/configuration approval. Validate a current production backup/restore and a fresh aggregate queue inspection. Establish a sending hold; never infer safety from an old empty snapshot.
2. Keep auto-deploy controlled. Deploy frontend first, then backend and approved migration 17. Railway's pre-deploy migrate deploy will apply it automatically after an approved backend deployment. Confirm 17 completed migrations and expected schema.
3. Keep campaign sending suspended. Configure the dedicated management key and enable managed onboarding. `ENABLE_RESEND_CAMPAIGNS=true` is needed for connection testing, but the global/workspace hold must stay active. Setup and no-email verification do not require lifting the hold.
4. Onboard a new approved internal domain. Confirm exact scoped key permissions, DNS, shared webhook signature/events, connection checks and secret-free customer responses. Review account domain, email and webhook limits and support any pre-existing-domain conflict explicitly.
5. Obtain separate live-email approval, inspect queues again and authorize one mailbox confirmation and one opted-in internal campaign recipient. Mailbox confirmation is intentionally blocked by sending suspension; coordinate the controlled window so no other eligible job can dispatch. Verify API acceptance separately from signed delivery, unsubscribe and suppression behavior. Re-establish the hold before broader activation.
6. On a rollback, hold sending first and inspect all managed jobs/uncertain submissions. Disable managed onboarding/submission and return to the compatible prior code, keeping table/checkpoints, provider resources and historical encryption keys. Never automatically replay an uncertain send, delete provider domains/keys, or restore an old database over current records.

Recovery must be performed by an authorized operator: inspect the recorded phase and provider resources without exporting keys, reconcile an accepted-but-unrecorded resource, and review orphaned scoped keys. A lost/rotated management key must be replaced within the same intended campaign account and retested. Shared webhook secret rotation needs a separately reviewed coordinated update/overlap across bindings; do not edit a single connection. Existing keys/secrets are not rotated by this release.

## Existing Dashboard and Milestones 1–8 Preservation Audit

Only protected `frontend/components/sending/sending-dashboard.tsx` has approval for a narrow wizard integration: import, additive entry button, rendering/closing the dedicated dialog, and status refresh. All wizard presentation is in a new dedicated component using existing classes. No shared CSS, navigation, themes or other protected component is changed. Existing 28 browser checks and backend M1–8 regressions remain unchanged; additional onboarding assertions are additive.

## Validation evidence and release decision

Local validation PASS. Production activation remains NO-GO pending separately approved migration/configuration, provider-account checks, current queue inspection and controlled live verification. Google security clearance remains unconfirmed. No production control or real provider delivery was tested by this release.

| Validation | Actual result |
| --- | --- |
| Clean pinned installs, frontend/backend builds and TypeScript checks | PASS; no package or lockfile changes |
| Prisma generation and validation | PASS |
| Unit/security/synthetic HTTP suite | 191/191 passed, none skipped |
| Browser suite | 32/32 passed, zero retries; original 28 cases preserved |
| New PostgreSQL onboarding coverage | 15/15 passed |
| Full isolated PostgreSQL regressions | Auth 11, auth persistence 10, Resend 14, invitations 7, M1–3 API 29, campaigns 10, dispatch activation 11, sending 17, Google 18, analytics 20, automation 22, experiments 21: all passed |
| Large-load checks | Unchanged full 10,000-recipient capture, automation and experiment suites passed |
| Final focused PostgreSQL run after review | Onboarding 15, Resend 14, dispatch activation 11: all passed |
| Schema | 17 completed migrations, 84 public tables; native catalog verification and empty Prisma schema diff passed |
| Original data | Full table-count/digest snapshot unchanged; normal email_saas remains 14 migrations/79 tables; zero production connections |

Desktop 1440px dark, tablet 820px light and mobile 390px dark flows were checked, including copy controls, errors, sending holds and overflow. Visual review replaced a horizontally scrolling table inside the new wizard with record cards; no shared styles changed. This is evidence for tested routes and source preservation, not a claim that every production dashboard interaction was exercised.

Initial backend build exposed a typed JSON guard; it was fixed. Initial browser checks passed 29/32; three new cases exposed a missing concise accessible label on the new domain field, which was fixed without changing assertions. Initial PostgreSQL onboarding passed 12/12 and legacy Resend passed 14/14. The broad driver then stopped because it invoked the unchanged auth-persistence suite with `schema=public`; its safety guard correctly refused. The driver was corrected to create/migrate its required separate QA schema. An initial sandbox engine-download failure required approved network execution. A Windows Prisma DLL lock during the full integration run was resolved by waiting for that run to finish, then successfully regenerating; no test process was forcibly interrupted. All failed artifacts/databases are retained. No assertion was removed, skipped or weakened, no reset was used, and no hidden retry wrapper exists. No P1001 occurred in the successful full or focused runs; database availability errors remain visible.

Evidence is retained outside Git under the original workspace's `.tmp/domain-onboarding-validation-final`, `.tmp/domain-onboarding-validation-postreview`, `.tmp/domain-onboarding-schema-evidence.json`, `.tmp/domain-onboarding-prisma-diff.json` and `.tmp/domain-onboarding-review.json`; browser artifacts are in the release worktree's ignored `frontend/test-results/domain-onboarding-final-cards`. Both isolated databases are retained for inspection. Existing backups, environment files, all 50 original pending files and all 37 original protected files are preserved. The release modifies only the one explicitly approved protected integration file.

Previously reported backend tooling dependency advisories remain residual risks; this feature makes no dependency updates and does not claim a fresh audit or remediation. Production monitoring, backup access controls, shared-account quotas, key rotation/recovery and Google clearance require operator verification. Guided DNS is implemented; embedded automatic DNS is not claimed.

## Exact release file manifest

Only these 16 files belong to this release. No credentials, real DNS/provider fixtures, builds, dumps, logs or test databases are committed.

- `DOMAIN-ONBOARDING-RELEASE.md`
- `backend/campaign.env.example`
- `backend/prisma/migrations/20261120190000_managed_domain_onboarding/migration.sql`
- `backend/prisma/schema.prisma`
- `backend/src/sending/domain-onboarding-guidance.ts`
- `backend/src/sending/domain-onboarding.service.ts`
- `backend/src/sending/managed-events.ts`
- `backend/src/sending/managed-provider.ts`
- `backend/src/sending/resend-campaign.ts`
- `backend/src/sending/sending-setup.service.ts`
- `backend/src/sending/sending.controller.ts`
- `backend/test/domain-onboarding-postgres.cjs`
- `backend/test/domain-onboarding.test.cjs`
- `frontend/components/sending/domain-onboarding.tsx`
- `frontend/components/sending/sending-dashboard.tsx`
- `frontend/test/campaign-dispatch.spec.ts`

Primary capability references reviewed November 20, 2026:

- https://resend.com/docs/guides/dns/cloudflare
- https://resend.com/docs/api-reference/domains/create-domain
- https://resend.com/docs/api-reference/api-keys/create-api-key
- https://github.com/resend/resend-openapi/blob/main/resend.yaml
- https://resend.com/docs/api-reference/webhooks/create-webhook
- https://resend.com/pricing
- https://resend.com/docs/knowledge-base/account-quotas-and-limits
