# Phase 7A — End-to-End Campaign Sending Verification

- **Date:** 2026-12-04
- **Code:** `main` at `1107441`.
- **Environment:** throwaway local PostgreSQL 18 clusters only, on loopback.
  - The isolated runner used port 55432.
  - The non-CI suites ran on a `pg-local` cluster with a temporary `backend/.env`, deleted afterwards.
  - Provider APIs were simulated with in-process fakes.
- **External email sent:** none.
- **Production:** not touched. Both holds stay on (`CAMPAIGN_SENDING_SUSPENDED=true`, database global row `suspended=true`).

Status labels: **PASS / FAIL / PARTIALLY WORKING / NOT TESTED / BLOCKED**.

> **Headline:** the sending pipeline works correctly against simulated providers, through to local message capture. **A real end-to-end send to a mailbox, with received headers inspected, could not be done (BLOCKED).** No isolated environment exists that has its own Resend account, a test domain under our control and a test mailbox, and production sending is off limits. No document in the repository records a real send either: `RESEND-CAMPAIGN-RELEASE.md:51` says the controlled live test was "Not executed".

## 1. Pipeline overview (existing code, unchanged)

1. **Create a campaign.** Revisions are versioned. Request approval, then approve against an exact revision (`campaign.service.ts:207-228`).
2. **Schedule.** This only stores a time. **Arming** is a separate step: `POST /campaigns/:id/send` with `version`, `idempotencyKey` and `scheduled` (`campaign.controller.ts:153-176`, `sending.service.ts:100-127`).
3. **Dispatch job.** The job freezes the relay, relay version, mode and sender snapshot. The worker polls every 500 ms (PostgreSQL only).
   - `prepare` builds recipients in batches of 250 and re-checks consent and suppression.
   - `claim` takes a 120 s lease.
   - `gate()` re-runs every check immediately before submission (`sending.service.ts:141-176`).
4. **Provider routing** by relay mode (`provider-router.ts:8`):
   - `RESEND`: HTTPS API with a per-recipient idempotency key.
   - `GMAIL`: `messages.send`, behind its own three switches, all off in production.
   - Otherwise: SMTP (465 or 587, TLS 1.2+, SSRF guard) or `CAPTURE`, which builds the MIME locally with no network.
5. **Outcomes.**
   - API success becomes `ACCEPTED_BY_PROVIDER` or `ACCEPTED_BY_RELAY`, **never** "delivered".
   - Only signed provider events set `DELIVERED`, `BOUNCED`, `COMPLAINED` and so on.
   - A Resend 429 is deferred and retried.
   - 5xx and timeouts become `UNKNOWN` and are **never resent automatically**.
   - Policy and authentication failures pause the job, with no fallback relay.
   - Retries: at most 3 attempts, backoff 30 s × 2ⁿ⁻¹, capped at 1 hour.
6. **Signing.** EmailGenZ does not DKIM-sign messages itself; Resend signs them. The SMTP envelope sender is the sender's own address.

## 2. Requirement results

| Requirement | Result | Evidence |
|---|---|---|
| A user can select their verified custom domain | **PASS** | Saving a sender requires a VERIFIED, enabled domain in the same workspace (`sending-setup.service.ts:52`). `sending-integration` and `resend-campaign-postgres` use this path. |
| The sender address belongs to the authorised domain | **PASS** | Exact domain match on save, at scheduling (`campaign.service.ts:176`) and per message. A Resend From outside `allowedDomains` is refused (`resend-campaign.ts:60`); tested with `sender@other.example.test` in `resend-campaign-postgres`. |
| The correct provider is selected | **PASS** | Routing by the frozen relay mode. Resend jobs in `resend-campaign-postgres`, SMTP and capture in `sending-integration`, Gmail in `google-integration` (Phase 6, 18/18). |
| The campaign uses the intended sender identity | **PASS** | The snapshot's sender version and email are re-checked in `problems()` before every message. |
| The outgoing email has the correct From address | **PASS (local capture)** | Captured MIME, see §4: `From: QA Studio <sender@news.example.test>`, Reply-To the same, Message-ID on the sender's domain. |
| DKIM signing applied | **BLOCKED** | Resend signs, so it can only be checked on a real received message. Locally captured MIME has no `DKIM-Signature`, which is expected. |
| SPF passes | **BLOCKED** | Needs a real message. The return-path SPF is published for `marketing.rootsmultimedia.com` (see the domain audit, §3). |
| DMARC alignment | **BLOCKED** | Needs a real message. The published records allow relaxed alignment; EmailGenZ itself records `messageAlignment: NOT_EVALUATED`. |
| The receiving mailbox gets the test email | **BLOCKED** | No isolated provider account, test domain or test mailbox is available, and production sending is forbidden. |
| Campaign status updates correctly | **PASS** | Idempotent dispatch, pause and resume, job immutability (`sending-integration`); dormant future jobs, PAUSED never auto-resumes (`dispatch-activation-postgres`, `scheduled-dispatch-postgres`). |
| Delivery and failure events recorded | **PASS (simulated, signed)** | Signed delivery correlated; duplicates counted once; complaint suppression cannot be undone by later events; hard bounce and provider suppression persist; invalid signatures ignored (`resend-campaign-postgres` 14/14). |
| Retries work | **PASS** | 429 retry after a worker restart reuses the original encrypted request and idempotency key; daily quota pauses and resumes (`resend-campaign-postgres`, `dispatch-activation-postgres`). |
| Failures reported accurately | **PARTIALLY WORKING** | Timeouts become UNKNOWN and are never replayed; an authentication failure pauses without fallback (tested). **Bug K-S1:** if a hold switches on in the moment before submission, a Resend or Gmail recipient is marked permanently `FAILED` instead of being requeued. An SMTP recipient is retried as a false "host unreachable". |
| "Accepted" is not counted as "delivered" | **PASS** | Explicitly asserted ("accepted is not delivered", `resend-campaign-postgres`); `sending-integration` checks "no false delivered metrics". |
| Holds stop dispatch | **PASS** | Turning the switch on cannot dispatch campaigns that were never armed; consent and suppression are re-checked after activation (`dispatch-activation-postgres` 11/11). |
| Unsubscribe | **PASS** | Signed, idempotent, GET-safe, RFC 8058 one-click, tenant-bound (`sending-integration`, unit tests). |

## 3. Tests run (all on 2026-12-04, local and isolated)

| Suite | In CI? | Result |
|---|---|---|
| Backend unit tests, `npm test` (304) | Yes | **304/304 PASS** |
| Isolated runner (8 suites, 131 tests): `managed-webhook-recovery-postgres` 27, `domain-onboarding-postgres` 26, `resend-campaign-postgres` 14, `dispatch-activation-postgres` 11, `scheduled-dispatch-postgres` 11, `sender-authorization-postgres` 22, `member-admin-postgres` 9, `auth-integration` 11 | Yes | **131/131 PASS.** Artefacts in `D:/campaign-os.tmp/webhook-qa-1796390392585-29a1d2f31848`. |
| `campaign-integration.cjs` | **No** | **10/10 PASS** |
| `sending-integration.cjs` (includes the dispatch and operational scenarios) | **No** | **14 pass, 1 FAIL, 1 skipped.** Of the 17 counted tests, 2 are failures, but one of those is just the parent test failing because its child failed. |
| `google.test` / `google-integration` / `analytics-integration` | 1 of 3 | 7/7, 18/18, 20/20 PASS (Phase 6 run, same commit) |
| `domain-authentication-postgres`, `failed-domain-reconciliation-postgres` | No | **NOT TESTED.** They are hard-wired to port 5432, which must not be used. |
| Frontend Playwright (`campaign-dispatch.spec.ts`, UI config) | Yes | **NOT TESTED locally.** The GitHub CLI is not installed here, so CI status was not checked. |
| 10,000-recipient capture load | No | **NOT TESTED** (skipped to save time; it passed in earlier records, `CAMPAIGN-DISPATCH-INVESTIGATION.md:110`) |

**The `sending-integration` failure (FAIL, test drift).** The subtest "sender confirmation is explicit, single-use…" expects mailbox confirmation to work before the workspace has authorised external sending. Commit `76fdd4a` ("Allow opt-in sender mailbox confirmation while campaigns stay suspended") added that requirement on purpose (`sender-confirmation.ts:40`). The suite is not in CI, so nobody noticed. **The product behaviour is intended; the test is out of date.** The fix is to authorise the workspace in the test fixture before confirming. The later subtests (dispatch, capture, unsubscribe) still passed.

## 4. Message evidence (local capture, not a real send)

Header block of a message built by the real sending code with the `CAPTURE` adapter, taken from the retained QA schema. The unsubscribe token is redacted.

```
List-Unsubscribe: <http://localhost:3000/api/public/unsubscribe?token=<token>>
List-Unsubscribe-Post: List-Unsubscribe=One-Click
X-Campaignos-Recipient-ID: b78cacc0-…
From: QA Studio <sender@news.example.test>
To: eligible@example.test
Reply-To: sender@news.example.test
Subject: Hello <b>Ada</b>
Message-ID: <c39f9d0c-…@news.example.test>
MIME-Version: 1.0
Content-Type: multipart/alternative
```

Observations:
- **From, Reply-To and Message-ID** use the authorised sender domain. **PASS.**
- **One-click unsubscribe headers** are present. **PASS.** The `http://localhost` base is allowed only in CAPTURE mode; real sending requires HTTPS (`security.ts:19`).
- **No `DKIM-Signature`, `Authentication-Results` or `Received` headers.** That is expected for a local capture, so DKIM, SPF and DMARC remain **BLOCKED**.
- **`X-Campaignos-Recipient-ID`** exposes an internal recipient UUID to recipients. It is harmless but leaks the old product name and an internal ID. Consider removing it for real sends (Info).

## 5. What a real end-to-end test needs (currently BLOCKED)

All of the following must be **outside production**:
1. **An isolated sending environment.** Either the staging Railway service (created in Phase 5 but not yet deployed: it needs dashboard settings) or a local backend exposed over HTTPS for webhooks.
2. **Its own Resend account or API key.** Not the production management key: using that would create domains and webhooks in the production provider account.
3. **A test domain whose DNS we control** (for example a subdomain such as `qa-send.<owned-domain>`), to add the ownership TXT and the Resend records.
4. **A test mailbox we own** (Gmail and Outlook ideally), to receive the message and read the raw headers: `Authentication-Results` (spf, dkim, dmarc), DKIM `d=` and `s=`, Return-Path, and the List-Unsubscribe behaviour.
5. **Your explicit approval** for one sender-confirmation message and one single-recipient campaign in that environment.

**Acceptance for the live test:**
- `dkim=pass` with `d=` equal to the test domain;
- `spf=pass` for the return-path subdomain;
- `dmarc=pass` (relaxed);
- the delivered event is received and correlated, with the recipient state DELIVERED;
- one-click unsubscribe from the mailbox UI suppresses the address;
- a forced bounce to a non-existent address at the test domain gives BOUNCED and suppression.
