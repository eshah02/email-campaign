# Phase 7A — Known Issues and Recommendations

- **Date:** 2026-12-04
- **Code:** `main` at `1107441`.
- **Status:** audit only. No code, configuration, DNS, provider or production change was made. The fixes below are **proposals awaiting approval**.

> **Phase 7C update (2026-12-05).** K-S1 to K-S7, K-D1 to K-D4, K-T1 and K-T2 have been fixed on branch `phase-7c/security-sending-fixes`. That work was done and tested locally and in isolated environments only, and none of it has been deployed. See [phase-7c-security-sending-report.md](phase-7c-security-sending-report.md) for details, test results and the follow-up items still open. K-D5 and K-S8 to K-S10 are still open. Live delivery and authentication remain **BLOCKED** until the Phase 7D live test. The tables below are the original Phase 7A audit and are kept unchanged as the record.

> **Phase 7D update (2026-12-06).** K-S8 (the internal recipient header is no longer sent), K-S9 (DKIM key-size and DMARC guidance shown as non-blocking advisories) and K-D5 (pending domains are re-checked automatically every 10 minutes for 48 hours) are implemented on branch `phase-7d/delivery-authentication`. That work is tested locally and in isolated environments only; it is not merged or deployed. K-S10 is unchanged and does not block Phase 7D (both spellings are treated as cancelled). New outstanding item: addresses that soft-bounce repeatedly are never suppressed (Phase 7D report §6). See [phase-7d-delivery-authentication.md](phase-7d-delivery-authentication.md).

> **Phase 7C review findings (updated 2026-12-06).** An independent review of the Phase 7C branch raised findings outside the Phase 7A audit. Their status (details in [phase-7c-security-sending-report.md](phase-7c-security-sending-report.md) §13 to §16):
>
> | ID | Finding | Status |
> |---|---|---|
> | H1, H2 | Domain reservation pinning; a tenant settings save could undo a platform suspension | Fixed and tested (§13) |
> | M1 | Slow tenant DNS (the recursive SPF walk) could hold up dispatch for every tenant | Fixed and tested (§14, completed in §16.1): the SPF walk has a 5 s budget; domain verification runs only in the background refresh, one at a time, with a 30 s budget per cycle, each shared domain checked once per cycle. The second synchronous call in the safeguards step was removed in §16 |
> | M2 | Webhook rate-limiter memory could grow without bound, with O(n) cost per request | Fixed and tested (§14): at most 10,000 clients tracked, oldest-first clean-up, over-global requests create no entries |
> | M3 | One client could use up the global webhook limit for every provider; client IPs depend on the proxy setting | Fixed and tested (§15.4, §16): per-route budgets, only unauthenticated requests count, validly signed managed events admitted under their own ceiling, exact replays get no bypass or refund. **The production `AUTH_TRUST_PROXY_HOPS` value and ingress hop count are unverified** and must be confirmed with spoofed-header tests before production |
> | M4 | Approval policy for customers using their own Resend API keys | Fixed and tested (§15.2) under the owner decision: every Resend connection (managed or BYOK) needs approval, and readiness now shows it; Gmail and SMTP are not approval-gated. Customer custom domains send through EmailGenZ's Resend account after verification; EmailGenZ does not provide a platform-owned sending domain and none is an approved method. The company per-employee dashboard is not built |
> | M5 | Older suspensions recorded with no reason | Fixed and tested (§15.3), fail-closed: only a workspace's own recorded suspension is tenant-liftable; legacy rows are classified and audited by the migration; nothing is unsuspended |
> | M6 | A platform reactivation was undone by already-counted complaints | Fixed and tested (§15.5, §16): complaint counting restarts at reactivation, and only bounces of messages processed since then count |
> | L1–L11 | Low findings | Fixed and tested (§15.6, with L1, L2, L3, L5 and L8 completed in §16); L1 quota use by stopped attempts accepted as fail-safe |
> | L12 | Line-ending churn | Already fixed (§13) |
> | — | Roots recovery allowlist compiled into the application | Fixed and tested (§16.3): a platform-admin approval recorded in the database through the authenticated API replaces the self-attested file |
> | — | Lifting the global kill switch needed no reason | Fixed and tested (§16): a reason is required and audited |
>
> **Test environment:** the Windows test machine intermittently freezes (a 231 s machine-wide freeze was recorded on 2026-12-05) and has produced one `P1001` connection failure whose exact trigger is unproven. A comparison of the code with and without M1/M2 showed no change in database connection use (§14.4). CI on Linux is the authoritative result.
>
> **Phase 7C status:** every review finding is fixed or documented; the verdict and remaining blockers are in the report's §11. Phase 7C isn't closed and nothing has been deployed. Real delivery and DKIM/SPF/DMARC remain unverified until Phase 7D.

Related documents:
- [phase-7c-security-sending-report.md](phase-7c-security-sending-report.md)
- [custom-domain-sending-audit.md](custom-domain-sending-audit.md)
- [campaign-sending-verification.md](campaign-sending-verification.md)
- [sending-security-review.md](sending-security-review.md)

## 1. Overall assessment

**Is the existing custom-domain and campaign-sending system working end to end? Not proven.**
- **Everything up to the provider boundary works.** Domain ownership, record retrieval, eligibility rules, tenant isolation, the dispatch queue, idempotency, retries, holds, event handling and unsubscribe all behave correctly in tests. All CI suites pass (304 unit tests and 131 isolated PostgreSQL tests), and so does `campaign-integration` (10/10).
- **Beyond the provider boundary, nothing has been demonstrated.** No real message has been sent and received with DKIM, SPF and DMARC checked, either in this audit (BLOCKED) or in any earlier recorded test.

Overall: **PARTIALLY WORKING, with live verification BLOCKED.**

## 2. Status summary

| Area | Status |
|---|---|
| Domain add, ownership proof, provider DNS records, propagation and retry | PASS (simulated provider) |
| Domain validation (public suffix, free-mail) | PARTIALLY WORKING |
| SPF / DKIM / DMARC DNS checks | PARTIALLY WORKING (published records only; no alignment; includes not expanded) |
| Domain status display | PARTIALLY WORKING (`FAILED` unused; re-enable leaves SUSPENDED) |
| Eligibility gating, sender-domain binding, tenant isolation | PASS |
| Dispatch, queue, idempotency, retries, pause and resume, holds | PASS |
| Failure classification when a hold switches on mid-send | FAIL (bug K-S1) |
| Delivery and bounce events (signed, simulated) | PASS |
| Real delivery, DKIM, SPF, DMARC on received mail | BLOCKED |
| Live Resend domain creation and verification | NOT TESTED (needs an isolated Resend account) |
| Gmail / Google OAuth paths | PASS (unchanged; Phase 6 suites 45/45) |
| `sending-integration` sender-confirmation subtest | FAIL (outdated test) |

## 3. Issues and proposed fixes

Effort: S = under half a day, M = 1–2 days.

| ID | Severity | Status | Issue | Proposed fix | Effort |
|---|---|---|---|---|---|
| K-S1 | **Medium** | FAIL | When the per-message check in `gate()` fails, for example because a hold switched on between claim and submit: Resend and Gmail recipients become permanent `FAILED` (`resend-campaign.ts:56`, `gmail-adapter.ts:61`), and SMTP is misreported as `DEFERRED/HOST_UNREACHABLE` with a false `PROVIDER_BACKOFF` event (`relay-adapter.ts:6`, `sending.service.ts:207`). Nothing is sent, so this is safe, but the outcome is wrong. | Raise a dedicated "gate stopped" error from `gate()`. Each adapter maps it to a requeue (recipient back to QUEUED, attempt not counted) instead of FAILED or DEFERRED. Add a test per provider. | M |
| K-S2 | **Medium** | — | Tenants can clear complaint and unhealthy-list suspensions themselves (security review S-1). | Only platform admins clear `COMPLAINT_THRESHOLD` and `UNHEALTHY_LIST`. Add a test. | S |
| K-S3 | **Medium** | — | No platform approval before a new workspace can send through the shared Resend account (S-2). | A platform allowlist or approval flag checked in `problems()`, or a recorded decision to accept the risk. | M |
| K-D1 | **Medium** | PARTIALLY WORKING | Public suffixes and free-mail domains are accepted at entry; there are no tests for invalid or international domains. | Reject with `tldts` (`isIcann` public suffix, a list of free-mail domains). Add validation tests. | S |
| K-D2 | **Medium** | FAIL | Unverified reservations block the real owner forever (squatting). | Expire unverified reservations after N days, with an approved, dry-run-first cleanup script, plus a documented support transfer path. | M |
| K-D3 | Low | PARTIALLY WORKING | Re-enabling a disabled domain leaves it `SUSPENDED` until it is checked again. `FAILED` is never written. | Re-enabling sets PENDING and triggers a check. Either use FAILED for definite failures (for example a challenge mismatch after N checks) or remove it from the UI vocabulary. | S |
| K-D4 | Low | PARTIALLY WORKING | SPF nested includes are not expanded, so the 10-lookup limit is only partly enforced. DMARC alignment is never evaluated. | Leave Resend domains to Resend's `/verify`. Before offering SMTP, add include expansion and record real alignment from received headers in the live test. | M |
| K-D5 | Low | — | No automatic polling during setup; users must click Check. | An optional background re-check (for example every 10 minutes for 48 hours) for domains in DNS_REQUIRED, within the provider rate limits. | S–M |
| K-T1 | Low | FAIL | The `sending-integration.cjs` sender-confirmation subtest is out of date since `76fdd4a`. | Authorise the workspace (`smtpEnabled`) in the fixture before confirming. | S |
| K-T2 | Low | — | `sending-integration`, `campaign-integration`, `domain-authentication-postgres` and `failed-domain-reconciliation-postgres` are not in CI. The last two are hard-wired to port 5432. | Move them onto the isolated runner (suite list plus guard allowlist) and remove the hard-coded port. | M |
| K-S4 | Low | — | The shared webhook secret depends on the oldest managed-domain row (S-7). | A dedicated platform secret with rotation. | S–M |
| K-S5 | Low | — | Webhooks have no rate limit; the managed path reads the database before checking the signature (S-8). | Per-IP limit; check the signature first. | S |
| K-S6 | Low | — | Per-sender grants are shadow-only (S-6). | Decide on enforcement; test in staging. | S |
| K-S7 | Info | — | A hard-coded customer exception sits in runtime code (S-11). | Move it to an operator script. | S |
| K-S8 | Info | — | `X-Campaignos-Recipient-ID` header exposes an internal ID and the old brand. | Remove it, or rename and make it opaque. | S |
| K-S9 | Info | — | The DKIM key observed for `marketing.rootsmultimedia.com` is about 1024-bit, and its DMARC is `p=none`. | Recommend 2048-bit DKIM where Resend supports it, and move DMARC to `quarantine` after monitoring. Customer guidance only. | — |
| K-S10 | Info | — | `CampaignStatus` contains both `CANCELLED` and `CANCELED`. | Pick one in a future, separately reviewed migration. | — |

## 4. Remaining production-readiness requirements

In order. Each production step needs your explicit approval.

1. **Controlled live verification in an isolated environment** (campaign-sending-verification §5). Needs: the staging service deployed, or HTTPS local; a separate Resend key; a test domain whose DNS you control; a test mailbox; and approval for two messages (sender confirmation plus a single-recipient campaign). Record the raw received headers.
2. **Fix K-S1 and K-T1, and decide on K-S2 and K-S3** before any tenant sends.
3. **Put the sending suites in CI** (K-T2), so regressions like K-T1 are caught.
4. **Domain policy hardening** (K-D1, K-D2), before public sign-ups.
5. **Production preconditions already tracked elsewhere:**
   - the S4 application database-role switch (Phase 5);
   - a current backup and restore check before releasing either hold;
   - a review of the existing production backlog: 1 send job, 1 recipient and 1 delivery attempt are recorded. I did not query them in this audit.
6. **Releasing the holds:** only after items 1–5. First release the database row in a planned window for one internal recipient, then `CAMPAIGN_SENDING_SUSPENDED`. Both are owner decisions.

## 5. Owner access or decisions needed

- A **non-production Resend account or API key**, and a **test domain with DNS access** (I will not buy or configure domains).
- A **test mailbox** you own.
- A decision on the **staging deployment** (Railway dashboard settings for `email-campaign-staging`).
- Decisions on **K-S2, K-S3 and K-S6** (who can clear suspensions, whether new tenants need approval, whether grants are enforced).
- Approval to make the **proposed fixes** (K-S1, K-T1, K-D1 to K-D3, K-T2). None have been made.
