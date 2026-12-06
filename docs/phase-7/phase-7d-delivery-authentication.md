# Phase 7D — Real Email Delivery and Authentication

- **Date:** 2026-12-06
- **Branch:** `phase-7d/delivery-authentication`, from `main` at `2e99aab`.
- **Status:** implemented and verified locally and in isolated environments. **Not merged, not deployed, not verified in production.** No real email was sent.
- **Sending safety:** unchanged. `CAMPAIGN_SENDING_SUSPENDED=true` and the database global suspension both stay on. No production database, DNS, credential or configuration change was made.

## 1. Gap analysis

The existing code was inspected before any change. Most of the Phase 7D scope was already built in earlier phases and was **not rebuilt**.

| Area | Already present (unchanged) | Gap found | Phase 7D change |
|---|---|---|---|
| A. Delivery | Resend, SMTP and Gmail adapters; one idempotency key per recipient; encrypted original payload replayed on retry | The internal `X-CampaignOS-Recipient-ID` header was sent to recipients (K-S8) | Header stripped from every outbound message (Resend body, SMTP, Gmail); kept internally |
| B. SPF / DKIM / DMARC | Recursive SPF evaluator (RFC 7208 limits), DKIM key parsing, DMARC discovery with PSL fallback and inheritance; DNS never shown as "authenticated" | No proof from a delivered message (`messageAlignment` was always NOT_EVALUATED). No guidance for weak-but-valid records (K-S9) | Received-message check from `Authentication-Results`; DKIM key size; non-blocking advisories |
| C. Domain verification | Ownership TXT challenge; PENDING / VERIFIED / FAILED; reservation expiry; manual Check | Users had to keep clicking Check while DNS propagated (K-D5) | Automatic re-check of pending domains |
| D. Bounces, complaints, suppression | Hard bounces and complaints suppress; complaint-rate suspension; one-click unsubscribe; SMTP and SendGrid soft bounces | Resend `email.bounced` with `bounce.type=Transient` was treated as a hard bounce and suppressed the address. Analytics never reported Resend soft bounces | Transient → soft failure (no suppression); analytics `SOFT_BOUNCE` |
| E. Webhooks | Svix signature verification with secret rotation; unique `providerEventId` dedupe; advisory locks; sticky negative outcomes (out-of-order safe); evidence rows | None found | — |
| F. Retries | Permanent failures never retried; 429 / `Retry-After` respected; ambiguous 5xx / timeout = UNKNOWN, never resubmitted; 3-submission cap; claim ceiling | None found | — |

Not done, by decision: **K-S10** (`CANCELLED` / `CANCELED` enum). It needs its own reviewed migration and is unrelated to delivery.

## 2. Changes

### 2.1 Internal header no longer sent (K-S8)
`backend/src/sending/outbound-headers.ts` defines the header name in one place. `outboundMessage()` and `outboundHeaders()` remove it (case-insensitive) just before a message leaves EmailGenZ. The Resend adapter reads it with `recipientContext()` for its own envelope binding. Tags, `List-Unsubscribe` and every other header are unchanged.

### 2.2 Resend soft bounces
In `resend-events.ts`, an `email.bounced` event whose `bounce.type` is exactly `Transient` is recorded as `FAILED` with reason `PROVIDER_SOFT_BOUNCE`. It does not set `bouncedAt` and does not add a suppression. `Permanent`, `Undetermined` or a missing class stay hard bounces (conservative). The event details store `bounceType`, `bounceSubType` and `softBounce`. In analytics, a verified Resend Transient bounce counts as `SOFT_BOUNCE`, not as `REJECTED`. Soft-bounce `DEFERRED` events from SendGrid (4.x) and signed webhooks keep their existing `DEFERRED` and `SOFT_BOUNCE` facts (see section 8).

### 2.3 Automatic re-check of pending domains (K-D5)
After the existing evidence refresh, `SendingService.recheckPendingDomains()` re-checks up to 5 pending domains per cycle. A domain qualifies if it is not disabled, has a challenge, was created in the last 48 hours, has an unexpired reservation and was not checked in the last 10 minutes. Each domain is throttled to one check per 10 minutes and the work shares the existing 30-second refresh budget. It reads DNS only, so it also runs while sending is on hold. It uses the same `verifyDomain` code as the Check button, so a domain becomes VERIFIED only through its ownership record. Background checks write no audit event, as before.

### 2.4 DKIM and DMARC advisories (K-S9)
`authenticationReport()` now reports the DKIM key type and size. `authenticationAdvisories()` returns guidance for:
- an RSA key under 2048 bits;
- `p=none`;
- `pct<100`;
- a missing `rua=`.

Advisories never block sending and never change a status. The dashboard lists them under "Recommended improvements". EmailGenZ never edits DNS.

### 2.5 Received-message authentication
`backend/src/sending/received-authentication.ts` evaluates the headers of a delivered test message:
- **Trust model:** only the topmost `Authentication-Results` header counts (the one added by the receiving mailbox); comments are stripped; the body is ignored.
- **Alignment:** relaxed (organizational domain) or strict, following the domain's published DMARC policy.
- **Verdicts:**
  - `PASS`: DMARC pass with aligned DKIM.
  - `PARTIAL`: DMARC pass through SPF only.
  - `FAIL`: otherwise.
  - `INCONCLUSIVE`: no results, or not exactly one From address.
  - `WRONG_DOMAIN`: From is another domain.

Ways to use it:
- **API:** `POST /api/workspaces/:workspaceId/sending/domains/:id/received-message-check` with `{headers}`.
  - Owner or admin only; tenant-scoped (404 for another workspace's domain).
  - Limited to 1 check per 30 seconds per workspace and domain; input up to 100,000 characters.
  - Only the summary is stored, in `dnsEvidence.receivedMessage`, labelled `USER_SUPPLIED_HEADERS`; the raw headers are not stored. Each check writes an audit event.
  - The result survives later DNS checks. It never gates sending and never changes the domain's status.
- **Dashboard:** "Technical details" shows "Message alignment:" from the latest check (otherwise "not evaluated"), with its findings and a "Check a test message" form.
- **Operator CLI:** `node backend/scripts/check-received-message.cjs --domain <domain> <headers-file>`. It works offline, prints JSON and exits 0 only on `PASS`.

## 3. Migrations

None. `prisma validate` passes. The isolated runner still asserts 21 migrations and 87 tables.

## 4. Tests

All runs used isolated disposable PostgreSQL clusters (port 55432) and mocked providers. No DNS writes, no real provider, no email.

| Run | Result |
|---|---|
| Backend `npm test` (unit, incl. new `delivery-authentication.test.cjs`, 15 tests) | see section 8 |
| Isolated `resend-campaign-postgres` (+ Transient/Permanent bounce test) | 15 / 15 pass |
| Isolated `domain-setup-postgres` (+ received-message endpoint test) | 12 / 12 pass |
| Isolated `domain-authentication-postgres` | 8 / 8 pass |
| Full isolated runner (15 suites, 21 migrations / 87 tables) | see section 8 (re-run on the final code) |
| Frontend `tsc --noEmit`, `next build` | pass |
| Playwright dispatch (+ 1 new test) | 58 / 58 pass |
| Playwright UI | 89 / 89 pass |

The frontend and Playwright results are from `bef9492`; the review corrections in section 8 changed no frontend code.

## 5. Real delivery: still BLOCKED (external)

A live test needs everything listed in [campaign-sending-verification.md §5](campaign-sending-verification.md):
- an isolated non-production environment;
- a non-production Resend key;
- a test domain whose DNS we control;
- an authorised test mailbox;
- owner approval.

None is available in this phase, so no real email was sent and **no production verification exists**. When approved, the live test is:
1. Send one message from the test domain to the test mailbox in the isolated environment.
2. Confirm the delivery webhook arrives, is signature-verified and is recorded once.
3. Copy the received message's original headers and run `check-received-message.cjs` (or the dashboard form). Expect `PASS`.
4. Repeat with a Resend test bounce address and confirm the bounce class and suppression behaviour.

## 6. Limitations
- The received-message result is evidence supplied by the user. A workspace could paste edited headers, so it is used only for troubleshooting and never for a security decision.
- **Outstanding work, not in Phase 7D:** an address that soft-bounces repeatedly is never suppressed. A future change could suppress after N soft bounces in a time window (for example 3 in 30 days), with its own review and tests. Until then each soft bounce only fails that message, and hard bounces, complaints and provider suppressions still suppress immediately.
- Automatic re-check covers pending domains for 48 hours after creation; after that the Check button remains.
- Advisories follow the published DNS only; they cannot see which key the provider actually signs with.

## 7. Status

| Level | State |
|---|---|
| Implemented | Yes |
| Locally verified | Yes (section 4) |
| CI verified | See the PR (all GitHub Actions jobs; the Vercel preview fails for a configuration reason, section 8.3) |
| Merged | No (needs owner approval) |
| Deployed | No (needs owner approval) |
| Production verified | No (blocked, section 5) |

## 8. Final review corrections (PR #8)

### 8.1 Pending-domain re-check scheduling (verified)
- Per domain, at most one check every 10 minutes. Two layers enforce this:
  - the query selects only rows whose `lastCheckedAt` is null or older than 10 minutes;
  - an in-memory throttle keys on the domain.

  Every `verifyDomain` outcome writes `lastCheckedAt`, including the DNS-unavailable path, so a failing domain moves to the back of the queue and cannot starve others.
- At most 5 domains per cycle: `take: 5`, ordered by `lastCheckedAt` with never-checked domains first, inside the existing 30-second refresh budget.
- Only domains created in the last 48 hours qualify, and only while they are PENDING, enabled and holding an unexpired reservation.
- The sweep runs from the maintenance loop at most once a minute, so a domain is re-checked every 10 to 11 minutes.

No defect was found. The unit tests now assert the exact query (10-minute filter, reservation filter, ordering, batch size, 48-hour window) and the once-a-minute sweep.

### 8.2 Soft-bounce analytics (defect found and fixed)
`bef9492` introduced a regression. Its change mapped *every* verified `softBounce` event to `SOFT_BOUNCE`, so SendGrid 4.x and signed `soft_bounce` events, which are stored as `DEFERRED`, stopped producing their `DEFERRED` fact. The original code already added `SOFT_BOUNCE` for those events alongside `DEFERRED`.

The corrected rule:
- **Verified `FAILED` + `softBounce`** (Resend Transient): `SOFT_BOUNCE` only, not `REJECTED`, not `HARD_BOUNCE`.
- **Soft-bounce `DEFERRED`:** `DEFERRED` and `SOFT_BOUNCE`, as before Phase 7D.
- **Unverified sources:** never counted.

The new regression tests in `delivery-authentication.test.cjs` run the real projection, including the recipient counters and the hourly aggregate. They fail against the `bef9492` code.

### 8.3 Vercel preview failure (diagnosed; configuration, not code)
**Evidence**
- Every branch preview fails 6 to 12 seconds after it starts. This was observed on `010bd3c`, `cca1480`, `f965667`, `3d4efbb`, `ca53d76` and `bef9492`.
- The production deployment of `2e99aab` succeeded in 38 seconds. Its tree is identical to `ca53d76`, whose preview failed.
- So the same code builds in Production and fails in Preview: the cause is the Preview deployment configuration.
- `frontend/next.config.ts` calls `apiOrigin()` (`frontend/lib/server/api-origin.cjs`). On Vercel (`VERCEL` set), this throws when `API_PROXY_ORIGIN` is missing or is not a public HTTPS origin.
- Reproduced locally:
  - `VERCEL=1 next build` without `API_PROXY_ORIGIN` fails in seconds at "Failed to load next.config.ts … API_PROXY_ORIGIN is required on Vercel".
  - With a non-HTTPS value, it fails with "must be an HTTPS origin".

**Conclusion**
The most likely root cause is that `API_PROXY_ORIGIN` is set only for the Production environment in the Vercel project, not for Preview. This is the intended fail-closed check, so it is not a Phase 7D defect.

**Not confirmed**
The Vercel build log was not read. That needs Vercel access, which this session does not have: `npx vercel inspect dpl_FEnCKKPipkDBpkh9zxxKdQd8Cftd --logs`.

**Fix (owner decision; Vercel configuration change, not made)**
Either:
- set `API_PROXY_ORIGIN` for Preview, ideally to a non-production API, because previews would otherwise proxy to the production backend; or
- turn off preview deployments for this project.

### 8.4 K-S10 assessment (does not block Phase 7D)
`CampaignStatus` contains both `CANCELLED` and `CANCELED`. Every place that decides whether a cancelled campaign may act accepts both spellings:
- the dispatch guard (`sending.service.ts`, `CAMPAIGN_CANCELLED`);
- the campaign service;
- the campaigns dashboard.

Phase 7D never reads or writes campaign status. The duplicate is a data-hygiene issue that needs its own reviewed migration and data check. It stays open and was not implemented.

### 8.5 Repeated soft bounces
Recorded as outstanding work (section 6). It was not implemented in Phase 7D.

### 8.6 Final test results (code at `046a77c`)
| Run | Result |
|---|---|
| Backend `tsc`, build | pass |
| Backend unit `npm test` | 403 / 403 pass |
| GitHub CI, PostgreSQL integration: full runner, Linux | 15 / 15 suites, 218 / 218 tests pass |
| Local full runner (Windows), run 1 | 14 / 15 suites; `sending-integration` 13 / 17 |
| Local full runner (Windows), run 2 | 14 / 15 suites; `sending-integration` 13 / 17 |
| Local `sending-integration` alone | 17 / 17 pass |
| Local full runner, final code with the sweep throttle line removed (A/B) | 15 / 15 suites, 218 / 218 tests pass |
| Frontend | no frontend change since `bef9492` (`tsc`, build, Playwright 58 / 58 and 89 / 89 at `bef9492`) |

**About the local `sending-integration` failures**
- **Cause:** both failures are the same Prisma `P1001` (database unreachable) on the client side, on the first `/delivery` request of the dispatch test. The other three failures cascade from it. PostgreSQL logged no connection-limit or server error; it shows only the client dropping the connection.
- **Not port exhaustion:** loopback `TIME_WAIT` stayed at 17 or below throughout the A/B run.
- **Not caused by the sweep throttle:** the failing request runs before any manual `tick()`. The only earlier tick is the single maintenance pass at startup, and on it the throttle always lets the first sweep through. So the database work up to the failure is identical with or without the throttle.
- **Pre-existing:** this is the same Windows-only `P1001` flake seen in Phase 7C (the reason for `connect_timeout=30`).
- **Result:** the suite passes alone, in the A/B full run and in CI on the final commit.
