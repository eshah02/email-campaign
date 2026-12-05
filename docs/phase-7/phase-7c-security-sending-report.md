# Phase 7C: Security, sending-reliability and domain-policy fixes

- **Date:** 2026-12-05, updated 2026-12-06 (M1/M2 fixes, §14)
- **Branch:** `phase-7c/security-sending-fixes`, based on `main` at `43f0e47`. Pushed to GitHub for review in [PR #7](https://github.com/eshah02/email-campaign/pull/7). Nothing has been merged or deployed.
- **Scope:** local development and disposable, isolated test databases only. No production database, Railway, Vercel, Resend, DNS, Google OAuth or Gmail configuration was read or changed. Both sending holds (`CAMPAIGN_SENDING_SUSPENDED=true` and the database global kill switch) were left as they were.
- **Not verified here:** real email authentication and delivery. Every provider call in this phase went to an in-process mock. Checking real DKIM, SPF and DMARC results on received mail needs the separate **Phase 7D live test**.

Related documents:
- [phase-7c-implementation-plan.md](phase-7c-implementation-plan.md): the plan this work followed.
- [known-issues-and-recommendations.md](known-issues-and-recommendations.md): the Phase 7A audit, with a Phase 7C status update added.

## Executive summary

- **Fixed:** all 13 audit findings in scope (K-S1 to K-S7, K-D1 to K-D4, K-T1, K-T2), following the owner decisions:
  - only platform admins lift complaint suspensions;
  - new workspaces need platform approval for the shared Resend account;
  - sender grants are enforced.
- **Database:** one additive migration (+1 table, nullable columns, a reviewed 7-day reservation backfill).
- **Tests:** every check passes locally and in isolation:
  - 343 unit tests;
  - the 14-suite isolated PostgreSQL runner (204 tests after the post-review fixes, including the 10,000-recipient load test, with nothing skipped);
  - the migration check and database drills;
  - 146 Playwright browser tests.

  The final runner pass came after two reproducible `sending-integration` failures (a connection timeout on this Windows test machine) and one run cut short by machine sleep. All are recorded below with their causes.
- **Review findings M1 and M2 fixed afterwards (§14):** slow tenant DNS can no longer hold up dispatch, and the webhook rate limiter's memory and per-request work are bounded. Unit tests are now 351, and the full runner passed again with the fixes (204 tests, nothing skipped). A `sending-integration` failure during that work was investigated by comparing the code with and without M1/M2. It was traced to instability on this Windows test machine, not to M1/M2 (§14.4).
- **Not verified:** real email authentication or delivery (Phase 7D).
- **Verdict: NOT READY** (§11). Review findings M3, M4 (an owner policy decision), M5, M6 and L2–L12 are open, and real delivery is unverified. Nothing has been merged or deployed.

## 1. Owner decisions implemented

| Decision | How it is enforced |
|---|---|
| Only platform admins can lift complaint-based suspensions | A suspension with reason `COMPLAINT_THRESHOLD` or `UNHEALTHY_LIST`, or one recorded as imposed by the platform, is "platform-imposed". The tenant settings API refuses to lift it (403). Only users listed in `PLATFORM_ADMIN_USER_IDS` can lift it, through `POST /api/platform/sending/workspaces/:id/reactivate`. That route needs a reason and an explicit risk acknowledgement, and it writes an audit event. |
| New workspaces need platform admin approval to send through the shared Resend account | New field `WorkspaceSendingSetting.platformApprovedAt`. Without it, `RESEND` sender confirmation is refused, `problems()` reports `PLATFORM_APPROVAL_REQUIRED`, and the per-message gate stops before submission. A platform admin approves or revokes through `POST /api/platform/sending/workspaces/:id/approval`. Revoking also pauses running Resend jobs. SMTP and Gmail don't use the shared account, so they aren't affected. |
| Per-sender permissions are enforced | Sender grants are enforced by default, and always in production. Outside production, `SENDER_GRANTS_ENFORCED=false` is the only way back to shadow mode, and only isolated test fixtures use it. |
| Local and isolated testing only | Nothing ran against shared or production systems. |

## 2. Issues fixed

| ID | Fix | Main files |
|---|---|---|
| **K-S1** mid-send hold misclassified | `gate()` now throws a dedicated `DispatchGateStopped` error. The SMTP, Resend and Gmail adapters map it to `NOT_SUBMITTED` when it happens before submission. `SendingService.release()` puts the recipient back in the queue, or marks it cancelled if the job was cancelled, and records the attempt as `ABANDONED_BEFORE_SUBMISSION`. Abandoned attempts don't count towards the 3-submission retry limit. They still count towards the hard cap of 10 claims that prevents endless loops, and the quota reserved for the claim is not refunded (see §8). | `dispatch-gate.ts`, `sending.service.ts`, `relay-adapter.ts`, `resend-campaign.ts`, `gmail-adapter.ts` (catch path only) |
| **K-S2** tenants could lift complaint suspensions | Platform-only lifting (see §1). Every suspension and lift records who did it (`suspendedBy` PLATFORM or WORKSPACE, plus `suspendedAt`) and writes an audit event (`sending.platform.suspended`, `sending.platform.suspension_lifted`, and the workspace's own suspend and lift). The automatic complaint and list-health safeguards share one idempotent `platformSuspend()`. A tenant settings save writes the suspension fields only when the request changes them, and only if the row is unchanged since it was read; otherwise it returns 409. This means a platform suspension that lands mid-save can't be overwritten. This was fixed after the independent review (H2, §13). | `sending-policy.ts`, `platform-admin.ts`, `sending-setup.service.ts`, `resend-events.ts`, `sending-events.service.ts`, `sending.controller.ts` |
| **K-S3** no approval for the shared Resend account | Approval flag, platform admin API, audit events, and checks at confirmation, arming and per-message gate (see §1). | `sending-policy.ts`, `platform-admin.ts`, `sending.service.ts`, `sender-confirmation.ts`, `domain-setup-readiness.ts` |
| **K-D1** public suffix and free-mail domains accepted | Every domain entry point (`createDomain` and guided onboarding `start`) now validates with the pinned `tldts` rules first. It rejects public suffixes (ICANN suffixes, and private suffixes such as `github.io` or `vercel.app` themselves), free-mail providers, and names without a registrable domain (such as IP addresses or malformed input). Names *under* a private suffix (for example `shop.myshopify.com`) stay allowed, because the user must still publish the ownership TXT record. This follows the Phase 7B UX plan; see the correction in the implementation plan. | `security.ts` (existing validator), `sending-setup.service.ts`, `domain-onboarding.service.ts` |
| **K-D2** reservations never expired | New `SendingDomain.reservationExpiresAt`, `DOMAIN_RESERVATION_DAYS` long (default 7, allowed 1–30). Verification clears it. Another workspace can claim a lapsed reservation unless it has a dependency that requires a verified domain: sender identities, a managed provider binding (created only after ownership is verified), or a Google Postmaster connection and its reputation data. Those cases need support. Relay allow-list entries and DNS health snapshots can be created without verifying the domain, so they don't block a claim: the release removes the domain from the previous holder's relay allow-lists, leaving the relay version and its other domains untouched, and deletes the health snapshots. This was fixed after the independent review (H1, §13). The claim runs in a serializable transaction with a row lock and writes an audit event in the previous workspace that doesn't name the new claimant. A clash returns a neutral "not available" message, so it doesn't reveal which workspace holds the domain. The migration gives existing unverified reservations 7 days from deployment. | `domain-reservation.ts`, migration, `sending-setup.service.ts`, `domain-onboarding.service.ts` |
| **K-D3** status not synchronised | A definite ownership-record mismatch now sets `FAILED`, with the failure reason stored and shown. A missing record stays `PENDING`. Re-enabling a disabled domain sets it to `PENDING` and runs a check straight away. Setup readiness reports `OWNERSHIP_RECORD_MISMATCH`, and domain health treats a mismatch as failed. | `domain-status.ts`, `sending-setup.service.ts`, `domain-setup-readiness.ts`, `analytics/domain-health.ts`, dashboard |
| **K-D4** SPF and DMARC checks too shallow | New recursive SPF evaluator, which applies RFC 7208 limits: 10 DNS-querying terms, 2 void lookups, depth and loop limits, multiple-record and syntax errors, and `redirect` only when there is no `all`. DMARC parsing now validates `pct`, `rua`, `ruf`, `ri`, `fo`, `rf` and `sp`. A new alignment assessment reports whether the configured return-path and DKIM domains *could* align (relaxed or strict). The report never claims a pass: `messageAlignment` stays `NOT_EVALUATED` until received headers are checked in Phase 7D, and the SPF note says that valid syntax is "not proof" of delivery. | `spf-evaluator.ts`, `domain-dns.ts` |
| **K-S4** webhook secret came from the oldest domain row | New `PlatformWebhookSecret` table that holds the encrypted shared webhook ID and up to 3 secrets, so the old secret keeps working during rotation. The environment variables `RESEND_MANAGED_WEBHOOK_ID` and `RESEND_MANAGED_WEBHOOK_SECRETS` override it. Without the record, binding rows are used only if *all* of them agree. Disagreement fails closed with 503. Recovery and onboarding keep the record up to date. A read-only-by-default backfill script, `scripts/managed-webhook-secret-backfill.cjs`, migrates existing bindings. | `managed-webhook-secret.ts`, `managed-events.ts`, `domain-onboarding.service.ts`, `managed-webhook-recovery.ts` |
| **K-S5** no webhook rate limit | An in-memory limit per client and a global limit (`WEBHOOK_RATE_LIMIT_PER_MINUTE`, default 1200; `WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE`, default 6000). They return 429 with `Retry-After` and apply before any database read or signature check. Signature verification is unchanged and still required. | `webhook-rate-limit.ts`, `sending.controller.ts` |
| **K-S6** sender grants were shadow-only | Enforced (see §1). | `sender-authorization.ts` |
| **K-S7** hard-coded customer exception | Removed from runtime code. A failed provider duplicate is accepted only with an operator approval file that names the exact domain, workspace and both provider IDs, plus the approver, a ticket and a time (at most 7 days old), and optionally the expected regions. The approval is recorded in the audit event. The operator script now requires `--failed-duplicate-approval <file>` and contains no customer constants. | `managed-domain-reconciliation.ts`, `scripts/reconcile-roots-managed-domain.cjs` |
| **K-T1** outdated `sending-integration` subtest | It now asserts that an unauthorised workspace is refused ("authorize external sending"), then authorises, confirms and restores the setting. | `test/sending-integration.cjs` |
| **K-T2** suites missing from CI | `sending-integration`, `campaign-integration`, `domain-authentication-postgres` and `failed-domain-reconciliation-postgres` now run on the isolated runner, which CI already runs. So does the new `sending-controls-postgres`. The two suites that were hard-wired to port 5432 now accept only the disposable instance. | `scripts/run-webhook-recovery-isolated.cjs`, `test/disposable-postgres-guard.cjs` |

User interface: the sending dashboard shows "Sending suspended by EmailGenZ" with support guidance, and it hides the tenant's lift controls for platform-imposed suspensions. It also shows an approval notice while a workspace is waiting for approval, and the reason when a domain has failed.

## 3. Database changes

One additive migration: `20261205120000_phase7c_sending_controls`. Tables go from 85 to 86 and migrations from 19 to 20.
- `WorkspaceSendingSetting`: new nullable columns `platformApprovedAt`, `platformApprovedBy`, `suspendedAt` and `suspendedBy` (CHECK: `PLATFORM` or `WORKSPACE`).
- `SendingDomain`: new nullable `reservationExpiresAt`.
- New table `PlatformWebhookSecret` (`id`, `webhookId`, `encryptedSecrets`, `updatedAt`).
- One reviewed data backfill: existing unverified, never-DNS-verified domains get `reservationExpiresAt = now + 7 days`.
- Nothing is dropped or renamed. Existing workspaces start **unapproved**. That is deliberate (owner decision 2), and it means every existing Resend workspace needs approval before it can send (see §8 and §11).

## 4. Tests

### Added
- `test/phase7c-controls.test.cjs`: 19 unit tests covering the gate-stop error, approval policy, platform admin ID parsing, the webhook secret source and rotation, the rate limiter, reservation expiry, domain status mapping, the SPF evaluator (limits, loops, void lookups, redirect, macros), and DMARC tags and alignment.
- `test/sending-controls-postgres.cjs`: 13 isolated database tests, using the real Resend adapter against a mock HTTP endpoint:
  - H2 (post-review): a settings save during a platform suspension keeps it, and a complaint suspension that commits between the tenant's read and write gets 409 and leaves the row untouched. Reads don't move the concurrency token.
  - K-S3: approval through the platform API; a tenant can't approve itself.
  - K-S6: enforced grants.
  - K-S1: four interference cases (environment hold, database kill switch, approval revoked, grant revoked mid-send). The recipient goes back to `QUEUED`, nothing is submitted, and it sends exactly once after the hold clears.
  - K-S1: repeated gate stops don't use up the retry limit.
  - K-S2: a complaint suspension is platform-imposed and audited; a tenant can't lift it, a platform admin can.
  - K-S4/K-S5: the dedicated secret record, rotation and the 429 limit.
  - K-D2: reservation expiry and claim rules, including the H1 (post-review) squatter case. A relay entry made through the API plus a health snapshot no longer pins a lapsed domain, while a sender identity or a Postmaster connection still does.
  - K-D3: status synchronisation.
- New negative or extended cases in existing suites: sender confirmation, domain setup readiness, domain authentication (DMARC tags and alignment), SMTP (a gate stop sends no `MAIL` or `DATA` command), sender authorization (new default), failed-domain reconciliation (rewritten to be generic, with approval checks), webhook hardening and domain onboarding (platform record).
- Frontend Playwright: platform-imposed suspension, approval notice and a failed domain showing its fix.

### Updated without weakening
Isolated suites whose fixtures predate the new rules now set the platform approval explicitly (`phase7c-fixtures.cjs`). Suites that don't test grants set the shadow mode explicitly. Every assertion they had is still there.

### Execution results (local and isolated only)

Final results, from the last run of each check on 2026-12-05:

| Check | Command | Result |
|---|---|---|
| Backend build | `npm run build` (in `backend/`) | Pass |
| Prisma schema | `npx prisma validate` (dummy, unreachable `DATABASE_URL`, as in CI) | Pass |
| Backend type check | `npm run typecheck` | Pass (exit 0) |
| Backend unit tests | `node --test test/*.test.cjs` | **343 passed, 0 failed, 0 skipped** (54.5 s) |
| Isolated PostgreSQL runner | `node scripts/run-webhook-recovery-isolated.cjs` | **14 / 14 suites passed: 204 tests passed, 0 failed, 0 skipped.** Exit 0, wall clock 1,205 s (run 9, after the post-review fixes; §13). Run 8, before those fixes: 203 / 203 in 1,043 s |
| Migration check | `node scripts/ops/migration-check.cjs` | Pass. 86 tables; destructive-SQL scan passes (4 historical findings reported, none blocking) |
| Database role and backup drills | `node scripts/ops/readonly-role-drill.cjs`, `app-role-drill.cjs`, `backup-drill.cjs` | All pass; disposable clusters removed |
| Frontend type check and build | `npx tsc --noEmit`, `npx next build` (in `frontend/`) | Pass |
| Playwright, dispatch and auth | `npx playwright test -c playwright.dispatch.config.ts` | **57 passed**, 0 failed |
| Playwright, UI | `npx playwright test -c playwright.ui.config.ts` | **89 passed**, 0 failed |

Isolated runner, run 8 (the first full passing run, before the post-review fixes), per suite. Run 9's results are in §13:

| Suite | Tests | Time (s) |
|---|---|---|
| managed-webhook-recovery-postgres | 27 | 11.1 |
| domain-onboarding-postgres | 26 | 75.5 |
| domain-setup-postgres | 11 | 27.8 |
| resend-campaign-postgres | 14 | 21.4 |
| dispatch-activation-postgres | 11 | 27.9 |
| scheduled-dispatch-postgres | 11 | 18.3 |
| sender-authorization-postgres | 22 | 146.1 |
| member-admin-postgres | 9 | 34.5 |
| auth-integration | 11 | 53.1 |
| **sending-controls-postgres** (new) | 12 | 22.9 |
| **domain-authentication-postgres** (newly in runner) | 8 | 10.5 |
| **failed-domain-reconciliation-postgres** (newly in runner) | 14 | 14.2 |
| **campaign-integration** (newly in runner) | 10 | 27.2 |
| **sending-integration** (newly in runner, includes 10k load test) | 17 | 519.2 |
| **Total** | **203** | |

Not run: the live Resend, DNS and mailbox tests (Phase 7D), and the Google, analytics, automation and experiments integration suites. Those four are unchanged by this phase and are not in CI.

### Runner history (every full run, including failures)

Each run used a new disposable PostgreSQL 18 cluster on `127.0.0.1:55432`.

| Run | Outcome | Cause | Action |
|---|---|---|---|
| 2 | Failed: `sending-controls-postgres`, 3 of 12 passed | New suite's setup didn't meet existing rules (shared-mailbox classification needs evidence text). One assertion could pass vacuously when no recipient was claimed. | Fixed the test fixture; made the claim assertion strict |
| 3 | Failed: `sending-controls-postgres`, 1 subtest failed (the runner counts the parent test too, so it reported 10 passed, 2 failed) | The test's own interference hook broke the `SenderGrant_revocation_check` constraint (no `revokedByUserId`), so it threw before the gate. Product code was correct. | Fixed the hook. The suite then passed 12/12 run on its own |
| 4 | All 14 suites passed, but runner failed | `sending-integration` skipped the 10k load test, because I had set `CAMPAIGNOS_SKIP_LOAD=true` in the runner. The runner rejects any skipped test. | Removed that variable instead of relaxing the runner. Run on its own, the suite then passed 17/17 with the load test |
| 5 | Failed: `sending-integration`, 3 subtests failed (13 of 17 counted as passed, including the parent) | Prisma `P1001` (could not open a database connection) in test 4; tests 5–6 failed as a knock-on | Investigated (see §5) |
| 6 | No result for `sending-integration` | Windows event log: the machine entered S3 sleep 02:23:34 to 05:23:36 during the 10k test. The runner's 20-minute timer fired on resume (`ETIMEDOUT`). The other 13 suites passed. | Later runs asked Windows not to sleep for the process (`SetThreadExecutionState`; no power settings changed) |
| 7 | Failed: `sending-integration`, same pattern as run 5 | Same `P1001` in test 4, reproduced | Diagnosed as connection-start timeout; raised the suite's connect timeout (see §5) |
| **8** | **Passed: 14/14, 203/203** | — | First full pass |
| **9** | **Passed: 14/14, 204/204** | After the H1 and H2 fixes (§13) | Final result |

## 5. Sending integration findings

- **K-T1 is fixed.** The sender-confirmation subtest now asserts that an unauthorised workspace is refused, then authorises, confirms and restores the setting. It passes.
- **`sending-integration` and `campaign-integration` now run in the isolated runner,** and so in CI. Before, they were run by hand against a developer database. They now read `.env` only outside the runner, so inside it they can only reach the disposable cluster.
- **Connection timeout in full runs (runs 5 and 7).** Test 4 (dispatch, pause and resume) failed with Prisma `P1001` in both full runs, but never when the suite ran on its own. The evidence:
  - the server was up throughout, and its log has no FATAL lines or too-many-connections errors (limit 40);
  - `P1001` means a connection couldn't be established within the connect timeout, Prisma's 5 s by default;
  - test 4 is the first test to open many connections at once (`SENDING_WORKERS=8`, pool limit 24);
  - on Windows each new PostgreSQL connection is a new process, and late in a full run the cluster holds 14 suites' schemas: a checkpoint near the failure synced 8,813 files with a 9.9 s fsync phase.

  The fix sets `connect_timeout=30` on this suite's test database URL only. No assertion or product code changed. Run 8 then passed, which supports the diagnosis but doesn't prove it beyond doubt. This is a property of the Windows test machine, not of production code; whether CI's Linux runners need it is unmeasured.
- **Phase 7C rules exercised with the real adapters:** gate stops, platform approval, enforced grants and suspension protection all run against the real Resend HTTP adapter, pointed at an in-process mock. The SMTP gate-stop unit test confirms that no `MAIL` or `DATA` command is sent.

## 6. 10k load-test analysis

The test sends a 10,000-recipient campaign through the real queue, worker and MIME rendering path in **local capture mode**. Nothing goes to an external provider or over the network. It then asserts:
- the job is `COMPLETED` with total and processed both 10,000;
- 10,000 recipients are `CAPTURED`, with 10,000 distinct `Message-ID`s;
- full MIME is stored for only 20 messages (bounded storage);
- 0 recipients are recorded as accepted by a provider, and there are 0 delivery events (no false delivery metrics).

| Measurement | Value |
|---|---|
| Result | Pass (all assertions) in runs 5, 7 and 8, and in the run of the suite on its own. Run 6 was cut off by machine sleep |
| Duration, run 8 | 452,288 ms (7 min 32 s), from contact insert to completion. Run 9: 538,227 ms (about 18.6 recipients/s) |
| Throughput, run 8 | about 22.1 recipients/s (about 1,327 per minute) |
| Other passing runs | 463,112 ms (run 5), 532,765 ms (on its own), so about 18.8 to 22.1 recipients/s |
| Errors | 0 failed or deferred recipients (every recipient captured) |
| Timeouts | 0 within the test. Run 6's runner timeout was caused by machine sleep |
| Progress | Steady from 1,600 to 10,000 processed (sampled every 800 to 1,600 recipients), with no stalls or pauses |
| Latency p50, p95, p99 | **Not measured.** The test records only total time and progress, with no per-message timing |
| CPU, memory, connections | **Not measured** |

Environment: a Windows 10 development machine, a disposable PostgreSQL 18 cluster (`shared_buffers=64MB`, `max_connections=40`), 8 sending workers and a pool of 24.

What this shows: the queue, idempotency and storage limits stay correct at 10,000 recipients, and nothing is sent externally.

What it doesn't show:
- production throughput, which in real use is bounded by per-minute and per-day sending limits and by provider latency;
- behaviour against Resend or SMTP;
- latency percentiles.

Measuring those needs instrumentation and a staging environment.

## 7. CI status

- The new and newly added suites run inside the existing `postgres-integration` job through the isolated runner. The Playwright configs that CI already runs include the new frontend tests.
- The one workflow change raises the `postgres-integration` timeout from 30 to 45 minutes in `.github/workflows/ci.yml`. That makes room for the 10k load test, since the full runner took 1,043 s (17.4 min) locally.
- CI passed on `010bd3c` in two runs: [47525397677](https://github.com/eshah02/email-campaign/actions/runs/47525397677) (manual) and 47527509096 (pull request). In the pull-request run, the PostgreSQL integration job took 681 s, well inside the 45-minute limit (Backend 73 s, Database 81 s, Frontend 259 s). The CI result for the M1/M2 commit is recorded on PR #7.

## 8. Security and reliability findings

- **Stricter by default.** Suspensions, approval and grants all fail closed. A missing or ambiguous webhook secret is refused (403 or 503). A gate stop never submits a message.
- **Stopped recipients still use up attempts and quota (corrected).** A gate stop doesn't count towards the 3-*submission* retry limit, but the claim before it does:
  - it increments the recipient's attempt count, which counts towards the hard cap of 10;
  - it reserves the per-minute, daily and Gmail quota, which `release()` doesn't refund.

  So a recipient stopped 10 times is marked `FAILED` (`ATTEMPT_LIMIT`) without ever being sent, and each stop uses quota. This is bounded and rare, and the behaviour is unchanged in this phase. An earlier version of this report said stops "don't use up delivery attempts"; that was wrong.
- **Platform admin power is concentrated.** The `PLATFORM_ADMIN_USER_IDS` list now controls suspension lifting and approval, so it must be kept short and reviewed. Every platform action needs a reason and is audited.
- **Effect on existing tenants when deployed:**
  - every existing Resend workspace stops being able to send until it is approved;
  - every sender used by a non-owner needs classifying and granting;
  - existing unverified reservations expire after 7 days.

  The deployment plan must schedule these steps.
- **No secrets are logged.** The backfill and reconciliation scripts print only codes and digests.
- **Reliability:** mid-send holds now requeue instead of failing recipients, verified for four kinds of hold. Rate limiting comes before any webhook database read. Reservation claims are serializable and row-locked.

## 9. Known limitations

| Item | Notes |
|---|---|
| `managed-webhook-recovery-scope.ts` still lists one customer's recovery scope | It is a CLI-only allowlist that *restricts* what the recovery script may touch, and nothing at runtime uses it. It should move to an approval file like K-S7's in a follow-up. |
| Relay credential secrets don't rotate | The new record rotates only the shared webhook secret. Per-relay Resend API keys and webhook secrets still need manual rotation. |
| Per-relay webhook path reads the database before the signature check | The rate limit now comes first, but finding the relay's secret still needs a database read. |
| Rate limiter is in memory | Its limits apply per instance. That's acceptable on one Railway instance; with more instances it needs a shared store. Its memory is now bounded at 10,000 tracked clients (M2, §14). M3 is still open: one client can use up the global limit for every provider, and the proxy setting that client IPs depend on hasn't been confirmed. |
| DMARC alignment is only a configuration assessment | Real alignment is checked only from received headers in Phase 7D. |
| Load test has no latency or resource metrics | See §6. |
| Google, analytics, automation and experiments integration suites are not in CI | They need Google credentials or mocks. This is unchanged. |
| K-D5 (background re-check), K-S8 (`X-Campaignos-Recipient-ID`), K-S9 (customer DKIM and DMARC guidance), K-S10 (`CANCELLED`/`CANCELED`) | Not in Phase 7C scope. |

## 10. Outstanding risks

1. **Real delivery and authentication are unverified.** All provider traffic was mocked. DKIM, SPF and DMARC on received mail need the Phase 7D live test.
2. **Deployment changes behaviour for existing tenants** (approval, grants, reservation expiry; see §8). A missed approval step would stop legitimate Resend sending, which fails safe but disrupts tenants.
3. **The webhook secret backfill must run before deployment**, or a consistent set of environment variables must be in place. Otherwise managed webhooks fall back to binding consensus, and fail with 503 if the bindings disagree.
4. **CI timing has been measured once.** The PostgreSQL integration job took 681 s on GitHub (§7). One run isn't a trend.
5. **The exact Windows trigger of the intermittent local `P1001` is unproven.** The comparison in §14.4 rules out M1/M2 as its cause and documents machine-wide freezes on the test machine. If `P1001` appears in CI on Linux, it needs a deeper look at connection handling under load.

## 11. Production-readiness assessment

**Verdict: NOT READY. Nothing was merged or deployed.** The automated results show the Phase 7C code behaves as specified in local and isolated environments, and CI passes. Under the owner's production-readiness rule (2026-12-05), that isn't enough to close the phase.

Open blockers:

| # | Blocker | Area |
|---|---|---|
| 1 | M3: one client can use up the global webhook limit for every provider, and the proxy setting (`trust proxy`) that client IPs depend on is unconfirmed | Security, rate limiting |
| 2 | M4: approval policy for customers using their own Resend API keys | Owner policy decision |
| 3 | M5: older suspensions recorded with no reason, and how they should be handled | Data integrity, owner decision |
| 4 | M6 and L2–L12 from the independent review haven't been triaged | Security, reliability |
| 5 | Real delivery, DKIM, SPF and DMARC are unverified; all provider traffic was mocked | Functional, security (Phase 7D) |

Limitations that could be accepted later as non-blocking, each needing an owner and a mitigation:
- no latency or resource metrics in the load test;
- the Google, analytics, automation and experiments suites aren't in CI;
- rate limits apply per instance;
- per-relay credentials need manual rotation;
- one CI timing sample.

Deployment prerequisites, each needing separate owner approval:
1. Back up production, then apply the migration in a planned window.
2. Run `managed-webhook-secret-backfill.cjs` read-only, review the plan, then apply it with `--approved-plan`. Or set the environment variables.
3. Set `PLATFORM_ADMIN_USER_IDS`. Review and approve the existing Resend workspaces, and classify and grant their senders.
4. Run the **Phase 7D live test**: a real domain, DKIM, SPF and DMARC on received mail, with both holds on except for the single approved test window.
5. Release the holds, only as a separate owner decision.

**Owner approval status:** Phase 7C closure is not approved. PR #7 is waiting for review and must not be merged without explicit approval.

## 12. Commands and evidence

All commands were run in the local worktree. The runner and drills create and destroy their own disposable clusters on ports 55432 to 55434, and never use 5432.

```text
# backend/
npm run build
npm run typecheck
DATABASE_URL=postgresql://validate:validate@127.0.0.1:55499/validate npx prisma validate
node --test test/*.test.cjs
node scripts/run-webhook-recovery-isolated.cjs            # full runs (runs 8 and 9)
node scripts/run-webhook-recovery-isolated.cjs --suite sending-controls-postgres   # single-suite diagnosis
node scripts/ops/migration-check.cjs
node scripts/ops/readonly-role-drill.cjs
node scripts/ops/app-role-drill.cjs
node scripts/ops/backup-drill.cjs

# frontend/
npx tsc --noEmit
npx next build
npx playwright test -c playwright.dispatch.config.ts
npx playwright test -c playwright.ui.config.ts
```

Evidence is retained locally and is not committed, because it is machine-specific and large:
- Run 9 runner artifacts (final; sanitized per-suite logs, `result.json`, Postgres log): `D:/campaign-os.tmp/webhook-qa-1796467307754-45fe8f457449/`.
- Run 8 runner artifacts: `D:/campaign-os.tmp/webhook-qa-1796462993102-d87001945da1/`.
- H1/H2 tests against the pre-fix code (expected failures): `D:/campaign-os.tmp/webhook-qa-1796467156558-13609d670323/`.
- Failed-run artifacts: run 5 `…/webhook-qa-1796417544930-a01dc23a9d06/`, run 6 `…/webhook-qa-1796418582560-b128d95a5d97/`, run 7 `…/webhook-qa-1796461935901-8003a250c12a/`.
- The sleep interruption is recorded in the Windows System event log: Kernel-Power events 42 and 107, 2026-12-05 02:23 to 05:23.

## 13. Post-review fixes (H1, H2, line endings, L1)

An independent read-only review of `94ee070` and `b396005` found no Critical issues and two High issues. It also found whole-file line-ending churn and one overstatement in this report. These were fixed on the same branch; the other review findings (M1–M6, L2–L12) were out of scope for this round. M1 and M2 were fixed later (§14); the rest stay open.

### H1: domain reservation expiry bypass
- **Problem:** a lapsed reservation was kept whenever a relay listed the domain or a DNS health snapshot existed. A holder can create both without verifying the domain (`saveRelay` only checks the domain belongs to the workspace; a manual health recheck writes a snapshot for any enabled domain). So a squatter could pin a domain forever.
- **Fix** (`backend/src/sending/domain-reservation.ts`):
  - Only dependencies that need a verified domain now block a release. Sender identities need a VERIFIED domain; a managed binding is created only after ownership verification; a Postmaster connection, and its reputation snapshots, need a verified, enabled domain. Those cases still return 409 "setup has started, contact support".
  - On release, inside the same serializable, row-locked transaction:
    - the domain is removed from the previous holder's relay allow-lists (the relay's `version` is unchanged, so its other domains and in-flight submissions are unaffected);
    - its DNS health snapshots are deleted (that relation doesn't cascade).
  - The previous holder's audit event records `relayEntriesRemoved` and `healthSnapshotsDeleted`, still without naming the claimant.
- **Preserved:** verified domains never lapse; unexpired reservations return the neutral "unavailable" 409; tenant isolation and the audit trail are unchanged.

### H2: tenant settings save overriding a platform suspension
- **Problem:** `updateSettings` checked a snapshot and then always wrote `suspended` from it with no precondition. A platform suspension that committed between the read and the write was silently undone.
- **Fix** (`backend/src/sending/sending-setup.service.ts`):
  - The suspension fields (`suspended`, `suspensionReason`, `suspendedBy`, `suspendedAt`) are written only when the request itself suspends or lifts.
  - The write is `updateMany` conditional on `updatedAt` and `suspended` both matching the values read. If no row matches, it returns 409: "Sending settings changed while you were saving … Reload them and try again."
  - `settings()` now reads with `findUnique` and only creates the row if it is missing. The old upsert's update branch would bump `updatedAt`, so every read would have moved the concurrency token and caused false conflicts.
- **Preserved:** every tenant-controlled setting still saves; a workspace still suspends and lifts its own suspension; a platform-imposed suspension still returns 403 to the tenant.

### Regression tests (in `test/sending-controls-postgres.cjs`)
- **H2 (new test):**
  - a save during a platform suspension keeps it;
  - a deterministic race, where `platformSuspend` commits inside the tenant's save after its read and before its write, gets 409 and leaves the row unchanged (still `PLATFORM`/`COMPLAINT_THRESHOLD`, earlier `perMinute` kept);
  - two reads don't move `updatedAt`;
  - after a reload the save succeeds and the tenant still can't lift the suspension.
- **H1 (in K-D2):**
  - a relay created through the API listing the lapsed domain and a verified domain, plus a health snapshot, no longer pin it: another workspace claims it, the snapshot is gone, the relay keeps only the verified domain with an unchanged version, and the audit counts both;
  - a sender identity or a Postmaster connection still blocks the claim.
  - The earlier assertion that a health snapshot *blocks* a claim encoded the vulnerability, so it was replaced.
- **Shown to catch the bugs:** run against the pre-fix code (restored temporarily, then put back byte-identical, checked with SHA-256), the suite failed exactly these two tests. H2 got 200 instead of 409; H1's claim got "setup has started". With the fixes, the suite passes 13/13.
- **Unit test mock:** the `sender-confirmation.test.cjs` database mock gained `findUnique` to match the new read path. No assertion changed.

### Line endings and L1
- **Line endings:** the five files with whole-file line-ending churn (`schema.prisma`, `sending-setup.service.ts`, `sending-integration.cjs`, `sending.css`, `campaign-dispatch.spec.ts`) now keep `main`'s original endings line by line. Their diffs against `main` show only real changes; for example `sending-setup.service.ts` went from 100+/93− raw to 13+/6− before the H2 edit. The two new files committed with CRLF (`sending-controls-postgres.cjs`, `phase-7c-implementation-plan.md`) were left as they are.
- **L1:** §2 (K-S1) and §8 now state correctly that stopped recipients still count towards the 10-claim cap and use quota. The behaviour itself is unchanged.

### Verification
| Check | Result |
|---|---|
| Backend build, type check, `prisma validate` | Pass |
| Backend unit tests | 343 passed, 0 failed, 0 skipped |
| `sending-controls-postgres` on its own | 13 / 13 pass with the fixes; 2 expected failures (H1, H2) without them |
| Full isolated runner, run 9 | **14 / 14 suites, 204 passed, 0 failed, 0 skipped**, 1,205 s, including the 10k load test (538,227 ms) |
| Migration check | Pass: no drift (`schema.prisma` matches migrations), 86 tables |
| Migration file | Unchanged: identical SHA-256 to the committed file, no diff |
| Frontend | Not re-run: the two frontend files changed only in line endings (content identical to the previously tested version) |

Still not verified: real email authentication and delivery (Phase 7D). Still not production-ready (§11).

## 14. Post-review fixes M1 and M2 (2026-12-06)

The owner approved fixing review findings M1 and M2. M3 to M6 and L2 to L12 stay open (§11).

### 14.1 M1: slow tenant DNS could hold up all dispatch
- **Problem:** the sending worker's `tick()` waited for `refreshDispatchEvidence()`. That calls `verifyDomain` for due domains, and through it the recursive SPF evaluator: up to 10 sequential DNS lookups at about 4.7 s each, so roughly 47 s for one domain. During that time no tenant's recipients were prepared or claimed.
- **Fix:**
  - `backend/src/sending/spf-evaluator.ts`: one overall time budget for the whole SPF walk (`SPF_BUDGET_MS`, 5 s). A walk that runs out of time returns `TEMPERROR` ("SPF evaluation took too long (DNS was slow); it will be retried"). Ownership verification and domain status don't depend on SPF, so nothing is relaxed. A lookup that loses the race against the budget can't cause an unhandled rejection.
  - `backend/src/sending/sending.service.ts`:
    - `tick()` now starts the evidence refresh in the background (`startEvidenceRefresh()`) instead of waiting for it.
    - Only one refresh runs at a time; a second tick doesn't start another.
    - Each refresh cycle stops starting new domain checks after `REFRESH_BUDGET_MS` (30 s), and the next cycle continues from there.
    - `onModuleDestroy` waits for a running refresh, so shutdown releases everything.
- **Preserved:** dispatch decisions still use the stored domain status and the same freshness gates, and still refuse to send on stale evidence. Only the waiting changed. Direct callers of `refreshDispatchEvidence()` (existing tests) still get its result.

### 14.2 M2: webhook rate limiter memory could grow without bound
- **Problem:** `WebhookRateLimiter.take()` inserted a client entry before checking the limits, and only removed expired entries. Above 10,000 entries it scanned the whole map on every request. So a flood from many addresses could grow memory without limit and cost O(n) per request.
- **Fix** (`backend/src/sending/webhook-rate-limit.ts`):
  - Entries are kept in the order their windows started, and every window lasts one minute. So expired entries are always at the front, and are removed oldest-first at small cost per request.
  - The map holds at most `MAX_CLIENTS` (10,000) entries; when full, the oldest live entry is evicted. That only resets that client's count; the global limit still bounds total traffic.
  - A request over the global limit is refused before any entry is created.
  - The per-client and global 429 responses and `retryAfterSeconds` work as before.

### 14.3 Regression tests
`backend/test/phase7c-m1-m2.test.cjs`, 8 tests:
- a hung SPF lookup returns `TEMPERROR` within the budget;
- a chain of slow lookups stops at the budget, and the same record evaluates `VALID` when DNS is fast;
- `tick()` prepares and claims while a refresh is hung, runs only one refresh at a time, and starts a new one in the next cycle;
- one refresh cycle stops starting domain checks after its budget;
- the limiter never tracks more than 10,000 clients under a flood of new addresses;
- requests over the global limit create no entries;
- expired entries are removed, and an evicted client starts a new window (the per-client limit still applies);
- 50,000 requests against a full map stay fast.

**Shown to catch the bugs:** against the pre-fix code, 7 of the 8 fail.
- The `tick()` test hangs until a 15 s timeout.
- The full-map test takes 28.5 s.
- Some of the quicker failures happen because the constants the fixes add don't exist in the old code.
- The test that passes against the old code (requests over the global limit create no entries) proves nothing there, because the old limiter has no `size` property. It is a valid check only for the new code.

### 14.4 Investigation of a `sending-integration` failure during verification
The first full runner pass with M1/M2 failed: `sending-integration` failed 4 of 17 tests. A `P1001` (database unreachable) error made `GET /campaigns/:id/delivery` return 500 at the start of sub-test 4, and two later sub-tests failed because they depend on its job. An earlier pass had been interrupted by machine sleep. Before calling this an environment problem, the code with and without M1/M2 was compared.

**Method:**
- Two disposable worktrees: A = `010bd3c` (before M1/M2), B = `010bd3c` plus the M1/M2 patch (SHA-256 `834159…d368`).
- The same diagnostic additions in both copies only, never committed:
  - PostgreSQL connection and disconnection logging with setup times, and statements over 500 ms;
  - timing wrappers on `tick`, `refreshDispatchEvidence`, `prepare`, `claim` and `verifyDomain`;
  - a TCP-connection sampler running every 500 ms.
- Six `sending-integration` runs alternating A and B, each on its own fresh PostgreSQL 18.6 instance (`max_connections=40`, test pool `connection_limit=24`, `connect_timeout=30`).

| Run | Variant | Result | Total time | 10k load test | Peak connections | Connection setup p95 / max | `P1001` |
|---|---|---|---|---|---|---|---|
| 1 | A | 17/17 | 853 s | 672.9 s | 10 | 307 / 384 ms | 0 |
| 2 | B | 17/17 | 579 s | 467.3 s | 10 | 188 / 231 ms | 0 |
| 3 | A | 17/17 | 582 s | 491.1 s | 10 | 230 / 297 ms | 0 |
| 4 | B | 17/17 | 550 s | 463.1 s | 10 | 219 / 237 ms | 0 |
| 5 | A | **15/17** | 337 s | failed | 10 | 222 / 230 ms | 0 |
| 6 | B | 17/17 | 541 s | 460.6 s | 10 | 187 / 207 ms | 0 |

**Proven:**
- **M1 adds no database connection pressure.** B overlaps the refresh with recipient claims as designed (264 to 288 claims started during a refresh, against 0 in A). Even so, peak connections were 10 in every run, against a limit of 24. No connection took over 1 s to set up, and there were no connection errors or "too many clients" events.
- **M1/M2 code had not run when the original failure happened.** The failing request comes before the test's first `sending.tick()` call, and polling is stopped during setup. In all six instrumented runs, the first tick and the first refresh happened only after that request.
- **The only failure in the comparison was on the original code (run 5), and it was caused by the whole machine freezing.** The 10k load test failed because a transaction had been open for 230,685 ms, over its 15,000 ms limit. Over the same period, the separate TCP sampler recorded nothing for 231,062 ms, and PostgreSQL's log is silent from 23:22:23 to 23:26:22. Every process stopped at once, so it wasn't the application.

**Classification:** an existing test-environment limitation (instability of the Windows test machine), not an M1/M2 regression.

**Remaining uncertainty:**
- The exact Windows-level trigger of the original `P1001` is unproven. It failed in 330 ms, so it wasn't a connect timeout. PostgreSQL logged a connection reset by the client shortly after a checkpoint that synced 8,265 files in 6.5 s.
- `P1001` didn't recur in six runs of either variant.

No fix was made for it, and no timeout or assertion was relaxed.

### 14.5 Verification (2026-12-06)
| Check | Result |
|---|---|
| Backend build, type check, `prisma validate` | Pass |
| Backend unit tests | 351 passed, 0 failed, 0 skipped (44 s) |
| Full isolated runner, final pass | **14 / 14 suites, 204 passed, 0 failed, 0 skipped**, 1,064 s; `sending-integration` 17/17 (544 s), including the 10k load test (481,383 ms) |
| Migration check | Pass: no drift, 86 tables (no schema change in M1/M2) |
| Frontend | Not re-run: no frontend file changed |

Evidence is kept locally and not committed:
- final runner pass: `D:/campaign-os.tmp/webhook-qa-1796499037109-05302ea7a24f/`;
- failed pass: `D:/campaign-os.tmp/webhook-qa-1796488421353-d6c25ac8b3af/`;
- the six comparison runs: `D:/campaign-os.tmp/webhook-qa-17964922860…` through `…1796495189369…`, plus the diagnostic summaries.
