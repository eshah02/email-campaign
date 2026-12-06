# Phase 7D — Production Verification Plan

- **Date:** 2026-12-06
- **Production:**
  - merge `45661a7`;
  - Railway deployment `53cd35eb-4838-4bac-9f56-b337bcd6223a`;
  - Vercel deployment `AczLfyt6979NeNjD4Q7nU5uvdqWx`.
- **Status:** preparation only. Nothing in this plan has been executed. No email was sent.
- **Phase 7D classification:** NOT PRODUCTION READY until the evidence in section 5 is collected.

## 1. What has to be proven, and where

| Feature (deployed code) | Can it be proven in production today? | Where it is verified |
|---|---|---|
| Resend delivery (`resend-campaign.ts`) | No. Both holds block campaign sending, and they must stay on. | Isolated environment, test R1 |
| Signed webhook, recorded once (`resend-events.ts`, `managed-events.ts`) | No. No sending means no events (0 delivery events since the deploy). | Isolated, R3 |
| Received-message checker (endpoint, dashboard form, `check-received-message.cjs`) | Partly. It works offline on any saved headers. | Isolated, R4; production read-only check P3 |
| SPF / DKIM / DMARC DNS evaluation and advisories (`domain-dns.ts`) | Yes, read-only, on the next DNS check of a customer domain. | P2, and isolated R5 |
| Resend bounce classification (`resend-events.ts`) | No. | Isolated, R7 (hard bounce). Soft bounce: see risk K-V1 |
| Pending-domain automatic re-check (`sending.service.ts`) | Not today. The only pending domain is 10.9 days old, past the 48-hour window. | P1 (when a new domain is added), isolated R6 |
| Internal header removal (`outbound-headers.ts`) | No. It needs a received message. | Isolated, R4 |
| Soft-bounce analytics (`analytics.service.ts`) | No. There are no soft-bounce events. | Isolated, R7 and R8; production read-only P4 |

Read-only production snapshot on 2026-12-06, after the deploy:
- **Holds:** global suspension `true`, `CAMPAIGN_SENDING_SUSPENDED="true"`, 0 active jobs.
- **Domains:** 1 PENDING, 2 VERIFIED, 1 SUSPENDED. 0 domains are eligible for the automatic re-check.
- **Events:** 0 delivery events since the deploy; 3 in the last 30 days.
- **New Phase 7D data:** 0 soft-bounce events, 0 received-message checks, 0 domains with advisories yet.

## 2. External requirements (owner to provide)

| # | Requirement | Details | Why |
|---|---|---|---|
| E1 | **A separate Resend account (preferred) or a separate Resend team** | Not the production account. The free plan is enough: 100 emails a day, 3,000 a month, up to 3 domains. One **full-access** API key for that account. | The managed path creates domains, restricted sending keys and webhooks with this key. With the production key, test objects would appear in the production provider account. |
| E2 | **A test sending domain** | A subdomain we own and that no customer uses, for example `qa-send.<owned-domain>`. | This is the From domain that SPF, DKIM and DMARC are checked against. |
| E3 | **DNS edit access for E2** | Permission to add TXT, CNAME and MX records for that subdomain only. Added **by the owner**: EmailGenZ never writes DNS. | Ownership TXT (`_campaignos.<domain>`), the Resend DKIM and return-path records, and a DMARC record (`p=none` is enough for the test). |
| E4 | **Authorised test mailboxes** | At least one Gmail and, ideally, one Outlook mailbox owned by the team, with written consent to receive test mail. | To confirm receipt, read the original headers and use one-click unsubscribe. |
| E5 | **An HTTPS endpoint for the isolated backend** | Either a Railway **staging environment** (Phase 5 created it but it is not deployed) or a local backend behind an HTTPS tunnel. | Resend must reach the webhook URL, and unsubscribe links require a public HTTPS origin. |
| E6 | **Owner approval** | Section 7. | — |

## 3. Isolated test environment

**Rule:** no production URL, database, key or customer data is used anywhere in it.

| Component | Setting |
|---|---|
| Backend | Commit `45661a7`, the same code as production |
| Database | Its own disposable PostgreSQL, with migrations applied (21 migrations, 87 tables). Never the production database or a copy of it. |
| `CAMPAIGN_RESEND_MANAGEMENT_KEY` | The full-access key from **E1** |
| `ENABLE_CAMPAIGN_SENDING`, `ENABLE_RESEND_CAMPAIGNS`, `ENABLE_MANAGED_SENDING_ONBOARDING` | `true` (isolated environment only) |
| `CAMPAIGN_SENDING_SUSPENDED` | `true` while setting up; `false` only for the approved test window, then back to `true` |
| Database global suspension | Suspended while setting up. Released by the isolated platform admin only for the test window, then suspended again. |
| `SENDING_PUBLIC_BASE_URL` | The isolated HTTPS origin (E5). Webhooks then go to `<origin>/api/webhooks/email-provider/resend-managed`. |
| `PLATFORM_ADMIN_USER_IDS` | The isolated test operator's user ID (isolated environment only) |
| `SMTP_CREDENTIAL_KEYS` / `SMTP_ACTIVE_KEY_ID`, `UNSUBSCRIBE_SIGNING_KEY`, `JWT_SECRET` | Fresh values generated for this environment |
| `SENDING_GLOBAL_PER_MINUTE` | A low value (for example 5) |
| Frontend | Optional. Every step can be done through the API. If the frontend is used, point its `API_PROXY_ORIGIN` at the isolated backend, never at production. |

**Test workspace**

| Item | Value |
|---|---|
| Users | `qa-owner` (owner) and `qa-approver` (admin), so campaign approval works with separation of duties |
| Audience | Only the E4 mailboxes, as opted-in contacts, plus `bounced+r7@resend.dev` and, optionally, `complained@resend.dev`, matching the email budget in section 4 |
| Domain | E2, verified through the ownership TXT, with Resend records published |
| Sender | `qa@<E2>`, mailbox-confirmed (this sends one confirmation email to an E4 mailbox) |
| Platform approval | Granted by the isolated platform admin |

**Production impact: none.** The production holds are not touched, and the production database and Resend account are never contacted.

## 4. Step-by-step procedure

### Setup (S1–S6; no test email until S5)
1. **S1 — Environment.** Deploy the isolated environment from section 3. Check:
   - `/api/health` returns 200;
   - the startup log maps `received-message-check`;
   - both holds are on.
2. **S2 — Workspace.** Register `qa-owner` and `qa-approver` and create the test workspace.
3. **S3 — Domain.** Start guided domain setup for E2.
   - The owner publishes the ownership TXT, the Resend records and DMARC.
   - Then **wait without clicking Check**. This is test R6.
4. **S4 — Platform approval.** The platform admin approves the workspace and enables sending for it.
5. **S5 — Sender confirmation.** Request mailbox confirmation for `qa@<E2>`.
   - **This is the first real email**, sent to an E4 mailbox; approval A2.
   - Click the confirmation link.
6. **S6 — Campaigns.** Create **one single-recipient segment and campaign per test**: R1 to one E4 mailbox, R7 to `bounced+r7@resend.dev`, and optionally `complained@resend.dev`. This way each dispatch reaches exactly one address. Every campaign has an unsubscribe link; `qa-owner` requests approval and `qa-approver` approves.

### Email budget (hard cap: 10 emails for the whole run, including Resend test addresses)
| # | Email | Recipient | Required? |
|---|---|---|---|
| 1 | S5 sender confirmation | E4 Gmail mailbox | Yes |
| 2 | R1 campaign email | E4 Gmail mailbox | Yes |
| 3 | R1 campaign email (second provider) | E4 Outlook mailbox | Optional |
| 4 | R7 hard bounce | `bounced+r7@resend.dev` | Yes |
| 5 | R7 complaint | `complained@resend.dev` | Optional |
| 6–7 | Reruns of a failed step | Same recipients as above | Only if needed |

That is at most 7 planned emails. Stop and ask for approval again before going past 10, or before sending to any address not in this table.

### Real-delivery tests (inside the approved window)
| Test | Action | Expected result (pass criteria) |
|---|---|---|
| **R1 — send one email** | Release the isolated holds. Dispatch the campaign to **one** E4 mailbox only. Re-suspend immediately after. | Exactly one provider submission, with one submission record holding one idempotency key. The recipient is `ACCEPTED_BY_PROVIDER`. |
| **R2 — mailbox receipt** | Open the E4 inbox. | The message arrived (inbox or spam is recorded). The From domain is E2. Unsubscribe options are present (List-Unsubscribe and List-Unsubscribe-Post). |
| **R3 — signed webhook, once** | Inspect the delivery events for that recipient. Then use Resend's **replay** on the same delivered message. | Exactly one `DELIVERED` event, and the recipient becomes `DELIVERED`. The request is signature-checked: an altered body sent to the isolated endpoint is rejected with 403. For the replay, **record the replay's `svix-id`**. If it equals the original, the replay must be accepted as a duplicate with no second row. If Resend issues a new ID (the docs confirm ID reuse only for inbox events), note it as finding K-V2. Deduplication is keyed on the event ID, so a re-sent event would add a second event row; the recipient state stays correct, but analytics must not double-count (checked in R8). |
| **R4 — checker and header removal** | Copy the original headers from the E4 mailbox (Gmail: Show original). Paste them into the dashboard "Check a test message" form, **and** run `node backend/scripts/check-received-message.cjs --domain <E2> headers.txt` offline. Search the headers for `X-CampaignOS-Recipient-ID`. | Verdict `PASS`, and the script exits 0. `dkim=pass` with `header.d=<E2>` (aligned). `dmarc=pass`. SPF may pass for Resend's return-path domain and be reported as "does not align"; that is expected. **No `X-CampaignOS-Recipient-ID` header.** The domain shows "Message alignment: passed…" and an audit event exists. |
| **R5 — SPF, DKIM, DMARC DNS view** | Click Check on E2 and open Technical details. | DKIM `KEY_PUBLISHED` with key size, DMARC policy shown, and the SPF evaluation within limits. Advisories appear if the DNS warrants them (for example `p=none` gives "monitoring only" and a missing `rua` gives "no aggregate reports"). The domain is VERIFIED only through the ownership TXT. |
| **R6 — automatic pending re-check** | From S3: guided setup creates the domain as PENDING with an ownership challenge. Publish the ownership TXT and do not click Check. Watch `lastCheckedAt` and `status` on the domain. | `lastCheckedAt` advances about every 10–11 minutes with no user action. The status becomes VERIFIED within about 10 minutes of the TXT being visible in DNS. There is no audit event for background checks. |
| **R7 — bounces** | Dispatch to `bounced@resend.dev` (labels allowed, for example `bounced+r7@resend.dev`). Optionally also `complained@resend.dev`. | `email.bounced` with `bounce.type=Permanent` (Resend documents a 550 5.1.1 reply): recipient `BOUNCED`, suppression `hard_bounce`, and a later send to that address is blocked. Complaint: recipient `COMPLAINED`, suppression `complaint`. **Record the raw `bounce.type` and `bounce.subType`** from the stored event details (see K-V1). |
| **R8 — analytics** | Open campaign analytics for the test campaign. | `DELIVERED` 1 for R1. `HARD_BOUNCE` for R7. `SOFT_BOUNCE` stays 0, because Resend test addresses cannot produce a soft bounce. Nothing is counted twice after the R3 replay. |
| **R9 — unsubscribe** (from the Phase 7A acceptance list) | Use one-click unsubscribe in the E4 mailbox's interface. | The address is suppressed, and the unsubscribe is recorded once. |

**Afterwards:**
- Re-suspend both isolated holds.
- Export the evidence (section 5).
- Tear the environment down, or keep it suspended.
- Revoke the E1 key if the test account is not kept.

## 5. Evidence to collect (makes Phase 7D "production verified")

Collect all of the following:
- the R1 provider message ID and timestamps;
- an R2 screenshot of the received message;
- the R3 delivery event row (one row) and the replay response;
- the R4 checker JSON output and the raw header excerpt showing `Authentication-Results` and the absence of `X-CampaignOS-Recipient-ID`;
- the R6 timeline of `lastCheckedAt` values;
- the R7 stored bounce details;
- an R8 analytics screenshot;
- confirmation that both holds were restored.

Save them in `docs/phase-7/` without any secrets or real mailbox addresses.

## 6. Production behaviour checks (non-destructive, read-only)

Run these with the read-only `emailgenz_backup` role (`default_transaction_read_only=on`), through the operator tunnel. They print counts only.

| Check | Query (summary) | Expected now | Expected later |
|---|---|---|---|
| **P1 — pending re-check** | PENDING domains created in the last 48 hours: count and age of `lastCheckedAt` | 0 eligible, so it cannot be observed yet | When a customer adds a domain, `lastCheckedAt` stays within about 11 minutes of now for its first 48 hours. Older pending domains are not touched. |
| **P2 — DNS evidence and advisories** | Domains whose `dnsEvidence` contains `advisories` and `dkimKeyBits` | 0 (written only on the next DNS check) | Present after the owner's next Check, or after an active job's refresh. |
| **P3 — received-message checks** | Domains with `dnsEvidence.receivedMessage`; audit `sending.domain-received-message-checked` | 0 | Only when a workspace uses the form; the summary is stored, never raw headers. |
| **P4 — delivery events and soft-bounce analytics** | `DeliveryEvent` by type and source since `2026-12-06 16:30Z`; events with `softBounce=true`; `AnalyticsEvent` with type `SOFT_BOUNCE` | 0, 0, 0 (holds on) | After sending is ever re-enabled: each `softBounce` event has a matching `SOFT_BOUNCE` fact, and none has `REJECTED`. |
| **P5 — holds** | `PlatformSendingControl.suspended` and the `CAMPAIGN_SENDING_SUSPENDED` variable | `true`, `"true"` | Unchanged until the owner decides otherwise. |

## 7. Approvals needed before execution

| # | Approval | Effect |
|---|---|---|
| A1 | Create the isolated environment: Railway staging environment or local backend plus HTTPS tunnel, with its own database | No production effect; costs staging resources |
| A2 | The E1 Resend account and key, the E2 domain and DNS changes (made by the owner), and the E4 mailboxes | External accounts and DNS outside production |
| A3 | Send real test emails in the isolated environment, **maximum 10** for the whole run, only to the recipients in the email budget (section 4): 1 sender confirmation, 1–2 campaign emails to E4 mailboxes, 1–2 Resend test addresses (bounce, optional complaint), and up to 2 reruns | Real email to authorised recipients only |
| A4 | Release the **isolated** holds for the test window only | The production holds are not involved |
| A5 (optional) | Run P2 by clicking Check on an owner's production domain | Writes `dnsEvidence` on that domain. DNS read only, no email. |

Production holds, DNS, credentials and data are **not** part of any approval above.

## 8. Production safety restrictions

Throughout preparation and execution:
- **The production sending holds stay on:** `CAMPAIGN_SENDING_SUSPENDED=true` and the production database global suspension. No step in this plan changes them. Only the **isolated** environment's holds are released (A4), and only for the test window.
- **Nothing in production is used for the test:**
  - no production database, Resend account or key, webhook, domain or DNS record;
  - no production URL as the isolated `SENDING_PUBLIC_BASE_URL` or `API_PROXY_ORIGIN`.
- **No customer data or customer lists.** Recipients are limited to the E4 mailboxes and Resend test addresses (email budget, section 4).
- **No code, migration, configuration or credential change** is part of this plan. K-V1 is resolved only through a separately approved change.
- **Production checks** (section 6) are read-only, use the read-only database role, and print counts only. The only production write in this plan is optional A5.

**Stop conditions.** Stop, re-suspend the isolated holds and report to the owner if any of these happen:
- an email goes to an address outside the budget table;
- more than 10 emails would be needed;
- any production resource is contacted;
- a webhook is rejected for an unexpected reason;
- a recipient ends up in an unexpected state.

## 9. Blockers and risks

- **B1 — External inputs missing.** E1 to E5 are not available, so the real-delivery test cannot run.
- **B2 — Isolated environment.** The staging Railway environment exists but has never been deployed and needs dashboard setup. The alternative is a local backend behind an HTTPS tunnel.
- **K-V1 — Resend soft-bounce value (risk, needs evidence).**
  - Resend's bounce-types page lists `Permanent`, `Transient` and `Undetermined`.
  - The `email.bounced` webhook page shows the examples `Permanent` and `Temporary`, and describes the event as a permanent rejection.
  - Resend reports temporary problems such as a full inbox as `email.delivery_delayed`. EmailGenZ already records that event as DEFERRED, with no suppression and no resend.
  - The deployed code treats only `Transient` as a soft bounce. If Resend sends `Temporary`, the address is treated as a hard bounce and suppressed. That is safe (no wrongful retry) but defeats the soft-bounce feature.
  - No Resend test address produces a soft bounce. The value has to be observed from real traffic or confirmed with Resend support.
  - If `Temporary` is confirmed, accepting it is a one-line follow-up change that needs separate approval and a deploy.
- **K-V2 — Replayed webhook IDs (to be observed in R3).** If Resend replays or redelivers an `email.*` event with a new `svix-id`, the deduplication key differs, so a second event row is stored. Recipient state is unaffected because outcomes are sticky. Analytics facts are keyed by recipient and type, so they are not double-counted.
- **Repeated soft bounces.** Addresses that soft-bounce repeatedly are still not suppressed (outstanding, see the Phase 7D report §6).
- **Vercel previews** still fail because of the Preview environment configuration (Phase 7D report §8.3). This does not affect this plan.
