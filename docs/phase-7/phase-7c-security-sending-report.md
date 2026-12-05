# Phase 7C: Security, sending-reliability and domain-policy fixes

- **Date:** 2026-12-05
- **Branch:** `phase-7c/security-sending-fixes`, based on `main` at `43f0e47`. Local commits only: nothing has been pushed, merged or deployed.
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
  - the 14-suite isolated PostgreSQL runner (203 tests, including the 10,000-recipient load test, with nothing skipped);
  - the migration check and database drills;
  - 146 Playwright browser tests.

  The final runner pass came after two reproducible `sending-integration` failures (a connection timeout on this Windows test machine) and one run cut short by machine sleep. All are recorded below with their causes.
- **Not verified:** real email authentication or delivery (Phase 7D).
- **Not ready:** Phase 7C is **not production-ready**, and nothing has been pushed or deployed.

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
| **K-S1** mid-send hold misclassified | `gate()` now throws a dedicated `DispatchGateStopped` error. The SMTP, Resend and Gmail adapters map it to `NOT_SUBMITTED` when it happens before submission. `SendingService.release()` puts the recipient back in the queue, or marks it cancelled if the job was cancelled, and records the attempt as `ABANDONED_BEFORE_SUBMISSION`. Abandoned attempts don't count towards the 3-submission retry limit. A hard cap of 10 claims prevents endless loops. | `dispatch-gate.ts`, `sending.service.ts`, `relay-adapter.ts`, `resend-campaign.ts`, `gmail-adapter.ts` (catch path only) |
| **K-S2** tenants could lift complaint suspensions | Platform-only lifting (see §1). Every suspension and lift records who did it (`suspendedBy` PLATFORM or WORKSPACE, plus `suspendedAt`) and writes an audit event (`sending.platform.suspended`, `sending.platform.suspension_lifted`, and the workspace's own suspend and lift). The automatic complaint and list-health safeguards share one idempotent `platformSuspend()`. | `sending-policy.ts`, `platform-admin.ts`, `sending-setup.service.ts`, `resend-events.ts`, `sending-events.service.ts`, `sending.controller.ts` |
| **K-S3** no approval for the shared Resend account | Approval flag, platform admin API, audit events, and checks at confirmation, arming and per-message gate (see §1). | `sending-policy.ts`, `platform-admin.ts`, `sending.service.ts`, `sender-confirmation.ts`, `domain-setup-readiness.ts` |
| **K-D1** public suffix and free-mail domains accepted | Every domain entry point (`createDomain` and guided onboarding `start`) now validates with the pinned `tldts` rules first. It rejects public suffixes (ICANN suffixes, and private suffixes such as `github.io` or `vercel.app` themselves), free-mail providers, and names without a registrable domain (such as IP addresses or malformed input). Names *under* a private suffix (for example `shop.myshopify.com`) stay allowed, because the user must still publish the ownership TXT record. This follows the Phase 7B UX plan; see the correction in the implementation plan. | `security.ts` (existing validator), `sending-setup.service.ts`, `domain-onboarding.service.ts` |
| **K-D2** reservations never expired | New `SendingDomain.reservationExpiresAt`, `DOMAIN_RESERVATION_DAYS` long (default 7, allowed 1–30). Verification clears it. Another workspace can claim a lapsed reservation only if the previous holder never started setup: no senders, provider binding, relays, health or reputation data, or Postmaster connection. The claim runs in a serializable transaction with a row lock and writes an audit event in the previous workspace that doesn't name the new claimant. A clash returns a neutral "not available" message, so it doesn't reveal which workspace holds the domain. The migration gives existing unverified reservations 7 days from deployment. | `domain-reservation.ts`, migration, `sending-setup.service.ts`, `domain-onboarding.service.ts` |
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
- `test/sending-controls-postgres.cjs`: 12 isolated database tests, using the real Resend adapter against a mock HTTP endpoint:
  - K-S3: approval through the platform API; a tenant can't approve itself.
  - K-S6: enforced grants.
  - K-S1: four interference cases (environment hold, database kill switch, approval revoked, grant revoked mid-send). The recipient goes back to `QUEUED`, nothing is submitted, and it sends exactly once after the hold clears.
  - K-S1: repeated gate stops don't use up the retry limit.
  - K-S2: a complaint suspension is platform-imposed and audited; a tenant can't lift it, a platform admin can.
  - K-S4/K-S5: the dedicated secret record, rotation and the 429 limit.
  - K-D2: reservation expiry and claim rules.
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
| Isolated PostgreSQL runner | `node scripts/run-webhook-recovery-isolated.cjs` | **14 / 14 suites passed: 203 tests passed, 0 failed, 0 skipped.** Exit 0, wall clock 1,043 s (run 8, below) |
| Migration check | `node scripts/ops/migration-check.cjs` | Pass. 86 tables; destructive-SQL scan passes (4 historical findings reported, none blocking) |
| Database role and backup drills | `node scripts/ops/readonly-role-drill.cjs`, `app-role-drill.cjs`, `backup-drill.cjs` | All pass; disposable clusters removed |
| Frontend type check and build | `npx tsc --noEmit`, `npx next build` (in `frontend/`) | Pass |
| Playwright, dispatch and auth | `npx playwright test -c playwright.dispatch.config.ts` | **57 passed**, 0 failed |
| Playwright, UI | `npx playwright test -c playwright.ui.config.ts` | **89 passed**, 0 failed |

Isolated runner, run 8 (the passing run), per suite:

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
| **8** | **Passed: 14/14, 203/203** | — | Final result |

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
| Duration, run 8 | 452,288 ms (7 min 32 s), from contact insert to completion |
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
- CI hasn't run on this branch, because nothing has been pushed, so its timing on GitHub's Linux runners is still unmeasured.

## 8. Security and reliability findings

- **Stricter by default.** Suspensions, approval and grants all fail closed. A missing or ambiguous webhook secret is refused (403 or 503). A gate stop never submits a message, and it doesn't use up delivery attempts.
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
| Rate limiter is in memory | Its limits apply per instance. That's acceptable on one Railway instance; with more instances it needs a shared store. |
| DMARC alignment is only a configuration assessment | Real alignment is checked only from received headers in Phase 7D. |
| Load test has no latency or resource metrics | See §6. |
| Google, analytics, automation and experiments integration suites are not in CI | They need Google credentials or mocks. This is unchanged. |
| K-D5 (background re-check), K-S8 (`X-Campaignos-Recipient-ID`), K-S9 (customer DKIM and DMARC guidance), K-S10 (`CANCELLED`/`CANCELED`) | Not in Phase 7C scope. |

## 10. Outstanding risks

1. **Real delivery and authentication are unverified.** All provider traffic was mocked. DKIM, SPF and DMARC on received mail need the Phase 7D live test.
2. **Deployment changes behaviour for existing tenants** (approval, grants, reservation expiry; see §8). A missed approval step would stop legitimate Resend sending, which fails safe but disrupts tenants.
3. **The webhook secret backfill must run before deployment**, or a consistent set of environment variables must be in place. Otherwise managed webhooks fall back to binding consensus, and fail with 503 if the bindings disagree.
4. **CI timing is unmeasured.** The 45-minute limit is based on a local 17.4-minute run.
5. **The `connect_timeout` mitigation rests on a diagnosis that is strongly supported but not proven beyond doubt.** If `P1001` reappears in CI, it needs a deeper look at connection handling under load.

## 11. Production-readiness assessment

**Not production-ready, and nothing was deployed.** The automated results above show the Phase 7C code behaves as specified in local and isolated environments. They are not evidence of production readiness. Before any deployment, each step needing separate owner approval:
1. Push the branch, open a PR and get CI green.
2. Back up production, then apply the migration in a planned window.
3. Run `managed-webhook-secret-backfill.cjs` read-only, review the plan, then apply it with `--approved-plan`. Or set the environment variables.
4. Set `PLATFORM_ADMIN_USER_IDS`. Review and approve the existing Resend workspaces, and classify and grant their senders.
5. Run the **Phase 7D live test**: a real domain, DKIM, SPF and DMARC on received mail, with both holds on except for the single approved test window.
6. Release the holds only as a separate owner decision.

## 12. Commands and evidence

All commands were run in the local worktree. The runner and drills create and destroy their own disposable clusters on ports 55432 to 55434, and never use 5432.

```text
# backend/
npm run build
npm run typecheck
DATABASE_URL=postgresql://validate:validate@127.0.0.1:55499/validate npx prisma validate
node --test test/*.test.cjs
node scripts/run-webhook-recovery-isolated.cjs            # full run (run 8)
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
- Run 8 runner artifacts (sanitized per-suite logs, `result.json`, Postgres log): `D:/campaign-os.tmp/webhook-qa-1796462993102-d87001945da1/`.
- Failed-run artifacts: run 5 `…/webhook-qa-1796417544930-a01dc23a9d06/`, run 6 `…/webhook-qa-1796418582560-b128d95a5d97/`, run 7 `…/webhook-qa-1796461935901-8003a250c12a/`.
- The sleep interruption is recorded in the Windows System event log: Kernel-Power events 42 and 107, 2026-12-05 02:23 to 05:23.
