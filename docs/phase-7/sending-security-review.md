# Phase 7A — Sending Security Review

- **Date:** 2026-12-04
- **Code reviewed:** `main` at `1107441`.
- **Scope:** tenant isolation, domain and sender authorisation, safety holds, credential handling and webhooks for campaign sending.
- **Method:** code reading, verified line by line for every finding below, plus the test runs listed in [campaign-sending-verification.md](campaign-sending-verification.md).
- **Not done:** no production systems were touched.

Status labels: **PASS / FAIL / PARTIALLY WORKING / NOT TESTED / BLOCKED**.

## 1. Required checks

| Requirement | Result | Evidence |
|---|---|---|
| Users cannot use another tenant's domain | **PASS** | `SendingDomain.domain` is unique across the platform. Sender addresses use a composite `(sendingDomainId, workspaceId)` foreign key (`schema.prisma:439`). Relay `allowedDomains` must belong to the workspace (`sending-setup.service.ts:33`). Tested: two-tenant isolation (`domain-onboarding-postgres:81`), cross-tenant adoption refused (`managed-domain-discovery.test`), cross-tenant domain or relay refused for confirmation (`sender-confirmation.test:107`). |
| Users cannot send from unverified domains | **PASS** | Saving a sender requires a VERIFIED, enabled domain in the same workspace with an exact domain match (`sending-setup.service.ts:52`). Checked again at scheduling (`campaign.service.ts:176`). At send time `problems()` requires VERIFIED, the current ownership token and a DNS check within the last hour (`sending.service.ts:86, 93`). The Resend adapter refuses a From domain outside `allowedDomains` (`resend-campaign.ts:60`). Covered by `dispatch-activation-postgres` and `resend-campaign-postgres`. |
| Suspended domains cannot send | **PASS** | Disabling sets `disabledAt` and SUSPENDED and pauses jobs (`sending-setup.service.ts:30`). Blocked at dispatch (`DOMAIN_NOT_OWNED`), when saving a sender, and when confirming a mailbox. |
| Sender identity validated on the backend | **PASS** | Sender version and email are frozen in the job snapshot and re-checked before each message (`sending.service.ts:83-94, 176`). The mailbox must be confirmed on the current relay version. Gmail: From must equal the connected account (`gmail-adapter.ts:35`). |
| API authorization enforced | **PASS** | `access()` requires ACTIVE membership. Writes need OWNER or ADMIN, an Origin check and rate limits (`sending.controller.ts:17`). Dispatch needs OWNER, ADMIN or CAMPAIGN_MANAGER (`campaign.controller.ts:166`). Every query is scoped to the workspace. |
| Domain ownership verification is secure | **PASS**, with one caveat | 32 random bytes; only the hash is stored; rotation is supported; ownership is re-checked before dispatch and periodically while jobs run, and losing it pauses the job. **Caveat:** an unverified reservation blocks the real owner indefinitely (S-4). |
| Sensitive credentials not exposed | **PASS** | AES-256-GCM with the workspace and relay bound into each ciphertext (`security.ts:14-17`). `publicRelay` returns only `hasCredentials` and the key ID (`sending-setup.service.ts:15`). Logs strip database URLs and tokens. Domain-scoped Resend keys are provisioned per domain. |
| Sending cannot bypass domain verification | **PASS** for campaigns; one narrow exception | Campaign sending goes through `problems()` at four points, including immediately before submission. **Exception:** the sender-confirmation email has its own gate. With `SENDER_CONFIRMATION_DURING_SUSPENSION=true` (set in production) and mode RESEND, it can be sent while the environment hold is on. It is limited to one message addressed to the sender itself (`sender-confirmation.ts:13-21`, `resend-campaign.ts:76`). That is by design, but it is a real path through the environment hold (S-5). |
| Both platform holds honoured | **PASS** | Both `CAMPAIGN_SENDING_SUSPENDED=true` and the database `PlatformSendingControl` global row stop campaign dispatch at arming, claim and per-message gate (`sending.service.ts:75`). Tested by `dispatch-activation-postgres` and `scheduled-dispatch-postgres`. |

## 2. Findings

Ordered by severity. Each was verified in the code during this review.

| ID | Severity | Finding | Evidence | Recommendation |
|---|---|---|---|---|
| S-1 | **Medium** | **A tenant admin can clear their own complaint or unhealthy-list suspension.** When EmailGenZ suspends a workspace for `COMPLAINT_THRESHOLD` or `UNHEALTHY_LIST`, an OWNER or ADMIN can lift it with `acknowledgeRisk: true`. No platform review is needed. All tenants share the Resend account's reputation, so one tenant could keep sending after complaints and harm everyone. | `sending-setup.service.ts:26`; the complaint threshold suspends at `resend-events.ts:59` | Only platform admins (`PLATFORM_ADMIN_USER_IDS`) should clear suspensions with those reasons. Tenants could still lift suspensions they imposed themselves. |
| S-2 | **Medium** | **Workspace sending authorisation is self-service.** Any OWNER or ADMIN can enable sending (`smtpEnabled` with `authorized: true`). There is no platform approval step before a new tenant can send through the shared provider account. | `sending-setup.service.ts:26` | Before launch, add a platform-level approval or allowlist for new workspaces (fraud and reputation control), or document the decision to accept this risk. |
| S-3 | **Medium** | **One management key and one webhook for all tenants.** Every managed domain lives in a single Resend account. If the management key is compromised, every tenant is affected. Quotas and reputation are shared. | `DOMAIN-ONBOARDING-RELEASE.md:29`; the key is in Railway variables | Restrict Railway project membership, document key rotation, and watch Resend account health. Per-domain keys already limit what a domain key can do. |
| S-4 | **Medium** | **Domain squatting.** The first workspace to reserve a domain owns it across the platform, even without verifying it, with no expiry. Public suffixes and free-mail domains are not rejected at entry. | `schema.prisma:415`; `security.ts:12`; `DOMAIN-ONBOARDING-RELEASE.md:31` | Let unverified reservations expire (for example after 7 days). Reject public suffixes and known free-mail domains with `tldts`, which is already a dependency. Offer a support path to transfer a domain once the claimant proves ownership. |
| S-5 | Low | **Sender confirmation can bypass the environment hold.** See §1. It is self-addressed and limited to one message, but it is outbound email while "sending is suspended". | `sender-confirmation.ts:13-21` | Keep it, but document it in the runbook. Set `SENDER_CONFIRMATION_DURING_SUSPENSION=false` whenever a complete stop is needed. |
| S-6 | Low | **Per-sender grants are not enforced by default.** User-level sender grants are computed in "shadow" mode unless `SENDER_GRANTS_ENFORCED=true`, which production does not set. Any campaign manager can therefore send as any confirmed sender in the workspace. | `sender-authorization.ts:47`; `sending.service.ts:74` | Decide whether grants should be enforced at launch. If so, set the flag in staging first and run `sender-authorization-postgres`. |
| S-7 | Low | **The managed webhook secret depends on the oldest managed-domain row.** The shared Resend webhook is verified with the secret stored on whichever `managedSendingDomain` row with a webhook was created first. Deleting or re-creating that row changes which secret is used. | `managed-events.ts:18-21` | Store the shared webhook secret in one dedicated place (a platform row or environment variable), with rotation. |
| S-8 | Low | **Webhook endpoints have no request rate limit,** and the managed path reads the database before checking the signature. | `sending.controller.ts:59`; no global limiter in `main.ts` | Add a per-IP limit or edge protection. Check the signature before any database work where possible. |
| S-9 | Low | **SMTP DKIM is self-declared.** For SMTP relays, DKIM readiness rests on an operator `dkimAttested` flag plus a published key. Message alignment is never checked. | `domain-authentication.ts:54` | Acceptable while SMTP is not offered in production (Railway blocks outbound SMTP, `CAMPAIGN-DISPATCH-INVESTIGATION.md:79`). Before enabling SMTP, verify real signed messages. |
| S-10 | Info | **The app connects to the database as `postgres`.** This is the separate S4 task, already planned. | Phase 5 | Leave to S4. Phase 7A does not touch it. |
| S-11 | Info | **A hard-coded exception for one customer's domain** (domain and provider IDs) sits in production code. | `managed-domain-reconciliation.ts:11` | Move it to an operator script or a data migration, then remove it from runtime code. |

## 3. What is verified as correct

- tenant scoping and composite foreign keys;
- exact-domain sender matching;
- per-message re-checks of holds, domain, sender and approval;
- Resend idempotency keys;
- UNKNOWN outcomes are never resent automatically;
- Svix webhook signatures (HMAC-SHA256 over id, timestamp and body, ±5 minutes, constant-time comparison, retained old secrets), replay protection by unique event ID, and events accepted only after a recorded submission;
- encrypted credentials never returned by the API;
- signed one-click unsubscribe with the token stored as a hash;
- an HTTPS-only public base URL;
- the SSRF guard and TLS 1.2+ on SMTP.
