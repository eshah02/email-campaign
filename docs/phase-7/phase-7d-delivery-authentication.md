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
In `resend-events.ts`, an `email.bounced` event whose `bounce.type` is exactly `Transient` is recorded as `FAILED` with reason `PROVIDER_SOFT_BOUNCE`. It does not set `bouncedAt` and does not add a suppression. `Permanent`, `Undetermined` or a missing class stay hard bounces (conservative). The event details store `bounceType`, `bounceSubType` and `softBounce`. Analytics reports a verified `softBounce` event as `SOFT_BOUNCE` instead of `REJECTED`.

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
| Backend `npm test` (unit, incl. new `delivery-authentication.test.cjs`, 12 tests) | 400 / 400 pass |
| Isolated `resend-campaign-postgres` (+ Transient/Permanent bounce test) | 15 / 15 pass |
| Isolated `domain-setup-postgres` (+ received-message endpoint test) | 12 / 12 pass |
| Isolated `domain-authentication-postgres` | 8 / 8 pass |
| Full isolated runner (15 suites, 21 migrations / 87 tables) | 15 / 15 suites, 218 / 218 tests pass |
| Frontend `tsc --noEmit`, `next build` | pass |
| Playwright dispatch (+ 1 new test) | 58 / 58 pass |
| Playwright UI | 89 / 89 pass |

The full runner ran before a final one-line change (the pending-domain sweep runs at most once a minute); after it the backend was rebuilt, type-checked and the unit suite re-run (400 / 400). The analytics `SOFT_BOUNCE` mapping is a one-line change that is type-checked and not covered by a dedicated test.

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
- There is no threshold that suppresses an address after repeated soft bounces.
- Automatic re-check covers pending domains for 48 hours after creation; after that the Check button remains.
- Advisories follow the published DNS only; they cannot see which key the provider actually signs with.

## 7. Status

| Level | State |
|---|---|
| Implemented | Yes |
| Locally verified | Yes (section 4) |
| CI verified | See the PR |
| Merged | No (needs owner approval) |
| Deployed | No (needs owner approval) |
| Production verified | No (blocked, section 5) |
