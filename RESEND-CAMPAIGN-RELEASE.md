# Resend HTTPS campaign transport

Local implementation based on fa7cb40d7045908b360252de79e188960a5624cf. No push, deployment, production query/write, variable change or real email was performed for this feature. The original dirty working tree and completed security release remain separate.

## Architecture and trust boundaries

RESEND is an additional string-valued connection/job mode. SMTP, Gmail and CAPTURE retain their existing adapters. ProviderRouter routes RESEND to a dedicated campaign adapter; no AUTH_EMAIL_* setting or authentication mailer is reused. Each connection belongs to one workspace and one owned domain. Its API key and webhook secrets use existing tenant/relay-bound AES-256-GCM credential encryption.

The no-send connection test retrieves the configured domain from the fixed https://api.resend.com endpoint and requires matching domain UUID/name, verified status and enabled sending capability. Redirects are refused. Customer-supplied hosts cannot change the HTTPS destination. Domain-read and webhook-read API permissions are necessary: a sending-only key cannot pass this check. The connection test also retrieves the configured webhook UUID and verifies its enabled status, exact HTTPS endpoint, all required event subscriptions and signing secret against provider metadata; a merely plausible local signing secret is insufficient. Use a dedicated campaign provider account/key; do not grant another workspace access to it or reuse the authentication key. A full-access key has broader provider privileges and must be treated accordingly.

Workspace authorization, global campaign controls, platform/workspace suspensions, quotas, fresh connection testing, domain ownership, mailbox confirmation, sender version, postal address, current revision approval and current recipient consent/suppression remain mandatory. Resend verifies provider SPF/DKIM through its domain API; SMTP-specific root-domain SPF and selector checks are not incorrectly imposed on Resend's return-path subdomain. CampaignOS ownership and DMARC checks remain required. Auth, MFA, roles, CSRF/origin and session contracts are unchanged.

## Durable requests and delivery semantics

Migration 16 adds CampaignApiSubmission. One recipient has one encrypted immutable request, stable provider idempotency key, relay version, expiry and optional provider message ID. Composite foreign keys enforce workspace/relay/recipient binding. Normal authorized parent deletion cascades only to the new dependent envelope; no existing delete behavior is restricted. Request payloads contain recipient/content/unsubscribe links and are never returned in APIs or logs.

Resend retains idempotency keys for 24 hours. This implementation permits retries only within a conservative 23-hour envelope lifetime, with exactly the original payload and key. Definite HTTP 429 refusals use bounded retry-after (60 seconds to one hour) and existing three-attempt/quota limits. Re-rendering cannot replace the original unsubscribe link. Credentials/relay-version changes prohibit reusing an old request. HTTP 5xx, 408, 409, malformed acceptance, transport timeout and post-submission crash are conservatively UNKNOWN: no automatic replay, relay fallback or fresh-key resend. An API 409 is not proof of acceptance or rejection. Operator/provider reconciliation is required. Safe automatic recovery is limited to work that never began submission.

A successful API response records ACCEPTED_BY_PROVIDER and provider ID, never DELIVERED. Signed events may reconcile an UNKNOWN outcome. Only a verified delivery event establishes delivery to the recipient mail server; it does not prove inbox placement or a human read. No actual delivery has been verified locally.

Webhooks use Svix HMAC-SHA256 over the exact raw body, event ID and timestamp, constant-time comparison and a five-minute freshness window. Campaign purpose/recipient tags, encrypted original From/To, provider ID, submitted recipient, workspace and relay must correlate. Auth mail and sender confirmations cannot update campaign records. Job/consent locks and unique event IDs serialize concurrent duplicates. Negative outcomes remain sticky across out-of-order events. Permanent bounce and complaint suppress future workspace sending; provider suppression is separately represented as SUPPRESSED and conservatively suppresses future local sending. A downstream delivery delay never resubmits an accepted message. Complaint thresholds retain existing workspace suspension behavior.

Webhook secret changes retain up to ten prior secrets encrypted in the connection for historical event verification. Further rotations require a separate connection rather than silently discarding historical keys. Keep historical campaign encryption keys for retained envelopes/events. No automatic envelope/key deletion or retention purge is introduced.

## Migration and rollout

20261120150000_resend_campaign_submission is additive: one new empty table, its primary/unique/index constraints and two composite foreign keys. It does not update/drop existing records, columns or indexes. Adding foreign keys briefly locks referenced recipient/connection tables; deployment should use an approved sending hold and a quiet window. Railway pre-deploy migrate deploy will apply migration 16 once. Do not push this feature without separate production migration/deployment approval and a current validated backup. A normal 15-migration production database is insufficient to enable this adapter.

Keep ENABLE_RESEND_CAMPAIGNS=false during rollout. A disabled adapter does not query the new table for existing SMTP/Gmail/CAPTURE sends; existing auth startup requirements remain unchanged. Roll forward if possible. Code rollback leaves the additive table/data intact; never drop it or restore an old database over current writes. Before code rollback, suspend Resend dispatch and review all prepared/queued/running/UNKNOWN recipients: old code does not support RESEND connections/jobs. Preserve encrypted envelopes, keys and provider IDs for reconciliation.

## Required configuration and operator procedure

All server variables belong in Railway, not NEXT_PUBLIC_*:

- New: ENABLE_RESEND_CAMPAIGNS=true only at separately approved activation.
- Existing: ENABLE_CAMPAIGN_SENDING, CAMPAIGN_SENDING_SUSPENDED, SMTP_CREDENTIAL_KEYS, SMTP_ACTIVE_KEY_ID, UNSUBSCRIBE_SIGNING_KEY, SENDING_PUBLIC_BASE_URL and existing SENDING_* quotas/workers. The key ring is JSON mapping retained key IDs to random 32-byte base64 keys; the signing key is 32-byte base64; the public base is an HTTPS origin without a path. Do not rotate existing values as part of this release.
- Existing Vercel server-side API_PROXY_ORIGIN remains unchanged. No frontend secret or new public build flag is needed.
- Workspace smtpEnabled remains the existing external-campaign authorization bit for compatibility; it now also governs Resend. It is not an environment variable.
- Dedicated campaign apiKey (re_ prefix), webhookSecret (whsec_ signing secret), webhookId (provider webhook UUID), one allowed domain and providerReference (Resend domain UUID) are workspace settings, encrypted at rest. No global campaign Resend key fallback exists.

1. Obtain separate production approval. Reconfirm active database, a current backup/restore, migration history and aggregate armed/due/future/in-flight/UNKNOWN jobs; the earlier zero-backlog snapshot is not current evidence. Review automation/experiment queues if enabled. An authorized operator establishes a safe sending hold before deployment; this work does not change flags.
2. Keep Railway auto-deploy held. Deploy the frontend first, then the backend/migration 16. Verify the exact release SHA, health, 16 completed migrations, auth/cookies/MFA and preserved dashboard flows. Keep both campaign switches/suspension under operator control.
3. In Resend, use a dedicated campaign account/key and verify the exact sender domain. Publish provider-issued SPF/return-path and DKIM records and a suitable DMARC policy. Provider API verification is required in addition to CampaignOS's unique DNS ownership TXT challenge. Review provider account limits, acceptable-use requirements and domain authorization; no increase in plan/provider limits is implied by application quotas.
4. As workspace Owner/Admin, add/verify the CampaignOS domain (Resend DKIM selector is commonly resend; use the actual provider instructions), then create a Resend HTTPS connection with the exact verified domain UUID and a campaign API key with required domain-read access. Create a dedicated Resend webhook endpoint at SENDING_PUBLIC_BASE_URL/api/webhooks/email-provider/resend?relayId=<connection-id>. Obtain its webhook UUID and signing secret through the provider console and save both securely in that connection. Connection IDs are not authorization credentials. Create the connection as an untested draft first, then create the provider endpoint using its returned connection ID and save the actual webhook UUID/secret. The no-send test fails closed until those fields match the provider configuration.
5. Subscribe to email.sent, email.delivered, email.bounced, email.complained, email.delivery_delayed, email.failed and email.suppressed. Ensure delivery/webhook retry monitoring. Keep auth/invitation webhooks separate.
6. Test the connection (HTTPS GET only; no email). A domain-read permission refusal is a configuration blocker, not a reason to bypass verification. Set conservative quotas within actual Resend account limits. Verify an exact From mailbox through the dedicated HTTPS confirmation message only after separate live-email approval; confirmation acceptance is not delivery. Saving a connection invalidates tests and sender confirmation and pauses affected jobs.
7. Keep ordinary campaign sending suspended until all readiness checks and queue controls pass. Do not activate automations/experiments as part of this rollout.

## Separately authorized single-recipient live test

Not executed. Obtain explicit approval for one sender-confirmation message and one campaign message to a dedicated consenting internal recipient. Review any existing backlog before releasing a hold. Use one workspace, an audience segment matching only that recipient, explicit opt-in/consent history, a verified sender/mailbox, postal address and unsubscribe block. Save and approve the exact revision. Confirm matched/eligible count is exactly one, no other armed jobs can run, and provider/tenant quotas are low. Dispatch once and record the existing job/key. Stop on unexpected counts, credential disclosure, DB errors, unknown outcomes or duplicate jobs. Never click again with a new key after uncertainty. Confirm API acceptance separately from signed delivery; inspect the received message privately to verify the unsubscribe URL, one-click POST header and DKIM coverage of both List-Unsubscribe headers; do not publish raw headers or tokens. Then verify bounce/complaint controls using provider-approved synthetic testing rather than unsuspecting recipients. Exercise one-click unsubscribe and confirm future eligibility is removed. Re-establish the approved hold and review outcome before broader activation.

## Existing Dashboard and Milestones 1–8 Preservation Audit

Only three protected files are authorized for this feature: sending-dashboard.tsx (additional provider fields/options, labels and test feedback) and campaign-delivery.tsx (Resend readiness text, actionable messages and suppression filter). Existing styles/layout/navigation are reused. The additional explicitly approved exception is analytics-dashboard.tsx: only the Resend HTTPS provider label and filter option. No other protected file may differ from fa7cb40d. Backend analytics normalization now recognizes RESEND, API acceptance and verified Resend evidence; no new analytics enum or migration is needed. Suppression remains a distinct Delivery state and normalized analytics rejection evidence. Original uncommitted files and all security-hardening fixes are preserved. Builds alone do not certify every dashboard workflow; validation evidence and unverified production controls are recorded below.

## Validation and release decision

Final backend unit/security plus synthetic HTTP authentication: 180/180 passed, zero skipped. Clean installs, final frontend/backend builds, TypeScript and Prisma validation passed. The first new PostgreSQL fixture failed because it assumed signup created a workspace; the corrected fixture passed 13/13. Original failed artifacts/databases are retained. Initial browser startup used a nonexistent cache path; with the installed browser, 23/26 passed and three new connection-form tests exposed a missing test step to expand the existing secret-field details section. Assertions were not weakened. A later exact-contract regression caught an unnecessary extra configuration boolean; it was removed from the implementation, preserving the existing response shape and all original assertions. Corrected activation tests passed 11/11. Final isolated Resend lifecycle/reporting passed 14/14, including webhook metadata verification, historical signing-key rotation and API/delivery analytics separation. The prepared migration chain passed with 16 completed migrations and 83 tables; the new envelope has five indexes, two foreign keys and ciphertext TEXT storage. No original database records changed. Final browser checks passed 28/28 with zero retries across desktop, tablet and mobile. The new job-label browser test initially failed because its fixture URL omitted Delivery query parameters; the fixture matcher was corrected while retaining the exact acceptance/delivery assertions. That failed artifact is retained. Source preservation checks passed: all original pending files, environment files, all 37 original protected files and both verified backups were preserved. The release differs in exactly the three explicitly approved protected files. Delivery job and acceptance labels explicitly identify Resend HTTPS rather than SMTP. The final sender-correlation PostgreSQL run passed 14/14 after accepting provider display-name quoting normalization while rejecting a different From mailbox.

Production activation is NO-GO until migration approval, provider/domain/key/webhook configuration, a fresh queue check and separately authorized live verification succeed. Google clearance for the current public domain remains unconfirmed. The fresh frontend audit reports zero findings. The fresh backend audit reports 4 high, 14 moderate and 1 low findings. The new fourth high is effect@3.21.0, GHSA-7589-6fvf-x4pw (Schema.TemplateLiteral regex ReDoS, affected <=3.22.0), in addition to the existing Prisma/config/deepmerge chain. No high tooling modules loaded in the Nest application import graph, but CLI/build/pre-deploy exposure remains and requires risk review. No dependency/lockfile change or major upgrade was introduced. Intermittent historical local P1001 observations are not claimed fixed by adding this transport; no P1001 occurred in the completed isolated runs reported here.

## Primary references

- https://resend.com/docs/api-reference/emails/send-email
- https://resend.com/docs/api-reference/domains/get-domain
- https://resend.com/docs/dashboard/emails/idempotency-keys
- https://resend.com/docs/webhooks/event-types
- https://resend.com/docs/webhooks/emails/delivered
- https://www.svix.com/guides/receiving/receive-webhooks-with-typescript-nextjs/

## Recorded local regression results

- Auth PostgreSQL 11/11; password/MFA/idempotent mail persistence 10/10; production invitations 7/7.
- Unchanged M1-3 API regressions 29/29; campaigns 10/10; sending 17/17 including the full 10,000-recipient capture.
- Google integrations 18/18; analytics 20/20, repeated successfully after Resend reporting integration.
- Unchanged full automation 22/22 and experiments 21/21, including their full 10,000-record loads.
- Final focused isolated run: Resend 14/14, unchanged activation 11/11, analytics 20/20; new schema constraints and original email_saas row digest verified.
- Failed earlier runs and their isolated databases/logs remain under D:/campaign-os/.tmp/resend-campaign-validation*; no reset, assertion weakening or blind retry wrapper was used.

## Final release scope and readiness

Local code validation: PASS. Production controlled sending: NO-GO pending the separately approved migration 16, a current backup/restore and queue check, provider configuration and internal live verification described above. Dependency tooling risk acceptance/remediation and Google security clearance remain unresolved. Existing automation and experiment regressions passed; Resend-specific automated workflow/experiment live operation was not verified and those engines must not be enabled by this rollout. No production delivery, inbox placement, DNS or control-plane state was verified in this feature run.

Exactly 20 release files; no dependency lockfile, authentication source, environment file, generated build, backup, fixture output or unrelated dashboard file is included. The local commit SHA is reported separately after commit creation.

- `RESEND-CAMPAIGN-RELEASE.md`
- `backend/campaign.env.example`
- `backend/prisma/migrations/20261120150000_resend_campaign_submission/migration.sql`
- `backend/prisma/schema.prisma`
- `backend/src/analytics/analytics.service.ts`
- `backend/src/analytics/intelligence.service.ts`
- `backend/src/analytics/metrics.ts`
- `backend/src/sending/dispatch-readiness.ts`
- `backend/src/sending/provider-router.ts`
- `backend/src/sending/resend-campaign.ts`
- `backend/src/sending/resend-events.ts`
- `backend/src/sending/sending-setup.service.ts`
- `backend/src/sending/sending.controller.ts`
- `backend/src/sending/sending.service.ts`
- `backend/test/resend-campaign-postgres.cjs`
- `backend/test/resend-campaign.test.cjs`
- `frontend/components/analytics/analytics-dashboard.tsx`
- `frontend/components/sending/campaign-delivery.tsx`
- `frontend/components/sending/sending-dashboard.tsx`
- `frontend/test/campaign-dispatch.spec.ts`
