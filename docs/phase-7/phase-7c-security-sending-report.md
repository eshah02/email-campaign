# Phase 7C: Security, sending-reliability and domain-policy fixes

- **Date:** 2026-12-05, updated 2026-12-06 (M1/M2 fixes, §14; M3–M6, L1–L11 and the recovery allowlist, §15; final independent review findings, §16)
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
- **Remaining review findings resolved (§15):** M3 to M6, L1 to L11 and the recovery allowlist are fixed and tested, following the owner's M4 decision; L12 was already fixed. One new additive migration. Unit tests are now 378, and the full runner passes 15/15 suites (210 tests, nothing skipped).
- **Final independent review findings resolved (§16; 388 unit tests, runner 15/15 suites and 216 tests, nothing skipped):** M1's second call site, L1 tested with real gate stops, M6 late bounces, atomic automatic suspension (L5), crash-recovery envelopes (L2), webhook replay protection (M3), cross-tenant audit (L8), a required reason to lift the kill switch, and a database-backed recovery approval replacing the operator file. This section's earlier statements were corrected where §16 found them wrong. Test counts are in §16.4.
- **Verdict: READY FOR FINAL REVIEW, not production-ready** (§11). Deployment still needs the production proxy setting confirmed, a read-only review of legacy suspensions, the migrations, and the Phase 7D live test. Nothing has been merged or deployed.

## 1. Owner decisions implemented

| Decision | How it is enforced |
|---|---|
| Only platform admins can lift complaint-based suspensions | Since M5 (§15.3), a workspace may lift only a suspension recorded as its own (`suspendedBy='WORKSPACE'`). Every other suspension, including the complaint and list-health safeguards (`COMPLAINT_THRESHOLD`, `UNHEALTHY_LIST`), platform suspensions and legacy rows with no recorded actor, is refused by the tenant settings API (403). Only users listed in `PLATFORM_ADMIN_USER_IDS` can lift it, through `POST /api/platform/sending/workspaces/:id/reactivate`. That route needs a reason and an explicit risk acknowledgement, and it writes an audit event. |
| New workspaces need platform admin approval to send through the shared Resend account | New field `WorkspaceSendingSetting.platformApprovedAt`. Without it, `RESEND` sender confirmation is refused, `problems()` reports `PLATFORM_APPROVAL_REQUIRED`, and the per-message gate stops before submission. A platform admin approves or revokes through `POST /api/platform/sending/workspaces/:id/approval`. Revoking also pauses running Resend jobs. SMTP and Gmail don't use the shared account, so they aren't affected. |
| Per-sender permissions are enforced | Sender grants are enforced by default, and always in production. Outside production, `SENDER_GRANTS_ENFORCED=false` is the only way back to shadow mode, and only isolated test fixtures use it. |
| Local and isolated testing only | Nothing ran against shared or production systems. |

## 2. Issues fixed

| ID | Fix | Main files |
|---|---|---|
| **K-S1** mid-send hold misclassified | `gate()` now throws a dedicated `DispatchGateStopped` error. The SMTP, Resend and Gmail adapters map it to `NOT_SUBMITTED` when it happens before submission. `SendingService.release()` puts the recipient back in the queue, or marks it cancelled if the job was cancelled, and records the attempt as `ABANDONED_BEFORE_SUBMISSION`. Abandoned attempts don't count towards the 3-submission retry limit. Since L1 (§15.6, tested in §16) they don't count towards the 10-claim limit either; worker lease expiries still do, and an absolute ceiling of 50 claims bounds every recipient. The quota reserved for a stopped claim is not refunded (see §8). | `dispatch-gate.ts`, `sending.service.ts`, `relay-adapter.ts`, `resend-campaign.ts`, `gmail-adapter.ts` (catch path only) |
| **K-S2** tenants could lift complaint suspensions | Platform-only lifting (see §1). Every suspension and lift records who did it (`suspendedBy` PLATFORM or WORKSPACE, plus `suspendedAt`) and writes an audit event (`sending.platform.suspended`, `sending.platform.suspension_lifted`, and the workspace's own suspend and lift). The automatic complaint and list-health safeguards share one idempotent `platformSuspend()`. A tenant settings save writes the suspension fields only when the request changes them, and only if the row is unchanged since it was read; otherwise it returns 409. This means a platform suspension that lands mid-save can't be overwritten. This was fixed after the independent review (H2, §13). | `sending-policy.ts`, `platform-admin.ts`, `sending-setup.service.ts`, `resend-events.ts`, `sending-events.service.ts`, `sending.controller.ts` |
| **K-S3** no approval for the shared Resend account | Approval flag, platform admin API, audit events, and checks at confirmation, arming and per-message gate (see §1). | `sending-policy.ts`, `platform-admin.ts`, `sending.service.ts`, `sender-confirmation.ts`, `domain-setup-readiness.ts` |
| **K-D1** public suffix and free-mail domains accepted | Every domain entry point (`createDomain` and guided onboarding `start`) now validates with the pinned `tldts` rules first. It rejects public suffixes (ICANN suffixes, and private suffixes such as `github.io` or `vercel.app` themselves), free-mail providers, and names without a registrable domain (such as IP addresses or malformed input). Names *under* a private suffix (for example `shop.myshopify.com`) stay allowed, because the user must still publish the ownership TXT record. This follows the Phase 7B UX plan; see the correction in the implementation plan. | `security.ts` (existing validator), `sending-setup.service.ts`, `domain-onboarding.service.ts` |
| **K-D2** reservations never expired | New `SendingDomain.reservationExpiresAt`, `DOMAIN_RESERVATION_DAYS` long (default 7, allowed 1–30). Verification clears it. Another workspace can claim a lapsed reservation unless it has a dependency that requires a verified domain: sender identities, a managed provider binding (created only after ownership is verified), or a Google Postmaster connection and its reputation data. Those cases need support. Relay allow-list entries and DNS health snapshots can be created without verifying the domain, so they don't block a claim: the release removes the domain from the previous holder's relay allow-lists, leaving the relay version and its other domains untouched, and deletes the health snapshots. This was fixed after the independent review (H1, §13). The claim runs in a serializable transaction with a row lock and writes an audit event in the previous workspace that doesn't name the new claimant. A clash returns a neutral "not available" message, so it doesn't reveal which workspace holds the domain. The migration gives existing unverified reservations 7 days from deployment. | `domain-reservation.ts`, migration, `sending-setup.service.ts`, `domain-onboarding.service.ts` |
| **K-D3** status not synchronised | A definite ownership-record mismatch now sets `FAILED`, with the failure reason stored and shown. A missing record stays `PENDING`. Re-enabling a disabled domain sets it to `PENDING` and runs a check straight away. Setup readiness reports `OWNERSHIP_RECORD_MISMATCH`, and domain health treats a mismatch as failed. | `domain-status.ts`, `sending-setup.service.ts`, `domain-setup-readiness.ts`, `analytics/domain-health.ts`, dashboard |
| **K-D4** SPF and DMARC checks too shallow | New recursive SPF evaluator, which applies RFC 7208 limits: 10 DNS-querying terms, 2 void lookups, depth and loop limits, multiple-record and syntax errors, and `redirect` only when there is no `all`. DMARC parsing now validates `pct`, `rua`, `ruf`, `ri`, `fo`, `rf` and `sp`. A new alignment assessment reports whether the configured return-path and DKIM domains *could* align (relaxed or strict). The report never claims a pass: `messageAlignment` stays `NOT_EVALUATED` until received headers are checked in Phase 7D, and the SPF note says that valid syntax is "not proof" of delivery. | `spf-evaluator.ts`, `domain-dns.ts` |
| **K-S4** webhook secret came from the oldest domain row | New `PlatformWebhookSecret` table that holds the encrypted shared webhook ID and up to 3 stored secrets. Since L3 (§15.6) a replaced secret keeps verifying only for the grace period (`WEBHOOK_SECRET_GRACE_HOURS`, default 72 h), so at most the current secret plus any retired within that period are accepted. The environment variables `RESEND_MANAGED_WEBHOOK_ID` and `RESEND_MANAGED_WEBHOOK_SECRETS` override it. Without the record, binding rows are used only if *all* of them agree. Disagreement fails closed with 503. Recovery and onboarding keep the record up to date. A read-only-by-default backfill script, `scripts/managed-webhook-secret-backfill.cjs`, migrates existing bindings. | `managed-webhook-secret.ts`, `managed-events.ts`, `domain-onboarding.service.ts`, `managed-webhook-recovery.ts` |
| **K-S5** no webhook rate limit | In-memory limits per client (`WEBHOOK_RATE_LIMIT_PER_MINUTE`, default 1200) and **per provider route** for unauthenticated requests (`WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE`, default 6000; despite its name it is no longer one global counter, see M3 in §15.4). Over-limit requests get 429 with `Retry-After` before any tenant data is read or a signature is checked. Exception: on the `resend-managed` route, a cached signature pre-check runs first (the shared secret is read from the database at most once per 30 s), so validly signed events are admitted under a separate ceiling. Verified requests are refunded; exact replays are not (§16). Signature verification is unchanged and still required. | `webhook-rate-limit.ts`, `sending.controller.ts` |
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
- **Stopped recipients use quota but no longer use up attempts (corrected twice).** A claim increments the recipient's attempt count and reserves the per-minute, daily and Gmail quota; `release()` doesn't refund the quota. What counts against the limits:
  - the 3-*submission* retry limit counts only attempts that reached a provider;
  - the 10-claim limit ignores attempts stopped by the dispatch gate (L1, §15.6) but counts worker lease expiries;
  - an absolute ceiling of 50 claims applies whatever the cause.

  So a recipient held repeatedly is requeued, not failed, until the hold ends or it reaches 50 claims. This is tested with 12 real gate stops and with the 50-claim ceiling (§16). The first version of this report said stops "don't use up delivery attempts", and the §15 version described the old 10-claim behaviour; both were wrong at the time they were superseded.
- **Platform admin power is concentrated.** The `PLATFORM_ADMIN_USER_IDS` list now controls suspension lifting and approval, so it must be kept short and reviewed. Every platform action needs a reason and is audited.
- **Effect on existing tenants when deployed:**
  - every existing Resend workspace stops being able to send until it is approved;
  - every sender used by a non-owner needs classifying and granting;
  - existing unverified reservations expire after 7 days.

  The deployment plan must schedule these steps.
- **No secrets are logged.** The backfill and reconciliation scripts print only codes and digests.
- **Reliability:** mid-send holds now requeue instead of failing recipients, verified for four kinds of hold. Rate limiting comes before any tenant data is read; the only earlier database access is the managed route's cached secret read (at most once per 30 s) and, on per-relay routes, none before the limit. Reservation claims are serializable and row-locked.

## 9. Known limitations

| Item | Notes |
|---|---|
| Recovery scope needs a recorded approval | No customer identifier is compiled in. Since §16 the operator passes `--approval-id`, a platform-admin approval recorded through the authenticated API, instead of a self-attested file. |
| Relay API keys don't rotate automatically | Per-relay webhook secrets rotate with a grace period (L3, tested in §16). Per-relay Resend API keys still need manual rotation. |
| Per-relay webhook path reads the database before the signature check | The rate limit now comes first, but finding the relay's secret still needs a database read. |
| Rate limiter and replay guard are in memory | Their limits apply per instance. That's acceptable on one Railway instance; with more instances it needs a shared store. Its memory is now bounded at 10,000 tracked clients (M2, §14). Limits are per route and only unauthenticated requests count (M3, §15.4). The production proxy setting that client IPs depend on is still unverified. |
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

**Verdict (updated 2026-12-06, §16): READY FOR FINAL REVIEW. Not production-ready. Nothing was merged or deployed.** Every finding from the Phase 7A audit and both independent reviews is fixed and tested, or was already fixed (L12), and the local, isolated and frontend checks pass. Production readiness still depends on the items below, which need owner action or production access and so can't be closed in code. Under the owner's rule, closing Phase 7C needs the owner's explicit approval.

| Area | Status |
|---|---|
| Migration safety and rollback | Two additive migrations (7C and §15.7). Both are reviewed, idempotent, and leave every suspension as it was. Rollback steps are in §15.7 (corrected in §16: code first, and rolling back code alone reopens M5). The production backup and apply window still need approval |
| Tenant isolation, no cross-tenant sending | Kept: tenant-scoped queries, the readiness tenant checks and the isolation tests all pass |
| Sending authorization | Approval for every Resend connection (M4), sender grants (K-S6) and mailbox confirmation |
| No sending after suspension; kill switch | Mid-send holds requeue without sending (K-S1); legacy suspensions fail closed (M5); global switch changes are audited (L6), and lifting it needs a reason (§16) |
| Webhook security, rate limiting | Signatures required everywhere; limits per route; signed managed events admitted under their own ceiling; exact replays get no bypass or refund (M3, §16). **The production proxy value is unverified** |
| Provider failures, retry, idempotency | Unchanged and tested; stopped attempts no longer exhaust the 10-claim limit, 50-claim ceiling kept (L1); unsent envelopes are dropped on release and on crash recovery (L2) |
| Logging and audit | Platform actions, and automatic safeguard suspensions, commit atomically with their audits (L5); the platform audit log is new (L6); refused domain claims are audited at platform level, not in another tenant's log (L8); no secrets are logged |
| Secrets, credential exposure | Retired webhook secrets expire (L3); the approver ID is hidden from tenants (L4); no customer identifier is in the build |
| Real delivery, DKIM/SPF/DMARC | **Unverified**: Phase 7D |

Before deployment (each needs separate owner approval):
1. Confirm the production ingress path and `AUTH_TRUST_PROXY_HOPS` with spoofed-header tests, through both Vercel and Railway directly (§15.4).
2. Count production suspensions, read-only, by reason and actor, so support can review the `LEGACY_UNRECORDED` rows (§15.3).
3. Back up production, then apply both migrations in a planned window.
4. Run `managed-webhook-secret-backfill.cjs` read-only, review the plan, then apply it with `--approved-plan`. Or set the environment variables.
5. Set `PLATFORM_ADMIN_USER_IDS`. Review and approve the existing Resend workspaces, including BYOK ones, and classify and grant their senders. Confirm `NODE_ENV=production`, and that `SENDER_GRANTS_ENFORCED=false` is not set.
6. Run the **Phase 7D live test**: a real domain, DKIM, SPF and DMARC on received mail, with both holds on except for the single approved test window.
7. Release the holds, only as a separate owner decision.

Accepted, non-blocking limitations, each needing an owner:
- no latency or resource metrics in the load test;
- the Google, analytics, automation and experiments suites aren't in CI;
- rate limits apply per instance;
- per-relay API keys need manual rotation;
- quota used by stopped attempts isn't refunded (L1);
- the per-employee company dashboard isn't built (§15.2);
- the webhook replay guard is per process, and domain re-verification pauses while a sending hold is on (§16).

**Owner approval status:** Phase 7C closure is not approved. PR #7 is waiting for final review and must not be merged without explicit approval.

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
- **L1:** §2 (K-S1) and §8 now state correctly that stopped recipients still count towards the 10-claim cap and use quota. The behaviour itself is unchanged. *(Superseded: the behaviour was changed in §15.6 and tested with more than 10 real stops in §16.)*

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

*Correction (§16): the final review found a second synchronous `verifyDomain` call inside the dispatch safeguards step, which this fix missed. It was removed in §16.1; the statements below about dispatch not waiting were only true for the refresh path until then.*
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

*Note: the "global limit" below became a per-provider-route limit for unauthenticated requests in §15.4 (M3).*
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

## 15. Review findings M3–M6, L1–L11 and the recovery allowlist (2026-12-06)

The owner asked for every remaining review finding to be resolved or documented, with the M4 policy decided (below). Everything in this section was done in the local worktree and disposable PostgreSQL instances only. No production system was read or changed, and no email was sent.

### 15.1 Status table

"Fixed" means the code changed **and** a regression test exercises the changed behaviour and passes. Nothing is marked fixed only because code changed.

| ID | Finding (from the review) | Reproduced? | Status | Regression evidence |
|---|---|---|---|---|
| M3 | Junk traffic could exhaust the global webhook limit for every provider; client keys depend on an unconfirmed proxy setting | Yes (one shared global counter in the old code) | **Fixed in code; production proxy value unverified** (§15.4) | `phase7c-review.test.cjs` (limiter, managed pre-check, proxy-hop parsing and Express `trust proxy` key selection); `phase7c-review-postgres.cjs` M3 over HTTP (per-route budgets, spoofed `X-Forwarded-For` with 0 and 1 trusted hops, signed managed events after junk); replay: §16 |
| M4 | Approval applied to every Resend connection, but readiness flagged only managed ones, so a customer's own key looked "ready" and was then paused | Yes (readiness had `managed&&…`) | **Fixed** under the owner decision (§15.2) | `domain-setup.test.cjs` BYOK test; `phase7c-review.test.cjs` M4 |
| M5 | Legacy suspensions with no reason: `NOT(...)` over NULL skipped them, so a tenant could lift them | Yes | **Fixed, fail-closed** (§15.3) | `phase7c-review.test.cjs` M5 matrix; `phase7c-review-postgres.cjs` M5 (migration replay on crafted rows, idempotency, 403, platform lift, conversion) |
| M6 | Complaints counted over the workspace's lifetime, so a reviewed reactivation was undone by the next complaint | Yes | **Fixed** | `phase7c-review.test.cjs` M6; `sending-controls-postgres.cjs` K-S2; §16 adds webhook complaints across a reactivation and late bounces through the real safeguard |
| L1 | Gate stops used up the 10-claim cap, so a held recipient could be failed without being sent | Yes | **Fixed (attempts); quota not refunded, accepted** | Corrected in §16: the §15 tests didn't exceed 10 stops. `sending-controls-postgres.cjs` now drives 12 real gate stops (env hold and kill switch alternating), then sends once; the 50-claim ceiling and 10 real lease expiries are also tested. `phase7c-review.test.cjs` L1 only checks the constant |
| L2 | A hold longer than ~23 h turned an unsent Resend message into `UNKNOWN` on retry | Yes (the envelope's expiry outlived the hold) | **Fixed** | `sending-controls-postgres.cjs` K-S1: the never-submitted envelope is removed on release (all four hold types); crash recovery added in §16 |
| L3 | Old webhook secrets stayed valid indefinitely (3 shared, 10 per relay) | Yes | **Fixed** | `phase7c-review.test.cjs` L3 (grace window, expiry, legacy entries, no exposure of stored entries); per-relay rotation and the real per-relay receiver added in §16 |
| L4 | Tenant settings exposed `platformApprovedBy` (a platform admin's user ID) | Yes | **Fixed** | `phase7c-review-postgres.cjs` L4/L7 |
| L5 | Platform actions and their audits were separate writes; `suspend` lost the previous reason | Yes | **Fixed** | `phase7c-review-postgres.cjs` L5/L6: a database trigger makes the audit insert fail, and the action rolls back (suspend, approval, reactivate); automatic suspension added in §16 |
| L6 | The global suspension switch wrote no audit | Yes | **Fixed** (new `PlatformAuditEvent` table) | `phase7c-review-postgres.cjs` L5/L6 |
| L7 | Tenants chose the thresholds that trigger platform suspensions | Yes | **Fixed** (platform ceilings) | `phase7c-review.test.cjs` L7; `phase7c-review-postgres.cjs` L4/L7 |
| L8 | Different messages revealed another workspace's setup progress | Yes | **Fixed** | `sending-controls-postgres.cjs` K-D2: identical neutral message; §16 moved the refusal audit out of the holder's workspace log |
| L9 | The migration backfill gave an expiry to domains with evidence of past verification | Yes | **Fixed** (corrective statement in the new migration) | `phase7c-review-postgres.cjs` L9 (replays the shipped SQL twice on crafted domains) |
| L10 | Valid SPF (`a//64`) and DMARC (`p=REJECT`) records reported invalid | Yes | **Fixed** | `phase7c-review.test.cjs` L10 |
| L11 | The duplicate-domain approval file was only fully checked when the duplicate had failed | Yes | **Fixed** | `phase7c-review.test.cjs` L11 |
| L12 | Line-ending churn in five diffs | — | **Already fixed** in `010bd3c` (§13) | Diffs against `main` show only real changes |
| — | The Roots recovery allowlist was compiled into the application | — | **Fixed** (database-backed approval since §16; the §15 version used a self-attested file) | `managed-webhook-recovery-cli.test.cjs`; `phase7c-review-postgres.cjs` recovery approval (§16) |

### 15.2 M4: sending methods and approval (owner decision 2026-12-06)

**Owner decision (corrected in §16):** EmailGenZ's own Resend account is the primary managed sending infrastructure. Customers don't need their own Resend key: a customer's custom domain sends through EmailGenZ's Resend account once the domain is verified. Gmail OAuth is a separate method. A company subscription is one organization workspace with central employee management and activity tracking. An earlier version of this section listed "an EmailGenZ sending domain" as a sending method; that was wrong. EmailGenZ does not provide a platform-owned sending domain, and it is not an approved method.

**Behaviour now:**

| Method | Platform approval | Why |
|---|---|---|
| EmailGenZ-managed Resend (EmailGenZ's account, the customer's verified domain) | **Required** | Shared reputation; the default method |
| Customer's own Resend key (BYOK, kept as an advanced option) | **Required** | EmailGenZ is still the sending software and the same abuse controls apply. Not removed, not weakened |
| Gmail OAuth (the customer's own Google account) | Not required | The customer's own account and Google's limits; no shared reputation |
| Customer SMTP relay | Not required | The customer's own infrastructure |

All methods still need workspace authorization, sender grants and a confirmed mailbox, and are stopped by suspensions and both platform holds.

**Change:** setup readiness (`domain-setup-readiness.ts`) now shows the `PLATFORM_APPROVAL_REQUIRED` blocker for any Resend connection, managed or BYOK, matching what dispatch already enforced. So a BYOK workspace is no longer shown "ready" and then paused. Messages in the backend and the dashboard now say "awaiting EmailGenZ approval before it can send campaigns through Resend". Approval checks were not removed or loosened.

**BYOK policy (documented):** approval by a platform administrator is required before the first Resend campaign; revoking approval pauses running Resend jobs; complaint and list-health suspensions apply exactly as for managed sending; credentials stay encrypted per workspace and relay.

**Not implemented (future work, not approved methods and not blockers for 7C):**
- **Sending without a customer domain.** Managed Resend always uses the customer's verified domain; no code path sends from an EmailGenZ-owned domain, and none is offered.
- **The company central dashboard** (usage per employee). Building blocks exist: workspace memberships and roles, per-sender grants (K-S6), per-workspace settings, audit logs and health. A combined per-employee usage view is not built.

### 15.3 M5: legacy suspensions with no reason

**Origin and scope.** Before 7C, three things set `suspended=true`:
- the complaint and list-health safeguards, with reason `COMPLAINT_THRESHOLD` or `UNHEALTHY_LIST`;
- a workspace's own pause, with reason NULL;
- any manual SQL by an operator, with unknown values.

`suspendedBy` is new in 7C, so every legacy row has it NULL. A NULL-reason row could be a tenant's own pause or an operator's manual suspension, and the data can't tell which. Production rows were not queried (that needs separate approval).

**Approach (fail closed, auditable, nothing unsuspended):**
- **Runtime:** a workspace may lift only a suspension recorded as its own (`suspendedBy='WORKSPACE'`). Legacy, platform and any unrecognized suspension need a platform administrator. This holds before and after the migration runs.
- **`platformSuspend`:** the "already recorded" test is written out with explicit NULL cases, so NULL-reason or NULL-actor rows are converted and audited with their previous values.
- **Migration `20261206120000_phase7c_review_fixes`:**
  - rows with a safeguard reason and NULL actor are recorded as `suspendedBy='PLATFORM'`;
  - rows with no reason get `suspensionReason='LEGACY_UNRECORDED'`, with the actor left NULL because it's unknown.

  Each changed row gets an `AuditEvent` (`sending.platform.legacy_suspension_classified`) with the previous values, `stillSuspended: true` and the migration name. No row is lifted or imposed, and `suspendedAt` is kept. Re-running changes nothing.
- **Provider-level holds are separate and untouched:** relay disable, domain `disabledAt`, the global switch and the environment hold.

**Consequence for tenants:** a tenant that had paused itself before 7C must ask support to lift it. This is deliberate, because the alternative risks letting a tenant lift an operator's suspension.

**Before deployment (owner approval):** a read-only count of production rows by (`suspended`, `suspensionReason`, `suspendedBy`), so support can review the `LEGACY_UNRECORDED` rows.

### 15.4 M3: webhook isolation and proxy trust

**Fix** (`webhook-rate-limit.ts`, `sending.controller.ts`, `managed-events.ts`):
- **Per-route budgets:** one each for the four real routes (`resend-managed`, `resend`, `sendgrid`, `signed`). Any other path segment shares one `other` budget, so junk sent to made-up names can't drain a real provider. While writing the HTTP test I found that the first version of this list named providers with no route (`postmark`, `mailgun`, `ses`, `generic`) and left out the real `signed` route; that is corrected and covered by a test.
- **Client keys** are `route|req.ip`.
- **Only unauthenticated requests count:** a request that proves a valid signature is refunded in the same window.
- **Managed route pre-check:** a request to `resend-managed` is checked against the cached shared secret before any accounting (one database read per 30 s at most, failures cached too). Validly signed events are admitted under a separate high ceiling (`WEBHOOK_RATE_LIMIT_VERIFIED_PER_MINUTE`, default 60,000), even after junk has used up the unauthenticated budget. Full verification and tenant checks still run afterwards.
- **Proxy trust** moved into `http-proxy.ts` (`AUTH_TRUST_PROXY_HOPS`, 0–2, default 0; anything else fails startup), shared by `main.ts` and the tests. Its behaviour is unchanged.

**Tested over real HTTP** (`phase7c-review-postgres.cjs`):
- with one trusted hop, changing the spoofable left-hand `X-Forwarded-For` entry does not create a new client (429 with `Retry-After`);
- distinct clients share the per-route limit;
- other routes, including `signed`, keep their own budgets;
- junk route names share one bucket;
- with no trusted proxy, forwarded headers are ignored entirely;
- after junk exhausts the managed route's budget, genuinely signed events are still admitted and never consume that budget.

**Production proxy configuration: verified and unverified.**
- **Verified from the repository:**
  - the code default is 0;
  - `auth.env.example` sets 0;
  - the managed webhook endpoint is the Vercel URL (`https://email-campaign-os.vercel.app/api/webhooks/email-provider/resend-managed`), which `frontend/next.config.ts` rewrites to the Railway backend;
  - the launch documents require the value to be derived from ingress tests with spoofed headers, never guessed.
- **Not verified:**
  - the production value of `AUTH_TRUST_PROXY_HOPS`;
  - how many proxies (Vercel rewrite, Railway edge) actually add `X-Forwarded-For` entries;
  - whether the backend is also reachable directly on Railway. Webhooks via Vercel and direct requests may arrive through a different number of hops, so one value may not fit both paths.

  I did not read Railway or Vercel settings.
- **Effect:**
  - **Managed Resend events:** isolation from junk no longer depends on the proxy value, because validly signed events are admitted on their signature.
  - **Other routes:** if the value is too low, every client of a route shares one key, so the per-client limit behaves like the route limit; there is no bypass, just coarser limiting. If it is too high, a client can choose its own key, but the per-route limit still bounds total unauthenticated traffic.
- **Residual risk:** on the per-relay `resend`, `sendgrid` and `signed` routes, junk can still exhaust that route's unauthenticated budget for a minute. Genuine events are then delayed (providers retry 429), not lost, and other routes are unaffected.

### 15.5 M6: complaint window after reactivation
- **New column:** `WorkspaceSendingSetting.healthWindowStartedAt`.
- **Reactivation:** a platform reactivation sets it to the time of the reactivation, in the same transaction as the lift and its audit (the audit records the previous and new window).
- **What counts:** complaint checks (both webhook paths and the dispatch safeguard) and the dispatch bounce check count only events since the window started. Before any reactivation, all events count, which is the old behaviour.
- **Unchanged:** complaint records themselves are kept, and suppression is unaffected.

### 15.6 Low findings: fixes and accepted residuals
- **L1:**
  - **Fix:** the 10-attempt cap now counts only attempts that weren't stopped by the dispatch gate. Stops after a worker lease expired still count. An absolute ceiling of 50 claims stays, so a recipient can't cycle forever.
  - **Accepted:** quota used by a stopped attempt is not refunded. This fails safe (it can only slow sending).
- **L2:** releasing a stopped attempt deletes that recipient's provider envelope if it was never submitted (`providerMessageId` NULL). A retry gets a fresh envelope with a new 23-hour window. The idempotency key is unchanged and deterministic.
- **L3:**
  - **Shared webhook:** each stored secret records when it was retired. Replaced secrets verify only during `WEBHOOK_SECRET_GRACE_HOURS` (default 72, 1–720), and the current secret always verifies. The stored entries never leave the module.
  - **Per-relay secrets:** the same grace rule applies, and rotation keeps at most 10 retained secrets. If 10 are still valid, rotation is refused with a clear message rather than dropping a valid secret.
  - **Legacy entries:** entries stored before this change as bare strings, with no retirement time, are treated as already expired, apart from the current secret. A rotation done just before deployment loses its overlap.
- **L4:** tenant settings omit `platformApprovedBy`; the platform review still shows it.
- **L5:** `suspend`, `approval` and `reactivate` write the change and its audit in one transaction. Audits include previous values (reason, actor, time, approval). Pausing jobs runs after the commit; if pausing failed, dispatch still refuses.
- **L6:** the global switch writes a `PlatformAuditEvent` (actor, new and previous state, reason) in the same transaction as the change.
- **L7:**
  - **Ceilings:** platform ceilings via `SENDING_MAX_COMPLAINT_LIMIT` (default 1, range 1–5), `SENDING_MAX_BOUNCE_PERCENT` (default 5, range 1–10) and `SENDING_MAX_BOUNCE_MINIMUM` (default 20, range 5–1000).
  - **Saves:** tenant values above a ceiling are saved at the ceiling, and stricter values are kept. Enforcement uses the lower of the two.
  - **Visibility:** settings show `effectiveThresholds` and `thresholdCeilings`.
  - **Existing rows:** looser values saved earlier are capped at enforcement time without rewriting them.
- **L8:** a lapsed reservation blocked by setup dependencies now returns the same neutral "unavailable" message as an unexpired one. The refusal is audited for the holder (`sending.domain-reservation-claim-refused`), without naming the claimant.
- **L9:** the new migration clears the backfilled expiry where there is evidence of past verification in the same workspace:
  - a recorded owned=true check;
  - a sender identity;
  - a managed binding.

  Domains with no such evidence, including disabled ones, keep their expiry, as at runtime. The existing 7C migration is unchanged.
- **L10:**
  - **SPF:** `a` and `mx` accept RFC 7208 dual CIDR (`/24`, `//64`, `/24//64`) in both the evaluator and the record report, and `ptr` takes no CIDR.
  - **DMARC:** enumerated tag values (`p`, `sp`, `adkim`, `aspf`, `fo`) are case-insensitive, and `v=DMARC1` stays exact.
- **L11:** a supplied duplicate-domain approval is always fully validated (identities, approver, ticket, age), whatever the duplicate's status. It authorizes something only for a failed duplicate. The reconciliation script, which always passes a file, keeps working for pending duplicates.
- **Recovery allowlist:** no customer identifier is in the build any more. In §15 the CLI took `--scope-file`, an operator-written file whose `approvedBy` field was self-attested. The final review found that formatting is not proof of authorization, so §16 replaced it with a database-backed approval (`--approval-id`).

### 15.7 Database change and rollback
Migration `20261206120000_phase7c_review_fixes` is additive, and the migration check flags it as reviewed:
- **Schema:** one nullable column (`healthWindowStartedAt`) and one table (`PlatformAuditEvent`).
- **Data:** the reviewed, idempotent data statements in §15.3 and §15.6 (L9).

**Rollback, if needed (corrected in §16; each step needs owner approval):**
1. Keep both sending holds on. Back up the database, and export the `PlatformAuditEvent` rows to retained storage: they are the only record of global-switch changes, recovery approvals and refused domain claims.
2. **Before** rolling back the code, decide what happens to `LEGACY_UNRECORDED` suspensions. Code from before §15 lets a tenant lift any suspension whose reason isn't a safeguard reason, so rolling back the code alone **reopens M5** for those rows. To keep them fail-closed under the old code, set `suspendedBy='PLATFORM'` on them (old code treats platform-recorded suspensions as platform-imposed), with an audit event per row.
3. Roll back the application code. The current code reads `healthWindowStartedAt` and writes `PlatformAuditEvent`, so the schema must not change while it runs.
4. Only then drop the new objects: `ALTER TABLE "WorkspaceSendingSetting" DROP COLUMN "healthWindowStartedAt";` and `DROP TABLE "PlatformAuditEvent";`.
5. Optionally undo the classification from each row's `sending.platform.legacy_suspension_classified` audit metadata (in `AuditEvent`). Suspension state never changed, so there's nothing else to restore.
6. Optionally restore the L9 expiries. They are **not audited**, so `reservationExpiresAt` can only come from the backup. Leaving them cleared only stops an automatic release.
7. Remove the migration's row from `_prisma_migrations`.

### 15.8 Verification

*These results are for commit `f965667` and are superseded by §16.4.*

| Check | Result |
|---|---|
| Backend build, type check, `prisma validate` | Pass |
| Backend unit tests | **378 passed**, 0 failed, 0 skipped (adds `phase7c-review.test.cjs`, the BYOK readiness test and the recovery-file tests) |
| Migration check | Pass: no drift, 87 tables; the new migration is flagged "rewrites existing rows" and marked reviewed |
| `phase7c-review-postgres` on its own | First run: 4 of 5 sub-tests passed. The M3 test failed because the test used a per-client limit of 5, below the configured minimum of 10, so the limiter fell back to its default. The test was corrected to valid limits (no assertion weakened), and the second run passed 6/6 |
| Full isolated runner | **15 / 15 suites, 210 passed, 0 failed, 0 skipped**, about 1,160 s; 21 migrations, 87 tables, public baseline unchanged. `sending-integration` 17/17 including the 10k load test (540,556 ms) |
| Frontend | `tsc` and `next build` pass; Playwright **57/57** (dispatch) and **89/89** (UI) |

Evidence kept locally, not committed: full runner `D:/campaign-os.tmp/webhook-qa-1796506040418-392ab2631896/`; the failing and passing single-suite runs `…/webhook-qa-1796505894251-5b416432a78d/` and `…/webhook-qa-1796505975576-d517466ae344/`.

Still not verified: real delivery and DKIM, SPF and DMARC on received mail (Phase 7D).

## 16. Final independent review findings (2026-12-06)

An independent final review of PR #7 at `f965667` recommended **do not merge** and raised 14 findings: gaps in M1, L1, L2, L3, L5, L6, M3, M6 and L8, a self-attested recovery approval, and documentation that contradicted the code. The owner authorized resolving all of them. Everything in this section was done in the local worktree and disposable PostgreSQL instances. No production system, DNS record or credential was read or changed, no email was sent, and both sending holds were left as they were.

### 16.1 Resolution table

| Finding | What was wrong | Resolution | Regression evidence |
|---|---|---|---|
| **M1** second call site | `safeguards()`, which runs inside `tick()` before prepare and claim, still called `verifyDomain` (the recursive SPF walk) for each running job with a domain older than 5 minutes, so slow DNS still held up dispatch | Removed. Domain re-verification happens only in the background `refreshDispatchEvidence`. Each cycle checks a domain at most once (shared domains across jobs are deduplicated), queued and running jobs keep the 5-minute freshness, upcoming jobs 45 minutes, and repeats are throttled per domain (5 min active, 10 min otherwise). Dispatch gates still refuse stale or unverified domains exactly as before | `phase7c-review.test.cjs`: `tick()` with the **real** `safeguards()` (not stubbed) still prepares and claims while `verifyDomain` hangs, and three jobs sharing one domain trigger one background check; `safeguards()` never verifies; dedupe, freshness and throttle |
| **L1** untested beyond 10 stops | The §15 tests never exceeded 10 gate stops | No code change needed; tests added | `sending-controls-postgres.cjs`: 12 real gate stops alternating the environment hold and the kill switch, with no submission during any hold; `attemptCount` 13, still queued; then sent exactly once. Absolute ceiling: a recipient at 50 claims fails `ATTEMPT_LIMIT`. Normal counting: 10 real worker-lease expiries via `recover()`, then the 11th claim fails |
| **L2** crash path | Crash recovery (expired lease, nothing submitted) requeued the recipient but kept its unused envelope | `recover()` deletes the recipient's envelope with no `providerMessageId` before requeueing. A possibly submitted recipient (`submissionStartedAt` set) keeps its envelope and becomes `UNKNOWN`, as before | `sending-controls-postgres.cjs` L2: both cases on real rows |
| **L3** per-relay rotation untested | Only the shared-secret rules were tested | Per-relay rotation moved into `rotateRelaySecrets()` (same rules, now unit-testable) | `phase7c-review.test.cjs`: retention, refusal at 10 valid secrets; the **real** per-relay receiver accepts the current and in-grace secrets and rejects expired and legacy ones |
| **L5** automatic suspension | The safeguard's automatic `platformSuspend` and its audit weren't in one transaction | Runs inside `$transaction` | `phase7c-review.test.cjs`; `sending-controls-postgres.cjs` M6/L5: exactly one audit per suspension |
| **M6** late bounces | After a reactivation, bounces arriving late for messages sent before it inflated the new window's ratio | A bounce counts in the window only if its message was also processed in the window. Complaints still count any new complaint (conservative) | `sending-controls-postgres.cjs`: webhook complaints across a reactivation (limit 2: two suspend; after reactivation the third doesn't, the fourth does); real `safeguards()`: 6 late bounces don't suspend, 1 in-window bounce out of 6 suspends `UNHEALTHY_LIST` with one audit |
| **M3** replay | A captured signed request could be replayed to use the managed-route bypass and refunds repeatedly | `WebhookReplayGuard`: a request that passed verification is remembered by a SHA-256 digest of its signature headers for 10 minutes (longer than the 5-minute signature tolerance; at most 50,000 entries, oldest evicted). A replay gets no bypass and no refund. It is still verified and processed idempotently. Only verified requests are recorded, so junk can't fill it. Signature verification is unchanged | `phase7c-review.test.cjs` (key binding, TTL, bound); `sending-controls-postgres.cjs` K-S4/K-S5 over HTTP: after junk exhausts the budget a signed event is admitted (201), an exact replay is then refused (429) three times |
| **L8** cross-tenant audit | A refused claim wrote its audit into the **holder's** workspace log, triggered by another tenant | The refusal is written to `PlatformAuditEvent` (holder and claimant IDs, cause, dependency counts), after the transaction | `sending-controls-postgres.cjs` K-D2: no workspace audit rows for refusals; two platform rows naming holder and claimant |
| **Kill switch** | Lifting the global switch needed no reason | A reason (1–500 characters) is required to set **and** to lift it; 400 otherwise, and the switch stays as it was | `phase7c-review-postgres.cjs`: lifting without a reason or with a blank one is refused; with a reason it succeeds and the reason is audited |
| **Recovery approval** | `--scope-file` was operator-written; its `approvedBy` was self-attested formatting, not authorization | Database-backed approval: `POST /api/platform/sending/recovery-approvals` (platform admin session, origin-protected) checks the workspace's managed binding and writes a `PlatformAuditEvent` with the approver and time from the server. The CLI takes `--approval-id`, loads the row read-only, and requires: right action, approver still in `PLATFORM_ADMIN_USER_IDS`, not older than 7 days or more than 60 s in the future (clock-skew tolerance, see §16.4), workspace name unchanged, and `--workspace-id`/`--domain` matching exactly. `--scope-file` is refused | `managed-webhook-recovery-cli.test.cjs` (rewritten); `phase7c-review-postgres.cjs`: tenant 403, anonymous 401, mismatched provider or workspace 409, bad ticket or empty reason 400; the created approval loads and verifies; non-admin, missing, expired and renamed-workspace approvals are refused |
| **Documentation** | Contradictions with the code | §1, §2, §8, §9, §11, §14 notes, §15.1, §15.2, §15.6, §15.7 (rollback), §15.8, the known-issues table, the recovery runbook, the kill-switch runbook and the PR description corrected | Review of this diff |

**Disclosed test change:** in `managed-webhook-recovery-cli.test.cjs`, the "refused before any database read" assertions now mean "before any **tenant** data is read". The CLI must read the approval row to check it, so that read is tracked separately; it happens in the same read-only transaction.

### 16.2 Known limitations introduced or confirmed

- **Replay guard is per process,** like the rate limiter. With several replicas a replay could get one bypass per replica. Duplicate events are still discarded downstream.
- **Domain re-verification pauses while a sending hold is on,** because the background refresh skips when either hold is active. No sending happens under a hold, and the dispatch gates check freshness again when sending resumes.
- **Recovery approval trust boundary:** anyone with direct write access to the production database could insert an approval row. That access is already the production trust boundary; application-role separation (S4) is still pending.

### 16.3 Recovery approval: why database-backed

A file proves only that someone wrote JSON in the right shape. The approval now comes from an authenticated platform-admin session, is recorded by the server with its own clock, and is re-checked against the current admin list when used, so a removed admin's approvals stop working. No schema change was needed: the existing `PlatformAuditEvent` table holds it.

### 16.4 Verification

| Check | Result |
|---|---|
| Backend build, type check, `prisma validate` | Pass |
| Backend unit tests | **388 passed**, 0 failed, 0 skipped (378 before; the new tests are in `phase7c-review.test.cjs`, and `managed-webhook-recovery-cli.test.cjs` was rewritten for `--approval-id`) |
| Migration check | Pass: no drift, 21 migrations, 87 tables. No schema change in this round |
| Full isolated runner (final) | **15 / 15 suites, 216 passed, 0 failed, 0 skipped**, 1,076 s of suite time; `sending-controls-postgres` 18/18, `phase7c-review-postgres` 7/7, `sending-integration` 17/17 including the 10k load test (10,000 captured, 470,261 ms) |
| Frontend | No frontend source changed in this round (`git status` shows only the untracked build-info file), so the frontend checks were not rerun locally; CI ran them (below) |
| GitHub Actions on `3d4efbb` | [Run 47629981657](https://github.com/eshah02/email-campaign/actions/runs/47629981657) (`pull_request`): all 4 jobs passed. Backend 388/388 (80 s); Database: migration check and drills, 87 tables (81 s); PostgreSQL integration 15/15 suites, 216 passed, 0 failed, 0 skipped, `sending-integration` 17/17 including the 10k load test (662 s); Frontend Playwright 89 + 57 (241 s). The documentation-only commit that records this result follows `3d4efbb` |

**Failures on the way, all recorded:**
1. Unit test, M1 refresh throttle: the test's expectation was wrong. Shifting the test clock 5 minutes also made the "fresh" domain stale, and the code correctly checked it. The expectation was corrected to both domains (the assertion was not loosened: it lists exactly which domains are checked, in order).
2. `phase7c-review-postgres` on its own: a syntax error in the new test (`await` inside a non-async callback). Fixed, then 7/7.
3. Full run 1: `phase7c-review-postgres` failed once with `RECOVERY_SCOPE_APPROVAL_EXPIRED` on a freshly created approval. Cause, a **real defect**: PostgreSQL `TIMESTAMP(3)` rounds to the millisecond, so `createdAt` can be up to 1 ms ahead of the next `Date.now()`, and the strict "not in the future" check refused it. The same check would also have failed on ordinary clock skew between the API host and the operator's machine. Fix: up to 60 s of future skew is tolerated (`MAX_CLOCK_SKEW_MS`); the 7-day limit is unchanged; a new boundary test checks +1 ms and +60 s accepted, +60.001 s and +1 h refused, exactly 7 days accepted and 7 days + 1 ms refused.
4. Full run 2: 14/14 suites passed, including the fixed review suite; `sending-integration` was killed by the runner timeout because the **test machine hit its critical battery level and Windows forced it to sleep** (Kernel-Power 524 at 04:12:20, sleep at 04:12:27, resume at 13:30). Not a code failure. Rerun on mains power.
5. Full run 3: all passed (above).

Evidence kept locally, not committed: final run `D:/campaign-os.tmp/webhook-qa-1796545901715-8e41f8295ce6/`; run 1 `…/webhook-qa-1796510937277-6b8b9650c5c6/`; run 2 `…/webhook-qa-1796511604052-0d817c099700/`; single-suite runs `…/webhook-qa-1796510787092-835319f587c1/` (syntax error), `…/webhook-qa-1796510890686-ef5e57235c25/` and `…/webhook-qa-1796510813749-44a38ac97c9d/` (passes).

Still not verified: real delivery and DKIM, SPF and DMARC on received mail (Phase 7D).
