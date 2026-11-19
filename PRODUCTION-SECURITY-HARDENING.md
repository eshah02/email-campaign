# Production security hardening — November 19, 2026

## Decision and evidence boundaries

**Initial November 19 gate: NO-GO.** The historical failures below remain evidence. November 20 finalization reproduced and corrected database/application clock mismatch in event admission; the unchanged full automation suite subsequently passed 22/22. The sandbox P1001 mechanism remains unconfirmed and is not declared fixed. Current local-release validation, complete combined scope and production NO-GO conditions are in [SECURITY-DISPATCH-RELEASE.md](SECURITY-DISPATCH-RELEASE.md). No production push or deployment was performed.

Candidate: `release/production-security-hardening`, based on fetched main `0a4b6e75dc67698228506c40dd9a90b7b3e5b8bb`, in `D:\campaign-os\.tmp\production-security-hardening`. The original dirty working tree, all 50 pending files, environment files and verified backups were preserved. There are no schema, migration, package, lockfile, route or style changes in this candidate.

Evidence classes used below:

- **Source/local tested:** reviewed code and synthetic/mock tests, including fresh isolated PostgreSQL databases. These do not certify production records or infrastructure.
- **Anonymous production observed:** HTTPS GETs only, without credentials, cookies, login, registration, script execution or database connections.
- **Unverified:** requires authorized production operator evidence. Owner-reported successful signup/login and 15 deployed migrations remain owner reports, not newly authenticated observations by this audit.

## Confirmed defects and exact fixes

| Finding | Severity and exposure | Candidate fix | Evidence and limits |
| --- | --- | --- | --- |
| Raw startup exceptions could disclose connection details or secret-bearing error metadata to logs. Nest's default initialization exception handler could log before the top-level catch. | Medium; production operational log disclosure, potentially high impact if an exception contains credentials. No actual leaked production secret was observed. | `backend/src/startup-logging.ts` accepts fixed configuration/network codes and Prisma Pdddd codes only. `backend/src/main.ts` uses the safe Nest logger, `abortOnError:false`, configuration codes and a sanitized final catch. No message, stack, cause, metadata or arbitrary exception name is serialized. | Three focused tests cover hostile getters, credential canaries, compiled bootstrap/framework logging and invitation response behavior. Actionable codes are retained. Infrastructure, dependency and platform logs are outside this guarantee. |
| Production workspace invitation responses returned `developmentInviteToken`; the dashboard required inviters to forward it manually. | Medium; an authorized inviter receives a bearer invitation credential and it can spread through browser/debug logs or manual forwarding. Recipient-email and role checks already limited use; no unauthenticated token disclosure or production leak was proven. | Production/unset NODE_ENV response omits the code and digest. Invitation and encrypted transactional outbox are committed together. Delivery must be configured, otherwise 503 without creating an invitation. Add actor/workspace throttles. Explicit development/test retains its existing development response. | Seven isolated PostgreSQL checks cover HTTP authorization, atomic encrypted payload storage, ambiguous delivery/concurrent retry idempotency, recipient binding, one-use acceptance, rollback on enqueue failure and suspended-inviter suppression. No live email. |
| Shared API helper followed redirects and could replay a sensitive POST body to a different origin on 307/308. SMTP credential saving and invitation acceptance use this helper. | High conditional credential disclosure: exploitation requires control of a relevant redirect/proxy/upstream response. Local reproduction confirmed body replay; no production replay was attempted or observed. | Approved one-line `redirect:'error'` after spread options in `frontend/lib/api.ts`. Callers cannot override it to follow. | Actual helper tested against two loopback HTTP servers: 307/308, same/foreign destinations, destination receives zero requests after fix. Four scenarios plus parent pass. Existing dedicated authentication transport and Google/Postmaster callback transports remain separate. |

Invitation delivery reuses existing AuthMail/AuthMailEnvelope tables, existing authenticated encryption and Resend adapter; no new variable or migration. An INVITE job must contain its original encrypted envelope. Delivery checks recipient, expiry, unaccepted state, inviter authVersion and current active OWNER/ADMIN authority before sending. ADMIN cannot invite ADMIN. Original code, message and provider idempotency key survive ambiguous retries. Invitation validity is seven days; automated delivery retries remain bounded by the existing 23-hour deduplication window, with no forced retry of uncertain old delivery. Campaign sending is unchanged.

The dashboard response handler now shows “Invitation email queued” and directs the recipient to the existing Workspaces code form. Queued does not mean delivered. Delivery failure remains explicit; no false “sent” promise. Secure invitation delivery depends on the existing transactional worker, extension flag, configured encryption keys and provider being available in production; this audit did not change those settings.

## Credential and authentication assessment

| Control | Source/local evidence | Production status and residual risk |
| --- | --- | --- |
| Password storage and legacy compatibility | New passwords use scrypt N=32768, r=8, p=3, random 16-byte salt, 32-byte derived key, timing-safe comparison and bounded hashing concurrency. Legacy bcrypt verification is retained; historical creation cost was 12. Password changes/reset use scrypt. | Actual production hash formats/cost distribution were not queried. Legacy bcrypt has a 72-byte input limitation; do not silently rewrite/reset users. |
| Password history | Hash-only history; current password and last five histories checked on changes/reset. | Production contents and a retention/deletion schedule unverified. Histories retain sensitive offline-cracking material even though they are hashes. |
| Sessions | HS256 session-purpose/issuer checks, eight-hour expiry, SHA-256 token digest in DB, authVersion/revocation/expiry checks; bounded sessions and lastSeen update frequency. | No production login or Set-Cookie tested. Session signing keys, current rows, revocation behavior across instances and access-log handling need operator verification. |
| Cookies and request origin | Production Secure, HttpOnly, SameSite=Lax, host-only cookie, path `/`; same-origin proxy architecture. Mutating auth checks Origin, and existing cross-site/origin rejection is retained. | NODE_ENV, APP_ORIGIN, actual trusted hop count and external Set-Cookie through Vercel must be verified. CORS is not a replacement for CSRF/origin checks. No broad CORS was added. |
| Verification/reset | SHA-256 stored digests, purpose/authVersion/expiry and atomic consume; fragment links avoid sending token in HTTP request URL. Verify 23 hours, reset 30 minutes; persistent encrypted mail payload reused on retries. Reset checks MFA where enabled and revokes sessions. | Mail inbox/link roundtrip, proxy/log redaction, production key availability and actual DB formats unverified. Do not paste links or browser HAR files into tickets. |
| TOTP and recovery | TOTP replay counter; MFA seed authenticated AES-256-GCM encryption, key ID and user-bound AAD, random IV; recovery codes random, user-bound SHA-256, single use. | Environment keyrings are operator-managed secrets, not proof of external KMS/HSM custody. Retain old key IDs while ciphertext exists; key loss can lock users out. Production key permissions and recovery drills unverified. |
| Transactional email storage | AES-256-GCM encrypted payload with job-bound AAD; original payload/provider key reused, fenced worker claims and uncertainty handling retained. | Provider access logs, recipient mailboxes, message retention, provider credentials and backlog alarms need operator review. Authentication/encrypted outbox is separate from marketing delivery. |
| SMTP/OAuth credentials | Existing encrypted credential storage with context-bound keyrings, public-DNS pinning/private-address rejection, TLS certificate checks and disabled SMTP debug logging. OAuth fixed provider destinations, state/PKCE/browser binding and same-origin HTTPS callback checks. | Actual stored formats, scopes, key custody, third-party logs and tenant configuration unverified. Stored bounded SMTP replies may contain operational metadata. |
| Auth logs and errors | Auth controller logs fixed allowed failure codes; generic API unknown/Prisma responses; no source auth logging of raw credentials found. New startup tests assert canaries absent. | This is not a certification of Railway/Vercel/proxy/provider logs. Request bodies, Authorization, cookies, reset fragments, encrypted payloads and exception objects must stay out of telemetry. |

## Tenant isolation, abuse and input handling

Source review and isolated Milestones 1–8 regressions exercise workspace membership, role authorization, foreign-tenant rejection and owner-only sensitive operations. Workspace filtering and application RBAC are the security boundary; database RLS was not established by this audit. No permission model or business API was refactored.

Existing origin checks, secure cookies and same-origin/no-redirect dedicated auth transport remain. Trusted proxy hops are bounded to 0–2 by source validation. Actual Railway/Vercel forwarding topology, spoofed X-Forwarded-For behavior and distributed rate-limit effectiveness need authorized production checks. Per-key database throttles do not establish global signup/upload quotas or infrastructure DDoS resistance.

Imports have a 5 MB decoded input cap, row/column/cell limits, bounded XLSX archive expansion and rejection of unsupported/macro/formula/path/duplicate entries. CSV exports neutralize formula prefixes. PostgreSQL access is parameterized; dynamic SQL paths reviewed use constrained internal identifiers. No new confirmed SQL injection or tenant escape was found in inspected paths; this is not exhaustive penetration testing of every endpoint.

SMTP SSRF defenses enforce public DNS and pinned resolution with strict TLS; integration tests retain loopback/private-address rejection. Fixed Google/Resend endpoints and validated origin/callback redirects remain. No new external scripts or credential services were added.

The current CSP limits base/object/framing/form destinations, but lacks a nonce/hash-based `script-src`; it is not a complete script injection policy. A broader CSP rollout needs a separate compatibility review rather than breaking Next hydration or protected dashboard components here. No header, callback route or shared Next configuration was changed.

## Dependencies

Fresh audit: frontend **0 findings**; backend **18 findings: 3 high, 14 moderate, 1 low, 0 critical**. No lockfile/package changes or forced audit fix were made. A clean npm ci, build and runtime import review do not eliminate these advisories.

The three highs are one chain: `prisma@6.19.3` → `@prisma/config@6.19.3` → `deepmerge-ts@7.1.5`. [GHSA-ggr8-5vv4-36mx / CVE-2026-40345](https://github.com/RebeccaStevens/deepmerge-ts/security/advisories/GHSA-ggr8-5vv4-36mx) affects deepmerge-ts <8.0.0 and is patched in >=8.0.0. It requires recursive object graphs; ordinary JSON does not supply that condition. The compiled Nest AppModule import graph loaded zero instances of these CLI modules. No HTTP path to the vulnerable merge was found; installed package presence and future developer config execution remain risks.

Do not describe an untested deepmerge-ts override as a compatible patch. Upstream v8 changes Map/mutation/type behavior. A scoped override requires separate Prisma 6 configuration, generate, validate, fresh migration, map/config compatibility and regression tests. Do not introduce a Prisma major upgrade or execute developer configs from untrusted sources. Keep CLI/config execution out of HTTP handlers and review build inputs. Railway's pre-deploy invokes the local pinned CLI only if it is installed; verify that npx cannot unexpectedly fetch a different version.

Other findings include Nest SSE injection (GHSA-36xv-jgw5-4q75; patched core 11.1.18), file-type archive/loop advisories, ExcelJS/uuid, and CLI AJV/glob/minimatch/webpack chains. Source has no SSE decorators/EventSource bridge or FileTypeValidator/file-type upload path found; imports use the bounded custom parser. That reduces identified reachability, not package vulnerability status. Major Nest/ExcelJS changes or cross-major overrides require a separate compatibility release. Moderate runtime dependencies must not be dismissed as build-only because the three highs are CLI-only. Full audit JSON remains in local evidence.

Upstream references: [deepmerge-ts v8 release](https://github.com/RebeccaStevens/deepmerge-ts/releases/tag/v8.0.0), [Prisma tracking issue](https://github.com/prisma/orm/issues/30052), [Nest maintainer advisory](https://github.com/nestjs/nest/security/advisories/GHSA-36xv-jgw5-4q75).

## Validation results and failures

Evidence directory (local, excluded from Git): `D:\campaign-os\.tmp\security-hardening-validation`. Logs contain synthetic test data and sanitized diagnostics; do not publish raw evidence indiscriminately. The original driver's per-suite JSON count parser expected TAP `#` lines while this Node runner emitted Unicode summary markers; its zero count fields are a reporting-parser limitation. Counts below come from actual log summaries, not those zero fields.

| Check | Result |
| --- | --- |
| Clean backend/frontend npm ci | PASS both |
| Prisma 6.19.3 generation and schema validation | PASS |
| Backend build and TypeScript | PASS |
| Frontend build after shared transport fix | PASS |
| Frontend TypeScript | PASS; explicit final repeat after the transport change recorded in `serial/frontend-types.json` |
| Final backend unit/security tests, files serialized to reduce memory pressure | **151/151 PASS, zero skipped**, including real redirect tests; concurrency assertions inside tests retained |
| Synthetic HTTP authentication checks | **8/8 PASS**, zero skipped |
| Focused redirect/header/callback/source security tests | **14/14 PASS**, zero skipped (overlaps unit suite) |
| Final browser auth/invitation checks, production build | **18/18 PASS**, 1440 dark / 820 light / 390 dark; no horizontal overflow; queued/failure/dev compatibility and auth availability/redirect/MFA flows |
| Built frontend header assertions / unavailable-upstream callback safety | PASS; two callback routes fail closed, zero DB writes |
| Isolated PostgreSQL auth integration / persistence | **11/11 + 10/10 PASS** |
| Isolated production-mode invitation integration | **7/7 PASS**, mocked Resend, zero external delivery |
| M1–3 / campaigns / sending / Google / analytics | **29/29, 10/10, 17/17, 18/18, 20/20 PASS**; full 10,000-record loads where defined |
| Full unchanged automation integration, first run | **20 passed / 2 failed of 22**, zero skipped; failing parent and 10,000-event recovery/report test, HTTP 500 classified P1001 |
| Full unchanged automation confirmation in fresh isolated DB | **13 passed / 9 failed of 22**, zero skipped; seven additional workflow assertions plus load test and parent failed; P1001 at load report |
| Experiments | **21/21 PASS**, zero skipped, run independently in another fresh isolated database after the full pipeline stopped |
| Read-only failed-database analytics investigation | **15 actual 10,000-enrollment reports passed across five cold Prisma clients**, default_transaction_read_only=on; no writes |
| Original database/environment/backup preservation | PASS; aggregate row digests unchanged; environment and backup hashes unchanged |
| Synthetic backend-secret canary build | PASS; six synthetic secret categories, 169 build artifacts scanned, zero canary occurrences; no production secrets read |

Initial overlapping runs failed with explicit V8 allocation/OOM crashes (unit and Chromium), and synthetic HTTP failures. Windows counters showed only 623 MB available and roughly 92% committed memory. HTTP failures were not independently proven to be caused by memory. Initial artifacts are preserved in `initial-failures/`; subsequent serialized unit, HTTP and browser passes do not erase them. No OS settings or unrelated processes were changed.

### Automation/P1001 blocker

Actual command: `node --test test/automation-integration.cjs` under the local-only guard and externally blocked delivery, fresh schema, full load enabled. Targets were isolated `campaignos_launch_1795101810287_1e3865e892` and `campaignos_launch_1795103446929_f0b596267d` on **127.0.0.1:5432**, PostgreSQL 18.6, D: storage. Neither Railway, email_saas nor an SSH tunnel was used for test writes. Fresh baseline was 15 migrations / 82 public tables. Failed databases are retained for inspection, not reset or dropped.

Both load runs enrolled and persisted the 10,000 waits, restarted the app and reached the final analytics request; that request returned generic HTTP 500 with a sanitized Prisma P1001 classification. First load took about 212 seconds; confirmation about 199 seconds. The second run additionally failed email/action/segment/capacity/re-enrollment/retry/authorization workflow assertions before that request. Those are real failures, not passing subtests or proven P1001 cascades.

Read-only follow-up against the failed schema successfully executed the actual report 15 times on five fresh Prisma clients with the same pool limit 24 and enforced PostgreSQL read-only sessions. Today's native PostgreSQL log summary found no connection-capacity, disk-full or restart events, and two client-receive/reset events (not causally linked to the failed requests). This does **not** prove database corruption, wrong port, a closed SSH tunnel, a production outage, or a particular Prisma bug. A confirmed root cause is still missing.

Smallest next diagnostic: instrument only the isolated QA harness with timestamped, code-only Prisma engine errors, native SELECT health/connection counters and worker lifecycle events during the unchanged full suite. Correlate the first earlier workflow failure before attributing all failures to connectivity. Retain all assertions, full load and restart behavior. No production pool/config changes, speculative retry wrapper, TLS weakening or application business changes are justified by current evidence. Obtain a clean full run after an evidence-based correction before creating the release commit.

## Anonymous production observations

At 2026-11-19T15:21:46Z, anonymous HTTPS GETs to `https://email-campaign-os.vercel.app` returned 200 for `/`, login, signup and forgot-password. `/api/health` and the known Railway health endpoint returned 200/ok. `/api/auth/config` reported **registration open, email delivery available, MFA available and workspace MFA policy available**. This audit did not enable or disable anything; local closed/mock test flags are not production facts.

Observed headers: CSP `base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'`; X-Frame-Options DENY; nosniff; no-referrer; camera/microphone/geolocation denied; HSTS max-age 63072000 with includeSubDomains/preload; no x-powered-by. Four HTML documents and 12 sampled scripts had no credential-pattern flags, embedded frames, download prompts or external credential form destinations found. Some framework assets matched local artifacts; differing application chunks do not prove active deployment identity. Anonymous artifact sampling is not a full supply-chain or injected-runtime-script certification.

User confirms no known Google security clearance for the current domain. Historical old-domain login-phishing classification is not a proven root cause for this domain, nor cleared by a domain change. **Google clearance remains unresolved/unknown; public launch assurance remains NO-GO.** Do not bypass the browser warning, collect credentials to investigate it, or automatically request review.

## Production controls requiring operator verification

1. Active Vercel/Railway Git SHAs, team/integration changes, roots/watch rules, API_PROXY_ORIGIN, APP_ORIGIN, NODE_ENV and actual proxy hops. Never paste values containing secrets. Confirm only intended HTTPS authentication backend destinations and no unexpected redirects.
2. Metadata-only credential-format checks and database role/permission booleans, under a short read-only transaction on the positively identified active backend DB. Verify a limited runtime role distinct from a migration-capable role where operationally supported. This audit did not connect to Railway PostgreSQL.
3. A dedicated existing account smoke test after approval: inspect Secure/HttpOnly/Lax host-only cookie, session/revocation/MFA behavior and sanitized error codes without sharing credential values. A login writes sessions/login activity/rate state; it was not executed here.
4. Fresh current-production backup plus isolated restore drill, encryption/ACLs/offsite retention and recovery key access. PostgreSQL custom dumps are not encrypted merely by being custom format; dumps contain password hashes, token digests, customer data and encrypted credentials. Keep encryption keys separate and protected. The two existing verified archives remain byte-identical; their older contents are not proof of current live data or recovery point.
5. Mail provider verified sender and intended domain, existing mail/MFA/SMTP keyrings with all needed historical key IDs, backlog/UNCERTAIN alerts, deliverability, suppression and incident runbook. No real email, rotation or recovery-account mutation was performed.
6. Log redaction at Vercel/Railway/proxy/provider/analytics; no bodies/cookies/Authorization/passwords/MFA keys/invitation codes/links. Audit actor/tenant/event/code only, with access controls and retention. Existing auth retention tool defaults to dry-run (90 days, bounded 30–365); scheduling/deletion requires its own review. No customer evidence was deleted.
7. Distributed abuse controls, DNS/private-address egress defenses in production, alert ownership, incident notification and safe support recovery. Never disable MFA or replace password hashes informally. Use existing recovery codes and reviewed identity-verification/support procedures, not ad hoc database edits.

## Existing Dashboard and Milestones 1–8 Preservation Audit

The original working tree's 37 protected dashboard/shared files remain hash-identical. In the separate candidate **34/37 are hash-identical**, with exactly three user-approved narrow exceptions:

| Protected file | Exact change / security reason | Regression risk and evidence |
| --- | --- | --- |
| `frontend/components/campaign-dashboard.tsx` | Two invitation response-handler lines only: optional development code/queued delivery typing and truthful queued status text. Necessary to remove the production bearer code without breaking invitation use. | Response compatibility and queued/failure/dev browser tests at three viewport/theme combinations pass. No JSX/layout/CSS/navigation changes. |
| `frontend/lib/api.ts` | One fetch option, `redirect:'error'`, after caller options. Necessary to stop confirmed sensitive POST replay. | Legitimate shared API redirects now fail explicitly. Real 307/308 tests pass; callbacks use separate unchanged transports. |
| `frontend/components/sending/campaign-delivery.tsx` | Approved two-line key-scope handling, added during the dispatch investigation. | Same-revision retries preserve keys; new revision/campaign/workspace gets a new key. Actual component and responsive browser regressions pass; no layout/style change. |

Contacts, workspaces/roles/invitation acceptance, verification/import, campaigns, sending simulation, Google integrations, analytics and experiments are covered by the relevant isolated regressions listed above. Automated auth/account and invitation flows cover mobile/tablet/desktop and light/dark themes. Source hash comparison proves other dashboard components/styles/routes unchanged; builds alone do not prove behavior. Initial full automation preservation failed; after the isolated clock correction the unchanged full suite passed 22/22. Historical failures are retained. Every chart/modal/template, authenticated production dashboard navigation, real provider callbacks/mail/sending and production responsive screenshots were not exhaustively exercised. No broad visual redesign or unrelated business refactoring occurred.

## Candidate file scope

Runtime: `backend/src/startup-logging.ts` (new), `backend/src/main.ts`, `backend/src/saas.controller.ts`, `backend/src/auth/transactional-email.ts`, approved `frontend/components/campaign-dashboard.tsx`, approved `frontend/lib/api.ts`.

Tests: new `backend/test/production-hardening.test.cjs`, `backend/test/invitation-postgres.cjs`, `backend/test/shared-api-redirect.test.cjs`, modified `frontend/test/auth-security.spec.ts`.

Documentation: this report and current-status link in `SECURITY-INVESTIGATION.md`. The original security scope was 12 files; the combined finalized release has the 28 individually reviewed files listed in SECURITY-DISPATCH-RELEASE.md. No .env, credentials, dumps, checkpoints, generated output, local diagnostic programs or fixture records are release files. Isolated synthetic test inputs are test code, not exported customer data. Nothing is staged; no commit SHA exists for this candidate.

## Controlled deployment and rollback checklist — instructions only

1. Resolve the full unchanged automation suite, record its clean full run and re-run focused checks after any correction. Review any business/shared-file change against the user's protection requirements before editing it. Review and explicitly accept or separately remediate remaining dependency risk. Confirm Google review status separately.
2. Reconfirm origin/main, inspect only this candidate diff, verify original pending/protected/environment/backup hashes, and scan all candidate paths for secrets/artifacts. Stage only the explicit combined manifest after all gates pass. Create a local commit; do not push without deployment approval.
3. Obtain fresh operator backup/restore and current migration checksums. This candidate adds no migration: existing 15-migration pre-deploy should be a no-op only if deployed history/checksums match. Never resolve/reset mismatches automatically.
4. Coordinate auto-deploys before any approved push: Railway main automatically deploys and runs `npx prisma migrate deploy` before `node dist/main.js`; Vercel production/root/ignored-build/watch settings still require operator verification. One push may deploy both concurrently. Prefer the compatible frontend invitation handler before the backend stops returning the token; do not assume concurrent completion order. Do not alter flags or settings here.
5. After approved rollout, anonymous HTTPS health/config/header/proxy checks first, then approved existing test-account login/session/MFA/revocation and recipient invitation flow with safe mail authorization. Never dump Set-Cookie, codes, provider bodies, DB records or tokens. Check error codes/backlog and existing workspace access. Stop on DB errors, unexpected redirects, missing sessions or sensitive logging.
6. For failure, prefer a reviewed forward fix. Restoring the old backend restores the raw invitation-token defect; an old adapter lacks new inviter-authority checks, though envelope encryption/storage format is unchanged. Old frontend also expects raw token responses. Coordinate versions instead of blindly rolling back one side. Preserve all historical key IDs and pending jobs. No schema rollback is required by this candidate. Never restore an old database over active customer writes as a routine code rollback; incident recovery requires separate approval and a reviewed data-loss window.

**November 20 update:** the focused clock reproduction and unchanged full automation suite now pass after the database-clock correction. See SECURITY-DISPATCH-RELEASE.md for current validation, retained P1001 evidence, the 28-file combined manifest and separate production approval requirements. Historical NO-GO assessments above are not erased.
