# Phase 7D — Verification Runbook (prepared, not executed)

Companion to [phase-7d-production-verification-plan.md](phase-7d-production-verification-plan.md). This file holds the exact configuration, DNS records, commands and queries that the plan's steps need. **Nothing here has been run.** Every step that has an external effect is marked with its approval (A1–A5) and must not run until the owner grants that approval.

## 1. Stage 1 — isolated environment (A1)

### 1.1 What already exists (inspected read-only, 2026-12-06)
- **Project and environment:** the Railway project has a **`staging`** environment.
- **Services:**
  - `email-campaign` (`fd38026a…`): source `eshah02/email-campaign`, branch `main`. **No deployments**, and its *applied* variables are only Railway's built-in ones.
  - A separate staging Postgres (`5013959f…`, image `postgres-ssl:18`, service `Postgres-lJpR`).
- **Isolation of the staged configuration:**
  - `DATABASE_URL` is a reference to staging's own `Postgres-lJpR`, not the production database.
  - URLs point at `email-campaign-git-staging-…vercel.app`, not production.
  - `CAMPAIGN_SENDING_SUSPENDED=true`.
  - All `ENABLE_*` sending flags are `false`.
  - Every secret (JWT, SMTP credential keys, unsubscribe signing key, auth email and MFA keys) **differs** from production. Checked by hash comparison; no values were printed.

### 1.2 Changes needed before the first staging deploy (A1)
| Variable (staging only) | Change | Why |
|---|---|---|
| Public domain | Generate a Railway domain for staging `email-campaign` | Webhooks and unsubscribe links need a public HTTPS origin |
| `SENDING_PUBLIC_BASE_URL` | Set to `https://<staging Railway domain>` | The current value is a Vercel branch preview, and those builds fail (Phase 7D report §8.3). Resend webhooks go to `<this>/api/webhooks/email-provider/resend-managed`. |
| `APP_ORIGIN`, `CORS_ORIGIN` | Keep, or set to the staging frontend origin if one is deployed | API calls must send an `Origin` header equal to `APP_ORIGIN` |
| `AUTH_REGISTRATION_EMAILS` | Add the two QA login addresses | Registration is in `allowlist` mode |
| `ENABLE_CAMPAIGN_SENDING`, `ENABLE_RESEND_CAMPAIGNS`, `ENABLE_MANAGED_SENDING_ONBOARDING` | Set to `true` | Sending code paths; **holds stay on** |
| `CAMPAIGN_RESEND_MANAGEMENT_KEY` | Set to the **E1** full-access key, typed by the owner in the Railway dashboard | Never the production key, never pasted into chat |
| `PLATFORM_ADMIN_USER_IDS` | Set to the `qa-operator` user ID after S2 | Platform approval (S4) and hold release (A4) |
| `SENDING_GLOBAL_PER_MINUTE` | Set to `5` | Rate cap for the test |
| `CAMPAIGN_SENDING_SUSPENDED` | Keep `true` until A4 | Isolated hold 1 |
| `SENDER_CONFIRMATION_DURING_SUSPENSION` | Keep `false` | The S5 confirmation email is sent only inside the A3/A4 window |
| Source branch | `main` (now `6e37a9a`) | Its application code is identical to production `45661a7`; the only extra is one docs file. **Turn off staging auto-deploy, or note that each merge to `main` redeploys staging.** |

On the first deploy, the pre-deploy step applies the 21 migrations to the staging Postgres. Check the log for "21 migrations found" and "All migrations have been successfully applied".

### 1.3 S1 checks once deployed
```text
GET  https://<staging>/api/health                      → 200 {"ok":true,...}
Railway deploy log                                      → "Mapped {/api/workspaces/:workspaceId/sending/domains/:id/received-message-check, POST}"
Staging DB: SELECT suspended FROM "PlatformSendingControl" WHERE id='global';   → true
Staging variable CAMPAIGN_SENDING_SUSPENDED             → "true"
```

## 2. Stage 2 — external requirements and DNS (A2)

| # | Item | Owner action |
|---|---|---|
| E1 | Separate Resend account or team plus a full-access API key | Create it; put the key into staging `CAMPAIGN_RESEND_MANAGEMENT_KEY` yourself |
| E2 | Test subdomain, for example `qa-send.<owned-domain>` | Choose one no customer uses |
| E3 | DNS edit access for E2 | Publish the records below |
| E4 | Authorised Gmail mailbox, and optionally Outlook | Owned by the team, with written consent |
| E5 | Public HTTPS staging endpoint | Comes from A1 (Railway domain) |

**DNS records the owner publishes for E2.** Exact values appear in the staging dashboard (guided setup) after S3; the ownership token is shown once.

| Purpose | Type | Name | Value |
|---|---|---|---|
| EmailGenZ ownership | TXT | `_campaignos.<E2>` | `campaignos-domain-verification=<token from S3>` |
| Resend DKIM | TXT | `resend._domainkey.<E2>` | `p=<public key from Resend>` |
| Resend return path (bounces) | MX | `send.<E2>` | `feedback-smtp.<region>.amazonses.com`, priority 10 (as shown by Resend) |
| Resend return-path SPF | TXT | `send.<E2>` | `v=spf1 include:amazonses.com ~all` (as shown by Resend) |
| DMARC | TXT | `_dmarc.<E2>` | `v=DMARC1; p=none; rua=mailto:<address the owner reads>` |

Do not add a second SPF record anywhere. EmailGenZ never writes DNS.

## 3. Stage 3–4 — workspace, domain and approval (staging only)

All requests go to `https://<staging>/api`, with `Origin: <APP_ORIGIN>`, `Content-Type: application/json`, and the session cookie from login.

| Step | Request (as actor) | Expected |
|---|---|---|
| S2 | `POST /auth/signup` for `qa-owner`, `qa-approver` and `qa-operator`; `POST /workspaces` (qa-owner); `POST /workspaces/:w/invitations` with role ADMIN, then `POST /invitations/accept` (qa-approver) | 3 users, 1 workspace, approver is ADMIN |
| S3 | `POST /workspaces/:w/sending/onboarding` `{domain:"<E2>"}` (qa-owner) | Domain row PENDING, with an ownership token and Resend records returned. **Do not call `…/onboarding/:id/check` or `…/domains/:id/verify` until R6 completes.** |
| S4 | `POST /platform/sending/workspaces/:w/approval` (qa-operator); `PATCH /workspaces/:w/sending/settings` to enable and authorise sending (qa-owner) | Workspace approved. **Both staging holds still on.** |
| S5 (A3 + A4) | `POST /workspaces/:w/sending/identities` for `qa@<E2>`; `POST …/identities/:id/verify` | **Email 1** to E4 Gmail; click the link |
| S6 | Contacts: E4 mailbox(es) with consent; `bounced+r7@resend.dev`; optional `complained@resend.dev`. One segment and one campaign per recipient. qa-owner requests approval, qa-approver approves. | `GET /workspaces/:w/campaigns/:id/delivery` reports start allowed, except for the holds |

## 4. Stage 5–6 — test window (A3 + A4) and R1–R9

**Opening the window (A4, staging only):**
1. Set staging `CAMPAIGN_SENDING_SUSPENDED=false`.
2. qa-operator: `POST /platform/sending/suspension` with `{"suspended":false,"reason":"<written reason: Phase 7D isolated test window>"}`. A written reason is required, and the change is recorded as a platform audit event.

**Closing the window:** reverse both steps immediately after the last send, then verify through the variable **and** a database query.

**Staging DB evidence queries.** Run them through `railway connect` for staging Postgres only, or the staging tunnel, read-only:
```sql
-- R1/R3/R7/R9: recipient state, events, suppression
SELECT r.id, r.state, r.reason, r."acceptedAt", r."deliveredAt", r."bouncedAt", r."providerMessageId"
  FROM "CampaignRecipient" r JOIN "CampaignSendJob" j ON j.id=r."jobId" WHERE j."campaignId"=:campaign;
SELECT "eventType", "providerEventId", "occurredAt", details FROM "DeliveryEvent" WHERE "recipientId"=:recipient ORDER BY "occurredAt";
SELECT count(*) FROM "CampaignApiSubmission" WHERE "recipientId"=:recipient;          -- R1: exactly 1
SELECT reason, source FROM "Suppression" WHERE "workspaceId"=:w AND "normalizedEmail"=:address;
-- R6: pending re-check timeline (sample every 2 minutes during R6)
SELECT now(), status, "lastCheckedAt", "dnsVerifiedAt" FROM "SendingDomain" WHERE id=:domain;
-- R8: analytics facts (one row per recipient and type)
SELECT "eventType", count(*) FROM "AnalyticsEvent" WHERE "campaignId"=:campaign GROUP BY 1;
```

| Test | Action | Pass when |
|---|---|---|
| R1 | Dispatch the single-recipient campaign to the E4 Gmail mailbox (**email 2**) | 1 submission row; recipient `ACCEPTED_BY_PROVIDER`; provider message ID recorded |
| R2 | Open the mailbox and save a screenshot | Received; From = `qa@<E2>`; `List-Unsubscribe` and `List-Unsubscribe-Post` present |
| R3 | Query the events. Send a **forged** webhook (valid JSON, wrong signature) to `/api/webhooks/email-provider/resend-managed` and expect 403. Replay the delivered event from the Resend dashboard. | 1 `DELIVERED` row. Forged request rejected. The replay's `svix-id` matches the original (Svix: the ID "will be the same when the same webhook is being resent"), so the replay is a duplicate with no new row. |
| R4 | Save the original headers as `headers.txt`. Run `node backend/scripts/check-received-message.cjs --domain <E2> headers.txt` and the dashboard form. Search for `X-CampaignOS-Recipient-ID`. | `PASS`, exit 0, aligned `dkim=pass`, `dmarc=pass`; the header is absent |
| R5 | `POST /workspaces/:w/sending/domains/:id/verify` after R6 | DKIM key size shown, DMARC policy shown, advisories `DMARC_MONITORING_ONLY` (and `DMARC_NO_AGGREGATE_REPORTS` if `rua` is omitted) |
| R6 | During S3, sample the R6 query every 2 minutes without clicking Check | `lastCheckedAt` advances about every 10–11 minutes; status becomes VERIFIED within about 10 minutes of the TXT resolving |
| R7 | Dispatch to `bounced+r7@resend.dev` (**email 3**); optionally `complained@resend.dev` (**email 4**) | `bounce.type=Permanent`, recipient BOUNCED, suppression `hard_bounce`; complaint gives COMPLAINED and `complaint` |
| R8 | `GET /workspaces/:w/analytics/campaigns/:id` and a screenshot | DELIVERED 1, HARD_BOUNCE 1, no duplicates after R3, SOFT_BOUNCE 0 |
| R9 | One-click unsubscribe in the mailbox | Suppression created once; recipient UNSUBSCRIBED |

**Budget:** emails 1–4 as above; optional Outlook R1 is email 5; reruns 6–7. **Stop at 10.**

## 5. Stage 7 — production read-only checks (P1–P5)

Script: the operator's scratchpad `p7d-deploy/verify-inspect.cjs`. It connects through the Railway SSH tunnel as `emailgenz_backup` with `PGOPTIONS=-c default_transaction_read_only=on`, runs SELECT statements only, and prints counts. Its first line asserts `default_transaction_read_only=on` and `transaction_read_only=on`.

## 6. Stage 8 — cleanup
1. Both staging holds back on, verified through the variable and the database.
2. Remove `CAMPAIGN_RESEND_MANAGEMENT_KEY` from staging and revoke the E1 key, or keep the account suspended.
3. Remove the Resend test domain if the account is not kept.
4. Staging has no active jobs (`SELECT count(*) FROM "CampaignSendJob" WHERE state IN ('QUEUED','RUNNING','PREPARING')` returns 0).
5. Production P5 re-checked.
6. Sanitized evidence committed under `docs/phase-7/phase-7d-evidence/`.
