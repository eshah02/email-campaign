# Security hardening and campaign dispatch release

November 20, 2026 (Asia/Karachi). Local release preparation only.

## Decision

**PASS for the reviewed local code-release validation. Production campaign activation remains NO-GO.** The unchanged full automation suite now passes 22/22 after a reproduced event-clock defect was corrected. All other required local checks listed below passed. Historical failures remain recorded; the sandbox P1001 mechanism is not proven resolved. A passing unrestricted local run does not certify production connectivity or delivery.

Remote main was verified with `git ls-remote` and fetched at `0a4b6e75dc67698228506c40dd9a90b7b3e5b8bb`. The existing separate worktree is `D:\campaign-os\.tmp\production-security-hardening`, branch `release/production-security-hardening`. The similarly named sibling `D:\campaign-os.tmp\production-security-hardening` did not exist; no worktree was replaced. The original dirty main and its 50 pending files remain preserved.

No push, merge, deployment, production connection, real email, production setting change or production migration was performed. No signup, email, campaign or automation activation is authorized by this report. Existing production activation settings remain operator-controlled.

## Preserved fixes and one necessary additional correction

- Startup/framework errors emit fixed safe classifications without serializing arbitrary exception messages, stacks, metadata or credentials.
- Production invitation responses omit development bearer tokens. Invitation creation and its authenticated-encrypted transactional envelope are atomic. Recipient binding, inviter authority, original payload/provider idempotency and fail-closed delivery configuration remain required. Explicit development/test compatibility is retained.
- The shared frontend API refuses redirects, preventing sensitive POST-body replay. Separate OAuth/Postmaster transports and callbacks remain unchanged.
- Campaign dispatch keys are bound to workspace/campaign/saved revision. The backend rejects stale revision keys; same-revision retries reuse the job. Readiness diagnostics are additive and contain safe messages/configuration booleans only.
- Signed delivery events require a recorded submission; concurrent duplicates are counted correctly. SMTP/Gmail acceptance never establishes confirmed delivery. Existing signature, tenant, recipient, relay, consent, suppression, approval and rate-limit controls remain.
- **Event admission clock:** `AutomationEngine.events()` formerly compared database-generated timestamps against the application clock. An isolated focused reproduction failed at iteration 10: the committed tag event's occurredAt/nextAttemptAt were 3 ms ahead of the application's processing-start timestamp, two other events were processed, and the tag event remained pending with no enrollment. This explains delayed admission and the missing-then-present workflow assertions; it is separate from P1001.
- The correction reads PostgreSQL's UTC `clock_timestamp()` at timestamp(3) precision inside the existing advisory-locked transaction and uses it as the eligibility cutoff. It adds one small read per event batch. Batch size, activation/reviewer/tenant checks, deferred retry policy and all existing assertions remain unchanged. The 100-admission reproduction then passed, the committed PostgreSQL regression passed, and the unchanged full automation suite passed 22/22. No artificial sleep, clock offset, assertion weakening or connection retry was added.

## P1001 investigation and retained failures

Evidence is local and excluded from Git: `D:\campaign-os\.tmp\final-hardening-20261120`. Earlier evidence remains in `.tmp\security-hardening-validation` and `.tmp\dispatch-investigation`. Raw synthetic logs should not be published indiscriminately.

1. **Sandbox diagnostic:** `node --test test/automation-integration.cjs`, with diagnostic preload and the existing local-only network guard, failed 20/22, zero skipped, in isolated database `campaignos_launch_1795117062394_08499da569`. Target was 127.0.0.1:5432, PostgreSQL 18.6, D: storage, not Railway, email_saas or an SSH tunnel. Native probes succeeded throughout sampled periods. The third app instance connected successfully at 00:41:55 Pakistan time on November 20; its post-load report failed at `analyticsEvent.count` with P1001 at 00:41:56. No credentials/query parameters were logged by diagnostics. Sampled test-process RSS stayed below 400 MB.
2. **Full chain outside sandbox, before clock correction:** other suites passed; automation failed 15/22 because six earlier workflow assertions failed, plus the parent. Its entire 10,000-contact load/restart/report subtest passed, with HTTP 200 and reportMs 802. This distinguishes admission timing from connectivity; it does not prove that the sandbox caused P1001.
3. **After clock correction:** the focused 100-admission check passed; the unchanged full automation suite outside the sandbox passed 22/22, zero skipped. ReportMs 942; 10,000 enrollments and 10,000 waits retained across restart; recovered sample completed; zero external emails. Its original database and public test-baseline digests were unchanged.
4. Native metadata confirmed max_connections 100 and no server restart during these runs. Server-side aggregate log inspection found zero capacity, disk-full, authentication or SSL error matches in the current log; three client reset matches were not causally linked to P1001. Sampled connection health cannot exclude an unsampled transient connection failure. The original 20/22 and 13/22 runs and the earlier combined sending-fixture failure remain failed records.

**Remaining limitation:** a specific transport/Prisma-engine root cause for sandbox P1001 is unconfirmed. No pool, timeout, TLS or production configuration mitigation is justified by current evidence. If it recurs in the supported release environment, stop that release/smoke test and correlate sanitized engine destination/code, server connection evidence and lifecycle timing before changing settings. Do not retry ambiguous writes or infer that production login/dispatch was repaired.

## Validation

Tests used only positively verified, newly created local databases with non-superuser fixture roles and mock/capture delivery. The existing 15 migrations were applied only to those isolated databases; baseline public-table count was 82. Isolated databases and failed evidence were retained. The normal email_saas database remains at its original 14-migration/79-table baseline and unchanged aggregate row digest.

| Check | Actual result |
| --- | --- |
| Clean frontend/backend npm ci | PASS; original lockfiles unchanged |
| Pinned Prisma 6.19.3 generation and schema validation | PASS; initial sandbox engine-download failure required network access, not a package upgrade |
| Backend/frontend builds and TypeScript | PASS; backend build/types repeated after clock correction |
| Final unit/security suite | 161/161 PASS, zero skipped |
| Synthetic HTTP auth | 8/8 PASS: password change/history, recovery, MFA/recovery codes, activity, sessions and closed-registration enforcement |
| PostgreSQL auth / persistence / production-mode invitations | 11/11, 10/10, 7/7 PASS |
| Unchanged M1–3 / campaigns | 29/29, 10/10 PASS |
| Dispatch activation / unchanged sending | 11/11, 17/17 PASS; full 10,000-message capture retained; no external submission |
| Unchanged Google / analytics | 18/18, 20/20 PASS |
| Focused clock reproduction | Before fix FAIL at iteration 10; after fix 100/100 admissions PASS; failed evidence retained |
| Committed PostgreSQL clock regression | 1/1 PASS, 100 first-call admissions, no dispatch jobs |
| Unchanged full automation after correction | 22/22 PASS, zero skipped, full 10,000-contact load/restart/report |
| Unchanged experiments after correction | 21/21 PASS, zero skipped, full 10,000-record load |
| Browser auth/invitation/dispatch | 22/22 PASS, one worker, 1440 dark / 820 light / 390 dark; synthetic same-origin APIs only |
| Built headers / callback safety | PASS; both Google/Postmaster unavailable-upstream callback routes fail closed |
| Dependency audit | Frontend 0; backend 3 high, 14 moderate, 1 low; these are residual findings, not fixed |

The full regression chain before the clock correction stopped on automation. After the isolated correction, the affected unchanged full automation suite, clock tests, unit suite and experiments were run again; unaffected auth/campaign/sending/Google/analytics results above belong to the preceding full chain. No original regression file or assertion was edited. Test-runner count parsing limitations in older helper JSON are superseded by the actual log summaries.

## Exact release manifest

28 individually reviewed files; no environment files, private exports, dumps, generated builds, checkpoints, fixture records or local diagnostic programs are included.

| File | Purpose |
| --- | --- |
| `backend/src/main.ts` | Sanitized startup/framework logging |
| `backend/src/startup-logging.ts` | Safe allowed error classifications |
| `backend/src/saas.controller.ts` | Production invitation response and atomic enqueue |
| `backend/src/auth/transactional-email.ts` | Encrypted, authorized invitation delivery |
| `backend/src/sending/dispatch-readiness.ts` | Safe actionable readiness errors |
| `backend/src/sending/sending.service.ts` | Revision idempotency and readiness diagnostics |
| `backend/src/sending/sending-events.service.ts` | Submission correlation and duplicate accounting |
| `backend/src/automation/automation.engine.ts` | Database-clock event eligibility correction |
| `frontend/lib/api.ts` | Approved redirect refusal only |
| `frontend/components/campaign-dashboard.tsx` | Approved invitation response/status handling only |
| `frontend/components/sending/campaign-delivery.tsx` | Approved dispatch-key scope handling only |
| `backend/test/production-hardening.test.cjs` | Startup and invitation disclosure regressions |
| `backend/test/invitation-postgres.cjs` | Mocked production invitation integration |
| `backend/test/shared-api-redirect.test.cjs` | Actual helper redirect/replay regression |
| `backend/test/dispatch-readiness.test.cjs` | Readiness and stale-key regression |
| `backend/test/dispatch-ui.test.cjs` | Actual component key-scope checks |
| `backend/test/sending-dispatch-scenarios.cjs` | Dispatch/event PostgreSQL scenarios |
| `backend/test/dispatch-activation-postgres.cjs` | Activation, quota, provider and dispatch integration |
| `backend/test/automation-clock.test.cjs` | Clock authority, locking and fail-closed unit checks |
| `backend/test/automation-clock-postgres.cjs` | Guarded first-call admission PostgreSQL regression |
| `frontend/test/auth-security.spec.ts` | Invitation response compatibility and auth browser checks |
| `frontend/test/campaign-dispatch.spec.ts` | Dispatch readiness/error/responsive browser checks |
| `frontend/playwright.dispatch.config.ts` | Combined existing auth and dispatch browser suite |
| `backend/scripts/dispatch-production-readonly.sql` | Manual aggregate-only queue/configuration inspection |
| `SECURITY-INVESTIGATION.md` | Updated evidence/status link |
| `PRODUCTION-SECURITY-HARDENING.md` | Historical findings and current combined status |
| `CAMPAIGN-DISPATCH-INVESTIGATION.md` | Pipeline, configuration, retained failures and activation checklist |
| `SECURITY-DISPATCH-RELEASE.md` | This complete manifest, validation and release/rollback plan |

The operator SQL is deliberately included by exact path despite the repository's blanket *.sql ignore; it is not a dump. It was previously syntax/schema-validated on an isolated local database and was not executed on production. It contains a short read-only transaction and aggregate queries only.

## Existing Dashboard and Milestones 1–8 Preservation Audit

All original 37 protected files and all original pending files remain unchanged in the original working tree. The candidate preserves 34/37 protected files exactly. The only exceptions are the three explicitly approved narrow edits listed in the manifest: two invitation handler lines, one shared fetch option and two dispatch-key logic lines. No layout, JSX structure, styles, navigation, routes, tables, charts or shared visual components were changed.

The backend clock correction preserves existing workflow semantics and authorizations; it changes the source of the eligibility clock only. Relevant workspace, contact, import, campaign, analytics, sending, integration, automation and experiment regressions passed as listed. Browser checks cover selected navigation/account/invitation/Delivery interactions and theme/overflow at three sizes. Not every modal/chart/template or authenticated production dashboard interaction was exercised. No build-only claim of complete visual/functional preservation is made.

## Compatibility and residual risks

- **No additional migration, package, lockfile or production variable is introduced.** Existing schema/history must still be verified by an authorized operator. Railway's pre-deploy `npx prisma migrate deploy` should apply nothing new when its existing 15 migration checksums match; never reset/resolve a mismatch automatically.
- New frontend invitation handling accepts old development responses and new queued responses. Deploy that frontend before the backend stops returning production tokens. Existing APIs/cookies/password hashing/MFA/session formats remain unchanged. Dispatch diagnostics are additive; stale-key HTTP 409 is intentional. Older frontend invitation handling is not a supported pairing with the new production response.
- Invitations require the existing configured transactional worker, AUTH_SECURITY_EXTENSIONS_ENABLED, AUTH_EMAIL_KEYS / AUTH_EMAIL_ACTIVE_KEY_ID, provider/from/origin settings and delivery controls. Missing readiness fails closed. No values or flags were changed here. Preserve historical encryption key IDs.
- The backend still has the documented Prisma/config/deepmerge advisory chain and other moderate/low findings. Runtime import review found no loaded high-severity CLI modules in the Nest application graph; this does not remove build/pre-deploy/config execution risk. No untested override or major upgrade was included. Review residual risk explicitly before production approval.
- Hobby outbound SMTP remains restricted under the documented Railway policy. Transactional Resend HTTPS does not create a marketing HTTPS adapter. This release does not make real SMTP delivery operational.
- Campaign sending is owner-reported enabled. Due PREPARING/QUEUED/RUNNING jobs, recoverable pre-submit leases, future armed jobs and separately enabled automation/experiment work require operator review before a backend restart or transport/plan change. Do not automatically resend UNKNOWN attempts.
- Production cookie/proxy/log/key custody/database-role behavior and active deployment SHAs remain operator-verification items. Google clearance for the current domain remains unknown. Public launch/sending assurance remains NO-GO.

## Controlled deployment and rollback — manual, not executed

1. Obtain explicit production approval. Verify the active backend database identity and aggregate armed/due/future/in-flight backlog using the reviewed read-only procedure; inspect automation/experiment queues independently if enabled. An authorized operator must establish a safe sending hold when appropriate. This investigation does not change flags or jobs.
2. Verify a fresh production backup/restore, migration checksums and all retained encryption key IDs. Verify intended APP_ORIGIN/API_PROXY_ORIGIN/proxy-hop settings and current auth/mail readiness without sharing values containing secrets. No new variable is required by this patch.
3. Review the local release commit and remote main again. Coordinate auto-deploys: Railway main is known to deploy automatically, with pre-deploy `npx prisma migrate deploy` and start `node dist/main.js`. Verify Vercel production branch, frontend root, ignored-build/watch rules and API proxy configuration manually. A push can start both platforms; do not assume frontend completes first. Prefer a controlled frontend-first rollout or a separately approved coordinated deployment window.
4. Only after approval, push/release the reviewed commit using the agreed rollout mechanism. No push command was executed here. Confirm no new migration is pending; stop on any history mismatch or unexpected pre-deploy migration.
5. Smoke-test HTTPS health/headers/proxy and callback error handling first. With separate authorization, use a dedicated existing test account for login, email verification/recovery, MFA, session revocation, workspace access and recipient invitation delivery. Do not share credentials, cookies, tokens, raw HARs or provider bodies. Compare existing dashboard navigation and the three narrow exceptions.
6. Check readiness and queue aggregate counts again. SMTP acceptance must remain separate from signed confirmed delivery. Any provider connection test, invitation email or campaign message is a deliberate separately authorized operation. Hobby SMTP restriction, sender verification, current revision approval, consent and delivery-event bridge requirements still apply. Do not enable unrelated engines or marketing activity as a smoke test.
7. Stop rollout on P1001/other DB errors, sensitive logging, unexpected redirects, cookie/session failures, tenant access errors, duplicate jobs or unverifiable delivery claims. Preserve evidence without retrying ambiguous writes.
8. Prefer a reviewed forward fix. For rollback, an authorized operator first establishes a safe sending hold and accounts for in-flight/UNKNOWN attempts, then coordinates both code versions. Baseline parent is `0a4b6e75dc67698228506c40dd9a90b7b3e5b8bb`; reverting restores the invitation-token, redirect-replay and dispatch-event defects and loses inviter-authority checks in the mail worker. Do not blindly downgrade only one side or discard encrypted invitation jobs. No schema rollback is needed. Never restore an old database over live writes as routine code rollback; preserve all keys, backups and delivery history.
